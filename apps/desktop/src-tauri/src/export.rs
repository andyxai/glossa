use crate::db;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path};

const ANCHOR_KINDS: [&str; 2] = ["pdf-region", "txt-range"];
const KINDS: [&str; 2] = ["highlight", "excerpt"];
const STYLES: [&str; 3] = ["highlight", "underline", "squiggly"];
const COLORS: [&str; 5] = ["yellow", "green", "blue", "pink", "purple"];
const MAX_IMPORT_ITEMS: usize = 100_000;
/** 与 packages/knowledge/src/stable-page.ts 的 STABLE_PAGE_CHARS 对齐。 */
const STABLE_PAGE_CHARS: i64 = 1000;
/** 四期 S2-1：二进制导出的硬上限；TS 侧 `MAX_EXPORT_BYTES` 保持同值。 */
pub const MAX_EXPORT_BINARY_BYTES: usize = 64 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ExportBook {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) author: Option<String>,
    pub(crate) format: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ExportAnnotation {
    #[serde(flatten)]
    pub(crate) annotation: db::Annotation,
    pub(crate) stable_page: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportPayload {
    app: &'static str,
    #[serde(rename = "type")]
    kind: &'static str,
    version: u32,
    exported_at: i64,
    books: Vec<ExportBook>,
    annotations: Vec<ExportAnnotation>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub imported: usize,
    pub skipped: usize,
    pub missing_books: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportAnnotation {
    id: String,
    book_id: String,
    cfi: String,
    #[serde(default)]
    section: i64,
    #[serde(default)]
    fraction: f64,
    #[serde(default)]
    chapter: Option<String>,
    quote: String,
    #[serde(default)]
    quote_prefix: Option<String>,
    #[serde(default)]
    quote_suffix: Option<String>,
    kind: String,
    style: String,
    color: String,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    anchor: Option<String>,
    #[serde(default)]
    anchor_kind: Option<String>,
    #[serde(default)]
    created_at: Option<i64>,
    #[serde(default)]
    updated_at: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportPayload {
    #[serde(default)]
    annotations: Vec<ImportAnnotation>,
}

fn is_allowed(value: &str, allowed: &[&str]) -> bool {
    allowed.contains(&value)
}

fn take_chars(value: &str, limit: usize) -> String {
    value.trim().chars().take(limit).collect()
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn local_time(conn: &Connection) -> String {
    conn.query_row(
        "SELECT strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime')",
        [],
        |row| row.get(0),
    )
    .unwrap_or_else(|_| now_millis().to_string())
}

/// 锚点是 provider 自定义的 JSON；这里只保证 kind 与列一致、体积有上限。
pub fn validate_anchor(
    anchor: Option<&str>,
    anchor_kind: Option<&str>,
) -> Result<(Option<String>, Option<String>), String> {
    let anchor = anchor.map(str::trim).filter(|value| !value.is_empty());
    let anchor_kind = anchor_kind.map(str::trim).filter(|value| !value.is_empty());

    match (anchor, anchor_kind) {
        (None, None) => Ok((None, None)),
        (Some(_), None) | (None, Some(_)) => Err("标注锚点信息不完整".to_string()),
        (Some(anchor), Some(kind)) => {
            if !is_allowed(kind, &ANCHOR_KINDS) {
                return Err("未知的标注锚点类型".to_string());
            }
            if anchor.chars().count() > 20_000 {
                return Err("标注锚点数据过大".to_string());
            }
            let value: serde_json::Value =
                serde_json::from_str(anchor).map_err(|_| "标注锚点不是合法 JSON".to_string())?;
            let object = value
                .as_object()
                .ok_or_else(|| "标注锚点必须是对象".to_string())?;
            if object.get("kind").and_then(|value| value.as_str()) != Some(kind) {
                return Err("标注锚点类型与内容不一致".to_string());
            }
            Ok((Some(anchor.to_string()), Some(kind.to_string())))
        }
    }
}

/// 按书累计可见流字符数，返回 (book_id, idx) -> 稳定页（从 1 开始）。
/// 隐藏流不推进累计，起点沿用当前累计值；旧库 char_start 含隐藏流，这里重新累计兜底。
fn stable_pages(conn: &Connection) -> Result<HashMap<(String, i64), i64>, String> {
    let mut statement = conn
        .prepare(
            "SELECT book_id, idx, char_count, hidden_flow FROM chapters
             ORDER BY book_id ASC, idx ASC",
        )
        .map_err(|error| format!("读取章节失败：{error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
            ))
        })
        .map_err(|error| format!("读取章节失败：{error}"))?;

    let mut pages = HashMap::new();
    let mut current_book: Option<String> = None;
    let mut cumulative = 0_i64;
    for row in rows {
        let (book_id, idx, char_count, hidden_flow) =
            row.map_err(|error| format!("读取章节失败：{error}"))?;
        if current_book.as_deref() != Some(book_id.as_str()) {
            current_book = Some(book_id.clone());
            cumulative = 0;
        }
        pages.insert((book_id.clone(), idx), cumulative / STABLE_PAGE_CHARS + 1);
        if hidden_flow == 0 {
            cumulative += char_count.max(0);
        }
    }
    Ok(pages)
}

fn stable_page_for(
    pages: &HashMap<(String, i64), i64>,
    pdf_books: &HashSet<String>,
    annotation: &db::Annotation,
) -> Option<i64> {
    // PDF 是固定版式：稳定页码就是原页序号，不按字符重排。
    if pdf_books.contains(&annotation.book_id) {
        return Some(annotation.section.max(0) + 1);
    }
    pages
        .get(&(annotation.book_id.clone(), annotation.section))
        .copied()
}

fn pdf_book_ids(books: &[db::Book]) -> HashSet<String> {
    books
        .iter()
        .filter(|book| book.format.eq_ignore_ascii_case("pdf"))
        .map(|book| book.id.clone())
        .collect()
}

/// 供 JSON / Anki / Obsidian 共用的导出数据；顺序与 `list_books` / `list_annotations_for_export` 一致。
pub(crate) fn export_rows(
    conn: &Connection,
    book_id: Option<&str>,
) -> Result<(Vec<ExportBook>, Vec<ExportAnnotation>), String> {
    if let Some(id) = book_id {
        if db::get_book(conn, id)?.is_none() {
            return Err("书籍不存在".to_string());
        }
    }

    let all_books = db::list_books(conn)?;
    let pdf_books = pdf_book_ids(&all_books);
    let pages = stable_pages(conn)?;
    let annotations: Vec<ExportAnnotation> = db::list_annotations_for_export(conn, book_id)?
        .into_iter()
        .map(|annotation| ExportAnnotation {
            stable_page: stable_page_for(&pages, &pdf_books, &annotation),
            annotation,
        })
        .collect();
    let books = all_books
        .into_iter()
        .filter(|book| book_id.map_or(true, |id| book.id == id))
        .map(|book| ExportBook {
            id: book.id,
            title: book.title,
            author: book.author,
            format: book.format,
        })
        .collect();
    Ok((books, annotations))
}

/// 四期 S2-1：先写 `.partial` 再原子重命名，避免半截文件覆盖旧导出。
/// 路径由保存对话框给出，仍校验绝对路径与 `..`，并限制 64 MiB。
pub fn write_binary_atomic(path: &str, bytes: &[u8]) -> Result<(), String> {
    write_binary_atomic_limited(path, bytes, MAX_EXPORT_BINARY_BYTES)
}

fn write_binary_atomic_limited(path: &str, bytes: &[u8], limit: usize) -> Result<(), String> {
    if bytes.len() > limit {
        return Err(format!("导出文件超过 {} MiB 上限", limit / 1024 / 1024));
    }
    let target = Path::new(path);
    if !target.is_absolute() {
        return Err("导出路径必须是绝对路径".to_string());
    }
    if target
        .components()
        .any(|part| matches!(part, Component::ParentDir))
    {
        return Err("导出路径不能包含 ..".to_string());
    }
    let parent = target
        .parent()
        .filter(|value| !value.as_os_str().is_empty())
        .ok_or_else(|| "导出路径缺少目录".to_string())?;
    if !parent.is_dir() {
        return Err("导出目录不存在".to_string());
    }
    let file_name = target
        .file_name()
        .ok_or_else(|| "导出路径缺少文件名".to_string())?;
    let partial = target.with_file_name(format!("{}.partial", file_name.to_string_lossy()));
    if let Err(error) = std::fs::write(&partial, bytes) {
        let _ = std::fs::remove_file(&partial);
        return Err(format!("写入导出文件失败：{error}"));
    }
    if let Err(error) = std::fs::rename(&partial, target) {
        let _ = std::fs::remove_file(&partial);
        return Err(format!("替换导出文件失败：{error}"));
    }
    Ok(())
}

pub fn export_json(conn: &Connection, book_id: Option<&str>) -> Result<(String, usize), String> {
    let (books, annotations) = export_rows(conn, book_id)?;

    let payload = ExportPayload {
        app: "glossa",
        kind: "annotations",
        version: 1,
        exported_at: now_millis(),
        books,
        annotations,
    };
    let text = serde_json::to_string_pretty(&payload)
        .map_err(|error| format!("生成导出文件失败：{error}"))?;
    let count = payload.annotations.len();
    Ok((format!("{text}\n"), count))
}

fn style_label(style: &str) -> &str {
    match style {
        "underline" => "下划线",
        "squiggly" => "波浪线",
        _ => "划线",
    }
}

fn color_label(color: &str) -> &str {
    match color {
        "green" => "绿色",
        "blue" => "蓝色",
        "pink" => "粉色",
        "purple" => "紫色",
        _ => "黄色",
    }
}

pub fn export_markdown(
    conn: &Connection,
    book_id: Option<&str>,
) -> Result<(String, usize), String> {
    if let Some(id) = book_id {
        if db::get_book(conn, id)?.is_none() {
            return Err("书籍不存在".to_string());
        }
    }

    let pages = stable_pages(conn)?;
    let annotations = db::list_annotations_for_export(conn, book_id)?;
    let books: Vec<db::Book> = db::list_books(conn)?
        .into_iter()
        .filter(|book| book_id.map_or(true, |id| book.id == id))
        .collect();
    let pdf_books = pdf_book_ids(&books);

    let mut by_book: HashMap<String, Vec<&db::Annotation>> = HashMap::new();
    for annotation in &annotations {
        by_book
            .entry(annotation.book_id.clone())
            .or_default()
            .push(annotation);
    }

    let mut out = String::new();
    out.push_str("# Glossa 标注导出\n\n");
    out.push_str(&format!("- 导出时间：{}\n", local_time(conn)));
    out.push_str(&format!("- 标注数：{}\n", annotations.len()));
    if let Some(id) = book_id {
        if let Some(book) = books.iter().find(|book| book.id == *id) {
            out.push_str(&format!("- 范围：{}\n", book.title));
        }
    }
    out.push('\n');

    if annotations.is_empty() {
        out.push_str("暂无标注。\n");
        return Ok((out, 0));
    }

    for book in &books {
        let Some(items) = by_book.get(&book.id) else {
            continue;
        };
        out.push_str(&format!("## {}\n\n", book.title));
        if let Some(author) = book
            .author
            .as_deref()
            .filter(|value| !value.trim().is_empty())
        {
            out.push_str(&format!("作者：{author}\n\n"));
        }

        let mut chapter: Option<String> = None;
        for annotation in items {
            let label = annotation
                .chapter
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .unwrap_or("未分章")
                .to_string();
            if chapter.as_deref() != Some(label.as_str()) {
                out.push_str(&format!("### {label}\n\n"));
                chapter = Some(label);
            }

            for line in annotation.quote.lines() {
                out.push_str(&format!("> {line}\n"));
            }
            out.push('\n');

            if let Some(note) = annotation
                .note
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                out.push_str(&format!("**批注：** {note}\n\n"));
            }

            let kind = if annotation.kind == "excerpt" {
                "摘录"
            } else {
                "划线"
            };
            let mut meta = format!(
                "- {} · {} · {}",
                kind,
                style_label(&annotation.style),
                color_label(&annotation.color)
            );
            if let Some(page) = stable_page_for(&pages, &pdf_books, annotation) {
                meta.push_str(&format!(" · 稳定页 {page}"));
            }
            out.push_str(&meta);
            out.push_str("\n\n");
        }
        out.push_str("---\n\n");
    }

    Ok((out, annotations.len()))
}

fn parse_payload(data: &str) -> Result<Vec<ImportAnnotation>, String> {
    if let Ok(payload) = serde_json::from_str::<ImportPayload>(data) {
        return Ok(payload.annotations);
    }
    serde_json::from_str::<Vec<ImportAnnotation>>(data)
        .map_err(|_| "无法解析标注文件：请选择 Glossa 导出的 JSON".to_string())
}

fn sanitize(item: ImportAnnotation, now: i64) -> Result<db::ImportedAnnotation, String> {
    let id = take_chars(&item.id, 64);
    if id.is_empty() {
        return Err("标注缺少 id".to_string());
    }
    let book_id = take_chars(&item.book_id, 128);
    if book_id.is_empty() {
        return Err("标注缺少所属书籍".to_string());
    }
    let cfi = take_chars(&item.cfi, 4096);
    if cfi.is_empty() {
        return Err("标注缺少位置".to_string());
    }
    let quote = take_chars(&item.quote, 500);
    if quote.is_empty() {
        return Err("标注缺少原文".to_string());
    }
    if !is_allowed(&item.kind, &KINDS) {
        return Err("未知的标注类型".to_string());
    }
    if !is_allowed(&item.style, &STYLES) {
        return Err("未知的标注样式".to_string());
    }
    if !is_allowed(&item.color, &COLORS) {
        return Err("未知的标注颜色".to_string());
    }

    let chapter = item
        .chapter
        .map(|value| take_chars(&value, 120))
        .filter(|value| !value.is_empty());
    let quote_prefix = item
        .quote_prefix
        .map(|value| take_chars(&value, 64))
        .filter(|value| !value.is_empty());
    let quote_suffix = item
        .quote_suffix
        .map(|value| take_chars(&value, 64))
        .filter(|value| !value.is_empty());
    let note = item
        .note
        .map(|value| take_chars(&value, 4000))
        .filter(|value| !value.is_empty());
    let (anchor, anchor_kind) =
        validate_anchor(item.anchor.as_deref(), item.anchor_kind.as_deref())?;

    let created_at = item.created_at.filter(|value| *value > 0).unwrap_or(now);
    let updated_at = item
        .updated_at
        .filter(|value| *value > 0)
        .unwrap_or(created_at);

    Ok(db::ImportedAnnotation {
        id,
        book_id,
        cfi,
        section: item.section.max(0),
        fraction: item.fraction.clamp(0.0, 1.0),
        chapter,
        quote,
        quote_prefix,
        quote_suffix,
        kind: item.kind,
        style: item.style,
        color: item.color,
        note,
        anchor,
        anchor_kind,
        created_at,
        updated_at,
    })
}

pub fn import_json(conn: &Connection, data: &str) -> Result<ImportSummary, String> {
    let items = parse_payload(data)?;
    if items.len() > MAX_IMPORT_ITEMS {
        return Err(format!("标注文件超过 {MAX_IMPORT_ITEMS} 条，暂不支持"));
    }

    db::with_transaction(conn, |conn| {
        let mut summary = ImportSummary::default();
        let mut book_cache: HashMap<String, bool> = HashMap::new();
        let now = now_millis();

        for item in items {
            let imported = sanitize(item, now)?;

            let exists = match book_cache.get(&imported.book_id) {
                Some(exists) => *exists,
                None => {
                    let exists = db::get_book(conn, &imported.book_id)?.is_some();
                    book_cache.insert(imported.book_id.clone(), exists);
                    exists
                }
            };
            if !exists {
                summary.missing_books += 1;
                continue;
            }

            if db::insert_imported_annotation(conn, &imported)? {
                summary.imported += 1;
            } else {
                summary.skipped += 1;
            }
        }

        Ok(summary)
    })
}
/// 四期 S2-5：导出前统计。全库时 `books` 为有标注的书数；单书入口恒为 1。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportStats {
    pub books: usize,
    pub annotations: usize,
    pub with_notes: usize,
    pub from: Option<i64>,
    pub to: Option<i64>,
}

pub fn export_stats(conn: &Connection, book_id: Option<&str>) -> Result<ExportStats, String> {
    let (_, annotations) = export_rows(conn, book_id)?;
    let mut book_ids: HashSet<&str> = HashSet::new();
    let mut with_notes = 0;
    let mut from: Option<i64> = None;
    let mut to: Option<i64> = None;
    for row in &annotations {
        let annotation = &row.annotation;
        book_ids.insert(annotation.book_id.as_str());
        if annotation
            .note
            .as_deref()
            .map(str::trim)
            .is_some_and(|value| !value.is_empty())
        {
            with_notes += 1;
        }
        let created_at = annotation.created_at;
        from = Some(from.map_or(created_at, |value| value.min(created_at)));
        to = Some(to.map_or(created_at, |value| value.max(created_at)));
    }
    Ok(ExportStats {
        books: if book_id.is_some() { 1 } else { book_ids.len() },
        annotations: annotations.len(),
        with_notes,
        from,
        to,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        db::migrate(&conn).unwrap();
        conn
    }

    fn seed_book(conn: &Connection) {
        db::insert_book(
            conn,
            &db::NewBook {
                id: "book-1",
                title: "测试书",
                author: None,
                language: None,
                format: "epub",
                file_hash: "hash",
                file_name: "book.epub",
                cover_name: None,
                created_at: 0,
            },
        )
        .unwrap();
        db::replace_chapters(
            conn,
            "book-1",
            1,
            &[
                db::NewChapter {
                    idx: 0,
                    label: "第一章".into(),
                    href: "0".into(),
                    text: "甲".repeat(1500),
                    hidden_flow: false,
                },
                db::NewChapter {
                    idx: 1,
                    label: "隐藏".into(),
                    href: "1".into(),
                    text: "乙".repeat(800),
                    hidden_flow: true,
                },
                db::NewChapter {
                    idx: 2,
                    label: "第二章".into(),
                    href: "2".into(),
                    text: "丙".repeat(500),
                    hidden_flow: false,
                },
            ],
        )
        .unwrap();
    }

    fn insert(conn: &Connection, cfi: &str, section: i64) {
        db::insert_annotation(
            conn,
            &db::NewAnnotation {
                book_id: "book-1",
                cfi,
                section,
                fraction: 0.1,
                chapter: Some("第一章"),
                quote: "引用",
                quote_prefix: None,
                quote_suffix: None,
                kind: "highlight",
                style: "highlight",
                color: "yellow",
                note: None,
                anchor: None,
                anchor_kind: None,
            },
        )
        .unwrap();
    }

    #[test]
    fn export_json_and_markdown_include_stable_pages() {
        let conn = memory_db();
        seed_book(&conn);
        insert(&conn, "cfi-1", 0);
        insert(&conn, "cfi-2", 2);

        let (json, count) = export_json(&conn, Some("book-1")).unwrap();
        assert_eq!(count, 2);
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        let annotations = value["annotations"].as_array().unwrap();
        assert_eq!(annotations[0]["stablePage"], 1);
        // 隐藏流章不推进累计：第二章仍从 1500 字符处起算。
        assert_eq!(annotations[1]["stablePage"], 2);

        let (markdown, _) = export_markdown(&conn, Some("book-1")).unwrap();
        assert!(markdown.contains("稳定页 1"));
        assert!(markdown.contains("稳定页 2"));
    }

    #[test]
    fn json_export_round_trips_and_reimport_is_idempotent() {
        let source = memory_db();
        seed_book(&source);
        insert(&source, "cfi-1", 0);
        insert(&source, "cfi-2", 2);

        let (json, count) = export_json(&source, Some("book-1")).unwrap();
        assert_eq!(count, 2);

        let target = memory_db();
        seed_book(&target);
        let first = import_json(&target, &json).unwrap();
        assert_eq!(first.imported, 2);
        assert_eq!(first.skipped, 0);
        assert_eq!(first.missing_books, 0);

        let second = import_json(&target, &json).unwrap();
        assert_eq!(second.imported, 0);
        assert_eq!(second.skipped, 2);
        assert_eq!(second.missing_books, 0);
    }

    #[test]
    fn pdf_export_uses_original_page_number() {
        let conn = memory_db();
        db::insert_book(
            &conn,
            &db::NewBook {
                id: "pdf-1",
                title: "PDF 书",
                author: None,
                language: None,
                format: "pdf",
                file_hash: "pdfhash",
                file_name: "book.pdf",
                cover_name: None,
                created_at: 0,
            },
        )
        .unwrap();
        db::insert_annotation(
            &conn,
            &db::NewAnnotation {
                book_id: "pdf-1",
                cfi: "pdf::4",
                section: 4,
                fraction: 0.5,
                chapter: Some("第 5 页"),
                quote: "引用",
                quote_prefix: None,
                quote_suffix: None,
                kind: "highlight",
                style: "highlight",
                color: "yellow",
                note: None,
                anchor: None,
                anchor_kind: None,
            },
        )
        .unwrap();

        let (json, count) = export_json(&conn, Some("pdf-1")).unwrap();
        assert_eq!(count, 1);
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(value["annotations"][0]["stablePage"], 5);

        let (markdown, _) = export_markdown(&conn, Some("pdf-1")).unwrap();
        assert!(markdown.contains("稳定页 5"));
    }

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "glossa-export-{label}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn binary_export_writes_partial_then_renames() {
        let dir = temp_dir("atomic");
        let target = dir.join("annotations.zip");
        let path = target.to_string_lossy().to_string();

        write_binary_atomic(&path, b"first").unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"first");
        assert!(!dir.join("annotations.zip.partial").exists());

        write_binary_atomic(&path, b"second-longer").unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"second-longer");
        assert!(!dir.join("annotations.zip.partial").exists());

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn binary_export_rejects_unsafe_paths_and_oversize() {
        let dir = temp_dir("reject");
        let relative = "relative.zip".to_string();
        assert!(write_binary_atomic(&relative, b"x").is_err());

        let traversal = format!("{}/../escape.zip", dir.to_string_lossy());
        assert!(write_binary_atomic(&traversal, b"x").is_err());

        let missing = dir.join("missing").join("child.zip");
        assert!(write_binary_atomic(&missing.to_string_lossy(), b"x").is_err());

        let too_big = dir.join("big.zip");
        assert!(write_binary_atomic_limited(&too_big.to_string_lossy(), &[0u8; 8], 4).is_err());
        assert!(!too_big.exists());
        assert!(!dir.join("big.zip.partial").exists());

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn export_stats_counts_books_notes_and_time_range() {
        let conn = memory_db();
        seed_book(&conn);
        insert(&conn, "cfi-1", 0);
        insert(&conn, "cfi-2", 2);
        conn.execute(
            "UPDATE annotations SET created_at = 1000 WHERE cfi = 'cfi-1'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE annotations SET created_at = 5000, note = '笔记' WHERE cfi = 'cfi-2'",
            [],
        )
        .unwrap();

        let stats = export_stats(&conn, Some("book-1")).unwrap();
        assert_eq!(stats.books, 1);
        assert_eq!(stats.annotations, 2);
        assert_eq!(stats.with_notes, 1);
        assert_eq!(stats.from, Some(1000));
        assert_eq!(stats.to, Some(5000));

        let library = export_stats(&conn, None).unwrap();
        assert_eq!(library.books, 1);
        assert_eq!(library.annotations, 2);
    }

    #[test]
    fn export_stats_empty_library_and_missing_book() {
        let conn = memory_db();
        seed_book(&conn);

        let stats = export_stats(&conn, None).unwrap();
        assert_eq!(stats.books, 0);
        assert_eq!(stats.annotations, 0);
        assert_eq!(stats.with_notes, 0);
        assert_eq!(stats.from, None);
        assert_eq!(stats.to, None);

        let single = export_stats(&conn, Some("book-1")).unwrap();
        assert_eq!(single.books, 1);
        assert_eq!(single.annotations, 0);

        assert!(export_stats(&conn, Some("missing")).is_err());
    }
}

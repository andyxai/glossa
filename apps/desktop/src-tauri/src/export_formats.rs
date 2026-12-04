//! 四期 S2-2 / S2-3：Anki CSV 与 Obsidian zip 导出。
//!
//! 只做内容生成；Anki 落盘沿用 S2-1 的 `write_text_file`，
//! Obsidian 由宿主 base64 编码后走 `write_binary_file`。

use crate::db;
use crate::export::{export_rows, ExportAnnotation, ExportBook};
use rusqlite::Connection;
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

const HEADER: &str = "#separator:Comma\n#html:true\n#tags column:3\nFront,Back,Tags\n";
const READWISE_HEADER: &str = "Highlight,Title,Author,URL,Note,Location,Highlighted at,Category\n";
const EMPTY_MARK: &str = "暂无标注";
const NO_NOTE: &str = "（无批注）";
const UNCHAPTERED: &str = "未分章";

/// 生成 Anki 可导入的 CSV；返回内容与条目数（条目不包含空态占位行）。
pub fn render_anki_csv(
    conn: &Connection,
    book_id: Option<&str>,
) -> Result<(String, usize), String> {
    let (books, annotations) = export_rows(conn, book_id)?;
    let by_id: HashMap<&str, &ExportBook> =
        books.iter().map(|book| (book.id.as_str(), book)).collect();

    let mut out = String::from(HEADER);
    for row in &annotations {
        let annotation = &row.annotation;
        let book = by_id.get(annotation.book_id.as_str()).copied();

        let front = html_text(&annotation.quote);
        let note = annotation
            .note
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        let mut back = note.map_or_else(|| NO_NOTE.to_string(), html_text);
        back.push_str("<br>——");
        let mut source = format!(
            "《{}》",
            book.map_or("未知书籍", |value| value.title.as_str())
        );
        if let Some(chapter) = annotation
            .chapter
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            source.push_str(" · ");
            source.push_str(chapter);
        }
        if let Some(page) = row.stable_page {
            source.push_str(&format!(" · 稳定页 {page}"));
        }
        back.push_str(&html_text(&source));

        let book_slug = book.map_or_else(|| "book".to_string(), |value| slug(&value.title));
        let tags = format!(
            "glossa::{book_slug} type::{} color::{}",
            tag_part(&annotation.kind),
            tag_part(&annotation.color)
        );
        out.push_str(&csv_row(&[&front, &back, &tags]));
        out.push('\n');
    }
    if annotations.is_empty() {
        out.push_str(EMPTY_MARK);
        out.push_str(",,\n");
    }
    Ok((out, annotations.len()))
}

/// 四期 S2-4：Readwise CSV。返回（内容、导出行数、因书名与文件名都为空而跳过的行数）。
/// 类型与颜色列不在 Readwise 模板内，界面需说明这一限制。
pub fn render_readwise_csv(
    conn: &Connection,
    book_id: Option<&str>,
) -> Result<(String, usize, usize), String> {
    let (books, annotations) = export_rows(conn, book_id)?;
    let by_id: HashMap<&str, &ExportBook> =
        books.iter().map(|book| (book.id.as_str(), book)).collect();
    let file_names = book_file_names(conn)?;

    let mut out = String::from(READWISE_HEADER);
    let mut exported = 0;
    let mut skipped = 0;
    for row in &annotations {
        let annotation = &row.annotation;
        let book = by_id.get(annotation.book_id.as_str()).copied();
        let title = book
            .map(|value| value.title.trim())
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .or_else(|| {
                file_names
                    .get(&annotation.book_id)
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty())
            });
        // Readwise 要求 Title 必填；书名与文件名都缺失时跳过该行并计入 skipped。
        let Some(title) = title else {
            skipped += 1;
            continue;
        };
        let author = book
            .and_then(|value| value.author.as_deref())
            .map(str::trim)
            .unwrap_or("");
        let note = annotation.note.as_deref().map(str::trim).unwrap_or("");
        let location = row
            .stable_page
            .map_or_else(|| annotation.cfi.clone(), |page| format!("stable:{page}"));
        let highlighted_at = iso_utc(annotation.created_at);
        out.push_str(&csv_row(&[
            &annotation.quote,
            &title,
            author,
            "",
            note,
            &location,
            &highlighted_at,
            "books",
        ]));
        out.push('\n');
        exported += 1;
    }
    Ok((out, exported, skipped))
}

fn book_file_names(conn: &Connection) -> Result<HashMap<String, String>, String> {
    let mut statement = conn
        .prepare("SELECT id, file_name FROM books")
        .map_err(|error| format!("准备书名兜底查询失败：{error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| format!("查询书名兜底失败：{error}"))?;
    let mut names = HashMap::new();
    for row in rows {
        let (id, file_name) = row.map_err(|error| format!("读取书名兜底失败：{error}"))?;
        names.insert(id, file_name);
    }
    Ok(names)
}

/// CSV 字段：含逗号、引号或换行时加双引号，内部引号写两次。
fn csv_field(value: &str) -> String {
    if value.contains(|ch: char| matches!(ch, ',' | '"' | '\n' | '\r')) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

fn csv_row(fields: &[&str]) -> String {
    fields
        .iter()
        .map(|field| csv_field(field))
        .collect::<Vec<_>>()
        .join(",")
}

/// Anki 背面启用 HTML：只转义 `& < > "`，换行转 `<br>`。
fn html_text(value: &str) -> String {
    let escaped = value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;");
    escaped
        .replace("\r\n", "<br>")
        .replace('\n', "<br>")
        .replace('\r', "<br>")
}

fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0x3040..=0x30FF | 0xAC00..=0xD7AF
    )
}

/// 标签/目录名用的 slug：保留字母数字与 CJK，其余折叠为 `-`。
fn slug(value: &str) -> String {
    let mut out = String::new();
    let mut pending_dash = false;
    for ch in value.trim().chars() {
        if ch.is_ascii_alphanumeric() || is_cjk(ch) {
            if pending_dash && !out.is_empty() {
                out.push('-');
            }
            out.push(ch.to_ascii_lowercase());
            pending_dash = false;
        } else if !out.is_empty() {
            pending_dash = true;
        }
    }
    if out.is_empty() {
        "book".to_string()
    } else {
        out
    }
}

fn tag_part(value: &str) -> String {
    let cleaned = slug(value);
    if cleaned == "book" {
        "unknown".to_string()
    } else {
        cleaned
    }
}

/// 本机时间戳：返回（日期 `YYYY-MM-DD`，完整 `YYYY-MM-DD HH:MM:SS`）。
pub fn local_export_stamp(conn: &Connection) -> (String, String) {
    let full = conn
        .query_row(
            "SELECT strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime')",
            [],
            |row| row.get::<_, String>(0),
        )
        .unwrap_or_else(|_| "1970-01-01 00:00:00".to_string());
    let date = full
        .split_once(' ')
        .map_or_else(|| full.clone(), |(date, _)| date.to_string());
    (date, full)
}

/// 生成 Obsidian vault zip：根目录 `Glossa-<日期>/`，`_index.md` + 每书每章一个 Markdown。
/// 返回 zip 字节与标注条数；zip 内文件名均为 UTF-8，deflate 压缩，不打包图片。
pub fn render_obsidian_zip(
    conn: &Connection,
    book_id: Option<&str>,
    date_label: &str,
    generated_at: &str,
) -> Result<(Vec<u8>, usize), String> {
    let (books, annotations) = export_rows(conn, book_id)?;
    let mut by_book: HashMap<&str, Vec<&ExportAnnotation>> = HashMap::new();
    for row in &annotations {
        by_book
            .entry(row.annotation.book_id.as_str())
            .or_default()
            .push(row);
    }

    let root = format!("Glossa-{date_label}");
    let mut index = String::from("# Glossa 标注导出\n\n");
    index.push_str(&format!("- 导出时间：{generated_at}\n"));
    index.push_str(&format!("- 标注数：{}\n", annotations.len()));
    if annotations.is_empty() {
        index.push_str("\n暂无标注。\n");
    }

    let mut files: Vec<(String, String)> = Vec::new();
    let mut used_book_names: HashSet<String> = HashSet::new();
    for book in &books {
        let Some(rows) = by_book.get(book.id.as_str()) else {
            continue;
        };
        if rows.is_empty() {
            continue;
        }

        let book_dir = unique_name(&mut used_book_names, &slug(&book.title));
        index.push_str(&format!("\n## {}\n\n", book.title));
        if let Some(author) = book
            .author
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            index.push_str(&format!("- 作者：{author}\n"));
        }
        let with_notes = rows.iter().filter(|row| has_note(row)).count();
        index.push_str(&format!(
            "- 标注：{} 条（含笔记 {} 条）\n\n### 章节\n\n",
            rows.len(),
            with_notes
        ));

        // 导出查询已按 section/fraction/createdAt 排序，这里只按章节名首次出现分组。
        let mut chapter_order: Vec<String> = Vec::new();
        let mut chapter_rows: HashMap<String, Vec<&ExportAnnotation>> = HashMap::new();
        for row in rows {
            let chapter = chapter_name(&row.annotation);
            if !chapter_rows.contains_key(&chapter) {
                chapter_order.push(chapter.clone());
            }
            chapter_rows.entry(chapter).or_default().push(row);
        }

        let mut used_chapter_names: HashSet<String> = HashSet::new();
        for chapter in chapter_order {
            let rows = &chapter_rows[&chapter];
            let file_name = format!(
                "{}.md",
                unique_name(&mut used_chapter_names, &slug(&chapter))
            );
            index.push_str(&format!(
                "- [[{book_dir}/{}|{}]]（{} 条）\n",
                file_name.trim_end_matches(".md"),
                chapter,
                rows.len()
            ));
            files.push((
                format!("{root}/{book_dir}/{file_name}"),
                chapter_markdown(book, &chapter, rows),
            ));
        }
    }

    files.insert(0, (format!("{root}/_index.md"), index));

    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o644);
    for (name, content) in files {
        writer
            .start_file(name, options)
            .map_err(|error| format!("生成 Obsidian 导出失败：{error}"))?;
        writer
            .write_all(content.as_bytes())
            .map_err(|error| format!("生成 Obsidian 导出失败：{error}"))?;
    }
    let bytes = writer
        .finish()
        .map_err(|error| format!("生成 Obsidian 导出失败：{error}"))?
        .into_inner();
    Ok((bytes, annotations.len()))
}

fn chapter_name(annotation: &db::Annotation) -> String {
    annotation
        .chapter
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(UNCHAPTERED)
        .to_string()
}

fn has_note(row: &ExportAnnotation) -> bool {
    row.annotation
        .note
        .as_deref()
        .map(str::trim)
        .is_some_and(|value| !value.is_empty())
}

/// 章节/书籍目录重名时追加 `-2`、`-3`，不覆盖已有文件。
fn unique_name(used: &mut HashSet<String>, base: &str) -> String {
    if used.insert(base.to_string()) {
        return base.to_string();
    }
    let mut index = 2;
    loop {
        let candidate = format!("{base}-{index}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
        index += 1;
    }
}

fn chapter_markdown(book: &ExportBook, chapter: &str, rows: &[&ExportAnnotation]) -> String {
    let mut out = String::from("---\n");
    out.push_str(&format!("title: {}\n", yaml_string(&book.title)));
    out.push_str(&format!(
        "author: {}\n",
        yaml_string(book.author.as_deref().unwrap_or(""))
    ));
    out.push_str(&format!("chapter: {}\n", yaml_string(chapter)));
    out.push_str("annotations:\n");
    for row in rows {
        let annotation = &row.annotation;
        out.push_str(&format!(
            "  - annotationId: {}\n",
            yaml_string(&annotation.id)
        ));
        out.push_str(&format!("    cfi: {}\n", yaml_string(&annotation.cfi)));
        if let Some(page) = row.stable_page {
            out.push_str(&format!("    stablePage: {page}\n"));
        }
        out.push_str(&format!("    type: {}\n", yaml_string(&annotation.kind)));
        out.push_str(&format!("    color: {}\n", yaml_string(&annotation.color)));
        out.push_str(&format!(
            "    createdAt: {}\n",
            yaml_string(&iso_utc(annotation.created_at))
        ));
        out.push_str(&format!(
            "    updatedAt: {}\n",
            yaml_string(&iso_utc(annotation.updated_at))
        ));
    }
    out.push_str("---\n\n");
    out.push_str(&format!("# {chapter}\n\n"));

    for (index, row) in rows.iter().enumerate() {
        if index > 0 {
            out.push_str("\n---\n\n");
        }
        let quote = row.annotation.quote.trim_end();
        for line in quote.lines() {
            out.push_str("> ");
            out.push_str(line);
            out.push('\n');
        }
        if let Some(note) = row
            .annotation
            .note
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            out.push('\n');
            out.push_str(note);
            out.push('\n');
        }
    }
    out
}

/// YAML 字符串统一双引号，转义 `\` 与 `"`，换行折叠为空格。
fn yaml_string(value: &str) -> String {
    let folded = value
        .replace("\r\n", " ")
        .replace('\n', " ")
        .replace('\r', " ");
    format!("\"{}\"", folded.replace('\\', "\\\\").replace('"', "\\\""))
}

fn iso_utc(millis: i64) -> String {
    let seconds = millis.div_euclid(1000);
    let days = seconds.div_euclid(86_400);
    let rem = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

/// Howard Hinnant 的 civil_from_days，避免为导出引入日期库。
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if month <= 2 { year + 1 } else { year }, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        db::migrate(&conn).unwrap();
        conn
    }

    fn seed_pdf_book(conn: &Connection) {
        db::insert_book(
            conn,
            &db::NewBook {
                id: "pdf-1",
                title: "测试书, 第一卷",
                author: Some("作者"),
                language: None,
                format: "pdf",
                file_hash: "hash",
                file_name: "book.pdf",
                cover_name: None,
                created_at: 0,
            },
        )
        .unwrap();
    }

    fn insert(conn: &Connection, cfi: &str, page: i64, quote: &str, note: Option<&str>) {
        insert_in_chapter(conn, cfi, page, "第 5 页", quote, note);
    }

    fn insert_in_chapter(
        conn: &Connection,
        cfi: &str,
        page: i64,
        chapter: &str,
        quote: &str,
        note: Option<&str>,
    ) {
        db::insert_annotation(
            conn,
            &db::NewAnnotation {
                book_id: "pdf-1",
                cfi,
                section: page - 1,
                fraction: 0.1,
                chapter: Some(chapter),
                quote,
                quote_prefix: None,
                quote_suffix: None,
                kind: "highlight",
                style: "highlight",
                color: "yellow",
                note,
                anchor: None,
                anchor_kind: None,
            },
        )
        .unwrap();
    }

    fn read_zip(bytes: &[u8]) -> HashMap<String, String> {
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes.to_vec())).unwrap();
        let mut files = HashMap::new();
        for index in 0..archive.len() {
            let mut file = archive.by_index(index).unwrap();
            if file.is_dir() {
                continue;
            }
            let name = file.name().to_string();
            let mut content = String::new();
            std::io::Read::read_to_string(&mut file, &mut content).unwrap();
            files.insert(name, content);
        }
        files
    }

    #[test]
    fn csv_and_html_escaping() {
        assert_eq!(csv_field("plain"), "plain");
        assert_eq!(csv_field("a,b"), "\"a,b\"");
        assert_eq!(csv_field("say \"hi\""), "\"say \"\"hi\"\"\"");
        assert_eq!(csv_field("line1\nline2"), "\"line1\nline2\"");
        assert_eq!(
            html_text("a & b <c> \"d\"\nnext"),
            "a &amp; b &lt;c&gt; &quot;d&quot;<br>next"
        );
    }

    #[test]
    fn slug_keeps_cjk_and_collapses_punctuation() {
        assert_eq!(slug("第 3 章：Hello, World!"), "第-3-章-hello-world");
        assert_eq!(slug("A/B"), "a-b");
        assert_eq!(slug("!!!"), "book");
        assert_eq!(tag_part(""), "unknown");
    }

    #[test]
    fn renders_instruction_header_rows_and_tags() {
        let conn = memory_db();
        seed_pdf_book(&conn);
        insert(&conn, "pdf::4", 5, "原文, 带逗号", Some("批注 \"引号\""));
        insert(&conn, "pdf::5", 6, "第二条", None);

        let (csv, count) = render_anki_csv(&conn, Some("pdf-1")).unwrap();
        assert_eq!(count, 2);
        assert!(csv.starts_with("#separator:Comma\n#html:true\n#tags column:3\nFront,Back,Tags\n"));
        assert!(csv.contains("\"原文, 带逗号\""));
        assert!(csv.contains("批注 &quot;引号&quot;<br>——《测试书, 第一卷》 · 第 5 页 · 稳定页 5"));
        assert!(csv.contains("（无批注）<br>——《测试书, 第一卷》 · 第 5 页 · 稳定页 6"));
        assert!(csv.contains("glossa::测试书-第一卷 type::highlight color::yellow"));
        assert_eq!(csv.lines().count(), 6);
    }

    #[test]
    fn empty_export_is_still_valid_csv() {
        let conn = memory_db();
        seed_pdf_book(&conn);
        let (csv, count) = render_anki_csv(&conn, Some("pdf-1")).unwrap();
        assert_eq!(count, 0);
        assert_eq!(
            csv,
            "#separator:Comma\n#html:true\n#tags column:3\nFront,Back,Tags\n暂无标注,,\n"
        );
    }

    #[test]
    fn iso_utc_formats_epoch_and_future_time() {
        assert_eq!(iso_utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso_utc(1_793_000_000_000), "2026-10-26T07:33:20Z");
        assert_eq!(iso_utc(86_400_000 + 3_661_000), "1970-01-02T01:01:01Z");
    }

    #[test]
    fn obsidian_zip_contains_index_and_chapter_files() {
        let conn = memory_db();
        seed_pdf_book(&conn);
        insert_in_chapter(
            &conn,
            "pdf::4",
            5,
            "第 3 章",
            "原文一\n第二行",
            Some("批注 \"A\""),
        );
        insert_in_chapter(&conn, "pdf::5", 6, "第 3 章", "原文二", None);
        insert_in_chapter(&conn, "pdf::6", 7, "第 4 章", "原文三", Some("批注 B"));

        let (bytes, count) =
            render_obsidian_zip(&conn, Some("pdf-1"), "2026-11-08", "2026-11-08 10:00:00").unwrap();
        assert_eq!(count, 3);
        let files = read_zip(&bytes);
        assert_eq!(files.len(), 3);

        let index = &files["Glossa-2026-11-08/_index.md"];
        assert!(index.contains("# Glossa 标注导出"));
        assert!(index.contains("- 标注数：3"));
        assert!(index.contains("## 测试书, 第一卷"));
        assert!(index.contains("- 作者：作者"));
        assert!(index.contains("- 标注：3 条（含笔记 2 条）"));
        assert!(index.contains("[[测试书-第一卷/第-3-章|第 3 章]]（2 条）"));
        assert!(index.contains("[[测试书-第一卷/第-4-章|第 4 章]]（1 条）"));

        let chapter = &files["Glossa-2026-11-08/测试书-第一卷/第-3-章.md"];
        assert!(chapter.starts_with("---\ntitle: \"测试书, 第一卷\"\nauthor: \"作者\"\nchapter: \"第 3 章\"\nannotations:\n"));
        assert!(chapter.contains("    stablePage: 5"));
        assert!(chapter.contains("    type: \"highlight\""));
        assert!(chapter.contains("    color: \"yellow\""));
        assert!(chapter.contains("> 原文一\n> 第二行\n"));
        assert!(chapter.contains("批注 \"A\""));
        assert!(chapter.contains("> 原文二\n"));
        assert_eq!(chapter.matches("annotationId:").count(), 2);
    }

    #[test]
    fn obsidian_zip_dedupes_chapter_names_and_marks_missing_chapter() {
        let conn = memory_db();
        seed_pdf_book(&conn);
        insert_in_chapter(&conn, "pdf::4", 5, "第 3 章", "原文一", None);
        insert_in_chapter(&conn, "pdf::5", 6, "第-3-章", "原文二", None);

        let (bytes, count) =
            render_obsidian_zip(&conn, Some("pdf-1"), "2026-11-08", "2026-11-08 10:00:00").unwrap();
        assert_eq!(count, 2);
        let files = read_zip(&bytes);
        assert!(files.contains_key("Glossa-2026-11-08/测试书-第一卷/第-3-章.md"));
        assert!(files.contains_key("Glossa-2026-11-08/测试书-第一卷/第-3-章-2.md"));

        // 另一本只有无章节标注的书：落到「未分章.md」。
        let other = memory_db();
        seed_pdf_book(&other);
        insert_in_chapter(&other, "pdf::6", 7, "", "无章节", None);
        let (bytes, _) =
            render_obsidian_zip(&other, Some("pdf-1"), "2026-11-08", "2026-11-08 10:00:00")
                .unwrap();
        assert!(read_zip(&bytes).contains_key("Glossa-2026-11-08/测试书-第一卷/未分章.md"));
    }

    fn seed_book(
        conn: &Connection,
        id: &str,
        title: &str,
        author: Option<&str>,
        format: &str,
        file_name: &str,
    ) {
        let file_hash = format!("hash-{id}");
        db::insert_book(
            conn,
            &db::NewBook {
                id,
                title,
                author,
                language: None,
                format,
                file_hash: &file_hash,
                file_name,
                cover_name: None,
                created_at: 0,
            },
        )
        .unwrap();
    }

    fn insert_for(
        conn: &Connection,
        book_id: &str,
        cfi: &str,
        chapter: &str,
        quote: &str,
        note: Option<&str>,
    ) {
        db::insert_annotation(
            conn,
            &db::NewAnnotation {
                book_id,
                cfi,
                section: 0,
                fraction: 0.1,
                chapter: Some(chapter),
                quote,
                quote_prefix: None,
                quote_suffix: None,
                kind: "highlight",
                style: "highlight",
                color: "yellow",
                note,
                anchor: None,
                anchor_kind: None,
            },
        )
        .unwrap();
    }

    #[test]
    fn readwise_renders_fixed_columns_and_escapes_fields() {
        let conn = memory_db();
        seed_pdf_book(&conn);
        insert(&conn, "pdf::4", 5, "原文, 带逗号", Some("批注 \"引号\""));
        insert(&conn, "pdf::5", 6, "第二条", None);
        conn.execute("UPDATE annotations SET created_at = 0", [])
            .unwrap();

        let (csv, count, skipped) = render_readwise_csv(&conn, Some("pdf-1")).unwrap();
        assert_eq!((count, skipped), (2, 0));
        assert!(
            csv.starts_with("Highlight,Title,Author,URL,Note,Location,Highlighted at,Category\n")
        );
        let lines: Vec<&str> = csv.lines().collect();
        assert_eq!(lines.len(), 3);
        assert_eq!(
            lines[1],
            "\"原文, 带逗号\",\"测试书, 第一卷\",作者,,\"批注 \"\"引号\"\"\",stable:5,1970-01-01T00:00:00Z,books"
        );
        assert_eq!(
            lines[2],
            "第二条,\"测试书, 第一卷\",作者,,,stable:6,1970-01-01T00:00:00Z,books"
        );
    }

    #[test]
    fn readwise_falls_back_to_file_name_and_skips_untitled_rows() {
        let conn = memory_db();
        seed_book(&conn, "no-title", "", None, "epub", "fallback.epub");
        insert_for(
            &conn,
            "no-title",
            "epubcfi(/6/14!/4/2/2)",
            "第一章",
            "没有书名的原文",
            None,
        );
        seed_book(&conn, "blank-title", "", None, "epub", "   ");
        insert_for(
            &conn,
            "blank-title",
            "epubcfi(/6/2!/4/2/2)",
            "第二章",
            "应被跳过",
            None,
        );

        let (csv, count, skipped) = render_readwise_csv(&conn, None).unwrap();
        assert_eq!((count, skipped), (1, 1));
        assert!(csv.contains("fallback.epub"));
        // 非 PDF 书没有稳定页，Location 回落到 CFI。
        assert!(csv.contains("epubcfi(/6/14!/4/2/2)"));
        assert!(!csv.contains("应被跳过"));
    }

    #[test]
    fn readwise_empty_export_is_header_only() {
        let conn = memory_db();
        seed_pdf_book(&conn);
        let (csv, count, skipped) = render_readwise_csv(&conn, Some("pdf-1")).unwrap();
        assert_eq!((count, skipped), (0, 0));
        assert_eq!(csv, READWISE_HEADER);
    }

    #[test]
    fn empty_obsidian_export_has_index_only() {
        let conn = memory_db();
        seed_pdf_book(&conn);
        let (bytes, count) =
            render_obsidian_zip(&conn, Some("pdf-1"), "2026-11-08", "2026-11-08 10:00:00").unwrap();
        assert_eq!(count, 0);
        let files = read_zip(&bytes);
        assert_eq!(files.len(), 1);
        let index = &files["Glossa-2026-11-08/_index.md"];
        assert!(index.contains("- 标注数：0"));
        assert!(index.contains("暂无标注。"));
    }
}

use crate::db;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalImportReport {
    pub imported: usize,
    /** 导入条目中按原文重新定位到章节的条数。 */
    pub rematched: usize,
    /** 已匹配书籍但原文不在章节里，无法定位。 */
    pub unresolved: usize,
    /** 同一位置已有本地标注，默认保留本地。 */
    pub conflicts: usize,
    /** 重复导入或同一内容已存在。 */
    pub skipped: usize,
    /** 本地书库没有对应书籍。 */
    pub missing_books: usize,
    pub conflicts_detail: Vec<ExternalConflict>,
    /** 未定位条目明细：缺书或原文不在章节里。 */
    pub unresolved_detail: Vec<ExternalUnresolved>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalUnresolved {
    pub id: String,
    pub book_title: String,
    pub chapter: Option<String>,
    pub quote: String,
    /** missing_book | not_in_text */
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalConflict {
    pub id: String,
    pub book_title: String,
    pub chapter: Option<String>,
    pub quote: String,
    pub local_quote: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredItem {
    book_title: String,
    #[serde(default)]
    book_author: Option<String>,
    quote: String,
    #[serde(default)]
    external_id: String,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    color: Option<String>,
    #[serde(default)]
    cfi: Option<String>,
    #[serde(default)]
    chapter: Option<String>,
    #[serde(default)]
    created_at: Option<i64>,
    /// 原始条目，保留用于排错与重导。
    #[serde(default)]
    original: Value,
}

impl StoredItem {
    fn from_parts(
        book_title: &str,
        book_author: Option<&str>,
        quote: &str,
        external_id: String,
        original: &Value,
    ) -> Option<Self> {
        let quote = quote.trim();
        if quote.is_empty() || book_title.trim().is_empty() {
            return None;
        }
        Some(Self {
            book_title: book_title.trim().to_string(),
            book_author: book_author
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_string),
            quote: quote.to_string(),
            external_id,
            note: None,
            color: None,
            cfi: None,
            chapter: None,
            created_at: None,
            original: original.clone(),
        })
    }

    fn with_note(mut self, note: Option<&str>) -> Self {
        self.note = note
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        self
    }

    fn with_color(mut self, color: Option<&str>) -> Self {
        self.color = color
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        self
    }

    fn with_cfi(mut self, cfi: Option<&str>) -> Self {
        self.cfi = cfi
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        self
    }

    fn with_chapter(mut self, chapter: Option<&str>) -> Self {
        self.chapter = chapter
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        self
    }

    fn with_created_at(mut self, created_at: Option<i64>) -> Self {
        self.created_at = created_at.map(normalize_millis);
        self
    }
}

fn normalize_millis(value: i64) -> i64 {
    if value > 1_000_000_000_000 {
        value
    } else if value > 1_000_000_000 {
        value * 1000
    } else {
        value
    }
}

fn field<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|key| value.get(*key).and_then(Value::as_str))
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

fn numeric_field(value: &Value, keys: &[&str]) -> Option<i64> {
    keys.iter()
        .find_map(|key| value.get(*key).and_then(Value::as_i64))
}

fn short_hash(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())[..24].to_string()
}

fn fallback_id(source: &str, title: &str, quote: &str, chapter: Option<&str>) -> String {
    format!(
        "{}-{}",
        source,
        short_hash(&format!(
            "{}|{}|{}",
            title,
            quote,
            chapter.unwrap_or_default()
        ))
    )
}

fn normalized_color(value: Option<&str>) -> Option<&str> {
    value.map(|color| match color.trim().to_ascii_lowercase().as_str() {
        "green" => "green",
        "blue" => "blue",
        "pink" => "pink",
        "purple" => "purple",
        _ => "yellow",
    })
}

/* ---------- Readwise ---------- */

fn readwise_item(highlight: &Value, title: &str, author: Option<&str>) -> Option<StoredItem> {
    let quote = field(highlight, &["text", "content", "quote"])?;
    let location = field(highlight, &["location"]);
    let external_id = field(highlight, &["id", "highlight_id", "bookmark_id"])
        .map(str::to_string)
        .unwrap_or_else(|| fallback_id("readwise", title, quote, location));
    let item = StoredItem::from_parts(title, author, quote, external_id, highlight)?
        .with_note(field(highlight, &["note", "notes"]))
        .with_color(normalized_color(field(highlight, &["color"])))
        .with_chapter(field(highlight, &["chapter_title", "chapter"]));
    Some(item)
}

fn parse_readwise(value: &Value) -> Vec<StoredItem> {
    let mut items = Vec::new();
    let books = value
        .get("books")
        .and_then(Value::as_array)
        .or_else(|| value.as_array());
    if let Some(books) = books {
        for book in books {
            let title = field(book, &["title", "book_title", "bookTitle"]);
            let author = field(book, &["author", "book_author", "bookAuthor"]);
            if let Some(highlights) = book.get("highlights").and_then(Value::as_array) {
                let Some(title) = title else { continue };
                for highlight in highlights {
                    if let Some(item) = readwise_item(highlight, title, author) {
                        items.push(item);
                    }
                }
                continue;
            }
            // 扁平的结果列表：每条形如 { text, title, author }。
            if let Some(title) = title.or_else(|| field(book, &["bookName"])) {
                if let Some(item) = readwise_item(book, title, author) {
                    items.push(item);
                }
            }
        }
        return items;
    }
    if let Some(results) = value.get("results").and_then(Value::as_array) {
        for result in results {
            let Some(title) = field(result, &["title", "book_title", "bookTitle"]) else {
                continue;
            };
            let author = field(result, &["author", "book_author", "bookAuthor"]);
            if let Some(item) = readwise_item(result, title, author) {
                items.push(item);
            }
        }
    }
    items
}

/* ---------- foliate ---------- */

fn foliate_item(annotation: &Value, title: &str, author: Option<&str>) -> Option<StoredItem> {
    let quote = field(annotation, &["text", "content", "quote"])?;
    let cfi = field(annotation, &["value", "cfi"]).filter(|value| value.starts_with("epubcfi("));
    let external_id = field(annotation, &["id"])
        .map(str::to_string)
        .or_else(|| cfi.map(str::to_string))
        .unwrap_or_else(|| fallback_id("foliate", title, quote, None));
    Some(
        StoredItem::from_parts(title, author, quote, external_id, annotation)?
            .with_note(field(annotation, &["note"]))
            .with_color(normalized_color(field(annotation, &["color"])))
            .with_cfi(cfi)
            .with_chapter(field(annotation, &["chapter", "chapterLabel"]))
            .with_created_at(numeric_field(annotation, &["created", "createdAt"])),
    )
}

fn parse_foliate(value: &Value) -> Vec<StoredItem> {
    let book = value.get("book").unwrap_or(&Value::Null);
    let title = field(book, &["title"]).or_else(|| field(value, &["bookTitle", "title"]));
    let author = field(book, &["author"]).or_else(|| field(value, &["bookAuthor", "author"]));
    let annotations = value
        .get("annotations")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut items = Vec::new();
    for annotation in &annotations {
        let item_title = title
            .or_else(|| field(annotation, &["bookTitle", "title"]))
            .unwrap_or_default();
        if item_title.is_empty() {
            continue;
        }
        let item_author = author.or_else(|| field(annotation, &["bookAuthor", "author"]));
        if let Some(item) = foliate_item(annotation, item_title, item_author) {
            items.push(item);
        }
    }
    items
}

/* ---------- 微信读书 ---------- */

fn weread_item(
    mark: &Value,
    title: &str,
    author: Option<&str>,
    index: usize,
) -> Option<StoredItem> {
    let quote = field(mark, &["markText", "text", "highlight", "quote", "content"])?;
    let note = field(mark, &["note", "thoughts"]).or_else(|| {
        if field(mark, &["markText", "highlight", "quote"]).is_some() {
            field(mark, &["content"])
        } else {
            None
        }
    });
    let external_id = field(mark, &["bookmarkId", "markId", "id", "bookmark_id"])
        .map(str::to_string)
        .unwrap_or_else(|| {
            format!(
                "{}-{}",
                fallback_id(
                    "weread",
                    title,
                    quote,
                    field(mark, &["chapterName", "chapter"])
                ),
                index
            )
        });
    Some(
        StoredItem::from_parts(title, author, quote, external_id, mark)?
            .with_note(note)
            .with_chapter(field(mark, &["chapterName", "chapter"]))
            .with_created_at(numeric_field(mark, &["createTime", "createdAt", "time"])),
    )
}

fn parse_weread_json(value: &Value) -> Vec<StoredItem> {
    let book = value.get("book").or_else(|| value.get("bookInfo"));
    let title = book
        .and_then(|book| field(book, &["title", "bookName", "name"]))
        .or_else(|| field(value, &["bookTitle", "bookName", "title"]));
    let author = book
        .and_then(|book| field(book, &["author", "bookAuthor"]))
        .or_else(|| field(value, &["bookAuthor", "author"]));
    let marks = ["bookmarks", "marks", "notes", "highlights"]
        .iter()
        .find_map(|key| value.get(*key).and_then(Value::as_array));
    let (Some(title), Some(marks)) = (title, marks) else {
        return Vec::new();
    };
    marks
        .iter()
        .enumerate()
        .filter_map(|(index, mark)| weread_item(mark, title, author, index))
        .collect()
}

fn parse_weread_text(text: &str) -> Vec<StoredItem> {
    let mut items = Vec::new();
    let mut title = String::new();
    let mut chapter: Option<String> = None;
    let mut pending_quote: Option<String> = None;

    let flush = |items: &mut Vec<StoredItem>,
                 title: &str,
                 chapter: &mut Option<String>,
                 pending: &mut Option<String>| {
        if let Some(quote) = pending.take() {
            if let Some(item) = StoredItem::from_parts(
                title,
                None,
                &quote,
                fallback_id("weread", title, &quote, chapter.as_deref()),
                &json!({ "text": quote, "chapter": chapter }),
            ) {
                items.push(item.with_chapter(chapter.as_deref()));
            }
        }
    };

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            flush(&mut items, &title, &mut chapter, &mut pending_quote);
            continue;
        }
        if title.is_empty() {
            if let (Some(start), Some(end)) = (line.find('《'), line.rfind('》')) {
                let inner = start + '《'.len_utf8();
                if end >= inner {
                    title = line[inner..end].trim().to_string();
                    continue;
                }
            }
            if let Some(value) = line
                .strip_prefix("书名：")
                .or_else(|| line.strip_prefix("书名:"))
            {
                title = value.trim().to_string();
                continue;
            }
        }
        if line.starts_with('#') || line.starts_with('◆') || line.starts_with('■') {
            flush(&mut items, &title, &mut chapter, &mut pending_quote);
            chapter = Some(
                line.trim_start_matches('#')
                    .trim_start_matches('◆')
                    .trim_start_matches('■')
                    .trim()
                    .to_string(),
            )
            .filter(|value| !value.is_empty());
            continue;
        }
        let quote = line
            .strip_prefix('>')
            .or_else(|| line.strip_prefix("原文："))
            .or_else(|| line.strip_prefix("原文:"))
            .or_else(|| line.strip_prefix("- "))
            .map(str::trim)
            .filter(|value| !value.is_empty());
        if let Some(quote) = quote {
            if let Some(previous) = pending_quote.as_mut() {
                previous.push(' ');
                previous.push_str(quote);
            } else {
                pending_quote = Some(quote.to_string());
            }
            continue;
        }
        if line.starts_with("想法：") || line.starts_with("想法:") {
            continue;
        }
    }
    flush(&mut items, &title, &mut chapter, &mut pending_quote);
    items
}

/* ---------- 格式检测 ---------- */

fn looks_foliate(value: &Value) -> bool {
    let Some(annotations) = value.get("annotations").and_then(Value::as_array) else {
        return false;
    };
    annotations.iter().any(|annotation| {
        annotation.get("value").is_some()
            && (annotation.get("text").is_some() || annotation.get("note").is_some())
    })
}

fn looks_weread(value: &Value) -> bool {
    ["bookmarks", "marks", "notes"]
        .iter()
        .any(|key| value.get(*key).and_then(Value::as_array).is_some())
}

fn parse_json(value: &Value) -> Result<(&'static str, Vec<StoredItem>), String> {
    if looks_weread(value) {
        return Ok(("weread", parse_weread_json(value)));
    }
    if looks_foliate(value) {
        return Ok(("foliate", parse_foliate(value)));
    }
    if value.get("books").is_some()
        || value.get("results").is_some()
        || value
            .as_array()
            .is_some_and(|items| items.iter().any(|item| item.get("highlights").is_some()))
    {
        return Ok(("readwise", parse_readwise(value)));
    }
    if value.get("annotations").is_some() {
        return Ok(("foliate", parse_foliate(value)));
    }
    if value.as_array().is_some() {
        return Ok(("readwise", parse_readwise(value)));
    }
    Err("无法识别的标注文件格式".to_string())
}

/* ---------- 匹配与入库 ---------- */

struct ChapterText {
    idx: i64,
    label: String,
    hidden_flow: bool,
    char_count: i64,
    text: String,
}

fn load_chapter_texts(conn: &Connection, book_id: &str) -> Result<Vec<ChapterText>, String> {
    let mut statement = conn
        .prepare(
            "SELECT c.idx, COALESCE(c.label, ''), c.hidden_flow, c.char_count,
                    COALESCE(t.text, '')
             FROM chapters c
             LEFT JOIN chapter_text t ON t.chapter_id = c.id
             WHERE c.book_id = ?1
             ORDER BY c.idx ASC",
        )
        .map_err(|error| format!("读取章节失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], |row| {
            Ok(ChapterText {
                idx: row.get(0)?,
                label: row.get(1)?,
                hidden_flow: row.get::<_, i64>(2)? != 0,
                char_count: row.get(3)?,
                text: row.get(4)?,
            })
        })
        .map_err(|error| format!("读取章节失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取章节失败：{error}"))
}

fn squash(value: &str) -> String {
    value.chars().filter(|ch| !ch.is_whitespace()).collect()
}

struct QuoteLocation {
    idx: i64,
    label: String,
    fraction: f64,
}

fn locate_quote(quote: &str, chapters: &[ChapterText]) -> Option<QuoteLocation> {
    let needle = squash(quote);
    if needle.is_empty() {
        return None;
    }
    let total_visible: i64 = chapters
        .iter()
        .filter(|chapter| !chapter.hidden_flow)
        .map(|chapter| chapter.char_count.max(0))
        .sum();
    let mut cumulative = 0_i64;

    for chapter in chapters {
        let mut squashed = String::new();
        let mut positions = Vec::new();
        for (offset, ch) in chapter.text.chars().enumerate() {
            if ch.is_whitespace() {
                continue;
            }
            squashed.push(ch);
            positions.push(offset);
        }
        if let Some(byte_index) = squashed.find(&needle) {
            let char_index = squashed[..byte_index].chars().count();
            let char_offset = positions.get(char_index).copied().unwrap_or(0) as i64;
            let fraction = if total_visible > 0 {
                ((cumulative + char_offset) as f64 / total_visible as f64).clamp(0.0, 1.0)
            } else {
                0.0
            };
            return Some(QuoteLocation {
                idx: chapter.idx,
                label: chapter.label.clone(),
                fraction,
            });
        }
        if !chapter.hidden_flow {
            cumulative += chapter.char_count.max(0);
        }
    }
    None
}

fn normalize_name(value: &str) -> String {
    value
        .chars()
        .filter(|ch| ch.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn match_book<'a>(
    books: &'a [db::Book],
    title: &str,
    author: Option<&str>,
) -> Option<&'a db::Book> {
    let needle = normalize_name(title);
    if needle.is_empty() {
        return None;
    }
    let author = author.map(normalize_name).filter(|value| !value.is_empty());
    let mut best: Option<(i32, &db::Book)> = None;
    for book in books {
        let candidate = normalize_name(&book.title);
        let mut score = 0;
        if candidate == needle {
            score = 100;
        } else if candidate.contains(&needle) || needle.contains(&candidate) {
            score = 70;
        }
        if score == 0 {
            continue;
        }
        if let Some(author) = author.as_deref() {
            let book_author = book
                .author
                .as_deref()
                .map(normalize_name)
                .unwrap_or_default();
            if !book_author.is_empty() && book_author == author {
                score += 10;
            }
        }
        if best.map_or(true, |(current, _)| score > current) {
            best = Some((score, book));
        }
    }
    best.map(|(_, book)| book)
}

struct ExistingAnnotation {
    id: String,
    section: i64,
    quote: String,
    source: String,
}

fn load_existing(conn: &Connection, book_id: &str) -> Result<Vec<ExistingAnnotation>, String> {
    let mut statement = conn
        .prepare(
            "SELECT id, section, quote, source FROM annotations
             WHERE book_id = ?1 AND deleted_at IS NULL",
        )
        .map_err(|error| format!("读取标注失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], |row| {
            Ok(ExistingAnnotation {
                id: row.get(0)?,
                section: row.get(1)?,
                quote: row.get(2)?,
                source: row.get(3)?,
            })
        })
        .map_err(|error| format!("读取标注失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取标注失败：{error}"))
}

fn external_row_status(
    conn: &Connection,
    id: &str,
) -> Result<Option<(String, Option<String>)>, String> {
    conn.query_row(
        "SELECT status, annotation_id FROM external_annotations WHERE id = ?1",
        params![id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
    .map_err(|error| format!("读取导入记录失败：{error}"))
}

use rusqlite::OptionalExtension;

fn upsert_external_row(
    conn: &Connection,
    id: &str,
    source: &str,
    external_id: &str,
    book_id: Option<&str>,
    annotation_id: Option<&str>,
    raw_json: &str,
    status: &str,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO external_annotations
            (id, source, external_id, book_id, annotation_id, raw_json, status, imported_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(id) DO UPDATE SET
            book_id = COALESCE(excluded.book_id, external_annotations.book_id),
            annotation_id = COALESCE(excluded.annotation_id, external_annotations.annotation_id),
            raw_json = excluded.raw_json,
            status = excluded.status",
        params![
            id,
            source,
            external_id,
            book_id,
            annotation_id,
            raw_json,
            status,
            crate::now_millis()
        ],
    )
    .map_err(|error| format!("写入导入记录失败：{error}"))?;
    Ok(())
}

fn insert_external_annotation(
    conn: &Connection,
    book_id: &str,
    source: &str,
    item: &StoredItem,
    location: &QuoteLocation,
) -> Result<Option<String>, String> {
    let id = format!(
        "ext-{}-{}",
        source,
        short_hash(&format!("{}\n{}", source, item.external_id))
    );
    let cfi = item.cfi.clone().unwrap_or_else(|| format!("ext:{id}"));
    let chapter = Some(location.label.as_str()).filter(|value| !value.is_empty());
    let color = item.color.as_deref().unwrap_or("yellow");
    let now = crate::now_millis();
    let created_at = item.created_at.unwrap_or(now);
    let affected = conn
        .execute(
            "INSERT OR IGNORE INTO annotations (
                id, book_id, cfi, section, fraction, chapter, quote, quote_prefix, quote_suffix,
                kind, style, color, note, anchor, anchor_kind, created_at, updated_at,
                chapter_id, anchor_status, source
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, NULL,
                       'highlight', 'highlight', ?8, ?9, NULL, NULL, ?10, ?11,
                       ?12, 'rematched', ?13)",
            params![
                id,
                book_id,
                cfi,
                location.idx,
                location.fraction,
                chapter,
                item.quote,
                color,
                item.note,
                created_at,
                now,
                format!("{book_id}:{}", location.idx),
                source
            ],
        )
        .map_err(|error| format!("写入外部标注失败：{error}"))?;
    Ok((affected > 0).then_some(id))
}

pub fn import_external(
    conn: &Connection,
    data: &str,
    source_hint: Option<&str>,
) -> Result<ExternalImportReport, String> {
    let (source, items) = match serde_json::from_str::<Value>(data) {
        Ok(value) => parse_json(&value)?,
        Err(_) => {
            let source = source_hint.unwrap_or("weread");
            if source != "weread" {
                return Err("文件不是有效的 JSON，且只支持按文本解析微信读书笔记".to_string());
            }
            ("weread", parse_weread_text(data))
        }
    };
    if items.is_empty() {
        return Err("文件中没有可导入的标注".to_string());
    }

    let books = db::list_books(conn)?;
    let mut report = ExternalImportReport::default();

    db::with_transaction(conn, |conn| {
        for item in &items {
            let row_id = format!(
                "ext-row-{}",
                short_hash(&format!("{}\n{}", source, item.external_id))
            );
            let raw_json = serde_json::to_string(item)
                .map_err(|error| format!("序列化导入条目失败：{error}"))?;

            if let Some((status, _)) = external_row_status(conn, &row_id)? {
                // 冲突未处理时保留可重新呈报，否则关闭报告后就再也看不到。
                if status != "unresolved" && status != "conflict" {
                    report.skipped += 1;
                    continue;
                }
            }

            let Some(book) = match_book(&books, &item.book_title, item.book_author.as_deref())
            else {
                report.missing_books += 1;
                report.unresolved_detail.push(ExternalUnresolved {
                    id: row_id.clone(),
                    book_title: item.book_title.clone(),
                    chapter: item.chapter.clone(),
                    quote: item.quote.clone(),
                    reason: "missing_book".to_string(),
                });
                upsert_external_row(
                    conn,
                    &row_id,
                    source,
                    &item.external_id,
                    None,
                    None,
                    &raw_json,
                    "unresolved",
                )?;
                continue;
            };

            let chapters = load_chapter_texts(conn, &book.id)?;
            let Some(location) = locate_quote(&item.quote, &chapters) else {
                report.unresolved += 1;
                report.unresolved_detail.push(ExternalUnresolved {
                    id: row_id.clone(),
                    book_title: book.title.clone(),
                    chapter: item.chapter.clone(),
                    quote: item.quote.clone(),
                    reason: "not_in_text".to_string(),
                });
                upsert_external_row(
                    conn,
                    &row_id,
                    source,
                    &item.external_id,
                    Some(&book.id),
                    None,
                    &raw_json,
                    "unresolved",
                )?;
                continue;
            };

            let existing = load_existing(conn, &book.id)?;
            let same = existing.iter().find(|annotation| {
                annotation.section == location.idx
                    && squash(&annotation.quote) == squash(&item.quote)
            });
            if let Some(annotation) = same {
                if annotation.source == "local" {
                    report.conflicts += 1;
                    report.conflicts_detail.push(ExternalConflict {
                        id: row_id.clone(),
                        book_title: book.title.clone(),
                        chapter: Some(location.label.clone()).filter(|value| !value.is_empty()),
                        quote: item.quote.clone(),
                        local_quote: annotation.quote.clone(),
                    });
                    upsert_external_row(
                        conn,
                        &row_id,
                        source,
                        &item.external_id,
                        Some(&book.id),
                        None,
                        &raw_json,
                        "conflict",
                    )?;
                } else {
                    report.skipped += 1;
                    upsert_external_row(
                        conn,
                        &row_id,
                        source,
                        &item.external_id,
                        Some(&book.id),
                        Some(&annotation.id),
                        &raw_json,
                        "imported",
                    )?;
                }
                continue;
            }

            match insert_external_annotation(conn, &book.id, source, item, &location)? {
                Some(annotation_id) => {
                    report.imported += 1;
                    report.rematched += 1;
                    upsert_external_row(
                        conn,
                        &row_id,
                        source,
                        &item.external_id,
                        Some(&book.id),
                        Some(&annotation_id),
                        &raw_json,
                        "imported",
                    )?;
                }
                None => {
                    report.skipped += 1;
                }
            }
        }
        Ok(())
    })?;

    Ok(report)
}

/// 冲突条目的处理：dismiss 保留本地，import 保留导入版本。
/// 返回 true 表示新写入了标注。
pub fn resolve_conflict(conn: &Connection, id: &str, action: &str) -> Result<bool, String> {
    if action != "dismiss" && action != "import" {
        return Err("不支持的冲突处理方式".to_string());
    }
    let (status, source, book_id, raw_json): (String, String, Option<String>, String) = conn
        .query_row(
            "SELECT status, source, book_id, raw_json FROM external_annotations WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| format!("读取导入记录失败：{error}"))?
        .ok_or_else(|| "导入记录不存在".to_string())?;
    if status != "conflict" {
        return Err("该条目不在待处理冲突中".to_string());
    }
    if action == "dismiss" {
        conn.execute(
            "UPDATE external_annotations SET status = 'dismissed' WHERE id = ?1",
            params![id],
        )
        .map_err(|error| format!("更新导入记录失败：{error}"))?;
        return Ok(false);
    }

    let book_id = book_id.ok_or_else(|| "缺少对应书籍".to_string())?;
    let item: StoredItem =
        serde_json::from_str(&raw_json).map_err(|error| format!("导入记录损坏：{error}"))?;
    let chapters = load_chapter_texts(conn, &book_id)?;
    let location = locate_quote(&item.quote, &chapters)
        .ok_or_else(|| "原文已无法定位，仍保留本地标注".to_string())?;
    let inserted = insert_external_annotation(conn, &book_id, &source, &item, &location)?;
    let annotation_id = inserted.clone();
    conn.execute(
        "UPDATE external_annotations SET status = ?1, annotation_id = ?2 WHERE id = ?3",
        params![
            if inserted.is_some() {
                "imported"
            } else {
                "dismissed"
            },
            annotation_id,
            id
        ],
    )
    .map_err(|error| format!("更新导入记录失败：{error}"))?;
    Ok(inserted.is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        db::migrate(&conn).unwrap();
        conn
    }

    fn seed_book(conn: &Connection) -> String {
        db::insert_book(
            conn,
            &db::NewBook {
                id: "book-1",
                title: "测试书",
                author: Some("作者"),
                language: None,
                format: "epub",
                file_hash: "hash-ext",
                file_name: "book.epub",
                cover_name: None,
                created_at: 0,
            },
        )
        .unwrap();
        let text: String = (0..600).map(|index| format!("s{index:04}")).collect();
        db::replace_chapters(
            conn,
            "book-1",
            1,
            &[db::NewChapter {
                idx: 0,
                label: "第一章".to_string(),
                href: "0".to_string(),
                text,
                hidden_flow: false,
            }],
        )
        .unwrap();
        "book-1".to_string()
    }

    fn local_annotation(conn: &Connection, quote: &str) {
        db::insert_annotation(
            conn,
            &db::NewAnnotation {
                book_id: "book-1",
                cfi: "epubcfi(/6/2!/4/2)",
                section: 0,
                fraction: 0.0,
                chapter: Some("第一章"),
                quote,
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

    fn annotation_count(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM annotations", [], |row| row.get(0))
            .unwrap()
    }

    fn readwise_payload() -> String {
        let mut highlights = vec![json!({
            "id": "rw-conflict",
            "text": "s0000",
            "note": "本地也有",
            "color": "blue"
        })];
        for index in 1..=497 {
            highlights.push(json!({
                "id": format!("rw-{index}"),
                "text": format!("s{index:04}"),
            }));
        }
        highlights.push(json!({
            "id": "rw-unresolved",
            "text": "这段原文不在正文里 zzzz",
        }));
        json!({
            "books": [
                {
                    "title": "测试书",
                    "author": "作者",
                    "highlights": highlights,
                },
                {
                    "title": "不存在的书",
                    "author": "别人",
                    "highlights": [{ "id": "rw-missing", "text": "s0500" }],
                }
            ]
        })
        .to_string()
    }

    #[test]
    fn reports_four_counts_and_keeps_local_on_conflict() {
        let conn = memory_db();
        seed_book(&conn);
        local_annotation(&conn, "s0000");

        let report = import_external(&conn, &readwise_payload(), None).unwrap();
        assert_eq!(report.imported, 497);
        assert_eq!(report.rematched, 497);
        assert_eq!(report.unresolved, 1);
        assert_eq!(report.conflicts, 1);
        assert_eq!(report.missing_books, 1);
        assert_eq!(report.conflicts_detail.len(), 1);
        assert_eq!(report.conflicts_detail[0].quote, "s0000");
        assert_eq!(report.conflicts_detail[0].local_quote, "s0000");
        // 未定位条目仍可见：缺书与原文不在章节分别给出原因。
        assert_eq!(report.unresolved_detail.len(), 2);
        assert_eq!(report.unresolved_detail[0].reason, "not_in_text");
        assert_eq!(report.unresolved_detail[0].quote, "这段原文不在正文里 zzzz");
        let missing = report
            .unresolved_detail
            .iter()
            .find(|item| item.reason == "missing_book")
            .expect("缺少书籍条目应保留明细");
        assert_eq!(missing.book_title, "不存在的书");
        assert_eq!(missing.quote, "s0500");
        // 冲突默认保留本地：只新增 497 条导入标注。
        assert_eq!(annotation_count(&conn), 498);

        let imported = conn
            .query_row(
                "SELECT source, chapter, chapter_id FROM annotations WHERE id LIKE 'ext-readwise-%' LIMIT 1",
                [],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)),
            )
            .unwrap();
        assert_eq!(imported.0, "readwise");
        assert_eq!(imported.1, "第一章");
        assert_eq!(imported.2, "book-1:0");
    }

    #[test]
    fn reimport_is_idempotent_and_conflict_can_be_resolved() {
        let conn = memory_db();
        seed_book(&conn);
        local_annotation(&conn, "s0000");
        let payload = readwise_payload();

        let first = import_external(&conn, &payload, None).unwrap();
        let second = import_external(&conn, &payload, None).unwrap();
        assert_eq!(second.imported, 0);
        // 未处理的冲突在重新导入时仍可见，而不是被当成重复项静默跳过。
        assert_eq!(second.conflicts, 1);
        assert_eq!(second.conflicts_detail.len(), 1);
        assert_eq!(annotation_count(&conn), 498);

        let conflict_id = first.conflicts_detail[0].id.clone();
        assert!(resolve_conflict(&conn, &conflict_id, "import").unwrap());
        assert_eq!(annotation_count(&conn), 499);

        // 冲突处理后再导入不会重复。
        let third = import_external(&conn, &payload, None).unwrap();
        assert_eq!(third.imported, 0);
        assert_eq!(annotation_count(&conn), 499);
    }

    #[test]
    fn parses_foliate_and_weread_text() {
        let foliate = json!({
            "book": { "title": "另一本书", "author": "某人" },
            "annotations": [
                { "value": "epubcfi(/6/2!/4/2)", "text": "划线一", "note": "想法", "color": "green" }
            ]
        })
        .to_string();
        let (source, items) =
            parse_json(&serde_json::from_str::<Value>(&foliate).unwrap()).unwrap();
        assert_eq!(source, "foliate");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].quote, "划线一");
        assert_eq!(items[0].cfi.as_deref(), Some("epubcfi(/6/2!/4/2)"));
        assert_eq!(items[0].color.as_deref(), Some("green"));

        let markdown =
            "《微信书》\n\n### 第一章\n\n> 第一段划线\n> 第二段划线\n\n想法：自己的笔记\n";
        let items = parse_weread_text(markdown);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].book_title, "微信书");
        assert_eq!(items[0].chapter.as_deref(), Some("第一章"));
        assert_eq!(items[0].quote, "第一段划线 第二段划线");
    }
}

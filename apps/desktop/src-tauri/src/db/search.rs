use super::chunks::{collapse_whitespace, index_query, index_text, make_snippet};
use super::schema::with_transaction;
use rusqlite::{params, Connection};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySearchHit {
    pub kind: String,
    pub book_id: String,
    pub book_title: String,
    pub title: String,
    pub snippet: String,
    pub cfi: Option<String>,
    pub chapter_id: Option<String>,
    pub path: Option<String>,
    pub score: f64,
    /// 命中位置换算出的稳定页码；书名与知识页没有位置，保持 None。
    pub stable_page: Option<i64>,
}

const STABLE_PAGE_CHARS: i64 = 1000;

fn stable_page_of_offset(cumulative: i64, offset: i64) -> i64 {
    (cumulative.max(0) + offset.max(0)) / STABLE_PAGE_CHARS + 1
}

fn find_char_offset(text: &str, needle: &str) -> Option<i64> {
    let target: String = needle.chars().filter(|ch| !ch.is_whitespace()).collect();
    if target.is_empty() {
        return None;
    }
    let mut squashed = String::new();
    let mut positions = Vec::new();
    for (offset, ch) in text.chars().enumerate() {
        if ch.is_whitespace() {
            continue;
        }
        squashed.push(ch);
        positions.push(offset);
    }
    let byte_index = squashed.find(&target)?;
    let char_index = squashed[..byte_index].chars().count();
    positions.get(char_index).map(|value| *value as i64)
}

/** 按章节累计字数换算命中位置的稳定页码；PDF 直接用原 PDF 页码。 */
fn stable_page_for_chapter(
    conn: &Connection,
    book_id: &str,
    format: &str,
    chapter_idx: i64,
    needle: &str,
) -> Option<i64> {
    if format == "pdf" {
        return Some(chapter_idx + 1);
    }
    let mut statement = conn
        .prepare(
            "SELECT c.idx, c.hidden_flow, c.char_count, COALESCE(t.text, '')
             FROM chapters c
             LEFT JOIN chapter_text t ON t.chapter_id = c.id
             WHERE c.book_id = ?1
             ORDER BY c.idx ASC",
        )
        .ok()?;
    let rows = statement
        .query_map(params![book_id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)? != 0,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
            ))
        })
        .ok()?;
    let mut cumulative = 0_i64;
    for row in rows.flatten() {
        let (idx, hidden, char_count, text) = row;
        if idx == chapter_idx {
            if hidden {
                return None;
            }
            let offset = find_char_offset(&text, needle).unwrap_or(0);
            return Some(stable_page_of_offset(cumulative, offset));
        }
        if !hidden {
            cumulative += char_count.max(0);
        }
    }
    None
}

fn like_pattern(query: &str) -> String {
    let escaped = query
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

fn chapter_hits_from_fts(
    conn: &Connection,
    needle: &str,
    limit: usize,
) -> rusqlite::Result<Vec<LibrarySearchHit>> {
    let mut statement = conn.prepare(
        "SELECT c.id, c.book_id, b.title, COALESCE(c.label, ''), t.text,
                c.idx, b.format
         FROM chapter_fts f
         JOIN chapters c ON c.id = f.chapter_id
         JOIN active_books b ON b.id = c.book_id
         JOIN chapter_text t ON t.chapter_id = c.id
         WHERE chapter_fts MATCH ?1
         ORDER BY bm25(chapter_fts) LIMIT ?2",
    )?;
    let rows = statement.query_map(params![index_query(needle), limit], |row| {
        let chapter_id: String = row.get(0)?;
        let book_id: String = row.get(1)?;
        let book_title: String = row.get(2)?;
        let label: String = row.get(3)?;
        let text: String = row.get(4)?;
        let chapter_idx: i64 = row.get(5)?;
        let format: String = row.get(6)?;
        let stable_page = stable_page_for_chapter(conn, &book_id, &format, chapter_idx, needle);
        Ok(LibrarySearchHit {
            kind: "chapter".to_string(),
            book_id,
            book_title,
            title: if label.is_empty() {
                "章节".to_string()
            } else {
                label
            },
            snippet: make_snippet(&text, needle, 40),
            cfi: None,
            chapter_id: Some(chapter_id),
            path: None,
            score: 0.9,
            stable_page,
        })
    })?;
    rows.collect()
}

/** 索引不可用时的线性扫描：逐章 LIKE，结果结构与 FTS 路径一致。 */
fn chapter_hits_from_scan(
    conn: &Connection,
    needle: &str,
    pattern: &str,
    limit: usize,
) -> Result<Vec<LibrarySearchHit>, String> {
    let mut statement = conn
        .prepare(
            "SELECT c.id, c.book_id, b.title, COALESCE(c.label, ''), t.text,
                    c.idx, b.format
             FROM chapters c
             JOIN active_books b ON b.id = c.book_id
             JOIN chapter_text t ON t.chapter_id = c.id
             WHERE t.text LIKE ?1 ESCAPE '\\'
             ORDER BY c.book_id, c.idx LIMIT ?2",
        )
        .map_err(|error| format!("准备降级章节搜索失败：{error}"))?;
    let rows = statement
        .query_map(params![pattern, limit], |row| {
            let chapter_id: String = row.get(0)?;
            let book_id: String = row.get(1)?;
            let book_title: String = row.get(2)?;
            let label: String = row.get(3)?;
            let text: String = row.get(4)?;
            let chapter_idx: i64 = row.get(5)?;
            let format: String = row.get(6)?;
            let stable_page = stable_page_for_chapter(conn, &book_id, &format, chapter_idx, needle);
            Ok(LibrarySearchHit {
                kind: "chapter".to_string(),
                book_id,
                book_title,
                title: if label.is_empty() {
                    "章节".to_string()
                } else {
                    label
                },
                snippet: make_snippet(&text, needle, 40),
                cfi: None,
                chapter_id: Some(chapter_id),
                path: None,
                score: 0.9,
                stable_page,
            })
        })
        .map_err(|error| format!("降级章节搜索失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("降级章节搜索失败：{error}"))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchIndexHealth {
    pub ok: bool,
    pub chapters: i64,
    pub indexed_chapters: i64,
    pub chunks: i64,
    pub indexed_chunks: i64,
    pub detail: Option<String>,
}

fn count_table(conn: &Connection, table: &str, problems: &mut Vec<String>) -> Option<i64> {
    match conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
        row.get::<_, i64>(0)
    }) {
        Ok(count) => Some(count),
        Err(error) => {
            problems.push(format!("{table} 无法读取（{error}）"));
            None
        }
    }
}

fn probe_fts(conn: &Connection, table: &str, problems: &mut Vec<String>) {
    let probe = conn.query_row(
        &format!("SELECT COUNT(*) FROM {table} WHERE {table} MATCH ?1"),
        params!["\"__glossa_probe__\""],
        |row| row.get::<_, i64>(0),
    );
    if let Err(error) = probe {
        problems.push(format!("{table} 结构异常（{error}）"));
    }
}

/** 索引健康探针：计数是否与源表一致，并试读一次 FTS 结构。 */
pub fn search_index_health(conn: &Connection) -> Result<SearchIndexHealth, String> {
    let mut problems = Vec::new();
    let chapters = count_table(conn, "chapters", &mut problems);
    let chunks = count_table(conn, "chunks", &mut problems);
    let indexed_chapters = count_table(conn, "chapter_fts", &mut problems);
    let indexed_chunks = count_table(conn, "chunk_fts", &mut problems);
    probe_fts(conn, "chapter_fts", &mut problems);
    probe_fts(conn, "chunk_fts", &mut problems);
    if let (Some(source), Some(indexed)) = (chapters, indexed_chapters) {
        if source != indexed {
            problems.push(format!("章节索引 {indexed} 条，应为 {source} 条"));
        }
    }
    if let (Some(source), Some(indexed)) = (chunks, indexed_chunks) {
        if source != indexed {
            problems.push(format!("切分索引 {indexed} 条，应为 {source} 条"));
        }
    }
    Ok(SearchIndexHealth {
        ok: problems.is_empty(),
        chapters: chapters.unwrap_or(0),
        indexed_chapters: indexed_chapters.unwrap_or(0),
        chunks: chunks.unwrap_or(0),
        indexed_chunks: indexed_chunks.unwrap_or(0),
        detail: if problems.is_empty() {
            None
        } else {
            Some(problems.join("；"))
        },
    })
}

/** 重建 FTS：整表重写，旧索引损坏时也能恢复；源数据来自章节正文与切分块。 */
pub fn rebuild_search_index(conn: &Connection) -> Result<SearchIndexHealth, String> {
    with_transaction(conn, |conn| {
        conn.execute("DROP TABLE IF EXISTS chapter_fts", [])
            .map_err(|error| format!("重置章节索引失败：{error}"))?;
        conn.execute("DROP TABLE IF EXISTS chunk_fts", [])
            .map_err(|error| format!("重置切分索引失败：{error}"))?;
        conn.execute(
            "CREATE VIRTUAL TABLE chapter_fts USING fts5(
                chapter_id UNINDEXED,
                text,
                tokenize = 'unicode61'
            )",
            [],
        )
        .map_err(|error| format!("创建章节索引失败：{error}"))?;
        conn.execute(
            "CREATE VIRTUAL TABLE chunk_fts USING fts5(
                chunk_id UNINDEXED,
                text,
                tokenize = 'unicode61'
            )",
            [],
        )
        .map_err(|error| format!("创建切分索引失败：{error}"))?;

        let chapters: Vec<(String, String)> = {
            let mut statement = conn
                .prepare(
                    "SELECT t.chapter_id, t.text
                     FROM chapter_text t JOIN chapters c ON c.id = t.chapter_id",
                )
                .map_err(|error| format!("准备重建章节索引失败：{error}"))?;
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(|error| format!("读取章节正文失败：{error}"))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|error| format!("读取章节正文失败：{error}"))?
        };
        {
            let mut insert = conn
                .prepare("INSERT INTO chapter_fts (chapter_id, text) VALUES (?1, ?2)")
                .map_err(|error| format!("准备写入章节索引失败：{error}"))?;
            for (chapter_id, text) in &chapters {
                insert
                    .execute(params![chapter_id, index_text(text)])
                    .map_err(|error| format!("写入章节索引失败：{error}"))?;
            }
        }

        let chunks: Vec<(String, String)> = {
            let mut statement = conn
                .prepare("SELECT id, text FROM chunks")
                .map_err(|error| format!("准备重建切分索引失败：{error}"))?;
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(|error| format!("读取切分块失败：{error}"))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|error| format!("读取切分块失败：{error}"))?
        };
        {
            let mut insert = conn
                .prepare("INSERT INTO chunk_fts (chunk_id, text) VALUES (?1, ?2)")
                .map_err(|error| format!("准备写入切分索引失败：{error}"))?;
            for (chunk_id, text) in &chunks {
                insert
                    .execute(params![chunk_id, index_text(text)])
                    .map_err(|error| format!("写入切分索引失败：{error}"))?;
            }
        }
        Ok(())
    })?;
    search_index_health(conn)
}

/** 全库搜索：书名、章节、标注、笔记、wiki 统一结构，按类型分组由调用方渲染。 */
pub fn search_library(
    conn: &Connection,
    query: &str,
    limit: usize,
) -> Result<Vec<LibrarySearchHit>, String> {
    let needle = collapse_whitespace(query);
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    if needle.chars().count() > 128 {
        return Err("搜索词过长".to_string());
    }
    let limit = limit.clamp(1, 50);
    let pattern = like_pattern(&needle);
    let mut hits: Vec<LibrarySearchHit> = Vec::new();

    let mut statement = conn
        .prepare(
            "SELECT id, title, COALESCE(author, '') FROM active_books
             WHERE title LIKE ?1 ESCAPE '\\' OR author LIKE ?1 ESCAPE '\\'
             ORDER BY last_opened_at DESC NULLS LAST, created_at DESC LIMIT ?2",
        )
        .map_err(|error| format!("准备书名搜索失败：{error}"))?;
    let rows = statement
        .query_map(params![pattern, limit], |row| {
            let id: String = row.get(0)?;
            let title: String = row.get(1)?;
            let author: String = row.get(2)?;
            Ok(LibrarySearchHit {
                kind: "book".to_string(),
                book_id: id,
                book_title: title.clone(),
                title,
                snippet: if author.is_empty() {
                    String::new()
                } else {
                    author
                },
                cfi: None,
                chapter_id: None,
                path: None,
                score: 1.0,
                stable_page: None,
            })
        })
        .map_err(|error| format!("搜索书名失败：{error}"))?;
    hits.extend(
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("搜索书名失败：{error}"))?,
    );

    // 索引不健康时直接走线性扫描；健康但查询出错时同样退回扫描。
    let indexed = search_index_health(conn)
        .map(|health| health.ok)
        .unwrap_or(false);
    let chapter_hits = if indexed {
        match chapter_hits_from_fts(conn, &needle, limit) {
            Ok(rows) => rows,
            Err(_) => chapter_hits_from_scan(conn, &needle, &pattern, limit)?,
        }
    } else {
        chapter_hits_from_scan(conn, &needle, &pattern, limit)?
    };
    hits.extend(chapter_hits);

    let mut statement = conn
        .prepare(
            "SELECT a.id, a.book_id, b.title,
                    CASE WHEN a.note LIKE ?1 ESCAPE '\\' THEN 'note' ELSE 'annotation' END,
                    COALESCE(NULLIF(a.note, ''), a.quote), a.cfi,
                    a.section, a.quote, b.format
             FROM annotations a
             JOIN active_books b ON b.id = a.book_id
             WHERE a.deleted_at IS NULL
               AND (a.quote LIKE ?1 ESCAPE '\\' OR a.note LIKE ?1 ESCAPE '\\')
             ORDER BY a.updated_at DESC LIMIT ?2",
        )
        .map_err(|error| format!("准备标注搜索失败：{error}"))?;
    let rows = statement
        .query_map(params![pattern, limit], |row| {
            let kind: String = row.get(3)?;
            let text: String = row.get(4)?;
            let book_id: String = row.get(1)?;
            let section: i64 = row.get(6)?;
            let quote: String = row.get(7)?;
            let format: String = row.get(8)?;
            let stable_page = if quote.trim().is_empty() {
                None
            } else {
                stable_page_for_chapter(conn, &book_id, &format, section, &quote)
            };
            Ok(LibrarySearchHit {
                kind: kind.clone(),
                book_id,
                book_title: row.get(2)?,
                title: if kind == "note" {
                    "笔记".to_string()
                } else {
                    "标注".to_string()
                },
                snippet: make_snippet(&text, &needle, 40),
                cfi: row.get(5)?,
                chapter_id: None,
                path: None,
                score: 0.8,
                stable_page,
            })
        })
        .map_err(|error| format!("搜索标注失败：{error}"))?;
    hits.extend(
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("搜索标注失败：{error}"))?,
    );

    let mut statement = conn
        .prepare(
            "SELECT w.book_id, b.title, COALESCE(w.title, w.path), w.path,
                    w.source_cfis_json, w.content
             FROM wiki_pages w JOIN active_books b ON b.id = w.book_id
             WHERE w.title LIKE ?1 ESCAPE '\\' OR w.path LIKE ?1 ESCAPE '\\'
                   OR w.content LIKE ?1 ESCAPE '\\'
             ORDER BY w.updated_at DESC LIMIT ?2",
        )
        .map_err(|error| format!("准备知识库搜索失败：{error}"))?;
    let rows = statement
        .query_map(params![pattern, limit], |row| {
            let raw: String = row.get(4)?;
            let cfis: Vec<String> = serde_json::from_str(&raw).unwrap_or_default();
            let content: String = row.get(5)?;
            Ok(LibrarySearchHit {
                kind: "wiki".to_string(),
                book_id: row.get(0)?,
                book_title: row.get(1)?,
                title: row.get(2)?,
                snippet: if content.trim().is_empty() {
                    cfis.first().cloned().unwrap_or_default()
                } else {
                    make_snippet(&content, &needle, 40)
                },
                cfi: cfis.first().cloned(),
                chapter_id: None,
                path: row.get(3)?,
                score: 0.7,
                stable_page: None,
            })
        })
        .map_err(|error| format!("搜索知识库失败：{error}"))?;
    hits.extend(
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("搜索知识库失败：{error}"))?,
    );

    hits.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.book_title.cmp(&b.book_title))
            .then_with(|| a.title.cmp(&b.title))
    });
    hits.truncate(limit);
    Ok(hits)
}

#[cfg(test)]
#[path = "tests/search.rs"]
mod tests;

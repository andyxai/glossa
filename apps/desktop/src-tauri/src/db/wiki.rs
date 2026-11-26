use super::time::now_millis;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiPage {
    pub id: String,
    pub book_id: String,
    pub path: String,
    pub title: Option<String>,
    pub source_cfis: Vec<String>,
    pub version: i64,
    pub anchors_hash: Option<String>,
    pub compiled_at: Option<i64>,
    pub stale: bool,
    pub updated_at: i64,
    /// 应用最后一次写该页文件的时间；用于区分用户手改与应用自身写入。
    pub file_synced_at: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewWikiPage {
    pub id: String,
    pub book_id: String,
    pub path: String,
    pub title: Option<String>,
    pub source_cfis: Vec<String>,
    pub version: i64,
    pub anchors_hash: Option<String>,
    pub compiled_at: Option<i64>,
    /// 应用写入文件的时间；保留用户版本时传旧值，不能推进。
    #[serde(default)]
    pub file_synced_at: Option<i64>,
    #[serde(default)]
    pub content: String,
}

const WIKI_PATH_MAX: usize = 256;

fn valid_wiki_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= WIKI_PATH_MAX
        && path.ends_with(".md")
        && !path.starts_with('/')
        && !path.contains('\\')
        && !path
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
}

fn row_to_wiki_page(row: &rusqlite::Row<'_>) -> rusqlite::Result<WikiPage> {
    let raw: String = row.get(4)?;
    Ok(WikiPage {
        id: row.get(0)?,
        book_id: row.get(1)?,
        path: row.get(2)?,
        title: row.get(3)?,
        source_cfis: serde_json::from_str(&raw).unwrap_or_default(),
        version: row.get(5)?,
        anchors_hash: row.get(6)?,
        compiled_at: row.get(7)?,
        stale: row.get::<_, i64>(8)? != 0,
        updated_at: row.get(9)?,
        file_synced_at: row.get(10)?,
    })
}

pub fn upsert_wiki_page(conn: &Connection, page: &NewWikiPage) -> Result<WikiPage, String> {
    ensure_book_exists(conn, &page.book_id)?;
    let stored = write_wiki_page(conn, page)?;
    // FTS 索引与页内容同源；索引失败不阻断编译，启动回填会补齐。
    if let Err(error) = crate::knowledge_search::index_wiki_page(conn, &stored.id) {
        eprintln!("更新 wiki 检索索引失败：{error}");
    }
    Ok(stored)
}

pub(super) fn ensure_book_exists(conn: &Connection, book_id: &str) -> Result<(), String> {
    let exists = conn
        .query_row(
            "SELECT 1 FROM active_books WHERE id = ?1",
            params![book_id],
            |_| Ok(()),
        )
        .optional()
        .map_err(|error| format!("读取书籍失败：{error}"))?
        .is_some();
    if !exists {
        return Err("书籍不存在".to_string());
    }
    Ok(())
}

/// 发布事务内的 wiki 页写入：只落库，不做 FTS 索引。
pub fn write_wiki_page(conn: &Connection, page: &NewWikiPage) -> Result<WikiPage, String> {
    let path = page.path.trim();
    if !valid_wiki_path(path) {
        return Err("wiki 路径必须是书内相对 .md 路径".to_string());
    }
    if page.version < 1 {
        return Err("wiki 版本必须大于 0".to_string());
    }
    let cfis = serde_json::to_string(&page.source_cfis)
        .map_err(|error| format!("序列化溯源失败：{error}"))?;
    let now = now_millis();
    conn.execute(
        "INSERT INTO wiki_pages
            (id, book_id, path, title, source_cfis_json, version, anchors_hash,
             compiled_at, stale, updated_at, content, file_synced_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9, ?10, ?11)
         ON CONFLICT(book_id, path) DO UPDATE SET
            title = excluded.title,
            source_cfis_json = excluded.source_cfis_json,
            version = excluded.version,
            anchors_hash = excluded.anchors_hash,
            compiled_at = excluded.compiled_at,
            stale = 0,
            updated_at = excluded.updated_at,
            content = excluded.content,
            file_synced_at = excluded.file_synced_at",
        params![
            page.id,
            page.book_id,
            path,
            page.title,
            cfis,
            page.version,
            page.anchors_hash,
            page.compiled_at,
            now,
            page.content,
            page.file_synced_at
        ],
    )
    .map_err(|error| format!("写入 wiki 页失败：{error}"))?;
    wiki_page(conn, &page.book_id, path)?.ok_or_else(|| "写入 wiki 页后读取失败".to_string())
}

pub fn wiki_page(conn: &Connection, book_id: &str, path: &str) -> Result<Option<WikiPage>, String> {
    conn.query_row(
        "SELECT id, book_id, path, title, source_cfis_json, version, anchors_hash,
                compiled_at, stale, updated_at, file_synced_at
         FROM wiki_pages WHERE book_id = ?1 AND path = ?2",
        params![book_id, path],
        row_to_wiki_page,
    )
    .optional()
    .map_err(|error| format!("读取 wiki 页失败：{error}"))
}

pub fn list_wiki_pages(conn: &Connection, book_id: &str) -> Result<Vec<WikiPage>, String> {
    let mut statement = conn
        .prepare(
            "SELECT id, book_id, path, title, source_cfis_json, version, anchors_hash,
                    compiled_at, stale, updated_at, file_synced_at
             FROM wiki_pages WHERE book_id = ?1 ORDER BY path",
        )
        .map_err(|error| format!("准备读取 wiki 页失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], row_to_wiki_page)
        .map_err(|error| format!("读取 wiki 页失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取 wiki 页失败：{error}"))
}

/**
 * 标记单页过期。`file_synced_at` 只在应用本次没有覆盖用户内容时推进；
 * 传 None 表示保留旧的同步时间，避免把用户手改掩盖掉。
 */
pub fn mark_wiki_stale(
    conn: &Connection,
    book_id: &str,
    path: &str,
    file_synced_at: Option<i64>,
) -> Result<usize, String> {
    let affected = conn
        .execute(
            "UPDATE wiki_pages SET stale = 1, updated_at = ?1,
                file_synced_at = COALESCE(?2, file_synced_at)
         WHERE book_id = ?3 AND path = ?4",
            params![now_millis(), file_synced_at, book_id, path],
        )
        .map_err(|error| format!("标记 wiki 过期失败：{error}"))?;
    if let Some(page) = wiki_page(conn, book_id, path)? {
        if let Err(error) = crate::knowledge_search::index_wiki_page(conn, &page.id) {
            eprintln!("同步 wiki 检索索引失败：{error}");
        }
    }
    Ok(affected)
}

#[cfg(test)]
#[path = "tests/wiki.rs"]
mod tests;

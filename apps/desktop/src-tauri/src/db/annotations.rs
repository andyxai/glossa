use super::models::{Annotation, Bookmark, ImportedAnnotation, NewAnnotation, NewBookmark};
use super::schema::with_transaction;
use super::time::now_millis;
use rusqlite::{params, Connection, OptionalExtension};
use sha2::Digest;

const BOOKMARK_COLUMNS: &str = "id, book_id, cfi, fraction, chapter, label, created_at";

fn row_to_bookmark(row: &rusqlite::Row<'_>) -> rusqlite::Result<Bookmark> {
    Ok(Bookmark {
        id: row.get(0)?,
        book_id: row.get(1)?,
        cfi: row.get(2)?,
        fraction: row.get(3)?,
        chapter: row.get(4)?,
        label: row.get(5)?,
        created_at: row.get(6)?,
    })
}

pub fn list_bookmarks(conn: &Connection, book_id: &str) -> Result<Vec<Bookmark>, String> {
    let sql = format!(
        "SELECT {BOOKMARK_COLUMNS} FROM bookmarks WHERE book_id = ?1 ORDER BY fraction ASC, created_at ASC"
    );
    let mut statement = conn
        .prepare(&sql)
        .map_err(|error| format!("准备书签查询失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], row_to_bookmark)
        .map_err(|error| format!("查询书签失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取书签失败：{error}"))
}

pub fn insert_bookmark(conn: &Connection, bookmark: &NewBookmark<'_>) -> Result<Bookmark, String> {
    let created_at = now_millis();
    let seed = format!(
        "{}:{}:{}:{}",
        bookmark.book_id, bookmark.cfi, bookmark.fraction, created_at
    );
    let digest = sha2::Sha256::digest(seed.as_bytes());
    let id = hex::encode(&digest[..8]);

    with_transaction(conn, |conn| {
        let existing = conn
            .query_row(
                &format!(
                    "SELECT {BOOKMARK_COLUMNS} FROM bookmarks
                WHERE book_id = ?1 AND cfi = ?2 ORDER BY created_at, id LIMIT 1"
                ),
                params![bookmark.book_id, bookmark.cfi],
                row_to_bookmark,
            )
            .optional()
            .map_err(|error| format!("查询书签失败：{error}"))?;
        if let Some(existing) = existing {
            return Ok(existing);
        }
        conn.execute(
            "INSERT INTO bookmarks (id, book_id, cfi, fraction, chapter, label, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                id,
                bookmark.book_id,
                bookmark.cfi,
                bookmark.fraction.clamp(0.0, 1.0),
                bookmark.chapter,
                bookmark.label,
                created_at
            ],
        )
        .map_err(|error| format!("写入书签失败：{error}"))?;

        conn.query_row(
            &format!("SELECT {BOOKMARK_COLUMNS} FROM bookmarks WHERE id = ?1"),
            params![id],
            row_to_bookmark,
        )
        .map_err(|error| format!("读取书签失败：{error}"))
    })
}

pub fn rename_bookmark(conn: &Connection, id: &str, label: &str) -> Result<(), String> {
    let affected = conn
        .execute(
            "UPDATE bookmarks SET label = ?1 WHERE id = ?2",
            params![label, id],
        )
        .map_err(|error| format!("重命名书签失败：{error}"))?;
    if affected == 0 {
        return Err("书签不存在".to_string());
    }
    Ok(())
}

pub fn delete_bookmark(conn: &Connection, id: &str) -> Result<(), String> {
    let affected = conn
        .execute("DELETE FROM bookmarks WHERE id = ?1", params![id])
        .map_err(|error| format!("删除书签失败：{error}"))?;
    if affected == 0 {
        return Err("书签不存在".to_string());
    }
    Ok(())
}

const ANNOTATION_COLUMNS: &str = "id, book_id, cfi, section, fraction, chapter, quote, quote_prefix, quote_suffix, kind, style, color, note, anchor, anchor_kind, created_at, updated_at";

fn row_to_annotation(row: &rusqlite::Row<'_>) -> rusqlite::Result<Annotation> {
    Ok(Annotation {
        id: row.get(0)?,
        book_id: row.get(1)?,
        cfi: row.get(2)?,
        section: row.get(3)?,
        fraction: row.get(4)?,
        chapter: row.get(5)?,
        quote: row.get(6)?,
        quote_prefix: row.get(7)?,
        quote_suffix: row.get(8)?,
        kind: row.get(9)?,
        style: row.get(10)?,
        color: row.get(11)?,
        note: row.get(12)?,
        anchor: row.get(13)?,
        anchor_kind: row.get(14)?,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
    })
}

pub fn list_annotations(conn: &Connection, book_id: &str) -> Result<Vec<Annotation>, String> {
    let sql = format!(
        "SELECT {ANNOTATION_COLUMNS} FROM annotations WHERE book_id = ?1 ORDER BY section ASC, fraction ASC, created_at ASC"
    );
    let mut statement = conn
        .prepare(&sql)
        .map_err(|error| format!("准备标注查询失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], row_to_annotation)
        .map_err(|error| format!("查询标注失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取标注失败：{error}"))
}

pub fn list_annotations_for_export(
    conn: &Connection,
    book_id: Option<&str>,
) -> Result<Vec<Annotation>, String> {
    let (sql, filter) = match book_id {
        Some(_) => (
            format!(
                "SELECT {ANNOTATION_COLUMNS} FROM annotations WHERE book_id = ?1 ORDER BY book_id ASC, section ASC, fraction ASC, created_at ASC"
            ),
            Some(book_id),
        ),
        None => (
            format!(
                "SELECT {ANNOTATION_COLUMNS} FROM annotations ORDER BY book_id ASC, section ASC, fraction ASC, created_at ASC"
            ),
            None,
        ),
    };
    let mut statement = conn
        .prepare(&sql)
        .map_err(|error| format!("准备标注导出查询失败：{error}"))?;
    let mut rows = match filter {
        Some(id) => statement
            .query_map(params![id], row_to_annotation)
            .map_err(|error| format!("查询标注失败：{error}"))?,
        None => statement
            .query_map([], row_to_annotation)
            .map_err(|error| format!("查询标注失败：{error}"))?,
    };
    rows.by_ref()
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取标注失败：{error}"))
}

fn new_annotation_id(annotation: &NewAnnotation<'_>, now: i64) -> String {
    let seed = format!(
        "{}:{}:{}:{}",
        annotation.book_id, annotation.cfi, annotation.section, now
    );
    let digest = sha2::Sha256::digest(seed.as_bytes());
    hex::encode(&digest[..8])
}

pub fn insert_annotation(
    conn: &Connection,
    annotation: &NewAnnotation<'_>,
) -> Result<Annotation, String> {
    let now = now_millis();
    let id = new_annotation_id(annotation, now);

    with_transaction(conn, |conn| {
        conn.execute(
            "INSERT INTO annotations (
                id, book_id, cfi, section, fraction, chapter, quote, quote_prefix, quote_suffix,
                kind, style, color, note, anchor, anchor_kind, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16)",
            params![
                id,
                annotation.book_id,
                annotation.cfi,
                annotation.section.max(0),
                annotation.fraction.clamp(0.0, 1.0),
                annotation.chapter,
                annotation.quote,
                annotation.quote_prefix,
                annotation.quote_suffix,
                annotation.kind,
                annotation.style,
                annotation.color,
                annotation.note,
                annotation.anchor,
                annotation.anchor_kind,
                now
            ],
        )
        .map_err(|error| format!("写入标注失败：{error}"))?;

        conn.query_row(
            &format!("SELECT {ANNOTATION_COLUMNS} FROM annotations WHERE id = ?1"),
            params![id],
            row_to_annotation,
        )
        .map_err(|error| format!("读取标注失败：{error}"))
    })
}

/// 回导时保留导出文件里的 id 与时间；返回 false 表示 id 已存在（跳过）。
pub fn insert_imported_annotation(
    conn: &Connection,
    imported: &ImportedAnnotation,
) -> Result<bool, String> {
    let affected = conn
        .execute(
            "INSERT OR IGNORE INTO annotations (
                id, book_id, cfi, section, fraction, chapter, quote, quote_prefix, quote_suffix,
                kind, style, color, note, anchor, anchor_kind, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            params![
                imported.id,
                imported.book_id,
                imported.cfi,
                imported.section.max(0),
                imported.fraction.clamp(0.0, 1.0),
                imported.chapter,
                imported.quote,
                imported.quote_prefix,
                imported.quote_suffix,
                imported.kind,
                imported.style,
                imported.color,
                imported.note,
                imported.anchor,
                imported.anchor_kind,
                imported.created_at,
                imported.updated_at
            ],
        )
        .map_err(|error| format!("回导标注失败：{error}"))?;
    Ok(affected > 0)
}

pub fn update_annotation(
    conn: &Connection,
    id: &str,
    style: &str,
    color: &str,
    note: Option<&str>,
) -> Result<(), String> {
    let affected = conn
        .execute(
            "UPDATE annotations SET style = ?1, color = ?2, note = ?3, updated_at = ?4 WHERE id = ?5",
            params![style, color, note, now_millis(), id],
        )
        .map_err(|error| format!("更新标注失败：{error}"))?;
    if affected == 0 {
        return Err("标注不存在".to_string());
    }
    Ok(())
}

pub fn delete_annotation(conn: &Connection, id: &str) -> Result<(), String> {
    let affected = conn
        .execute("DELETE FROM annotations WHERE id = ?1", params![id])
        .map_err(|error| format!("删除标注失败：{error}"))?;
    if affected == 0 {
        return Err("标注不存在".to_string());
    }
    Ok(())
}

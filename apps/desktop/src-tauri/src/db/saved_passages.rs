use super::time::now_millis;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewSavedPassage {
    pub book_id: String,
    pub cfi: String,
    pub quote: String,
    pub section: i64,
    pub fraction: f64,
    pub chapter: Option<String>,
    pub language: Option<String>,
    pub anchor: Option<String>,
    pub anchor_kind: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedPassage {
    pub id: String,
    pub book_id: String,
    pub cfi: String,
    pub quote: String,
    pub section: i64,
    pub fraction: f64,
    pub chapter: Option<String>,
    pub language: Option<String>,
    pub anchor: Option<String>,
    pub anchor_kind: Option<String>,
    pub created_at: i64,
}

pub fn save_passage(conn: &Connection, input: NewSavedPassage) -> Result<(), String> {
    super::books::require_active_book(conn, &input.book_id)?;
    let quote = input.quote.trim();
    if quote.is_empty()
        || quote.len() > 128 * 1024
        || input.cfi.trim().is_empty()
        || input.cfi.len() > 16 * 1024
        || input.section < 0
        || !(0.0..=1.0).contains(&input.fraction)
        || input
            .chapter
            .as_ref()
            .is_some_and(|value| value.len() > 4096)
        || input
            .language
            .as_ref()
            .is_some_and(|value| value.len() > 128)
        || input
            .anchor
            .as_ref()
            .is_some_and(|value| value.len() > 64 * 1024)
        || input
            .anchor_kind
            .as_ref()
            .is_some_and(|value| value.len() > 32)
    {
        return Err("invalid_passage".into());
    }
    let mut digest = Sha256::new();
    for value in [&*input.book_id, &*input.cfi, quote] {
        digest.update((value.len() as u64).to_be_bytes());
        digest.update(value.as_bytes());
    }
    let id = hex::encode(digest.finalize());
    conn.execute(
        "INSERT INTO saved_passages (id, book_id, cfi, quote, section, fraction, chapter, language, anchor, anchor_kind, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT (book_id, cfi, quote) DO NOTHING",
        params![
            id, input.book_id, input.cfi, quote,
            input.section, input.fraction, input.chapter, input.language, input.anchor, input.anchor_kind, now_millis(),
        ],
    )
    .map_err(|error| format!("收藏词句失败：{error}"))?;
    Ok(())
}

pub fn list_saved_passages(conn: &Connection) -> Result<Vec<SavedPassage>, String> {
    let mut statement = conn.prepare(
        "SELECT id, book_id, cfi, quote, section, fraction, chapter, language, anchor, anchor_kind, created_at
         FROM saved_passages WHERE book_id IN (SELECT id FROM active_books)
         ORDER BY created_at DESC, id DESC",
    ).map_err(|error| format!("准备词句收藏查询失败：{error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok(SavedPassage {
                id: row.get(0)?,
                book_id: row.get(1)?,
                cfi: row.get(2)?,
                quote: row.get(3)?,
                section: row.get(4)?,
                fraction: row.get(5)?,
                chapter: row.get(6)?,
                language: row.get(7)?,
                anchor: row.get(8)?,
                anchor_kind: row.get(9)?,
                created_at: row.get(10)?,
            })
        })
        .map_err(|error| format!("查询词句收藏失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取词句收藏失败：{error}"))
}

pub fn remove_saved_passage(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM saved_passages WHERE id = ?1", [id])
        .map_err(|error| format!("移除收藏词句失败：{error}"))?;
    Ok(())
}

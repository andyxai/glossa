use super::models::{Dictionary, LookupHistoryEntry};
use super::schema::with_transaction;
use super::time::now_millis;
use rusqlite::{params, Connection, OptionalExtension};

const DICTIONARY_COLUMNS: &str =
    "id, name, source, lang, entry_count, priority, builtin, path, created_at";

fn row_to_dictionary(row: &rusqlite::Row<'_>) -> rusqlite::Result<Dictionary> {
    Ok(Dictionary {
        id: row.get(0)?,
        name: row.get(1)?,
        source: row.get(2)?,
        lang: row.get(3)?,
        entry_count: row.get(4)?,
        priority: row.get(5)?,
        builtin: row.get::<_, i64>(6)? != 0,
        path: row.get(7)?,
        created_at: row.get(8)?,
    })
}

pub fn list_dictionaries(conn: &Connection) -> Result<Vec<Dictionary>, String> {
    let sql =
        format!("SELECT {DICTIONARY_COLUMNS} FROM dictionaries ORDER BY priority ASC, name ASC");
    let mut statement = conn
        .prepare(&sql)
        .map_err(|error| format!("准备词典查询失败：{error}"))?;
    let rows = statement
        .query_map([], row_to_dictionary)
        .map_err(|error| format!("查询词典失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取词典失败：{error}"))
}

pub fn get_dictionary(conn: &Connection, id: &str) -> Result<Option<Dictionary>, String> {
    let sql = format!("SELECT {DICTIONARY_COLUMNS} FROM dictionaries WHERE id = ?1");
    conn.query_row(&sql, params![id], row_to_dictionary)
        .optional()
        .map_err(|error| format!("读取词典失败：{error}"))
}

pub fn upsert_builtin_dictionary(
    conn: &Connection,
    id: &str,
    name: &str,
    source: &str,
    lang: &str,
    entry_count: i64,
    path: &str,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO dictionaries
            (id, name, source, lang, entry_count, priority, builtin, path, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 0, 1, ?6, ?7)
         ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            source = excluded.source,
            lang = excluded.lang,
            entry_count = excluded.entry_count,
            path = excluded.path",
        params![id, name, source, lang, entry_count, path, now_millis()],
    )
    .map_err(|error| format!("登记内置词典失败：{error}"))?;
    Ok(())
}

pub fn remove_missing_builtins(conn: &Connection, present: &[String]) -> Result<(), String> {
    let mut statement = conn
        .prepare("SELECT id FROM dictionaries WHERE builtin = 1")
        .map_err(|error| format!("准备内置词典查询失败：{error}"))?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| format!("查询内置词典失败：{error}"))?;
    let stale = rows
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取内置词典失败：{error}"))?
        .into_iter()
        .filter(|id| !present.contains(id))
        .collect::<Vec<_>>();
    for id in stale {
        conn.execute("DELETE FROM dictionaries WHERE id = ?1", params![id])
            .map_err(|error| format!("清理内置词典失败：{error}"))?;
    }
    Ok(())
}

pub fn insert_user_dictionary(
    conn: &Connection,
    id: &str,
    name: &str,
    source: &str,
    lang: &str,
    entry_count: i64,
    path: &str,
) -> Result<Dictionary, String> {
    let priority: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(priority), 0) + 1 FROM dictionaries",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("读取词典优先级失败：{error}"))?;
    conn.execute(
        "INSERT INTO dictionaries
            (id, name, source, lang, entry_count, priority, builtin, path, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?8)",
        params![
            id,
            name,
            source,
            lang,
            entry_count,
            priority,
            path,
            now_millis()
        ],
    )
    .map_err(|error| format!("登记词典失败：{error}"))?;
    get_dictionary(conn, id)?.ok_or_else(|| "写入后未找到词典".to_string())
}

pub fn delete_dictionary(conn: &Connection, id: &str) -> Result<Dictionary, String> {
    let dictionary = get_dictionary(conn, id)?.ok_or_else(|| "词典不存在".to_string())?;
    if dictionary.builtin {
        return Err("内置词典不能删除".to_string());
    }
    conn.execute("DELETE FROM dictionaries WHERE id = ?1", params![id])
        .map_err(|error| format!("删除词典失败：{error}"))?;
    Ok(dictionary)
}

#[cfg(feature = "ai")]
pub fn install_downloaded_dictionary(
    conn: &Connection,
    id: &str,
    name: &str,
    source: &str,
    lang: &str,
    entry_count: i64,
    path: &str,
) -> Result<(), String> {
    let updated = conn
        .execute(
            "UPDATE dictionaries SET name = ?2, source = ?3, lang = ?4, entry_count = ?5, path = ?6
         WHERE id = ?1 AND builtin = 0",
            params![id, name, source, lang, entry_count, path],
        )
        .map_err(|error| error.to_string())?;
    if updated == 0 {
        insert_user_dictionary(conn, id, name, source, lang, entry_count, path)?;
    }
    Ok(())
}

pub fn set_dictionary_priority(conn: &Connection, ids: &[String]) -> Result<(), String> {
    with_transaction(conn, |conn| {
        for (index, id) in ids.iter().enumerate() {
            let affected = conn
                .execute(
                    "UPDATE dictionaries SET priority = ?1 WHERE id = ?2",
                    params![index as i64, id],
                )
                .map_err(|error| format!("更新词典优先级失败：{error}"))?;
            if affected == 0 {
                return Err(format!("词典不存在：{id}"));
            }
        }
        Ok(())
    })
}

pub fn record_lookup(
    conn: &Connection,
    term: &str,
    book_id: Option<&str>,
    dict_id: Option<&str>,
) -> Result<(), String> {
    // 同一次查词可能由词典与知识库先后命中；按词 + 书去重，历史只保留一行。
    conn.execute(
        "DELETE FROM lookup_history WHERE term = ?1 AND book_id IS ?2",
        params![term, book_id],
    )
    .map_err(|error| format!("清理查词历史失败：{error}"))?;
    conn.execute(
        "INSERT INTO lookup_history (term, book_id, dict_id, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![term, book_id, dict_id, now_millis()],
    )
    .map_err(|error| format!("记录查词历史失败：{error}"))?;
    conn.execute(
        "DELETE FROM lookup_history WHERE id NOT IN
            (SELECT id FROM lookup_history ORDER BY created_at DESC LIMIT 200)",
        [],
    )
    .map_err(|error| format!("清理查词历史失败：{error}"))?;
    Ok(())
}

pub fn list_lookup_history(
    conn: &Connection,
    limit: i64,
) -> Result<Vec<LookupHistoryEntry>, String> {
    let limit = limit.clamp(1, 50);
    let mut statement = conn
        .prepare(
            "SELECT id, term, book_id, created_at FROM lookup_history
             ORDER BY created_at DESC, id DESC LIMIT ?1",
        )
        .map_err(|error| format!("准备查词历史查询失败：{error}"))?;
    let rows = statement
        .query_map(params![limit], |row| {
            Ok(LookupHistoryEntry {
                id: row.get(0)?,
                term: row.get(1)?,
                book_id: row.get(2)?,
                created_at: row.get(3)?,
            })
        })
        .map_err(|error| format!("查询查词历史失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取查词历史失败：{error}"))
}

pub fn clear_lookup_history(conn: &Connection) -> Result<(), String> {
    conn.execute("DELETE FROM lookup_history", [])
        .map_err(|error| format!("清空查词历史失败：{error}"))?;
    Ok(())
}

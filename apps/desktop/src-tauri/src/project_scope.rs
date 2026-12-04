//! 项目范围快照：一次运行读到的书单与内容版本的固定引用。
//!
//! 快照在运行开始时创建，后续检索按快照成员收窄；项目 revision 变化后
//! 读取仍可用但发布必须重新规划。项目删除后快照保留用于诊断。

use crate::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::State;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopeBookRow {
    pub book_id: String,
    pub title: String,
    pub source_revision: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopeSnapshotRow {
    pub snapshot_id: String,
    pub kind: String,
    pub project_id: Option<String>,
    pub project_revision: Option<String>,
    pub bound_chapter_index: Option<i64>,
    pub digest: String,
    pub created_at: i64,
    pub project_exists: bool,
    pub archived: bool,
    /// 项目 revision 已变化：读取可继续，发布必须重新规划。
    pub stale: bool,
    pub books: Vec<ScopeBookRow>,
}

fn new_snapshot_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let counter = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!(
        "scope-{}-{}-{}",
        crate::now_millis(),
        std::process::id(),
        counter
    )
}

fn digest_of(
    project_id: &str,
    revision: &str,
    bound_chapter_index: Option<i64>,
    books: &[ScopeBookRow],
) -> String {
    let mut members: Vec<String> = books
        .iter()
        .map(|book| format!("{}:{}", book.book_id, book.source_revision))
        .collect();
    members.sort();
    let mut hasher = Sha256::new();
    hasher.update(project_id.as_bytes());
    hasher.update([0]);
    hasher.update(revision.as_bytes());
    hasher.update([0]);
    hasher.update(bound_chapter_index.unwrap_or(-1).to_string().as_bytes());
    for member in members {
        hasher.update([0]);
        hasher.update(member.as_bytes());
    }
    hex::encode(hasher.finalize())
}

fn project_books(conn: &Connection, project_id: &str) -> Result<Vec<ScopeBookRow>, String> {
    let mut statement = conn
        .prepare(
            "SELECT b.id, b.title, b.file_hash
             FROM learning_project_books pb
             JOIN active_books b ON b.id = pb.book_id
             WHERE pb.project_id = ?1
             ORDER BY pb.position, pb.book_id",
        )
        .map_err(|error| format!("准备项目书单查询失败：{error}"))?;
    let rows = statement
        .query_map(params![project_id], |row| {
            Ok(ScopeBookRow {
                book_id: row.get(0)?,
                title: row.get(1)?,
                source_revision: row.get(2)?,
            })
        })
        .map_err(|error| format!("查询项目书单失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取项目书单失败：{error}"))
}

pub fn create_snapshot(
    conn: &Connection,
    project_id: &str,
    requested_book_ids: Option<&[String]>,
    bound_chapter_index: Option<i64>,
) -> Result<ScopeSnapshotRow, String> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err("PROJECT_NOT_FOUND: 项目不存在".to_string());
    }
    if let Some(bound) = bound_chapter_index {
        if bound < 0 {
            return Err("SCOPE_EMPTY: 阅读边界无效".to_string());
        }
    }
    let header = conn
        .query_row(
            "SELECT revision, status FROM learning_projects WHERE id = ?1",
            params![project_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(|error| format!("读取项目失败：{error}"))?;
    let Some((revision, status)) = header else {
        return Err("PROJECT_NOT_FOUND: 项目不存在".to_string());
    };

    let all_books = project_books(conn, project_id)?;
    if all_books.is_empty() {
        return Err("SCOPE_EMPTY: 项目没有可检索的书籍".to_string());
    }
    let books: Vec<ScopeBookRow> = match requested_book_ids {
        None => all_books,
        Some(raw) => {
            if raw.is_empty() {
                return Err("SCOPE_EMPTY: 未指定书籍".to_string());
            }
            let mut wanted: Vec<&str> = raw.iter().map(|id| id.trim()).collect();
            wanted.sort_unstable();
            wanted.dedup();
            let mut selected = Vec::with_capacity(wanted.len());
            for id in wanted {
                let Some(book) = all_books.iter().find(|book| book.book_id == id) else {
                    return Err(format!("SCOPE_DENIED: 书 {id} 不在项目范围内"));
                };
                selected.push(book.clone());
            }
            selected
        }
    };

    let digest = digest_of(project_id, &revision, bound_chapter_index, &books);
    let snapshot_id = new_snapshot_id();
    let now = crate::now_millis();
    let transaction = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启范围快照事务失败：{error}"))?;
    transaction
        .execute(
            "INSERT INTO project_scope_snapshots
               (id, kind, project_id, project_revision, bound_chapter_index, digest, created_at)
             VALUES (?1, 'project', ?2, ?3, ?4, ?5, ?6)",
            params![
                snapshot_id,
                project_id,
                revision,
                bound_chapter_index,
                digest,
                now
            ],
        )
        .map_err(|error| format!("写入范围快照失败：{error}"))?;
    for book in &books {
        transaction
            .execute(
                "INSERT INTO project_scope_members (snapshot_id, book_id, source_revision)
                 VALUES (?1, ?2, ?3)",
                params![snapshot_id, book.book_id, book.source_revision],
            )
            .map_err(|error| format!("写入快照成员失败：{error}"))?;
    }
    transaction
        .commit()
        .map_err(|error| format!("提交范围快照失败：{error}"))?;

    Ok(ScopeSnapshotRow {
        snapshot_id,
        kind: "project".to_string(),
        project_id: Some(project_id.to_string()),
        project_revision: Some(revision),
        bound_chapter_index,
        digest,
        created_at: now,
        project_exists: true,
        archived: status == "archived",
        stale: false,
        books,
    })
}

pub fn load_snapshot(conn: &Connection, snapshot_id: &str) -> Result<ScopeSnapshotRow, String> {
    let header = conn
        .query_row(
            "SELECT id, kind, project_id, project_revision, bound_chapter_index, digest, created_at
             FROM project_scope_snapshots WHERE id = ?1",
            params![snapshot_id.trim()],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<i64>>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, i64>(6)?,
                ))
            },
        )
        .optional()
        .map_err(|error| format!("读取范围快照失败：{error}"))?;
    let Some((
        snapshot_id,
        kind,
        project_id,
        project_revision,
        bound_chapter_index,
        digest,
        created_at,
    )) = header
    else {
        return Err("SCOPE_NOT_FOUND: 范围快照不存在".to_string());
    };

    let mut statement = conn
        .prepare(
            "SELECT m.book_id, COALESCE(b.title, ''), m.source_revision
             FROM project_scope_members m
             LEFT JOIN books b ON b.id = m.book_id
             WHERE m.snapshot_id = ?1
             ORDER BY m.book_id",
        )
        .map_err(|error| format!("准备快照成员查询失败：{error}"))?;
    let member_rows = statement
        .query_map(params![snapshot_id], |row| {
            Ok(ScopeBookRow {
                book_id: row.get(0)?,
                title: row.get(1)?,
                source_revision: row.get(2)?,
            })
        })
        .map_err(|error| format!("查询快照成员失败：{error}"))?;
    let books = member_rows
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取快照成员失败：{error}"))?;

    let live = project_id.as_deref().and_then(|id| {
        conn.query_row(
            "SELECT revision, status FROM learning_projects WHERE id = ?1",
            params![id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .ok()
        .flatten()
    });
    let (project_exists, archived, stale) = match live {
        Some((revision, status)) => (
            true,
            status == "archived",
            project_revision.as_deref() != Some(revision.as_str()),
        ),
        None => (false, false, false),
    };

    Ok(ScopeSnapshotRow {
        snapshot_id,
        kind,
        project_id,
        project_revision,
        bound_chapter_index,
        digest,
        created_at,
        project_exists,
        archived,
        stale,
        books,
    })
}

/// 发布/写入前的快照校验：归档、删除与 revision 变化分别拒绝。
pub fn assert_current(conn: &Connection, snapshot_id: &str) -> Result<ScopeSnapshotRow, String> {
    let snapshot = load_snapshot(conn, snapshot_id)?;
    if !snapshot.project_exists {
        return Err("PROJECT_DELETED: 项目已删除，不能继续写入".to_string());
    }
    if snapshot.stale {
        return Err("SCOPE_CHANGED: 项目已更新，请重新规划".to_string());
    }
    if snapshot.archived {
        return Err("PROJECT_ARCHIVED: 项目已归档，不能继续写入".to_string());
    }
    Ok(snapshot)
}

#[tauri::command]
pub fn project_scope_create(
    state: State<'_, AppState>,
    project_id: String,
    book_ids: Option<Vec<String>>,
    bound_chapter_index: Option<i64>,
) -> Result<ScopeSnapshotRow, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    create_snapshot(&conn, &project_id, book_ids.as_deref(), bound_chapter_index)
}

#[tauri::command]
pub fn project_scope_get(
    state: State<'_, AppState>,
    snapshot_id: String,
) -> Result<ScopeSnapshotRow, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    load_snapshot(&conn, &snapshot_id)
}

#[tauri::command]
pub fn project_scope_assert_current(
    state: State<'_, AppState>,
    snapshot_id: String,
) -> Result<ScopeSnapshotRow, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    assert_current(&conn, &snapshot_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&conn).unwrap();
        conn
    }

    fn add_book(conn: &Connection, id: &str) {
        conn.execute(
            "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
             VALUES (?1, ?2, 'epub', ?3, ?4, 1)",
            params![
                id,
                format!("书 {id}"),
                format!("hash-{id}"),
                format!("{id}.epub")
            ],
        )
        .unwrap();
    }

    fn add_project(conn: &Connection, id: &str, books: &[&str]) {
        conn.execute(
            "INSERT INTO learning_projects
               (id, title, goal, kind, status, created_at, updated_at)
             VALUES (?1, ?2, '', 'multi', 'active', 1, 1)",
            params![id, format!("项目 {id}")],
        )
        .unwrap();
        for (position, book) in books.iter().enumerate() {
            conn.execute(
                "INSERT INTO learning_project_books
                   (project_id, book_id, position, role, created_at)
                 VALUES (?1, ?2, ?3, 'core', 1)",
                params![id, book, position as i64],
            )
            .unwrap();
        }
    }

    #[test]
    fn snapshot_records_members_and_revision() {
        let conn = memory_db();
        add_book(&conn, "b1");
        add_book(&conn, "b2");
        add_project(&conn, "p1", &["b1", "b2"]);

        let snapshot = create_snapshot(&conn, "p1", None, Some(3)).unwrap();
        assert_eq!(snapshot.kind, "project");
        assert_eq!(snapshot.project_revision.as_deref(), Some("1"));
        assert_eq!(snapshot.books.len(), 2);
        assert_eq!(snapshot.bound_chapter_index, Some(3));
        assert!(!snapshot.stale);

        let loaded = load_snapshot(&conn, &snapshot.snapshot_id).unwrap();
        assert_eq!(loaded.books, snapshot.books);
        assert_eq!(loaded.digest, snapshot.digest);
        assert!(loaded.project_exists);
        assert!(!loaded.stale);
    }

    #[test]
    fn subset_is_allowed_but_out_of_scope_book_is_denied() {
        let conn = memory_db();
        add_book(&conn, "b1");
        add_book(&conn, "b2");
        add_book(&conn, "b3");
        add_project(&conn, "p1", &["b1", "b2"]);

        let subset = create_snapshot(&conn, "p1", Some(&["b2".to_string()]), None).unwrap();
        assert_eq!(subset.books.len(), 1);
        assert_eq!(subset.books[0].book_id, "b2");

        let denied = create_snapshot(&conn, "p1", Some(&["b3".to_string()]), None).unwrap_err();
        assert!(denied.starts_with("SCOPE_DENIED"), "{denied}");
    }

    #[test]
    fn revision_change_marks_stale_and_blocks_write() {
        let conn = memory_db();
        add_book(&conn, "b1");
        add_project(&conn, "p1", &["b1"]);
        let snapshot = create_snapshot(&conn, "p1", None, None).unwrap();

        conn.execute(
            "UPDATE learning_projects SET revision = '2', updated_at = 2 WHERE id = 'p1'",
            [],
        )
        .unwrap();

        let loaded = load_snapshot(&conn, &snapshot.snapshot_id).unwrap();
        assert!(loaded.stale);
        assert_eq!(loaded.project_revision.as_deref(), Some("1"));
        let error = assert_current(&conn, &snapshot.snapshot_id).unwrap_err();
        assert!(error.starts_with("SCOPE_CHANGED"), "{error}");
    }

    #[test]
    fn deleted_project_keeps_snapshot_but_blocks_write() {
        let conn = memory_db();
        add_book(&conn, "b1");
        add_project(&conn, "p1", &["b1"]);
        let snapshot = create_snapshot(&conn, "p1", None, None).unwrap();

        conn.execute("DELETE FROM learning_projects WHERE id = 'p1'", [])
            .unwrap();

        let loaded = load_snapshot(&conn, &snapshot.snapshot_id).unwrap();
        assert!(!loaded.project_exists);
        assert_eq!(loaded.books.len(), 1);
        let error = assert_current(&conn, &snapshot.snapshot_id).unwrap_err();
        assert!(error.starts_with("PROJECT_DELETED"), "{error}");
    }

    #[test]
    fn archived_project_reads_with_flag_and_rejects_write() {
        let conn = memory_db();
        add_book(&conn, "b1");
        add_project(&conn, "p1", &["b1"]);
        let snapshot = create_snapshot(&conn, "p1", None, None).unwrap();
        conn.execute(
            "UPDATE learning_projects SET status = 'archived' WHERE id = 'p1'",
            [],
        )
        .unwrap();

        let loaded = load_snapshot(&conn, &snapshot.snapshot_id).unwrap();
        assert!(loaded.archived);
        assert!(!loaded.stale);
        let error = assert_current(&conn, &snapshot.snapshot_id).unwrap_err();
        assert!(error.starts_with("PROJECT_ARCHIVED"), "{error}");
    }

    #[test]
    fn digest_changes_when_member_set_changes() {
        let conn = memory_db();
        add_book(&conn, "b1");
        add_book(&conn, "b2");
        add_project(&conn, "p1", &["b1", "b2"]);

        let all = create_snapshot(&conn, "p1", None, None).unwrap();
        let subset = create_snapshot(&conn, "p1", Some(&["b1".to_string()]), None).unwrap();
        assert_ne!(all.digest, subset.digest);
        let again = create_snapshot(&conn, "p1", Some(&["b1".to_string()]), None).unwrap();
        assert_eq!(subset.digest, again.digest);
    }

    #[test]
    fn empty_project_is_rejected() {
        let conn = memory_db();
        add_project(&conn, "p1", &[]);
        let error = create_snapshot(&conn, "p1", None, None).unwrap_err();
        assert!(error.starts_with("SCOPE_EMPTY"), "{error}");
    }
}

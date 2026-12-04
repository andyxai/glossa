use super::models::{Book, BookShelfFlag, NewBook, Progress, Project, ProjectNode, TrashedBook};
use super::schema::with_transaction;
use super::time::now_millis;
use rusqlite::{params, Connection, OptionalExtension};
#[cfg(any(feature = "cloud", test))]
use serde::{Deserialize, Serialize};
use sha2::Digest;

const BOOK_COLUMNS: &str = "
    b.id, b.title, b.author, b.language, b.format, b.cover_name,
    b.created_at, b.last_opened_at,
    COALESCE(p.fraction, 0), p.cfi, b.project_id, b.favorite, b.read_later
";

fn row_to_book(row: &rusqlite::Row<'_>) -> rusqlite::Result<Book> {
    Ok(Book {
        id: row.get(0)?,
        title: row.get(1)?,
        author: row.get(2)?,
        language: row.get(3)?,
        format: row.get(4)?,
        has_cover: row.get::<_, Option<String>>(5)?.is_some(),
        created_at: row.get(6)?,
        last_opened_at: row.get(7)?,
        fraction: row.get(8)?,
        cfi: row.get(9)?,
        project_id: row.get(10)?,
        favorite: row.get(11)?,
        read_later: row.get(12)?,
    })
}

const PROJECT_COLUMNS: &str = "
    p.id, p.title, p.created_at, p.kind, p.source_path, COUNT(b.id)
";

fn row_to_project(row: &rusqlite::Row<'_>) -> rusqlite::Result<Project> {
    Ok(Project {
        id: row.get(0)?,
        title: row.get(1)?,
        created_at: row.get(2)?,
        kind: row.get(3)?,
        source_path: row.get(4)?,
        book_count: row.get(5)?,
    })
}

/** 文件夹节点 id 由项目与相对路径决定，递归导入时不必先查父节点。 */
pub fn folder_node_id(project_id: &str, relative_path: &str) -> String {
    let digest = sha2::Sha256::digest(format!("{project_id}:{relative_path}").as_bytes());
    format!("node-dir-{}", &hex::encode(digest)[..24])
}

pub fn book_node_id(book_id: &str) -> String {
    format!("node-{book_id}")
}

pub fn list_projects(conn: &Connection) -> Result<Vec<Project>, String> {
    let sql = format!(
        "SELECT {PROJECT_COLUMNS}
         FROM projects p
         JOIN active_books b ON b.project_id = p.id
         GROUP BY p.id
         ORDER BY p.created_at DESC"
    );
    let mut statement = conn
        .prepare(&sql)
        .map_err(|error| format!("准备项目查询失败：{error}"))?;
    let rows = statement
        .query_map([], row_to_project)
        .map_err(|error| format!("查询项目失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取项目失败：{error}"))
}

pub fn get_project(conn: &Connection, id: &str) -> Result<Option<Project>, String> {
    let sql = format!(
        "SELECT {PROJECT_COLUMNS}
         FROM projects p
         LEFT JOIN active_books b ON b.project_id = p.id
         WHERE p.id = ?1
         GROUP BY p.id"
    );
    conn.query_row(&sql, params![id], row_to_project)
        .optional()
        .map_err(|error| format!("读取项目失败：{error}"))
}

pub fn ensure_project(
    conn: &Connection,
    id: &str,
    title: &str,
    kind: &str,
    source_path: Option<&str>,
) -> Result<Project, String> {
    conn.execute(
        "INSERT INTO projects (id, title, created_at, kind, source_path)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, source_path = excluded.source_path",
        params![id, title, now_millis(), kind, source_path],
    )
    .map_err(|error| format!("写入项目失败：{error}"))?;
    get_project(conn, id)?.ok_or_else(|| "写入后未找到项目".to_string())
}

/// 单书项目固定为 `project-{book_id}`，导入时不需要额外的项目选择。
pub fn ensure_single_project(
    conn: &Connection,
    book_id: &str,
    title: &str,
    file_name: &str,
    created_at: i64,
) -> Result<(), String> {
    let project_id = format!("project-{book_id}");
    conn.execute(
        "INSERT INTO projects (id, title, created_at, kind, source_path)
         VALUES (?1, ?2, ?3, 'single', NULL)
         ON CONFLICT(id) DO NOTHING",
        params![project_id, title, created_at],
    )
    .map_err(|error| format!("写入单书项目失败：{error}"))?;
    conn.execute(
        "UPDATE books SET project_id = ?1 WHERE id = ?2 AND project_id IS NULL",
        params![project_id, book_id],
    )
    .map_err(|error| format!("关联单书项目失败：{error}"))?;
    conn.execute(
        "INSERT INTO project_nodes
            (id, project_id, parent_id, kind, name, relative_path, book_id, position)
         VALUES (?1, ?2, NULL, 'book', ?3, ?4, ?5, 0)
         ON CONFLICT(project_id, relative_path) DO UPDATE SET
            name = excluded.name,
            book_id = excluded.book_id",
        params![book_node_id(book_id), project_id, title, file_name, book_id],
    )
    .map_err(|error| format!("写入单书项目节点失败：{error}"))?;
    Ok(())
}

/** 重复导入命中已有书时，仍要保证它有一个可展示的项目。 */
pub fn ensure_book_project(conn: &Connection, book_id: &str) -> Result<(), String> {
    let row = conn
        .query_row(
            "SELECT title, file_name, created_at, project_id FROM books WHERE id = ?1",
            params![book_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            },
        )
        .optional()
        .map_err(|error| format!("读取书籍归属失败：{error}"))?
        .ok_or_else(|| "书籍不存在".to_string())?;
    if row.3.is_some() {
        return Ok(());
    }
    ensure_single_project(conn, book_id, &row.0, &row.1, row.2)
}

/** 文件夹导入以最新一次归属为准：移动书籍、重建目标节点并清理旧空项目。 */
pub fn attach_book_to_project(
    conn: &Connection,
    book_id: &str,
    project_id: &str,
    parent_id: Option<&str>,
    name: &str,
    relative_path: &str,
    position: i64,
) -> Result<(), String> {
    let transaction = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启项目归属事务失败：{error}"))?;
    require_active_book(&transaction, book_id)?;
    let previous: Option<String> = transaction
        .query_row(
            "SELECT project_id FROM books WHERE id = ?1",
            params![book_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(|error| format!("读取旧项目失败：{error}"))?
        .flatten();
    transaction
        .execute(
            "UPDATE books SET project_id = ?1 WHERE id = ?2",
            params![project_id, book_id],
        )
        .map_err(|error| format!("更新书籍项目失败：{error}"))?;
    transaction
        .execute(
            "DELETE FROM project_nodes WHERE book_id = ?1 AND project_id <> ?2",
            params![book_id, project_id],
        )
        .map_err(|error| format!("清理旧项目节点失败：{error}"))?;
    transaction
        .execute(
            "DELETE FROM project_nodes
             WHERE project_id = ?1 AND (book_id = ?2 OR relative_path = ?3)",
            params![project_id, book_id, relative_path],
        )
        .map_err(|error| format!("更新项目节点失败：{error}"))?;
    transaction
        .execute(
            "INSERT INTO project_nodes
                (id, project_id, parent_id, kind, name, relative_path, book_id, position)
             VALUES (?1, ?2, ?3, 'book', ?4, ?5, ?6, ?7)",
            params![
                book_node_id(book_id),
                project_id,
                parent_id,
                name,
                relative_path,
                book_id,
                position
            ],
        )
        .map_err(|error| format!("写入项目节点失败：{error}"))?;
    if previous.as_deref() != Some(project_id) {
        transaction
            .execute(
                "DELETE FROM projects
                 WHERE id = ?1
                   AND NOT EXISTS (SELECT 1 FROM books b WHERE b.project_id = ?1)",
                params![previous.as_deref().unwrap_or("")],
            )
            .map_err(|error| format!("清理空项目失败：{error}"))?;
    }
    transaction
        .commit()
        .map_err(|error| format!("提交项目归属事务失败：{error}"))?;
    Ok(())
}

pub fn ensure_folder_node(
    conn: &Connection,
    project_id: &str,
    parent_id: Option<&str>,
    name: &str,
    relative_path: &str,
    position: i64,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO project_nodes
            (id, project_id, parent_id, kind, name, relative_path, book_id, position)
         VALUES (?1, ?2, ?3, 'folder', ?4, ?5, NULL, ?6)
         ON CONFLICT(project_id, relative_path) DO UPDATE SET
            parent_id = excluded.parent_id,
            name = excluded.name,
            position = excluded.position",
        params![
            folder_node_id(project_id, relative_path),
            project_id,
            parent_id,
            name,
            relative_path,
            position
        ],
    )
    .map_err(|error| format!("写入文件夹节点失败：{error}"))?;
    Ok(())
}

pub fn list_project_nodes(conn: &Connection, project_id: &str) -> Result<Vec<ProjectNode>, String> {
    let mut statement = conn
        .prepare(
            "WITH RECURSIVE visible(id, parent_id) AS (
                SELECT n.id, n.parent_id FROM project_nodes n
                JOIN active_books b ON b.id = n.book_id
                WHERE n.project_id = ?1
                UNION
                SELECT n.id, n.parent_id FROM project_nodes n
                JOIN visible v ON v.parent_id = n.id
                WHERE n.project_id = ?1
             )
             SELECT n.id, n.project_id, n.parent_id, n.kind, n.name, n.relative_path,
                    n.book_id, n.position
             FROM project_nodes n JOIN visible v ON v.id = n.id
             ORDER BY n.position ASC, n.name ASC",
        )
        .map_err(|error| format!("准备项目树查询失败：{error}"))?;
    let rows = statement
        .query_map(params![project_id], |row| {
            Ok(ProjectNode {
                id: row.get(0)?,
                project_id: row.get(1)?,
                parent_id: row.get(2)?,
                kind: row.get(3)?,
                name: row.get(4)?,
                relative_path: row.get(5)?,
                book_id: row.get(6)?,
                position: row.get(7)?,
            })
        })
        .map_err(|error| format!("查询项目树失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取项目树失败：{error}"))
}

pub fn delete_project(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute(
        "DELETE FROM projects WHERE id = ?1
         AND NOT EXISTS (SELECT 1 FROM books WHERE project_id = ?1)",
        params![id],
    )
    .map_err(|error| format!("删除项目失败：{error}"))?;
    Ok(())
}

pub fn list_books(conn: &Connection) -> Result<Vec<Book>, String> {
    let sql = format!(
        "SELECT {BOOK_COLUMNS}
         FROM active_books b
         LEFT JOIN reading_progress p ON p.book_id = b.id
         ORDER BY COALESCE(b.last_opened_at, b.created_at) DESC"
    );
    let mut statement = conn
        .prepare(&sql)
        .map_err(|error| format!("准备书库查询失败：{error}"))?;
    let rows = statement
        .query_map([], row_to_book)
        .map_err(|error| format!("查询书库失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取书库失败：{error}"))
}

pub fn get_book(conn: &Connection, id: &str) -> Result<Option<Book>, String> {
    let sql = format!(
        "SELECT {BOOK_COLUMNS}
         FROM active_books b
         LEFT JOIN reading_progress p ON p.book_id = b.id
         WHERE b.id = ?1"
    );
    conn.query_row(&sql, params![id], row_to_book)
        .optional()
        .map_err(|error| format!("读取书籍失败：{error}"))
}

pub fn set_book_shelf_flag(
    conn: &Connection,
    id: &str,
    flag: BookShelfFlag,
    enabled: bool,
) -> Result<(), String> {
    let sql = match flag {
        BookShelfFlag::Favorite => "UPDATE books SET favorite = ?2 WHERE id = ?1",
        BookShelfFlag::ReadLater => "UPDATE books SET read_later = ?2 WHERE id = ?1",
    };
    let updated = conn
        .execute(sql, params![id, enabled])
        .map_err(|error| format!("保存书籍标记失败：{error}"))?;
    if updated == 0 {
        return Err("book_not_found".into());
    }
    Ok(())
}

pub fn find_by_hash(conn: &Connection, hash: &str) -> Result<Option<String>, String> {
    let matching: Option<(String, bool)> = conn
        .query_row(
            "SELECT id, trashed_at IS NOT NULL FROM books WHERE file_hash = ?1",
            [hash],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| format!("查询重复书籍失败：{error}"))?;
    match matching {
        Some((id, true)) => Err(format!("book_in_trash:{id}")),
        Some((id, false)) => Ok(Some(id)),
        None => Ok(None),
    }
}

pub fn list_trashed_books(conn: &Connection) -> Result<Vec<TrashedBook>, String> {
    let sql = format!(
        "SELECT {BOOK_COLUMNS}, b.trashed_at
         FROM books b
         LEFT JOIN reading_progress p ON p.book_id = b.id
         WHERE b.trashed_at IS NOT NULL
         ORDER BY b.trashed_at DESC, b.id"
    );
    let mut statement = conn.prepare(&sql).map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok(TrashedBook {
                book: row_to_book(row)?,
                trashed_at: row.get(13)?,
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())
}

pub fn book_is_trashed(conn: &Connection, id: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1 AND trashed_at IS NOT NULL)",
        [id],
        |row| row.get(0),
    )
    .map_err(|error| error.to_string())
}

pub fn require_active_book(conn: &Connection, id: &str) -> Result<(), String> {
    let active: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM active_books WHERE id = ?1)",
            [id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if !active {
        return Err("book_not_found".into());
    }
    Ok(())
}

pub fn trash_book(conn: &Connection, id: &str) -> Result<(), String> {
    require_trash_ready(conn, "b.id = ?1", id)?;
    let found = conn
        .execute(
            "UPDATE books SET trashed_at = COALESCE(trashed_at, ?2) WHERE id = ?1",
            params![id, now_millis()],
        )
        .map_err(|error| error.to_string())?;
    if found == 0 {
        return Err("book_not_found".into());
    }
    Ok(())
}

pub fn trash_project_books(conn: &Connection, project_id: &str) -> Result<(), String> {
    require_trash_ready(conn, "b.project_id = ?1", project_id)?;
    conn.execute(
        "UPDATE books SET trashed_at = ?2 WHERE project_id = ?1 AND trashed_at IS NULL",
        params![project_id, now_millis()],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

fn require_trash_ready(conn: &Connection, predicate: &str, value: &str) -> Result<(), String> {
    let sql = format!(
        "SELECT EXISTS(
            SELECT 1 FROM active_books b WHERE {predicate}
              AND (
                EXISTS(SELECT 1 FROM compile_jobs j WHERE j.book_id = b.id
                    AND j.status IN ('queued', 'running'))
                OR EXISTS(SELECT 1 FROM domain_books m JOIN domain_jobs j ON j.domain_id = m.domain_id
                    WHERE m.book_id = b.id AND j.status IN ('queued', 'running'))
              )
        )"
    );
    let busy: bool = conn
        .query_row(&sql, [value], |row| row.get(0))
        .map_err(|error| error.to_string())?;
    if busy {
        return Err("book_trash_busy".into());
    }
    Ok(())
}

pub fn restore_trashed_book(conn: &Connection, id: &str) -> Result<Book, String> {
    with_transaction(conn, |conn| {
        conn.execute("UPDATE books SET trashed_at = NULL WHERE id = ?1", [id])
            .map_err(|error| error.to_string())?;
        ensure_book_project(conn, id)?;
        get_book(conn, id)?.ok_or_else(|| "book_not_found".into())
    })
}

/// 网盘导入来源。`source_url` 是脱敏后的链接，不含提取码与访问令牌。
#[cfg(any(feature = "cloud", test))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudBookSource {
    pub book_id: String,
    pub provider: String,
    pub remote_id: Option<String>,
    pub remote_name: String,
    pub account: Option<String>,
    pub source_url: Option<String>,
    pub imported_at: i64,
}

#[cfg(any(feature = "cloud", test))]
pub fn upsert_cloud_source(conn: &Connection, source: &CloudBookSource) -> Result<(), String> {
    conn.execute(
        "INSERT INTO cloud_book_sources
            (book_id, provider, remote_id, remote_name, account, source_url, imported_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(book_id) DO UPDATE SET
            provider = excluded.provider,
            remote_id = excluded.remote_id,
            remote_name = excluded.remote_name,
            account = excluded.account,
            source_url = excluded.source_url,
            imported_at = excluded.imported_at",
        params![
            source.book_id,
            source.provider,
            source.remote_id,
            source.remote_name,
            source.account,
            source.source_url,
            source.imported_at,
        ],
    )
    .map(|_| ())
    .map_err(|error| format!("记录云盘来源失败：{error}"))
}

#[cfg(any(feature = "cloud", test))]
pub fn list_cloud_sources(conn: &Connection) -> Result<Vec<CloudBookSource>, String> {
    let mut statement = conn
        .prepare(
            "SELECT book_id, provider, remote_id, remote_name, account, source_url, imported_at
             FROM cloud_book_sources
             ORDER BY imported_at DESC",
        )
        .map_err(|error| format!("读取云盘来源失败：{error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok(CloudBookSource {
                book_id: row.get(0)?,
                provider: row.get(1)?,
                remote_id: row.get(2)?,
                remote_name: row.get(3)?,
                account: row.get(4)?,
                source_url: row.get(5)?,
                imported_at: row.get(6)?,
            })
        })
        .map_err(|error| format!("读取云盘来源失败：{error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("读取云盘来源失败：{error}"))
}

pub fn insert_book(conn: &Connection, book: &NewBook<'_>) -> Result<Book, String> {
    with_transaction(conn, |conn| {
        conn.execute(
            "INSERT INTO books (id, title, author, language, format, file_hash, file_name, cover_name, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                book.id,
                book.title,
                book.author,
                book.language,
                book.format,
                book.file_hash,
                book.file_name,
                book.cover_name,
                book.created_at
            ],
        )
        .map_err(|error| format!("写入书籍失败：{error}"))?;

        ensure_single_project(conn, book.id, book.title, book.file_name, book.created_at)?;

        get_book(conn, book.id)?.ok_or_else(|| "写入后未找到书籍".to_string())
    })
}

pub fn touch_opened(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE books SET last_opened_at = ?1 WHERE id = ?2",
        params![now_millis(), id],
    )
    .map_err(|error| format!("更新最近阅读失败：{error}"))?;
    Ok(())
}

pub fn file_name(conn: &Connection, id: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT file_name FROM books WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| format!("读取书籍文件失败：{error}"))
}

pub fn cover_name(conn: &Connection, id: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT cover_name FROM books WHERE id = ?1",
        params![id],
        |row| row.get::<_, Option<String>>(0),
    )
    .optional()
    .map(|row| row.flatten())
    .map_err(|error| format!("读取封面失败：{error}"))
}

pub fn set_cover_name(conn: &Connection, id: &str, cover_name: Option<&str>) -> Result<(), String> {
    let affected = conn
        .execute(
            "UPDATE books SET cover_name = ?1 WHERE id = ?2",
            params![cover_name, id],
        )
        .map_err(|error| format!("更新封面失败：{error}"))?;
    if affected == 0 {
        return Err("书籍不存在".to_string());
    }
    Ok(())
}

pub fn save_progress(
    conn: &Connection,
    id: &str,
    cfi: Option<&str>,
    fraction: f64,
    stable_page: Option<i64>,
) -> Result<(), String> {
    let fraction = fraction.clamp(0.0, 1.0);
    with_transaction(conn, |conn| {
        conn.execute(
            "INSERT INTO reading_progress (book_id, cfi, fraction, stable_page, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(book_id) DO UPDATE SET
                cfi = excluded.cfi,
                fraction = excluded.fraction,
                -- 章节尚未抽取时前端算不出页码，保留上一次的值而不是清空。
                stable_page = COALESCE(excluded.stable_page, reading_progress.stable_page),
                updated_at = excluded.updated_at",
            params![id, cfi, fraction, stable_page, now_millis()],
        )
        .map_err(|error| format!("保存进度失败：{error}"))?;
        conn.execute(
            "UPDATE books SET last_opened_at = ?1 WHERE id = ?2",
            params![now_millis(), id],
        )
        .map_err(|error| format!("更新最近阅读失败：{error}"))?;
        Ok(())
    })
}

pub fn get_progress(conn: &Connection, id: &str) -> Result<Option<Progress>, String> {
    conn.query_row(
        "SELECT fraction, cfi, stable_page FROM reading_progress WHERE book_id = ?1",
        params![id],
        |row| {
            Ok(Progress {
                fraction: row.get(0)?,
                cfi: row.get(1)?,
                stable_page: row.get(2)?,
            })
        },
    )
    .optional()
    .map_err(|error| format!("读取进度失败：{error}"))
}

pub fn update_book(
    conn: &Connection,
    id: &str,
    title: &str,
    author: Option<&str>,
    language: Option<&str>,
) -> Result<Book, String> {
    let affected = conn
        .execute(
            "UPDATE books SET title = ?1, author = ?2, language = ?3 WHERE id = ?4",
            params![title, author, language, id],
        )
        .map_err(|error| format!("更新书籍信息失败：{error}"))?;
    if affected == 0 {
        return Err("书籍不存在".to_string());
    }
    get_book(conn, id)?.ok_or_else(|| "书籍不存在".to_string())
}

pub fn delete_book(conn: &Connection, id: &str) -> Result<(), String> {
    let transaction = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启删除事务失败：{error}"))?;
    let project_id: Option<String> = transaction
        .query_row(
            "SELECT project_id FROM books WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("读取书籍归属失败：{error}"))?
        .flatten();
    // FTS5 表不参与外键级联，必须在章节/分块消失前按 id 清理。
    transaction
        .execute(
            "DELETE FROM chapter_fts
             WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id = ?1)",
            params![id],
        )
        .map_err(|error| format!("清理章节索引失败：{error}"))?;
    transaction
        .execute(
            "DELETE FROM chunk_fts
             WHERE chunk_id IN (SELECT id FROM chunks WHERE book_id = ?1)",
            params![id],
        )
        .map_err(|error| format!("清理分块索引失败：{error}"))?;
    // assistant_sessions.book_id 是 ON DELETE SET NULL，但 book 作用域要求非空，
    // 直接删书会撞 CHECK 约束，所以先删除该书会话（消息随会话级联）。
    transaction
        .execute(
            "DELETE FROM assistant_sessions WHERE scope = 'book' AND book_id = ?1",
            params![id],
        )
        .map_err(|error| format!("清理助手会话失败：{error}"))?;
    // 节点必须先于书籍删除：project_nodes.book_id 是 ON DELETE SET NULL，
    // 先删书会把节点留成没有书的孤儿，树里计数虚高又点不开。
    transaction
        .execute("DELETE FROM project_nodes WHERE book_id = ?1", params![id])
        .map_err(|error| format!("清理项目节点失败：{error}"))?;
    let affected = transaction
        .execute("DELETE FROM books WHERE id = ?1", params![id])
        .map_err(|error| format!("删除书籍失败：{error}"))?;
    if affected == 0 {
        return Err("书籍不存在".to_string());
    }
    if let Some(project_id) = project_id.as_deref() {
        // 目录只是书的容器：书删光后逐层剪掉空目录，别在树里留「0 本书」。
        loop {
            let pruned = transaction
                .execute(
                    "DELETE FROM project_nodes
                     WHERE project_id = ?1 AND kind = 'folder'
                       AND id NOT IN (
                           SELECT parent_id FROM project_nodes
                           WHERE project_id = ?1 AND parent_id IS NOT NULL
                       )",
                    params![project_id],
                )
                .map_err(|error| format!("清理空项目目录失败：{error}"))?;
            if pruned == 0 {
                break;
            }
        }
    }
    transaction
        .execute(
            "DELETE FROM project_nodes WHERE kind = 'book' AND book_id IS NULL",
            [],
        )
        .map_err(|error| format!("清理孤立项目节点失败：{error}"))?;
    // 项目只是书的容器：最后一本书删掉后项目本身也消失。
    transaction
        .execute(
            "DELETE FROM projects
             WHERE NOT EXISTS (SELECT 1 FROM books b WHERE b.project_id = projects.id)",
            [],
        )
        .map_err(|error| format!("清理空项目失败：{error}"))?;
    // 仅由本书贡献来源的实体随来源一起失效；被 merge 指向的实体保留以免破坏外键。
    transaction
        .execute(
            "DELETE FROM entities
             WHERE NOT EXISTS (
                 SELECT 1 FROM entity_sources s WHERE s.entity_id = entities.id
             )
             AND id NOT IN (
                 SELECT merged_into FROM entities WHERE merged_into IS NOT NULL
             )",
            [],
        )
        .map_err(|error| format!("清理孤立实体失败：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("提交删除事务失败：{error}"))?;
    Ok(())
}

#[cfg(test)]
#[path = "tests/books.rs"]
mod tests;

use super::*;
use crate::db::tests::*;
use crate::db::{get_book, get_project, list_project_nodes, list_projects};
use rusqlite::{params, Connection};
use std::fs;

#[test]
fn project_migration_backfills_collections_and_single_books() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
         INSERT INTO schema_migrations VALUES (82, 0);
         CREATE TABLE tool_audit (
             id TEXT PRIMARY KEY,
             tool_id TEXT NOT NULL,
             source_type TEXT NOT NULL,
             source_id TEXT NOT NULL,
             args_json TEXT NOT NULL,
             result_json TEXT NOT NULL,
             undo_json TEXT,
             created_at INTEGER NOT NULL,
             undone_at INTEGER
         );
         CREATE TABLE collections (
             id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL
         );
         CREATE TABLE books (
             id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT, language TEXT,
             format TEXT NOT NULL, file_hash TEXT NOT NULL, file_name TEXT NOT NULL,
             cover_name TEXT, created_at INTEGER NOT NULL, last_opened_at INTEGER,
             active_compile_version INTEGER,
             collection_id TEXT REFERENCES collections(id)
         );
         CREATE TABLE reading_progress (
             book_id TEXT PRIMARY KEY, cfi TEXT, fraction REAL,
             stable_page INTEGER, updated_at INTEGER
         );
         CREATE TABLE relations (id TEXT PRIMARY KEY);
         CREATE TABLE quiz_questions (id TEXT PRIMARY KEY);
         CREATE TABLE mastery_evidence (id TEXT PRIMARY KEY);
         CREATE TABLE ai_ledger (id TEXT PRIMARY KEY);
         INSERT INTO collections VALUES ('collection-c1', '案卷', 1);
         INSERT INTO books (id, title, format, file_hash, file_name, created_at, collection_id)
             VALUES ('b1', '起诉状', 'txt', 'h1', 'b1.txt', 1, 'collection-c1');
         INSERT INTO books (id, title, format, file_hash, file_name, created_at)
             VALUES ('b2', '孤书', 'txt', 'h2', 'b2.txt', 2);",
    )
    .unwrap();
    migrate(&conn).unwrap();

    assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);
    let collection_book = get_book(&conn, "b1").unwrap().unwrap();
    assert_eq!(collection_book.project_id.as_deref(), Some("collection-c1"));
    let single_book = get_book(&conn, "b2").unwrap().unwrap();
    assert_eq!(single_book.project_id.as_deref(), Some("project-b2"));
    assert!(!single_book.favorite && !single_book.read_later);

    let projects = list_projects(&conn).unwrap();
    assert_eq!(projects.len(), 2);
    assert!(projects.iter().any(|project| project.kind == "folder"));
    let single = get_project(&conn, "project-b2").unwrap().unwrap();
    assert_eq!(single.kind, "single");
    assert_eq!(single.book_count, 1);
    assert_eq!(list_project_nodes(&conn, "project-b2").unwrap().len(), 1);
    assert_eq!(list_project_nodes(&conn, "collection-c1").unwrap().len(), 1);
}

#[test]
fn project_migration_clears_dangling_collection_refs() {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "OFF").unwrap();
    conn.execute_batch(
        "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
         INSERT INTO schema_migrations VALUES (82, 0);
         CREATE TABLE tool_audit (
             id TEXT PRIMARY KEY,
             tool_id TEXT NOT NULL,
             source_type TEXT NOT NULL,
             source_id TEXT NOT NULL,
             args_json TEXT NOT NULL,
             result_json TEXT NOT NULL,
             undo_json TEXT,
             created_at INTEGER NOT NULL,
             undone_at INTEGER
         );
         CREATE TABLE collections (
             id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL
         );
         CREATE TABLE books (
             id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT, language TEXT,
             format TEXT NOT NULL, file_hash TEXT NOT NULL, file_name TEXT NOT NULL,
             cover_name TEXT, created_at INTEGER NOT NULL, last_opened_at INTEGER,
             active_compile_version INTEGER,
             collection_id TEXT REFERENCES collections(id)
         );
         CREATE TABLE reading_progress (
             book_id TEXT PRIMARY KEY, cfi TEXT, fraction REAL,
             stable_page INTEGER, updated_at INTEGER
         );
         CREATE TABLE relations (id TEXT PRIMARY KEY);
         CREATE TABLE quiz_questions (id TEXT PRIMARY KEY);
         CREATE TABLE mastery_evidence (id TEXT PRIMARY KEY);
         CREATE TABLE ai_ledger (id TEXT PRIMARY KEY);
         INSERT INTO books (id, title, format, file_hash, file_name, created_at, collection_id)
             VALUES ('b1', '孤书', 'txt', 'h1', 'b1.txt', 1, 'collection-gone');",
    )
    .unwrap();
    // 应用连接默认开外键；悬挂引用会让迁移里的书节点插入失败。
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    migrate(&conn).unwrap();

    let book = get_book(&conn, "b1").unwrap().unwrap();
    assert_eq!(book.project_id.as_deref(), Some("project-b1"));
    assert_eq!(list_project_nodes(&conn, "project-b1").unwrap().len(), 1);
}

#[test]
fn refuses_future_schema_version() {
    let path = std::env::temp_dir().join(format!(
        "glossa-schema-{}-{}.sqlite3",
        std::process::id(),
        now_millis()
    ));
    {
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(&format!(
            "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
             INSERT INTO schema_migrations (version, applied_at) VALUES ({}, 0);",
            SCHEMA_VERSION + 1
        ))
        .unwrap();
    }
    let error = open(&path).unwrap_err();
    assert!(error.contains("高于"));
    let _ = fs::remove_file(&path);
}

#[test]
fn upgrade_preserves_v1_data() {
    let path = std::env::temp_dir().join(format!(
        "glossa-upgrade-{}-{}.sqlite3",
        std::process::id(),
        now_millis()
    ));
    create_v1_database(&path);
    let conn = open(&path).unwrap();
    assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);
    let foreign_keys: i64 = conn
        .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
        .unwrap();
    assert_eq!(foreign_keys, 1, "重建 books 表后必须重新打开外键约束");
    let (title, fraction): (String, f64) = conn
        .query_row(
            "SELECT b.title, p.fraction FROM books b
             JOIN reading_progress p ON p.book_id = b.id WHERE b.id = 'book-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(title, "旧版本的书");
    assert!((fraction - 0.42).abs() < 1e-9);
    for table in [
        "bookmarks",
        "annotations",
        "settings",
        "dictionaries",
        "lookup_history",
        "chapters",
        "chapter_text",
        "chapter_fts",
    ] {
        let exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                params![table],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(exists, 1, "升级后缺少表 {table}");
    }
    drop(conn);
    let _ = fs::remove_file(&path);
}

#[test]
fn migrations_are_increasing_and_end_at_schema_version() {
    assert_eq!(MIGRATIONS.first().map(|item| item.version), Some(1));
    assert_eq!(
        MIGRATIONS.last().map(|item| item.version),
        Some(SCHEMA_VERSION)
    );
    for pair in MIGRATIONS.windows(2) {
        assert!(pair[0].version < pair[1].version, "迁移版本必须严格递增");
    }
}

#[test]
fn phase3_schema_adds_learning_tables() {
    let conn = memory_db();
    for table in [
        "mastery",
        "mastery_evidence",
        "review_items",
        "review_logs",
        "quiz_sets",
        "quiz_questions",
        "quiz_attempts",
        "quiz_answers",
        "quiz_generation_runs",
        "learning_sessions",
        "learning_turns",
        "chapter_checks",
        "learning_reports",
        "tool_audit",
    ] {
        let exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                params![table],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(exists, 1, "缺少学习域表 {table}");
    }

    conn.execute(
        "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
         VALUES ('b1', '书', 'epub', 'h1', 'a.epub', 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO entities (id, canonical_name, type, created_at, updated_at)
         VALUES ('e1', '概念', 'concept', 0, 0)",
        [],
    )
    .unwrap();
    let insert = |id: &str, key: &str| {
        conn.execute(
            "INSERT INTO mastery_evidence (id, entity_id, book_id, kind, polarity, weight,
                confidence, source_type, source_id, idempotency_key, created_at)
             VALUES (?1, 'e1', 'b1', 'choice_correct', 1, 1, 0.8,
                'quiz_answer', 'qa1', ?2, 0)",
            params![id, key],
        )
    };
    insert("ev1", "dup").unwrap();
    assert!(
        insert("ev2", "dup").is_err(),
        "幂等键必须唯一，防止重复计分"
    );
    assert!(
        conn.execute(
            "INSERT INTO mastery (entity_id, value, confidence, state, decay_params_json,
                model_version, updated_at)
             VALUES ('e1', 120, 0.5, 'solid', '{}', 1, 0)",
            [],
        )
        .is_err(),
        "掌握度值必须落在 0–100"
    );
}

#[test]
fn phase2_schema_adds_chapters_and_anchor_columns() {
    let conn = memory_db();
    conn.execute(
        "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
         VALUES ('b1', '书', 'epub', 'h1', 'a.epub', 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO chapters (id, book_id, idx, label, extract_version, created_at)
         VALUES ('c1', 'b1', 0, '第一章', 1, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO chapter_text (chapter_id, text) VALUES ('c1', 'hello world')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO chapter_fts (chapter_id, text) VALUES ('c1', 'hello world')",
        [],
    )
    .unwrap();
    let hits: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM chapter_fts WHERE chapter_fts MATCH 'hello'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(hits, 1);

    for (table, columns) in [
        (
            "annotations",
            vec![
                "chapter_id",
                "cfi_end",
                "page",
                "pboxes",
                "anchor_status",
                "source",
                "deleted_at",
            ],
        ),
        (
            "reading_progress",
            vec!["chapter_id", "char_offset", "stable_page"],
        ),
    ] {
        let mut statement = conn
            .prepare(&format!("PRAGMA table_info({table})"))
            .unwrap();
        let existing: Vec<String> = statement
            .query_map([], |row| row.get(1))
            .unwrap()
            .map(|item| item.unwrap())
            .collect();
        for column in columns {
            assert!(
                existing.contains(&column.to_string()),
                "{table} 缺少列 {column}"
            );
        }
    }
}

#[test]
fn migration_94_moves_book_preferences_to_library() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE schema_migrations (
             version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL
         );
         INSERT INTO schema_migrations VALUES (93, 0);
         CREATE TABLE books (id TEXT PRIMARY KEY);
         CREATE TABLE learning_projects (id TEXT PRIMARY KEY);
         CREATE TABLE ai_ledger (id TEXT PRIMARY KEY);
         CREATE TABLE tool_audit (
             id TEXT PRIMARY KEY,
             tool_id TEXT NOT NULL,
             source_type TEXT NOT NULL,
             source_id TEXT NOT NULL,
             args_json TEXT NOT NULL,
             result_json TEXT NOT NULL,
             undo_json TEXT,
             created_at INTEGER NOT NULL,
             undone_at INTEGER
         );
         CREATE TABLE assistant_memories (
             id TEXT PRIMARY KEY,
             scope TEXT NOT NULL,
             book_id TEXT,
             kind TEXT NOT NULL,
             content TEXT NOT NULL,
             source_session_id TEXT,
             source_message_id TEXT,
             confidence REAL NOT NULL DEFAULT 0.6,
             status TEXT NOT NULL DEFAULT 'active',
             created_at INTEGER NOT NULL,
             last_used_at INTEGER,
             use_count INTEGER NOT NULL DEFAULT 0
         );
         INSERT INTO assistant_memories (id, scope, book_id, kind, content, created_at) VALUES
             ('mem:pref', 'book', 'b1', 'preference', '偏好先看结论', 1),
             ('mem:fact', 'book', 'b1', 'fact', '本书讲海马体', 2),
             ('mem:lib', 'library', NULL, 'preference', '跨书偏好', 3);",
    )
    .unwrap();

    migrate(&conn).unwrap();
    assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);

    let rows: Vec<(String, String, Option<String>)> = conn
        .prepare("SELECT id, scope, book_id FROM assistant_memories ORDER BY id")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(
        rows,
        vec![
            ("mem:fact".into(), "book".into(), Some("b1".into())),
            ("mem:lib".into(), "library".into(), None),
            ("mem:pref".into(), "library".into(), None),
        ]
    );

    // 再跑一次不重复执行迁移。
    migrate(&conn).unwrap();
    assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);
}

#[test]
fn migration_95_keeps_old_audits_done_and_scopes_tool_call_ids() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE schema_migrations (
             version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL
         );
         INSERT INTO schema_migrations VALUES (94, 0);
         CREATE TABLE books (id TEXT PRIMARY KEY);
         CREATE TABLE learning_projects (id TEXT PRIMARY KEY);
         CREATE TABLE ai_ledger (id TEXT PRIMARY KEY);
         CREATE TABLE tool_audit (
             id TEXT PRIMARY KEY,
             tool_id TEXT NOT NULL,
             source_type TEXT NOT NULL,
             source_id TEXT NOT NULL,
             args_json TEXT NOT NULL,
             result_json TEXT NOT NULL,
             undo_json TEXT,
             created_at INTEGER NOT NULL,
             undone_at INTEGER
         );
         INSERT INTO tool_audit
             (id, tool_id, source_type, source_id, args_json, result_json,
              undo_json, created_at, undone_at)
         VALUES ('a-old', 'save_note', 'assistant', 's1', '{}', '{}', NULL, 1, NULL);",
    )
    .unwrap();

    migrate(&conn).unwrap();
    assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);

    let (status, tool_call_id): (String, Option<String>) = conn
        .query_row(
            "SELECT status, tool_call_id FROM tool_audit WHERE id = 'a-old'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(status, "done");
    assert_eq!(tool_call_id, None);

    // 同一来源下 tool_call_id 唯一；不同来源可复用同一个调用 id。
    conn.execute(
        "INSERT INTO tool_audit (id, tool_id, source_type, source_id, args_json,
            result_json, created_at, tool_call_id, status)
         VALUES ('a-1', 'save_note', 'assistant', 's1', '{}', '{}', 2, 'c1', 'done')",
        [],
    )
    .unwrap();
    assert!(conn
        .execute(
            "INSERT INTO tool_audit (id, tool_id, source_type, source_id, args_json,
                result_json, created_at, tool_call_id, status)
             VALUES ('a-2', 'save_note', 'assistant', 's1', '{}', '{}', 3, 'c1', 'done')",
            [],
        )
        .is_err());
    conn.execute(
        "INSERT INTO tool_audit (id, tool_id, source_type, source_id, args_json,
            result_json, created_at, tool_call_id, status)
         VALUES ('a-3', 'save_note', 'assistant', 's2', '{}', '{}', 4, 'c1', 'done')",
        [],
    )
    .unwrap();
}

#[test]
fn failed_migration_rolls_back_entire_chain() {
    let path = std::env::temp_dir().join(format!(
        "glossa-rollback-{}-{}.sqlite3",
        std::process::id(),
        now_millis()
    ));
    create_v1_database(&path);
    {
        // 预置一个同名但结构不同的表，让 v6 迁移必然失败
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("CREATE TABLE dictionaries (broken TEXT);")
            .unwrap();
    }
    let error = open(&path).unwrap_err();
    assert!(error.contains("词典迁移失败"), "实际错误：{error}");

    let conn = Connection::open(&path).unwrap();
    assert_eq!(schema_version(&conn).unwrap(), 1);
    let title: String = conn
        .query_row("SELECT title FROM books WHERE id = 'book-1'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(title, "旧版本的书");
    for table in ["bookmarks", "annotations", "settings"] {
        let exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                params![table],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(exists, 0, "失败迁移残留了表 {table}");
    }
    drop(conn);
    let _ = fs::remove_file(&path);
}

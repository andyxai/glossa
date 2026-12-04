//! Shared fixtures for repository tests.
use super::*;
use rusqlite::{params, Connection};
use serde_json::json;
use std::path::Path;

pub(super) fn memory_db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    migrate(&conn).unwrap();
    conn
}

pub(super) fn new_book<'a>(id: &'a str, title: &'a str, file_name: &'a str) -> NewBook<'a> {
    NewBook {
        id,
        title,
        author: None,
        language: None,
        format: "txt",
        file_hash: file_name,
        file_name,
        cover_name: None,
        created_at: 1,
    }
}

pub(super) fn checkpoint(id: &str, parent: Option<&str>, step: i64, state: &str) -> NewCheckpoint {
    NewCheckpoint {
        thread_id: "thread-1".to_string(),
        checkpoint_ns: String::new(),
        checkpoint_id: id.to_string(),
        parent_id: parent.map(str::to_string),
        step,
        state_type: "json".to_string(),
        state: state.to_string(),
        metadata_type: "json".to_string(),
        metadata: "{\"step\":1}".to_string(),
        schema_version: 1,
    }
}

pub(super) fn create_v1_database(path: &Path) {
    let conn = Connection::open(path).unwrap();
    conn.execute_batch(
        "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
         INSERT INTO schema_migrations (version, applied_at) VALUES (1, 0);
         CREATE TABLE books (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            author TEXT,
            language TEXT,
            format TEXT NOT NULL CHECK (format IN ('epub', 'pdf', 'txt')),
            file_hash TEXT NOT NULL UNIQUE,
            file_name TEXT NOT NULL,
            cover_name TEXT,
            created_at INTEGER NOT NULL,
            last_opened_at INTEGER
         );
         CREATE TABLE reading_progress (
            book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
            cfi TEXT,
            fraction REAL NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL
         );
         CREATE INDEX idx_books_last_opened ON books(last_opened_at DESC);
         INSERT INTO books (id, title, format, file_hash, file_name, created_at)
            VALUES ('book-1', '旧版本的书', 'epub', 'hash-1', 'old.epub', 1);
         INSERT INTO reading_progress (book_id, cfi, fraction, updated_at)
            VALUES ('book-1', 'epubcfi(/6/4!/4/2)', 0.42, 1);",
    )
    .unwrap();
}

pub(super) fn insert_test_book(conn: &Connection, id: &str) {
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

pub(super) fn wiki_page_input(id: &str, book: &str, path: &str, version: i64) -> NewWikiPage {
    NewWikiPage {
        id: id.to_string(),
        book_id: book.to_string(),
        path: path.to_string(),
        title: Some("页".to_string()),
        source_cfis: vec!["cfi-1".to_string()],
        version,
        anchors_hash: Some("hash".to_string()),
        compiled_at: Some(1),
        file_synced_at: Some(1),
        content: String::new(),
    }
}

pub(super) fn compile_publish_input(
    book: &str,
    version: i64,
    page_path: &str,
) -> CompilePublishInput {
    CompilePublishInput {
        book_id: book.to_string(),
        job_id: "job-1".to_string(),
        version,
        depth: "standard".to_string(),
        entities: vec![NewEntityRecord {
            id: "e1".to_string(),
            canonical_name: "概念".to_string(),
            kind: "concept".to_string(),
            description: None,
            aliases: vec![],
            book_id: book.to_string(),
            first_cfi: Some("cfi-1".to_string()),
            merged_into: None,
        }],
        concept_cards: vec![NewConceptCard {
            id: "e1@1".to_string(),
            entity_id: "e1".to_string(),
            book_id: book.to_string(),
            definition: "定义".to_string(),
            points: vec![],
            source_cfis: vec!["cfi-1".to_string()],
            version: 1,
        }],
        relations: vec![],
        wiki_pages: vec![wiki_page_input("w1", book, page_path, 1)],
        counts: json!({ "written": 1 }),
    }
}

pub(super) fn budget_input(id: &str, limit: i64, ttl: i64, now: i64) -> BudgetReserveInput {
    BudgetReserveInput {
        id: id.to_string(),
        owner: "app".to_string(),
        task: "qa".to_string(),
        provider: "mock".to_string(),
        model: "mock-1".to_string(),
        estimated_calls: Some(1),
        daily_limit: Some(limit),
        ttl_ms: Some(ttl),
        now_ms: Some(now),
    }
}

use super::*;
use crate::db::tests::*;
use crate::db::{
    append_assistant_message, ensure_assistant_session, list_saved_passages, remove_saved_passage,
    replace_chapters, replace_chunks, save_passage, upsert_chunk_vectors, upsert_concept_cards,
    upsert_entities, upsert_wiki_page, with_transaction, ChunkVectorInput, NewAssistantMessage,
    NewBook, NewChapter, NewChunk, NewConceptCard, NewEntityRecord, NewSavedPassage, NewWikiPage,
};
use rusqlite::{params, Connection};

#[test]
fn book_shelf_marks_are_independent_and_keep_progress() {
    let conn = memory_db();
    insert_book(&conn, &new_book("b1", "书", "b1.txt")).unwrap();
    save_progress(&conn, "b1", Some("txt:19"), 0.42, None).unwrap();
    set_book_shelf_flag(&conn, "b1", BookShelfFlag::Favorite, true).unwrap();
    set_book_shelf_flag(&conn, "b1", BookShelfFlag::ReadLater, true).unwrap();
    set_book_shelf_flag(&conn, "b1", BookShelfFlag::Favorite, false).unwrap();
    let books = list_books(&conn).unwrap();
    assert_eq!(books.len(), 1);
    assert!(!books[0].favorite && books[0].read_later);
    assert_eq!(books[0].cfi.as_deref(), Some("txt:19"));
    assert_eq!(books[0].fraction, 0.42);
    assert!(set_book_shelf_flag(&conn, "missing", BookShelfFlag::Favorite, true).is_err());
}

#[test]
fn trash_hides_project_and_keeps_identity_until_restore() {
    let conn = memory_db();
    let book = insert_book(&conn, &new_book("b1", "Book", "b1.txt")).unwrap();
    let project = book.project_id.as_deref().unwrap();
    save_progress(&conn, "b1", Some("txt:25"), 0.25, Some(2)).unwrap();
    trash_project_books(&conn, project).unwrap();
    assert!(list_books(&conn).unwrap().is_empty());
    assert!(list_projects(&conn).unwrap().is_empty());
    assert!(list_project_nodes(&conn, project).unwrap().is_empty());
    assert_eq!(
        find_by_hash(&conn, "b1.txt").unwrap_err(),
        "book_in_trash:b1"
    );
    let trashed = list_trashed_books(&conn).unwrap().pop().unwrap();
    trash_book(&conn, "b1").unwrap();
    assert_eq!(
        list_trashed_books(&conn).unwrap()[0].trashed_at,
        trashed.trashed_at
    );
    let restored = restore_trashed_book(&conn, "b1").unwrap();
    assert_eq!(restored.id, "b1");
    assert_eq!(restored.cfi.as_deref(), Some("txt:25"));
    assert_eq!(restored.project_id.as_deref(), Some(project));
    assert_eq!(list_project_nodes(&conn, project).unwrap().len(), 1);
    assert_eq!(
        find_by_hash(&conn, "b1.txt").unwrap().as_deref(),
        Some("b1")
    );
}

#[test]
fn saved_passages_are_idempotent_per_position_and_removed_with_the_book() {
    let conn = memory_db();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    insert_book(&conn, &new_book("b1", "书", "b1.txt")).unwrap();
    let passage = |location: &str| NewSavedPassage {
        book_id: "b1".into(),
        cfi: location.into(),
        quote: "  日本語 والعربية  ".into(),
        section: 0,
        fraction: 0.42,
        chapter: None,
        language: Some("ja".into()),
        anchor: None,
        anchor_kind: None,
    };
    save_passage(&conn, passage("txt:19")).unwrap();
    save_passage(&conn, passage("txt:19")).unwrap();
    save_passage(&conn, passage("txt:48")).unwrap();
    let passages = list_saved_passages(&conn).unwrap();
    assert_eq!(passages.len(), 2);
    assert!(passages.iter().all(|item| item.quote == "日本語 والعربية"));
    remove_saved_passage(&conn, &passages[0].id).unwrap();
    assert_eq!(list_saved_passages(&conn).unwrap().len(), 1);
    delete_book(&conn, "b1").unwrap();
    assert!(list_saved_passages(&conn).unwrap().is_empty());
}

#[test]
fn deleting_book_drops_its_node_and_empty_folders() {
    let conn = memory_db();
    insert_book(&conn, &new_book("b1", "起诉状", "suit.txt")).unwrap();
    insert_book(&conn, &new_book("b2", "证据目录", "evidence.txt")).unwrap();
    insert_book(&conn, &new_book("b3", "判决书", "verdict.txt")).unwrap();
    ensure_project(
        &conn,
        "project-case",
        "案件档案",
        "folder",
        Some("/tmp/case"),
    )
    .unwrap();
    ensure_folder_node(&conn, "project-case", None, "一审", "一审", 0).unwrap();
    let folder = folder_node_id("project-case", "一审");
    attach_book_to_project(
        &conn,
        "b1",
        "project-case",
        Some(&folder),
        "起诉状",
        "一审/起诉状.txt",
        0,
    )
    .unwrap();
    attach_book_to_project(
        &conn,
        "b2",
        "project-case",
        Some(&folder),
        "证据目录",
        "一审/证据目录.txt",
        1,
    )
    .unwrap();
    attach_book_to_project(&conn, "b3", "project-case", None, "判决书", "判决书.txt", 2).unwrap();
    assert_eq!(list_project_nodes(&conn, "project-case").unwrap().len(), 4);

    let node_ids = |conn: &Connection| -> Vec<String> {
        list_project_nodes(conn, "project-case")
            .unwrap()
            .into_iter()
            .map(|node| node.id)
            .collect()
    };

    delete_book(&conn, "b1").unwrap();
    assert_eq!(
        node_ids(&conn),
        vec![folder.clone(), book_node_id("b2"), book_node_id("b3"),]
    );

    // 目录里最后一本书删掉后，空目录也要从树里消失。
    delete_book(&conn, "b2").unwrap();
    assert_eq!(node_ids(&conn), vec![book_node_id("b3")]);

    delete_book(&conn, "b3").unwrap();
    assert!(list_project_nodes(&conn, "project-case")
        .unwrap()
        .is_empty());
    assert!(get_project(&conn, "project-case").unwrap().is_none());
    let orphans: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM project_nodes WHERE kind = 'book' AND book_id IS NULL",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(orphans, 0);
}

#[test]
fn progress_persists_stable_page_and_keeps_it_when_missing() {
    let conn = memory_db();
    insert_book(
        &conn,
        &NewBook {
            id: "b1",
            title: "书",
            author: None,
            language: None,
            format: "epub",
            file_hash: "h1",
            file_name: "a.epub",
            cover_name: None,
            created_at: 1,
        },
    )
    .unwrap();
    save_progress(&conn, "b1", Some("cfi-1"), 0.2, Some(4)).unwrap();
    let progress = get_progress(&conn, "b1").unwrap().unwrap();
    assert_eq!(progress.stable_page, Some(4));

    // 章节还没抽取时前端给不出页码，不能把上一次的值清空。
    save_progress(&conn, "b1", Some("cfi-2"), 0.3, None).unwrap();
    let progress = get_progress(&conn, "b1").unwrap().unwrap();
    assert!((progress.fraction - 0.3).abs() < 1e-9);
    assert_eq!(progress.stable_page, Some(4));
}

#[test]
fn transaction_rolls_back_on_error() {
    let conn = memory_db();
    let result: Result<(), String> = with_transaction(&conn, |conn| {
        conn.execute(
            "INSERT INTO settings (key, scope, value, updated_at) VALUES ('ui.theme', 'global', '\"dark\"', 0)",
            [],
        )
        .map_err(|error| error.to_string())?;
        Err("boom".to_string())
    });
    assert!(result.is_err());
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM settings", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn books_accept_native_document_formats() {
    let conn = memory_db();
    for (index, format) in ["md", "html", "docx"].iter().enumerate() {
        conn.execute(
            "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 0)",
            params![
                format!("native-{index}"),
                format,
                format,
                format!("hash-{index}"),
                format!("native-{index}.{format}")
            ],
        )
        .unwrap();
    }
    let rejected = conn.execute(
        "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
         VALUES ('bad', 'bad', 'web', 'hash-bad', 'bad.web', 0)",
        [],
    );
    assert!(rejected.is_err(), "未知格式必须被 CHECK 拒绝");
}

#[test]
fn delete_book_removes_derived_data_and_indexes() {
    let conn = memory_db();
    conn.execute(
        "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
         VALUES ('b1', '书', 'epub', 'h1', 'a.epub', 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO reading_progress (book_id, cfi, fraction, updated_at)
         VALUES ('b1', 'epubcfi(/6/2)', 0.1, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO bookmarks (id, book_id, cfi, fraction, chapter, label, created_at)
         VALUES ('bm1', 'b1', 'epubcfi(/6/2)', 0.1, '一', '书签', 0)",
        [],
    )
    .unwrap();
    replace_chapters(
        &conn,
        "b1",
        1,
        &[NewChapter {
            idx: 0,
            label: "一".into(),
            href: "c1.xhtml".into(),
            text: "猫在窗台上晒太阳。".into(),
            hidden_flow: false,
        }],
    )
    .unwrap();
    replace_chunks(
        &conn,
        "b1",
        1,
        "",
        &[NewChunk {
            chapter_id: "b1:0".into(),
            ordinal: 0,
            cfi: Some("epubcfi(/6/2)".into()),
            text: "猫在窗台上晒太阳".into(),
            char_start: 0,
            char_end: 8,
        }],
    )
    .unwrap();
    upsert_chunk_vectors(
        &conn,
        "m1",
        &[ChunkVectorInput {
            chunk_id: "b1:0#0".into(),
            vector: vec![1.0, 0.0],
        }],
    )
    .unwrap();
    upsert_entities(
        &conn,
        &[NewEntityRecord {
            id: "e1".into(),
            canonical_name: "猫".into(),
            kind: "concept".into(),
            description: None,
            aliases: vec![],
            book_id: "b1".into(),
            first_cfi: Some("epubcfi(/6/2)".into()),
            merged_into: None,
        }],
    )
    .unwrap();
    upsert_concept_cards(
        &conn,
        &[NewConceptCard {
            id: "card1".into(),
            entity_id: "e1".into(),
            book_id: "b1".into(),
            definition: "猫是哺乳动物".into(),
            points: vec![],
            source_cfis: vec!["epubcfi(/6/2)".into()],
            version: 1,
        }],
    )
    .unwrap();
    upsert_wiki_page(
        &conn,
        &NewWikiPage {
            id: "w1".into(),
            book_id: "b1".into(),
            path: "index.md".into(),
            title: Some("索引".into()),
            source_cfis: vec!["epubcfi(/6/2)".into()],
            version: 1,
            anchors_hash: None,
            compiled_at: Some(0),
            file_synced_at: None,
            content: String::new(),
        },
    )
    .unwrap();
    ensure_assistant_session(&conn, "assistant:b1", "book", Some("b1"), None).unwrap();
    append_assistant_message(
        &conn,
        &NewAssistantMessage {
            id: "msg1".into(),
            session_id: "assistant:b1".into(),
            parent_id: None,
            role: "user".into(),
            content_json: "{\"text\":\"问\"}".into(),
            ui_json: None,
        },
    )
    .unwrap();

    // 学习域数据全部经书籍或实体外键级联，删书后不得留下孤儿。
    conn.execute(
        "INSERT INTO mastery (entity_id, value, confidence, state, evidence_count,
            last_evidence_at, decay_params_json, model_version, manual_override, updated_at)
         VALUES ('e1', 60, 0.5, 'learning', 1, 0, '{\"halfLifeDays\":45}', 1, 0, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO mastery_evidence (id, entity_id, book_id, kind, polarity, weight,
            confidence, source_type, source_id, source_cfi, idempotency_key, created_at)
         VALUES ('ev1', 'e1', 'b1', 'choice_correct', 1, 1, 0.8,
            'quiz_answer', 'qa1', 'epubcfi(/6/2)', 'k1', 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO review_items (id, entity_id, book_id, state, due_at, interval_days,
            ease, reps, lapses, fsrs_json, params_version, paused, updated_at)
         VALUES ('ri1', 'e1', 'b1', 'new', 0, 0, 0, 0, 0, '{}', 1, 0, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO review_logs (id, item_id, rating, reviewed_at, due_before, due_after,
            elapsed_days, scheduled_days, stability, difficulty, params_version)
         VALUES ('rl1', 'ri1', 'remembered', 0, 0, 86400000, 0, 1, 1, 1, 1)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO quiz_sets (id, book_id, kind, status, model, prompt_version, created_at)
         VALUES ('qs1', 'b1', 'chapter', 'active', 'm', 1, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO quiz_questions (id, set_id, book_id, type, stem, source_cfis_json,
            model, prompt_version, status, stem_hash, created_at)
         VALUES ('qq1', 'qs1', 'b1', 'single_choice', '题', '[\"epubcfi(/6/2)\"]',
            'm', 1, 'approved', 'h', 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO quiz_attempts (id, set_id, book_id, mode, started_at)
         VALUES ('qa1', 'qs1', 'b1', 'quiz', 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO quiz_answers (id, attempt_id, question_id, response_json, created_at)
         VALUES ('ans1', 'qa1', 'qq1', '{}', 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO learning_sessions (id, kind, book_id, status, rubric_version,
            prompt_version, created_at, updated_at)
         VALUES ('ls1', 'feynman', 'b1', 'draft', 1, 1, 0, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO learning_turns (id, session_id, role, content, created_at)
         VALUES ('lt1', 'ls1', 'user', '讲述', 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO chapter_checks (id, book_id, chapter_id, status, created_at)
         VALUES ('cc1', 'b1', 'b1:0', 'pending', 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO learning_reports (id, book_id, kind, path, version, stats_json, created_at)
         VALUES ('lr1', 'b1', 'understanding_map', 'map.md', 1, '{}', 0)",
        [],
    )
    .unwrap();

    delete_book(&conn, "b1").unwrap();

    let tables = [
        "books",
        "reading_progress",
        "bookmarks",
        "chapters",
        "chapter_text",
        "chapter_fts",
        "chunks",
        "chunk_vectors",
        "chunk_fts",
        "entities",
        "entity_sources",
        "concept_cards",
        "wiki_pages",
        "assistant_sessions",
        "assistant_messages",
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
    ];
    for table in tables {
        let count: i64 = conn
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 0, "{table} 仍有残留");
    }
    assert!(delete_book(&conn, "missing")
        .unwrap_err()
        .contains("书籍不存在"));
}

#[test]
fn cloud_sources_upsert_and_cascade_with_book() {
    let conn = memory_db();
    insert_test_book(&conn, "b1");
    let source = CloudBookSource {
        book_id: "b1".to_string(),
        provider: "gdrive".to_string(),
        remote_id: Some("file-1".to_string()),
        remote_name: "系统之美.epub".to_string(),
        account: Some("Google Drive".to_string()),
        source_url: Some("https://drive.google.com/file/d/file-1/view".to_string()),
        imported_at: 10,
    };
    upsert_cloud_source(&conn, &source).unwrap();
    upsert_cloud_source(
        &conn,
        &CloudBookSource {
            provider: "baidu".to_string(),
            imported_at: 20,
            ..source.clone()
        },
    )
    .unwrap();

    let sources = list_cloud_sources(&conn).unwrap();
    assert_eq!(sources.len(), 1);
    assert_eq!(sources[0].provider, "baidu");
    assert_eq!(sources[0].imported_at, 20);

    conn.execute("DELETE FROM books WHERE id = 'b1'", [])
        .unwrap();
    assert!(list_cloud_sources(&conn).unwrap().is_empty());
}

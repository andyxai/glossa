use super::*;
use crate::db::tests::*;

#[test]
fn assistant_messages_list_returns_latest_in_ascending_order() {
    let conn = memory_db();
    ensure_assistant_session(&conn, "assistant:lib", "library", None, None).unwrap();
    for index in 0..5 {
        append_assistant_message(
            &conn,
            &NewAssistantMessage {
                id: format!("m{index}"),
                session_id: "assistant:lib".into(),
                parent_id: None,
                role: if index % 2 == 0 {
                    "user".into()
                } else {
                    "assistant".into()
                },
                content_json: format!("{{\"content\":\"第 {index} 条\"}}"),
                ui_json: None,
            },
        )
        .unwrap();
    }
    // 同毫秒时按插入顺序，不受 id 字典序影响。
    conn.execute(
        "UPDATE assistant_messages SET created_at = 7 WHERE session_id = 'assistant:lib'",
        [],
    )
    .unwrap();

    let latest = list_assistant_messages(&conn, "assistant:lib", 3).unwrap();
    assert_eq!(
        latest
            .iter()
            .map(|message| message.id.as_str())
            .collect::<Vec<_>>(),
        vec!["m2", "m3", "m4"]
    );

    let all = list_assistant_messages(&conn, "assistant:lib", 10).unwrap();
    assert_eq!(
        all.iter()
            .map(|message| message.id.as_str())
            .collect::<Vec<_>>(),
        vec!["m0", "m1", "m2", "m3", "m4"]
    );
}

#[test]
fn assistant_memory_store_roundtrip_and_scoping() {
    let conn = memory_db();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    conn.execute(
        "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
         VALUES ('b1', '书', 'epub', 'h1', 'a.epub', 0)",
        [],
    )
    .unwrap();
    ensure_assistant_session(&conn, "assistant:b1", "book", Some("b1"), None).unwrap();

    let episode = upsert_assistant_episode(
        &conn,
        &UpsertAssistantEpisode {
            session_id: "assistant:b1".into(),
            covered_until: "m9".into(),
            covered_count: 9,
            source_hash: "hash-a".into(),
            summary: "用户在读第一章".into(),
            updated_at: 100,
        },
    )
    .unwrap();
    assert_eq!(episode.covered_count, 9);
    let loaded = get_assistant_episode(&conn, "assistant:b1")
        .unwrap()
        .unwrap();
    assert_eq!(loaded.source_hash, "hash-a");
    assert_eq!(loaded.summary, "用户在读第一章");

    // 同一会话覆盖写，不新增行。
    upsert_assistant_episode(
        &conn,
        &UpsertAssistantEpisode {
            session_id: "assistant:b1".into(),
            covered_until: "m12".into(),
            covered_count: 12,
            source_hash: "hash-b".into(),
            summary: "新摘要".into(),
            updated_at: 200,
        },
    )
    .unwrap();
    assert_eq!(
        get_assistant_episode(&conn, "assistant:b1")
            .unwrap()
            .unwrap()
            .source_hash,
        "hash-b"
    );
    let rows: i64 = conn
        .query_row("SELECT COUNT(*) FROM assistant_episodes", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(rows, 1);

    let book_memory = upsert_assistant_memory(
        &conn,
        &UpsertAssistantMemory {
            id: "mem:book".into(),
            scope: "book".into(),
            book_id: Some("b1".into()),
            kind: "preference".into(),
            content: "偏好先看结论".into(),
            source_session_id: Some("assistant:b1".into()),
            source_message_id: Some("m1".into()),
            confidence: 0.8,
            created_at: 10,
        },
    )
    .unwrap();
    assert_eq!(book_memory.status, "active");
    upsert_assistant_memory(
        &conn,
        &UpsertAssistantMemory {
            id: "mem:lib".into(),
            scope: "library".into(),
            book_id: None,
            kind: "fact".into(),
            content: "用户在读三本书".into(),
            source_session_id: Some("assistant:lib".into()),
            source_message_id: Some("m2".into()),
            confidence: 0.6,
            created_at: 20,
        },
    )
    .unwrap();

    let book_list = list_assistant_memories(&conn, "book", Some("b1"), 10).unwrap();
    assert_eq!(book_list.len(), 1);
    assert_eq!(book_list[0].id, "mem:book");
    let library_list = list_assistant_memories(&conn, "library", None, 10).unwrap();
    assert_eq!(library_list.len(), 1);
    assert_eq!(library_list[0].id, "mem:lib");

    assert_eq!(
        touch_assistant_memories(&conn, &["mem:book".into()], 50).unwrap(),
        1
    );
    let touched = list_assistant_memories(&conn, "book", Some("b1"), 10).unwrap();
    assert_eq!(touched[0].use_count, 1);
    assert_eq!(touched[0].last_used_at, Some(50));

    // 早于 before 且用得少 → 归档；归档后不再出现在列表。
    assert_eq!(archive_stale_assistant_memories(&conn, 1000, 1).unwrap(), 2);
    assert!(list_assistant_memories(&conn, "book", Some("b1"), 10)
        .unwrap()
        .is_empty());

    // 删除改为软删除：行保留供抑制重新抽取，同时清掉来源会话摘要。
    assert!(get_assistant_episode(&conn, "assistant:b1")
        .unwrap()
        .is_some());
    delete_assistant_memory(&conn, "mem:book").unwrap();
    assert!(list_assistant_memories(&conn, "book", Some("b1"), 10)
        .unwrap()
        .is_empty());
    let deleted = list_deleted_assistant_memories(&conn, "book", Some("b1"), 10).unwrap();
    assert_eq!(deleted.len(), 1);
    assert_eq!(deleted[0].id, "mem:book");
    assert_eq!(deleted[0].kind, "preference");
    assert!(list_deleted_assistant_memories(&conn, "library", None, 10)
        .unwrap()
        .is_empty());
    assert!(get_assistant_episode(&conn, "assistant:b1")
        .unwrap()
        .is_none());
    let remaining: i64 = conn
        .query_row("SELECT COUNT(*) FROM assistant_memories", [], |row| {
            row.get(0)
        })
        .unwrap();
    // 两条记忆都还在表里（一条归档、一条软删除）。
    assert_eq!(remaining, 2);

    // 会话删除级联摘要；书删除级联书内记忆（含软删除行）。
    conn.execute(
        "DELETE FROM assistant_sessions WHERE id = 'assistant:b1'",
        [],
    )
    .unwrap();
    conn.execute("DELETE FROM books WHERE id = 'b1'", [])
        .unwrap();
    let memories: i64 = conn
        .query_row("SELECT COUNT(*) FROM assistant_memories", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(memories, 1);
}

#[test]
fn assistant_sessions_store_tree_and_validate_input() {
    let conn = memory_db();
    conn.execute(
        "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
         VALUES ('b1', '书', 'epub', 'h1', 'a.epub', 0)",
        [],
    )
    .unwrap();

    let session =
        ensure_assistant_session(&conn, "assistant:b1", "book", Some("b1"), Some("问答")).unwrap();
    assert_eq!(session.scope, "book");
    assert_eq!(session.book_id.as_deref(), Some("b1"));

    let user = append_assistant_message(
        &conn,
        &NewAssistantMessage {
            id: "m1".into(),
            session_id: "assistant:b1".into(),
            parent_id: None,
            role: "user".into(),
            content_json: "{\"role\":\"user\",\"content\":\"问\"}".into(),
            ui_json: None,
        },
    )
    .unwrap();
    append_assistant_message(
        &conn,
        &NewAssistantMessage {
            id: "m2".into(),
            session_id: "assistant:b1".into(),
            parent_id: Some(user.id),
            role: "assistant".into(),
            content_json: "{\"role\":\"assistant\",\"content\":\"答\"}".into(),
            ui_json: None,
        },
    )
    .unwrap();
    let messages = list_assistant_messages(&conn, "assistant:b1", 10).unwrap();
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[1].parent_id.as_deref(), Some("m1"));

    let bad_role = append_assistant_message(
        &conn,
        &NewAssistantMessage {
            id: "m3".into(),
            session_id: "assistant:b1".into(),
            parent_id: None,
            role: "system".into(),
            content_json: "{}".into(),
            ui_json: None,
        },
    )
    .unwrap_err();
    assert!(bad_role.contains("角色"));

    let missing_parent = append_assistant_message(
        &conn,
        &NewAssistantMessage {
            id: "m4".into(),
            session_id: "assistant:b1".into(),
            parent_id: Some("missing".into()),
            role: "user".into(),
            content_json: "{}".into(),
            ui_json: None,
        },
    )
    .unwrap_err();
    assert!(missing_parent.contains("父消息"));

    assert!(ensure_assistant_session(&conn, "assistant:library", "library", None, None).is_ok());
    assert!(ensure_assistant_session(&conn, "assistant:bad", "book", None, None).is_err());
}

#[test]
fn assistant_session_mode_state_round_trips_and_validates() {
    let conn = memory_db();
    conn.execute(
        "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
         VALUES ('b1', '书', 'epub', 'h1', 'a.epub', 0)",
        [],
    )
    .unwrap();
    ensure_assistant_session(&conn, "assistant:b1", "book", Some("b1"), None).unwrap();

    assert_eq!(
        get_assistant_session_mode_state(&conn, "assistant:b1").unwrap(),
        None
    );

    let state = "{\"kind\":\"socratic\",\"round\":2,\"maxRounds\":3,\"hintLevel\":0,\"status\":\"guiding\"}";
    set_assistant_session_mode_state(&conn, "assistant:b1", Some(state)).unwrap();
    assert_eq!(
        get_assistant_session_mode_state(&conn, "assistant:b1")
            .unwrap()
            .as_deref(),
        Some(state)
    );

    set_assistant_session_mode_state(&conn, "assistant:b1", None).unwrap();
    assert_eq!(
        get_assistant_session_mode_state(&conn, "assistant:b1").unwrap(),
        None
    );

    assert!(
        set_assistant_session_mode_state(&conn, "assistant:b1", Some("{bad"))
            .unwrap_err()
            .contains("JSON")
    );
    assert!(
        set_assistant_session_mode_state(&conn, "assistant:missing", Some(state))
            .unwrap_err()
            .contains("会话")
    );
    assert!(get_assistant_session_mode_state(&conn, "assistant:missing")
        .unwrap_err()
        .contains("会话"));
    let oversized = format!(
        "{{\"kind\":\"socratic\",\"pad\":\"{}\"}}",
        "x".repeat(17 * 1024)
    );
    assert!(
        set_assistant_session_mode_state(&conn, "assistant:b1", Some(&oversized))
            .unwrap_err()
            .contains("过长")
    );
}

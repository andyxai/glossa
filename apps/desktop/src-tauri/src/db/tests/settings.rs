use super::*;
use crate::db::budget::AI_TASKS;
use crate::db::tests::*;
use serde_json::json;

#[test]
fn rejects_unknown_setting_keys() {
    let conn = memory_db();
    let error = set_setting(&conn, "reader.unknown", "global", &json!({})).unwrap_err();
    assert!(error.contains("不支持"));
    assert!(delete_setting(&conn, "reader.unknown", "global").is_err());
}

#[test]
fn validates_setting_shapes() {
    assert!(validate_setting("reader.mode", &json!("scrolled")).is_ok());
    assert!(validate_setting("reader.mode", &json!("bogus")).is_err());
    assert!(validate_setting("reader.pdf", &json!({ "zoom": 9, "spread": "single" })).is_err());
    assert!(validate_setting(
        "reader.pdf",
        &json!({ "zoom": "fit-width", "spread": "double" })
    )
    .is_ok());
    assert!(validate_setting("library.view", &json!("list")).is_ok());
    assert!(validate_setting("library.view", &json!("table")).is_err());
    assert!(validate_setting("ui.home", &json!({ "version": 1 })).is_ok());
    assert!(validate_setting("ui.home", &json!({ "version": 2 })).is_err());
    assert!(validate_setting("ui.layout", &json!("phone")).is_ok());
    assert!(validate_setting("ui.layout", &json!("desktop")).is_ok());
    assert!(validate_setting("ui.layout", &json!("tablet")).is_err());
    assert!(validate_setting(
        "ui.home",
        &json!({ "version": 1, "blob": "a".repeat(HOME_CONFIG_LIMIT) })
    )
    .is_err());
    assert!(validate_setting(
        "txt.import",
        &json!({ "encoding": "gb18030", "splitRule": "formfeed" })
    )
    .is_ok());
    assert!(validate_setting("txt.import", &json!({ "encoding": "utf-7" })).is_err());
    assert!(validate_setting("txt.import", &json!({ "splitRule": "chapter" })).is_err());
    assert!(validate_setting(
        "reader.typography",
        &json!({ "fontSize": 17, "font": "serif", "columns": 2 })
    )
    .is_ok());
    assert!(validate_setting("reader.typography", &json!({ "columns": 3 })).is_err());
    assert!(validate_setting("reader.typography", &json!({ "fontSize": 99 })).is_err());
    for mode in ["none", "slide", "fade", "cover", "curl"] {
        assert!(validate_setting("reader.typography", &json!({ "pageTurn": mode })).is_ok());
    }
    assert!(validate_setting("reader.typography", &json!({ "pageTurn": "spin" })).is_err());
    assert!(validate_setting("reader.typography", &json!({ "pageTurn": 1 })).is_err());
    let big = "a".repeat(CUSTOM_CSS_LIMIT + 1);
    assert!(validate_setting("reader.typography", &json!({ "customCss": big })).is_err());
    assert!(validate_setting(
        "plugins.enabled",
        &json!({ "version": 1, "enabled": { "builtin.lookup/lookup.builtin": false } })
    )
    .is_ok());
    assert!(validate_setting("plugins.enabled", &json!({ "version": 2, "enabled": {} })).is_err());
    assert!(validate_setting(
        "plugins.enabled",
        &json!({ "version": 1, "enabled": { "bad key": true } })
    )
    .is_err());
    assert!(validate_setting(
        "plugins.enabled",
        &json!({ "version": 1, "enabled": { "a/b": "off" } })
    )
    .is_err());
}

#[test]
fn phase2_settings_validate_without_secrets() {
    let conn = memory_db();
    set_setting(
        &conn,
        "ai.providers",
        "global",
        &json!({ "openai": { "baseUrl": "https://api.example.com", "model": "gpt-x" } }),
    )
    .unwrap();
    let error = set_setting(
        &conn,
        "ai.providers",
        "global",
        &json!({ "openai": { "apiKey": "sk-test" } }),
    )
    .unwrap_err();
    assert!(error.contains("凭据"));
    assert!(set_setting(
        &conn,
        "ai.providers",
        "global",
        &json!({ "openai": { "baseUrl": "ftp://example.com" } }),
    )
    .is_err());
    assert!(set_setting(&conn, "ai.providers", "global", &json!({ "Bad Id": {} }),).is_err());

    set_setting(&conn, "ai.budget", "global", &json!({ "dailyCalls": 200 })).unwrap();
    assert!(set_setting(&conn, "ai.budget", "global", &json!({ "dailyCalls": -1 })).is_err());

    set_setting(&conn, "compile.depth", "global", &json!("deep")).unwrap();
    assert!(set_setting(&conn, "compile.depth", "global", &json!("max")).is_err());

    set_setting(&conn, "lookup.order", "global", &json!(["a", "b"])).unwrap();
    assert!(set_setting(&conn, "lookup.order", "global", &json!([1])).is_err());

    set_setting(
        &conn,
        "translate.glossary",
        "global",
        &json!({ "entries": [{ "source": "费曼", "target": "Feynman" }] }),
    )
    .unwrap();
    assert!(set_setting(
        &conn,
        "translate.glossary",
        "global",
        &json!({ "entries": [{ "source": "费曼" }] }),
    )
    .is_err());

    set_setting(&conn, "translate.target", "global", &json!("zh-Hans")).unwrap();
    assert!(set_setting(&conn, "translate.target", "global", &json!("")).is_err());
}

#[test]
fn output_language_accepts_bcp47_tags() {
    for value in [
        "auto",
        "zh-Hans",
        "zh-Hant",
        "en",
        "ja",
        "ko",
        "ru",
        "ar",
        "es",
        "pt",
        "fr",
        "th",
        "zh-Hant-TW",
        "pt-BR",
        "es-419",
    ] {
        assert_eq!(
            validate_setting("content.outputLanguage", &json!(value)),
            Ok(()),
            "{value} 应被接受"
        );
    }
    for value in [
        "",
        "zh_Hans",
        "e",
        "toolongbase",
        "zh-",
        "-hans",
        "zh-Hans-",
        "zh-Hans-TW-x-y",
    ] {
        assert!(
            validate_setting("content.outputLanguage", &json!(value)).is_err(),
            "{value} 应被拒绝"
        );
    }
    assert!(validate_setting("content.outputLanguage", &json!(1)).is_err());
}

#[test]
fn settings_roundtrip_and_scope() {
    let conn = memory_db();
    set_setting(&conn, "reader.mode", "global", &json!("scrolled")).unwrap();
    set_setting(&conn, "ui.theme", "global", &json!("dark")).unwrap();

    let payload = get_settings(&conn, None).unwrap();
    assert_eq!(payload.global.get("reader.mode"), Some(&json!("scrolled")));
    assert!(payload.book.is_empty());

    delete_setting(&conn, "reader.mode", "global").unwrap();
    let payload = get_settings(&conn, None).unwrap();
    assert!(payload.global.get("reader.mode").is_none());
    assert_eq!(payload.global.get("ui.theme"), Some(&json!("dark")));
}

#[test]
fn reader_scope_switch_is_atomic_and_preserves_unrelated_book_settings() {
    let mut conn = memory_db();
    insert_test_book(&conn, "book-1");
    let unrelated = json!({ "action.lookup": { "order": ["lookup.builtin"] } });
    set_setting(&conn, "plugins.slots", "book-1", &unrelated).unwrap();
    set_setting(&conn, "reader.mode", "global", &json!("paginated")).unwrap();
    let before = get_settings(&conn, Some("book-1")).unwrap();
    let overrides = |mode: &str| ReaderSettingsOverride {
        typography: json!({ "fontSize": 22 }),
        mode: json!(mode),
        text_flow_id: "flow.vertical-rl".into(),
    };
    assert!(set_reader_settings_scope(&mut conn, "book-1", Some(overrides("invalid"))).is_err());
    assert_eq!(
        get_settings(&conn, Some("book-1")).unwrap().book,
        before.book
    );

    let scoped =
        set_reader_settings_scope(&mut conn, "book-1", Some(overrides("scrolled"))).unwrap();
    assert_eq!(scoped.book["reader.typography"], json!({ "fontSize": 22 }));
    assert_eq!(scoped.book["reader.mode"], json!("scrolled"));
    assert_eq!(
        scoped.book["plugins.slots"]["reader.textFlow"]["order"],
        json!(["flow.vertical-rl"])
    );
    assert_eq!(
        scoped.book["plugins.slots"]["action.lookup"],
        unrelated["action.lookup"]
    );

    conn.execute_batch(
        "CREATE TEMP TRIGGER fail_reader_mode_delete BEFORE DELETE ON settings
         WHEN OLD.key = 'reader.mode' AND OLD.scope = 'book-1'
         BEGIN SELECT RAISE(ABORT, 'test write failure'); END;",
    )
    .unwrap();
    assert!(set_reader_settings_scope(&mut conn, "book-1", None).is_err());
    assert_eq!(
        get_settings(&conn, Some("book-1")).unwrap().book,
        scoped.book
    );
    conn.execute_batch("DROP TRIGGER fail_reader_mode_delete;")
        .unwrap();

    let restored = set_reader_settings_scope(&mut conn, "book-1", None).unwrap();
    assert_eq!(restored.book, before.book);
    assert_eq!(restored.global, before.global);
}

#[test]
fn embedding_setting_requires_explicit_consent() {
    assert_eq!(
        validate_setting(
            "ai.embedding",
            &json!({ "enabled": false, "consent": 0, "modelId": "multilingual-e5-small" }),
        ),
        Ok(())
    );
    assert!(validate_setting("ai.embedding", &json!({ "enabled": true })).is_err());
    assert!(validate_setting("ai.embedding", &json!({ "enabled": true, "consent": 1 })).is_ok());
    assert!(validate_setting("ai.embedding", &json!({ "enabled": "yes" })).is_err());
    assert!(validate_setting("ai.embedding", &json!({ "modelId": "" })).is_err());
    assert!(validate_setting("ai.embedding", &json!({ "consent": 99 })).is_err());
}

#[test]
fn local_model_setting_validates_shape() {
    assert!(SETTING_KEYS.contains(&"ai.local"));
    assert_eq!(
        validate_setting(
            "ai.local",
            &json!({ "autoStart": true, "model": "qwen3:8b" })
        ),
        Ok(())
    );
    assert!(validate_setting("ai.local", &json!({ "autoStart": "yes" })).is_err());
    assert!(validate_setting("ai.local", &json!({ "model": "" })).is_err());
}

#[test]
fn plugin_slot_config_rejects_unknown_slots_and_bad_shape() {
    let conn = memory_db();
    let valid = json!({
        "action.ask": { "order": ["builtin.assistant"], "disabled": [] }
    });
    set_setting(&conn, "plugins.slots", "global", &valid).unwrap();
    let flow = json!({ "reader.textFlow": { "order": ["flow.vertical-rl"] } });
    set_setting(&conn, "plugins.slots", "global", &flow).unwrap();
    assert!(validate_setting("plugins.slots", &json!({ "unknown.slot": {} })).is_err());
    assert!(validate_setting(
        "plugins.slots",
        &json!({ "action.ask": { "order": "builtin.assistant" } })
    )
    .is_err());
    assert!(validate_setting(
        "plugins.slots",
        &json!({ "action.ask": { "disabled": [42] } })
    )
    .is_err());
    let overrides = json!({
        "review.scheduler": {
            "parameters": { "builtin.fsrs": { "desiredRetention": 0.85 } }
        }
    });
    assert!(validate_setting("plugins.slots", &overrides).is_ok());
    assert!(validate_setting(
        "plugins.slots",
        &json!({ "review.scheduler": { "parameters": { "builtin.fsrs": { "x": [] } } } })
    )
    .is_err());
    assert!(validate_setting(
        "plugins.slots",
        &json!({ "review.scheduler": { "parameters": "builtin.fsrs" } })
    )
    .is_err());
}

#[test]
fn book_scope_requires_existing_book() {
    let conn = memory_db();
    let error = set_setting(&conn, "reader.mode", "missing-book", &json!("scrolled")).unwrap_err();
    assert!(error.contains("书籍不存在"));
}

#[test]
fn learning_settings_and_ledger_tasks_are_whitelisted() {
    for key in [
        "learning.review",
        "learning.mastery",
        "learning.quiz",
        "learning.feynman",
        "kb.snapshot",
    ] {
        assert!(SETTING_KEYS.contains(&key), "缺少设置键 {key}");
    }
    assert_eq!(
        validate_setting(
            "kb.snapshot",
            &serde_json::json!({
                "version": 1,
                "savedAt": 0,
                "chapters": { "c1": "hash" },
                "order": ["c1"],
            })
        ),
        Ok(())
    );
    assert!(validate_setting(
        "kb.snapshot",
        &serde_json::json!({
            "version": 1,
            "savedAt": 0,
            "chapters": { "c1": "hash" },
            "order": [],
        })
    )
    .is_err());
    assert_eq!(
        validate_setting(
            "learning.review",
            &serde_json::json!({ "dailyCap": 5, "paused": false, "reminder": "none" }),
        ),
        Ok(())
    );
    assert!(validate_setting("learning.review", &serde_json::json!({ "dailyCap": 0 }),).is_err());
    assert!(validate_setting(
        "learning.quiz",
        &serde_json::json!({ "difficulty": "standard", "count": 5, "cacheTtlDays": 30 }),
    )
    .is_ok());
    assert!(validate_setting(
        "learning.mastery",
        &serde_json::json!({ "modelVersion": 1, "halfLifeDays": 45 }),
    )
    .is_ok());
    assert!(validate_setting(
        "learning.feynman",
        &serde_json::json!({ "strictness": "standard" }),
    )
    .is_ok());
    for task in ["quiz", "grade", "feynman", "socratic"] {
        assert!(AI_TASKS.contains(&task), "账本缺少任务类型 {task}");
    }
}

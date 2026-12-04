use super::*;
use crate::db::tests::*;
use crate::db::{
    replace_chapters, replace_chunks, upsert_wiki_page, NewChapter, NewChunk, NewWikiPage,
};

#[test]
fn library_search_groups_books_chapters_annotations_and_wiki() {
    let conn = memory_db();
    insert_test_book(&conn, "b1");
    conn.execute("UPDATE books SET title = '系统之美' WHERE id = 'b1'", [])
        .unwrap();
    replace_chapters(
        &conn,
        "b1",
        1,
        &[
            NewChapter {
                idx: 0,
                label: "第一章".to_string(),
                href: "ch1".to_string(),
                text: "系统由要素、连接与目标构成。".to_string(),
                hidden_flow: false,
            },
            NewChapter {
                idx: 1,
                label: "第二章".to_string(),
                href: "ch2".to_string(),
                text: format!("{}独特词", "甲".repeat(1200)),
                hidden_flow: false,
            },
        ],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO annotations
            (id, book_id, cfi, section, fraction, chapter, quote, quote_prefix, quote_suffix,
             kind, style, color, note, created_at, updated_at)
         VALUES ('a1', 'b1', 'cfi-1', 0, 0.1, '第一章', '系统的反馈回路', NULL, NULL,
                 'highlight', 'highlight', 'yellow', '系统思考的起点', 1, 1)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO annotations
            (id, book_id, cfi, section, fraction, chapter, quote, quote_prefix, quote_suffix,
             kind, style, color, note, created_at, updated_at)
         VALUES ('a3', 'b1', 'cfi-3', 1, 0.6, '第二章', '独特词', NULL, NULL,
                 'highlight', 'highlight', 'blue', NULL, 3, 3)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO annotations
            (id, book_id, cfi, section, fraction, chapter, quote, quote_prefix, quote_suffix,
             kind, style, color, note, created_at, updated_at)
         VALUES ('a2', 'b1', 'cfi-2', 0, 0.2, '第一章', '系统边界', NULL, NULL,
                 'highlight', 'highlight', 'green', NULL, 2, 2)",
        [],
    )
    .unwrap();
    upsert_wiki_page(
        &conn,
        &NewWikiPage {
            id: "w1".to_string(),
            book_id: "b1".to_string(),
            path: "concepts/system.md".to_string(),
            title: Some("系统".to_string()),
            source_cfis: vec!["cfi-1".to_string()],
            version: 1,
            anchors_hash: None,
            compiled_at: None,
            file_synced_at: None,
            content: "# 系统\n\n要素之间的反馈延迟会造成震荡。".to_string(),
        },
    )
    .unwrap();

    let hits = search_library(&conn, "系统", 20).unwrap();
    let kinds: Vec<&str> = hits.iter().map(|hit| hit.kind.as_str()).collect();
    assert!(kinds.contains(&"book"));
    assert!(kinds.contains(&"chapter"));
    assert!(kinds.contains(&"annotation"));
    assert!(kinds.contains(&"note"));
    assert!(kinds.contains(&"wiki"), "结果：{kinds:?}");
    assert!(hits.iter().all(|hit| !hit.book_title.is_empty()));

    let body_hits = search_library(&conn, "震荡", 20).unwrap();
    let wiki_body = body_hits
        .iter()
        .find(|hit| hit.kind == "wiki")
        .expect("应按 wiki 正文命中");
    assert!(
        wiki_body.snippet.contains("震荡"),
        "片段：{}",
        wiki_body.snippet
    );

    // 第一章 14 字 + 第二章命中位置 1200 字 → (14 + 1200) / 1000 + 1 = 2。
    let deep_hits = search_library(&conn, "独特词", 20).unwrap();
    let chapter_hit = deep_hits
        .iter()
        .find(|hit| hit.kind == "chapter")
        .expect("应命中第二章正文");
    assert_eq!(chapter_hit.stable_page, Some(2), "章节命中应带稳定页码");
    let annotation_hit = deep_hits
        .iter()
        .find(|hit| hit.kind == "annotation" && hit.book_id == "b1")
        .expect("应命中第二章标注");
    assert_eq!(annotation_hit.stable_page, Some(2), "标注命中应带稳定页码");

    assert!(search_library(&conn, "   ", 20).unwrap().is_empty());
    assert!(search_library(&conn, &"长".repeat(129), 20).is_err());
    crate::db::trash_book(&conn, "b1").unwrap();
    assert!(search_library(&conn, "系统", 20).unwrap().is_empty());
    assert!(search_library(&conn, "震荡", 20).unwrap().is_empty());
    crate::db::restore_trashed_book(&conn, "b1").unwrap();
    assert_eq!(search_library(&conn, "系统", 20).unwrap().len(), hits.len());
}

#[test]
fn search_index_health_detects_damage_and_rebuild_restores() {
    let conn = memory_db();
    insert_test_book(&conn, "b1");
    replace_chapters(
        &conn,
        "b1",
        1,
        &[NewChapter {
            idx: 0,
            label: "第一章".to_string(),
            href: "ch1".to_string(),
            text: "系统由要素、连接与目标构成。".to_string(),
            hidden_flow: false,
        }],
    )
    .unwrap();
    replace_chunks(
        &conn,
        "b1",
        1,
        "mock",
        &[NewChunk {
            chapter_id: "b1:0".to_string(),
            ordinal: 0,
            cfi: Some("cfi-1".to_string()),
            text: "系统由要素、连接与目标构成。".to_string(),
            char_start: 0,
            char_end: 14,
        }],
    )
    .unwrap();

    let healthy = search_index_health(&conn).unwrap();
    assert!(healthy.ok, "详情：{:?}", healthy.detail);
    assert_eq!(healthy.chapters, 1);
    assert_eq!(healthy.chunks, 1);

    // 人为制造索引缺行：健康探针应报异常，搜索退回线性扫描仍可命中。
    conn.execute("DELETE FROM chapter_fts WHERE chapter_id = 'b1:0'", [])
        .unwrap();
    conn.execute("DELETE FROM chunk_fts WHERE chunk_id = 'b1:0#0'", [])
        .unwrap();
    let damaged = search_index_health(&conn).unwrap();
    assert!(!damaged.ok);
    assert!(damaged.detail.unwrap_or_default().contains("章节索引"));
    let degraded_hits = search_library(&conn, "系统", 20).unwrap();
    assert!(degraded_hits.iter().any(|hit| hit.kind == "chapter"));

    let rebuilt = rebuild_search_index(&conn).unwrap();
    assert!(rebuilt.ok, "详情：{:?}", rebuilt.detail);
    assert_eq!(rebuilt.indexed_chapters, rebuilt.chapters);
    assert_eq!(rebuilt.indexed_chunks, rebuilt.chunks);
    let restored = search_library(&conn, "系统", 20).unwrap();
    assert!(restored.iter().any(|hit| hit.kind == "chapter"));
}

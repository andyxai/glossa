use super::*;
use crate::db::tests::*;

#[test]
fn chapters_replace_is_idempotent_and_searchable() {
    let conn = memory_db();
    conn.execute(
        "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
         VALUES ('b1', '书', 'epub', 'h1', 'a.epub', 0)",
        [],
    )
    .unwrap();

    let chapters = vec![
        NewChapter {
            idx: 0,
            label: "第一章".to_string(),
            href: "ch1.xhtml".to_string(),
            text: "你好，世界。hello".to_string(),
            hidden_flow: false,
        },
        NewChapter {
            idx: 1,
            label: "封面".to_string(),
            href: "cover.xhtml".to_string(),
            text: "封面".to_string(),
            hidden_flow: true,
        },
    ];
    assert_eq!(replace_chapters(&conn, "b1", 1, &chapters).unwrap(), 2);

    let stored = list_chapters(&conn, "b1").unwrap();
    assert_eq!(stored.len(), 2);
    assert_eq!(stored[0].char_start, 0);
    assert_eq!(stored[1].char_start, stored[0].char_count);
    assert!(stored[1].hidden_flow);
    assert_eq!(stored[0].text_hash.len(), 64);
    assert_ne!(stored[0].text_hash, stored[1].text_hash);
    let first_hash = stored[0].text_hash.clone();

    let hits = search_chapters(&conn, "b1", "hello", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].chapter_id, "b1:0");
    assert!(hits[0].snippet.contains("hello"));
    // 引号与布尔词被当作普通短语，不触发 FTS5 语法错误
    assert!(search_chapters(&conn, "b1", "\"hello", 10).is_ok());
    assert!(search_chapters(&conn, "b1", "hello AND", 10).is_ok());

    // 重复上报会整体替换，旧索引不残留
    let replacement = vec![NewChapter {
        idx: 0,
        label: "唯一章".to_string(),
        href: "only.xhtml".to_string(),
        text: "全新内容".to_string(),
        hidden_flow: false,
    }];
    assert_eq!(replace_chapters(&conn, "b1", 2, &replacement).unwrap(), 1);
    assert_ne!(list_chapters(&conn, "b1").unwrap()[0].text_hash, first_hash);
    assert!(search_chapters(&conn, "b1", "hello", 10)
        .unwrap()
        .is_empty());
    let hits = search_chapters(&conn, "b1", "全新", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(
        get_chapter_text(&conn, "b1:0").unwrap().as_deref(),
        Some("全新内容")
    );
}

#[test]
fn chapters_reject_unknown_book() {
    let conn = memory_db();
    let error = replace_chapters(&conn, "missing", 1, &[]).unwrap_err();
    assert!(error.contains("书籍不存在"));
}

#[test]
fn chunks_replace_index_and_vector_search() {
    let conn = memory_db();
    conn.execute(
        "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
         VALUES ('b1', '书', 'epub', 'h1', 'a.epub', 0)",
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
            text: "猫在窗台上晒太阳。狗在院子里奔跑。".into(),
            hidden_flow: false,
        }],
    )
    .unwrap();

    let chunks = vec![
        NewChunk {
            chapter_id: "b1:0".into(),
            ordinal: 0,
            cfi: None,
            text: "猫在窗台上晒太阳".into(),
            char_start: 0,
            char_end: 8,
        },
        NewChunk {
            chapter_id: "b1:0".into(),
            ordinal: 1,
            cfi: None,
            text: "狗在院子里奔跑".into(),
            char_start: 9,
            char_end: 16,
        },
    ];
    assert_eq!(replace_chunks(&conn, "b1", 1, "", &chunks).unwrap(), 2);
    assert_eq!(replace_chunks(&conn, "b1", 1, "", &chunks).unwrap(), 2);
    let status = chunk_index_status(&conn, "b1").unwrap();
    assert_eq!(status.chunk_count, 2);
    assert_eq!(status.indexed_count, 0);
    assert_eq!(status.split_version, 1);

    let hits = search_chunks_fts(&conn, "b1", "窗台", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].chunk_id, "b1:0#0");
    assert_eq!(hits[0].chapter_index, Some(0));
    assert!(hits[0].snippet.contains("窗台"));

    let vectors = vec![
        ChunkVectorInput {
            chunk_id: "b1:0#0".into(),
            vector: vec![1.0, 0.0],
        },
        ChunkVectorInput {
            chunk_id: "b1:0#1".into(),
            vector: vec![0.0, 1.0],
        },
    ];
    assert_eq!(upsert_chunk_vectors(&conn, "m1", &vectors).unwrap(), 2);
    let status = chunk_index_status(&conn, "b1").unwrap();
    assert_eq!(status.indexed_count, 2);
    assert_eq!(status.model_version, "m1");

    let hits = search_chunks_vector(&conn, "b1", &[0.9, 0.1], 10).unwrap();
    assert_eq!(hits[0].chunk_id, "b1:0#0");
    assert!(hits[0].score > 0.9);
    // 维度不一致的向量被跳过，而不是报错
    assert!(search_chunks_vector(&conn, "b1", &[1.0, 0.0, 0.0], 10)
        .unwrap()
        .is_empty());

    assert_eq!(replace_chunks(&conn, "b1", 1, "", &chunks[..1]).unwrap(), 1);
    let status = chunk_index_status(&conn, "b1").unwrap();
    assert_eq!(status.chunk_count, 1);
    assert_eq!(status.indexed_count, 0);

    let error = replace_chunks(
        &conn,
        "b1",
        1,
        "",
        &[NewChunk {
            chapter_id: "missing".into(),
            ordinal: 0,
            cfi: None,
            text: "x".into(),
            char_start: 0,
            char_end: 1,
        }],
    )
    .unwrap_err();
    assert!(error.contains("章节不属于本书"));
}

#[test]
fn signatures_change_only_when_indexed_content_changes() {
    let conn = memory_db();
    conn.execute(
        "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
         VALUES ('b1', '书', 'epub', 'h1', 'a.epub', 0)",
        [],
    )
    .unwrap();
    assert!(chapter_signature(&conn, "b1").unwrap().is_empty());
    let chapter = |text: &str| {
        vec![NewChapter {
            idx: 0,
            label: "一".into(),
            href: "c1.xhtml".into(),
            text: text.into(),
            hidden_flow: false,
        }]
    };
    replace_chapters(&conn, "b1", 1, &chapter("原文")).unwrap();
    let chapters = chapter_signature(&conn, "b1").unwrap();
    assert_eq!(chapters.len(), 1);
    // 重复上报同一内容：版本变但签名不变
    replace_chapters(&conn, "b1", 2, &chapter("原文")).unwrap();
    assert_eq!(chapter_signature(&conn, "b1").unwrap(), chapters);
    replace_chapters(&conn, "b1", 3, &chapter("改过的正文")).unwrap();
    assert_ne!(chapter_signature(&conn, "b1").unwrap(), chapters);

    assert!(chunk_signature(&conn, "b1").unwrap().is_empty());
    let chunk = |text: &str| {
        vec![NewChunk {
            chapter_id: "b1:0".into(),
            ordinal: 0,
            cfi: None,
            text: text.into(),
            char_start: 0,
            char_end: text.chars().count() as i64,
        }]
    };
    replace_chunks(&conn, "b1", 1, "m1", &chunk("一段")).unwrap();
    let chunks = chunk_signature(&conn, "b1").unwrap();
    assert_eq!(chunks.len(), 1);
    replace_chunks(&conn, "b1", 2, "m1", &chunk("一段")).unwrap();
    assert_ne!(chunk_signature(&conn, "b1").unwrap(), chunks);
}

#[test]
fn chunks_by_ids_returns_host_records_only() {
    let conn = memory_db();
    conn.execute(
        "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
         VALUES ('b1', '书', 'epub', 'h1', 'a.epub', 0)",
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
    let chunks = vec![NewChunk {
        chapter_id: "b1:0".into(),
        ordinal: 0,
        cfi: Some("epubcfi(/6/2!/4/2)".into()),
        text: "猫在窗台上晒太阳".into(),
        char_start: 0,
        char_end: 8,
    }];
    replace_chunks(&conn, "b1", 1, "", &chunks).unwrap();

    let records = chunks_by_ids(
        &conn,
        &[
            "b1:0#0".to_string(),
            "b1:0#0".to_string(),
            "made-up".to_string(),
        ],
    )
    .unwrap();
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].chunk_id, "b1:0#0");
    assert_eq!(records[0].book_id, "b1");
    assert_eq!(records[0].chapter_index, Some(0));
    assert_eq!(records[0].cfi.as_deref(), Some("epubcfi(/6/2!/4/2)"));
    assert_eq!(records[0].text, "猫在窗台上晒太阳");
}

#[test]
fn chunk_search_falls_back_to_keyword_or() {
    let conn = memory_db();
    conn.execute(
        "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
         VALUES ('b1', '书', 'epub', 'h1', 'a.epub', 0)",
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
            text: "用户记忆保存偏好。评估分维度。工具接口要清晰。多 Agent 协作有拓扑。".into(),
            hidden_flow: false,
        }],
    )
    .unwrap();
    let texts = [
        "用户记忆保存单个用户的偏好，知识库面向所有用户共享",
        "评估分为三个维度：任务完成度、过程质量与成本",
        "工具接口要清晰，参数命名要直观，否则模型容易用错",
        "多 Agent 协作常见星形与流水线两种拓扑",
    ];
    let chunks: Vec<NewChunk> = texts
        .iter()
        .enumerate()
        .map(|(ordinal, text)| NewChunk {
            chapter_id: "b1:0".into(),
            ordinal: ordinal as i64,
            cfi: None,
            text: (*text).to_string(),
            char_start: 0,
            char_end: text.chars().count() as i64,
        })
        .collect();
    assert_eq!(replace_chunks(&conn, "b1", 1, "", &chunks).unwrap(), 4);

    // 空格分词的多关键词：整句短语命中 0 条，按词 OR 兜底仍要命中正确段落。
    for (query, expected) in [
        ("评估 维度", "b1:0#1"),
        ("用户记忆 知识库", "b1:0#0"),
        ("工具 用错", "b1:0#2"),
        ("协作 拓扑", "b1:0#3"),
    ] {
        let hits = search_chunks_fts(&conn, "b1", query, 4).unwrap();
        assert_eq!(
            hits.first().map(|hit| hit.chunk_id.as_str()),
            Some(expected),
            "{query}"
        );
        assert!(!hits[0].snippet.is_empty());
    }

    // 自然语言问句去掉疑问骨架后同样能命中。
    let hits = search_chunks_fts(&conn, "b1", "用户记忆和知识库有什么区别？", 4).unwrap();
    assert_eq!(hits[0].chunk_id, "b1:0#0");
    let hits = search_chunks_fts(&conn, "b1", "书里把 Agent 的评估分成哪些方面？", 4).unwrap();
    assert_eq!(hits[0].chunk_id, "b1:0#1");

    // 精确短语检索保持原有行为；查不到的词仍返回空。
    let hits = search_chunks_fts(&conn, "b1", "过程质量", 4).unwrap();
    assert_eq!(hits.len(), 1);
    assert!(search_chunks_fts(&conn, "b1", "窗台", 4)
        .unwrap()
        .is_empty());
}

#[test]
fn chunk_context_resolves_exact_and_txt_anchors() {
    let conn = memory_db();
    conn.execute(
        "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
         VALUES ('b1', '书', 'txt', 'h1', 'a.txt', 0)",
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
            href: "c1".into(),
            text: "猫在窗台上晒太阳。狗在院子里奔跑。".into(),
            hidden_flow: false,
        }],
    )
    .unwrap();
    replace_chunks(
        &conn,
        "b1",
        1,
        "",
        &[
            NewChunk {
                chapter_id: "b1:0".into(),
                ordinal: 0,
                cfi: Some("txt::0::0".into()),
                text: "猫在窗台上晒太阳".into(),
                char_start: 0,
                char_end: 8,
            },
            NewChunk {
                chapter_id: "b1:0".into(),
                ordinal: 1,
                cfi: Some("txt::0::5000".into()),
                text: "狗在院子里奔跑".into(),
                char_start: 9,
                char_end: 16,
            },
        ],
    )
    .unwrap();

    let exact = chunk_context(&conn, "b1", "txt::0::0", 2, 2)
        .unwrap()
        .unwrap();
    assert_eq!(exact.chapter_index, Some(0));
    assert_eq!(exact.chunk_id.as_deref(), Some("b1:0#0"));
    assert_eq!(exact.text, "猫在窗台上晒太阳。狗");

    let fallback = chunk_context(&conn, "b1", "txt::0::6000", 0, 2)
        .unwrap()
        .unwrap();
    assert_eq!(fallback.chunk_id.as_deref(), Some("b1:0#1"));
    assert_eq!(fallback.cfi, "txt::0::5000");
    assert_eq!(fallback.text, "狗在院子里奔跑。");

    assert!(chunk_context(&conn, "b1", "epubcfi(/6/4)", 10, 10)
        .unwrap()
        .is_none());
}

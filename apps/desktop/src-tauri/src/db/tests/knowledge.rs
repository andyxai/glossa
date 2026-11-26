use super::*;
use crate::db::tests::*;
use rusqlite::params;

#[test]
fn relations_require_provenance_and_dedupe() {
    let conn = memory_db();
    for id in ["e1", "e2"] {
        conn.execute(
            "INSERT INTO entities (id, canonical_name, type, aliases_json, created_at, updated_at)
             VALUES (?1, ?1, 'concept', '[]', 1, 1)",
            params![id],
        )
        .unwrap();
    }

    let relation = |weight: f64, provenance: Vec<&str>| NewRelationRecord {
        id: "r1".to_string(),
        src_entity_id: "e1".to_string(),
        dst_entity_id: "e2".to_string(),
        kind: "part_of".to_string(),
        weight,
        provenance_cfis: provenance.into_iter().map(str::to_string).collect(),
        version: 1,
    };

    assert!(upsert_relations(&conn, &[relation(1.0, vec![])]).is_err());
    upsert_relations(&conn, &[relation(0.5, vec!["cfi-1"])]).unwrap();
    upsert_relations(&conn, &[relation(0.9, vec!["cfi-2"])]).unwrap();

    let (count, weight, provenance): (i64, f64, String) = conn
        .query_row(
            "SELECT COUNT(*), MAX(weight), MAX(provenance_json) FROM relations",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(count, 1);
    assert!((weight - 0.9).abs() < 1e-9);
    assert!(provenance.contains("cfi-2"));
}

#[test]
fn entities_upsert_idempotent_and_scoped_to_book() {
    let conn = memory_db();
    insert_test_book(&conn, "b1");
    insert_test_book(&conn, "b2");
    let entity = |aliases: Vec<&str>| NewEntityRecord {
        id: "concept:x".to_string(),
        canonical_name: "X".to_string(),
        kind: "concept".to_string(),
        description: None,
        aliases: aliases.into_iter().map(str::to_string).collect(),
        book_id: "b1".to_string(),
        first_cfi: Some("cfi-1".to_string()),
        merged_into: None,
    };

    upsert_entities(&conn, &[entity(vec!["小x"])]).unwrap();
    upsert_entities(&conn, &[entity(vec!["小x", "X 概念"])]).unwrap();

    let (count, aliases): (i64, String) = conn
        .query_row(
            "SELECT COUNT(*), MAX(aliases_json) FROM entities WHERE id = 'concept:x'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(count, 1);
    assert!(aliases.contains("X 概念"));
    assert_eq!(list_entities(&conn, "b1").unwrap().len(), 1);
    assert!(list_entities(&conn, "b2").unwrap().is_empty());
}

#[test]
fn undo_entity_merge_restores_entity_sources_and_card() {
    let conn = memory_db();
    insert_test_book(&conn, "b1");
    upsert_entities(
        &conn,
        &[
            NewEntityRecord {
                id: "concept:机器学习".into(),
                canonical_name: "机器学习".into(),
                kind: "concept".into(),
                description: Some("让模型从数据中学习".into()),
                aliases: vec!["机器学习".into(), "ML".into()],
                book_id: "b1".into(),
                first_cfi: Some("cfi-1".into()),
                merged_into: None,
            },
            NewEntityRecord {
                id: "concept:ml".into(),
                canonical_name: "ML".into(),
                kind: "concept".into(),
                description: None,
                aliases: vec!["机器学习方法".into()],
                book_id: "b1".into(),
                first_cfi: Some("cfi-2".into()),
                merged_into: Some("concept:机器学习".into()),
            },
        ],
    )
    .unwrap();
    upsert_concept_cards(
        &conn,
        &[NewConceptCard {
            id: "concept:机器学习@1".into(),
            entity_id: "concept:机器学习".into(),
            book_id: "b1".into(),
            definition: "让模型从数据中学习".into(),
            points: vec!["监督学习".into()],
            source_cfis: vec!["cfi-1".into(), "cfi-2".into()],
            version: 1,
        }],
    )
    .unwrap();

    assert_eq!(list_entities(&conn, "b1").unwrap().len(), 1);
    let merged = list_merged_entities(&conn, "b1").unwrap();
    assert_eq!(merged.len(), 1);
    assert_eq!(merged[0].merged_into_name, "机器学习");

    assert!(undo_entity_merge(&conn, "b1", "concept:ml").unwrap());
    assert!(!undo_entity_merge(&conn, "b1", "concept:ml").unwrap());

    let entities = list_entities(&conn, "b1").unwrap();
    assert_eq!(entities.len(), 2);
    assert!(list_merged_entities(&conn, "b1").unwrap().is_empty());
    let merged_into: Option<String> = conn
        .query_row(
            "SELECT merged_into FROM entities WHERE id = 'concept:ml'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(merged_into.is_none());
    let aliases: String = conn
        .query_row(
            "SELECT aliases_json FROM entities WHERE id = 'concept:机器学习'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!aliases.contains("ML"));
    let source_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM entity_sources WHERE entity_id = 'concept:ml'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(source_count, 1);
    let card_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM concept_cards
             WHERE entity_id = 'concept:ml' AND book_id = 'b1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(card_count, 1);
}

#[test]
fn cross_book_cards_return_latest_version_of_shared_entities() {
    let conn = memory_db();
    insert_test_book(&conn, "b1");
    insert_test_book(&conn, "b2");
    conn.execute("UPDATE books SET title = '系统之美' WHERE id = 'b1'", [])
        .unwrap();
    conn.execute("UPDATE books SET title = '机器学习' WHERE id = 'b2'", [])
        .unwrap();
    upsert_entities(
        &conn,
        &[
            NewEntityRecord {
                id: "concept:反馈回路".into(),
                canonical_name: "反馈回路".into(),
                kind: "concept".into(),
                description: None,
                aliases: vec![],
                book_id: "b1".into(),
                first_cfi: Some("cfi-b1".into()),
                merged_into: None,
            },
            NewEntityRecord {
                id: "concept:反馈回路".into(),
                canonical_name: "反馈回路".into(),
                kind: "concept".into(),
                description: None,
                aliases: vec![],
                book_id: "b2".into(),
                first_cfi: Some("cfi-b2".into()),
                merged_into: None,
            },
            NewEntityRecord {
                id: "concept:梯度下降".into(),
                canonical_name: "梯度下降".into(),
                kind: "concept".into(),
                description: None,
                aliases: vec![],
                book_id: "b2".into(),
                first_cfi: Some("cfi-b3".into()),
                merged_into: None,
            },
        ],
    )
    .unwrap();
    upsert_concept_cards(
        &conn,
        &[
            NewConceptCard {
                id: "card-b1-v1".into(),
                entity_id: "concept:反馈回路".into(),
                book_id: "b1".into(),
                definition: "第一版解释".into(),
                points: vec![],
                source_cfis: vec!["cfi-b1".into()],
                version: 1,
            },
            NewConceptCard {
                id: "card-b1-v2".into(),
                entity_id: "concept:反馈回路".into(),
                book_id: "b1".into(),
                definition: "系统书里的最新解释".into(),
                points: vec!["因果链".into()],
                source_cfis: vec!["cfi-b1".into()],
                version: 2,
            },
            NewConceptCard {
                id: "card-b2-v1".into(),
                entity_id: "concept:反馈回路".into(),
                book_id: "b2".into(),
                definition: "机器学习书里的解释".into(),
                points: vec![],
                source_cfis: vec!["cfi-b2".into()],
                version: 1,
            },
            NewConceptCard {
                id: "card-b2-v2".into(),
                entity_id: "concept:反馈回路".into(),
                book_id: "b2".into(),
                definition: "机器学习书里的旧版".into(),
                points: vec![],
                source_cfis: vec!["cfi-b2".into()],
                version: 2,
            },
            NewConceptCard {
                id: "card-b2-v3".into(),
                entity_id: "concept:反馈回路".into(),
                book_id: "b2".into(),
                definition: "机器学习书里的最新解释".into(),
                points: vec!["误差反向传播".into()],
                source_cfis: vec!["cfi-b2".into()],
                version: 3,
            },
            NewConceptCard {
                id: "card-b3-v1".into(),
                entity_id: "concept:梯度下降".into(),
                book_id: "b2".into(),
                definition: "沿梯度负方向更新参数".into(),
                points: vec![],
                source_cfis: vec!["cfi-b3".into()],
                version: 1,
            },
        ],
    )
    .unwrap();

    let from_b1 = list_cross_book_concept_cards(&conn, "b1").unwrap();
    assert_eq!(from_b1.len(), 1);
    assert_eq!(from_b1[0].entity_name, "反馈回路");
    assert_eq!(from_b1[0].book_title, "机器学习");
    assert_eq!(from_b1[0].definition, "机器学习书里的最新解释");
    assert_eq!(from_b1[0].points, vec!["误差反向传播".to_string()]);
    assert_eq!(from_b1[0].version, 3);

    let from_b2 = list_cross_book_concept_cards(&conn, "b2").unwrap();
    assert_eq!(from_b2.len(), 1);
    assert_eq!(from_b2[0].book_title, "系统之美");
    assert_eq!(from_b2[0].definition, "系统书里的最新解释");
    assert_eq!(from_b2[0].version, 2);
}

//! 领域掌握视图与领域筛选复习（只读）：不写掌握度、不改 due_at 与 FSRS 参数。

use rusqlite::{params, Connection};
use serde::Serialize;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionPreferences {
    pub focus: Vec<String>,
    pub avoid: Vec<String>,
}

const MAX_PREFERENCE_ITEMS: usize = 12;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MasteryBuckets {
    pub untested: i64,
    pub weak: i64,
    pub learning: i64,
    pub solid: i64,
    pub mastered: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainMasteryEntity {
    pub entity_id: String,
    pub name: String,
    pub book_id: Option<String>,
    pub value: Option<f64>,
    pub confidence: f64,
    pub state: String,
    pub evidence_count: i64,
    pub low_confidence: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainMastery {
    pub domain_id: String,
    pub total: i64,
    pub buckets: MasteryBuckets,
    pub entities: Vec<DomainMasteryEntity>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainReviewItem {
    pub id: String,
    pub entity_id: String,
    pub entity_name: String,
    pub book_id: Option<String>,
    pub state: String,
    pub due_at: i64,
    pub interval_days: f64,
    pub reps: i64,
}

const MEMBER_SQL: &str = "
    e.merged_into IS NULL
      AND (
        EXISTS (
            SELECT 1 FROM entity_sources es
            JOIN domain_books db ON db.book_id = es.book_id
            WHERE es.entity_id = e.id AND db.domain_id = ?1
        )
        OR EXISTS (
            SELECT 1 FROM domain_concepts dc
            WHERE dc.entity_id = e.id AND dc.domain_id = ?1 AND dc.mode = 'pin'
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM domain_concepts dx
        WHERE dx.entity_id = e.id AND dx.domain_id = ?1 AND dx.mode = 'exclude'
      )";

pub(crate) fn domain_mastery(conn: &Connection, domain_id: &str) -> Result<DomainMastery, String> {
    let exists: bool = conn
        .query_row(
            "SELECT 1 FROM domains WHERE id = ?1",
            params![domain_id],
            |_| Ok(()),
        )
        .optional()
        .map_err(|error| format!("读取领域失败：{error}"))?
        .is_some();
    if !exists {
        return Err("领域不存在".to_string());
    }

    let sql = format!(
        "SELECT e.id, e.canonical_name,
                (SELECT MIN(es.book_id) FROM entity_sources es WHERE es.entity_id = e.id),
                ms.value, COALESCE(ms.confidence, 0), COALESCE(ms.state, 'untested'),
                COALESCE(ms.evidence_count, 0)
         FROM entities e
         LEFT JOIN mastery ms ON ms.entity_id = e.id
         WHERE {MEMBER_SQL}
         ORDER BY e.canonical_name, e.id"
    );
    let mut statement = conn
        .prepare(&sql)
        .map_err(|error| format!("准备领域掌握查询失败：{error}"))?;
    let rows = statement
        .query_map(params![domain_id], |row| {
            let confidence: f64 = row.get(4)?;
            Ok(DomainMasteryEntity {
                entity_id: row.get(0)?,
                name: row.get(1)?,
                book_id: row.get(2)?,
                value: row.get(3)?,
                confidence,
                state: row.get(5)?,
                evidence_count: row.get(6)?,
                low_confidence: confidence < 0.4,
            })
        })
        .map_err(|error| format!("查询领域掌握失败：{error}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取领域掌握失败：{error}"))?;

    let mut buckets = MasteryBuckets {
        untested: 0,
        weak: 0,
        learning: 0,
        solid: 0,
        mastered: 0,
    };
    for row in &rows {
        match row.state.as_str() {
            "weak" => buckets.weak += 1,
            "learning" => buckets.learning += 1,
            "solid" => buckets.solid += 1,
            "mastered" => buckets.mastered += 1,
            _ => buckets.untested += 1,
        }
    }
    Ok(DomainMastery {
        domain_id: domain_id.to_string(),
        total: rows.len() as i64,
        buckets,
        entities: rows,
    })
}

pub(crate) fn list_domain_review_queue(
    conn: &Connection,
    domain_id: &str,
    now: i64,
    limit: i64,
) -> Result<Vec<DomainReviewItem>, String> {
    let sql = format!(
        "SELECT ri.id, e.id, e.canonical_name, ri.book_id, ri.state, ri.due_at,
                ri.interval_days, ri.reps
         FROM review_items ri
         JOIN entities e ON e.id = ri.entity_id
         WHERE ri.deleted_at IS NULL AND ri.paused = 0 AND ri.due_at <= ?2
           AND {MEMBER_SQL}
         ORDER BY ri.due_at, e.canonical_name
         LIMIT ?3"
    );
    let mut statement = conn
        .prepare(&sql)
        .map_err(|error| format!("准备领域复习查询失败：{error}"))?;
    let rows = statement
        .query_map(params![domain_id, now, limit.max(1)], |row| {
            Ok(DomainReviewItem {
                id: row.get(0)?,
                entity_id: row.get(1)?,
                entity_name: row.get(2)?,
                book_id: row.get(3)?,
                state: row.get(4)?,
                due_at: row.get(5)?,
                interval_days: row.get(6)?,
                reps: row.get(7)?,
            })
        })
        .map_err(|error| format!("查询领域复习失败：{error}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取领域复习失败：{error}"))?;
    Ok(rows)
}

/// 合并实体所属全部活动领域的出题偏好；只读规则，不改题目、掌握度与排期。
pub(crate) fn question_preferences_for_entity(
    conn: &Connection,
    entity_id: &str,
) -> Result<QuestionPreferences, String> {
    let mut statement = conn
        .prepare(
            "SELECT d.rules_json
             FROM domains d
             WHERE d.status = 'active'
               AND EXISTS (
                   SELECT 1 FROM entities e
                   WHERE e.id = ?1 AND e.merged_into IS NULL
               )
               AND (
                   EXISTS (
                       SELECT 1 FROM entity_sources es
                       JOIN domain_books db ON db.book_id = es.book_id
                       WHERE es.entity_id = ?1 AND db.domain_id = d.id
                   )
                   OR EXISTS (
                       SELECT 1 FROM domain_concepts dc
                       WHERE dc.entity_id = ?1 AND dc.domain_id = d.id AND dc.mode = 'pin'
                   )
               )
               AND NOT EXISTS (
                   SELECT 1 FROM domain_concepts dx
                   WHERE dx.entity_id = ?1 AND dx.domain_id = d.id AND dx.mode = 'exclude'
               )
             ORDER BY d.updated_at DESC, d.name",
        )
        .map_err(|error| format!("准备领域出题偏好查询失败：{error}"))?;
    let rows = statement
        .query_map(params![entity_id], |row| row.get::<_, String>(0))
        .map_err(|error| format!("查询领域出题偏好失败：{error}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取领域出题偏好失败：{error}"))?;

    let mut preferences = QuestionPreferences::default();
    for rules_json in rows {
        let Ok(rules) = serde_json::from_str::<serde_json::Value>(&rules_json) else {
            continue;
        };
        let Some(questions) = rules.get("questions") else {
            continue;
        };
        for (key, target) in [
            ("focus", &mut preferences.focus),
            ("avoid", &mut preferences.avoid),
        ] {
            let Some(items) = questions.get(key).and_then(|value| value.as_array()) else {
                continue;
            };
            for item in items {
                let Some(text) = item.as_str().map(str::trim).filter(|text| !text.is_empty())
                else {
                    continue;
                };
                if target.len() < MAX_PREFERENCE_ITEMS
                    && !target.iter().any(|existing| existing == text)
                {
                    target.push(text.to_string());
                }
            }
        }
    }
    Ok(preferences)
}

use rusqlite::OptionalExtension;

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&conn).unwrap();
        conn
    }

    fn seed(conn: &Connection) {
        conn.execute_batch(
            "INSERT INTO books (id, title, author, language, format, file_hash, file_name, cover_name, created_at, last_opened_at)
             VALUES ('b1','书一','a','zh','epub','h1','1.epub',NULL,1,1),
                    ('b2','书二','b','zh','epub','h2','2.epub',NULL,1,1);
             INSERT INTO entities (id, canonical_name, type, description, aliases_json, merged_into, created_at, updated_at)
             VALUES ('e1','梯度下降','concept',NULL,'[]',NULL,1,1),
                    ('e2','反向传播','concept',NULL,'[]',NULL,1,1),
                    ('e3','过拟合','concept',NULL,'[]',NULL,1,1),
                    ('e4','领域外','concept',NULL,'[]',NULL,1,1),
                    ('e5','被排除','concept',NULL,'[]',NULL,1,1),
                    ('e6','无来源','concept',NULL,'[]',NULL,1,1);
             INSERT INTO entity_sources (entity_id, book_id) VALUES
                ('e1','b1'),('e2','b2'),('e3','b2'),('e5','b1'),('e4','b2');
             INSERT INTO domains (id,name,description,rules_json,rules_version,status,created_by,created_at,updated_at)
             VALUES ('d1','机器学习','','{\"version\":1,\"questions\":{\"focus\":[\"边界条件\"],\"avoid\":[\"推导细节\"]}}',1,'active','user',1,1),
                    ('d2','深度学习','','{\"version\":1,\"questions\":{\"focus\":[\"适用前提\",\"边界条件\"],\"avoid\":[\"人名\"]}}',1,'active','user',1,2),
                    ('d3','已归档','','{\"version\":1,\"questions\":{\"focus\":[\"不该出现\"]}}',1,'archived','user',1,3);
             INSERT INTO domain_books (domain_id, book_id, role, weight, added_by, created_at, updated_at)
             VALUES ('d1','b1','core',1,'user',1,1),
                    ('d2','b2','core',1,'user',1,2),
                    ('d3','b1','core',1,'user',1,3);
             INSERT INTO domain_concepts (domain_id, entity_id, mode, note, created_by, created_at)
             VALUES ('d1','e2','pin',NULL,'user',1),
                    ('d1','e5','exclude',NULL,'user',1);
             INSERT INTO mastery (entity_id, value, confidence, state, evidence_count, last_evidence_at, decay_params_json, model_version, manual_override, updated_at)
             VALUES ('e1', 80, 0.9, 'solid', 3, 1, '{}', 1, 0, 1),
                    ('e2', 35, 0.2, 'weak', 1, 1, '{}', 1, 0, 1);
             INSERT INTO review_items (id, entity_id, book_id, state, due_at, interval_days, ease, reps, lapses, last_rating, fsrs_json, params_version, paused, updated_at)
             VALUES ('r1','e1','b1','review',10,1,1,1,0,NULL,'{}',1,0,1),
                    ('r2','e2','b2','review',10,1,1,1,0,NULL,'{}',1,0,1),
                    ('r3','e4','b2','review',10,1,1,1,0,NULL,'{}',1,0,1);",
        )
        .unwrap();
    }

    #[test]
    fn domain_mastery_matches_entity_states_and_excludes() {
        let conn = memory_db();
        seed(&conn);
        let view = domain_mastery(&conn, "d1").unwrap();
        // e1（书成员）、e2（钉选）入；e3（书二非成员）不入；e5 排除；e4 非成员。
        assert_eq!(view.total, 2);
        assert_eq!(view.buckets.solid, 1);
        assert_eq!(view.buckets.weak, 1);
        assert_eq!(view.buckets.untested, 0);
        let e1 = view
            .entities
            .iter()
            .find(|row| row.entity_id == "e1")
            .unwrap();
        assert_eq!(e1.state, "solid");
        assert_eq!(e1.value, Some(80.0));
        assert!(view.entities.iter().all(|row| row.entity_id != "e5"));
    }

    #[test]
    fn domain_mastery_buckets_sum_to_total() {
        let conn = memory_db();
        seed(&conn);
        let view = domain_mastery(&conn, "d1").unwrap();
        let sum = view.buckets.untested
            + view.buckets.weak
            + view.buckets.learning
            + view.buckets.solid
            + view.buckets.mastered;
        assert_eq!(sum, view.total);
    }

    #[test]
    fn domain_review_queue_only_members_and_due() {
        let conn = memory_db();
        seed(&conn);
        let queue = list_domain_review_queue(&conn, "d1", 100, 20).unwrap();
        let ids: Vec<_> = queue.iter().map(|row| row.entity_id.as_str()).collect();
        assert!(ids.contains(&"e1"));
        assert!(ids.contains(&"e2"));
        assert!(!ids.contains(&"e4"));
        assert!(!ids.contains(&"e5"));
    }

    #[test]
    fn domain_review_queue_does_not_change_schedule() {
        let conn = memory_db();
        seed(&conn);
        let before: i64 = conn
            .query_row("SELECT due_at FROM review_items WHERE id='r1'", [], |row| {
                row.get(0)
            })
            .unwrap();
        let _ = list_domain_review_queue(&conn, "d1", 100, 20).unwrap();
        let after: i64 = conn
            .query_row("SELECT due_at FROM review_items WHERE id='r1'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(before, after);
    }

    #[test]
    fn question_preferences_merge_active_domains_for_member_entities() {
        let conn = memory_db();
        seed(&conn);
        let e1 = question_preferences_for_entity(&conn, "e1").unwrap();
        assert_eq!(e1.focus, vec!["边界条件"]);
        assert_eq!(e1.avoid, vec!["推导细节"]);

        // e2 同时属于 d1（钉选）与 d2（书成员）：去重后按领域更新时间合并。
        let e2 = question_preferences_for_entity(&conn, "e2").unwrap();
        assert_eq!(e2.focus, vec!["适用前提", "边界条件"]);
        assert_eq!(e2.avoid, vec!["人名", "推导细节"]);
    }

    #[test]
    fn question_preferences_skip_excluded_unknown_and_archived() {
        let conn = memory_db();
        seed(&conn);
        // e5 在 d1 里被排除，d2 不含 b1，d3 已归档。
        let excluded = question_preferences_for_entity(&conn, "e5").unwrap();
        assert!(excluded.focus.is_empty() && excluded.avoid.is_empty());
        // e6 没有任何来源，也不属于任何领域。
        let unknown = question_preferences_for_entity(&conn, "e6").unwrap();
        assert!(unknown.focus.is_empty() && unknown.avoid.is_empty());
        // 归档领域的规则不参与合并。
        assert!(!question_preferences_for_entity(&conn, "e1")
            .unwrap()
            .focus
            .iter()
            .any(|item| item == "不该出现"));
    }

    #[test]
    fn question_preferences_ignore_broken_rules_json() {
        let conn = memory_db();
        seed(&conn);
        conn.execute(
            "UPDATE domains SET rules_json = 'not-json' WHERE id = 'd1'",
            [],
        )
        .unwrap();
        let e1 = question_preferences_for_entity(&conn, "e1").unwrap();
        assert!(e1.focus.is_empty() && e1.avoid.is_empty());
    }
}

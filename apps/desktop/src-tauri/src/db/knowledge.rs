use super::schema::with_transaction;
use super::time::now_millis;
use super::wiki::{ensure_book_exists, write_wiki_page, NewWikiPage};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewEntityRecord {
    pub id: String,
    pub canonical_name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub description: Option<String>,
    pub aliases: Vec<String>,
    pub book_id: String,
    pub first_cfi: Option<String>,
    /// 非空表示该实体是合并记录，指向归并后的实体。
    pub merged_into: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewRelationRecord {
    pub id: String,
    pub src_entity_id: String,
    pub dst_entity_id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub weight: f64,
    pub provenance_cfis: Vec<String>,
    pub version: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewConceptCard {
    pub id: String,
    pub entity_id: String,
    pub book_id: String,
    pub definition: String,
    pub points: Vec<String>,
    pub source_cfis: Vec<String>,
    pub version: i64,
}

const ENTITY_TYPES: [&str; 4] = ["concept", "person", "term", "theory"];

pub fn upsert_entities(conn: &Connection, entities: &[NewEntityRecord]) -> Result<usize, String> {
    with_transaction(conn, |tx| write_entities(tx, entities))
}

/// 发布事务内的实体写入：不开子事务，由调用方统一提交。
pub fn write_entities(conn: &Connection, entities: &[NewEntityRecord]) -> Result<usize, String> {
    if entities.is_empty() {
        return Ok(0);
    }
    let now = now_millis();
    for entity in entities {
        if entity.id.trim().is_empty() || entity.canonical_name.trim().is_empty() {
            return Err("实体 id 与名称不能为空".to_string());
        }
        if !ENTITY_TYPES.contains(&entity.kind.as_str()) {
            return Err(format!("未知实体类型：{}", entity.kind));
        }
        if entity.merged_into.as_deref() == Some(entity.id.as_str()) {
            return Err("实体不能合并到自身".to_string());
        }
        let aliases = serde_json::to_string(&entity.aliases)
            .map_err(|error| format!("序列化别名失败：{error}"))?;
        conn.execute(
            "INSERT INTO entities
                (id, canonical_name, type, description, aliases_json, merged_into,
                 created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
             ON CONFLICT(id) DO UPDATE SET
                canonical_name = excluded.canonical_name,
                type = excluded.type,
                description = excluded.description,
                aliases_json = excluded.aliases_json,
                merged_into = excluded.merged_into,
                updated_at = excluded.updated_at",
            params![
                entity.id,
                entity.canonical_name.trim(),
                entity.kind,
                entity.description,
                aliases,
                entity.merged_into,
                now
            ],
        )
        .map_err(|error| format!("写入实体失败：{error}"))?;
        conn.execute(
            "INSERT INTO entity_sources (entity_id, book_id, first_cfi)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(entity_id, book_id) DO UPDATE SET
                first_cfi = COALESCE(entity_sources.first_cfi, excluded.first_cfi)",
            params![entity.id, entity.book_id, entity.first_cfi],
        )
        .map_err(|error| format!("写入实体来源失败：{error}"))?;
    }
    Ok(entities.len())
}

pub fn upsert_relations(
    conn: &Connection,
    relations: &[NewRelationRecord],
) -> Result<usize, String> {
    with_transaction(conn, |tx| write_relations(tx, relations))
}

/// 发布事务内的关系写入：不开子事务，由调用方统一提交。
pub fn write_relations(
    conn: &Connection,
    relations: &[NewRelationRecord],
) -> Result<usize, String> {
    if relations.is_empty() {
        return Ok(0);
    }
    let now = now_millis();
    for relation in relations {
        if relation.kind.trim().is_empty() {
            return Err("关系类型不能为空".to_string());
        }
        if relation.src_entity_id == relation.dst_entity_id {
            return Err("关系端点不能相同".to_string());
        }
        let provenance: Vec<&str> = relation
            .provenance_cfis
            .iter()
            .map(|cfi| cfi.trim())
            .filter(|cfi| !cfi.is_empty())
            .collect();
        if provenance.is_empty() {
            return Err("关系缺少溯源，不得入库".to_string());
        }
        if !relation.weight.is_finite() || relation.weight <= 0.0 {
            return Err("关系权重必须为正数".to_string());
        }
        if relation.version < 1 {
            return Err("关系版本必须大于 0".to_string());
        }
        let provenance_json = serde_json::to_string(&provenance)
            .map_err(|error| format!("序列化关系溯源失败：{error}"))?;
        conn.execute(
            "INSERT INTO relations
                (id, src_entity_id, dst_entity_id, type, weight, provenance_json,
                 version, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(src_entity_id, dst_entity_id, type) DO UPDATE SET
                weight = MAX(relations.weight, excluded.weight),
                provenance_json = excluded.provenance_json,
                version = excluded.version",
            params![
                relation.id,
                relation.src_entity_id,
                relation.dst_entity_id,
                relation.kind,
                relation.weight,
                provenance_json,
                relation.version,
                now
            ],
        )
        .map_err(|error| format!("写入关系失败：{error}"))?;
    }
    Ok(relations.len())
}

pub fn upsert_concept_cards(conn: &Connection, cards: &[NewConceptCard]) -> Result<usize, String> {
    with_transaction(conn, |tx| write_concept_cards(tx, cards))
}

/// 发布事务内的概念卡写入：不开子事务，由调用方统一提交。
pub fn write_concept_cards(conn: &Connection, cards: &[NewConceptCard]) -> Result<usize, String> {
    if cards.is_empty() {
        return Ok(0);
    }
    let now = now_millis();
    for card in cards {
        if card.definition.trim().is_empty() {
            return Err("概念定义不能为空".to_string());
        }
        let source_cfis: Vec<&str> = card
            .source_cfis
            .iter()
            .map(|cfi| cfi.trim())
            .filter(|cfi| !cfi.is_empty())
            .collect();
        if source_cfis.is_empty() {
            return Err("概念卡缺少溯源，不得入库".to_string());
        }
        if card.version < 1 {
            return Err("概念卡版本必须大于 0".to_string());
        }
        let points = serde_json::to_string(&card.points)
            .map_err(|error| format!("序列化概念要点失败：{error}"))?;
        let source_json = serde_json::to_string(&source_cfis)
            .map_err(|error| format!("序列化概念溯源失败：{error}"))?;
        conn.execute(
            "INSERT INTO concept_cards
                (id, entity_id, book_id, definition, points_json, source_cfis_json,
                 version, stale, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?8)
             ON CONFLICT(entity_id, book_id, version) DO UPDATE SET
                definition = excluded.definition,
                points_json = excluded.points_json,
                source_cfis_json = excluded.source_cfis_json,
                stale = 0,
                updated_at = excluded.updated_at",
            params![
                card.id,
                card.entity_id,
                card.book_id,
                card.definition,
                points,
                source_json,
                card.version,
                now
            ],
        )
        .map_err(|error| format!("写入概念卡失败：{error}"))?;
    }
    Ok(cards.len())
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompilePublishInput {
    pub book_id: String,
    pub job_id: String,
    pub version: i64,
    pub depth: String,
    pub entities: Vec<NewEntityRecord>,
    pub concept_cards: Vec<NewConceptCard>,
    pub relations: Vec<NewRelationRecord>,
    pub wiki_pages: Vec<NewWikiPage>,
    pub counts: serde_json::Value,
}

/// 单章产物按任务落库；hash 不匹配视为过期，续跑会重新抽取。
pub fn compile_unit_read(
    conn: &Connection,
    run_id: &str,
    unit_id: &str,
    unit_hash: &str,
) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT artifact_json FROM compile_units
         WHERE run_id = ?1 AND unit_id = ?2 AND unit_hash = ?3
           AND status = 'done' AND artifact_json IS NOT NULL",
        params![run_id, unit_id, unit_hash],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| format!("读取编译单元失败：{error}"))
}

pub fn compile_unit_write(
    conn: &Connection,
    run_id: &str,
    unit_id: &str,
    book_id: &str,
    unit_hash: &str,
    artifact_json: &str,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO compile_units
            (run_id, unit_id, book_id, unit_hash, status, artifact_json,
             attempts, error, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'done', ?5, 1, NULL, ?6)
         ON CONFLICT(run_id, unit_id) DO UPDATE SET
            book_id = excluded.book_id,
            unit_hash = excluded.unit_hash,
            status = 'done',
            artifact_json = excluded.artifact_json,
            attempts = compile_units.attempts + 1,
            error = NULL,
            updated_at = excluded.updated_at",
        params![
            run_id,
            unit_id,
            book_id,
            unit_hash,
            artifact_json,
            now_millis()
        ],
    )
    .map_err(|error| format!("写入编译单元失败：{error}"))?;
    Ok(())
}

pub fn compile_unit_clear(conn: &Connection, run_id: &str) -> Result<usize, String> {
    conn.execute(
        "DELETE FROM compile_units WHERE run_id = ?1",
        params![run_id],
    )
    .map_err(|error| format!("清理编译单元失败：{error}"))
}

/// 发布在一个事务里写实体、概念卡、关系、wiki 页与版本行，并切换书籍当前版本；
/// 返回需要重建 FTS 索引的页 id，索引在事务提交后做。
pub fn compile_publish(
    conn: &Connection,
    input: &CompilePublishInput,
) -> Result<Vec<String>, String> {
    ensure_book_exists(conn, &input.book_id)?;
    if input.version < 1 {
        return Err("编译版本必须大于 0".to_string());
    }
    if input.depth.trim().is_empty() {
        return Err("编译深度不能为空".to_string());
    }
    let counts = serde_json::to_string(&input.counts)
        .map_err(|error| format!("序列化编译统计失败：{error}"))?;
    with_transaction(conn, |tx| {
        write_entities(tx, &input.entities)?;
        write_concept_cards(tx, &input.concept_cards)?;
        write_relations(tx, &input.relations)?;
        let mut page_ids = Vec::with_capacity(input.wiki_pages.len());
        for page in &input.wiki_pages {
            if page.book_id != input.book_id {
                return Err("wiki 页与发布书籍不一致".to_string());
            }
            page_ids.push(write_wiki_page(tx, page)?.id);
        }
        let now = now_millis();
        tx.execute(
            "UPDATE compile_versions SET status = 'superseded'
             WHERE book_id = ?1 AND status = 'published'",
            params![input.book_id],
        )
        .map_err(|error| format!("归档旧编译版本失败：{error}"))?;
        tx.execute(
            "INSERT INTO compile_versions
                (id, book_id, version, job_id, depth, status, counts_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'published', ?6, ?7)
             ON CONFLICT(book_id, version) DO UPDATE SET
                job_id = excluded.job_id,
                depth = excluded.depth,
                status = 'published',
                counts_json = excluded.counts_json,
                created_at = excluded.created_at",
            params![
                format!("{}@{}", input.book_id, input.version),
                input.book_id,
                input.version,
                input.job_id,
                input.depth,
                counts,
                now
            ],
        )
        .map_err(|error| format!("写入编译版本失败：{error}"))?;
        let updated = tx
            .execute(
                "UPDATE books SET active_compile_version = ?1 WHERE id = ?2",
                params![input.version, input.book_id],
            )
            .map_err(|error| format!("切换编译版本失败：{error}"))?;
        if updated != 1 {
            return Err("书籍不存在".to_string());
        }
        Ok(page_ids)
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConceptCard {
    pub id: String,
    pub entity_id: String,
    pub book_id: String,
    pub definition: String,
    pub points: Vec<String>,
    pub source_cfis: Vec<String>,
    pub version: i64,
    pub stale: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

pub fn list_concept_cards(conn: &Connection, book_id: &str) -> Result<Vec<ConceptCard>, String> {
    let mut statement = conn
        .prepare(
            "SELECT id, entity_id, book_id, definition, points_json, source_cfis_json,
                    version, stale, created_at, updated_at
             FROM concept_cards WHERE book_id = ?1 ORDER BY entity_id, version",
        )
        .map_err(|error| format!("准备读取概念卡失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], |row| {
            let points: String = row.get(4)?;
            let source: String = row.get(5)?;
            Ok(ConceptCard {
                id: row.get(0)?,
                entity_id: row.get(1)?,
                book_id: row.get(2)?,
                definition: row.get(3)?,
                points: serde_json::from_str(&points).unwrap_or_default(),
                source_cfis: serde_json::from_str(&source).unwrap_or_default(),
                version: row.get(6)?,
                stale: row.get::<_, i64>(7)? != 0,
                created_at: row.get(8)?,
                updated_at: row.get(9)?,
            })
        })
        .map_err(|error| format!("读取概念卡失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取概念卡失败：{error}"))
}

/// 当前书涉及的实体在其他书中的最新概念卡，按实体与书名排序，供跨书对照。
pub fn list_cross_book_concept_cards(
    conn: &Connection,
    book_id: &str,
) -> Result<Vec<CrossBookConceptCard>, String> {
    let mut statement = conn
        .prepare(
            "SELECT c.id, c.entity_id, e.canonical_name, c.book_id, b.title,
                    c.definition, c.points_json, c.source_cfis_json, c.version
             FROM concept_cards c
             JOIN entities e ON e.id = c.entity_id
             JOIN active_books b ON b.id = c.book_id
             WHERE c.book_id <> ?1
               AND e.merged_into IS NULL
               AND c.entity_id IN (SELECT s.entity_id FROM entity_sources s WHERE s.book_id = ?1)
               AND c.version = (
                   SELECT MAX(c2.version) FROM concept_cards c2
                   WHERE c2.entity_id = c.entity_id AND c2.book_id = c.book_id
               )
             ORDER BY e.canonical_name, b.title",
        )
        .map_err(|error| format!("准备读取跨书概念卡失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], |row| {
            let points: String = row.get(6)?;
            let source: String = row.get(7)?;
            Ok(CrossBookConceptCard {
                id: row.get(0)?,
                entity_id: row.get(1)?,
                entity_name: row.get(2)?,
                book_id: row.get(3)?,
                book_title: row.get(4)?,
                definition: row.get(5)?,
                points: serde_json::from_str(&points).unwrap_or_default(),
                source_cfis: serde_json::from_str(&source).unwrap_or_default(),
                version: row.get(8)?,
            })
        })
        .map_err(|error| format!("读取跨书概念卡失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取跨书概念卡失败：{error}"))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrossBookConceptCard {
    pub id: String,
    pub entity_id: String,
    pub entity_name: String,
    pub book_id: String,
    pub book_title: String,
    pub definition: String,
    pub points: Vec<String>,
    pub source_cfis: Vec<String>,
    pub version: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntitySummary {
    pub id: String,
    pub canonical_name: String,
    #[serde(rename = "type")]
    pub kind: String,
}

pub fn list_entities(conn: &Connection, book_id: &str) -> Result<Vec<EntitySummary>, String> {
    let mut statement = conn
        .prepare(
            "SELECT e.id, e.canonical_name, e.type FROM entities e
             JOIN entity_sources s ON s.entity_id = e.id
             WHERE s.book_id = ?1 AND e.merged_into IS NULL
             ORDER BY e.canonical_name",
        )
        .map_err(|error| format!("准备读取实体失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], |row| {
            Ok(EntitySummary {
                id: row.get(0)?,
                canonical_name: row.get(1)?,
                kind: row.get(2)?,
            })
        })
        .map_err(|error| format!("读取实体失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取实体失败：{error}"))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergedEntitySummary {
    pub id: String,
    pub canonical_name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub merged_into: String,
    pub merged_into_name: String,
}

pub fn list_merged_entities(
    conn: &Connection,
    book_id: &str,
) -> Result<Vec<MergedEntitySummary>, String> {
    let mut statement = conn
        .prepare(
            "SELECT e.id, e.canonical_name, e.type, e.merged_into, t.canonical_name
             FROM entities e
             JOIN entities t ON t.id = e.merged_into
             JOIN entity_sources s ON s.entity_id = e.id
             WHERE s.book_id = ?1 AND e.merged_into IS NOT NULL
             ORDER BY t.canonical_name, e.canonical_name",
        )
        .map_err(|error| format!("准备读取合并记录失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], |row| {
            Ok(MergedEntitySummary {
                id: row.get(0)?,
                canonical_name: row.get(1)?,
                kind: row.get(2)?,
                merged_into: row.get(3)?,
                merged_into_name: row.get(4)?,
            })
        })
        .map_err(|error| format!("读取合并记录失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取合并记录失败：{error}"))
}

fn alias_key(value: &str) -> String {
    value.trim().to_lowercase()
}

/// 撤销一次实体合并：恢复实体、来源与别名，并保证原实体仍有概念卡可打开。
pub fn undo_entity_merge(conn: &Connection, book_id: &str, id: &str) -> Result<bool, String> {
    let transaction = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启撤销合并事务失败：{error}"))?;
    let target: Option<(String, String, String)> = transaction
        .query_row(
            "SELECT e.merged_into, e.canonical_name, e.aliases_json
             FROM entities e
             JOIN entity_sources s ON s.entity_id = e.id
             WHERE e.id = ?1 AND s.book_id = ?2 AND e.merged_into IS NOT NULL",
            params![id, book_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|error| format!("读取待撤销实体失败：{error}"))?;
    let Some((winner_id, name, aliases_json)) = target else {
        return Ok(false);
    };
    let removed: Vec<String> = serde_json::from_str::<Vec<String>>(&aliases_json)
        .unwrap_or_default()
        .into_iter()
        .map(|value| alias_key(&value))
        .collect();
    let winner_aliases: String = transaction
        .query_row(
            "SELECT aliases_json FROM entities WHERE id = ?1",
            params![winner_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("读取合并目标失败：{error}"))?;
    let kept: Vec<String> = serde_json::from_str::<Vec<String>>(&winner_aliases)
        .unwrap_or_default()
        .into_iter()
        .filter(|alias| {
            let key = alias_key(alias);
            key != alias_key(&name) && !removed.contains(&key)
        })
        .collect();
    let kept_json =
        serde_json::to_string(&kept).map_err(|error| format!("序列化别名失败：{error}"))?;
    let now = now_millis();
    transaction
        .execute(
            "UPDATE entities SET aliases_json = ?1, updated_at = ?2 WHERE id = ?3",
            params![kept_json, now, winner_id],
        )
        .map_err(|error| format!("更新合并目标失败：{error}"))?;
    transaction
        .execute(
            "UPDATE entities SET merged_into = NULL, updated_at = ?1 WHERE id = ?2",
            params![now, id],
        )
        .map_err(|error| format!("撤销合并失败：{error}"))?;

    let has_card: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM concept_cards WHERE entity_id = ?1 AND book_id = ?2)",
            params![id, book_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("检查概念卡失败：{error}"))?;
    if !has_card {
        let card: Option<(String, String, String)> = transaction
            .query_row(
                "SELECT definition, points_json, source_cfis_json
                 FROM concept_cards WHERE entity_id = ?1 AND book_id = ?2
                 ORDER BY version DESC LIMIT 1",
                params![winner_id, book_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(|error| format!("读取合并目标概念卡失败：{error}"))?;
        if let Some((definition, points, sources)) = card {
            transaction
                .execute(
                    "INSERT INTO concept_cards
                        (id, entity_id, book_id, definition, points_json, source_cfis_json,
                         version, stale, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 0, ?7, ?7)",
                    params![
                        format!("{id}@1"),
                        id,
                        book_id,
                        definition,
                        points,
                        sources,
                        now
                    ],
                )
                .map_err(|error| format!("恢复概念卡失败：{error}"))?;
        }
    }
    transaction
        .commit()
        .map_err(|error| format!("提交撤销合并事务失败：{error}"))?;
    Ok(true)
}

// ---------------------------------------------------------------------------
// 助手会话：四个入口共用同一份树形历史，正文只存 JSON 快照。
// ---------------------------------------------------------------------------

#[cfg(test)]
#[path = "tests/knowledge.rs"]
mod tests;

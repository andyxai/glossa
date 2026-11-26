/**
 * 章节知识骨架记录的读写（技术方案 §4.6）。
 *
 * 记录是骨架唯一事实源：正文变了记录变 stale，图谱/检索/出题再从记录派生。
 * 本模块只负责落库与取回；抽取（L0/L1）在 packages/knowledge 里完成。
 */
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const RECORD_SCHEMA_VERSION: i64 = 1;

const STATUSES: [&str; 5] = ["uncompiled", "partial", "complete", "skipped", "stale"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordEntityLink {
    pub entity_id: String,
    pub role: String,
    pub weight: f64,
    pub first_cfi: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordRelationLink {
    pub src_entity_id: String,
    pub dst_entity_id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub weight: f64,
    /// authored=作者 Related 条目；body=L1 正文边；manual=人工。
    pub origin: Option<String>,
    pub provenance_cfis: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewChapterRecord {
    pub id: String,
    pub book_id: String,
    pub chapter_id: String,
    pub record_version: i64,
    pub schema_version: i64,
    pub status: String,
    pub source_hash: String,
    pub extract_version: String,
    pub prompt_version: String,
    pub model: Option<String>,
    pub thesis: Option<String>,
    pub thesis_cfi: Option<String>,
    pub structure: Value,
    pub key_points: Value,
    #[serde(default)]
    pub concepts: Value,
    pub layers: Value,
    pub coverage: Value,
    pub content_hash: String,
    pub compiled_at: i64,
    #[serde(default)]
    pub entities: Vec<RecordEntityLink>,
    #[serde(default)]
    pub relations: Vec<RecordRelationLink>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterRecord {
    pub id: String,
    pub book_id: String,
    pub chapter_id: String,
    pub record_version: i64,
    pub schema_version: i64,
    pub status: String,
    pub source_hash: String,
    pub extract_version: String,
    pub prompt_version: String,
    pub model: Option<String>,
    pub thesis: Option<String>,
    pub thesis_cfi: Option<String>,
    pub structure: Value,
    pub key_points: Value,
    pub layers: Value,
    pub coverage: Value,
    pub content_hash: String,
    pub compiled_at: i64,
    pub updated_at: i64,
    /// 章节-实体归属，来自 `chapter_record_entities`；读侧按记录 id 填充。
    pub entities: Vec<RecordEntityLink>,
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|item| item.as_millis() as i64)
        .unwrap_or(0)
}

fn to_json(value: &Value) -> Result<String, String> {
    serde_json::to_string(value).map_err(|error| format!("序列化骨架字段失败：{error}"))
}

fn parse_json(raw: String) -> Value {
    serde_json::from_str(&raw).unwrap_or(Value::Null)
}

fn validate(conn: &Connection, record: &NewChapterRecord) -> Result<(), String> {
    if !STATUSES.contains(&record.status.as_str()) {
        return Err(format!("骨架状态不合法：{}", record.status));
    }
    if record.record_version < 1 {
        return Err("骨架版本必须大于 0".to_string());
    }
    if record.schema_version < RECORD_SCHEMA_VERSION {
        return Err("骨架 schema 版本必须大于 0".to_string());
    }
    let owned = conn
        .query_row(
            "SELECT 1 FROM chapters WHERE id = ?1 AND book_id = ?2",
            params![record.chapter_id, record.book_id],
            |_| Ok(()),
        )
        .optional()
        .map_err(|error| format!("读取章节失败：{error}"))?
        .is_some();
    if !owned {
        return Err("章节不属于该书籍".to_string());
    }
    for relation in &record.relations {
        if relation.src_entity_id.trim().is_empty() || relation.dst_entity_id.trim().is_empty() {
            return Err("记录关系端点不能为空".to_string());
        }
        if relation.src_entity_id == relation.dst_entity_id {
            return Err("记录关系端点不能相同".to_string());
        }
        if relation.kind.trim().is_empty() {
            return Err("记录关系类型不能为空".to_string());
        }
        if !relation.weight.is_finite() || relation.weight <= 0.0 {
            return Err("记录关系权重必须为正数".to_string());
        }
        if relation
            .provenance_cfis
            .iter()
            .all(|cfi| cfi.trim().is_empty())
        {
            return Err("记录关系缺少溯源".to_string());
        }
        if let Some(origin) = relation.origin.as_deref() {
            if !["authored", "body", "manual"].contains(&origin) {
                return Err(format!("记录关系来源不合法：{origin}"));
            }
        }
    }
    Ok(())
}

/// 骨架检索行：只放论点/要点/概念名，原文仍走 chunks。
fn fts_row(record: &NewChapterRecord) -> (String, String, String) {
    let thesis = record.thesis.clone().unwrap_or_default();
    let key_points = record
        .key_points
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default();
    let concepts = record
        .concepts
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("name").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default();
    // 与 wiki_fts 一致：中文逐字切分后再入 fts5，否则 unicode61 把整串当一个 token。
    (
        crate::db::index_text(&thesis),
        crate::db::index_text(&key_points),
        crate::db::index_text(&concepts),
    )
}

pub fn upsert_chapter_record(
    conn: &Connection,
    record: &NewChapterRecord,
) -> Result<ChapterRecord, String> {
    validate(conn, record)?;
    let structure = to_json(&record.structure)?;
    let key_points = to_json(&record.key_points)?;
    let layers = to_json(&record.layers)?;
    let coverage = to_json(&record.coverage)?;
    let now = now_millis();
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启骨架事务失败：{error}"))?;
    tx.execute(
        "INSERT INTO chapter_records
            (id, book_id, chapter_id, record_version, schema_version, status,
             source_hash, extract_version, prompt_version, model, thesis, thesis_cfi,
             structure_json, key_points_json, layers_json, coverage_json, content_hash,
             compiled_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12,
                 ?13, ?14, ?15, ?16, ?17, ?18, ?19)
         ON CONFLICT(chapter_id, record_version) DO UPDATE SET
            status = excluded.status,
            source_hash = excluded.source_hash,
            extract_version = excluded.extract_version,
            prompt_version = excluded.prompt_version,
            model = excluded.model,
            thesis = excluded.thesis,
            thesis_cfi = excluded.thesis_cfi,
            structure_json = excluded.structure_json,
            key_points_json = excluded.key_points_json,
            layers_json = excluded.layers_json,
            coverage_json = excluded.coverage_json,
            content_hash = excluded.content_hash,
            compiled_at = excluded.compiled_at,
            updated_at = excluded.updated_at",
        params![
            record.id,
            record.book_id,
            record.chapter_id,
            record.record_version,
            record.schema_version,
            record.status,
            record.source_hash,
            record.extract_version,
            record.prompt_version,
            record.model,
            record.thesis,
            record.thesis_cfi,
            structure,
            key_points,
            layers,
            coverage,
            record.content_hash,
            record.compiled_at,
            now,
        ],
    )
    .map_err(|error| format!("写入骨架记录失败：{error}"))?;

    tx.execute(
        "DELETE FROM chapter_record_entities WHERE record_id = ?1",
        params![record.id],
    )
    .map_err(|error| format!("清理骨架实体关联失败：{error}"))?;
    for link in &record.entities {
        tx.execute(
            "INSERT OR REPLACE INTO chapter_record_entities
                (record_id, entity_id, role, weight, first_cfi)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                record.id,
                link.entity_id,
                link.role,
                link.weight,
                link.first_cfi
            ],
        )
        .map_err(|error| format!("写入骨架实体关联失败：{error}"))?;
    }

    tx.execute(
        "DELETE FROM chapter_record_relations WHERE record_id = ?1",
        params![record.id],
    )
    .map_err(|error| format!("清理记录关系失败：{error}"))?;
    for relation in &record.relations {
        let provenance: Vec<&str> = relation
            .provenance_cfis
            .iter()
            .map(|cfi| cfi.trim())
            .filter(|cfi| !cfi.is_empty())
            .collect();
        let provenance_json = serde_json::to_string(&provenance)
            .map_err(|error| format!("序列化记录关系溯源失败：{error}"))?;
        tx.execute(
            "INSERT OR REPLACE INTO chapter_record_relations
                (record_id, book_id, chapter_id, src_entity_id, dst_entity_id,
                 type, weight, origin, provenance_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                record.id,
                record.book_id,
                record.chapter_id,
                relation.src_entity_id,
                relation.dst_entity_id,
                relation.kind.trim(),
                relation.weight,
                relation.origin.as_deref().unwrap_or("authored"),
                provenance_json
            ],
        )
        .map_err(|error| format!("写入记录关系失败：{error}"))?;
    }

    let (thesis, points, concepts) = fts_row(record);
    tx.execute(
        "DELETE FROM chapter_record_fts WHERE chapter_id = ?1",
        params![record.chapter_id],
    )
    .map_err(|error| format!("清理骨架检索行失败：{error}"))?;
    tx.execute(
        "INSERT INTO chapter_record_fts (chapter_id, thesis, key_points, concepts)
         VALUES (?1, ?2, ?3, ?4)",
        params![record.chapter_id, thesis, points, concepts],
    )
    .map_err(|error| format!("写入骨架检索行失败：{error}"))?;

    tx.commit()
        .map_err(|error| format!("提交骨架事务失败：{error}"))?;
    get_chapter_record(conn, &record.chapter_id)?
        .ok_or_else(|| "骨架记录写入后读取失败".to_string())
}

fn read_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ChapterRecord> {
    Ok(ChapterRecord {
        id: row.get(0)?,
        book_id: row.get(1)?,
        chapter_id: row.get(2)?,
        record_version: row.get(3)?,
        schema_version: row.get(4)?,
        status: row.get(5)?,
        source_hash: row.get(6)?,
        extract_version: row.get(7)?,
        prompt_version: row.get(8)?,
        model: row.get(9)?,
        thesis: row.get(10)?,
        thesis_cfi: row.get(11)?,
        structure: parse_json(row.get(12)?),
        key_points: parse_json(row.get(13)?),
        layers: parse_json(row.get(14)?),
        coverage: parse_json(row.get(15)?),
        content_hash: row.get(16)?,
        compiled_at: row.get(17)?,
        updated_at: row.get(18)?,
        entities: Vec::new(),
    })
}

fn entities_of(conn: &Connection, record_id: &str) -> Result<Vec<RecordEntityLink>, String> {
    let mut statement = conn
        .prepare(
            "SELECT entity_id, role, weight, first_cfi FROM chapter_record_entities
             WHERE record_id = ?1 ORDER BY role, entity_id",
        )
        .map_err(|error| format!("准备骨架实体查询失败：{error}"))?;
    let rows = statement
        .query_map(params![record_id], |row| {
            Ok(RecordEntityLink {
                entity_id: row.get(0)?,
                role: row.get(1)?,
                weight: row.get(2)?,
                first_cfi: row.get(3)?,
            })
        })
        .map_err(|error| format!("查询骨架实体失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取骨架实体失败：{error}"))
}

/// 一批记录的最新版本实体归属，按 record_id 分组，避免逐行查询。
fn entities_by_record(
    conn: &Connection,
    book_id: &str,
) -> Result<std::collections::HashMap<String, Vec<RecordEntityLink>>, String> {
    let mut statement = conn
        .prepare(
            "SELECT e.record_id, e.entity_id, e.role, e.weight, e.first_cfi
             FROM chapter_record_entities e
             JOIN chapter_records r ON r.id = e.record_id
             WHERE r.book_id = ?1
               AND r.record_version = (
                    SELECT MAX(record_version) FROM chapter_records
                    WHERE chapter_id = r.chapter_id)
             ORDER BY e.record_id, e.role, e.entity_id",
        )
        .map_err(|error| format!("准备骨架实体查询失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                RecordEntityLink {
                    entity_id: row.get(1)?,
                    role: row.get(2)?,
                    weight: row.get(3)?,
                    first_cfi: row.get(4)?,
                },
            ))
        })
        .map_err(|error| format!("查询骨架实体失败：{error}"))?;
    let mut grouped: std::collections::HashMap<String, Vec<RecordEntityLink>> =
        std::collections::HashMap::new();
    for item in rows {
        let (record_id, link) = item.map_err(|error| format!("读取骨架实体失败：{error}"))?;
        grouped.entry(record_id).or_default().push(link);
    }
    Ok(grouped)
}

const SELECT_COLUMNS: &str = "id, book_id, chapter_id, record_version, schema_version, status,
     source_hash, extract_version, prompt_version, model, thesis, thesis_cfi,
     structure_json, key_points_json, layers_json, coverage_json, content_hash,
     compiled_at, updated_at";

pub fn get_chapter_record(
    conn: &Connection,
    chapter_id: &str,
) -> Result<Option<ChapterRecord>, String> {
    let sql = format!(
        "SELECT {SELECT_COLUMNS} FROM chapter_records
         WHERE chapter_id = ?1 ORDER BY record_version DESC LIMIT 1"
    );
    let found = conn
        .query_row(&sql, params![chapter_id], read_row)
        .optional()
        .map_err(|error| format!("读取骨架记录失败：{error}"))?;
    match found {
        Some(mut record) => {
            record.entities = entities_of(conn, &record.id)?;
            Ok(Some(record))
        }
        None => Ok(None),
    }
}

pub fn list_chapter_records(
    conn: &Connection,
    book_id: &str,
) -> Result<Vec<ChapterRecord>, String> {
    let sql = format!(
        "SELECT {SELECT_COLUMNS} FROM chapter_records r
         WHERE book_id = ?1
           AND record_version = (
                SELECT MAX(record_version) FROM chapter_records
                WHERE chapter_id = r.chapter_id)
         ORDER BY chapter_id"
    );
    let mut statement = conn
        .prepare(&sql)
        .map_err(|error| format!("准备骨架查询失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], read_row)
        .map_err(|error| format!("查询骨架记录失败：{error}"))?;
    let mut records = rows
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取骨架记录失败：{error}"))?;
    let mut grouped = entities_by_record(conn, book_id)?;
    for record in &mut records {
        record.entities = grouped.remove(&record.id).unwrap_or_default();
    }
    Ok(records)
}

/// 正文变更后把本章所有版本标记 stale；重建写入新版本时自然恢复。
pub fn mark_chapter_records_stale(conn: &Connection, chapter_id: &str) -> Result<usize, String> {
    conn.execute(
        "UPDATE chapter_records SET status = 'stale', updated_at = ?2
         WHERE chapter_id = ?1 AND status <> 'stale'",
        params![chapter_id, now_millis()],
    )
    .map_err(|error| format!("标记骨架过期失败：{error}"))
}

const RECORD_FTS_STATE_KEY: &str = "chapter_record_fts";
/// 2 = 逐字切分（S4 起检索用 `index_query` 短语匹配；1 是原样入库，中文不可召回）。
const RECORD_FTS_VERSION: i64 = 2;

/// 把存量骨架行按当前切分方式重写一遍，由 `db::migrate` 在启动时调用。
/// 概念名不在 `chapter_records` 列里（只随草稿进索引），重建时暂时留空，
/// 下次编译写记录时恢复；论点与要点足以支撑勾住章节。
pub fn ensure_record_fts(conn: &Connection) -> Result<usize, String> {
    let table_exists = conn
        .prepare("SELECT 1 FROM chapter_record_fts LIMIT 0")
        .is_ok();
    if !table_exists {
        return Ok(0);
    }
    let current: Option<i64> = conn
        .query_row(
            "SELECT version FROM knowledge_index_state WHERE key = ?1",
            params![RECORD_FTS_STATE_KEY],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("读取骨架索引状态失败：{error}"))?;
    if current == Some(RECORD_FTS_VERSION) {
        return Ok(0);
    }

    let rows: Vec<(String, Option<String>, String)> = {
        let mut statement = conn
            .prepare(
                "SELECT r.chapter_id, r.thesis, r.key_points_json
                 FROM chapter_records r
                 WHERE r.record_version = (
                    SELECT MAX(record_version) FROM chapter_records
                    WHERE chapter_id = r.chapter_id)",
            )
            .map_err(|error| format!("准备骨架索引重建失败：{error}"))?;
        let mapped = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .map_err(|error| format!("查询骨架记录失败：{error}"))?;
        mapped
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("读取骨架记录失败：{error}"))?
    };

    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启骨架索引事务失败：{error}"))?;
    tx.execute("DELETE FROM chapter_record_fts", [])
        .map_err(|error| format!("清理骨架索引失败：{error}"))?;
    for (chapter_id, thesis, key_points_json) in &rows {
        let points = serde_json::from_str::<Value>(key_points_json)
            .ok()
            .and_then(|value| {
                value.as_array().map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.get("text").and_then(Value::as_str))
                        .collect::<Vec<_>>()
                        .join("\n")
                })
            })
            .unwrap_or_default();
        tx.execute(
            "INSERT INTO chapter_record_fts (chapter_id, thesis, key_points, concepts)
             VALUES (?1, ?2, ?3, '')",
            params![
                chapter_id,
                crate::db::index_text(thesis.as_deref().unwrap_or("")),
                crate::db::index_text(&points)
            ],
        )
        .map_err(|error| format!("重建骨架索引失败：{error}"))?;
    }
    tx.execute(
        "INSERT INTO knowledge_index_state (key, version, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET
            version = excluded.version,
            updated_at = excluded.updated_at",
        params![RECORD_FTS_STATE_KEY, RECORD_FTS_VERSION, now_millis()],
    )
    .map_err(|error| format!("写入骨架索引状态失败：{error}"))?;
    tx.commit()
        .map_err(|error| format!("提交骨架索引事务失败：{error}"))?;
    Ok(rows.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&conn).unwrap();
        conn.execute(
            "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
             VALUES ('b1', '书', 'epub', 'h1', 'a.epub', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO chapters (id, book_id, idx, extract_version, created_at)
             VALUES ('c1', 'b1', 1, 1, 1)",
            [],
        )
        .unwrap();
        conn
    }

    fn record() -> NewChapterRecord {
        NewChapterRecord {
            id: "c1@1".into(),
            book_id: "b1".into(),
            chapter_id: "c1".into(),
            record_version: 1,
            schema_version: RECORD_SCHEMA_VERSION,
            status: "partial".into(),
            source_hash: "src1".into(),
            extract_version: "l0.1".into(),
            prompt_version: "l0".into(),
            model: None,
            thesis: Some("论点".into()),
            thesis_cfi: None,
            structure: json!([{"level": 2, "title": "小节", "offset": 10}]),
            key_points: json!([{"id": "kp:c1:1", "text": "要点一", "kind": "论点"}]),
            concepts: json!([{"name": "术语"}]),
            layers: json!({"glossary": []}),
            coverage: json!({"sections": 1, "keyPoints": 1, "missing": ["relations"]}),
            content_hash: "hash1".into(),
            compiled_at: 100,
            entities: vec![],
            relations: vec![],
        }
    }

    #[test]
    fn upsert_roundtrip_and_fts_row() {
        let conn = memory_db();
        let stored = upsert_chapter_record(&conn, &record()).unwrap();
        assert_eq!(stored.chapter_id, "c1");
        assert_eq!(stored.thesis.as_deref(), Some("论点"));
        assert_eq!(stored.structure.as_array().unwrap().len(), 1);

        let hit: i64 = conn
            .query_row(
                "SELECT count(*) FROM chapter_record_fts WHERE chapter_record_fts MATCH ?1",
                params![crate::db::index_query("要点一")],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(hit, 1);

        let rows = list_chapter_records(&conn, "b1").unwrap();
        assert_eq!(rows.len(), 1);
    }

    fn seed_entity(conn: &Connection, id: &str, name: &str) {
        conn.execute(
            "INSERT INTO entities (id, canonical_name, type, created_at, updated_at)
             VALUES (?1, ?2, 'concept', 1, 1)",
            params![id, name],
        )
        .unwrap();
    }

    fn relation(src: &str, dst: &str, origin: Option<&str>, cfi: &str) -> RecordRelationLink {
        RecordRelationLink {
            src_entity_id: src.into(),
            dst_entity_id: dst.into(),
            kind: "包含".into(),
            weight: 1.0,
            origin: origin.map(str::to_string),
            provenance_cfis: vec![cfi.into()],
        }
    }

    #[test]
    fn relations_are_replaced_per_record_write() {
        let conn = memory_db();
        seed_entity(&conn, "e1", "检索增强");
        seed_entity(&conn, "e2", "召回率");
        seed_entity(&conn, "e3", "倒排索引");

        let mut draft = record();
        draft.relations = vec![
            relation("e1", "e2", Some("authored"), "cfi-a"),
            relation("e2", "e3", Some("body"), "cfi-b"),
        ];
        upsert_chapter_record(&conn, &draft).unwrap();
        let rows: Vec<(String, String)> = conn
            .prepare(
                "SELECT origin, provenance_json FROM chapter_record_relations
                 WHERE record_id = 'c1@1' ORDER BY src_entity_id, dst_entity_id",
            )
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(
            rows,
            vec![
                ("authored".to_string(), "[\"cfi-a\"]".to_string()),
                ("body".to_string(), "[\"cfi-b\"]".to_string()),
            ]
        );

        // 同一版本重写：旧边必须整批清掉，不能残留。
        draft.relations = vec![relation("e1", "e3", None, "cfi-c")];
        upsert_chapter_record(&conn, &draft).unwrap();
        let left: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM chapter_record_relations WHERE record_id = 'c1@1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(left, 1);
        let origin: String = conn
            .query_row(
                "SELECT origin FROM chapter_record_relations WHERE record_id = 'c1@1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(origin, "authored", "缺省来源按作者边落库");
    }

    #[test]
    fn relation_validation_rejects_bad_edges() {
        let conn = memory_db();
        seed_entity(&conn, "e1", "检索增强");
        seed_entity(&conn, "e2", "召回率");

        let mut draft = record();
        draft.relations = vec![relation("e1", "e1", None, "cfi-a")];
        assert!(upsert_chapter_record(&conn, &draft)
            .unwrap_err()
            .contains("端点不能相同"));

        draft.relations = vec![relation("e1", "e2", Some("model"), "cfi-a")];
        assert!(upsert_chapter_record(&conn, &draft)
            .unwrap_err()
            .contains("来源不合法"));

        let mut edge = relation("e1", "e2", None, "cfi-a");
        edge.weight = 0.0;
        draft.relations = vec![edge];
        assert!(upsert_chapter_record(&conn, &draft)
            .unwrap_err()
            .contains("权重必须为正数"));

        let mut edge = relation("e1", "e2", None, "  ");
        edge.provenance_cfis = vec!["  ".into()];
        draft.relations = vec![edge];
        assert!(upsert_chapter_record(&conn, &draft)
            .unwrap_err()
            .contains("缺少溯源"));
    }

    #[test]
    fn read_model_carries_entity_attribution() {
        let conn = memory_db();
        conn.execute(
            "INSERT INTO entities (id, canonical_name, type, created_at, updated_at)
             VALUES ('e1', '检索增强', 'concept', 1, 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO entities (id, canonical_name, type, created_at, updated_at)
             VALUES ('e2', '外部索引', 'concept', 1, 1)",
            [],
        )
        .unwrap();
        let mut draft = record();
        draft.entities = vec![
            RecordEntityLink {
                entity_id: "e1".into(),
                role: "core".into(),
                weight: 1.0,
                first_cfi: Some("cfi-1".into()),
            },
            RecordEntityLink {
                entity_id: "e2".into(),
                role: "support".into(),
                weight: 0.6,
                first_cfi: None,
            },
        ];
        upsert_chapter_record(&conn, &draft).unwrap();

        let single = get_chapter_record(&conn, "c1").unwrap().unwrap();
        assert_eq!(single.entities.len(), 2);
        assert_eq!(single.entities[0].entity_id, "e1");
        assert_eq!(single.entities[0].role, "core");

        let rows = list_chapter_records(&conn, "b1").unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].entities.len(), 2);
        assert_eq!(rows[0].entities[1].first_cfi, None);

        let mut next = record();
        next.record_version = 2;
        next.id = "c1@2".into();
        next.entities = vec![RecordEntityLink {
            entity_id: "e1".into(),
            role: "mention".into(),
            weight: 0.2,
            first_cfi: None,
        }];
        upsert_chapter_record(&conn, &next).unwrap();
        let latest = list_chapter_records(&conn, "b1").unwrap();
        assert_eq!(latest[0].record_version, 2);
        assert_eq!(latest[0].entities.len(), 1);
        assert_eq!(latest[0].entities[0].role, "mention");
    }

    #[test]
    fn upsert_is_idempotent_and_advances_version() {
        let conn = memory_db();
        upsert_chapter_record(&conn, &record()).unwrap();
        let mut next = record();
        next.record_version = 2;
        next.id = "c1@2".into();
        next.status = "complete".into();
        next.thesis = Some("新论点".into());
        upsert_chapter_record(&conn, &next).unwrap();

        let latest = get_chapter_record(&conn, "c1").unwrap().unwrap();
        assert_eq!(latest.record_version, 2);
        assert_eq!(latest.status, "complete");
        let total: i64 = conn
            .query_row("SELECT count(*) FROM chapter_records", [], |row| row.get(0))
            .unwrap();
        assert_eq!(total, 2);

        upsert_chapter_record(&conn, &next).unwrap();
        let fts: i64 = conn
            .query_row("SELECT count(*) FROM chapter_record_fts", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(fts, 1);
    }

    #[test]
    fn rejects_unknown_status_and_foreign_chapter() {
        let conn = memory_db();
        let mut bad = record();
        bad.status = "done".into();
        assert!(upsert_chapter_record(&conn, &bad).is_err());

        let mut foreign = record();
        foreign.book_id = "b2".into();
        assert!(upsert_chapter_record(&conn, &foreign).is_err());
    }

    #[test]
    fn ensure_record_fts_rewrites_legacy_rows_once() {
        let conn = memory_db();
        upsert_chapter_record(&conn, &record()).unwrap();
        // 模拟旧版原样入库的 fts 行与缺失的状态标记。
        conn.execute("DELETE FROM chapter_record_fts", []).unwrap();
        conn.execute(
            "INSERT INTO chapter_record_fts (chapter_id, thesis, key_points, concepts)
             VALUES ('c1', '论点', '要点一', '')",
            [],
        )
        .unwrap();
        conn.execute(
            "DELETE FROM knowledge_index_state WHERE key = 'chapter_record_fts'",
            [],
        )
        .unwrap();
        let before: i64 = conn
            .query_row(
                "SELECT count(*) FROM chapter_record_fts WHERE chapter_record_fts MATCH ?1",
                params![crate::db::index_query("要点一")],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(before, 0);

        assert_eq!(ensure_record_fts(&conn).unwrap(), 1);
        let after: i64 = conn
            .query_row(
                "SELECT count(*) FROM chapter_record_fts WHERE chapter_record_fts MATCH ?1",
                params![crate::db::index_query("要点一")],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(after, 1);
        assert_eq!(ensure_record_fts(&conn).unwrap(), 0);
    }

    #[test]
    fn marks_stale_until_rebuilt() {
        let conn = memory_db();
        upsert_chapter_record(&conn, &record()).unwrap();
        assert_eq!(mark_chapter_records_stale(&conn, "c1").unwrap(), 1);
        assert_eq!(
            get_chapter_record(&conn, "c1").unwrap().unwrap().status,
            "stale"
        );
        let mut rebuilt = record();
        rebuilt.status = "complete".into();
        upsert_chapter_record(&conn, &rebuilt).unwrap();
        assert_eq!(
            get_chapter_record(&conn, "c1").unwrap().unwrap().status,
            "complete"
        );
    }
}

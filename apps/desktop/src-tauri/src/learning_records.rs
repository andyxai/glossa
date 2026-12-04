use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const MAX_PAYLOAD_BYTES: usize = 256 * 1024;
const MAX_LIST_LIMIT: i64 = 1000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetDeclaration {
    pub id: String,
    pub schema_version: i64,
    pub scope: String,
    pub retention: Option<String>,
    pub exportable: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LearningRecord {
    pub id: String,
    pub plugin_id: String,
    pub dataset_id: String,
    pub scope: String,
    pub owner_id: Option<String>,
    pub schema_version: i64,
    pub payload: Value,
    pub created_at: i64,
    pub updated_at: i64,
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn valid_scope(scope: &str) -> bool {
    matches!(scope, "book" | "library" | "global")
}

fn valid_retention(retention: &str) -> bool {
    matches!(retention, "keep" | "plugin")
}

fn valid_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 200 && !value.chars().any(|c| c.is_whitespace())
}

pub fn register_datasets(
    conn: &Connection,
    plugin_id: &str,
    datasets: &[DatasetDeclaration],
) -> Result<(), String> {
    if !valid_id(plugin_id) {
        return Err("插件 id 非法".to_string());
    }
    let now = now_millis();
    // 整批登记共用一个事务：任一声明非法都不得留下部分可调用数据集。
    crate::db::with_transaction(conn, |conn| {
        for dataset in datasets {
            if !valid_id(&dataset.id) {
                return Err(format!("数据集 id 非法：{}", dataset.id));
            }
            if dataset.schema_version < 1 {
                return Err("数据集 schemaVersion 必须 >= 1".to_string());
            }
            if !valid_scope(&dataset.scope) {
                return Err("数据集 scope 必须是 book/library/global".to_string());
            }
            let retention = dataset.retention.as_deref().unwrap_or("keep");
            if !valid_retention(retention) {
                return Err("数据集 retention 必须是 keep/plugin".to_string());
            }
            let exportable = dataset.exportable.unwrap_or(true);
            conn.execute(
                "INSERT INTO plugin_datasets (plugin_id, dataset_id, schema_version, scope, retention, exportable, registered_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(plugin_id, dataset_id) DO UPDATE SET
                    schema_version = excluded.schema_version,
                    scope = excluded.scope,
                    retention = excluded.retention,
                    exportable = excluded.exportable",
                params![
                    plugin_id,
                    dataset.id,
                    dataset.schema_version,
                    dataset.scope,
                    retention,
                    exportable as i64,
                    now
                ],
            )
            .map_err(|error| format!("登记数据集失败：{error}"))?;
        }
        Ok(())
    })
}

fn dataset_meta(
    conn: &Connection,
    plugin_id: &str,
    dataset_id: &str,
) -> Result<(String, i64), String> {
    conn.query_row(
        "SELECT scope, schema_version FROM plugin_datasets WHERE plugin_id = ?1 AND dataset_id = ?2",
        params![plugin_id, dataset_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
    .map_err(|error| format!("读取数据集失败：{error}"))?
    .ok_or_else(|| "数据集未登记，插件必须先声明 datasets".to_string())
}

pub fn upsert_record(conn: &Connection, record: &LearningRecord) -> Result<LearningRecord, String> {
    if !valid_id(&record.id) || !valid_id(&record.plugin_id) || !valid_id(&record.dataset_id) {
        return Err("学习记录 id 非法".to_string());
    }
    let (scope, schema_version) = dataset_meta(conn, &record.plugin_id, &record.dataset_id)?;
    if record.scope != scope {
        return Err("学习记录 scope 与数据集声明不一致".to_string());
    }
    if record.schema_version != schema_version {
        return Err("学习记录 schemaVersion 与数据集声明不一致".to_string());
    }
    let payload_json = serde_json::to_string(&record.payload)
        .map_err(|error| format!("序列化学习记录失败：{error}"))?;
    if payload_json.len() > MAX_PAYLOAD_BYTES {
        return Err("学习记录超过 256KB 上限".to_string());
    }
    let now = now_millis();
    conn.execute(
        "INSERT INTO learning_records
            (id, plugin_id, dataset_id, scope, owner_id, schema_version, payload_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
         ON CONFLICT(plugin_id, dataset_id, id) DO UPDATE SET
            scope = excluded.scope,
            owner_id = excluded.owner_id,
            schema_version = excluded.schema_version,
            payload_json = excluded.payload_json,
            updated_at = excluded.updated_at",
        params![
            record.id,
            record.plugin_id,
            record.dataset_id,
            record.scope,
            record.owner_id,
            record.schema_version,
            payload_json,
            now
        ],
    )
    .map_err(|error| format!("写入学习记录失败：{error}"))?;
    read_record(conn, &record.plugin_id, &record.dataset_id, &record.id)?
        .ok_or_else(|| "学习记录写入后读取失败".to_string())
}

fn row_to_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<LearningRecord> {
    let payload_json: String = row.get(6)?;
    let payload = serde_json::from_str(&payload_json).unwrap_or(Value::Null);
    Ok(LearningRecord {
        id: row.get(0)?,
        plugin_id: row.get(1)?,
        dataset_id: row.get(2)?,
        scope: row.get(3)?,
        owner_id: row.get(4)?,
        schema_version: row.get(5)?,
        payload,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

fn read_record(
    conn: &Connection,
    plugin_id: &str,
    dataset_id: &str,
    id: &str,
) -> Result<Option<LearningRecord>, String> {
    conn.query_row(
        "SELECT id, plugin_id, dataset_id, scope, owner_id, schema_version, payload_json, created_at, updated_at
         FROM learning_records WHERE plugin_id = ?1 AND dataset_id = ?2 AND id = ?3",
        params![plugin_id, dataset_id, id],
        row_to_record,
    )
    .optional()
    .map_err(|error| format!("读取学习记录失败：{error}"))
}

pub fn list_records(
    conn: &Connection,
    plugin_id: &str,
    dataset_id: &str,
    scope: Option<&str>,
    owner_id: Option<&str>,
    limit: i64,
) -> Result<Vec<LearningRecord>, String> {
    let limit = limit.clamp(1, MAX_LIST_LIMIT);
    let mut statement = conn
        .prepare(
            "SELECT id, plugin_id, dataset_id, scope, owner_id, schema_version, payload_json, created_at, updated_at
             FROM learning_records
             WHERE plugin_id = ?1 AND dataset_id = ?2
                AND (?3 IS NULL OR scope = ?3)
                AND (?4 IS NULL OR owner_id = ?4)
             ORDER BY updated_at DESC, id ASC
             LIMIT ?5",
        )
        .map_err(|error| format!("准备学习记录查询失败：{error}"))?;
    let rows = statement
        .query_map(
            params![plugin_id, dataset_id, scope, owner_id, limit],
            row_to_record,
        )
        .map_err(|error| format!("查询学习记录失败：{error}"))?;
    let mut records = Vec::new();
    for row in rows {
        records.push(row.map_err(|error| format!("解析学习记录失败：{error}"))?);
    }
    Ok(records)
}

pub fn get_record(
    conn: &Connection,
    plugin_id: &str,
    dataset_id: &str,
    id: &str,
) -> Result<Option<LearningRecord>, String> {
    conn.query_row(
        "SELECT id, plugin_id, dataset_id, scope, owner_id, schema_version, payload_json, created_at, updated_at
         FROM learning_records
         WHERE plugin_id = ?1 AND dataset_id = ?2 AND id = ?3",
        params![plugin_id, dataset_id, id],
        row_to_record,
    )
    .optional()
    .map_err(|error| format!("读取学习记录失败：{error}"))
}

pub fn delete_record(
    conn: &Connection,
    plugin_id: &str,
    dataset_id: &str,
    id: &str,
) -> Result<bool, String> {
    let changed = conn
        .execute(
            "DELETE FROM learning_records WHERE plugin_id = ?1 AND dataset_id = ?2 AND id = ?3",
            params![plugin_id, dataset_id, id],
        )
        .map_err(|error| format!("删除学习记录失败：{error}"))?;
    Ok(changed > 0)
}

pub fn export_records(
    conn: &Connection,
    plugin_id: &str,
    dataset_id: Option<&str>,
) -> Result<Value, String> {
    let mut statement = conn
        .prepare(
            "SELECT dataset_id, scope, retention, exportable FROM plugin_datasets
             WHERE plugin_id = ?1 AND (?2 IS NULL OR dataset_id = ?2)
             ORDER BY dataset_id",
        )
        .map_err(|error| format!("准备数据集导出失败：{error}"))?;
    let datasets = statement
        .query_map(params![plugin_id, dataset_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)? != 0,
            ))
        })
        .map_err(|error| format!("查询数据集失败：{error}"))?;
    let mut exported = Vec::new();
    for dataset in datasets {
        let (id, scope, retention, exportable) =
            dataset.map_err(|error| format!("解析数据集失败：{error}"))?;
        if !exportable {
            continue;
        }
        let records = list_records(conn, plugin_id, &id, None, None, MAX_LIST_LIMIT)?;
        exported.push(serde_json::json!({
            "datasetId": id,
            "scope": scope,
            "retention": retention,
            "records": records,
        }));
    }
    Ok(serde_json::json!({ "pluginId": plugin_id, "datasets": exported }))
}

/// 卸载清理：retention=plugin 的记录随插件删除；retention=keep 的用户数据保留。
/// delete_all 用于用户显式选择「同时删除数据」。
pub fn cleanup_records(
    conn: &Connection,
    plugin_id: &str,
    delete_all: bool,
) -> Result<usize, String> {
    let result = if delete_all {
        conn.execute(
            "DELETE FROM learning_records WHERE plugin_id = ?1",
            params![plugin_id],
        )
    } else {
        conn.execute(
            "DELETE FROM learning_records
             WHERE plugin_id = ?1
               AND dataset_id IN (
                    SELECT dataset_id FROM plugin_datasets
                    WHERE plugin_id = ?1 AND retention = 'plugin'
               )",
            params![plugin_id],
        )
    };
    let changed = result.map_err(|error| format!("清理学习记录失败：{error}"))?;
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&conn).unwrap();
        conn
    }

    fn declaration() -> DatasetDeclaration {
        DatasetDeclaration {
            id: "dataset.feynman".to_string(),
            schema_version: 1,
            scope: "book".to_string(),
            retention: Some("keep".to_string()),
            exportable: Some(true),
        }
    }

    fn record(payload: Value) -> LearningRecord {
        LearningRecord {
            id: "rec-1".to_string(),
            plugin_id: "builtin.feynman".to_string(),
            dataset_id: "dataset.feynman".to_string(),
            scope: "book".to_string(),
            owner_id: Some("book-1".to_string()),
            schema_version: 1,
            payload,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn register_datasets_is_all_or_nothing() {
        let conn = setup();
        let mut broken = declaration();
        broken.id = "dataset.broken".to_string();
        broken.scope = "universe".to_string();
        assert!(register_datasets(&conn, "builtin.feynman", &[declaration(), broken]).is_err());
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM plugin_datasets WHERE plugin_id = 'builtin.feynman'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn upsert_requires_registered_dataset_and_matching_schema() {
        let conn = setup();
        let mut rec = record(serde_json::json!({"text": "hello"}));
        assert!(upsert_record(&conn, &rec).is_err());
        register_datasets(&conn, "builtin.feynman", &[declaration()]).unwrap();
        rec.schema_version = 2;
        assert!(upsert_record(&conn, &rec).is_err());
        rec.schema_version = 1;
        let saved = upsert_record(&conn, &rec).unwrap();
        assert_eq!(saved.payload["text"], "hello");
        assert!(saved.created_at > 0);
    }

    #[test]
    fn get_record_reads_only_own_plugin_rows() {
        let conn = setup();
        register_datasets(&conn, "builtin.feynman", &[declaration()]).unwrap();
        assert!(
            get_record(&conn, "builtin.feynman", "dataset.feynman", "rec-1")
                .unwrap()
                .is_none()
        );
        upsert_record(&conn, &record(serde_json::json!({"text": "hello"}))).unwrap();
        let saved = get_record(&conn, "builtin.feynman", "dataset.feynman", "rec-1")
            .unwrap()
            .expect("记录应存在");
        assert_eq!(saved.payload["text"], "hello");
        assert!(
            get_record(&conn, "other.plugin", "dataset.feynman", "rec-1")
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn cleanup_keeps_user_owned_records() {
        let conn = setup();
        register_datasets(&conn, "builtin.feynman", &[declaration()]).unwrap();
        upsert_record(&conn, &record(serde_json::json!({"text": "keep"}))).unwrap();
        let mut plugin_owned = declaration();
        plugin_owned.id = "dataset.cache".to_string();
        plugin_owned.retention = Some("plugin".to_string());
        register_datasets(&conn, "builtin.feynman", &[plugin_owned]).unwrap();
        let mut cache = record(serde_json::json!({"text": "cache"}));
        cache.id = "rec-2".to_string();
        cache.dataset_id = "dataset.cache".to_string();
        upsert_record(&conn, &cache).unwrap();

        assert_eq!(cleanup_records(&conn, "builtin.feynman", false).unwrap(), 1);
        let remaining =
            list_records(&conn, "builtin.feynman", "dataset.feynman", None, None, 10).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(cleanup_records(&conn, "builtin.feynman", true).unwrap(), 1);
    }
}

use super::time::now_millis;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

const CHECKPOINT_BYTES_LIMIT: usize = 1024 * 1024;
const CHECKPOINT_KEY_LIMIT: usize = 256;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewCheckpoint {
    pub thread_id: String,
    pub checkpoint_ns: String,
    pub checkpoint_id: String,
    pub parent_id: Option<String>,
    pub step: i64,
    pub state_type: String,
    pub state: String,
    pub metadata_type: String,
    pub metadata: String,
    pub schema_version: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointRecord {
    pub thread_id: String,
    pub checkpoint_ns: String,
    pub checkpoint_id: String,
    pub parent_id: Option<String>,
    pub step: i64,
    pub state_type: String,
    pub state: String,
    pub metadata_type: String,
    pub metadata: String,
    pub schema_version: i64,
    pub created_at: i64,
    pub bytes: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewCheckpointWrite {
    pub thread_id: String,
    pub checkpoint_ns: String,
    pub checkpoint_id: String,
    pub task_id: String,
    pub task_path: String,
    pub idx: i64,
    pub channel: String,
    pub value_type: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointWriteRecord {
    pub task_id: String,
    pub task_path: String,
    pub idx: i64,
    pub channel: String,
    pub value_type: String,
    pub value: String,
}

fn validate_checkpoint_key(name: &str, value: &str, allow_empty: bool) -> Result<(), String> {
    if value.is_empty() && !allow_empty {
        return Err(format!("{name}不能为空"));
    }
    if value.len() > CHECKPOINT_KEY_LIMIT {
        return Err(format!("{name}过长"));
    }
    Ok(())
}

pub fn checkpoint_put(conn: &Connection, checkpoint: &NewCheckpoint) -> Result<(), String> {
    validate_checkpoint_key("thread_id", &checkpoint.thread_id, false)?;
    validate_checkpoint_key("checkpoint_ns", &checkpoint.checkpoint_ns, true)?;
    validate_checkpoint_key("checkpoint_id", &checkpoint.checkpoint_id, false)?;
    if let Some(parent) = &checkpoint.parent_id {
        validate_checkpoint_key("parent_id", parent, false)?;
    }
    if checkpoint.state.len() > CHECKPOINT_BYTES_LIMIT {
        return Err("检查点超过 1MB，无法持久化".to_string());
    }
    // 同一 checkpoint_id 重放时覆盖：恢复路径会重跑同一超步，写入必须幂等。
    conn.execute(
        "INSERT INTO lg_checkpoints
            (thread_id, checkpoint_ns, checkpoint_id, parent_id, step,
             state_type, state_json, metadata_type, metadata_json,
             schema_version, created_at, bytes)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
         ON CONFLICT(thread_id, checkpoint_ns, checkpoint_id) DO UPDATE SET
            parent_id = excluded.parent_id,
            step = excluded.step,
            state_type = excluded.state_type,
            state_json = excluded.state_json,
            metadata_type = excluded.metadata_type,
            metadata_json = excluded.metadata_json,
            schema_version = excluded.schema_version,
            created_at = excluded.created_at,
            bytes = excluded.bytes",
        params![
            checkpoint.thread_id,
            checkpoint.checkpoint_ns,
            checkpoint.checkpoint_id,
            checkpoint.parent_id,
            checkpoint.step,
            checkpoint.state_type,
            checkpoint.state,
            checkpoint.metadata_type,
            checkpoint.metadata,
            checkpoint.schema_version,
            now_millis(),
            checkpoint.state.len() as i64
        ],
    )
    .map_err(|error| format!("写入检查点失败：{error}"))?;
    Ok(())
}

fn row_to_checkpoint(row: &rusqlite::Row<'_>) -> rusqlite::Result<CheckpointRecord> {
    Ok(CheckpointRecord {
        thread_id: row.get(0)?,
        checkpoint_ns: row.get(1)?,
        checkpoint_id: row.get(2)?,
        parent_id: row.get(3)?,
        step: row.get(4)?,
        state_type: row.get(5)?,
        state: row.get(6)?,
        metadata_type: row.get(7)?,
        metadata: row.get(8)?,
        schema_version: row.get(9)?,
        created_at: row.get(10)?,
        bytes: row.get(11)?,
    })
}

const CHECKPOINT_COLUMNS: &str = "thread_id, checkpoint_ns, checkpoint_id, parent_id, step,
     state_type, state_json, metadata_type, metadata_json, schema_version, created_at, bytes";

pub fn checkpoint_get(
    conn: &Connection,
    thread_id: &str,
    checkpoint_ns: &str,
    checkpoint_id: &str,
) -> Result<Option<CheckpointRecord>, String> {
    conn.query_row(
        &format!(
            "SELECT {CHECKPOINT_COLUMNS} FROM lg_checkpoints
             WHERE thread_id = ?1 AND checkpoint_ns = ?2 AND checkpoint_id = ?3"
        ),
        params![thread_id, checkpoint_ns, checkpoint_id],
        row_to_checkpoint,
    )
    .optional()
    .map_err(|error| format!("读取检查点失败：{error}"))
}

pub fn checkpoint_latest(
    conn: &Connection,
    thread_id: &str,
    checkpoint_ns: &str,
) -> Result<Option<CheckpointRecord>, String> {
    // checkpoint_id 是 UUIDv6，字典序即时间序；与 LangGraph 内存 saver 的排序一致。
    conn.query_row(
        &format!(
            "SELECT {CHECKPOINT_COLUMNS} FROM lg_checkpoints
             WHERE thread_id = ?1 AND checkpoint_ns = ?2
             ORDER BY checkpoint_id DESC LIMIT 1"
        ),
        params![thread_id, checkpoint_ns],
        row_to_checkpoint,
    )
    .optional()
    .map_err(|error| format!("读取最新检查点失败：{error}"))
}

pub fn checkpoint_list(
    conn: &Connection,
    thread_id: &str,
    checkpoint_ns: &str,
    before: Option<&str>,
    limit: i64,
) -> Result<Vec<CheckpointRecord>, String> {
    let mut statement = conn
        .prepare(&format!(
            "SELECT {CHECKPOINT_COLUMNS} FROM lg_checkpoints
             WHERE thread_id = ?1 AND checkpoint_ns = ?2
               AND (?3 IS NULL OR checkpoint_id < ?3)
             ORDER BY checkpoint_id DESC LIMIT ?4"
        ))
        .map_err(|error| format!("准备读取检查点失败：{error}"))?;
    let rows = statement
        .query_map(
            params![thread_id, checkpoint_ns, before, limit.max(0)],
            row_to_checkpoint,
        )
        .map_err(|error| format!("读取检查点列表失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取检查点列表失败：{error}"))
}

pub fn checkpoint_put_write(conn: &Connection, write: &NewCheckpointWrite) -> Result<(), String> {
    validate_checkpoint_key("thread_id", &write.thread_id, false)?;
    validate_checkpoint_key("checkpoint_ns", &write.checkpoint_ns, true)?;
    validate_checkpoint_key("checkpoint_id", &write.checkpoint_id, false)?;
    validate_checkpoint_key("task_id", &write.task_id, false)?;
    if write.value.len() > CHECKPOINT_BYTES_LIMIT {
        return Err("检查点写入值超过 1MB".to_string());
    }
    // 同一 (task, idx) 只保留首份：与 MemorySaver 的短路语义一致，避免恢复时重复应用。
    conn.execute(
        "INSERT INTO lg_writes
            (thread_id, checkpoint_ns, checkpoint_id, task_id, task_path, idx,
             channel, value_type, value_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(thread_id, checkpoint_ns, checkpoint_id, task_id, idx) DO NOTHING",
        params![
            write.thread_id,
            write.checkpoint_ns,
            write.checkpoint_id,
            write.task_id,
            write.task_path,
            write.idx,
            write.channel,
            write.value_type,
            write.value
        ],
    )
    .map_err(|error| format!("写入检查点增量失败：{error}"))?;
    Ok(())
}

pub fn checkpoint_list_writes(
    conn: &Connection,
    thread_id: &str,
    checkpoint_ns: &str,
    checkpoint_id: &str,
) -> Result<Vec<CheckpointWriteRecord>, String> {
    // 顺序必须与 writesSortKey 一致：(task_path, task_id, idx)；空 path 排最前。
    let mut statement = conn
        .prepare(
            "SELECT task_id, task_path, idx, channel, value_type, value_json
             FROM lg_writes
             WHERE thread_id = ?1 AND checkpoint_ns = ?2 AND checkpoint_id = ?3
             ORDER BY task_path ASC, task_id ASC, idx ASC",
        )
        .map_err(|error| format!("准备读取检查点增量失败：{error}"))?;
    let rows = statement
        .query_map(params![thread_id, checkpoint_ns, checkpoint_id], |row| {
            Ok(CheckpointWriteRecord {
                task_id: row.get(0)?,
                task_path: row.get(1)?,
                idx: row.get(2)?,
                channel: row.get(3)?,
                value_type: row.get(4)?,
                value: row.get(5)?,
            })
        })
        .map_err(|error| format!("读取检查点增量失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取检查点增量失败：{error}"))
}

pub fn checkpoint_delete_thread(conn: &Connection, thread_id: &str) -> Result<(), String> {
    let transaction = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启删除检查点事务失败：{error}"))?;
    transaction
        .execute(
            "DELETE FROM lg_writes WHERE thread_id = ?1",
            params![thread_id],
        )
        .map_err(|error| format!("删除检查点增量失败：{error}"))?;
    transaction
        .execute(
            "DELETE FROM lg_checkpoints WHERE thread_id = ?1",
            params![thread_id],
        )
        .map_err(|error| format!("删除检查点失败：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("提交删除检查点事务失败：{error}"))
}

#[cfg(test)]
#[path = "tests/checkpoints.rs"]
mod tests;

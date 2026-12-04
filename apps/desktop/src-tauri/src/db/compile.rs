use super::time::now_millis;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const COMPILE_STATUSES: [&str; 7] = [
    "estimated",
    "queued",
    "running",
    "paused",
    "completed",
    "failed",
    "cancelled",
];

pub const COMPILE_STAGES: [&str; 7] = [
    "extract",
    "chunk",
    "concepts",
    "merge",
    "relations",
    "wiki",
    "verify",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompileJob {
    pub id: String,
    pub book_id: String,
    pub status: String,
    pub stage: String,
    pub progress: f64,
    pub cost_estimate: Option<f64>,
    pub cost_actual: Option<f64>,
    pub version: i64,
    pub checkpoint: Option<Value>,
    pub error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewCompileJob {
    pub id: String,
    pub book_id: String,
    pub status: String,
    pub stage: String,
    pub cost_estimate: Option<f64>,
    pub version: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompileJobUpdate {
    pub status: String,
    pub stage: String,
    pub progress: f64,
    pub cost_actual: Option<f64>,
    pub checkpoint: Option<Value>,
    pub error: Option<String>,
}

fn row_to_compile_job(row: &rusqlite::Row<'_>) -> rusqlite::Result<CompileJob> {
    let checkpoint: Option<String> = row.get(9)?;
    Ok(CompileJob {
        id: row.get(0)?,
        book_id: row.get(1)?,
        status: row.get(2)?,
        stage: row.get(3)?,
        progress: row.get(4)?,
        cost_estimate: row.get(5)?,
        cost_actual: row.get(6)?,
        version: row.get(7)?,
        checkpoint: checkpoint
            .as_deref()
            .and_then(|raw| serde_json::from_str(raw).ok()),
        error: row.get(8)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

const CHECKPOINT_LIMIT: usize = 256 * 1024;

fn validate_job_state(status: &str, stage: &str, progress: f64) -> Result<(), String> {
    if !COMPILE_STATUSES.contains(&status) {
        return Err(format!("未知编译状态：{status}"));
    }
    if !COMPILE_STAGES.contains(&stage) {
        return Err(format!("未知编译阶段：{stage}"));
    }
    if !(0.0..=1.0).contains(&progress) || !progress.is_finite() {
        return Err("编译进度必须在 0 到 1 之间".to_string());
    }
    Ok(())
}

pub fn create_compile_job(conn: &Connection, job: &NewCompileJob) -> Result<CompileJob, String> {
    super::books::require_active_book(conn, &job.book_id)?;
    validate_job_state(&job.status, &job.stage, 0.0)?;
    if !matches!(job.status.as_str(), "estimated" | "queued") {
        return Err("新编译任务只能以 estimated 或 queued 开始".to_string());
    }
    if job.version < 1 {
        return Err("编译版本必须大于 0".to_string());
    }
    let active: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM compile_jobs
             WHERE book_id = ?1 AND status IN ('queued', 'running', 'paused')",
            params![job.book_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("读取编译任务失败：{error}"))?;
    if active > 0 {
        return Err("同一本书已有编译任务在运行".to_string());
    }
    let now = now_millis();
    conn.execute(
        "INSERT INTO compile_jobs
            (id, book_id, status, stage, progress, cost_estimate, cost_actual,
             version, checkpoint_json, error, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, 0, ?5, NULL, ?6, NULL, NULL, ?7, ?7)",
        params![
            job.id,
            job.book_id,
            job.status,
            job.stage,
            job.cost_estimate,
            job.version,
            now
        ],
    )
    .map_err(|error| format!("创建编译任务失败：{error}"))?;
    append_compile_event(conn, &job.id, &job.stage, &job.status, 0.0, now)?;
    compile_job(conn, &job.id)?.ok_or_else(|| "创建编译任务后读取失败".to_string())
}

pub fn update_compile_job(
    conn: &Connection,
    id: &str,
    update: &CompileJobUpdate,
) -> Result<CompileJob, String> {
    validate_job_state(&update.status, &update.stage, update.progress)?;
    if matches!(update.status.as_str(), "queued" | "running") {
        let book_id: String = conn
            .query_row(
                "SELECT book_id FROM compile_jobs WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .map_err(|error| format!("读取编译任务书籍失败：{error}"))?;
        super::books::require_active_book(conn, &book_id)?;
    }
    let checkpoint = match &update.checkpoint {
        Some(value) => {
            let raw = serde_json::to_string(value)
                .map_err(|error| format!("序列化检查点失败：{error}"))?;
            if raw.len() > CHECKPOINT_LIMIT {
                return Err("检查点过大".to_string());
            }
            Some(raw)
        }
        None => None,
    };
    let previous: Option<(String, String)> = conn
        .query_row(
            "SELECT stage, status FROM compile_jobs WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| format!("读取编译任务阶段失败：{error}"))?;
    let at = now_millis();
    let affected = conn
        .execute(
            "UPDATE compile_jobs SET status = ?1, stage = ?2, progress = ?3,
                    cost_actual = COALESCE(?4, cost_actual),
                    checkpoint_json = COALESCE(?5, checkpoint_json),
                    error = ?6, updated_at = ?7
             WHERE id = ?8",
            params![
                update.status,
                update.stage,
                update.progress,
                update.cost_actual,
                checkpoint,
                update.error,
                at,
                id
            ],
        )
        .map_err(|error| format!("更新编译任务失败：{error}"))?;
    if affected == 0 {
        return Err("编译任务不存在".to_string());
    }
    // 只在阶段或状态变化时留一行时间线，进度刷新不刷事件。
    let changed = previous
        .as_ref()
        .map(|(stage, status)| stage != &update.stage || status != &update.status)
        .unwrap_or(true);
    if changed {
        append_compile_event(conn, id, &update.stage, &update.status, update.progress, at)?;
    }
    compile_job(conn, id)?.ok_or_else(|| "更新编译任务后读取失败".to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompileEvent {
    pub job_id: String,
    pub stage: String,
    pub status: String,
    pub progress: f64,
    pub at: i64,
}

pub fn append_compile_event(
    conn: &Connection,
    job_id: &str,
    stage: &str,
    status: &str,
    progress: f64,
    at: i64,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO compile_events (job_id, stage, status, progress, at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![job_id, stage, status, progress, at],
    )
    .map_err(|error| format!("写入编译阶段事件失败：{error}"))?;
    Ok(())
}

pub fn compile_events(conn: &Connection, job_id: &str) -> Result<Vec<CompileEvent>, String> {
    let mut statement = conn
        .prepare(
            "SELECT job_id, stage, status, progress, at FROM compile_events
             WHERE job_id = ?1 ORDER BY at, id",
        )
        .map_err(|error| format!("准备编译阶段事件查询失败：{error}"))?;
    let rows = statement
        .query_map(params![job_id], |row| {
            Ok(CompileEvent {
                job_id: row.get(0)?,
                stage: row.get(1)?,
                status: row.get(2)?,
                progress: row.get(3)?,
                at: row.get(4)?,
            })
        })
        .map_err(|error| format!("查询编译阶段事件失败：{error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("读取编译阶段事件失败：{error}"))
}

pub fn compile_job(conn: &Connection, id: &str) -> Result<Option<CompileJob>, String> {
    conn.query_row(
        "SELECT id, book_id, status, stage, progress, cost_estimate, cost_actual,
                version, error, checkpoint_json, created_at, updated_at
         FROM compile_jobs WHERE id = ?1",
        params![id],
        row_to_compile_job,
    )
    .optional()
    .map_err(|error| format!("读取编译任务失败：{error}"))
}

pub fn list_compile_jobs(conn: &Connection, book_id: &str) -> Result<Vec<CompileJob>, String> {
    let mut statement = conn
        .prepare(
            "SELECT id, book_id, status, stage, progress, cost_estimate, cost_actual,
                    version, error, checkpoint_json, created_at, updated_at
             FROM compile_jobs WHERE book_id = ?1 ORDER BY created_at DESC",
        )
        .map_err(|error| format!("准备读取编译任务失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], row_to_compile_job)
        .map_err(|error| format!("读取编译任务失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取编译任务失败：{error}"))
}

/// 进程被杀时 running 任务来不及收尾；启动时转 paused，续编入口才可达。
/// 没来得及开跑的 queued 任务没有检查点可续，直接置失败，避免一直占着「已有任务」。
pub fn pause_interrupted_compile_jobs(conn: &Connection) -> Result<usize, String> {
    let now = now_millis();
    let paused = conn
        .execute(
            "UPDATE compile_jobs SET status = 'paused', error = ?1, updated_at = ?2
             WHERE status = 'running'",
            params!["应用上次退出时编译未完成，可续编", now],
        )
        .map_err(|error| format!("恢复中断编译任务失败：{error}"))?;
    let failed = conn
        .execute(
            "UPDATE compile_jobs SET status = 'failed', error = ?1, updated_at = ?2
             WHERE status = 'queued'",
            params!["应用上次退出时编译未开始，请重新发起", now],
        )
        .map_err(|error| format!("清理未启动编译任务失败：{error}"))?;
    Ok(paused + failed)
}

/// 单个检查点上限 1MB：超过时图状态已无法在一次写入内恢复，
/// 由调用方先剥掉可回读片段，仍超则明确失败而不是写半份。

#[cfg(test)]
#[path = "tests/compile.rs"]
mod tests;

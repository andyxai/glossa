use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

/// 运行时 trace 只记元数据与耗时/token，不记正文载荷。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceEntry {
    pub id: String,
    pub kind: String,
    pub run_id: Option<String>,
    pub plugin_id: Option<String>,
    pub provider_id: Option<String>,
    pub slot: Option<String>,
    pub method: Option<String>,
    pub task: Option<String>,
    pub model: Option<String>,
    pub status: String,
    pub duration_ms: Option<i64>,
    pub input_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
    pub error: Option<String>,
    pub created_at: i64,
    /// 账本 id：编译里编码了章/阶段/段/重试，便于人工核对。
    pub usage_id: Option<String>,
    /// 观测归属；插件与检索调用为空。
    pub chapter_id: Option<String>,
    pub stage: Option<String>,
    pub segment: Option<i64>,
}

pub fn record_trace(conn: &Connection, entry: &TraceEntry) -> Result<(), String> {
    conn.execute(
        "INSERT OR REPLACE INTO runtime_traces
            (id, kind, run_id, plugin_id, provider_id, slot, method, task, model,
             status, duration_ms, input_tokens, output_tokens, error, created_at,
             usage_id, chapter_id, stage, segment)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15,
                 ?16, ?17, ?18, ?19)",
        params![
            entry.id,
            entry.kind,
            entry.run_id,
            entry.plugin_id,
            entry.provider_id,
            entry.slot,
            entry.method,
            entry.task,
            entry.model,
            entry.status,
            entry.duration_ms,
            entry.input_tokens,
            entry.output_tokens,
            entry.error,
            entry.created_at,
            entry.usage_id,
            entry.chapter_id,
            entry.stage,
            entry.segment,
        ],
    )
    .map_err(|error| format!("写入运行时 trace 失败：{error}"))?;
    Ok(())
}

pub fn list_traces(
    conn: &Connection,
    kind: Option<&str>,
    limit: i64,
) -> Result<Vec<TraceEntry>, String> {
    let limit = limit.clamp(1, 1000);
    let mut stmt = conn
        .prepare(
            "SELECT id, kind, run_id, plugin_id, provider_id, slot, method, task, model,
                    status, duration_ms, input_tokens, output_tokens, error, created_at,
                    usage_id, chapter_id, stage, segment
             FROM runtime_traces
             WHERE (?1 IS NULL OR kind = ?1)
             ORDER BY created_at DESC, id DESC
             LIMIT ?2",
        )
        .map_err(|error| format!("准备 trace 查询失败：{error}"))?;
    let rows = stmt
        .query_map(params![kind, limit], |row| {
            Ok(TraceEntry {
                id: row.get(0)?,
                kind: row.get(1)?,
                run_id: row.get(2)?,
                plugin_id: row.get(3)?,
                provider_id: row.get(4)?,
                slot: row.get(5)?,
                method: row.get(6)?,
                task: row.get(7)?,
                model: row.get(8)?,
                status: row.get(9)?,
                duration_ms: row.get(10)?,
                input_tokens: row.get(11)?,
                output_tokens: row.get(12)?,
                error: row.get(13)?,
                created_at: row.get(14)?,
                usage_id: row.get(15)?,
                chapter_id: row.get(16)?,
                stage: row.get(17)?,
                segment: row.get(18)?,
            })
        })
        .map_err(|error| format!("查询 trace 失败：{error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("读取 trace 失败：{error}"))
}

pub fn clear_traces(conn: &Connection, kind: Option<&str>) -> Result<usize, String> {
    conn.execute(
        "DELETE FROM runtime_traces WHERE (?1 IS NULL OR kind = ?1)",
        params![kind],
    )
    .map_err(|error| format!("清理 trace 失败：{error}"))
}

/// 评测运行只存指标 JSON；用例与查询由调用方管理。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvalRun {
    pub id: String,
    pub suite: String,
    pub case_id: String,
    pub query: String,
    pub metrics_json: String,
    pub created_at: i64,
}

pub fn record_eval_run(conn: &Connection, run: &EvalRun) -> Result<(), String> {
    conn.execute(
        "INSERT OR REPLACE INTO eval_runs (id, suite, case_id, query, metrics_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            run.id,
            run.suite,
            run.case_id,
            run.query,
            run.metrics_json,
            run.created_at,
        ],
    )
    .map_err(|error| format!("写入评测运行失败：{error}"))?;
    Ok(())
}

pub fn list_eval_runs(
    conn: &Connection,
    suite: Option<&str>,
    limit: i64,
) -> Result<Vec<EvalRun>, String> {
    let limit = limit.clamp(1, 1000);
    let mut stmt = conn
        .prepare(
            "SELECT id, suite, case_id, query, metrics_json, created_at
             FROM eval_runs
             WHERE (?1 IS NULL OR suite = ?1)
             ORDER BY created_at DESC, id DESC
             LIMIT ?2",
        )
        .map_err(|error| format!("准备评测查询失败：{error}"))?;
    let rows = stmt
        .query_map(params![suite, limit], |row| {
            Ok(EvalRun {
                id: row.get(0)?,
                suite: row.get(1)?,
                case_id: row.get(2)?,
                query: row.get(3)?,
                metrics_json: row.get(4)?,
                created_at: row.get(5)?,
            })
        })
        .map_err(|error| format!("查询评测运行失败：{error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("读取评测运行失败：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&conn).unwrap();
        conn
    }

    #[test]
    fn trace_roundtrip_and_clear_by_kind() {
        let conn = memory_db();
        let entry = TraceEntry {
            id: "t1".into(),
            kind: "plugin".into(),
            run_id: Some("r1".into()),
            plugin_id: Some("p1".into()),
            provider_id: Some("prov".into()),
            slot: Some("action.lookup".into()),
            method: Some("lookup".into()),
            task: None,
            model: None,
            status: "ok".into(),
            duration_ms: Some(12),
            input_tokens: None,
            output_tokens: None,
            error: None,
            created_at: 1,
            usage_id: None,
            chapter_id: None,
            stage: None,
            segment: None,
        };
        record_trace(&conn, &entry).unwrap();
        assert_eq!(list_traces(&conn, Some("plugin"), 10).unwrap().len(), 1);
        assert_eq!(list_traces(&conn, Some("ai"), 10).unwrap().len(), 0);
        assert_eq!(clear_traces(&conn, Some("plugin")).unwrap(), 1);
        assert_eq!(list_traces(&conn, None, 10).unwrap().len(), 0);
    }

    #[test]
    fn trace_keeps_chapter_and_stage_attribution() {
        let conn = memory_db();
        record_trace(
            &conn,
            &TraceEntry {
                id: "t2".into(),
                kind: "ai".into(),
                run_id: Some("job1".into()),
                plugin_id: Some("builtin.assistant".into()),
                provider_id: None,
                slot: None,
                method: None,
                task: Some("compile".into()),
                model: Some("qwen3.8:27b-dflash2-nvfp4".into()),
                status: "ok".into(),
                duration_ms: Some(48000),
                input_tokens: Some(2618),
                output_tokens: Some(900),
                error: None,
                created_at: 2,
                usage_id: Some("job1:ch:19:keyPoints:0:0".into()),
                chapter_id: Some("ch:19".into()),
                stage: Some("keyPoints".into()),
                segment: Some(0),
            },
        )
        .unwrap();
        let rows = list_traces(&conn, Some("ai"), 10).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].chapter_id.as_deref(), Some("ch:19"));
        assert_eq!(rows[0].stage.as_deref(), Some("keyPoints"));
        assert_eq!(rows[0].segment, Some(0));
        assert_eq!(
            rows[0].usage_id.as_deref(),
            Some("job1:ch:19:keyPoints:0:0")
        );
    }

    #[test]
    fn eval_run_roundtrip() {
        let conn = memory_db();
        let run = EvalRun {
            id: "e1".into(),
            suite: "retrieval".into(),
            case_id: "c1".into(),
            query: "q".into(),
            metrics_json: "{\"mrr\":1}".into(),
            created_at: 1,
        };
        record_eval_run(&conn, &run).unwrap();
        let rows = list_eval_runs(&conn, Some("retrieval"), 10).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].case_id, "c1");
    }
}

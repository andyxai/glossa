use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

/// 助手过程数据（效果时间线）。只存白名单元数据，不存正文；
/// 表结构见 docs/project/architecture/assistant-trace-and-evolution.md §3.1（迁移 88）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantRun {
    pub id: String,
    pub trace_id: String,
    pub session_id: Option<String>,
    pub branch_id: Option<String>,
    pub thread_id: Option<String>,
    pub parent_run_id: Option<String>,
    pub scope: Option<String>,
    pub mode: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub prompt_version: String,
    pub app_version: String,
    pub status: String,
    pub finish_reason: Option<String>,
    pub step_count: i64,
    pub model_calls: i64,
    pub tool_calls: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cost_cny: f64,
    pub context_chars: i64,
    pub needs_recall: i64,
    pub recall_attempts: i64,
    pub recall_expanded: i64,
    pub recall_final_window: Option<String>,
    pub recall_final_passages: i64,
    pub recall_verdict: Option<String>,
    pub repair_count: i64,
    pub no_evidence: i64,
    pub citation_count: i64,
    pub recall_ms: i64,
    pub recall_chars: i64,
    pub ttft_ms: Option<i64>,
    pub duration_ms: Option<i64>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub last_event_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantRunEvent {
    pub run_id: String,
    pub seq: i64,
    pub ts: i64,
    pub event_type: String,
    pub span_id: Option<String>,
    pub parent_span_id: Option<String>,
    pub payload_json: String,
    pub payload_bytes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantFeedback {
    pub id: String,
    pub run_id: String,
    pub message_id: Option<String>,
    pub rating: String,
    pub reason: Option<String>,
    pub note: Option<String>,
    pub created_at: i64,
}

/// 采集器端口传来的事件（不含 runId，由命令注入）。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceEventInput {
    pub seq: i64,
    pub ts: i64,
    pub event_type: String,
    pub span_id: Option<String>,
    pub parent_span_id: Option<String>,
    pub payload_json: String,
    pub payload_bytes: i64,
}

impl TraceEventInput {
    pub fn into_event(self, run_id: &str) -> AssistantRunEvent {
        AssistantRunEvent {
            run_id: run_id.to_string(),
            seq: self.seq,
            ts: self.ts,
            event_type: self.event_type,
            span_id: self.span_id,
            parent_span_id: self.parent_span_id,
            payload_json: self.payload_json,
            payload_bytes: self.payload_bytes,
        }
    }
}

/// get_run 的聚合返回（run + 事件 + 反馈）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantRunDetail {
    pub run: AssistantRun,
    pub events: Vec<AssistantRunEvent>,
    pub feedback: Vec<AssistantFeedback>,
}

/// finish 时回写的汇总字段（None 表示不覆盖）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RunSummary {
    pub status: String,
    pub finish_reason: Option<String>,
    pub step_count: Option<i64>,
    pub model_calls: Option<i64>,
    pub tool_calls: Option<i64>,
    pub input_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
    pub cost_cny: Option<f64>,
    pub context_chars: Option<i64>,
    pub needs_recall: Option<i64>,
    pub recall_attempts: Option<i64>,
    pub recall_expanded: Option<i64>,
    pub recall_final_window: Option<String>,
    pub recall_final_passages: Option<i64>,
    pub recall_verdict: Option<String>,
    pub repair_count: Option<i64>,
    pub no_evidence: Option<i64>,
    pub citation_count: Option<i64>,
    pub recall_ms: Option<i64>,
    pub recall_chars: Option<i64>,
    pub ttft_ms: Option<i64>,
    pub duration_ms: Option<i64>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub ended_at: Option<i64>,
}

const RUN_COLS: &str = "id, trace_id, session_id, branch_id, thread_id, parent_run_id, scope, mode, \
     provider, model, prompt_version, app_version, status, finish_reason, step_count, model_calls, \
     tool_calls, input_tokens, output_tokens, cost_cny, context_chars, needs_recall, recall_attempts, \
     recall_expanded, recall_final_window, recall_final_passages, recall_verdict, repair_count, \
     no_evidence, citation_count, recall_ms, recall_chars, ttft_ms, duration_ms, error_code, \
     error_message, started_at, ended_at, last_event_at";

fn row_to_run(row: &rusqlite::Row) -> rusqlite::Result<AssistantRun> {
    Ok(AssistantRun {
        id: row.get(0)?,
        trace_id: row.get(1)?,
        session_id: row.get(2)?,
        branch_id: row.get(3)?,
        thread_id: row.get(4)?,
        parent_run_id: row.get(5)?,
        scope: row.get(6)?,
        mode: row.get(7)?,
        provider: row.get(8)?,
        model: row.get(9)?,
        prompt_version: row.get(10)?,
        app_version: row.get(11)?,
        status: row.get(12)?,
        finish_reason: row.get(13)?,
        step_count: row.get(14)?,
        model_calls: row.get(15)?,
        tool_calls: row.get(16)?,
        input_tokens: row.get(17)?,
        output_tokens: row.get(18)?,
        cost_cny: row.get(19)?,
        context_chars: row.get(20)?,
        needs_recall: row.get(21)?,
        recall_attempts: row.get(22)?,
        recall_expanded: row.get(23)?,
        recall_final_window: row.get(24)?,
        recall_final_passages: row.get(25)?,
        recall_verdict: row.get(26)?,
        repair_count: row.get(27)?,
        no_evidence: row.get(28)?,
        citation_count: row.get(29)?,
        recall_ms: row.get(30)?,
        recall_chars: row.get(31)?,
        ttft_ms: row.get(32)?,
        duration_ms: row.get(33)?,
        error_code: row.get(34)?,
        error_message: row.get(35)?,
        started_at: row.get(36)?,
        ended_at: row.get(37)?,
        last_event_at: row.get(38)?,
    })
}

pub fn begin_run(conn: &Connection, run: &AssistantRun) -> Result<(), String> {
    conn.execute(
        "INSERT OR IGNORE INTO assistant_runs (id, trace_id, session_id, branch_id, thread_id, \
         parent_run_id, scope, mode, provider, model, prompt_version, app_version, status, \
         finish_reason, step_count, model_calls, tool_calls, input_tokens, output_tokens, cost_cny, \
         context_chars, needs_recall, recall_attempts, recall_expanded, recall_final_window, \
         recall_final_passages, recall_verdict, repair_count, no_evidence, citation_count, recall_ms, \
         recall_chars, ttft_ms, duration_ms, error_code, error_message, started_at, ended_at, last_event_at) \
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,?26,?27,?28,?29,?30,?31,?32,?33,?34,?35,?36,?37,?38,?39)",
        params![
            run.id, run.trace_id, run.session_id, run.branch_id, run.thread_id, run.parent_run_id,
            run.scope, run.mode, run.provider, run.model, run.prompt_version, run.app_version,
            run.status, run.finish_reason, run.step_count, run.model_calls, run.tool_calls,
            run.input_tokens, run.output_tokens, run.cost_cny, run.context_chars, run.needs_recall,
            run.recall_attempts, run.recall_expanded, run.recall_final_window, run.recall_final_passages,
            run.recall_verdict, run.repair_count, run.no_evidence, run.citation_count, run.recall_ms,
            run.recall_chars, run.ttft_ms, run.duration_ms, run.error_code, run.error_message,
            run.started_at, run.ended_at, run.last_event_at,
        ],
    )
    .map_err(|e| format!("写入 assistant run 失败：{e}"))?;
    Ok(())
}

pub fn append_events(
    conn: &Connection,
    run_id: &str,
    events: &[AssistantRunEvent],
) -> Result<(), String> {
    let mut max_ts: Option<i64> = None;
    for e in events {
        conn.execute(
            "INSERT OR IGNORE INTO assistant_run_events \
             (run_id, seq, ts, type, span_id, parent_span_id, payload_json, payload_bytes) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
            params![
                e.run_id,
                e.seq,
                e.ts,
                e.event_type,
                e.span_id,
                e.parent_span_id,
                e.payload_json,
                e.payload_bytes
            ],
        )
        .map_err(|err| format!("写入 assistant run 事件失败：{err}"))?;
        max_ts = Some(max_ts.map_or(e.ts, |cur: i64| cur.max(e.ts)));
    }
    if let Some(ts) = max_ts {
        conn.execute(
            "UPDATE assistant_runs SET last_event_at = MAX(last_event_at, ?2) WHERE id = ?1",
            params![run_id, ts],
        )
        .map_err(|e| format!("更新 last_event_at 失败：{e}"))?;
    }
    Ok(())
}

pub fn finish_run(conn: &Connection, run_id: &str, s: &RunSummary) -> Result<(), String> {
    conn.execute(
        "UPDATE assistant_runs SET status=?2, finish_reason=?3, step_count=COALESCE(?4,step_count), \
         model_calls=COALESCE(?5,model_calls), tool_calls=COALESCE(?6,tool_calls), \
         input_tokens=COALESCE(?7,input_tokens), output_tokens=COALESCE(?8,output_tokens), \
         cost_cny=COALESCE(?9,cost_cny), context_chars=COALESCE(?10,context_chars), \
         needs_recall=COALESCE(?11,needs_recall), recall_attempts=COALESCE(?12,recall_attempts), \
         recall_expanded=COALESCE(?13,recall_expanded), recall_final_window=COALESCE(?14,recall_final_window), \
         recall_final_passages=COALESCE(?15,recall_final_passages), recall_verdict=COALESCE(?16,recall_verdict), \
         repair_count=COALESCE(?17,repair_count), no_evidence=COALESCE(?18,no_evidence), \
         citation_count=COALESCE(?19,citation_count), recall_ms=COALESCE(?20,recall_ms), \
         recall_chars=COALESCE(?21,recall_chars), ttft_ms=COALESCE(?22,ttft_ms), \
         duration_ms=COALESCE(?23,duration_ms), error_code=COALESCE(?24,error_code), \
         error_message=COALESCE(?25,error_message), ended_at=?26, last_event_at=MAX(last_event_at,?26) \
         WHERE id=?1",
        params![
            run_id, s.status, s.finish_reason, s.step_count, s.model_calls, s.tool_calls,
            s.input_tokens, s.output_tokens, s.cost_cny, s.context_chars, s.needs_recall,
            s.recall_attempts, s.recall_expanded, s.recall_final_window, s.recall_final_passages,
            s.recall_verdict, s.repair_count, s.no_evidence, s.citation_count, s.recall_ms,
            s.recall_chars, s.ttft_ms, s.duration_ms, s.error_code, s.error_message, s.ended_at,
        ],
    )
    .map_err(|e| format!("收尾 assistant run 失败：{e}"))?;
    Ok(())
}

pub fn list_runs(
    conn: &Connection,
    status: Option<&str>,
    limit: i64,
    cursor: Option<i64>,
) -> Result<Vec<AssistantRun>, String> {
    let limit = limit.clamp(1, 1000);
    let sql = format!(
        "SELECT {RUN_COLS} FROM assistant_runs WHERE (?1 IS NULL OR status=?1) AND (?2 IS NULL OR started_at<?2) \
         ORDER BY started_at DESC, id DESC LIMIT ?3"
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("准备 run 查询失败：{e}"))?;
    let rows = stmt
        .query_map(params![status, cursor, limit], row_to_run)
        .map_err(|e| format!("查询 run 失败：{e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("读取 run 失败：{e}"))
}

pub fn get_run(
    conn: &Connection,
    run_id: &str,
) -> Result<Option<(AssistantRun, Vec<AssistantRunEvent>, Vec<AssistantFeedback>)>, String> {
    let run = {
        let sql = format!("SELECT {RUN_COLS} FROM assistant_runs WHERE id=?1");
        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| format!("准备 run 查询失败：{e}"))?;
        let mut rows = stmt
            .query_map(params![run_id], row_to_run)
            .map_err(|e| format!("查询 run 失败：{e}"))?;
        match rows.next() {
            Some(r) => r.map_err(|e| format!("读取 run 失败：{e}"))?,
            None => return Ok(None),
        }
    };
    let mut stmt = conn
        .prepare(
            "SELECT run_id, seq, ts, type, span_id, parent_span_id, payload_json, payload_bytes \
                  FROM assistant_run_events WHERE run_id=?1 ORDER BY seq",
        )
        .map_err(|e| format!("准备事件查询失败：{e}"))?;
    let events = stmt
        .query_map(params![run_id], |row| {
            Ok(AssistantRunEvent {
                run_id: row.get(0)?,
                seq: row.get(1)?,
                ts: row.get(2)?,
                event_type: row.get(3)?,
                span_id: row.get(4)?,
                parent_span_id: row.get(5)?,
                payload_json: row.get(6)?,
                payload_bytes: row.get(7)?,
            })
        })
        .map_err(|e| format!("查询事件失败：{e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("读取事件失败：{e}"))?;
    let mut stmt = conn
        .prepare("SELECT id, run_id, message_id, rating, reason, note, created_at FROM assistant_feedback WHERE run_id=?1 ORDER BY created_at")
        .map_err(|e| format!("准备反馈查询失败：{e}"))?;
    let feedback = stmt
        .query_map(params![run_id], |row| {
            Ok(AssistantFeedback {
                id: row.get(0)?,
                run_id: row.get(1)?,
                message_id: row.get(2)?,
                rating: row.get(3)?,
                reason: row.get(4)?,
                note: row.get(5)?,
                created_at: row.get(6)?,
            })
        })
        .map_err(|e| format!("查询反馈失败：{e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("读取反馈失败：{e}"))?;
    Ok(Some((run, events, feedback)))
}

pub fn add_feedback(conn: &Connection, f: &AssistantFeedback) -> Result<(), String> {
    conn.execute(
        "INSERT OR IGNORE INTO assistant_feedback (id, run_id, message_id, rating, reason, note, created_at) \
         VALUES (?1,?2,?3,?4,?5,?6,?7)",
        params![f.id, f.run_id, f.message_id, f.rating, f.reason, f.note, f.created_at],
    )
    .map_err(|e| format!("写入反馈失败：{e}"))?;
    Ok(())
}

/// 顶层对象键 camelCase→snake_case（run/feedback 行对齐 DB 列与 evolve 口径）。
fn snake_keys(v: serde_json::Value) -> serde_json::Value {
    match v {
        serde_json::Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (k, val) in map {
                let mut snake = String::new();
                for (i, ch) in k.chars().enumerate() {
                    if ch.is_ascii_uppercase() {
                        if i > 0 {
                            snake.push('_');
                        }
                        snake.push(ch.to_ascii_lowercase());
                    } else {
                        snake.push(ch);
                    }
                }
                out.insert(snake, val);
            }
            serde_json::Value::Object(out)
        }
        other => other,
    }
}

/// 导出 JSONL（run/event/feedback 三类行；manifest 由调用方补）。
/// 命名口径见 tools/evolve/fixtures/sample.jsonl：run/feedback 用 snake_case，
/// event 用 camelCase 且 payload 还原为对象（metrics 读 p.name/p.argsHash）。
pub fn export_jsonl(conn: &Connection, status: Option<&str>, limit: i64) -> Result<String, String> {
    let runs = list_runs(conn, status, limit, None)?;
    let mut out = String::new();
    for run in &runs {
        let mut v = snake_keys(serde_json::to_value(run).map_err(|e| e.to_string())?);
        v["type"] = serde_json::json!("run");
        out.push_str(&v.to_string());
        out.push('\n');
        if let Some((_, events, feedback)) = get_run(conn, &run.id)? {
            for e in events {
                let payload = serde_json::from_str::<serde_json::Value>(&e.payload_json)
                    .unwrap_or_else(|_| serde_json::json!(e.payload_json));
                let mut v = serde_json::json!({
                    "type": "event",
                    "runId": e.run_id,
                    "seq": e.seq,
                    "eventType": e.event_type,
                    "payload": payload,
                });
                if let Some(span) = &e.span_id {
                    v["spanId"] = serde_json::json!(span);
                }
                if let Some(parent) = &e.parent_span_id {
                    v["parentSpanId"] = serde_json::json!(parent);
                }
                out.push_str(&v.to_string());
                out.push('\n');
            }
            for f in feedback {
                let mut v = snake_keys(serde_json::to_value(&f).map_err(|err| err.to_string())?);
                v["type"] = serde_json::json!("feedback");
                out.push_str(&v.to_string());
                out.push('\n');
            }
        }
    }
    Ok(out)
}

/// 启动清理：进程内 running 不可能跨进程存活，一律标 interrupted（§4.3）。
pub fn mark_interrupted(conn: &Connection) -> Result<usize, String> {
    conn.execute(
        "UPDATE assistant_runs SET status='interrupted', ended_at=last_event_at WHERE status='running'",
        [],
    )
    .map_err(|e| format!("标记 interrupted 失败：{e}"))
}

pub fn clear_before(conn: &Connection, before_ms: i64) -> Result<usize, String> {
    conn.execute(
        "DELETE FROM assistant_runs WHERE started_at < ?1",
        params![before_ms],
    )
    .map_err(|e| format!("清理 trace 失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&conn).unwrap();
        conn
    }

    fn sample_run(id: &str) -> AssistantRun {
        AssistantRun {
            id: id.into(),
            trace_id: id.into(),
            session_id: Some("s1".into()),
            branch_id: None,
            thread_id: None,
            parent_run_id: None,
            scope: Some("chapter".into()),
            mode: Some("direct".into()),
            provider: Some("ollama".into()),
            model: Some("m".into()),
            prompt_version: "pv1".into(),
            app_version: "0.0.0".into(),
            status: "running".into(),
            finish_reason: None,
            step_count: 0,
            model_calls: 0,
            tool_calls: 0,
            input_tokens: 0,
            output_tokens: 0,
            cost_cny: 0.0,
            context_chars: 0,
            needs_recall: 1,
            recall_attempts: 0,
            recall_expanded: 0,
            recall_final_window: None,
            recall_final_passages: 0,
            recall_verdict: None,
            repair_count: 0,
            no_evidence: 0,
            citation_count: 0,
            recall_ms: 0,
            recall_chars: 0,
            ttft_ms: None,
            duration_ms: None,
            error_code: None,
            error_message: None,
            started_at: 100,
            ended_at: None,
            last_event_at: 100,
        }
    }

    fn event(run_id: &str, seq: i64, ts: i64, kind: &str) -> AssistantRunEvent {
        AssistantRunEvent {
            run_id: run_id.into(),
            seq,
            ts,
            event_type: kind.into(),
            span_id: Some(format!("{run_id}:{seq}")),
            parent_span_id: None,
            payload_json: "{}".into(),
            payload_bytes: 2,
        }
    }

    #[test]
    fn begin_append_finish_get_roundtrip() {
        let conn = memory_db();
        begin_run(&conn, &sample_run("r1")).unwrap();
        append_events(
            &conn,
            "r1",
            &[
                event("r1", 1, 110, "model.response"),
                event("r1", 2, 120, "tool.finished"),
            ],
        )
        .unwrap();
        // 重放同 (run_id,seq) 不报错也不重复
        append_events(&conn, "r1", &[event("r1", 1, 110, "model.response")]).unwrap();
        let summary = RunSummary {
            status: "completed".into(),
            duration_ms: Some(50),
            ended_at: Some(150),
            ..Default::default()
        };
        finish_run(&conn, "r1", &summary).unwrap();
        let (run, events, feedback) = get_run(&conn, "r1").unwrap().unwrap();
        assert_eq!(run.status, "completed");
        assert_eq!(run.duration_ms, Some(50));
        assert_eq!(run.last_event_at, 150);
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].seq, 1);
        assert!(feedback.is_empty());
    }

    #[test]
    fn feedback_and_export_and_clear_and_interrupted() {
        let conn = memory_db();
        begin_run(&conn, &sample_run("r1")).unwrap();
        begin_run(&conn, &sample_run("r2")).unwrap();
        append_events(&conn, "r1", &[event("r1", 1, 110, "run.started")]).unwrap();
        add_feedback(
            &conn,
            &AssistantFeedback {
                id: "f1".into(),
                run_id: "r1".into(),
                message_id: Some("m1".into()),
                rating: "down".into(),
                reason: Some("wrong_answer".into()),
                note: None,
                created_at: 120,
            },
        )
        .unwrap();
        let jsonl = export_jsonl(&conn, None, 10).unwrap();
        assert!(jsonl.contains("\"type\":\"run\""));
        assert!(jsonl.contains("\"type\":\"event\""));
        assert!(jsonl.contains("\"type\":\"feedback\""));
        assert_eq!(mark_interrupted(&conn).unwrap(), 2);
        let (run, _, _) = get_run(&conn, "r1").unwrap().unwrap();
        assert_eq!(run.status, "interrupted");
        assert_eq!(run.ended_at, Some(run.last_event_at));
        assert_eq!(clear_before(&conn, 200).unwrap(), 2);
        assert!(get_run(&conn, "r1").unwrap().is_none());
    }

    #[test]
    fn list_runs_filter_and_cursor() {
        let conn = memory_db();
        let mut a = sample_run("a");
        a.started_at = 100;
        let mut b = sample_run("b");
        b.started_at = 200;
        b.status = "failed".into();
        begin_run(&conn, &a).unwrap();
        begin_run(&conn, &b).unwrap();
        assert_eq!(list_runs(&conn, None, 10, None).unwrap().len(), 2);
        assert_eq!(list_runs(&conn, Some("failed"), 10, None).unwrap().len(), 1);
        assert_eq!(list_runs(&conn, None, 10, Some(200)).unwrap().len(), 1);
    }

    #[test]
    fn export_matches_evolve_contract() {
        let conn = memory_db();
        let mut r = sample_run("r1");
        r.duration_ms = Some(1000);
        begin_run(&conn, &r).unwrap();
        let mut e = event("r1", 1, 110, "tool.started");
        e.payload_json = r#"{"name":"search","argsHash":"a1"}"#.into();
        append_events(&conn, "r1", &[e]).unwrap();
        add_feedback(
            &conn,
            &AssistantFeedback {
                id: "f1".into(),
                run_id: "r1".into(),
                message_id: None,
                rating: "down".into(),
                reason: None,
                note: None,
                created_at: 120,
            },
        )
        .unwrap();
        let jsonl = export_jsonl(&conn, None, 10).unwrap();
        // run 行 snake_case（对齐 DB 列与 metrics 口径）
        assert!(jsonl.contains("\"needs_recall\":1"));
        assert!(jsonl.contains("\"duration_ms\":1000"));
        assert!(!jsonl.contains("needsRecall"));
        // event 行 camelCase + payload 还原为对象
        assert!(jsonl.contains("\"runId\":\"r1\""));
        assert!(jsonl.contains("\"eventType\":\"tool.started\""));
        assert!(jsonl.contains("\"payload\":{\""));
        assert!(jsonl.contains("\"argsHash\":\"a1\""));
        // feedback 行 snake_case run_id
        assert!(jsonl.contains("\"run_id\":\"r1\""));
    }
}

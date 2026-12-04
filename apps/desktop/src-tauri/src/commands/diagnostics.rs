//! Native command adapters: diagnostics.
use crate::assistant_trace;
use crate::runtime_trace;
use crate::{now_millis, AppState};
use std::fs;
use std::path::Path;

fn sanitize_perf(value: &str) -> String {
    value
        .replace('"', "'")
        .replace(['\n', '\r'], " ")
        .chars()
        .take(200)
        .collect()
}

fn append_perf(data_dir: &Path, kind: &str, ms: f64, detail: Option<&str>) -> Result<(), String> {
    let dir = data_dir.join("logs");
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let detail = detail
        .map(|value| format!(",\"detail\":\"{}\"", sanitize_perf(value)))
        .unwrap_or_default();
    let line = format!(
        "{{\"at\":{},\"kind\":\"{}\",\"ms\":{:.1}{}}}\n",
        now_millis(),
        sanitize_perf(kind),
        ms,
        detail
    );
    use std::io::Write;
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("perf.log"))
        .map_err(|error| error.to_string())?;
    file.write_all(line.as_bytes())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn log_perf(
    state: tauri::State<'_, AppState>,
    kind: String,
    ms: f64,
    detail: Option<String>,
) -> Result<(), String> {
    append_perf(&state.data_dir, &kind, ms, detail.as_deref())
}

#[tauri::command]
pub(crate) fn runtime_trace_record(
    state: tauri::State<'_, AppState>,
    entry: runtime_trace::TraceEntry,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    runtime_trace::record_trace(&conn, &entry)
}

#[tauri::command]
pub(crate) fn runtime_trace_list(
    state: tauri::State<'_, AppState>,
    kind: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<runtime_trace::TraceEntry>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    runtime_trace::list_traces(&conn, kind.as_deref(), limit.unwrap_or(100))
}

#[tauri::command]
pub(crate) fn runtime_trace_clear(
    state: tauri::State<'_, AppState>,
    kind: Option<String>,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    runtime_trace::clear_traces(&conn, kind.as_deref())
}

#[tauri::command]
pub(crate) fn eval_run_record(
    state: tauri::State<'_, AppState>,
    run: runtime_trace::EvalRun,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    runtime_trace::record_eval_run(&conn, &run)
}

#[tauri::command]
pub(crate) fn eval_run_list(
    state: tauri::State<'_, AppState>,
    suite: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<runtime_trace::EvalRun>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    runtime_trace::list_eval_runs(&conn, suite.as_deref(), limit.unwrap_or(100))
}

#[tauri::command]
pub(crate) fn trace_begin(
    state: tauri::State<'_, AppState>,
    run: assistant_trace::AssistantRun,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    assistant_trace::begin_run(&conn, &run)
}

#[tauri::command]
pub(crate) fn trace_append(
    state: tauri::State<'_, AppState>,
    run_id: String,
    events: Vec<assistant_trace::TraceEventInput>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let rows: Vec<assistant_trace::AssistantRunEvent> =
        events.into_iter().map(|e| e.into_event(&run_id)).collect();
    assistant_trace::append_events(&conn, &run_id, &rows)
}

#[tauri::command]
pub(crate) fn trace_finish(
    state: tauri::State<'_, AppState>,
    run_id: String,
    summary: assistant_trace::RunSummary,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    assistant_trace::finish_run(&conn, &run_id, &summary)
}

#[tauri::command]
pub(crate) fn assistant_trace_list(
    state: tauri::State<'_, AppState>,
    status: Option<String>,
    limit: Option<i64>,
    cursor: Option<i64>,
) -> Result<Vec<assistant_trace::AssistantRun>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    assistant_trace::list_runs(&conn, status.as_deref(), limit.unwrap_or(100), cursor)
}

#[tauri::command]
pub(crate) fn assistant_trace_get(
    state: tauri::State<'_, AppState>,
    run_id: String,
) -> Result<Option<assistant_trace::AssistantRunDetail>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    Ok(
        assistant_trace::get_run(&conn, &run_id)?.map(|(run, events, feedback)| {
            assistant_trace::AssistantRunDetail {
                run,
                events,
                feedback,
            }
        }),
    )
}

#[tauri::command]
pub(crate) fn assistant_trace_feedback(
    state: tauri::State<'_, AppState>,
    feedback: assistant_trace::AssistantFeedback,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    assistant_trace::add_feedback(&conn, &feedback)
}

#[tauri::command]
pub(crate) fn assistant_trace_export(
    state: tauri::State<'_, AppState>,
    status: Option<String>,
    limit: Option<i64>,
) -> Result<String, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let manifest =
        serde_json::json!({"type":"manifest","schema":1,"appVersion":env!("CARGO_PKG_VERSION")});
    let body = assistant_trace::export_jsonl(&conn, status.as_deref(), limit.unwrap_or(1000))?;
    Ok(format!("{manifest}\n{body}"))
}

#[tauri::command]
pub(crate) fn assistant_trace_clear(
    state: tauri::State<'_, AppState>,
    before_ms: i64,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    assistant_trace::clear_before(&conn, before_ms)
}

#[cfg(test)]
mod perf_tests {
    use super::*;

    #[test]
    fn appends_sanitized_perf_lines() {
        let root = std::env::temp_dir().join(format!(
            "glossa-perf-{}-{}",
            std::process::id(),
            now_millis()
        ));
        append_perf(&root, "open", 123.46, Some("format=epub bytes=54532098")).unwrap();
        append_perf(&root, "bad\"kind", 1.0, Some("quote\"detail\nnext")).unwrap();

        let text = fs::read_to_string(root.join("logs").join("perf.log")).unwrap();
        assert!(text.contains("\"kind\":\"open\""));
        assert!(text.contains("\"ms\":123.5"));
        assert!(text.contains("\"kind\":\"bad'kind\""));
        assert!(text.contains("quote'detail next"));
        let _ = fs::remove_dir_all(&root);
    }
}

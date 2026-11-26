//! Native command adapters: assistant.
use crate::assistant_jobs;
use crate::db;
use crate::{now_millis, AppState};

#[tauri::command]
pub(crate) fn assistant_session_ensure(
    state: tauri::State<'_, AppState>,
    id: String,
    scope: String,
    book_id: Option<String>,
    title: Option<String>,
) -> Result<db::AssistantSession, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::ensure_assistant_session(&conn, &id, &scope, book_id.as_deref(), title.as_deref())
}

#[tauri::command]
pub(crate) fn assistant_message_append(
    state: tauri::State<'_, AppState>,
    message: db::NewAssistantMessage,
) -> Result<db::AssistantMessage, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::append_assistant_message(&conn, &message)
}

#[tauri::command]
pub(crate) fn assistant_messages_list(
    state: tauri::State<'_, AppState>,
    session_id: String,
    limit: Option<usize>,
) -> Result<Vec<db::AssistantMessage>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_assistant_messages(&conn, &session_id, limit.unwrap_or(500))
}

#[tauri::command]
pub(crate) fn assistant_session_mode_state_get(
    state: tauri::State<'_, AppState>,
    session_id: String,
) -> Result<Option<String>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::get_assistant_session_mode_state(&conn, &session_id)
}

#[tauri::command]
pub(crate) fn assistant_session_mode_state_set(
    state: tauri::State<'_, AppState>,
    session_id: String,
    mode_state_json: Option<String>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::set_assistant_session_mode_state(&conn, &session_id, mode_state_json.as_deref())
}

#[tauri::command]
pub(crate) fn assistant_episode_get(
    state: tauri::State<'_, AppState>,
    session_id: String,
) -> Result<Option<db::AssistantEpisode>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::get_assistant_episode(&conn, &session_id)
}

#[tauri::command]
pub(crate) fn assistant_episode_upsert(
    state: tauri::State<'_, AppState>,
    episode: db::UpsertAssistantEpisode,
) -> Result<db::AssistantEpisode, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::upsert_assistant_episode(&conn, &episode)
}

#[tauri::command]
pub(crate) fn assistant_memories_list(
    state: tauri::State<'_, AppState>,
    scope: String,
    book_id: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<db::AssistantMemory>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_assistant_memories(&conn, &scope, book_id.as_deref(), limit.unwrap_or(20))
}

#[tauri::command]
pub(crate) fn assistant_memory_upsert(
    state: tauri::State<'_, AppState>,
    memory: db::UpsertAssistantMemory,
) -> Result<db::AssistantMemory, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::upsert_assistant_memory(&conn, &memory)
}

#[tauri::command]
pub(crate) fn assistant_memory_delete(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::delete_assistant_memory(&conn, &id)
}

#[tauri::command]
pub(crate) fn assistant_memories_list_deleted(
    state: tauri::State<'_, AppState>,
    scope: String,
    book_id: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<db::AssistantMemory>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_deleted_assistant_memories(&conn, &scope, book_id.as_deref(), limit.unwrap_or(20))
}

#[tauri::command]
pub(crate) fn assistant_memories_touch(
    state: tauri::State<'_, AppState>,
    ids: Vec<String>,
    now: i64,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::touch_assistant_memories(&conn, &ids, now)
}

#[tauri::command]
pub(crate) fn assistant_memories_archive(
    state: tauri::State<'_, AppState>,
    before: i64,
    max_use: Option<i64>,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::archive_stale_assistant_memories(&conn, before, max_use.unwrap_or(1))
}

#[tauri::command]
pub(crate) fn assistant_consolidation_enqueue(
    state: tauri::State<'_, AppState>,
    session_id: String,
    book_id: Option<String>,
    scope: String,
    due_at: i64,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    assistant_jobs::enqueue(
        &conn,
        &session_id,
        book_id.as_deref(),
        &scope,
        due_at,
        now_millis(),
    )
}

#[tauri::command]
pub(crate) fn assistant_consolidation_due(
    state: tauri::State<'_, AppState>,
    now: i64,
    limit: Option<usize>,
) -> Result<Vec<assistant_jobs::ConsolidationJob>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    assistant_jobs::list_due(
        &conn,
        now,
        limit.unwrap_or(5),
        assistant_jobs::MAX_CONSOLIDATION_ATTEMPTS,
    )
}

#[tauri::command]
pub(crate) fn assistant_consolidation_finish(
    state: tauri::State<'_, AppState>,
    session_id: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    assistant_jobs::finish(&conn, &session_id)
}

#[tauri::command]
pub(crate) fn assistant_consolidation_retry(
    state: tauri::State<'_, AppState>,
    session_id: String,
    error: String,
    retry_at: i64,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    assistant_jobs::retry(&conn, &session_id, &error, retry_at, now_millis())
}

#[tauri::command]
pub(crate) fn assistant_consolidation_stats(
    state: tauri::State<'_, AppState>,
) -> Result<assistant_jobs::ConsolidationStats, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    assistant_jobs::stats(&conn, assistant_jobs::MAX_CONSOLIDATION_ATTEMPTS)
}

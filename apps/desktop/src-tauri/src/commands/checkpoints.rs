//! Native command adapters: checkpoints.
use crate::db;
use crate::AppState;

#[tauri::command]
pub(crate) fn checkpoint_put(
    state: tauri::State<'_, AppState>,
    checkpoint: db::NewCheckpoint,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::checkpoint_put(&conn, &checkpoint)
}

#[tauri::command]
pub(crate) fn checkpoint_get(
    state: tauri::State<'_, AppState>,
    thread_id: String,
    checkpoint_ns: String,
    checkpoint_id: String,
) -> Result<Option<db::CheckpointRecord>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::checkpoint_get(&conn, &thread_id, &checkpoint_ns, &checkpoint_id)
}

#[tauri::command]
pub(crate) fn checkpoint_latest(
    state: tauri::State<'_, AppState>,
    thread_id: String,
    checkpoint_ns: String,
) -> Result<Option<db::CheckpointRecord>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::checkpoint_latest(&conn, &thread_id, &checkpoint_ns)
}

#[tauri::command]
pub(crate) fn checkpoint_list(
    state: tauri::State<'_, AppState>,
    thread_id: String,
    checkpoint_ns: String,
    before: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<db::CheckpointRecord>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::checkpoint_list(
        &conn,
        &thread_id,
        &checkpoint_ns,
        before.as_deref(),
        limit.unwrap_or(20),
    )
}

#[tauri::command]
pub(crate) fn checkpoint_put_write(
    state: tauri::State<'_, AppState>,
    write: db::NewCheckpointWrite,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::checkpoint_put_write(&conn, &write)
}

#[tauri::command]
pub(crate) fn checkpoint_list_writes(
    state: tauri::State<'_, AppState>,
    thread_id: String,
    checkpoint_ns: String,
    checkpoint_id: String,
) -> Result<Vec<db::CheckpointWriteRecord>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::checkpoint_list_writes(&conn, &thread_id, &checkpoint_ns, &checkpoint_id)
}

#[tauri::command]
pub(crate) fn checkpoint_delete_thread(
    state: tauri::State<'_, AppState>,
    thread_id: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::checkpoint_delete_thread(&conn, &thread_id)
}

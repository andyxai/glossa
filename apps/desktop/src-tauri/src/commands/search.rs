//! Native command adapters: search.
use crate::db;
use crate::AppState;

#[tauri::command]
pub(crate) fn search_library(
    state: tauri::State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<db::LibrarySearchHit>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::search_library(&conn, &query, limit.unwrap_or(30))
}

#[tauri::command]
pub(crate) fn search_index_health(
    state: tauri::State<'_, AppState>,
) -> Result<db::SearchIndexHealth, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::search_index_health(&conn)
}

#[tauri::command]
pub(crate) fn rebuild_search_index(
    state: tauri::State<'_, AppState>,
) -> Result<db::SearchIndexHealth, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::rebuild_search_index(&conn)
}

//! Native command adapters: reading.
use crate::artifacts;
use crate::db;
use crate::AppState;

#[tauri::command]
pub(crate) fn replace_chapters(
    state: tauri::State<'_, AppState>,
    book_id: String,
    extract_version: i64,
    chapters: Vec<db::NewChapter>,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let before = db::chapter_signature(&conn, &book_id)?;
    let replaced = db::replace_chapters(&conn, &book_id, extract_version, &chapters)?;
    let after = db::chapter_signature(&conn, &book_id)?;
    artifacts::mark_stale_after_replace(&conn, "book", &book_id, &before, &after)?;
    Ok(replaced)
}

#[tauri::command]
pub(crate) fn list_chapters(
    state: tauri::State<'_, AppState>,
    book_id: String,
) -> Result<Vec<db::Chapter>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_chapters(&conn, &book_id)
}

#[tauri::command]
pub(crate) fn chapter_text(
    state: tauri::State<'_, AppState>,
    chapter_id: String,
) -> Result<Option<String>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::get_chapter_text(&conn, &chapter_id)
}

#[tauri::command]
pub(crate) fn search_chapters(
    state: tauri::State<'_, AppState>,
    book_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<db::ChapterSearchHit>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::search_chapters(&conn, &book_id, &query, limit.unwrap_or(20))
}

#[tauri::command]
pub(crate) fn replace_chunks(
    state: tauri::State<'_, AppState>,
    book_id: String,
    split_version: i64,
    model_version: String,
    chunks: Vec<db::NewChunk>,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let before = db::chunk_signature(&conn, &book_id)?;
    let replaced = db::replace_chunks(&conn, &book_id, split_version, &model_version, &chunks)?;
    let after = db::chunk_signature(&conn, &book_id)?;
    // 首次建立索引不算来源变化；重切后按证据快照逐条判定是否过期。
    if !before.is_empty() && before != after {
        artifacts::propagate_chunk_reindex(&conn, &book_id)?;
    }
    Ok(replaced)
}

#[tauri::command]
pub(crate) fn upsert_chunk_vectors(
    state: tauri::State<'_, AppState>,
    model_version: String,
    vectors: Vec<db::ChunkVectorInput>,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::upsert_chunk_vectors(&conn, &model_version, &vectors)
}

#[tauri::command]
pub(crate) fn search_chunks_fts(
    state: tauri::State<'_, AppState>,
    book_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<db::ChunkHit>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::search_chunks_fts(&conn, &book_id, &query, limit.unwrap_or(20))
}

#[tauri::command]
pub(crate) fn search_chunks_vector(
    state: tauri::State<'_, AppState>,
    book_id: String,
    query: Vec<f32>,
    limit: Option<usize>,
) -> Result<Vec<db::ChunkHit>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::search_chunks_vector(&conn, &book_id, &query, limit.unwrap_or(20))
}

#[tauri::command]
pub(crate) fn chunks_by_ids(
    state: tauri::State<'_, AppState>,
    chunk_ids: Vec<String>,
) -> Result<Vec<db::ChunkRecord>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::chunks_by_ids(&conn, &chunk_ids)
}

#[tauri::command]
pub(crate) fn chunk_index_status(
    state: tauri::State<'_, AppState>,
    book_id: String,
) -> Result<db::ChunkIndexStatus, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::chunk_index_status(&conn, &book_id)
}

#[tauri::command]
pub(crate) fn list_chunk_anchors(
    state: tauri::State<'_, AppState>,
    book_id: String,
) -> Result<Vec<db::ChunkAnchor>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_chunk_anchors(&conn, &book_id)
}

#[tauri::command]
pub(crate) fn chunk_context(
    state: tauri::State<'_, AppState>,
    book_id: String,
    cfi: String,
    before: Option<usize>,
    after: Option<usize>,
) -> Result<Option<db::ChunkContext>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let before = before.unwrap_or(600).clamp(0, 4000);
    let after = after.unwrap_or(900).clamp(0, 4000);
    db::chunk_context(&conn, &book_id, &cfi, before, after)
}

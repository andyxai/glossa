//! Native command adapters: translation.
use crate::translation;
use crate::AppState;

#[tauri::command]
pub(crate) fn translation_cache_lookup(
    state: tauri::State<'_, AppState>,
    query: translation::TranslationCacheQuery,
) -> Result<Option<translation::CachedTranslation>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    translation::lookup(&conn, &query)
}

#[tauri::command]
pub(crate) fn translation_cache_store(
    state: tauri::State<'_, AppState>,
    entry: translation::TranslationCacheEntry,
) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    translation::store(&conn, &entry)?;
    Ok(true)
}

#[tauri::command]
pub(crate) fn clear_translation_cache(
    state: tauri::State<'_, AppState>,
    book_id: Option<String>,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    translation::clear(&conn, book_id.as_deref())
}

#[tauri::command]
pub(crate) fn translation_cache_section(
    state: tauri::State<'_, AppState>,
    query: translation::SectionCacheQuery,
) -> Result<Vec<translation::SectionCacheEntry>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    translation::section_entries(&conn, &query)
}

#[tauri::command]
pub(crate) fn translation_chapter_status_get(
    state: tauri::State<'_, AppState>,
    book_id: String,
    section_index: i64,
    target_lang: String,
    provider: String,
) -> Result<Option<String>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    translation::chapter_status(&conn, &book_id, section_index, &target_lang, &provider)
}

#[tauri::command]
pub(crate) fn translation_chapter_status_set(
    state: tauri::State<'_, AppState>,
    book_id: String,
    section_index: i64,
    target_lang: String,
    provider: String,
    status: String,
) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    translation::set_chapter_status(
        &conn,
        &book_id,
        section_index,
        &target_lang,
        &provider,
        &status,
    )?;
    Ok(true)
}

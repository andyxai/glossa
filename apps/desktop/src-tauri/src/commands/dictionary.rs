//! Native command adapters: dictionary.
use crate::book_files::safe_file_name;
use crate::db;
use crate::definition;
use crate::dict;
use crate::AppState;
use std::fs;
use std::path::PathBuf;
use tauri::Emitter;
#[cfg(feature = "ai")]
use tauri::Manager;

#[tauri::command]
pub(crate) fn available_dictionary_packages(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<crate::dictionary_packs::AvailablePackage>, String> {
    #[cfg(feature = "ai")]
    {
        crate::dictionary_packs::available(&state)
    }
    #[cfg(not(feature = "ai"))]
    {
        let _ = state;
        Ok(Vec::new())
    }
}

#[tauri::command]
pub(crate) async fn install_dictionary_package(
    app: tauri::AppHandle,
    id: String,
) -> Result<(), String> {
    #[cfg(feature = "ai")]
    {
        tauri::async_runtime::spawn_blocking(move || crate::dictionary_packs::install(&app, &id))
            .await
            .map_err(|_| "dictionary-package-storage".to_string())?
            .map_err(str::to_string)
    }
    #[cfg(not(feature = "ai"))]
    {
        let _ = (app, id);
        Err("dictionary-package-unavailable".into())
    }
}

#[tauri::command]
pub(crate) fn cancel_dictionary_package(app: tauri::AppHandle, id: String) -> bool {
    #[cfg(feature = "ai")]
    {
        app.state::<crate::dictionary_packs::Downloads>()
            .cancel(&id)
    }
    #[cfg(not(feature = "ai"))]
    {
        let _ = (app, id);
        false
    }
}

#[tauri::command]
pub(crate) fn list_dictionaries(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<db::Dictionary>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_dictionaries(&conn)
}

#[tauri::command]
pub(crate) fn lookup(
    state: tauri::State<'_, AppState>,
    candidates: Vec<String>,
    lang: Option<String>,
    prefix: bool,
    book_id: Option<String>,
) -> Result<db::LookupResponse, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    dict::lookup(
        &conn,
        &state.data_dir,
        &state.resource_dir,
        &candidates,
        lang.as_deref(),
        prefix,
        book_id.as_deref(),
    )
}

#[tauri::command]
pub(crate) fn knowledge_lookup(
    state: tauri::State<'_, AppState>,
    candidates: Vec<String>,
    book_id: Option<String>,
    limit: Option<u32>,
) -> Result<definition::KnowledgeLookupResponse, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    definition::lookup(&conn, &candidates, book_id.as_deref(), limit)
}

#[tauri::command]
pub(crate) fn list_lookup_history(
    state: tauri::State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<db::LookupHistoryEntry>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_lookup_history(&conn, limit.unwrap_or(20))
}

#[tauri::command]
pub(crate) fn clear_lookup_history(state: tauri::State<'_, AppState>) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::clear_lookup_history(&conn)
}

#[tauri::command]
pub(crate) fn set_dictionary_priority(
    state: tauri::State<'_, AppState>,
    ids: Vec<String>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::set_dictionary_priority(&conn, &ids)
}

#[tauri::command]
pub(crate) fn delete_dictionary(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let dictionary = db::delete_dictionary(&conn, &id)?;
    drop(conn);
    if !dictionary.builtin && safe_file_name(&dictionary.path) {
        let _ = fs::remove_file(state.data_dir.join("dicts").join(&dictionary.path));
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn import_dictionary(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<db::Dictionary, String> {
    let path = path.trim().to_string();
    if path.is_empty() {
        return Err("请选择 StarDict 的 .ifo 文件".to_string());
    }
    let source = PathBuf::from(path);
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let dicts_dir = data_dir.join("dicts");

    tauri::async_runtime::spawn_blocking(move || {
        let conn = db::open(&db_path)?;
        dict::import_stardict_with_progress(&conn, &source, &dicts_dir, |done| {
            let _ = app.emit("dict-import-progress", done);
        })
    })
    .await
    .map_err(|error| format!("导入任务失败：{error}"))?
}

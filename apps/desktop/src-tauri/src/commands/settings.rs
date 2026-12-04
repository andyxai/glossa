//! Native command adapters: settings.
use crate::book_files::safe_file_name;
use crate::db;
use crate::AppState;
use std::fs;
use std::path::PathBuf;
use tauri::Manager;

#[tauri::command]
pub(crate) fn get_settings(
    state: tauri::State<'_, AppState>,
    book_id: Option<String>,
) -> Result<db::SettingsPayload, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::get_settings(&conn, book_id.as_deref())
}

#[tauri::command]
pub(crate) fn set_setting(
    state: tauri::State<'_, AppState>,
    key: String,
    scope: String,
    value: serde_json::Value,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::set_setting(&conn, &key, &scope, &value)
}

#[tauri::command]
pub(crate) fn delete_setting(
    state: tauri::State<'_, AppState>,
    key: String,
    scope: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::delete_setting(&conn, &key, &scope)
}

#[tauri::command]
pub(crate) fn set_reader_settings_scope(
    state: tauri::State<'_, AppState>,
    book_id: String,
    overrides: Option<db::ReaderSettingsOverride>,
) -> Result<db::SettingsPayload, String> {
    let mut conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::set_reader_settings_scope(&mut conn, &book_id, overrides)
}

#[derive(serde::Serialize, serde::Deserialize)]
struct LicenseMeta {
    title: String,
    file: String,
}

#[derive(serde::Serialize)]
pub(crate) struct LicenseEntry {
    title: String,
    body: String,
}

#[tauri::command]
pub(crate) fn list_licenses(app: tauri::AppHandle) -> Result<Vec<LicenseEntry>, String> {
    let resource_dir = app
        .path()
        .resource_dir()
        .map_err(|error| format!("定位资源目录失败：{error}"))?;
    let candidates = [
        resource_dir.join("resources").join("licenses"),
        resource_dir.join("licenses"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("licenses"),
    ];
    let Some(dir) = candidates.into_iter().find(|path| path.is_dir()) else {
        return Err("未找到随包许可文本".into());
    };
    let manifest = fs::read_to_string(dir.join("manifest.json"))
        .map_err(|error| format!("读取许可索引失败：{error}"))?;
    let metas: Vec<LicenseMeta> =
        serde_json::from_str(&manifest).map_err(|error| format!("解析许可索引失败：{error}"))?;
    let mut entries = Vec::with_capacity(metas.len());
    for meta in metas {
        if !safe_file_name(&meta.file) {
            continue;
        }
        let body = fs::read_to_string(dir.join(&meta.file))
            .map_err(|error| format!("读取许可文本失败：{error}"))?;
        entries.push(LicenseEntry {
            title: meta.title,
            body,
        });
    }
    Ok(entries)
}

#[tauri::command]
pub(crate) async fn system_locale(window: tauri::Window) -> Option<String> {
    #[cfg(target_os = "android")]
    if let Ok(locale) =
        super::reader_platform::invoke_android_reader(window, "systemLocale", serde_json::json!({}))
            .await
    {
        if let Some(tag) = locale.as_str() {
            return Some(tag.to_owned());
        }
    }
    #[cfg(not(target_os = "android"))]
    let _ = window;
    sys_locale::get_locale()
}

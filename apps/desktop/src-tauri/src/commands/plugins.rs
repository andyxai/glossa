//! Native command adapters: plugins.
use crate::learning_records;
use crate::plugin_store;
use crate::plugins;
use crate::AppState;
use std::path::Path;

#[tauri::command]
pub(crate) fn plugin_manual_install_allowed() -> bool {
    plugins::manual_install_allowed()
}

#[tauri::command]
pub(crate) fn plugin_inspect_zip(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<plugins::InspectedPackage, String> {
    plugins::inspect(&state.data_dir, Path::new(&path))
}

#[tauri::command]
pub(crate) fn plugin_commit_zip(
    state: tauri::State<'_, AppState>,
    request_id: String,
    manifest_sha256: String,
) -> Result<plugins::InstalledPlugin, String> {
    plugins::commit(&state.data_dir, &request_id, &manifest_sha256)
}

#[tauri::command]
pub(crate) fn plugin_git_inspect(
    state: tauri::State<'_, AppState>,
    url: String,
    git_ref: String,
) -> Result<plugins::GitRepoInspection, String> {
    plugins::git_inspect(&state.data_dir, &url, &git_ref)
}

#[tauri::command]
pub(crate) fn plugin_git_commit(
    state: tauri::State<'_, AppState>,
    request_id: String,
    subdir: String,
) -> Result<plugins::InstalledPlugin, String> {
    plugins::commit_git(&state.data_dir, &request_id, &subdir)
}

#[tauri::command]
pub(crate) fn plugin_local_inspect(path: String) -> Result<plugins::LocalRepoInspection, String> {
    plugins::local_inspect(&path)
}

#[tauri::command]
pub(crate) fn plugin_local_commit(
    state: tauri::State<'_, AppState>,
    path: String,
    subdir: String,
    manifest_sha256: String,
    content_digest: String,
) -> Result<plugins::InstalledPlugin, String> {
    plugins::local_commit(
        &state.data_dir,
        &path,
        &subdir,
        &manifest_sha256,
        &content_digest,
    )
}

#[tauri::command]
pub(crate) fn plugin_cancel_staging(
    state: tauri::State<'_, AppState>,
    request_id: String,
) -> Result<(), String> {
    plugins::cancel_staging(&state.data_dir, &request_id)
}

#[tauri::command]
pub(crate) fn plugin_list_installed(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<plugins::InstalledPlugin>, String> {
    plugins::list(&state.data_dir)
}

#[tauri::command]
pub(crate) fn plugin_uninstall(
    state: tauri::State<'_, AppState>,
    id: String,
    delete_data: bool,
) -> Result<(), String> {
    {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        learning_records::cleanup_records(&conn, &id, delete_data)?;
    }
    plugins::uninstall(&state.data_dir, &id, delete_data)
}

#[tauri::command]
pub(crate) fn plugin_rollback(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<plugins::InstalledPlugin, String> {
    plugins::rollback(&state.data_dir, &id)
}

#[tauri::command]
pub(crate) fn plugin_orphan_data(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<plugins::OrphanData>, String> {
    plugins::list_orphan_data(&state.data_dir)
}

#[tauri::command]
pub(crate) fn plugin_delete_orphan_data(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    plugins::delete_orphan_data(&state.data_dir, &id)
}

#[tauri::command]
pub(crate) fn plugin_read_manifest(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    plugins::read_manifest(&state.data_dir, &id)
}

#[tauri::command]
pub(crate) fn plugin_storage_get(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    key: String,
) -> Result<Option<serde_json::Value>, String> {
    let _gate = state
        .plugin_data_gate
        .read()
        .map_err(|_| "插件数据忙".to_string())?;
    let _guard = state
        .plugin_storage
        .lock()
        .map_err(|_| "插件存储忙".to_string())?;
    plugins::storage_get(&state.data_dir, &plugin_id, &key)
}

#[tauri::command]
pub(crate) fn plugin_storage_set(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    key: String,
    value: serde_json::Value,
) -> Result<(), String> {
    let _gate = state
        .plugin_data_gate
        .read()
        .map_err(|_| "插件数据忙".to_string())?;
    let _guard = state
        .plugin_storage
        .lock()
        .map_err(|_| "插件存储忙".to_string())?;
    plugins::storage_set(&state.data_dir, &plugin_id, &key, value)
}

#[tauri::command]
pub(crate) fn plugin_storage_remove(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    key: String,
) -> Result<bool, String> {
    let _gate = state
        .plugin_data_gate
        .read()
        .map_err(|_| "插件数据忙".to_string())?;
    let _guard = state
        .plugin_storage
        .lock()
        .map_err(|_| "插件存储忙".to_string())?;
    plugins::storage_remove(&state.data_dir, &plugin_id, &key)
}

#[tauri::command]
pub(crate) fn plugin_store_info(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
) -> Result<plugin_store::StoreInfo, String> {
    let _gate = state
        .plugin_data_gate
        .read()
        .map_err(|_| "插件数据忙".to_string())?;
    plugin_store::info(&state.data_dir, &plugin_id)
}

#[tauri::command]
pub(crate) fn plugin_store_exec(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    sql: String,
    params: Vec<serde_json::Value>,
) -> Result<plugin_store::ExecResult, String> {
    let _gate = state
        .plugin_data_gate
        .read()
        .map_err(|_| "插件数据忙".to_string())?;
    plugin_store::exec(&state.data_dir, &plugin_id, &sql, &params)
}

#[tauri::command]
pub(crate) fn plugin_store_query(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    sql: String,
    params: Vec<serde_json::Value>,
    limit: Option<usize>,
) -> Result<plugin_store::QueryResult, String> {
    let _gate = state
        .plugin_data_gate
        .read()
        .map_err(|_| "插件数据忙".to_string())?;
    plugin_store::query(&state.data_dir, &plugin_id, &sql, &params, limit)
}

#[tauri::command]
pub(crate) fn plugin_store_batch(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    statements: Vec<plugin_store::Statement>,
) -> Result<Vec<plugin_store::ExecResult>, String> {
    let _gate = state
        .plugin_data_gate
        .read()
        .map_err(|_| "插件数据忙".to_string())?;
    plugin_store::batch(&state.data_dir, &plugin_id, &statements)
}

pub(crate) fn plugin_asset_response(
    data_dir: &Path,
    uri: &tauri::http::Uri,
) -> tauri::http::Response<Vec<u8>> {
    match plugins::asset_for_uri(data_dir, uri.host(), uri.path()) {
        Ok((bytes, mime, html)) => {
            let mut builder = tauri::http::Response::builder()
                .status(200)
                .header("Content-Type", mime)
                .header("Cache-Control", "no-store")
                .header("X-Content-Type-Options", "nosniff");
            if html {
                builder = builder.header("Content-Security-Policy", plugins::plugin_csp());
            }
            builder
                .body(bytes)
                .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
        }
        Err(message) => tauri::http::Response::builder()
            .status(404)
            .header("Content-Type", "text/plain; charset=utf-8")
            .body(message.into_bytes())
            .unwrap_or_else(|_| tauri::http::Response::new(Vec::new())),
    }
}

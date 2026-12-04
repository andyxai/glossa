//! Native command adapters: knowledge-pack.
use crate::knowledge_pack;
use crate::{reject_on_mobile, AppState};

#[tauri::command]
pub(crate) fn knowledge_pack_export(
    state: tauri::State<'_, AppState>,
    domain_id: String,
) -> Result<String, String> {
    reject_on_mobile("导出领域包")?;
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_pack::export_domain_pack(&conn, &domain_id)
}

#[tauri::command]
pub(crate) fn knowledge_pack_import(
    state: tauri::State<'_, AppState>,
    json: String,
    mode: Option<String>,
) -> Result<knowledge_pack::ImportReport, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_pack::import_domain_pack(&conn, &json, mode.as_deref().unwrap_or("rename"))
}

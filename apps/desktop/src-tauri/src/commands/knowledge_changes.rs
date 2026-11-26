//! Native command adapters: knowledge-changes.
use crate::concept_notes;
use crate::knowledge_changes;
use crate::AppState;

#[tauri::command]
pub(crate) fn knowledge_change_preview(
    state: tauri::State<'_, AppState>,
    scope: String,
    owner_id: Option<String>,
    title: String,
    intent: Option<String>,
    ops: Vec<serde_json::Value>,
    actor: Option<String>,
) -> Result<knowledge_changes::Preview, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let request = knowledge_changes::PreviewRequest {
        title,
        intent: intent.unwrap_or_default(),
        actor: actor.unwrap_or_else(|| "user".to_string()),
        scope,
        owner_id: owner_id.unwrap_or_default(),
        session_id: None,
        message_id: None,
        ops: serde_json::from_value(serde_json::Value::Array(ops))
            .map_err(|error| format!("变更操作不合法：{error}"))?,
    };
    knowledge_changes::preview_changes(&conn, &request)
}

#[tauri::command]
pub(crate) fn knowledge_change_apply(
    state: tauri::State<'_, AppState>,
    id: String,
    base_hash: String,
    confirmed: Option<bool>,
) -> Result<knowledge_changes::ApplyResult, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_changes::apply_changes(&conn, &id, &base_hash, confirmed.unwrap_or(false))
}

#[tauri::command]
pub(crate) fn knowledge_change_revert(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<knowledge_changes::RevertResult, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_changes::revert_changes(&conn, &id)
}

#[tauri::command]
pub(crate) fn knowledge_conflict_list(
    state: tauri::State<'_, AppState>,
    scope: String,
    owner_id: Option<String>,
    status: Option<String>,
) -> Result<Vec<knowledge_changes::ConflictRow>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_changes::list_conflicts(
        &conn,
        &scope,
        owner_id.as_deref().unwrap_or(""),
        status.as_deref(),
    )
}

#[tauri::command]
pub(crate) fn knowledge_conflict_resolve(
    state: tauri::State<'_, AppState>,
    id: String,
    resolution_json: String,
) -> Result<knowledge_changes::ConflictRow, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_changes::resolve_conflict(&conn, &id, &resolution_json)
}

#[tauri::command]
pub(crate) fn concept_note_get(
    state: tauri::State<'_, AppState>,
    entity_id: String,
    book_id: String,
) -> Result<Option<concept_notes::ConceptNote>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    Ok(concept_notes::get_concept_note(&conn, &entity_id, &book_id))
}

#[tauri::command]
pub(crate) fn concept_note_set(
    state: tauri::State<'_, AppState>,
    entity_id: String,
    book_id: String,
    definition: Option<String>,
    example: Option<String>,
) -> Result<concept_notes::ConceptNote, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    concept_notes::set_concept_note(
        &conn,
        &entity_id,
        &book_id,
        definition.as_deref(),
        example.as_deref(),
    )
}

#[tauri::command]
pub(crate) fn concept_note_delete(
    state: tauri::State<'_, AppState>,
    entity_id: String,
    book_id: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    concept_notes::delete_concept_note(&conn, &entity_id, &book_id)
}

#[tauri::command]
pub(crate) fn concept_note_list(
    state: tauri::State<'_, AppState>,
    book_id: String,
) -> Result<Vec<concept_notes::ConceptNote>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    Ok(concept_notes::list_concept_notes(&conn, &book_id))
}

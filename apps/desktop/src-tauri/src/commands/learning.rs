//! Native command adapters: learning.
use crate::artifacts;
use crate::learning_records;
use crate::AppState;

#[tauri::command]
pub(crate) fn plugin_dataset_register(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    datasets: Vec<learning_records::DatasetDeclaration>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    learning_records::register_datasets(&conn, &plugin_id, &datasets)
}

#[tauri::command]
pub(crate) fn learning_record_upsert(
    state: tauri::State<'_, AppState>,
    record: learning_records::LearningRecord,
) -> Result<learning_records::LearningRecord, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    learning_records::upsert_record(&conn, &record)
}

#[tauri::command]
pub(crate) fn learning_record_list(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    dataset_id: String,
    scope: Option<String>,
    owner_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<learning_records::LearningRecord>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    learning_records::list_records(
        &conn,
        &plugin_id,
        &dataset_id,
        scope.as_deref(),
        owner_id.as_deref(),
        limit.unwrap_or(100),
    )
}

#[tauri::command]
pub(crate) fn learning_record_get(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    dataset_id: String,
    id: String,
) -> Result<Option<learning_records::LearningRecord>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    learning_records::get_record(&conn, &plugin_id, &dataset_id, &id)
}

#[tauri::command]
pub(crate) fn learning_record_delete(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    dataset_id: String,
    id: String,
) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    learning_records::delete_record(&conn, &plugin_id, &dataset_id, &id)
}

#[tauri::command]
pub(crate) fn learning_records_export(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    dataset_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    learning_records::export_records(&conn, &plugin_id, dataset_id.as_deref())
}

#[tauri::command]
pub(crate) fn artifact_proposal_propose(
    state: tauri::State<'_, AppState>,
    input: artifacts::ArtifactProposalInput,
) -> Result<artifacts::ArtifactProposal, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    artifacts::propose(&conn, &input)
}

#[tauri::command]
pub(crate) fn artifact_proposal_get(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    id: String,
) -> Result<Option<artifacts::ArtifactProposal>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    artifacts::get_proposal(&conn, &plugin_id, &id)
}

#[tauri::command]
pub(crate) fn artifact_proposal_list(
    state: tauri::State<'_, AppState>,
    plugin_id: Option<String>,
    statuses: Option<Vec<String>>,
    limit: Option<i64>,
) -> Result<Vec<artifacts::ArtifactProposal>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    artifacts::list_proposals(
        &conn,
        plugin_id.as_deref(),
        &statuses.unwrap_or_default(),
        limit.unwrap_or(100),
    )
}

#[tauri::command]
pub(crate) fn artifact_proposal_request_commit(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    id: String,
    expected_revision: String,
) -> Result<artifacts::ArtifactProposal, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    artifacts::request_commit(&conn, &plugin_id, &id, &expected_revision)
}

#[tauri::command]
pub(crate) fn artifact_proposal_commit(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    id: String,
    expected_revision: String,
    input_hash: String,
) -> Result<artifacts::ArtifactProposal, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    artifacts::commit_proposal(&conn, &plugin_id, &id, &expected_revision, &input_hash)
}

#[tauri::command]
pub(crate) fn artifact_proposal_discard(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    id: String,
) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    artifacts::discard_proposal(&conn, &plugin_id, &id)
}

#[tauri::command]
pub(crate) fn artifact_list(
    state: tauri::State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<artifacts::Artifact>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    artifacts::list_artifacts(&conn, limit.unwrap_or(100))
}

#[tauri::command]
pub(crate) fn artifact_events(
    state: tauri::State<'_, AppState>,
    artifact_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<artifacts::ArtifactEvent>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    artifacts::list_events(&conn, artifact_id.as_deref(), limit.unwrap_or(50))
}

#[tauri::command]
pub(crate) fn artifact_revise(
    state: tauri::State<'_, AppState>,
    id: String,
    expected_revision: String,
    fallback: String,
) -> Result<artifacts::Artifact, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    artifacts::revise_artifact(&conn, &id, &expected_revision, &fallback)
}

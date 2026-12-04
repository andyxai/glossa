//! Native command adapters: domain.
use crate::commands::knowledge::parse_rules_json;
use crate::domain_mastery;
use crate::knowledge_domain;
use crate::{now_millis, reject_on_mobile, AppState};

#[tauri::command]
pub(crate) fn domain_create(
    state: tauri::State<'_, AppState>,
    name: String,
    description: Option<String>,
    rules_json: Option<String>,
) -> Result<knowledge_domain::Domain, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let input = knowledge_domain::NewDomain {
        name,
        description: description.unwrap_or_default(),
        rules: parse_rules_json(rules_json)?,
        created_by: "user".to_string(),
    };
    knowledge_domain::create_domain(&conn, &input)
}

#[tauri::command]
pub(crate) fn domain_list(
    state: tauri::State<'_, AppState>,
    include_archived: Option<bool>,
) -> Result<Vec<knowledge_domain::Domain>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::list_domains(&conn, include_archived.unwrap_or(false))
}

#[tauri::command]
pub(crate) fn domain_get(
    state: tauri::State<'_, AppState>,
    domain_id: String,
) -> Result<knowledge_domain::Domain, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::get_domain(&conn, &domain_id)?
        .ok_or_else(|| format!("领域不存在：{domain_id}"))
}

#[tauri::command]
pub(crate) fn domain_rules_update(
    state: tauri::State<'_, AppState>,
    domain_id: String,
    rules_json: String,
) -> Result<knowledge_domain::Domain, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let rules = parse_rules_json(Some(rules_json))?;
    knowledge_domain::update_domain_rules(&conn, &domain_id, &rules)
}

#[tauri::command]
pub(crate) fn domain_archive(
    state: tauri::State<'_, AppState>,
    domain_id: String,
    archived: Option<bool>,
) -> Result<knowledge_domain::Domain, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::archive_domain(&conn, &domain_id, archived.unwrap_or(true))
}

#[tauri::command]
pub(crate) fn domain_delete(
    state: tauri::State<'_, AppState>,
    domain_id: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::delete_domain(&conn, &domain_id)
}

#[tauri::command]
pub(crate) fn domain_book_add(
    state: tauri::State<'_, AppState>,
    domain_id: String,
    book_id: String,
    role: Option<String>,
    weight: Option<f64>,
) -> Result<knowledge_domain::DomainBook, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::add_domain_book(
        &conn,
        &domain_id,
        &book_id,
        role.as_deref().unwrap_or("core"),
        weight.unwrap_or(1.0),
    )
}

#[tauri::command]
pub(crate) fn domain_book_remove(
    state: tauri::State<'_, AppState>,
    domain_id: String,
    book_id: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::remove_domain_book(&conn, &domain_id, &book_id).map(|_| ())
}

#[tauri::command]
pub(crate) fn domain_book_list(
    state: tauri::State<'_, AppState>,
    domain_id: String,
) -> Result<Vec<knowledge_domain::DomainBook>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::list_domain_books(&conn, &domain_id)
}

#[tauri::command]
pub(crate) fn domain_concept_set(
    state: tauri::State<'_, AppState>,
    domain_id: String,
    entity_id: String,
    mode: String,
    note: Option<String>,
) -> Result<knowledge_domain::DomainConcept, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::set_domain_concept(&conn, &domain_id, &entity_id, &mode, note.as_deref())
}

#[tauri::command]
pub(crate) fn domain_concept_remove(
    state: tauri::State<'_, AppState>,
    domain_id: String,
    entity_id: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::remove_domain_concept(&conn, &domain_id, &entity_id).map(|_| ())
}

#[tauri::command]
pub(crate) fn domain_concept_list(
    state: tauri::State<'_, AppState>,
    domain_id: String,
) -> Result<Vec<knowledge_domain::DomainConcept>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::list_domain_concepts(&conn, &domain_id)
}

#[tauri::command]
pub(crate) fn domain_topic_list(
    state: tauri::State<'_, AppState>,
    domain_id: String,
) -> Result<Vec<knowledge_domain::DomainTopic>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::list_domain_topics(&conn, &domain_id)
}

#[tauri::command]
pub(crate) fn domain_page_list(
    state: tauri::State<'_, AppState>,
    domain_id: String,
) -> Result<Vec<knowledge_domain::DomainPage>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::list_domain_pages(&conn, &domain_id)
}

#[tauri::command]
pub(crate) fn domain_page_get(
    state: tauri::State<'_, AppState>,
    domain_id: String,
    path: String,
) -> Result<knowledge_domain::DomainPage, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::get_domain_page(&conn, &domain_id, &path)?
        .ok_or_else(|| "页面不存在".to_string())
}

#[tauri::command]
pub(crate) fn domain_job_list(
    state: tauri::State<'_, AppState>,
    domain_id: String,
) -> Result<Vec<knowledge_domain::DomainJob>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::list_domain_jobs(&conn, &domain_id)
}

#[tauri::command]
pub(crate) fn domain_page_upsert(
    state: tauri::State<'_, AppState>,
    input: knowledge_domain::NewDomainPage,
) -> Result<knowledge_domain::DomainPage, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::upsert_domain_page(&conn, &input)
}

#[tauri::command]
pub(crate) fn domain_topic_upsert(
    state: tauri::State<'_, AppState>,
    input: knowledge_domain::NewDomainTopic,
) -> Result<knowledge_domain::DomainTopic, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::upsert_domain_topic(&conn, &input)
}

#[tauri::command]
pub(crate) fn domain_job_create(
    state: tauri::State<'_, AppState>,
    input: knowledge_domain::NewDomainJob,
) -> Result<knowledge_domain::DomainJob, String> {
    reject_on_mobile("领域编译")?;
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::create_domain_job(&conn, &input)
}

#[tauri::command]
pub(crate) fn domain_job_update(
    state: tauri::State<'_, AppState>,
    id: String,
    update: knowledge_domain::DomainJobUpdate,
) -> Result<knowledge_domain::DomainJob, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::update_domain_job(&conn, &id, &update)
}

#[tauri::command]
pub(crate) fn domain_stale_mark(
    state: tauri::State<'_, AppState>,
    domain_id: String,
    path: Option<String>,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::mark_domain_stale(&conn, &domain_id, path.as_deref())
}

#[tauri::command]
pub(crate) fn domain_compile_snapshot(
    state: tauri::State<'_, AppState>,
    domain_id: String,
) -> Result<knowledge_domain::CompileSnapshot, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::compile_snapshot(&conn, &domain_id)
}

#[tauri::command]
pub(crate) fn domain_compile_commit(
    state: tauri::State<'_, AppState>,
    input: knowledge_domain::CompileCommitInput,
) -> Result<knowledge_domain::CompileCommitResult, String> {
    reject_on_mobile("领域编译")?;
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    knowledge_domain::commit_domain_compile(&conn, &input)
}

#[tauri::command]
pub(crate) fn domain_mastery_view(
    state: tauri::State<'_, AppState>,
    domain_id: String,
) -> Result<domain_mastery::DomainMastery, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    domain_mastery::domain_mastery(&conn, &domain_id)
}

#[tauri::command]
pub(crate) fn domain_review_queue(
    state: tauri::State<'_, AppState>,
    domain_id: String,
    limit: Option<i64>,
) -> Result<Vec<domain_mastery::DomainReviewItem>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    domain_mastery::list_domain_review_queue(&conn, &domain_id, now_millis(), limit.unwrap_or(50))
}

#[tauri::command]
pub(crate) fn domain_question_preferences(
    state: tauri::State<'_, AppState>,
    entity_id: String,
) -> Result<domain_mastery::QuestionPreferences, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    domain_mastery::question_preferences_for_entity(&conn, &entity_id)
}

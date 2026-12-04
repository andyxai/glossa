//! Native command adapters: knowledge.
use crate::db;
use crate::knowledge_domain;
use crate::knowledge_search;
use crate::AppState;
use rusqlite::OptionalExtension;

#[tauri::command]
pub(crate) fn upsert_entities(
    state: tauri::State<'_, AppState>,
    entities: Vec<db::NewEntityRecord>,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::upsert_entities(&conn, &entities)
}

#[tauri::command]
pub(crate) fn upsert_relations(
    state: tauri::State<'_, AppState>,
    relations: Vec<db::NewRelationRecord>,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::upsert_relations(&conn, &relations)
}

#[tauri::command]
pub(crate) fn upsert_concept_cards(
    state: tauri::State<'_, AppState>,
    cards: Vec<db::NewConceptCard>,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::upsert_concept_cards(&conn, &cards)
}

#[tauri::command]
pub(crate) fn list_entities(
    state: tauri::State<'_, AppState>,
    book_id: String,
) -> Result<Vec<db::EntitySummary>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_entities(&conn, &book_id)
}

#[tauri::command]
pub(crate) fn list_merged_entities(
    state: tauri::State<'_, AppState>,
    book_id: String,
) -> Result<Vec<db::MergedEntitySummary>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_merged_entities(&conn, &book_id)
}

#[tauri::command]
pub(crate) fn undo_entity_merge(
    state: tauri::State<'_, AppState>,
    book_id: String,
    id: String,
) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::undo_entity_merge(&conn, &book_id, &id)
}

#[tauri::command]
pub(crate) fn list_concept_cards(
    state: tauri::State<'_, AppState>,
    book_id: String,
) -> Result<Vec<db::ConceptCard>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_concept_cards(&conn, &book_id)
}

#[tauri::command]
pub(crate) fn list_cross_book_concept_cards(
    state: tauri::State<'_, AppState>,
    book_id: String,
) -> Result<Vec<db::CrossBookConceptCard>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_cross_book_concept_cards(&conn, &book_id)
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct KnowledgePageDto {
    path: String,
    title: String,
    content: String,
    anchors: Vec<String>,
    stale: bool,
    truncated: bool,
    original_chars: usize,
    folded: bool,
}

const KNOWLEDGE_PAGE_CHAR_LIMIT: usize = 40_000;

fn knowledge_anchors(content: &str) -> Vec<String> {
    content
        .lines()
        .filter_map(|line| {
            let trimmed = line.trim_start();
            if !trimmed.starts_with('#') {
                return None;
            }
            let title = trimmed.trim_start_matches('#').trim();
            if title.is_empty() {
                None
            } else {
                Some(title.to_string())
            }
        })
        .take(200)
        .collect()
}

fn knowledge_page_dto(path: &str, title: &str, content: &str, stale: bool) -> KnowledgePageDto {
    let original_chars = content.chars().count();
    let truncated = original_chars > KNOWLEDGE_PAGE_CHAR_LIMIT;
    let body = if truncated {
        content.chars().take(KNOWLEDGE_PAGE_CHAR_LIMIT).collect()
    } else {
        content.to_string()
    };
    KnowledgePageDto {
        path: path.to_string(),
        title: title.to_string(),
        anchors: knowledge_anchors(&body),
        content: body,
        stale,
        truncated,
        original_chars,
        folded: false,
    }
}

pub(crate) fn parse_rules_json(raw: Option<String>) -> Result<serde_json::Value, String> {
    match raw {
        None => Ok(serde_json::json!({})),
        Some(text) if text.trim().is_empty() => Ok(serde_json::json!({})),
        Some(text) => {
            serde_json::from_str(&text).map_err(|error| format!("领域规则不是合法 JSON：{error}"))
        }
    }
}

#[tauri::command]
pub(crate) fn knowledge_search(
    state: tauri::State<'_, AppState>,
    scope: String,
    owner_id: Option<String>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<knowledge_search::SearchHit>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    Ok(knowledge_search::search(
        &conn,
        &scope,
        owner_id.as_deref().unwrap_or(""),
        &query,
        limit.unwrap_or(20),
    ))
}

#[tauri::command]
pub(crate) fn knowledge_page_read(
    state: tauri::State<'_, AppState>,
    scope: String,
    owner_id: Option<String>,
    path: String,
    reader_cfi: Option<String>,
    reading_progress: Option<f64>,
) -> Result<KnowledgePageDto, String> {
    let _ = (reader_cfi, reading_progress);
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let owner = owner_id.as_deref().unwrap_or("").trim();
    let relative = path.trim();
    if relative.is_empty() {
        return Err("页面路径不能为空".to_string());
    }
    match scope.as_str() {
        "book" => {
            if owner.is_empty() {
                return Err("按书读取需要 bookId".to_string());
            }
            let row: Option<(Option<String>, Option<String>, i64)> = conn
                .query_row(
                    "SELECT w.title, w.content, w.stale FROM wiki_pages w
                     JOIN active_books b ON b.id = w.book_id WHERE w.book_id = ?1 AND w.path = ?2",
                    rusqlite::params![owner, relative],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()
                .map_err(|error| format!("读取 wiki 页失败：{error}"))?;
            let (title, content, stale) = row.ok_or_else(|| "页面不存在".to_string())?;
            Ok(knowledge_page_dto(
                relative,
                title.as_deref().unwrap_or(relative),
                content.as_deref().unwrap_or(""),
                stale != 0,
            ))
        }
        "domain" => {
            if owner.is_empty() {
                return Err("按领域读取需要 domainId".to_string());
            }
            let page = knowledge_domain::get_domain_page(&conn, owner, relative)?
                .ok_or_else(|| "页面不存在".to_string())?;
            Ok(knowledge_page_dto(
                &page.path,
                page.title.as_deref().unwrap_or(&page.path),
                &page.content,
                page.stale,
            ))
        }
        _ => {
            if !owner.is_empty() {
                let row: Option<(Option<String>, Option<String>, i64)> = conn
                    .query_row(
                        "SELECT w.title, w.content, w.stale FROM wiki_pages w
                         JOIN active_books b ON b.id = w.book_id WHERE w.book_id = ?1 AND w.path = ?2",
                        rusqlite::params![owner, relative],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                    )
                    .optional()
                    .map_err(|error| format!("读取 wiki 页失败：{error}"))?;
                if let Some((title, content, stale)) = row {
                    return Ok(knowledge_page_dto(
                        relative,
                        title.as_deref().unwrap_or(relative),
                        content.as_deref().unwrap_or(""),
                        stale != 0,
                    ));
                }
            }
            let page: Option<(Option<String>, String, i64)> = conn
                .query_row(
                    "SELECT title, content, stale FROM visible_domain_pages WHERE path = ?1
                     ORDER BY updated_at DESC LIMIT 1",
                    rusqlite::params![relative],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()
                .map_err(|error| format!("读取领域页失败：{error}"))?;
            let (title, content, stale) = page.ok_or_else(|| "页面不存在".to_string())?;
            Ok(knowledge_page_dto(
                relative,
                title.as_deref().unwrap_or(relative),
                &content,
                stale != 0,
            ))
        }
    }
}

/// 助手侧工具名与前端读页命令同义，保留两个入口避免两侧改名。
#[tauri::command]
pub(crate) fn knowledge_read_page(
    state: tauri::State<'_, AppState>,
    scope: String,
    owner_id: Option<String>,
    path: String,
    reader_cfi: Option<String>,
    reading_progress: Option<f64>,
) -> Result<KnowledgePageDto, String> {
    knowledge_page_read(state, scope, owner_id, path, reader_cfi, reading_progress)
}

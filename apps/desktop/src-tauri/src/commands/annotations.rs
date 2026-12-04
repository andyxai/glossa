//! Native command adapters: annotations.
use crate::db;
use crate::export;
use crate::external_import;
use crate::AppState;
use std::fs;
use tauri::AppHandle;

#[cfg(target_os = "android")]
use super::android_document::{content_uri, open_for_read};
use super::exports::write_export_text;
#[cfg(target_os = "android")]
use std::io::Read;

#[tauri::command]
pub(crate) fn list_bookmarks(
    state: tauri::State<'_, AppState>,
    book_id: String,
) -> Result<Vec<db::Bookmark>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_bookmarks(&conn, &book_id)
}

#[tauri::command]
pub(crate) fn add_bookmark(
    state: tauri::State<'_, AppState>,
    book_id: String,
    cfi: String,
    fraction: f64,
    chapter: Option<String>,
    label: String,
) -> Result<db::Bookmark, String> {
    let label: String = label.trim().chars().take(120).collect();
    if label.is_empty() {
        return Err("书签名称不能为空".to_string());
    }
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::insert_bookmark(
        &conn,
        &db::NewBookmark {
            book_id: &book_id,
            cfi: &cfi,
            fraction,
            chapter: chapter.as_deref(),
            label: &label,
        },
    )
}

#[tauri::command]
pub(crate) fn rename_bookmark(
    state: tauri::State<'_, AppState>,
    id: String,
    label: String,
) -> Result<(), String> {
    let label: String = label.trim().chars().take(120).collect();
    if label.is_empty() {
        return Err("书签名称不能为空".to_string());
    }
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::rename_bookmark(&conn, &id, &label)
}

#[tauri::command]
pub(crate) fn delete_bookmark(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::delete_bookmark(&conn, &id)
}

pub(crate) fn is_allowed(value: &str, allowed: &[&str]) -> bool {
    allowed.contains(&value)
}

fn take_chars(value: &str, limit: usize) -> String {
    value.trim().chars().take(limit).collect()
}

#[tauri::command]
pub(crate) fn list_annotations(
    state: tauri::State<'_, AppState>,
    book_id: String,
) -> Result<Vec<db::Annotation>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_annotations(&conn, &book_id)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) fn add_annotation(
    state: tauri::State<'_, AppState>,
    book_id: String,
    cfi: String,
    section: i64,
    fraction: f64,
    chapter: Option<String>,
    quote: String,
    quote_prefix: Option<String>,
    quote_suffix: Option<String>,
    kind: String,
    style: String,
    color: String,
    note: Option<String>,
    anchor: Option<String>,
    anchor_kind: Option<String>,
) -> Result<db::Annotation, String> {
    let cfi = cfi.trim();
    if cfi.is_empty() {
        return Err("标注位置不能为空".to_string());
    }
    let quote = take_chars(&quote, 500);
    if quote.is_empty() {
        return Err("标注原文不能为空".to_string());
    }
    if !is_allowed(&kind, &["highlight", "excerpt"]) {
        return Err("未知的标注类型".to_string());
    }
    if !is_allowed(&style, &["highlight", "underline", "squiggly"]) {
        return Err("未知的标注样式".to_string());
    }
    if !is_allowed(&color, &["yellow", "green", "blue", "pink", "purple"]) {
        return Err("未知的标注颜色".to_string());
    }
    let chapter = chapter
        .map(|value| take_chars(&value, 120))
        .filter(|value| !value.is_empty());
    let quote_prefix = quote_prefix
        .map(|value| take_chars(&value, 64))
        .filter(|value| !value.is_empty());
    let quote_suffix = quote_suffix
        .map(|value| take_chars(&value, 64))
        .filter(|value| !value.is_empty());
    let note = note
        .map(|value| take_chars(&value, 4000))
        .filter(|value| !value.is_empty());
    let (anchor, anchor_kind) = export::validate_anchor(anchor.as_deref(), anchor_kind.as_deref())?;

    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::insert_annotation(
        &conn,
        &db::NewAnnotation {
            book_id: &book_id,
            cfi,
            section,
            fraction,
            chapter: chapter.as_deref(),
            quote: &quote,
            quote_prefix: quote_prefix.as_deref(),
            quote_suffix: quote_suffix.as_deref(),
            kind: &kind,
            style: &style,
            color: &color,
            note: note.as_deref(),
            anchor: anchor.as_deref(),
            anchor_kind: anchor_kind.as_deref(),
        },
    )
}

#[tauri::command]
pub(crate) fn update_annotation(
    state: tauri::State<'_, AppState>,
    id: String,
    style: String,
    color: String,
    note: Option<String>,
) -> Result<(), String> {
    if !is_allowed(&style, &["highlight", "underline", "squiggly"]) {
        return Err("未知的标注样式".to_string());
    }
    if !is_allowed(&color, &["yellow", "green", "blue", "pink", "purple"]) {
        return Err("未知的标注颜色".to_string());
    }
    let note = note
        .map(|value| take_chars(&value, 4000))
        .filter(|value| !value.is_empty());
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::update_annotation(&conn, &id, &style, &color, note.as_deref())
}

#[tauri::command]
pub(crate) fn delete_annotation(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::delete_annotation(&conn, &id)
}

#[tauri::command(async)]
pub(crate) fn export_annotations(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    book_id: Option<String>,
    format: String,
    path: String,
) -> Result<usize, String> {
    if !is_allowed(&format, &["json", "md"]) {
        return Err("不支持的导出格式".to_string());
    }
    let path = path.trim();
    if path.is_empty() {
        return Err("导出路径不能为空".to_string());
    }
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let (content, count) = if format == "md" {
        export::export_markdown(&conn, book_id.as_deref())?
    } else {
        export::export_json(&conn, book_id.as_deref())?
    };
    drop(conn);
    write_export_text(&app, path, &content)?;
    Ok(count)
}

fn read_annotation_text(_app: &AppHandle, path: &str) -> Result<String, String> {
    #[cfg(target_os = "android")]
    if let Some(uri) = content_uri(path) {
        let mut data = String::new();
        open_for_read(_app, uri)
            .map_err(|error| format!("无法打开所选标注文件：{error}"))?
            .read_to_string(&mut data)
            .map_err(|error| format!("读取导入文件失败：{error}"))?;
        return Ok(data);
    }
    fs::read_to_string(path).map_err(|error| format!("读取导入文件失败：{error}"))
}

#[tauri::command(async)]
pub(crate) fn import_annotations(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<export::ImportSummary, String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("导入路径不能为空".to_string());
    }
    let data = read_annotation_text(&app, path)?;
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    export::import_json(&conn, &data)
}

#[tauri::command(async)]
pub(crate) fn import_external_annotations(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    path: String,
    source: Option<String>,
) -> Result<external_import::ExternalImportReport, String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("导入路径不能为空".to_string());
    }
    if let Some(source) = source.as_deref() {
        if !matches!(source, "readwise" | "weread" | "foliate") {
            return Err("不支持的导入来源".to_string());
        }
    }
    let data = read_annotation_text(&app, path)?;
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    external_import::import_external(&conn, &data, source.as_deref())
}

#[tauri::command]
pub(crate) fn resolve_external_conflict(
    state: tauri::State<'_, AppState>,
    id: String,
    action: String,
) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    external_import::resolve_conflict(&conn, &id, &action)
}

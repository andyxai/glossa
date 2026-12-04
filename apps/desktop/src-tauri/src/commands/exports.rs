//! Native command adapters: exports.
use crate::commands::annotations::is_allowed;
use crate::export;
use crate::export_formats;
use crate::{system_opener, AppState};
use base64::Engine;
use std::fs;
use tauri::AppHandle;

#[cfg(target_os = "android")]
use super::android_document::{content_uri, open_for_write};
#[cfg(target_os = "android")]
use std::io::Write;

#[tauri::command]
pub(crate) fn render_annotations(
    state: tauri::State<'_, AppState>,
    book_id: Option<String>,
    format: String,
) -> Result<String, String> {
    if !is_allowed(&format, &["json", "md"]) {
        return Err("不支持的导出格式".to_string());
    }
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let (content, _) = if format == "md" {
        export::export_markdown(&conn, book_id.as_deref())?
    } else {
        export::export_json(&conn, book_id.as_deref())?
    };
    Ok(content)
}

#[tauri::command(async)]
pub(crate) fn write_text_file(app: AppHandle, path: String, content: String) -> Result<(), String> {
    write_export_text(&app, &path, &content)
}

pub(super) fn write_export_text(_app: &AppHandle, path: &str, content: &str) -> Result<(), String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("导出路径不能为空".to_string());
    }
    #[cfg(target_os = "android")]
    if let Some(uri) = content_uri(path) {
        return write_document(_app, uri, content.as_bytes());
    }
    fs::write(path, content).map_err(|error| format!("写入导出文件失败：{error}"))
}

#[cfg(target_os = "android")]
fn write_document(app: &AppHandle, uri: url::Url, bytes: &[u8]) -> Result<(), String> {
    let mut target =
        open_for_write(app, uri).map_err(|error| format!("无法打开所选导出位置：{error}"))?;
    target
        .write_all(bytes)
        .and_then(|_| target.flush())
        .map_err(|error| format!("写入导出文件失败：{error}"))
}

/// 二进制导出。桌面文件用 `.partial` 原子替换，Android 文档由系统提供方写入。
#[tauri::command(async)]
pub(crate) fn write_binary_file(
    _app: AppHandle,
    path: String,
    data_base64: String,
) -> Result<(), String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("导出路径不能为空".to_string());
    }
    // base64 膨胀约 4/3；先按上限拒绝，避免为超大载荷分配解码缓冲。
    let max_encoded = export::MAX_EXPORT_BINARY_BYTES / 3 * 4 + 8;
    if data_base64.len() > max_encoded {
        return Err("导出文件超过 64 MiB 上限".to_string());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|_| "导出内容不是合法的 base64".to_string())?;
    #[cfg(target_os = "android")]
    if let Some(uri) = content_uri(path) {
        if bytes.len() > export::MAX_EXPORT_BINARY_BYTES {
            return Err("导出文件超过 64 MiB 上限".to_string());
        }
        return write_document(&_app, uri, &bytes);
    }
    export::write_binary_atomic(path, &bytes)
}

/// 四期 S2-2：按 target 生成文本导出内容；落盘仍走 `write_text_file`。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RenderedExport {
    content: String,
    count: usize,
    /// Readwise 中因书名与文件名都为空而跳过的行数；其余格式恒为 0。
    skipped: usize,
}

/// 四期 S2-2/S2-3/S2-4：内置导出格式。Anki/Readwise 返回 CSV 文本；
/// Obsidian 返回 zip 的 base64 与条数（前端解码后走 `write_binary_file`）。
#[tauri::command]
pub(crate) fn render_export(
    state: tauri::State<'_, AppState>,
    book_id: Option<String>,
    format: String,
) -> Result<RenderedExport, String> {
    if !is_allowed(&format, &["anki", "obsidian", "readwise"]) {
        return Err("不支持的导出格式".to_string());
    }
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let mut skipped = 0;
    let (content, count) = match format.as_str() {
        "obsidian" => {
            let (date, stamp) = export_formats::local_export_stamp(&conn);
            let (bytes, count) =
                export_formats::render_obsidian_zip(&conn, book_id.as_deref(), &date, &stamp)?;
            if bytes.len() > export::MAX_EXPORT_BINARY_BYTES {
                return Err("导出文件超过 64 MiB 上限".to_string());
            }
            (
                base64::engine::general_purpose::STANDARD.encode(bytes),
                count,
            )
        }
        "readwise" => {
            let (content, count, skipped_rows) =
                export_formats::render_readwise_csv(&conn, book_id.as_deref())?;
            skipped = skipped_rows;
            (content, count)
        }
        _ => export_formats::render_anki_csv(&conn, book_id.as_deref())?,
    };
    Ok(RenderedExport {
        content,
        count,
        skipped,
    })
}

/// 四期 S2-5：导出前统计，供导出确认对话框使用。
#[tauri::command]
pub(crate) fn export_stats(
    state: tauri::State<'_, AppState>,
    book_id: Option<String>,
) -> Result<export::ExportStats, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    export::export_stats(&conn, book_id.as_deref())
}

/// 四期 S2-5：导出完成后在文件管理器中定位文件所在目录。
#[tauri::command]
pub(crate) fn reveal_export_file(path: String) -> Result<(), String> {
    let target = std::path::Path::new(path.trim());
    if !target.is_absolute() {
        return Err("导出路径必须是绝对路径".to_string());
    }
    if !target.is_file() {
        return Err("导出文件不存在".to_string());
    }
    let parent = target
        .parent()
        .filter(|value| value.is_dir())
        .ok_or_else(|| "导出目录不存在".to_string())?;
    std::process::Command::new(system_opener())
        .arg(parent)
        .spawn()
        .map_err(|error| format!("打开导出目录失败：{error}"))?;
    Ok(())
}

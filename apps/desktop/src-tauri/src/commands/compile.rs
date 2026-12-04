//! Native command adapters: compile.
use crate::db;
use crate::{reject_on_mobile, AppState};
use std::fs;
use std::path::PathBuf;

/// 编译续编缓存：按任务隔离，完成后清理；键只允许文件名安全字符。
fn compile_cache_path(state: &AppState, job_id: &str, key: &str) -> Result<PathBuf, String> {
    let safe = |value: &str| {
        !value.is_empty()
            && value.len() <= 128
            && value
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
    };
    if !safe(job_id) || !safe(key) {
        return Err("编译缓存标识无效".to_string());
    }
    Ok(state
        .data_dir
        .join("compile-cache")
        .join(job_id)
        .join(format!("{key}.json")))
}

#[tauri::command]
pub(crate) fn compile_cache_read(
    state: tauri::State<'_, AppState>,
    job_id: String,
    key: String,
) -> Result<Option<String>, String> {
    let path = compile_cache_path(&state, &job_id, &key)?;
    if !path.is_file() {
        return Ok(None);
    }
    fs::read_to_string(&path)
        .map(Some)
        .map_err(|error| format!("读取编译缓存失败：{error}"))
}

#[tauri::command]
pub(crate) fn compile_cache_write(
    state: tauri::State<'_, AppState>,
    job_id: String,
    key: String,
    content: String,
) -> Result<(), String> {
    let path = compile_cache_path(&state, &job_id, &key)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建编译缓存目录失败：{error}"))?;
    }
    fs::write(&path, content).map_err(|error| format!("写入编译缓存失败：{error}"))
}

#[tauri::command]
pub(crate) fn compile_cache_clear(
    state: tauri::State<'_, AppState>,
    job_id: String,
) -> Result<(), String> {
    let path = compile_cache_path(&state, &job_id, "keep")?;
    let dir = path
        .parent()
        .ok_or_else(|| "编译缓存路径无效".to_string())?;
    if dir.is_dir() {
        fs::remove_dir_all(dir).map_err(|error| format!("清理编译缓存失败：{error}"))?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn compile_unit_read(
    state: tauri::State<'_, AppState>,
    run_id: String,
    unit_id: String,
    unit_hash: String,
) -> Result<Option<String>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::compile_unit_read(&conn, &run_id, &unit_id, &unit_hash)
}

#[tauri::command]
pub(crate) fn compile_unit_write(
    state: tauri::State<'_, AppState>,
    run_id: String,
    unit_id: String,
    book_id: String,
    unit_hash: String,
    artifact_json: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::compile_unit_write(
        &conn,
        &run_id,
        &unit_id,
        &book_id,
        &unit_hash,
        &artifact_json,
    )
}

#[tauri::command]
pub(crate) fn compile_unit_clear(
    state: tauri::State<'_, AppState>,
    run_id: String,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::compile_unit_clear(&conn, &run_id)
}

#[tauri::command]
pub(crate) fn compile_publish(
    state: tauri::State<'_, AppState>,
    input: db::CompilePublishInput,
) -> Result<i64, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let page_ids = db::compile_publish(&conn, &input)?;
    for page_id in page_ids {
        // 索引与发布解耦：失败不回滚已提交的版本，启动回填会补齐。
        if let Err(error) = crate::knowledge_search::index_wiki_page(&conn, &page_id) {
            eprintln!("重建 wiki 检索索引失败：{error}");
        }
    }
    Ok(input.version)
}

#[tauri::command]
pub(crate) fn create_compile_job(
    state: tauri::State<'_, AppState>,
    job: db::NewCompileJob,
) -> Result<db::CompileJob, String> {
    reject_on_mobile("知识库编译")?;
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::create_compile_job(&conn, &job)
}

#[tauri::command]
pub(crate) fn update_compile_job(
    state: tauri::State<'_, AppState>,
    id: String,
    update: db::CompileJobUpdate,
) -> Result<db::CompileJob, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::update_compile_job(&conn, &id, &update)
}

#[tauri::command]
pub(crate) fn get_compile_job(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<Option<db::CompileJob>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::compile_job(&conn, &id)
}

#[tauri::command]
pub(crate) fn compile_events_list(
    state: tauri::State<'_, AppState>,
    job_id: String,
) -> Result<Vec<db::CompileEvent>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::compile_events(&conn, &job_id)
}

#[tauri::command]
pub(crate) fn list_compile_jobs(
    state: tauri::State<'_, AppState>,
    book_id: String,
) -> Result<Vec<db::CompileJob>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_compile_jobs(&conn, &book_id)
}

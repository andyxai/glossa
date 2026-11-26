//! Native command adapters: wiki.
use crate::chapter_record;
use crate::db;
use crate::wiki_fs;
use crate::{system_opener, AppState};
use std::fs;

#[tauri::command]
pub(crate) fn upsert_wiki_page(
    state: tauri::State<'_, AppState>,
    page: db::NewWikiPage,
) -> Result<db::WikiPage, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::upsert_wiki_page(&conn, &page)
}

#[tauri::command]
pub(crate) fn upsert_chapter_record(
    state: tauri::State<'_, AppState>,
    record: chapter_record::NewChapterRecord,
) -> Result<chapter_record::ChapterRecord, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    chapter_record::upsert_chapter_record(&conn, &record)
}

#[tauri::command]
pub(crate) fn get_chapter_record(
    state: tauri::State<'_, AppState>,
    chapter_id: String,
) -> Result<Option<chapter_record::ChapterRecord>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    chapter_record::get_chapter_record(&conn, &chapter_id)
}

#[tauri::command]
pub(crate) fn list_chapter_records(
    state: tauri::State<'_, AppState>,
    book_id: String,
) -> Result<Vec<chapter_record::ChapterRecord>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    chapter_record::list_chapter_records(&conn, &book_id)
}

#[tauri::command]
pub(crate) fn mark_chapter_record_stale(
    state: tauri::State<'_, AppState>,
    chapter_id: String,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    chapter_record::mark_chapter_records_stale(&conn, &chapter_id)
}

#[tauri::command]
pub(crate) fn list_wiki_pages(
    state: tauri::State<'_, AppState>,
    book_id: String,
) -> Result<Vec<db::WikiPage>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_wiki_pages(&conn, &book_id)
}

/** 上次编译后用户手改过的知识页；只比对文件时间，不读正文。 */

#[tauri::command]
pub(crate) fn list_wiki_edits(
    state: tauri::State<'_, AppState>,
    book_id: String,
) -> Result<Vec<String>, String> {
    let pages = {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        db::list_wiki_pages(&conn, &book_id)?
    };
    let root = wiki_fs::book_root(&state.data_dir, &book_id)?;
    let mut edited = Vec::new();
    for page in pages {
        let target = wiki_fs::page_path(&root, &page.path)?;
        // 旧库没有同步时间时退回编译时间，兼容升级前的页面。
        if wiki_fs::user_edited_after(&target, page.file_synced_at.or(page.compiled_at)) {
            edited.push(page.path);
        }
    }
    Ok(edited)
}

#[tauri::command]
pub(crate) fn get_wiki_page(
    state: tauri::State<'_, AppState>,
    book_id: String,
    path: String,
) -> Result<Option<db::WikiPage>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::wiki_page(&conn, &book_id, &path)
}

#[tauri::command]
pub(crate) fn mark_wiki_stale(
    state: tauri::State<'_, AppState>,
    book_id: String,
    paths: Vec<String>,
) -> Result<usize, String> {
    let synced_by_path: std::collections::HashMap<String, Option<i64>> = {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        db::list_wiki_pages(&conn, &book_id)?
            .into_iter()
            .map(|page| (page.path, page.file_synced_at))
            .collect()
    };
    // 文件层是 DB 标记的镜像；缺失或不可写不影响增量编译继续。
    // 写文件会推进 mtime，只有本次没有覆盖用户内容时才把同步时间一起推进。
    let root = wiki_fs::book_root(&state.data_dir, &book_id)?;
    let mut updates = Vec::new();
    for path in &paths {
        let synced = synced_by_path.get(path).copied().flatten();
        let advance = wiki_fs::mark_stale(&root, path, synced).unwrap_or(None);
        updates.push((path.clone(), advance));
    }
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let mut marked = 0;
    for (path, synced_at) in &updates {
        marked += db::mark_wiki_stale(&conn, &book_id, path, *synced_at)?;
    }
    Ok(marked)
}

#[tauri::command]
pub(crate) fn write_wiki_file(
    state: tauri::State<'_, AppState>,
    book_id: String,
    path: String,
    content: String,
    last_synced_at: Option<i64>,
    preserve_user_edit: Option<bool>,
) -> Result<String, String> {
    let root = wiki_fs::book_root(&state.data_dir, &book_id)?;
    let outcome = wiki_fs::write_page(
        &root,
        &path,
        &content,
        last_synced_at,
        preserve_user_edit.unwrap_or(true),
    )?;
    Ok(match outcome {
        wiki_fs::WriteOutcome::Written => "written".to_string(),
        wiki_fs::WriteOutcome::SkippedUserEdit => "skipped-user-edit".to_string(),
    })
}

#[tauri::command]
pub(crate) fn read_wiki_file(
    state: tauri::State<'_, AppState>,
    book_id: String,
    path: String,
) -> Result<Option<String>, String> {
    let root = wiki_fs::book_root(&state.data_dir, &book_id)?;
    wiki_fs::read_page(&root, &path)
}

#[tauri::command]
pub(crate) fn list_wiki_versions(
    state: tauri::State<'_, AppState>,
    book_id: String,
    path: String,
) -> Result<Vec<wiki_fs::WikiVersion>, String> {
    let root = wiki_fs::book_root(&state.data_dir, &book_id)?;
    wiki_fs::list_versions(&root, &path)
}

#[tauri::command]
pub(crate) fn restore_wiki_version(
    state: tauri::State<'_, AppState>,
    book_id: String,
    path: String,
    id: String,
) -> Result<(), String> {
    let root = wiki_fs::book_root(&state.data_dir, &book_id)?;
    match wiki_fs::restore_version(&root, &path, &id)? {
        Some(_) => Ok(()),
        None => Err("版本不存在".to_string()),
    }
}

/** 因用户手改而被跳过的编译版；用户可在保留/合并/采用之间选择。 */

#[tauri::command]
pub(crate) fn list_pending_wiki(
    state: tauri::State<'_, AppState>,
    book_id: String,
) -> Result<Vec<wiki_fs::PendingWikiPage>, String> {
    let root = wiki_fs::book_root(&state.data_dir, &book_id)?;
    wiki_fs::list_pending(&root)
}

#[tauri::command]
pub(crate) fn read_pending_wiki(
    state: tauri::State<'_, AppState>,
    book_id: String,
    path: String,
) -> Result<Option<String>, String> {
    let root = wiki_fs::book_root(&state.data_dir, &book_id)?;
    wiki_fs::read_pending(&root, &path)
}

#[tauri::command]
pub(crate) fn clear_pending_wiki(
    state: tauri::State<'_, AppState>,
    book_id: String,
    path: String,
) -> Result<bool, String> {
    let root = wiki_fs::book_root(&state.data_dir, &book_id)?;
    wiki_fs::clear_pending(&root, &path)
}

/** 编译输入快照落到 raw/，只增不改；返回数据目录下的相对路径。 */

#[tauri::command]
pub(crate) fn write_compile_raw(
    state: tauri::State<'_, AppState>,
    book_id: String,
    content: String,
) -> Result<String, String> {
    wiki_fs::write_raw_snapshot(&state.data_dir, &book_id, &content)
}

#[tauri::command]
pub(crate) fn reveal_data_folder(state: tauri::State<'_, AppState>) -> Result<(), String> {
    let dir = &state.data_dir;
    fs::create_dir_all(dir).map_err(|error| format!("创建数据目录失败：{error}"))?;
    std::process::Command::new(system_opener())
        .arg(dir)
        .spawn()
        .map_err(|error| format!("打开数据目录失败：{error}"))?;
    Ok(())
}

#[tauri::command]
pub(crate) fn write_wiki_index(
    state: tauri::State<'_, AppState>,
    book_id: String,
    book_title: String,
    sections: wiki_fs::IndexSections,
    last_synced_at: Option<i64>,
    preserve_user_edit: Option<bool>,
) -> Result<String, String> {
    let root = wiki_fs::book_root(&state.data_dir, &book_id)?;
    let content = wiki_fs::render_index(&book_title, &sections);
    let outcome = wiki_fs::write_page(
        &root,
        "index.md",
        &content,
        last_synced_at,
        preserve_user_edit.unwrap_or(true),
    )?;
    Ok(match outcome {
        wiki_fs::WriteOutcome::Written => "written".to_string(),
        wiki_fs::WriteOutcome::SkippedUserEdit => "skipped-user-edit".to_string(),
    })
}

#[tauri::command]
pub(crate) fn write_wiki_entities(
    state: tauri::State<'_, AppState>,
    book_id: String,
    entities: Vec<wiki_fs::EntityFile>,
) -> Result<(), String> {
    let root = wiki_fs::book_root(&state.data_dir, &book_id)?;
    let content = wiki_fs::render_entities(entities)?;
    wiki_fs::write_page(&root, "entities.json", &content, None, false).map(|_| ())
}

#[tauri::command]
pub(crate) fn write_wiki_relations(
    state: tauri::State<'_, AppState>,
    book_id: String,
    relations: Vec<wiki_fs::RelationFile>,
) -> Result<(), String> {
    let root = wiki_fs::book_root(&state.data_dir, &book_id)?;
    let content = wiki_fs::render_relations(relations)?;
    wiki_fs::write_page(&root, "relations.json", &content, None, false).map(|_| ())
}

#[tauri::command]
pub(crate) fn cleanup_wiki_files(
    state: tauri::State<'_, AppState>,
    book_id: String,
) -> Result<usize, String> {
    let root = wiki_fs::book_root(&state.data_dir, &book_id)?;
    wiki_fs::cleanup_temp_files(&root)
}

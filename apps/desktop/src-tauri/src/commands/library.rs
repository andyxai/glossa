//! Native command adapters: library.
use crate::book_files::{delete_book_inner, safe_file_name};
use crate::db;
use crate::doc_import;
use crate::image_book;
use crate::imports::{import_book_path, validate_file_name};
use crate::origin;
use crate::reading_project;
use crate::AppState;
use base64::Engine;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

#[tauri::command]
pub(crate) fn list_books(state: tauri::State<'_, AppState>) -> Result<Vec<db::Book>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_books(&conn)
}

#[tauri::command]
pub(crate) fn set_book_shelf_flag(
    state: tauri::State<'_, AppState>,
    id: String,
    flag: db::BookShelfFlag,
    enabled: bool,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::set_book_shelf_flag(&conn, &id, flag, enabled)
}

#[tauri::command]
pub(crate) fn save_reader_passage(
    state: tauri::State<'_, AppState>,
    input: db::NewSavedPassage,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::save_passage(&conn, input)
}

#[tauri::command]
pub(crate) fn list_saved_passages(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<db::SavedPassage>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_saved_passages(&conn)
}

#[tauri::command]
pub(crate) fn remove_saved_passage(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::remove_saved_passage(&conn, &id)
}

#[tauri::command(async)]
pub(crate) fn import_book(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<db::Book, String> {
    import_book_path(&state, &path)
}

#[tauri::command(async)]
pub(crate) fn import_document(
    state: tauri::State<'_, AppState>,
    path: String,
    mode: Option<String>,
) -> Result<db::Book, String> {
    doc_import::import(&state, &path, mode.as_deref().unwrap_or("epub"))
}

#[tauri::command]
pub(crate) fn list_markdown_files(path: String) -> Result<Vec<String>, String> {
    doc_import::list_markdown_files(Path::new(&path))
}

#[tauri::command]
pub(crate) fn list_projects(state: tauri::State<'_, AppState>) -> Result<Vec<db::Project>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_projects(&conn)
}

#[tauri::command]
pub(crate) fn list_project_nodes(
    state: tauri::State<'_, AppState>,
    project_id: String,
) -> Result<Vec<db::ProjectNode>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_project_nodes(&conn, &project_id)
}

#[tauri::command]
pub(crate) fn import_project(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<reading_project::ProjectImportReport, String> {
    reading_project::import_folder(&state, &path)
}

/// 只读预览：路径由原生选择器提供，扫描本身不落库。
#[tauri::command]
pub(crate) fn scan_project_folder(
    path: String,
) -> Result<reading_project::FolderScanReport, String> {
    reading_project::scan_folder(&path)
}

#[tauri::command]
pub(crate) fn folder_scan_get(
    scan_id: String,
) -> Result<reading_project::FolderScanReport, String> {
    reading_project::scan_folder_by_id(&scan_id)
}

#[tauri::command]
pub(crate) fn learning_tool_project_import(
    state: tauri::State<'_, AppState>,
    scan_id: String,
    source_id: Option<String>,
    tool_call_id: Option<String>,
) -> Result<reading_project::ProjectToolImport, String> {
    reading_project::import_scan(
        &state,
        &scan_id,
        source_id.as_deref(),
        tool_call_id.as_deref(),
    )
}

#[tauri::command]
pub(crate) fn delete_project(
    state: tauri::State<'_, AppState>,
    project_id: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::trash_project_books(&conn, &project_id)
}

#[tauri::command]
pub(crate) fn render_document(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<doc_import::RenderedDocument, String> {
    doc_import::render_document(&state, &id)
}

#[tauri::command]
pub(crate) fn convert_book_to_epub(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<db::Book, String> {
    doc_import::convert_to_epub(&state, &id)
}

#[tauri::command]
pub(crate) async fn convert_book_to_file(
    app: tauri::AppHandle,
    id: String,
    path: String,
    target: doc_import::conversion::Target,
    pdf_markdown: Option<String>,
) -> Result<String, String> {
    use tauri::Manager;

    crate::reject_on_mobile("转换并另存书籍")?;
    tauri::async_runtime::spawn_blocking(move || {
        doc_import::conversion::save(
            &app.state::<AppState>(),
            &id,
            Path::new(&path),
            target,
            pdf_markdown.as_deref(),
        )
    })
    .await
    .map_err(|error| format!("转换任务失败：{error}"))?
}

#[tauri::command]
pub(crate) async fn ocr_setup_status(
    engine: doc_import::ocr::Engine,
) -> Result<doc_import::ocr_setup::Readiness, String> {
    crate::reject_on_mobile("检查 OCR 模型")?;
    tauri::async_runtime::spawn_blocking(move || doc_import::ocr_setup::status(engine))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn prepare_ocr(
    engine: doc_import::ocr::Engine,
    source: doc_import::ocr_setup::ModelSource,
) -> Result<(), String> {
    crate::reject_on_mobile("准备 OCR 模型")?;
    tauri::async_runtime::spawn_blocking(move || doc_import::ocr_setup::prepare(engine, source))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn check_paddleocr_runtime() -> Result<(), String> {
    crate::reject_on_mobile("检查 PaddleOCR-VL")?;
    tauri::async_runtime::spawn_blocking(doc_import::paddle::check_runtime)
        .await
        .map_err(|error| format!("检查识别运行库失败：{error}"))?
}

#[tauri::command]
pub(crate) async fn install_paddleocr_runtime() -> Result<(), String> {
    crate::reject_on_mobile("安装 PaddleOCR-VL")?;
    tauri::async_runtime::spawn_blocking(|| doc_import::paddle::install_runtime().map(|_| ()))
        .await
        .map_err(|error| format!("安装识别运行库失败：{error}"))?
}

#[tauri::command]
pub(crate) async fn recognize_book_pages(
    app: tauri::AppHandle,
    id: String,
    first_page: Option<u32>,
    last_page: Option<u32>,
    refresh: Option<bool>,
    engine: Option<doc_import::ocr::Engine>,
) -> Result<serde_json::Value, String> {
    use tauri::Manager;

    crate::reject_on_mobile("识别扫描页")?;
    let range = match (first_page, last_page) {
        (Some(first), Some(last)) => Some(first..=last),
        (None, None) => None,
        _ => return Err("识别页码范围无效".into()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        doc_import::ocr::recognize(
            &app.state::<AppState>(),
            &app.state::<doc_import::ocr::Jobs>(),
            &id,
            range,
            refresh.unwrap_or(false),
            engine.unwrap_or_default(),
        )
    })
    .await
    .map_err(|error| format!("识别任务失败：{error}"))?
}

#[tauri::command]
pub(crate) fn cancel_book_recognition(
    jobs: tauri::State<'_, doc_import::ocr::Jobs>,
    id: String,
) -> Result<(), String> {
    jobs.cancel(&id)
}

#[tauri::command]
pub(crate) fn load_ocr_review(
    state: tauri::State<'_, AppState>,
    id: String,
    engine: Option<doc_import::ocr::Engine>,
) -> Result<Option<serde_json::Value>, String> {
    doc_import::ocr::load_review(&state, &id, engine.unwrap_or_default())
}

#[tauri::command]
pub(crate) async fn save_ocr_review(
    app: tauri::AppHandle,
    id: String,
    review: serde_json::Value,
    engine: Option<doc_import::ocr::Engine>,
) -> Result<(), String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        doc_import::ocr::save_review(
            &app.state::<AppState>(),
            &id,
            &review,
            engine.unwrap_or_default(),
        )
    })
    .await
    .map_err(|error| format!("保存校对稿失败：{error}"))?
}

#[tauri::command]
pub(crate) async fn diagram_vectorization_status() -> Result<doc_import::diagram::Status, String> {
    crate::reject_on_mobile("检查插图矢量化")?;
    tauri::async_runtime::spawn_blocking(doc_import::diagram::status)
        .await
        .map_err(|error| format!("检查矢量化环境失败：{error}"))
}

#[tauri::command]
pub(crate) async fn save_vectorized_epub(
    app: tauri::AppHandle,
    id: String,
    path: String,
    blocks: Vec<doc_import::ocr::ReviewedBlock>,
) -> Result<doc_import::ocr::VectorExport, String> {
    use tauri::Manager;

    crate::reject_on_mobile("导出矢量插图 EPUB")?;
    tauri::async_runtime::spawn_blocking(move || {
        doc_import::ocr::save_vectorized_epub(
            &app.state::<AppState>(),
            &id,
            Path::new(&path),
            blocks,
        )
    })
    .await
    .map_err(|error| format!("保存任务失败：{error}"))?
}

#[tauri::command]
pub(crate) async fn save_recognized_book(
    app: tauri::AppHandle,
    id: String,
    path: String,
    target: doc_import::conversion::Target,
    blocks: Vec<doc_import::ocr::ReviewedBlock>,
) -> Result<String, String> {
    use tauri::Manager;

    crate::reject_on_mobile("另存识别结果")?;
    tauri::async_runtime::spawn_blocking(move || {
        doc_import::ocr::save(
            &app.state::<AppState>(),
            &id,
            Path::new(&path),
            target,
            blocks,
        )
    })
    .await
    .map_err(|error| format!("保存任务失败：{error}"))?
}

#[tauri::command]
pub(crate) async fn save_recognized_formats(
    app: tauri::AppHandle,
    id: String,
    directory: String,
    stem: String,
    targets: Vec<doc_import::conversion::Target>,
    blocks: Vec<doc_import::ocr::ReviewedBlock>,
) -> Result<Vec<String>, String> {
    use tauri::Manager;
    crate::reject_on_mobile("另存识别结果")?;
    tauri::async_runtime::spawn_blocking(move || {
        doc_import::ocr::save_many(
            &app.state::<AppState>(),
            &id,
            Path::new(&directory),
            &stem,
            targets,
            blocks,
        )
    })
    .await
    .map_err(|error| format!("保存任务失败：{error}"))?
}

#[tauri::command]
pub(crate) fn import_image_book(
    state: tauri::State<'_, AppState>,
    paths: Vec<String>,
    title: Option<String>,
) -> Result<db::Book, String> {
    image_book::import(&state, paths, title)
}

#[tauri::command(async)]
pub(crate) fn list_image_files(path: String) -> Result<Vec<image_book::ImageFileEntry>, String> {
    image_book::list_images_with_meta(Path::new(&path))
}

#[tauri::command(async)]
pub(crate) fn stat_image_files(paths: Vec<String>) -> Vec<image_book::ImageFileEntry> {
    image_book::stat_images(&paths)
}

#[tauri::command]
pub(crate) fn read_image_thumbnail(
    path: String,
    max_edge: Option<u32>,
) -> Result<tauri::ipc::Response, String> {
    image_book::thumbnail(Path::new(&path), max_edge.unwrap_or(320)).map(tauri::ipc::Response::new)
}

#[tauri::command]
pub(crate) fn get_image_book_info(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<Option<image_book::ImageBookManifest>, String> {
    image_book::info(&state, &id)
}

#[tauri::command]
pub(crate) fn list_book_origins(
    state: tauri::State<'_, AppState>,
) -> std::collections::HashMap<String, String> {
    origin::scan(&state.books_dir)
}

#[tauri::command]
pub(crate) fn get_book_origin(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<Option<origin::OriginManifest>, String> {
    if let Some(manifest) = origin::read(&state.books_dir.join(origin::file_name(&id)))? {
        return Ok(Some(manifest));
    }
    let legacy = state.books_dir.join(origin::legacy_image_file_name(&id));
    if legacy.is_file() {
        return Ok(Some(origin::OriginManifest {
            version: 1,
            origin: "image-book".to_string(),
            created_at: 0,
            detail: serde_json::Value::Null,
        }));
    }
    Ok(None)
}

#[tauri::command(async)]
pub(crate) fn get_book_file(
    state: tauri::State<'_, AppState>,
    id: String,
    record_open: Option<bool>,
) -> Result<tauri::ipc::Response, String> {
    let (file_name, mut file) = {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        db::require_active_book(&conn, &id)?;
        let file_name = db::file_name(&conn, &id)?.ok_or_else(|| "书籍不存在".to_string())?;
        validate_file_name(&file_name, &id)?;
        let file = fs::File::open(state.books_dir.join(&file_name))
            .map_err(|error| format!("读取书籍文件失败：{error}"))?;
        (file_name, file)
    };

    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)
        .map_err(|error| format!("读取书籍文件失败：{error}"))?;
    drop(file);

    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::require_active_book(&conn, &id)?;
    if db::file_name(&conn, &id)?.as_deref() != Some(file_name.as_str()) {
        return Err("book_not_found".into());
    }
    if record_open.unwrap_or(true) {
        db::touch_opened(&conn, &id)?;
    }
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub(crate) fn read_file_prefix(
    path: String,
    max_bytes: Option<usize>,
) -> Result<tauri::ipc::Response, String> {
    let path = PathBuf::from(path.trim());
    if path.as_os_str().is_empty() {
        return Err("文件路径不能为空".to_string());
    }
    let metadata = fs::metadata(&path).map_err(|error| format!("无法读取文件：{error}"))?;
    if !metadata.is_file() {
        return Err("请选择一个文件".to_string());
    }
    let limit = max_bytes.unwrap_or(64 * 1024).clamp(1, 8 * 1024 * 1024);
    let file = fs::File::open(&path).map_err(|error| format!("无法打开文件：{error}"))?;
    let mut buffer = Vec::new();
    file.take(limit as u64)
        .read_to_end(&mut buffer)
        .map_err(|error| format!("读取文件失败：{error}"))?;
    Ok(tauri::ipc::Response::new(buffer))
}

fn cover_extension(raw: &str) -> Option<&'static str> {
    match raw.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => Some("jpg"),
        "png" => Some("png"),
        "gif" => Some("gif"),
        "webp" => Some("webp"),
        _ => None,
    }
}

#[tauri::command]
pub(crate) fn set_cover(
    state: tauri::State<'_, AppState>,
    id: String,
    path: String,
) -> Result<db::Book, String> {
    let source = PathBuf::from(path.trim());
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .and_then(cover_extension)
        .ok_or_else(|| "封面需要是 JPG、PNG、GIF 或 WebP 图片".to_string())?;
    let metadata = fs::metadata(&source).map_err(|error| format!("无法读取封面：{error}"))?;
    if !metadata.is_file() {
        return Err("请选择一张图片".to_string());
    }
    if metadata.len() > 8 * 1024 * 1024 {
        return Err("封面图片不能超过 8MB".to_string());
    }
    let bytes = fs::read(&source).map_err(|error| format!("读取封面失败：{error}"))?;
    let valid_magic = match extension {
        "jpg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "gif" => bytes.starts_with(b"GIF8"),
        "webp" => bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        _ => false,
    };
    if !valid_magic {
        return Err("封面文件内容与扩展名不符".to_string());
    }

    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    if db::get_book(&conn, &id)?.is_none() {
        return Err("书籍不存在".to_string());
    }
    let previous = db::cover_name(&conn, &id)?;
    let cover_name = format!("{id}.{extension}");
    let destination = state.covers_dir.join(&cover_name);
    fs::write(&destination, &bytes).map_err(|error| format!("保存封面失败：{error}"))?;
    if let Err(error) = db::set_cover_name(&conn, &id, Some(&cover_name)) {
        let _ = fs::remove_file(&destination);
        return Err(error);
    }
    let updated = db::get_book(&conn, &id)?.ok_or_else(|| "书籍不存在".to_string())?;
    drop(conn);

    if let Some(previous) = previous {
        if previous != cover_name && safe_file_name(&previous) {
            let _ = fs::remove_file(state.covers_dir.join(previous));
        }
    }
    Ok(updated)
}

#[tauri::command]
pub(crate) fn get_cover(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<Option<String>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let Some(cover_name) = db::cover_name(&conn, &id)? else {
        return Ok(None);
    };

    let extension = cover_name.rsplit('.').next().unwrap_or_default();
    let mime = match extension {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        _ => return Ok(None),
    };

    let bytes = match fs::read(state.covers_dir.join(&cover_name)) {
        Ok(bytes) => bytes,
        Err(_) => return Ok(None),
    };
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(Some(format!("data:{mime};base64,{encoded}")))
}

#[tauri::command]
pub(crate) fn save_progress(
    state: tauri::State<'_, AppState>,
    id: String,
    cfi: Option<String>,
    fraction: f64,
    stable_page: Option<i64>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::save_progress(&conn, &id, cfi.as_deref(), fraction, stable_page)
}

#[tauri::command]
pub(crate) fn get_progress(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<Option<db::Progress>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::get_progress(&conn, &id)
}

#[tauri::command]
pub(crate) fn update_book(
    state: tauri::State<'_, AppState>,
    id: String,
    title: String,
    author: Option<String>,
    language: Option<String>,
) -> Result<db::Book, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("书名不能为空".to_string());
    }
    let language = language
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::update_book(&conn, &id, title, author.as_deref(), language)
}

#[tauri::command]
pub(crate) fn delete_book(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::trash_book(&conn, &id)
}

#[tauri::command]
pub(crate) fn list_trashed_books(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<db::TrashedBook>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_trashed_books(&conn)
}

#[tauri::command]
pub(crate) fn restore_trashed_book(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<db::Book, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let file = db::file_name(&conn, &id)?.ok_or_else(|| "book_not_found".to_string())?;
    validate_file_name(&file, &id)?;
    if !state.books_dir.join(file).is_file() {
        return Err("book_file_missing".into());
    }
    db::restore_trashed_book(&conn, &id)
}

#[tauri::command]
pub(crate) fn permanently_delete_trashed_book(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    delete_book_inner(&state, &id)
}

mod ai_setup;
mod artifacts;
mod assistant_jobs;
mod assistant_trace;
mod backup;
mod chapter_record;
mod concept_notes;
mod db;
mod definition;
mod dict;
mod dictionary_packs;
mod doc_import;
mod domain_mastery;
mod epub;
mod export;
mod export_formats;
mod external_import;
mod image_book;
mod knowledge_changes;
mod knowledge_domain;
mod knowledge_pack;
mod knowledge_search;
mod learning;
mod learning_records;
mod origin;
mod plugin_store;
mod plugin_trust;
mod plugins;
mod project_scope;
mod projects;
mod reading_project;
mod runtime_trace;
mod translation;
mod wiki_fs;

// platform-profiles.json 决定各端启用的原生能力。在线网关、本机推理和 CLI 分开编译。
#[cfg(feature = "desktop-cli")]
mod ai_cli;
#[cfg(feature = "ai")]
mod ai_gateway;
#[cfg(feature = "cloud")]
mod cloud;
#[cfg(feature = "local-infer")]
mod embedding;
#[cfg(feature = "local-infer")]
mod infer;
#[cfg(feature = "local-infer")]
mod rerank;
// 云盘令牌与 AI Key 都要进系统钥匙串。
#[cfg(any(feature = "ai", feature = "cloud"))]
mod keychain;

mod book_files;
mod commands;
mod imports;

use book_files::recover_staging;
pub(crate) use book_files::{restore_moved, safe_file_name, stage_file};
use commands::plugins::plugin_asset_response;
#[cfg(feature = "cloud")]
pub(crate) use imports::ingest_staged;
pub(crate) use imports::{import_book_path, sha256_file, validate_file_name};
use rusqlite::Connection;
use std::fs;
use std::io::Error as IoError;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::Manager;

#[cfg(feature = "conversion-cli")]
pub fn document_conversion_cli() -> Result<(), String> {
    doc_import::cli::run()
}

fn reject_on_mobile(action: &str) -> Result<(), String> {
    if cfg!(any(target_os = "android", target_os = "ios")) {
        return Err(format!("{action}需要在桌面应用中进行"));
    }
    Ok(())
}

struct AppState {
    db: Mutex<Connection>,
    data_dir: PathBuf,
    db_path: PathBuf,
    books_dir: PathBuf,
    covers_dir: PathBuf,
    resource_dir: PathBuf,
    plugin_storage: Mutex<()>,
    /// 恢复备份时独占插件数据面，避免换库期间仍有 SQL/文件访问。
    plugin_data_gate: std::sync::RwLock<()>,
}

fn system_opener() -> &'static str {
    if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(target_os = "windows") {
        "explorer"
    } else {
        "xdg-open"
    }
}

/** 在系统文件管理器中打开数据目录，便于查看 raw/wiki/output。 */

pub(crate) fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

macro_rules! command_handler_base {
    ($($extra:path),*) => {
        tauri::generate_handler![
            commands::settings::system_locale,
            commands::reader_platform::open_reader_search,
            commands::reader_platform::share_reader_question,
            commands::reader_platform::installed_reader_ask_apps,
            commands::reader_platform::open_reader_chatgpt_app,
            commands::reader_platform::pick_reader_books,
            commands::reader_platform::list_reader_folders,
            commands::reader_platform::refresh_reader_folders,
            commands::reader_platform::pick_reader_folder,
            commands::reader_platform::forget_reader_folder,
            commands::reader_platform::scan_reader_folder,
            commands::reader_platform::read_reader_scan_preview,
            commands::reader_platform::cancel_reader_scan,
            commands::reader_platform::stage_reader_books,
            commands::reader_platform::release_reader_books,
            commands::reader_platform::apply_reading_window,
            commands::reader_platform::list_reader_voices,
            commands::reader_platform::speak_reader_text,
            commands::reader_platform::stop_reader_speech,
            commands::reader_platform::install_reader_voice,
            commands::reader_platform::lookup_reader_text,
            commands::backup::release_backup_preview,
            commands::library::list_books,
            commands::library::set_book_shelf_flag,
            commands::library::save_reader_passage,
            commands::library::list_saved_passages,
            commands::library::remove_saved_passage,
            commands::library::import_book,
            commands::library::import_document,
            commands::library::list_markdown_files,
            commands::library::list_projects,
            commands::library::list_project_nodes,
            commands::library::import_project,
            commands::library::scan_project_folder,
            commands::library::folder_scan_get,
            commands::library::learning_tool_project_import,
            commands::library::delete_project,
            commands::library::render_document,
            commands::library::convert_book_to_epub,
            commands::library::convert_book_to_file,
            commands::library::ocr_setup_status,
            commands::library::prepare_ocr,
            commands::library::check_paddleocr_runtime,
            commands::library::install_paddleocr_runtime,
            commands::library::recognize_book_pages,
            commands::library::cancel_book_recognition,
            commands::library::load_ocr_review,
            commands::library::save_ocr_review,
            commands::library::diagram_vectorization_status,
            commands::library::save_vectorized_epub,
            commands::library::save_recognized_book,
            commands::library::save_recognized_formats,
            commands::library::import_image_book,
            commands::library::list_image_files,
            commands::library::stat_image_files,
            commands::library::read_image_thumbnail,
            commands::library::get_image_book_info,
            commands::library::list_book_origins,
            commands::library::get_book_origin,
            commands::library::get_book_file,
            commands::library::read_file_prefix,
            commands::library::get_cover,
            commands::library::set_cover,
            commands::library::save_progress,
            commands::library::get_progress,
            commands::reading::replace_chapters,
            commands::reading::list_chapters,
            commands::reading::chapter_text,
            commands::reading::search_chapters,
            commands::reading::replace_chunks,
            commands::reading::upsert_chunk_vectors,
            commands::reading::search_chunks_fts,
            commands::reading::search_chunks_vector,
            commands::reading::chunks_by_ids,
            commands::reading::chunk_index_status,
            commands::reading::list_chunk_anchors,
            commands::reading::chunk_context,
            commands::assistant::assistant_session_ensure,
            commands::assistant::assistant_message_append,
            commands::assistant::assistant_messages_list,
            commands::assistant::assistant_session_mode_state_get,
            commands::assistant::assistant_session_mode_state_set,
            commands::assistant::assistant_episode_get,
            commands::assistant::assistant_episode_upsert,
            commands::assistant::assistant_memories_list,
            commands::assistant::assistant_memory_upsert,
            commands::assistant::assistant_memory_delete,
            commands::assistant::assistant_memories_list_deleted,
            commands::assistant::assistant_memories_touch,
            commands::assistant::assistant_memories_archive,
            commands::assistant::assistant_consolidation_enqueue,
            commands::assistant::assistant_consolidation_due,
            commands::assistant::assistant_consolidation_finish,
            commands::assistant::assistant_consolidation_retry,
            commands::assistant::assistant_consolidation_stats,
            commands::checkpoints::checkpoint_put,
            commands::checkpoints::checkpoint_get,
            commands::checkpoints::checkpoint_latest,
            commands::checkpoints::checkpoint_list,
            commands::checkpoints::checkpoint_put_write,
            commands::checkpoints::checkpoint_list_writes,
            commands::checkpoints::checkpoint_delete_thread,
            commands::compile::compile_cache_read,
            commands::compile::compile_cache_write,
            commands::compile::compile_cache_clear,
            commands::compile::compile_unit_read,
            commands::compile::compile_unit_write,
            commands::compile::compile_unit_clear,
            commands::compile::compile_publish,
            commands::search::search_library,
            commands::search::search_index_health,
            commands::search::rebuild_search_index,
            commands::wiki::upsert_wiki_page,
            commands::wiki::list_wiki_pages,
            commands::wiki::upsert_chapter_record,
            commands::wiki::get_chapter_record,
            commands::wiki::list_chapter_records,
            commands::wiki::mark_chapter_record_stale,
            commands::wiki::list_wiki_edits,
            commands::wiki::get_wiki_page,
            commands::wiki::mark_wiki_stale,
            commands::wiki::write_wiki_file,
            commands::wiki::read_wiki_file,
            commands::wiki::list_wiki_versions,
            commands::wiki::restore_wiki_version,
            commands::wiki::list_pending_wiki,
            commands::wiki::read_pending_wiki,
            commands::wiki::clear_pending_wiki,
            commands::wiki::write_compile_raw,
            commands::wiki::reveal_data_folder,
            commands::wiki::write_wiki_index,
            commands::wiki::write_wiki_entities,
            commands::wiki::write_wiki_relations,
            commands::wiki::cleanup_wiki_files,
            commands::compile::create_compile_job,
            commands::compile::update_compile_job,
            commands::compile::get_compile_job,
            commands::compile::compile_events_list,
            commands::compile::list_compile_jobs,
            commands::knowledge::upsert_entities,
            commands::knowledge::upsert_relations,
            commands::knowledge::upsert_concept_cards,
            commands::knowledge::list_entities,
            commands::knowledge::list_merged_entities,
            commands::knowledge::undo_entity_merge,
            commands::knowledge::list_concept_cards,
            commands::knowledge::list_cross_book_concept_cards,
            commands::library::update_book,
            commands::library::delete_book,
            commands::library::list_trashed_books,
            commands::library::restore_trashed_book,
            commands::library::permanently_delete_trashed_book,
            commands::annotations::list_bookmarks,
            commands::annotations::add_bookmark,
            commands::annotations::rename_bookmark,
            commands::annotations::delete_bookmark,
            commands::annotations::list_annotations,
            commands::annotations::add_annotation,
            commands::annotations::update_annotation,
            commands::annotations::delete_annotation,
            commands::settings::get_settings,
            commands::settings::set_setting,
            commands::settings::delete_setting,
            commands::settings::set_reader_settings_scope,
            commands::settings::list_licenses,
            commands::dictionary::list_dictionaries,
            commands::dictionary::lookup,
            commands::dictionary::knowledge_lookup,
            commands::dictionary::list_lookup_history,
            commands::dictionary::clear_lookup_history,
            commands::dictionary::set_dictionary_priority,
            commands::dictionary::delete_dictionary,
            commands::dictionary::import_dictionary,
            commands::dictionary::available_dictionary_packages,
            commands::dictionary::install_dictionary_package,
            commands::dictionary::cancel_dictionary_package,
            commands::annotations::export_annotations,
            commands::exports::render_annotations,
            commands::exports::render_export,
            commands::exports::export_stats,
            commands::exports::reveal_export_file,
            commands::exports::write_text_file,
            commands::exports::write_binary_file,
            commands::annotations::import_annotations,
            commands::annotations::import_external_annotations,
            commands::annotations::resolve_external_conflict,
            commands::translation::translation_cache_lookup,
            commands::translation::translation_cache_store,
            commands::translation::translation_cache_section,
            commands::translation::translation_chapter_status_get,
            commands::translation::translation_chapter_status_set,
            commands::translation::clear_translation_cache,
            commands::backup::create_backup,
            commands::backup::inspect_backup,
            commands::backup::restore_backup,
            commands::plugins::plugin_manual_install_allowed,
            commands::plugins::plugin_inspect_zip,
            commands::plugins::plugin_commit_zip,
            commands::plugins::plugin_git_inspect,
            commands::plugins::plugin_git_commit,
            commands::plugins::plugin_local_inspect,
            commands::plugins::plugin_local_commit,
            commands::plugins::plugin_cancel_staging,
            commands::plugins::plugin_list_installed,
            commands::plugins::plugin_uninstall,
            commands::learning::plugin_dataset_register,
            commands::learning::learning_record_upsert,
            commands::learning::learning_record_list,
            commands::learning::learning_record_get,
            commands::learning::learning_record_delete,
            commands::learning::learning_records_export,
            commands::learning::artifact_proposal_propose,
            commands::learning::artifact_proposal_get,
            commands::learning::artifact_proposal_list,
            commands::learning::artifact_proposal_request_commit,
            commands::learning::artifact_proposal_commit,
            commands::learning::artifact_proposal_discard,
            commands::learning::artifact_list,
            commands::learning::artifact_events,
            commands::learning::artifact_revise,
            commands::diagnostics::runtime_trace_record,
            commands::diagnostics::runtime_trace_list,
            commands::diagnostics::runtime_trace_clear,
            commands::diagnostics::eval_run_record,
            commands::diagnostics::eval_run_list,
            commands::diagnostics::trace_begin,
            commands::diagnostics::trace_append,
            commands::diagnostics::trace_finish,
            commands::diagnostics::assistant_trace_list,
            commands::diagnostics::assistant_trace_get,
            commands::diagnostics::assistant_trace_feedback,
            commands::diagnostics::assistant_trace_export,
            commands::diagnostics::assistant_trace_clear,
            commands::plugins::plugin_rollback,
            commands::plugins::plugin_orphan_data,
            commands::plugins::plugin_delete_orphan_data,
            commands::plugins::plugin_read_manifest,
            commands::plugins::plugin_storage_get,
            commands::plugins::plugin_storage_set,
            commands::plugins::plugin_storage_remove,
            commands::plugins::plugin_store_info,
            commands::plugins::plugin_store_exec,
            commands::plugins::plugin_store_query,
            commands::plugins::plugin_store_batch,
            commands::diagnostics::log_perf,
            learning::learning_evidence_record,
            learning::learning_evidence_list,
            learning::learning_mastery_override,
            learning::learning_mastery_reset,
            learning::learning_mastery_get,
            learning::learning_mastery_list,
            learning::learning_mastery_recompute,
            learning::learning_review_list,
            learning::learning_review_pause,
            learning::learning_review_apply,
            learning::learning_quiz_save,
            learning::learning_quiz_list,
            learning::learning_quiz_retire,
            learning::learning_quiz_start,
            learning::learning_quiz_answer,
            learning::learning_quiz_finish,
            learning::learning_quiz_wrong_list,
            learning::learning_quiz_wrong_pending_count,
            learning::learning_answer_attribution_set,
            learning::learning_retest_due_list,
            learning::learning_retest_apply,
            learning::learning_calibration_get,
            learning::learning_session_create,
            learning::learning_session_get,
            learning::learning_session_update,
            learning::learning_turn_append,
            learning::learning_chapter_check_get,
            learning::learning_chapter_check_set,
            learning::learning_report_save,
            learning::learning_report_list,
            learning::learning_graph_data,
            learning::learning_stats,
            learning::learning_review_enqueue,
            learning::learning_concept_card_create,
            learning::learning_wiki_update,
            learning::learning_note_save,
            learning::learning_compile_start,
            learning::learning_tool_audit_list,
            learning::learning_tool_audit_undo,
            learning::learning_attention_summary,
            learning::learning_quiz_quality,
            learning::learning_export,
            learning::learning_output_write,
            projects::learning_projects_list,
            projects::learning_project_get,
            projects::learning_project_create,
            projects::learning_project_update,
            projects::learning_project_books_set,
            projects::learning_project_delete,
            projects::learning_project_activity,
            projects::learning_tool_project_create,
            projects::learning_tool_project_update,
            projects::learning_tool_project_books_set,
            project_scope::project_scope_create,
            project_scope::project_scope_get,
            project_scope::project_scope_assert_current,
            commands::knowledge::knowledge_search,
            commands::knowledge::knowledge_page_read,
            commands::knowledge::knowledge_read_page,
            commands::domain::domain_create,
            commands::domain::domain_list,
            commands::domain::domain_get,
            commands::domain::domain_rules_update,
            commands::domain::domain_archive,
            commands::domain::domain_delete,
            commands::domain::domain_book_add,
            commands::domain::domain_book_remove,
            commands::domain::domain_book_list,
            commands::domain::domain_concept_set,
            commands::domain::domain_concept_remove,
            commands::domain::domain_concept_list,
            commands::domain::domain_topic_list,
            commands::domain::domain_page_list,
            commands::domain::domain_page_get,
            commands::domain::domain_job_list,
            commands::domain::domain_page_upsert,
            commands::domain::domain_topic_upsert,
            commands::domain::domain_job_create,
            commands::domain::domain_job_update,
            commands::domain::domain_stale_mark,
            commands::domain::domain_compile_snapshot,
            commands::domain::domain_compile_commit,
            commands::knowledge_changes::knowledge_change_preview,
            commands::knowledge_changes::knowledge_change_apply,
            commands::knowledge_changes::knowledge_change_revert,
            commands::knowledge_changes::knowledge_conflict_list,
            commands::knowledge_changes::knowledge_conflict_resolve,
            commands::knowledge_changes::concept_note_get,
            commands::knowledge_changes::concept_note_set,
            commands::knowledge_changes::concept_note_delete,
            commands::knowledge_changes::concept_note_list,
            commands::knowledge_pack::knowledge_pack_export,
            commands::knowledge_pack::knowledge_pack_import,
            commands::domain::domain_mastery_view,
            commands::domain::domain_review_queue,
            commands::domain::domain_question_preferences,
            ai_setup::system_resources,
            ai_setup::ollama_install_info,
            ai_setup::ollama_install,
            ai_setup::ollama_start,
            ai_setup::unsloth_status,
            ai_setup::unsloth_install,
            ai_setup::unsloth_start
            $(, $extra)*
        ]
    };
}

// 云盘导入是独立特性：关闭时命令不注册，移动端等窄构建也能照常编译。
#[cfg(feature = "cloud")]
macro_rules! command_handler {
    ($($extra:path),* $(,)?) => {
        command_handler_base!(
            $($extra,)*
            cloud::commands::cloud_share_parse,
            cloud::commands::cloud_status,
            cloud::commands::cloud_baidu_save_app,
            cloud::commands::cloud_baidu_auth_url,
            cloud::commands::cloud_baidu_login,
            cloud::commands::cloud_baidu_list,
            cloud::commands::cloud_baidu_forget,
            cloud::commands::cloud_gdrive_save_client,
            cloud::commands::cloud_gdrive_login,
            cloud::commands::cloud_gdrive_forget,
            cloud::commands::cloud_open_link,
            cloud::commands::cloud_import_start,
            cloud::commands::cloud_job_get,
            cloud::commands::cloud_job_cancel,
            cloud::commands::cloud_book_sources
        )
    };
}

#[cfg(not(feature = "cloud"))]
macro_rules! command_handler {
    ($($extra:path),* $(,)?) => {
        command_handler_base!($($extra),*)
    };
}

#[cfg(target_os = "macos")]
fn fit_mac_startup_window(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use tauri::{PhysicalPosition, PhysicalSize};

    let Some(monitor) = window.current_monitor()? else {
        return Ok(());
    };
    let work_area = monitor.work_area();
    let outer = window.outer_size()?;
    let fitted_outer = PhysicalSize::new(
        outer.width.min(work_area.size.width),
        outer.height.min(work_area.size.height),
    );
    if fitted_outer.width == 0 || fitted_outer.height == 0 {
        return Ok(());
    }

    if fitted_outer != outer {
        // AppKit sizes the content area separately from the title bar.
        let inner = window.inner_size()?;
        let fitted_inner = PhysicalSize::new(
            inner.width.saturating_sub(outer.width - fitted_outer.width),
            inner
                .height
                .saturating_sub(outer.height - fitted_outer.height),
        );
        if fitted_inner.width != 0 && fitted_inner.height != 0 {
            window.set_size(fitted_inner)?;
        }
    }

    // AppKit can constrain the frame size while leaving the original centered origin outside it.
    let origin = work_area.position;
    let position = window.outer_position()?;
    let fitted_position = PhysicalPosition::new(
        position.x.clamp(
            origin.x,
            origin.x + (work_area.size.width - fitted_outer.width) as i32,
        ),
        position.y.clamp(
            origin.y,
            origin.y + (work_area.size.height - fitted_outer.height) as i32,
        ),
    );
    if fitted_position != position {
        window.set_position(fitted_position)?;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder
        .manage(commands::desktop_folders::DesktopFolders::default())
        .manage(commands::desktop_speech::DesktopSpeech::default())
        .manage(commands::reader_platform::DesktopReadingWindow::default())
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                window
                    .state::<commands::desktop_speech::DesktopSpeech>()
                    .stop_all();
            }
        });
    #[cfg(target_os = "android")]
    let builder = builder
        .plugin(tauri_plugin_reader_platform::init())
        .plugin(tauri_plugin_fs::init())
        .manage(commands::backup::BackupPreview::default());

    #[cfg(target_os = "macos")]
    let builder = builder.on_page_load({
        use std::sync::atomic::{AtomicBool, Ordering};
        use tauri::webview::PageLoadEvent;

        let checked = AtomicBool::new(false);
        move |webview, payload| {
            if webview.label() == "main"
                && payload.event() == PageLoadEvent::Finished
                && !checked.swap(true, Ordering::Relaxed)
            {
                if let Some(window) = webview.app_handle().get_webview_window("main") {
                    if let Err(error) = fit_mac_startup_window(&window) {
                        eprintln!("调整 macOS 启动窗口失败：{error}");
                    }
                }
            }
        }
    });

    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .register_uri_scheme_protocol("glossa-plugin", |ctx, request| {
            match ctx.app_handle().try_state::<AppState>() {
                Some(state) => plugin_asset_response(&state.data_dir, request.uri()),
                None => tauri::http::Response::builder()
                    .status(503)
                    .body(Vec::new())
                    .unwrap_or_else(|_| tauri::http::Response::new(Vec::new())),
            }
        })
        .setup(|app| {
            #[cfg(target_os = "android")]
            {
                commands::backup::clean_android_backup_staging(app.handle());
                commands::reader_platform::clean_android_book_staging(app.handle());
            }
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|error| IoError::other(error.to_string()))?;
            let books_dir = data_dir.join("books");
            let covers_dir = data_dir.join("covers");
            fs::create_dir_all(&books_dir)?;
            fs::create_dir_all(&covers_dir)?;
            fs::create_dir_all(data_dir.join("dicts"))?;

            backup::recover_interrupted(&data_dir);
            plugins::recover(&data_dir);

            let db_path = data_dir.join("glossa.sqlite3");
            let connection = db::open(&db_path).map_err(IoError::other)?;
            recover_staging(&data_dir, &books_dir, &covers_dir, &connection);
            if let Err(error) = db::pause_interrupted_compile_jobs(&connection) {
                eprintln!("恢复中断编译任务失败：{error}");
            }
            if let Err(error) = assistant_trace::mark_interrupted(&connection) {
                eprintln!("标记中断助手运行失败：{error}");
            }
            if let Err(error) = learning::fail_stale_running_audits(&connection, 10 * 60 * 1000) {
                eprintln!("标记未完成写审计失败：{error}");
            }
            let resource_dir = app
                .path()
                .resource_dir()
                .unwrap_or_else(|_| data_dir.clone());
            #[cfg(target_os = "android")]
            let resource_dir =
                dict::prepare_android_builtins(app.handle()).unwrap_or_else(|error| {
                    eprintln!("内置词典准备失败：{error}");
                    resource_dir
                });
            if let Err(error) = dict::seed_builtins(&connection, &resource_dir) {
                eprintln!("内置词典登记失败：{error}");
            }
            if let Err(error) = knowledge_search::backfill(&connection) {
                eprintln!("知识检索索引回填失败：{error}");
            }

            app.manage(AppState {
                db: Mutex::new(connection),
                data_dir,
                db_path,
                books_dir,
                covers_dir,
                resource_dir,
                plugin_storage: Mutex::new(()),
                plugin_data_gate: std::sync::RwLock::new(()),
            });
            #[cfg(feature = "local-infer")]
            app.manage(std::sync::Arc::new(embedding::EmbeddingState::new()));
            #[cfg(feature = "local-infer")]
            app.manage(std::sync::Arc::new(rerank::RerankState::new()));
            #[cfg(feature = "cloud")]
            app.manage(cloud::jobs::CloudJobs::default());
            #[cfg(feature = "ai")]
            app.manage(dictionary_packs::Downloads::default());
            app.manage(doc_import::ocr::Jobs::default());
            #[cfg(feature = "desktop-cli")]
            app.manage(ai_cli::Runs::default());
            Ok(())
        });

    #[cfg(feature = "desktop-cli")]
    macro_rules! ai_command_handler {
        ($($extra:path),*) => {
            command_handler!(ai_cli::ai_cli_detect, ai_cli::ai_cli_run, ai_cli::ai_cli_cancel, $($extra),*)
        };
    }
    #[cfg(all(feature = "ai", not(feature = "desktop-cli")))]
    macro_rules! ai_command_handler {
        ($($extra:path),*) => { command_handler!($($extra),*) };
    }

    #[cfg(all(feature = "ai", feature = "local-infer"))]
    let builder = builder.invoke_handler(ai_command_handler!(
        ai_gateway::ai_status,
        ai_gateway::ai_key_set,
        ai_gateway::ai_key_get,
        ai_gateway::ai_key_has,
        ai_gateway::ai_key_delete,
        ai_gateway::record_ai_ledger,
        ai_gateway::ai_ledger_usage,
        ai_gateway::list_ai_ledger,
        ai_gateway::ai_budget_reserve,
        ai_gateway::ai_budget_settle,
        ai_gateway::ai_budget_release,
        infer::infer_status,
        embedding::embedding_status,
        embedding::embedding_download,
        embedding::embedding_cancel,
        embedding::embedding_set_provider,
        embedding::embedding_set_enabled,
        embedding::embedding_delete,
        embedding::embedding_index_book,
        embedding::embedding_query_vector,
        rerank::rerank_status,
        rerank::rerank_download,
        rerank::rerank_cancel,
        rerank::rerank_delete,
        rerank::rerank_scores
    ));
    #[cfg(all(feature = "ai", not(feature = "local-infer")))]
    let builder = builder.invoke_handler(ai_command_handler!(
        ai_gateway::ai_status,
        ai_gateway::ai_key_set,
        ai_gateway::ai_key_get,
        ai_gateway::ai_key_has,
        ai_gateway::ai_key_delete,
        ai_gateway::record_ai_ledger,
        ai_gateway::ai_ledger_usage,
        ai_gateway::list_ai_ledger,
        ai_gateway::ai_budget_reserve,
        ai_gateway::ai_budget_settle,
        ai_gateway::ai_budget_release
    ));
    #[cfg(all(feature = "local-infer", not(feature = "ai")))]
    let builder = builder.invoke_handler(command_handler!(
        infer::infer_status,
        embedding::embedding_status,
        embedding::embedding_download,
        embedding::embedding_cancel,
        embedding::embedding_set_provider,
        embedding::embedding_set_enabled,
        embedding::embedding_delete,
        embedding::embedding_index_book,
        embedding::embedding_query_vector,
        rerank::rerank_status,
        rerank::rerank_download,
        rerank::rerank_cancel,
        rerank::rerank_delete,
        rerank::rerank_scores
    ));
    #[cfg(all(not(feature = "ai"), not(feature = "local-infer")))]
    let builder = builder.invoke_handler(command_handler!());

    builder
        .run(tauri::generate_context!())
        .expect("error while running Glossa");
}

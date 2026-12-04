//! Native command adapters: backup.
use crate::backup::{self, BackupError};
use crate::AppState;
use std::path::Path;
use tauri::{AppHandle, Manager};

#[cfg(target_os = "android")]
use super::android_document::{content_uri, open_for_read, open_for_write};
#[cfg(target_os = "android")]
use crate::backup::BackupErrorCode;
#[cfg(target_os = "android")]
use std::{
    fs::File,
    io::Write,
    sync::{Arc, Mutex},
};

#[cfg(target_os = "android")]
#[derive(Default)]
pub(crate) struct BackupPreview(Mutex<Option<(String, Arc<tempfile::TempDir>)>>);

#[cfg(target_os = "android")]
fn staging_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|path| path.join("reader-backup-staging"))
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "android")]
pub(crate) fn clean_android_backup_staging(app: &AppHandle) {
    if let Ok(dir) = staging_dir(app) {
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[cfg(target_os = "android")]
fn make_staging(app: &AppHandle) -> Result<tempfile::TempDir, String> {
    let root = staging_dir(app)?;
    std::fs::create_dir_all(&root)
        .and_then(|_| tempfile::tempdir_in(root))
        .map_err(|error| error.to_string())
}

async fn run_backup(
    app: AppHandle,
    path: String,
    operation: impl FnOnce(&AppHandle, &AppState, &str) -> Result<backup::BackupSummary, BackupError>
        + Send
        + 'static,
) -> Result<backup::BackupSummary, BackupError> {
    tauri::async_runtime::spawn_blocking(move || operation(&app, &app.state::<AppState>(), &path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn create_backup(
    app: AppHandle,
    path: String,
) -> Result<backup::BackupSummary, BackupError> {
    run_backup(app, path, |_app, state, path| {
        #[cfg(target_os = "android")]
        if let Some(uri) = content_uri(path) {
            let staging = make_staging(_app)?;
            let archive = staging.path().join("backup.zip");
            let summary = backup::create(state, &archive)?;
            let mut source = File::open(archive).map_err(|error| error.to_string())?;
            let mut target =
                open_for_write(_app, uri).map_err(|_| "无法打开备份保存位置".to_string())?;
            std::io::copy(&mut source, &mut target)
                .and_then(|_| target.flush())
                .map_err(|error| format!("保存备份失败：{error}"))?;
            return Ok(summary);
        }
        backup::create(state, Path::new(path))
    })
    .await
}

#[tauri::command]
pub(crate) async fn inspect_backup(
    app: AppHandle,
    path: String,
) -> Result<backup::BackupSummary, BackupError> {
    run_backup(app, path, |_app, state, path| {
        #[cfg(target_os = "android")]
        if let Some(uri) = content_uri(path) {
            let staging = make_staging(_app)?;
            let archive = staging.path().join("backup.zip");
            let mut source = open_for_read(_app, uri).map_err(|error| {
                BackupError::new(BackupErrorCode::Unreadable, error.to_string())
            })?;
            let mut target = File::create(&archive).map_err(|error| error.to_string())?;
            std::io::copy(&mut source, &mut target).map_err(|error| error.to_string())?;
            drop(target);
            let summary = backup::inspect(state, &archive)?;
            *(_app
                .state::<BackupPreview>()
                .0
                .lock()
                .map_err(|_| "备份预览忙".to_string())?) =
                Some((path.to_string(), Arc::new(staging)));
            return Ok(summary);
        }
        backup::inspect(state, Path::new(path))
    })
    .await
}

#[tauri::command]
pub(crate) async fn restore_backup(
    app: AppHandle,
    path: String,
) -> Result<backup::BackupSummary, BackupError> {
    run_backup(app, path, |_app, state, path| {
        #[cfg(target_os = "android")]
        if content_uri(path).is_some() {
            let preview = _app.state::<BackupPreview>();
            let staging = preview
                .0
                .lock()
                .map_err(|_| "备份预览忙".to_string())?
                .as_ref()
                .filter(|(source, _)| source == path)
                .map(|(_, staging)| Arc::clone(staging))
                .ok_or_else(|| BackupError::new(BackupErrorCode::SelectAgain, "备份预览已失效"))?;
            let summary = backup::restore(state, &staging.path().join("backup.zip"))?;
            if let Ok(mut current) = preview.0.lock() {
                if current
                    .as_ref()
                    .is_some_and(|(_, other)| Arc::ptr_eq(other, &staging))
                {
                    current.take();
                }
            }
            return Ok(summary);
        }
        backup::restore(state, Path::new(path))
    })
    .await
}

#[tauri::command]
pub(crate) fn release_backup_preview(app: AppHandle, path: String) {
    #[cfg(target_os = "android")]
    if let Ok(mut current) = app.state::<BackupPreview>().0.lock() {
        if current.as_ref().is_some_and(|(source, _)| source == &path) {
            current.take();
        }
    }
    #[cfg(not(target_os = "android"))]
    let _ = (app, path);
}

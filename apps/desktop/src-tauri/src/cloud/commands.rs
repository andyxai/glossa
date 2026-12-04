//! 云盘导入的 Tauri 命令。凭证与令牌只经过系统钥匙串。

use super::{baidu, gdrive, jobs, share};
use crate::AppState;
use serde::Serialize;
use tauri::State;

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub configured: bool,
    pub connected: bool,
    /// 已配置的账号线索：百度是应用目录，Google 是脱敏后的 Client ID。
    pub account: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatus {
    /// 凭证要进系统钥匙串；当前只有 macOS 实现了。
    pub keychain: bool,
    pub baidu: ProviderStatus,
    pub gdrive: ProviderStatus,
}

#[tauri::command]
pub fn cloud_share_parse(text: String) -> Result<share::ParsedShare, String> {
    share::analyze(&text)
}

#[tauri::command]
pub fn cloud_status() -> CloudStatus {
    status()
}

#[tauri::command]
pub fn cloud_baidu_save_app(
    app_key: String,
    secret_key: String,
    folder: Option<String>,
) -> Result<CloudStatus, String> {
    let app_key = app_key.trim();
    let secret_key = secret_key.trim();
    if app_key.is_empty() || secret_key.is_empty() {
        return Err("请填写百度开放平台应用的 AppKey 与 SecretKey".to_string());
    }
    let folder = folder
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| baidu::DEFAULT_FOLDER.to_string());
    if !folder.starts_with('/') {
        return Err("应用目录要以 / 开头，例如 /apps/Glossa".to_string());
    }
    baidu::save_credentials(&baidu::Credentials {
        app_key: app_key.to_string(),
        secret_key: secret_key.to_string(),
        folder,
    })?;
    Ok(status())
}

#[tauri::command]
pub fn cloud_baidu_auth_url() -> Result<String, String> {
    let credentials =
        baidu::load_credentials()?.ok_or_else(|| "请先填写 AppKey 与 SecretKey".to_string())?;
    Ok(baidu::authorize_url(&credentials.app_key))
}

#[tauri::command]
pub async fn cloud_baidu_login(code: String) -> Result<CloudStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let credentials =
            baidu::load_credentials()?.ok_or_else(|| "请先填写 AppKey 与 SecretKey".to_string())?;
        let token = baidu::login(&credentials, &code)?;
        baidu::save_token(&token)?;
        Ok::<_, String>(status())
    })
    .await
    .map_err(|error| format!("授权任务失败：{error}"))?
}

#[tauri::command]
pub async fn cloud_baidu_list() -> Result<Vec<baidu::RemoteFile>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let credentials =
            baidu::load_credentials()?.ok_or_else(|| "请先填写 AppKey 与 SecretKey".to_string())?;
        let token = baidu::ensure_token(&credentials)?;
        baidu::list_folder(&token, &credentials.folder)
    })
    .await
    .map_err(|error| format!("读取目录失败：{error}"))?
}

#[tauri::command]
pub fn cloud_baidu_forget() -> Result<(), String> {
    baidu::forget()
}

#[tauri::command]
pub fn cloud_gdrive_save_client(
    client_id: String,
    client_secret: String,
) -> Result<CloudStatus, String> {
    let client_id = client_id.trim();
    let client_secret = client_secret.trim();
    if client_id.is_empty() || client_secret.is_empty() {
        return Err("请填写 Google OAuth 桌面客户端的 Client ID 与 Client Secret".to_string());
    }
    gdrive::save_credentials(&gdrive::Credentials {
        client_id: client_id.to_string(),
        client_secret: client_secret.to_string(),
    })?;
    Ok(status())
}

#[tauri::command]
pub async fn cloud_gdrive_login() -> Result<CloudStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let credentials = gdrive::load_credentials()?
            .ok_or_else(|| "请先填写 Google Client ID 与 Client Secret".to_string())?;
        gdrive::login(&credentials)?;
        Ok::<_, String>(status())
    })
    .await
    .map_err(|error| format!("授权任务失败：{error}"))?
}

#[tauri::command]
pub fn cloud_gdrive_forget() -> Result<(), String> {
    gdrive::forget()
}

/// 只放行 http/https：这里拿到的链接来自用户粘贴，不能把其余协议交给系统。
#[tauri::command]
pub fn cloud_open_link(url: String) -> Result<(), String> {
    let parsed = url::Url::parse(url.trim()).map_err(|_| "链接格式不正确".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("只支持打开 http/https 链接".to_string());
    }
    super::open_in_browser(parsed.as_str())
}

#[tauri::command]
pub fn cloud_import_start(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    jobs: State<'_, jobs::CloudJobs>,
    request: jobs::ImportRequest,
) -> Result<jobs::CloudJob, String> {
    let context = jobs::JobContext {
        data_dir: state.data_dir.clone(),
        books_dir: state.books_dir.clone(),
        covers_dir: state.covers_dir.clone(),
        db_path: state.db_path.clone(),
    };
    jobs::start(app, jobs.inner(), context, request)
}

#[tauri::command]
pub fn cloud_job_get(jobs: State<'_, jobs::CloudJobs>, id: String) -> Option<jobs::CloudJob> {
    jobs.snapshot(&id)
}

#[tauri::command]
pub fn cloud_job_cancel(jobs: State<'_, jobs::CloudJobs>, id: String) -> bool {
    jobs.cancel(&id)
}

#[tauri::command]
pub fn cloud_book_sources(
    state: State<'_, AppState>,
) -> Result<Vec<crate::db::CloudBookSource>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    crate::db::list_cloud_sources(&conn)
}

fn status() -> CloudStatus {
    let baidu_credentials = baidu::load_credentials().ok().flatten();
    let gdrive_credentials = gdrive::load_credentials().ok().flatten();
    CloudStatus {
        keychain: cfg!(target_os = "macos"),
        baidu: ProviderStatus {
            configured: baidu_credentials.is_some(),
            connected: baidu::is_connected(),
            account: baidu_credentials.map(|credentials| credentials.folder),
        },
        gdrive: ProviderStatus {
            configured: gdrive_credentials.is_some(),
            connected: gdrive::is_connected(),
            account: gdrive_credentials.map(|credentials| mask_client_id(&credentials.client_id)),
        },
    }
}

fn mask_client_id(client_id: &str) -> String {
    let head: String = client_id.chars().take(14).collect();
    if client_id.chars().count() > 14 {
        format!("{head}…")
    } else {
        head
    }
}

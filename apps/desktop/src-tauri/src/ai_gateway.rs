use serde::Serialize;
use tauri::{State, Window};

use crate::db;
#[cfg(not(target_os = "android"))]
use crate::keychain;

#[cfg(not(target_os = "android"))]
const KEYCHAIN_SERVICE: &str = "com.glossa.ai";
const KNOWN_PROVIDERS: [&str; 4] = ["openai", "deepseek", "anthropic", "gemini"];
const KEY_MAX: usize = 4096;

/**
 * 二期 AI 网关的 Rust 侧入口。
 * 网络请求在 TypeScript 网关完成；Rust 只管理钥匙串与账本，
 * 默认构建不包含本模块，避免关闭能力时残留 Key 读取入口。
 */
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStatus {
    pub enabled: bool,
    /// 已配置 provider id；密钥不在此返回，由系统凭据库管理。
    pub providers: Vec<String>,
    pub offline: bool,
}

fn valid_provider(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|value| value.is_ascii_alphanumeric() || matches!(value, '.' | '_' | '-'))
}

fn check_provider(provider: &str) -> Result<(), String> {
    if valid_provider(provider) {
        Ok(())
    } else {
        Err("provider id 非法".to_string())
    }
}

#[cfg(target_os = "android")]
async fn android_credential(
    window: &Window,
    action: &str,
    provider: &str,
    secret: Option<&str>,
) -> Result<serde_json::Value, String> {
    crate::commands::reader_platform::invoke_android_reader(
        window.clone(),
        "aiCredential",
        serde_json::json!({ "action": action, "account": provider, "secret": secret }),
    )
    .await
    .map_err(|_| "无法访问 Android 密钥库".into())
}

async fn read_credential(_window: &Window, provider: &str) -> Result<Option<String>, String> {
    #[cfg(target_os = "android")]
    {
        let value = android_credential(_window, "get", provider, None).await?;
        serde_json::from_value(value).map_err(|_| "无法读取 Android 密钥库".into())
    }
    #[cfg(not(target_os = "android"))]
    keychain::get_secret(KEYCHAIN_SERVICE, provider)
}

#[tauri::command]
pub async fn ai_status(window: Window) -> AiStatus {
    let mut providers = Vec::new();
    for provider in KNOWN_PROVIDERS {
        if matches!(read_credential(&window, provider).await, Ok(Some(_))) {
            providers.push(provider.to_string());
        }
    }
    AiStatus {
        enabled: true,
        providers,
        offline: false,
    }
}

#[tauri::command]
pub async fn ai_key_set(_window: Window, provider: String, key: String) -> Result<(), String> {
    check_provider(&provider)?;
    let secret = key.trim();
    if secret.is_empty() || secret.len() > KEY_MAX {
        return Err("密钥为空或过长".to_string());
    }
    #[cfg(target_os = "android")]
    return android_credential(&_window, "set", &provider, Some(secret))
        .await
        .map(|_| ());
    #[cfg(not(target_os = "android"))]
    keychain::set_secret(KEYCHAIN_SERVICE, &provider, secret)
}

#[tauri::command]
pub async fn ai_key_get(window: Window, provider: String) -> Result<Option<String>, String> {
    check_provider(&provider)?;
    read_credential(&window, &provider).await
}

#[tauri::command]
pub async fn ai_key_has(window: Window, provider: String) -> Result<bool, String> {
    check_provider(&provider)?;
    read_credential(&window, &provider)
        .await
        .map(|value| value.is_some())
}

#[tauri::command]
pub async fn ai_key_delete(_window: Window, provider: String) -> Result<bool, String> {
    check_provider(&provider)?;
    #[cfg(target_os = "android")]
    {
        let value = android_credential(&_window, "delete", &provider, None).await?;
        serde_json::from_value(value).map_err(|_| "无法访问 Android 密钥库".into())
    }
    #[cfg(not(target_os = "android"))]
    keychain::delete_secret(KEYCHAIN_SERVICE, &provider)
}

#[tauri::command]
pub fn record_ai_ledger(
    state: State<'_, crate::AppState>,
    entry: db::NewAiLedgerEntry,
) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::record_ai_ledger(&conn, &entry)
}

#[tauri::command]
pub fn ai_ledger_usage(
    state: State<'_, crate::AppState>,
    now_ms: i64,
) -> Result<db::AiUsageSummary, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::ai_ledger_usage(&conn, now_ms)
}

#[tauri::command]
pub fn ai_budget_reserve(
    state: State<'_, crate::AppState>,
    input: db::BudgetReserveInput,
) -> Result<db::BudgetReservation, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::ai_budget_reserve(&conn, &input)
}

#[tauri::command]
pub fn ai_budget_settle(
    state: State<'_, crate::AppState>,
    reservation_id: String,
    entry: db::NewAiLedgerEntry,
    usage_known: Option<bool>,
) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::ai_budget_settle(&conn, &reservation_id, &entry, usage_known.unwrap_or(true))
}

#[tauri::command]
pub fn ai_budget_release(
    state: State<'_, crate::AppState>,
    reservation_id: String,
) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::ai_budget_release(&conn, &reservation_id)
}

#[tauri::command]
pub fn list_ai_ledger(
    state: State<'_, crate::AppState>,
    limit: Option<usize>,
) -> Result<Vec<db::AiLedgerEntry>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::list_ai_ledger(&conn, limit.unwrap_or(50))
}

#[cfg(test)]
mod tests {
    use super::valid_provider;

    #[test]
    fn validates_provider_ids() {
        assert!(valid_provider("openai"));
        assert!(valid_provider("deepseek.chat"));
        assert!(!valid_provider(""));
        assert!(!valid_provider("../openai"));
        assert!(!valid_provider("open ai"));
        assert!(!valid_provider(&"a".repeat(65)));
    }
}

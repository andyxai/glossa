//! 百度网盘开放平台（xpan）适配。
//!
//! 两条硬约束决定了这里的形态：
//! 1. 官方没有「解析分享链接」的接口，第三方应用也读不到全盘目录；
//! 2. 新应用只能访问自己的 `/apps/{appname}` 目录。
//! 所以分享链接只用来识别与引导，真正的文件必须先在网盘里落到应用目录。

use super::{api_client, net_error, KEYCHAIN_SERVICE};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const AUTHORIZE: &str = "https://openapi.baidu.com/oauth/2.0/authorize";
const TOKEN: &str = "https://openapi.baidu.com/oauth/2.0/token";
const XPAN_FILE: &str = "https://pan.baidu.com/rest/2.0/xpan/file";
const XPAN_MULTIMEDIA: &str = "https://pan.baidu.com/rest/2.0/xpan/multimedia";
const ACCOUNT_APP: &str = "baidu.app";
const ACCOUNT_TOKEN: &str = "baidu.token";

pub const DEFAULT_FOLDER: &str = "/apps/Glossa";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Credentials {
    pub app_key: String,
    pub secret_key: String,
    #[serde(default = "default_folder")]
    pub folder: String,
}

fn default_folder() -> String {
    DEFAULT_FOLDER.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Token {
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    pub expires_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteFile {
    pub fs_id: u64,
    pub name: String,
    pub path: String,
    pub size: u64,
    pub modified_at: i64,
}

#[derive(Debug, Clone)]
pub struct DownloadLink {
    pub url: String,
    pub file_name: String,
    pub size: u64,
}

pub fn authorize_url(app_key: &str) -> String {
    format!(
        "{AUTHORIZE}?response_type=code&client_id={}&redirect_uri=oob&scope=basic,netdisk&display=page",
        url_encode(app_key)
    )
}

pub fn save_credentials(credentials: &Credentials) -> Result<(), String> {
    let text = serde_json::to_string(credentials)
        .map_err(|error| format!("保存百度网盘配置失败：{error}"))?;
    crate::keychain::set_secret(KEYCHAIN_SERVICE, ACCOUNT_APP, &text)
}

pub fn load_credentials() -> Result<Option<Credentials>, String> {
    let Some(text) = crate::keychain::get_secret(KEYCHAIN_SERVICE, ACCOUNT_APP)? else {
        return Ok(None);
    };
    Ok(serde_json::from_str(&text).ok())
}

pub fn save_token(token: &Token) -> Result<(), String> {
    let text =
        serde_json::to_string(token).map_err(|error| format!("保存百度网盘授权失败：{error}"))?;
    crate::keychain::set_secret(KEYCHAIN_SERVICE, ACCOUNT_TOKEN, &text)
}

pub fn load_token() -> Result<Option<Token>, String> {
    let Some(text) = crate::keychain::get_secret(KEYCHAIN_SERVICE, ACCOUNT_TOKEN)? else {
        return Ok(None);
    };
    Ok(serde_json::from_str(&text).ok())
}

pub fn forget() -> Result<(), String> {
    let _ = crate::keychain::delete_secret(KEYCHAIN_SERVICE, ACCOUNT_TOKEN)?;
    crate::keychain::delete_secret(KEYCHAIN_SERVICE, ACCOUNT_APP).map(|_| ())
}

pub fn is_connected() -> bool {
    load_token().ok().flatten().is_some()
}

/// 用用户从授权页复制的 code 换 token（oob 回跳，不需要本机端口）。
pub fn login(credentials: &Credentials, code: &str) -> Result<Token, String> {
    let code = code.trim();
    if code.is_empty() {
        return Err("请先粘贴授权页面给出的授权码".to_string());
    }
    let client = api_client()?;
    let response = client
        .get(TOKEN)
        .query(&[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("client_id", credentials.app_key.as_str()),
            ("client_secret", credentials.secret_key.as_str()),
            ("redirect_uri", "oob"),
        ])
        .send()
        .map_err(net_error)?;
    parse_token_response(response)
}

pub fn refresh(credentials: &Credentials, token: &Token) -> Result<Token, String> {
    let refresh_token = token
        .refresh_token
        .as_deref()
        .ok_or_else(|| "百度网盘授权已过期，请重新授权".to_string())?;
    let client = api_client()?;
    let response = client
        .get(TOKEN)
        .query(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
            ("client_id", credentials.app_key.as_str()),
            ("client_secret", credentials.secret_key.as_str()),
        ])
        .send()
        .map_err(net_error)?;
    let mut refreshed = parse_token_response(response)?;
    if refreshed.refresh_token.is_none() {
        refreshed.refresh_token = Some(refresh_token.to_string());
    }
    Ok(refreshed)
}

fn parse_token_response(response: reqwest::blocking::Response) -> Result<Token, String> {
    let status = response.status();
    let body: Value = response.json().map_err(net_error)?;
    if let Some(error) = body.get("error").and_then(Value::as_str) {
        let description = body
            .get("error_description")
            .and_then(Value::as_str)
            .unwrap_or(error);
        return Err(match error {
            "invalid_grant" => "授权码无效或已过期，请重新获取".to_string(),
            "invalid_client" => "AppKey / SecretKey 不正确，请检查百度开放平台的配置".to_string(),
            _ => format!("百度网盘授权失败：{description}"),
        });
    }
    if !status.is_success() {
        return Err(format!("百度网盘授权失败（HTTP {}）", status.as_u16()));
    }
    let access_token = body
        .get("access_token")
        .and_then(Value::as_str)
        .ok_or_else(|| "百度网盘没有返回 access_token".to_string())?;
    let expires_in = body
        .get("expires_in")
        .and_then(Value::as_i64)
        .unwrap_or(30 * 24 * 3600);
    Ok(Token {
        access_token: access_token.to_string(),
        refresh_token: body
            .get("refresh_token")
            .and_then(Value::as_str)
            .map(str::to_string),
        // 提前 5 分钟视为过期，避免边界上打一次必失败的请求。
        expires_at: crate::now_millis() + (expires_in - 300).max(60) * 1000,
    })
}

pub fn ensure_token(credentials: &Credentials) -> Result<Token, String> {
    let token = load_token()?.ok_or_else(|| "请先连接百度网盘".to_string())?;
    if token.expires_at > crate::now_millis() {
        return Ok(token);
    }
    let refreshed = refresh(credentials, &token)?;
    save_token(&refreshed)?;
    Ok(refreshed)
}

pub fn list_folder(token: &Token, folder: &str) -> Result<Vec<RemoteFile>, String> {
    let client = api_client()?;
    let response = client
        .get(XPAN_FILE)
        .query(&[
            ("method", "list"),
            ("access_token", token.access_token.as_str()),
            ("dir", folder),
            ("order", "time"),
            ("desc", "1"),
            ("start", "0"),
            ("limit", "1000"),
            ("web", "1"),
        ])
        .send()
        .map_err(net_error)?;
    let body: Value = response.json().map_err(net_error)?;
    check_errno(&body)?;
    let mut files = Vec::new();
    let Some(items) = body.get("list").and_then(Value::as_array) else {
        return Ok(files);
    };
    for item in items {
        if item.get("isdir").and_then(Value::as_i64).unwrap_or(1) != 0 {
            continue;
        }
        let Some(fs_id) = item.get("fs_id").and_then(Value::as_u64) else {
            continue;
        };
        let name = item
            .get("server_filename")
            .and_then(Value::as_str)
            .unwrap_or("未命名");
        files.push(RemoteFile {
            fs_id,
            name: name.to_string(),
            path: item
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or(name)
                .to_string(),
            size: item.get("size").and_then(Value::as_u64).unwrap_or(0),
            modified_at: item
                .get("server_mtime")
                .and_then(Value::as_i64)
                .unwrap_or(0)
                * 1000,
        });
    }
    Ok(files)
}

pub fn download_link(token: &Token, fs_id: u64) -> Result<DownloadLink, String> {
    let client = api_client()?;
    let fsids = format!("[{fs_id}]");
    let response = client
        .get(XPAN_MULTIMEDIA)
        .query(&[
            ("method", "filemetas"),
            ("access_token", token.access_token.as_str()),
            ("dlink", "1"),
            ("fsids", fsids.as_str()),
        ])
        .send()
        .map_err(net_error)?;
    let body: Value = response.json().map_err(net_error)?;
    check_errno(&body)?;
    let info = body
        .get("info")
        .and_then(Value::as_array)
        .and_then(|items| items.first())
        .ok_or_else(|| "百度网盘没有返回文件信息".to_string())?;
    let dlink = info
        .get("dlink")
        .and_then(Value::as_str)
        .ok_or_else(|| "百度网盘没有返回下载地址".to_string())?;
    let file_name = info
        .get("filename")
        .or_else(|| info.get("server_filename"))
        .and_then(Value::as_str)
        .unwrap_or("未命名");
    Ok(DownloadLink {
        url: with_access_token(dlink, &token.access_token),
        file_name: file_name.to_string(),
        size: info.get("size").and_then(Value::as_u64).unwrap_or(0),
    })
}

/// dlink 是带签名的短时地址，调用方还必须带上 access_token 与百度 UA。
pub fn with_access_token(dlink: &str, access_token: &str) -> String {
    if dlink.contains("access_token=") {
        dlink.to_string()
    } else if dlink.contains('?') {
        format!("{dlink}&access_token={access_token}")
    } else {
        format!("{dlink}?access_token={access_token}")
    }
}

pub fn download_headers() -> Vec<(String, String)> {
    vec![
        ("User-Agent".to_string(), "pan.baidu.com".to_string()),
        ("Referer".to_string(), "https://pan.baidu.com/".to_string()),
    ]
}

fn check_errno(body: &Value) -> Result<(), String> {
    let errno = body.get("errno").and_then(Value::as_i64).unwrap_or(0);
    if errno == 0 {
        return Ok(());
    }
    let detail = body
        .get("errmsg")
        .or_else(|| body.get("show_msg"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let message = match errno {
        -6 | 110 | 111 => "百度网盘授权已失效，请重新授权".to_string(),
        12 | 31064 => "没有权限访问该目录，请确认已授权 basic 与 netdisk".to_string(),
        31066 => "文件不存在，可能已被移动或删除".to_string(),
        31045 => "百度网盘账号异常".to_string(),
        31023 => "请求参数有误".to_string(),
        _ => {
            if detail.is_empty() {
                format!("百度网盘返回错误（errno {errno}）")
            } else {
                format!("百度网盘返回错误（errno {errno}）：{detail}")
            }
        }
    };
    Err(message)
}

fn url_encode(value: &str) -> String {
    let mut output = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                output.push(byte as char)
            }
            other => output.push_str(&format!("%{other:02X}")),
        }
    }
    output
}

/// 下载时的重定向白名单：dlink 会跳到百度自家 CDN。
pub fn allowlist() -> super::download::Allowlist {
    super::download::Allowlist::hosts(&["baidu.com", "baidupcs.com", "bcebos.com", "bdurl.net"])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authorize_url_requests_netdisk_scope() {
        let url = authorize_url("abc123");
        assert!(url.contains("client_id=abc123"));
        assert!(url.contains("redirect_uri=oob"));
        assert!(url.contains("netdisk"));
    }

    #[test]
    fn appends_access_token_to_dlink_once() {
        assert_eq!(
            with_access_token("https://d.pcs.baidu.com/f?a=1", "t0k"),
            "https://d.pcs.baidu.com/f?a=1&access_token=t0k"
        );
        assert_eq!(
            with_access_token("https://d.pcs.baidu.com/f", "t0k"),
            "https://d.pcs.baidu.com/f?access_token=t0k"
        );
        assert_eq!(
            with_access_token("https://d.pcs.baidu.com/f?access_token=own", "t0k"),
            "https://d.pcs.baidu.com/f?access_token=own"
        );
    }

    #[test]
    fn maps_errno_to_actionable_messages() {
        let body = serde_json::json!({ "errno": -6 });
        assert!(check_errno(&body).unwrap_err().contains("重新授权"));
        let body = serde_json::json!({ "errno": 31066 });
        assert!(check_errno(&body).unwrap_err().contains("不存在"));
        assert!(check_errno(&serde_json::json!({ "errno": 0 })).is_ok());
    }

    #[test]
    fn download_allowlist_covers_cdn_hosts() {
        let allow = allowlist();
        assert!(allow.allows(&url::Url::parse("https://d.pcs.baidu.com/x").unwrap()));
        assert!(allow.allows(&url::Url::parse("https://bj.bcebos.com/x").unwrap()));
        assert!(!allow.allows(&url::Url::parse("https://evil.example/x").unwrap()));
    }
}

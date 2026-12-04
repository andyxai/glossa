//! Google Drive 适配。
//!
//! 走的是「桌面应用 + 本机回环回调 + PKCE」，申请 `drive.readonly` 范围：
//! 分享链接里的 fileId 只要对该账号可见（自己的、共享给他的、知道链接可访问的），
//! 就能直接取 metadata 与 media。`drive.file` 只覆盖 Picker 选中的文件，
//! 读不了任意分享链接，所以这里不用它。

use super::{api_client, net_error, open_in_browser, KEYCHAIN_SERVICE};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use url::Url;

const AUTHORIZE: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN: &str = "https://oauth2.googleapis.com/token";
const FILES: &str = "https://www.googleapis.com/drive/v3/files";
const SCOPE: &str = "https://www.googleapis.com/auth/drive.readonly";
const ACCOUNT_CLIENT: &str = "gdrive.client";
const ACCOUNT_TOKEN: &str = "gdrive.token";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Credentials {
    pub client_id: String,
    pub client_secret: String,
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
pub struct FileMeta {
    pub id: String,
    pub name: String,
    pub mime_type: String,
    pub size: Option<u64>,
}

pub fn save_credentials(credentials: &Credentials) -> Result<(), String> {
    let text = serde_json::to_string(credentials)
        .map_err(|error| format!("保存 Google 配置失败：{error}"))?;
    crate::keychain::set_secret(KEYCHAIN_SERVICE, ACCOUNT_CLIENT, &text)
}

pub fn load_credentials() -> Result<Option<Credentials>, String> {
    let Some(text) = crate::keychain::get_secret(KEYCHAIN_SERVICE, ACCOUNT_CLIENT)? else {
        return Ok(None);
    };
    Ok(serde_json::from_str(&text).ok())
}

pub fn save_token(token: &Token) -> Result<(), String> {
    let text =
        serde_json::to_string(token).map_err(|error| format!("保存 Google 授权失败：{error}"))?;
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
    crate::keychain::delete_secret(KEYCHAIN_SERVICE, ACCOUNT_CLIENT).map(|_| ())
}

pub fn is_connected() -> bool {
    load_token().ok().flatten().is_some()
}

pub fn auth_url(client_id: &str, redirect_uri: &str, challenge: &str, state: &str) -> String {
    let mut url = Url::parse(AUTHORIZE).expect("static url");
    url.query_pairs_mut()
        .append_pair("client_id", client_id)
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", SCOPE)
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("access_type", "offline")
        // 不弹 consent 的话，第二次授权拿不到 refresh_token。
        .append_pair("prompt", "consent")
        .append_pair("include_granted_scopes", "true")
        .append_pair("state", state);
    url.to_string()
}

/// 起一个只监听本机的回环端口等 Google 把授权码回调回来。
pub fn login(credentials: &Credentials) -> Result<Token, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|error| format!("无法监听本机回调端口：{error}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|error| format!("无法监听本机回调端口：{error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("无法监听本机回调端口：{error}"))?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}");

    let verifier = base64url(&random_bytes());
    let challenge = base64url(&Sha256::digest(verifier.as_bytes()));
    let state = base64url(&random_bytes()[..12]);

    open_in_browser(&auth_url(
        &credentials.client_id,
        &redirect_uri,
        &challenge,
        &state,
    ))?;

    let code = wait_for_code(listener, &state, Duration::from_secs(300))?;
    let token = exchange(credentials, &code, &verifier, &redirect_uri)?;
    save_token(&token)?;
    Ok(token)
}

fn wait_for_code(
    listener: TcpListener,
    expected_state: &str,
    timeout: Duration,
) -> Result<String, String> {
    let deadline = Instant::now() + timeout;
    loop {
        if Instant::now() >= deadline {
            return Err("等待 Google 授权超时，请重试".to_string());
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let mut buffer = [0u8; 8192];
                let read = stream.read(&mut buffer).unwrap_or(0);
                let request = String::from_utf8_lossy(&buffer[..read]).to_string();
                let target = request
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().nth(1))
                    .unwrap_or("/")
                    .to_string();
                let Ok(url) = Url::parse(&format!("http://127.0.0.1{target}")) else {
                    continue;
                };
                let params: HashMap<String, String> = url
                    .query_pairs()
                    .map(|(name, value)| (name.into_owned(), value.into_owned()))
                    .collect();
                if params.get("state").map(String::as_str) != Some(expected_state) {
                    // 浏览器会先请求 /favicon.ico，这类请求没有 state，直接略过。
                    let _ = respond(&mut stream, 404, "无效的回调");
                    continue;
                }
                if let Some(error) = params.get("error") {
                    let _ = respond(&mut stream, 200, "授权未完成，可以关闭此页面。");
                    return Err(format!("Google 授权未完成：{error}"));
                }
                if let Some(code) = params.get("code") {
                    let _ = respond(&mut stream, 200, "授权完成，可以关闭此页面回到 Glossa。");
                    return Ok(code.clone());
                }
            }
            Err(ref error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(50))
            }
            Err(error) => return Err(format!("等待授权回调失败：{error}")),
        }
    }
}

fn respond(stream: &mut std::net::TcpStream, status: u16, message: &str) -> std::io::Result<()> {
    let body = format!(
        "<!doctype html><meta charset=\"utf-8\"><title>Glossa</title>\
         <body style=\"font-family:-apple-system,sans-serif;padding:48px;text-align:center\">{message}</body>"
    );
    let head = format!(
        "HTTP/1.1 {status} OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    stream.flush()
}

fn exchange(
    credentials: &Credentials,
    code: &str,
    verifier: &str,
    redirect_uri: &str,
) -> Result<Token, String> {
    let client = api_client()?;
    let response = client
        .post(TOKEN)
        .form(&[
            ("code", code),
            ("client_id", credentials.client_id.as_str()),
            ("client_secret", credentials.client_secret.as_str()),
            ("redirect_uri", redirect_uri),
            ("grant_type", "authorization_code"),
            ("code_verifier", verifier),
        ])
        .send()
        .map_err(net_error)?;
    parse_token_response(response)
}

pub fn refresh(credentials: &Credentials, token: &Token) -> Result<Token, String> {
    let refresh_token = token
        .refresh_token
        .as_deref()
        .ok_or_else(|| "Google 授权已过期，请重新连接".to_string())?;
    let client = api_client()?;
    let response = client
        .post(TOKEN)
        .form(&[
            ("client_id", credentials.client_id.as_str()),
            ("client_secret", credentials.client_secret.as_str()),
            ("refresh_token", refresh_token),
            ("grant_type", "refresh_token"),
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
        return Err(match error {
            "invalid_grant" => "Google 授权已失效，请重新连接".to_string(),
            "invalid_client" => "Google Client ID / Secret 不正确".to_string(),
            _ => format!(
                "Google 授权失败：{}",
                body.get("error_description")
                    .and_then(Value::as_str)
                    .unwrap_or(error)
            ),
        });
    }
    if !status.is_success() {
        return Err(format!("Google 授权失败（HTTP {}）", status.as_u16()));
    }
    let access_token = body
        .get("access_token")
        .and_then(Value::as_str)
        .ok_or_else(|| "Google 没有返回 access_token".to_string())?;
    let expires_in = body
        .get("expires_in")
        .and_then(Value::as_i64)
        .unwrap_or(3600);
    Ok(Token {
        access_token: access_token.to_string(),
        refresh_token: body
            .get("refresh_token")
            .and_then(Value::as_str)
            .map(str::to_string),
        expires_at: crate::now_millis() + (expires_in - 120).max(60) * 1000,
    })
}

pub fn ensure_token(credentials: &Credentials) -> Result<Token, String> {
    let token = load_token()?.ok_or_else(|| "请先连接 Google Drive".to_string())?;
    if token.expires_at > crate::now_millis() {
        return Ok(token);
    }
    let refreshed = refresh(credentials, &token)?;
    save_token(&refreshed)?;
    Ok(refreshed)
}

pub fn file_meta(token: &Token, file_id: &str) -> Result<FileMeta, String> {
    let client = api_client()?;
    let response = client
        .get(format!("{FILES}/{file_id}"))
        .query(&[
            ("fields", "id,name,mimeType,size"),
            ("supportsAllDrives", "true"),
        ])
        .bearer_auth(&token.access_token)
        .send()
        .map_err(net_error)?;
    let status = response.status();
    if status == reqwest::StatusCode::NOT_FOUND || status == reqwest::StatusCode::FORBIDDEN {
        return Err(
            "这个文件对你的 Google 账号不可见：请确认分享已对你的账号开放，或把它加到「我的云端硬盘」"
                .to_string(),
        );
    }
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Google 授权已过期，请重新连接".to_string());
    }
    let body: Value = response.json().map_err(net_error)?;
    if !status.is_success() {
        return Err(format!(
            "读取 Google Drive 文件信息失败（HTTP {}）",
            status.as_u16()
        ));
    }
    let mime_type = body
        .get("mimeType")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if mime_type.starts_with("application/vnd.google-apps.") {
        return Err("这是 Google 在线文档，需要先在 Drive 里下载成 PDF 或 EPUB".to_string());
    }
    Ok(FileMeta {
        id: body
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or(file_id)
            .to_string(),
        name: body
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("未命名")
            .to_string(),
        mime_type,
        size: body
            .get("size")
            .and_then(Value::as_str)
            .and_then(|value| value.parse::<u64>().ok()),
    })
}

pub fn download_url(file_id: &str) -> String {
    format!("{FILES}/{file_id}?alt=media&supportsAllDrives=true")
}

pub fn download_headers(token: &Token) -> Vec<(String, String)> {
    vec![(
        "Authorization".to_string(),
        format!("Bearer {}", token.access_token),
    )]
}

pub fn allowlist() -> super::download::Allowlist {
    super::download::Allowlist::hosts(&["googleapis.com", "googleusercontent.com"])
}

fn base64url(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn random_bytes() -> [u8; 32] {
    #[cfg(unix)]
    {
        if let Ok(mut file) = std::fs::File::open("/dev/urandom") {
            let mut buffer = [0u8; 32];
            if file.read_exact(&mut buffer).is_ok() {
                return buffer;
            }
        }
    }
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    let mut buffer = [0u8; 32];
    for chunk in buffer.chunks_mut(8) {
        let mut hasher = RandomState::new().build_hasher();
        hasher.write_u128(
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos(),
        );
        hasher.write_u32(std::process::id());
        chunk.copy_from_slice(&hasher.finish().to_le_bytes());
    }
    buffer
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_url_asks_for_readonly_offline_access_with_pkce() {
        let url = auth_url(
            "cid.apps.googleusercontent.com",
            "http://127.0.0.1:53121",
            "chal",
            "st",
        );
        assert!(url.contains("code_challenge=chal"));
        assert!(url.contains("code_challenge_method=S256"));
        assert!(url.contains("access_type=offline"));
        assert!(url.contains("prompt=consent"));
        assert!(url.contains("drive.readonly"));
    }

    #[test]
    fn pkce_challenge_is_sha256_of_verifier() {
        let verifier = "0123456789012345678901234567890123456789";
        let challenge = base64url(&Sha256::digest(verifier.as_bytes()));
        assert_eq!(challenge.len(), 43);
        assert!(!challenge.contains('='));
        assert!(!challenge.contains('+'));
        assert!(!challenge.contains('/'));
    }

    #[test]
    fn download_url_requests_media_for_all_drives() {
        assert_eq!(
            download_url("abc"),
            "https://www.googleapis.com/drive/v3/files/abc?alt=media&supportsAllDrives=true"
        );
    }

    #[test]
    fn random_tokens_differ() {
        assert_ne!(base64url(&random_bytes()), base64url(&random_bytes()));
    }
}

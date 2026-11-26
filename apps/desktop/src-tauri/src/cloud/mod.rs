//! 网盘导入：链接解析、下载、各网盘适配与后台任务。
//!
//! 授权凭证只进系统钥匙串；分享链接里的提取码只留在内存，
//! 入库的来源链接会去掉提取码与签名参数。

pub mod baidu;
pub mod commands;
pub mod download;
pub mod gdrive;
pub mod jobs;
pub mod share;

use std::process::Command;
use std::time::Duration;
use url::Url;

pub const KEYCHAIN_SERVICE: &str = "glossa.cloud";
pub const MAX_BOOK_BYTES: u64 = 512 * 1024 * 1024;

/// 调接口用的客户端：短超时、限制重定向。
pub fn api_client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::limited(3))
        .build()
        .map_err(|error| format!("初始化网络客户端失败：{}", net_error(error)))
}

/// reqwest 的错误默认带完整 URL，网盘下载链接里有 access_token，不能原样外传。
pub fn net_error(error: reqwest::Error) -> String {
    error.without_url().to_string()
}

/// 入库前把链接里的提取码、令牌、签名参数去掉。
pub fn sanitize_url(raw: &str) -> String {
    let Ok(mut url) = Url::parse(raw) else {
        return String::new();
    };
    let keep: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(name, _)| {
            !matches!(
                name.to_ascii_lowercase().as_str(),
                "pwd"
                    | "password"
                    | "access_token"
                    | "token"
                    | "sign"
                    | "signature"
                    | "key"
                    | "auth"
                    | "authorization"
            )
        })
        .map(|(name, value)| (name.into_owned(), value.into_owned()))
        .collect();
    if keep.is_empty() {
        url.set_query(None);
    } else {
        url.query_pairs_mut().clear().extend_pairs(keep);
    }
    url.to_string()
}

/// URL 路径里的文件名是 percent-encoded 的，落地前要还原成可读名字。
pub fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut output = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).ok();
            if let Some(byte) = hex.and_then(|text| u8::from_str_radix(text, 16).ok()) {
                output.push(byte);
                index += 3;
                continue;
            }
        }
        output.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&output).into_owned()
}

pub fn open_in_browser(url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("无法打开浏览器：{error}"))
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", ""])
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("无法打开浏览器：{error}"))
    }
    #[cfg(all(
        unix,
        not(any(target_os = "macos", target_os = "ios", target_os = "android"))
    ))]
    {
        Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("无法打开浏览器：{error}"))
    }
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        let _ = url;
        Err("移动端暂不支持在系统浏览器里打开授权页面".to_string())
    }
    #[cfg(not(any(unix, target_os = "windows", target_os = "ios", target_os = "android")))]
    {
        let _ = url;
        Err("当前平台暂不支持在系统浏览器里打开授权页面".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_credentials_from_stored_links() {
        assert_eq!(
            sanitize_url("https://pan.baidu.com/s/1abc?pwd=9x2k&foo=1"),
            "https://pan.baidu.com/s/1abc?foo=1"
        );
        assert_eq!(
            sanitize_url("https://d.pcs.baidu.com/file/x?access_token=secret"),
            "https://d.pcs.baidu.com/file/x"
        );
        assert_eq!(sanitize_url("not a url"), "");
    }
}

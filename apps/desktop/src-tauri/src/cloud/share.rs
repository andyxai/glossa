//! 网盘分享链接解析。
//!
//! 只做「这条链接指向哪个网盘的哪个文件」这一层判断：不抓分享页、不带 cookie、
//! 不调用任何未公开接口。链接能直接下载还是必须先在网盘里转存，由各网盘的
//! 官方能力决定，在这里只如实标注 `direct_fetch` 与 `steps`。

use serde::Serialize;
use url::Url;

pub const SUPPORTED_EXTENSIONS: &[&str] = &[
    "epub", "pdf", "txt", "mobi", "azw", "azw3", "fb2", "fbz", "cbz",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Provider {
    Baidu,
    Google,
    Quark,
    Aliyun,
    OneDrive,
    Direct,
}

impl Provider {
    pub fn label(self) -> &'static str {
        match self {
            Provider::Baidu => "百度网盘",
            Provider::Google => "Google Drive",
            Provider::Quark => "夸克网盘",
            Provider::Aliyun => "阿里云盘",
            Provider::OneDrive => "OneDrive",
            Provider::Direct => "直链",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ShareKind {
    File,
    Folder,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedShare {
    pub provider: Provider,
    pub provider_label: &'static str,
    pub kind: ShareKind,
    pub remote_id: Option<String>,
    pub file_name: Option<String>,
    pub format: Option<String>,
    /// 交给系统浏览器打开用；可能带提取码。
    pub open_url: String,
    /// 可入库的规范化链接：已去掉提取码等敏感参数。
    pub share_url: String,
    pub password: Option<String>,
    /// 当前这条链接能否直接进入下载阶段。
    pub direct_fetch: bool,
    pub note: Option<String>,
    pub steps: Vec<&'static str>,
}

/// 解析一段用户粘贴的文字：链接前后常带「链接:」「提取码:」等中文说明。
pub fn analyze(raw: &str) -> Result<ParsedShare, String> {
    let text = raw.trim();
    if text.is_empty() {
        return Err("请先粘贴网盘分享链接".to_string());
    }
    let url_text =
        extract_url(text).ok_or_else(|| "没有找到链接，请粘贴完整分享链接".to_string())?;
    let mut url = Url::parse(&url_text).map_err(|_| "链接格式不正确".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("只支持 http / https 链接".to_string());
    }

    let host = url
        .host_str()
        .unwrap_or_default()
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host).to_string();

    let password = take_query(&mut url, "pwd").or_else(|| take_query(&mut url, "password"));
    let password = password.or_else(|| extract_password(text));

    let share_url = url.to_string();
    let mut open_url = url.clone();
    if let Some(password) = &password {
        open_url.query_pairs_mut().append_pair("pwd", password);
    }

    let mut parsed = match host.as_str() {
        "pan.baidu.com" | "eyun.baidu.com" | "yun.baidu.com" => baidu(&url, &host)?,
        "drive.google.com" | "docs.google.com" => google(&url)?,
        "pan.quark.cn" | "drive.quark.cn" => unsupported_share(
            &url,
            Provider::Quark,
            "夸克网盘没有开放第三方接口，Glossa 不能直接读取分享链接。可以在夸克 App 里下载到本机，再用「导入书籍」或监视目录导入。",
        )?,
        "alipan.com" | "aliyundrive.com" => unsupported_share(
            &url,
            Provider::Aliyun,
            "阿里云盘没有开放第三方接口，Glossa 不能直接读取分享链接。可以先下载到本机，再用「导入书籍」导入。",
        )?,
        "1drv.ms" | "onedrive.live.com" => unsupported_share(
            &url,
            Provider::OneDrive,
            "OneDrive 分享链接需要先「添加到我的 OneDrive」，然后把同步目录加进本地导入路径。",
        )?,
        _ => direct(&url, &host)?,
    };

    parsed.open_url = open_url.to_string();
    parsed.share_url = share_url;
    parsed.password = password;
    Ok(parsed)
}

fn baidu(url: &Url, _host: &str) -> Result<ParsedShare, String> {
    let segments: Vec<String> = url
        .path_segments()
        .map(|items| items.map(str::to_string).collect())
        .unwrap_or_default();
    let code = if segments.first().map(String::as_str) == Some("s") {
        segments.get(1).cloned()
    } else {
        None
    };
    let surl = url
        .query_pairs()
        .find(|(key, _)| key == "surl")
        .map(|(_, value)| value.into_owned());
    let remote_id = code.or(surl).filter(|value| is_code(value));
    if remote_id.is_none() {
        return Err("这是百度网盘链接，但没有识别到分享编号".to_string());
    }

    Ok(ParsedShare {
        provider: Provider::Baidu,
        provider_label: Provider::Baidu.label(),
        kind: ShareKind::File,
        remote_id,
        file_name: None,
        format: None,
        open_url: String::new(),
        share_url: String::new(),
        password: None,
        direct_fetch: false,
        note: Some(
            "百度网盘没有开放「解析分享链接」的接口，第三方应用只能读取你网盘里的「我的应用数据」目录。".to_string(),
        ),
        steps: vec![
            "在浏览器里打开链接，把要导入的文件「保存到我的网盘」",
            "在网盘里把它移动或转存到「我的应用数据」下的 Glossa 目录",
            "回到这里点「刷新列表」，选中文件导入",
        ],
    })
}

fn google(url: &Url) -> Result<ParsedShare, String> {
    let segments: Vec<String> = url
        .path_segments()
        .map(|items| items.map(str::to_string).collect())
        .unwrap_or_default();
    let query_id = url
        .query_pairs()
        .find(|(key, _)| key == "id")
        .map(|(_, value)| value.into_owned());

    let mut kind = ShareKind::File;
    let remote_id;
    let mut note = None;
    let mut direct_fetch = true;

    match segments.as_slice() {
        [head, _, id, ..]
            if head == "file"
                || head == "document"
                || head == "spreadsheets"
                || head == "presentation" =>
        {
            remote_id = Some(id.clone());
            if head != "file" {
                direct_fetch = false;
                note =
                    Some("Google 文档要在 Drive 里「下载」成 PDF 或 EPUB 后才能导入".to_string());
            }
        }
        [head, sub, id, ..] if head == "drive" && sub == "folders" => {
            kind = ShareKind::Folder;
            remote_id = Some(id.clone());
            direct_fetch = false;
            note = Some("暂不支持文件夹链接，请把要导入的文件单独分享".to_string());
        }
        _ => {
            remote_id = query_id;
        }
    }

    let remote_id = remote_id.filter(|value| is_code(value));
    if remote_id.is_none() {
        return Err("这是 Google Drive 链接，但没有识别到文件编号".to_string());
    }

    Ok(ParsedShare {
        provider: Provider::Google,
        provider_label: Provider::Google.label(),
        kind,
        remote_id,
        file_name: None,
        format: None,
        open_url: String::new(),
        share_url: String::new(),
        password: None,
        direct_fetch,
        note,
        steps: vec![],
    })
}

fn direct(url: &Url, host: &str) -> Result<ParsedShare, String> {
    let path = url.path();
    let extension = path
        .rsplit('/')
        .next()
        .and_then(|name| name.rsplit_once('.'))
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .filter(|ext| !ext.is_empty());

    let format = extension
        .as_deref()
        .filter(|ext| SUPPORTED_EXTENSIONS.contains(ext))
        .map(str::to_string);

    if let Some(ext) = extension.as_deref() {
        if format.is_none() && !ext.contains('?') {
            return Err(format!(
                "链接里是 .{ext} 文件，暂不支持。可导入：{}",
                SUPPORTED_EXTENSIONS.join(" / ")
            ));
        }
    }

    let note = if format.is_none() {
        Some("链接里没有文件扩展名，下载时按响应头识别格式".to_string())
    } else {
        None
    };

    Ok(ParsedShare {
        provider: Provider::Direct,
        provider_label: Provider::Direct.label(),
        kind: ShareKind::File,
        remote_id: Some(host.to_string()),
        file_name: path
            .rsplit('/')
            .next()
            .filter(|name| !name.is_empty())
            .map(super::percent_decode),
        format,
        open_url: String::new(),
        share_url: String::new(),
        password: None,
        direct_fetch: true,
        note,
        steps: vec![],
    })
}

fn unsupported_share(url: &Url, provider: Provider, note: &str) -> Result<ParsedShare, String> {
    let segments: Vec<String> = url
        .path_segments()
        .map(|items| items.map(str::to_string).collect())
        .unwrap_or_default();
    let remote_id = segments
        .iter()
        .position(|item| item == "s")
        .and_then(|index| segments.get(index + 1))
        .cloned()
        .filter(|value| is_code(value));

    Ok(ParsedShare {
        provider,
        provider_label: provider.label(),
        kind: ShareKind::File,
        remote_id,
        file_name: None,
        format: None,
        open_url: String::new(),
        share_url: String::new(),
        password: None,
        direct_fetch: false,
        note: Some(note.to_string()),
        steps: vec![],
    })
}

/// 分享编号只允许 URL 安全的字符，避免把路径穿越或奇怪参数带进后续请求。
fn is_code(value: &str) -> bool {
    (6..=128).contains(&value.len())
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn take_query(url: &mut Url, key: &str) -> Option<String> {
    let pairs: Vec<(String, String)> = url
        .query_pairs()
        .map(|(name, value)| (name.into_owned(), value.into_owned()))
        .collect();
    if !pairs.iter().any(|(name, _)| name.eq_ignore_ascii_case(key)) {
        return None;
    }
    let mut found = None;
    let mut kept: Vec<(String, String)> = Vec::new();
    for (name, value) in pairs {
        if name.eq_ignore_ascii_case(key) && found.is_none() {
            found = Some(value);
        } else {
            kept.push((name, value));
        }
    }
    if kept.is_empty() {
        url.set_query(None);
    } else {
        url.query_pairs_mut().clear().extend_pairs(kept);
    }
    found
}

fn extract_url(text: &str) -> Option<String> {
    let start = text.find("https://").or_else(|| text.find("http://"))?;
    let rest = &text[start..];
    let end = rest
        .find(|c: char| c.is_whitespace() || "，。、；！？“”‘’（）《》<>\"'".contains(c))
        .unwrap_or(rest.len());
    let candidate = rest[..end].trim_end_matches(['.', ',', ';', ')', ']']);
    if candidate.len() <= "https://".len() {
        return None;
    }
    Some(candidate.to_string())
}

/// 中文分享文案里常写「提取码: abcd」。这正是链接打开需要的口令，
/// 只留在内存里给「打开链接」用，不写库、不进日志。
fn extract_password(text: &str) -> Option<String> {
    for marker in ["提取码", "访问码", "密码"] {
        let Some(index) = text.find(marker) else {
            continue;
        };
        let rest = &text[index + marker.len()..];
        let rest = rest.trim_start_matches(|c: char| {
            c.is_whitespace() || c == ':' || c == '：' || c == '=' || c == '码'
        });
        let candidate: String = rest
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric())
            .collect();
        if (4..=8).contains(&candidate.len()) {
            return Some(candidate);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_baidu_link_with_password_in_query() {
        let parsed =
            analyze("链接: https://pan.baidu.com/s/1AbCdEf?pwd=9x2k 复制这段内容打开App").unwrap();
        assert_eq!(parsed.provider, Provider::Baidu);
        assert_eq!(parsed.remote_id.as_deref(), Some("1AbCdEf"));
        assert_eq!(parsed.password.as_deref(), Some("9x2k"));
        assert!(!parsed.share_url.contains("pwd="));
        assert!(parsed.open_url.contains("pwd=9x2k"));
        assert!(!parsed.direct_fetch);
        assert_eq!(parsed.steps.len(), 3);
    }

    #[test]
    fn reads_baidu_password_from_surrounding_text() {
        let parsed =
            analyze("https://pan.baidu.com/share/init?surl=1QwErTy\n提取码：ab12").unwrap();
        assert_eq!(parsed.remote_id.as_deref(), Some("1QwErTy"));
        assert_eq!(parsed.password.as_deref(), Some("ab12"));
        assert!(!parsed.share_url.contains("ab12"));
    }

    #[test]
    fn rejects_baidu_link_without_share_code() {
        let error = analyze("https://pan.baidu.com/").unwrap_err();
        assert!(error.contains("分享编号"), "{error}");
    }

    #[test]
    fn reads_google_file_links() {
        for link in [
            "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view?usp=sharing",
            "https://drive.google.com/open?id=1AbCdEfGhIjKlMnOp",
        ] {
            let parsed = analyze(link).unwrap();
            assert_eq!(parsed.provider, Provider::Google);
            assert_eq!(parsed.remote_id.as_deref(), Some("1AbCdEfGhIjKlMnOp"));
            assert!(parsed.direct_fetch);
        }
    }

    #[test]
    fn marks_google_folder_and_docs_as_not_ready() {
        let folder = analyze("https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp").unwrap();
        assert_eq!(folder.kind, ShareKind::Folder);
        assert!(!folder.direct_fetch);

        let docs = analyze("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit").unwrap();
        assert!(!docs.direct_fetch);
        assert!(docs.note.unwrap().contains("下载"));
    }

    #[test]
    fn recognizes_unsupported_cloud_drives_without_pretending() {
        for (link, provider) in [
            ("https://pan.quark.cn/s/abc123def", Provider::Quark),
            ("https://www.alipan.com/s/abc123def", Provider::Aliyun),
            ("https://1drv.ms/u/s!AbCdEf", Provider::OneDrive),
        ] {
            let parsed = analyze(link).unwrap();
            assert_eq!(parsed.provider, provider);
            assert!(!parsed.direct_fetch);
            assert!(parsed.note.is_some());
        }
    }

    #[test]
    fn reads_direct_file_links() {
        let parsed =
            analyze("下载地址：https://example.com/books/系统之美.epub?token=abc").unwrap();
        assert_eq!(parsed.provider, Provider::Direct);
        assert_eq!(parsed.format.as_deref(), Some("epub"));
        assert!(parsed.direct_fetch);
        assert_eq!(parsed.file_name.as_deref(), Some("系统之美.epub"));

        let no_ext = analyze("https://example.com/download/42").unwrap();
        assert!(no_ext.format.is_none());
        assert!(no_ext.note.unwrap().contains("响应头"));
    }

    #[test]
    fn rejects_unsupported_archive_links() {
        let error = analyze("https://example.com/books.zip").unwrap_err();
        assert!(error.contains("暂不支持"), "{error}");
    }

    #[test]
    fn rejects_text_without_url() {
        assert!(analyze("提取码 abcd").unwrap_err().contains("没有找到链接"));
        assert!(analyze("   ").unwrap_err().contains("粘贴"));
    }

    #[test]
    fn trims_markdown_and_chinese_punctuation() {
        let parsed = analyze("（链接：https://example.com/a.pdf）。").unwrap();
        assert_eq!(parsed.format.as_deref(), Some("pdf"));
        assert_eq!(parsed.share_url, "https://example.com/a.pdf");
    }
}

use super::{escape_attr, escape_text, split_html_chapters, ChapterHtml, Conversion, ImageStore};
use ego_tree::NodeRef;
use scraper::{Html, Node};
use std::fs;
use std::path::{Path, PathBuf};

const ALLOWED_TAGS: &[&str] = &[
    "p",
    "div",
    "span",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "ul",
    "ol",
    "li",
    "blockquote",
    "pre",
    "code",
    "em",
    "strong",
    "b",
    "i",
    "u",
    "s",
    "del",
    "br",
    "hr",
    "table",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "th",
    "td",
    "figure",
    "figcaption",
    "sup",
    "sub",
    "dl",
    "dt",
    "dd",
    "img",
    "a",
    "section",
    "article",
];

const DROP_TAGS: &[&str] = &[
    "script", "style", "iframe", "object", "embed", "noscript", "svg", "math", "form", "input",
    "button", "select", "textarea", "template", "link", "meta", "audio", "video", "canvas",
];

fn decode(bytes: &[u8]) -> String {
    if let Some((encoding, _)) = encoding_rs::Encoding::for_bom(bytes) {
        return encoding.decode(bytes).0.into_owned();
    }
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]).to_ascii_lowercase();
    let label = head.find("charset=").map(|index| {
        let rest = &head[index + "charset=".len()..];
        rest.trim_start_matches(['"', '\''])
            .split(['"', '\'', ';', ' ', '>', '/'])
            .next()
            .unwrap_or("")
            .to_string()
    });
    let encoding = label
        .as_deref()
        .and_then(|value| encoding_rs::Encoding::for_label(value.as_bytes()))
        .unwrap_or(encoding_rs::UTF_8);
    encoding.decode(bytes).0.into_owned()
}

fn resolve_image(source: &str, base_dir: &Path) -> Option<PathBuf> {
    let source = source.trim();
    if source.is_empty()
        || source.starts_with("http://")
        || source.starts_with("https://")
        || source.starts_with("data:")
    {
        return None;
    }
    let source = source.split(['#', '?']).next().unwrap_or(source);
    let path = if let Some(rest) = source.strip_prefix("file://") {
        PathBuf::from(rest)
    } else {
        let candidate = PathBuf::from(source);
        if candidate.is_absolute() {
            candidate
        } else {
            base_dir.join(candidate)
        }
    };
    if path.is_file() {
        Some(path)
    } else {
        None
    }
}

fn safe_href(href: &str) -> Option<String> {
    let href = href.trim();
    if href.is_empty() {
        return None;
    }
    let lower = href.to_ascii_lowercase();
    if lower.starts_with("javascript:")
        || lower.starts_with("data:")
        || lower.starts_with("vbscript:")
    {
        return None;
    }
    if href.starts_with('#')
        || lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("mailto:")
    {
        return Some(href.to_string());
    }
    // 相对链接指向本地文件，转换后不存在对应资源，直接降级为纯文本
    None
}

/// 作者 CSS 只保留离线可用的部分：去掉 @import，url() 只允许 data URI。
/// 远程字体/背景图既容易失败，也会在阅读时产生外部请求。
fn sanitize_css(css: &str) -> String {
    let mut out = String::new();
    let mut rest = css;
    loop {
        let lower = rest.to_ascii_lowercase();
        let Some(index) = lower.find("@import") else {
            break;
        };
        out.push_str(&rest[..index]);
        match rest[index..].find(';') {
            Some(end) => rest = &rest[index + end + 1..],
            None => {
                rest = "";
                break;
            }
        }
    }
    out.push_str(rest);

    let mut sanitized = String::new();
    let mut cursor = 0usize;
    let lower = out.to_ascii_lowercase();
    while let Some(relative) = lower[cursor..].find("url(") {
        let start = cursor + relative;
        sanitized.push_str(&out[cursor..start]);
        let inner_start = start + 4;
        let Some(close) = out[inner_start..].find(')') else {
            sanitized.push_str(&out[start..]);
            return sanitized;
        };
        let value = out[inner_start..inner_start + close]
            .trim()
            .trim_matches(['"', '\''])
            .trim();
        if value.to_ascii_lowercase().starts_with("data:") {
            sanitized.push_str(&out[start..inner_start + close + 1]);
        } else {
            sanitized.push_str("none");
        }
        cursor = inner_start + close + 1;
    }
    sanitized.push_str(&out[cursor..]);
    sanitized
}

fn collect_styles(document: &Html) -> String {
    let Ok(selector) = scraper::Selector::parse("style") else {
        return String::new();
    };
    document
        .select(&selector)
        .map(|element| element.text().collect::<String>())
        .collect::<Vec<_>>()
        .join("\n")
}

fn body_element(document: &Html) -> scraper::ElementRef<'_> {
    if let Ok(selector) = scraper::Selector::parse("body") {
        if let Some(element) = document.select(&selector).next() {
            return element;
        }
    }
    document.root_element()
}

fn meta_author(document: &Html) -> Option<String> {
    for selector in [
        "meta[name=author]",
        "meta[property='article:author']",
        "meta[name='twitter:creator']",
    ] {
        let Ok(selector) = scraper::Selector::parse(selector) else {
            continue;
        };
        if let Some(value) = document
            .select(&selector)
            .next()
            .and_then(|element| element.value().attr("content"))
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            return Some(value.to_string());
        }
    }
    None
}

fn document_language(document: &Html) -> Option<String> {
    scraper::Selector::parse("html")
        .ok()
        .and_then(|selector| document.select(&selector).next())
        .and_then(|element| element.value().attr("lang"))
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| Some("zh".to_string()))
}

/// 原版阅读要保留作者样式，因此 class / id / style 等属性需要透传；
/// EPUB 转换仍然只保留渲染必需属性，避免污染阅读器排版。
fn render_node(
    node: NodeRef<'_, Node>,
    base_dir: &Path,
    store: &mut ImageStore,
    degraded: &mut usize,
    out: &mut String,
    preserve: bool,
) {
    match node.value() {
        Node::Text(text) => out.push_str(&escape_text(&text.text)),
        Node::Element(element) => {
            let name = element.name().to_ascii_lowercase();
            if DROP_TAGS.contains(&name.as_str()) {
                *degraded += 1;
                return;
            }
            if name == "img" {
                let alt = element.attr("alt").unwrap_or("").trim();
                let source = element.attr("src").unwrap_or("");
                let resolved = resolve_image(source, base_dir).and_then(|path| {
                    let extension = path.extension().and_then(|value| value.to_str())?;
                    let key = path.to_string_lossy().to_string();
                    let bytes = fs::read(&path).ok()?;
                    store.add(&key, extension, bytes)
                });
                match resolved {
                    Some(source) => {
                        out.push_str(&format!(
                            "<img src=\"{}\" alt=\"{}\"",
                            escape_attr(&source),
                            escape_attr(alt)
                        ));
                        if preserve {
                            if let Some(class) = element.attr("class") {
                                out.push_str(&format!(" class=\"{}\"", escape_attr(class)));
                            }
                            if let Some(style) = element.attr("style") {
                                let style = sanitize_css(style);
                                if !style.trim().is_empty() {
                                    out.push_str(&format!(
                                        " style=\"{}\"",
                                        escape_attr(style.trim())
                                    ));
                                }
                            }
                        }
                        out.push_str("/>");
                    }
                    None => {
                        *degraded += 1;
                        if !alt.is_empty() {
                            out.push_str(&format!(
                                "<span class=\"missing-image\">{}</span>",
                                escape_text(alt)
                            ));
                        }
                    }
                }
                return;
            }
            if name == "br" {
                out.push_str("<br/>");
                return;
            }
            if name == "hr" {
                out.push_str("<hr/>");
                return;
            }

            let allowed = ALLOWED_TAGS.contains(&name.as_str());
            if allowed {
                out.push('<');
                out.push_str(&name);
                if name == "a" {
                    if let Some(href) = element.attr("href").and_then(safe_href) {
                        out.push_str(&format!(" href=\"{}\"", escape_attr(&href)));
                    }
                } else if name == "td" || name == "th" {
                    for attribute in ["colspan", "rowspan"] {
                        if let Some(value) = element.attr(attribute) {
                            if value.chars().all(|ch| ch.is_ascii_digit()) {
                                out.push_str(&format!(" {attribute}=\"{value}\""));
                            }
                        }
                    }
                }
                if preserve {
                    for attribute in ["class", "id", "title", "dir", "lang"] {
                        if let Some(value) = element.attr(attribute) {
                            out.push_str(&format!(" {attribute}=\"{}\"", escape_attr(value)));
                        }
                    }
                    if let Some(style) = element.attr("style") {
                        let style = sanitize_css(style);
                        if !style.trim().is_empty() {
                            out.push_str(&format!(" style=\"{}\"", escape_attr(style.trim())));
                        }
                    }
                }
                out.push('>');
            }

            for child in node.children() {
                render_node(child, base_dir, store, degraded, out, preserve);
            }

            if allowed {
                out.push_str(&format!("</{name}>"));
            }
        }
        _ => {}
    }
}

fn text_of(document: &Html, selector: &str) -> Option<String> {
    let selector = scraper::Selector::parse(selector).ok()?;
    let text = document
        .select(&selector)
        .next()?
        .text()
        .collect::<Vec<_>>()
        .join(" ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

fn body_root<'a>(document: &'a Html) -> scraper::ElementRef<'a> {
    for selector in ["article", "main", "[role=main]", "body"] {
        if let Ok(selector) = scraper::Selector::parse(selector) {
            if let Some(element) = document.select(&selector).next() {
                return element;
            }
        }
    }
    document.root_element()
}

pub fn convert(path: &Path) -> Result<Conversion, String> {
    let bytes = fs::read(path).map_err(|error| format!("读取文档失败：{error}"))?;
    let source = decode(&bytes);
    let document = Html::parse_document(&source);
    let base_dir = path.parent().unwrap_or_else(|| Path::new("."));

    let title = text_of(&document, "title")
        .or_else(|| text_of(&document, "h1"))
        .or_else(|| {
            path.file_stem()
                .and_then(|value| value.to_str())
                .map(str::to_string)
        });
    let author = meta_author(&document);
    let language = document_language(&document);

    let mut store = ImageStore::new();
    let mut degraded = 0usize;
    let mut rendered = String::new();
    for child in body_root(&document).children() {
        render_node(
            child,
            base_dir,
            &mut store,
            &mut degraded,
            &mut rendered,
            false,
        );
    }

    let mut messages = Vec::new();
    if degraded > 0 {
        messages.push(format!("已简化 {degraded} 处脚本、表单或缺失图片"));
    }

    let chapters: Vec<ChapterHtml> =
        split_html_chapters(&rendered, title.as_deref().unwrap_or("正文"));

    Ok(Conversion {
        title,
        author,
        language,
        chapters,
        images: store.images,
        degraded: messages,
        toc: Vec::new(),
    })
}

pub fn metadata(path: &Path) -> Result<(Option<String>, Option<String>, Option<String>), String> {
    let bytes = fs::read(path).map_err(|error| format!("读取文档失败：{error}"))?;
    let source = decode(&bytes);
    let document = Html::parse_document(&source);
    let title = text_of(&document, "title")
        .or_else(|| text_of(&document, "h1"))
        .or_else(|| {
            path.file_stem()
                .and_then(|value| value.to_str())
                .map(str::to_string)
        });
    Ok((title, meta_author(&document), document_language(&document)))
}

/// 原版 HTML：保留作者结构与样式，脚本/表单照旧剔除，图片内联成 data URI。
pub fn render_original(path: &Path) -> Result<super::OriginalHtml, String> {
    let bytes = fs::read(path).map_err(|error| format!("读取文档失败：{error}"))?;
    let source = decode(&bytes);
    let document = Html::parse_document(&source);
    let base_dir = path.parent().unwrap_or_else(|| Path::new("."));

    let title = text_of(&document, "title")
        .or_else(|| text_of(&document, "h1"))
        .or_else(|| {
            path.file_stem()
                .and_then(|value| value.to_str())
                .map(str::to_string)
        });
    let css = sanitize_css(&collect_styles(&document));

    let mut store = ImageStore::inline();
    let mut degraded = 0usize;
    let mut html = String::new();
    for child in body_element(&document).children() {
        render_node(child, base_dir, &mut store, &mut degraded, &mut html, true);
    }

    let mut messages = Vec::new();
    if degraded > 0 {
        messages.push(format!("已简化 {degraded} 处脚本、表单或缺失图片"));
    }
    Ok(super::OriginalHtml {
        title,
        author: meta_author(&document),
        language: document_language(&document),
        html,
        css,
        degraded: messages,
    })
}

/// Markdown 转出的 HTML 与内联原始 HTML 共用同一套清洗规则。
pub(super) fn sanitize_inline_html(source: &str, base_dir: &Path) -> (String, String, Vec<String>) {
    let document = Html::parse_document(source);
    let css = sanitize_css(&collect_styles(&document));
    let mut store = ImageStore::inline();
    let mut degraded = 0usize;
    let mut html = String::new();
    for child in body_element(&document).children() {
        render_node(child, base_dir, &mut store, &mut degraded, &mut html, true);
    }
    let mut messages = Vec::new();
    if degraded > 0 {
        messages.push(format!("已简化 {degraded} 处脚本、表单或缺失图片"));
    }
    (html, css, messages)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_scripts_and_keeps_paragraphs() {
        let html = "<html><body><script>alert(1)</script><p>正文</p></body></html>";
        let document = Html::parse_document(html);
        let mut store = ImageStore::new();
        let mut degraded = 0;
        let mut out = String::new();
        for child in body_root(&document).children() {
            render_node(
                child,
                Path::new("."),
                &mut store,
                &mut degraded,
                &mut out,
                false,
            );
        }
        assert!(out.contains("<p>正文</p>"));
        assert!(!out.contains("script"));
        assert_eq!(degraded, 1);
    }

    #[test]
    fn drops_javascript_links_but_keeps_text() {
        let html = r#"<body><a href="javascript:alert(1)">点我</a></body>"#;
        let document = Html::parse_document(html);
        let mut store = ImageStore::new();
        let mut degraded = 0;
        let mut out = String::new();
        for child in body_root(&document).children() {
            render_node(
                child,
                Path::new("."),
                &mut store,
                &mut degraded,
                &mut out,
                false,
            );
        }
        assert!(out.contains("点我"));
        assert!(!out.contains("javascript"));
    }

    #[test]
    fn detects_meta_charset() {
        let mut bytes = b"<meta charset=\"gbk\"><p>".to_vec();
        let (encoded, _, _) = encoding_rs::GBK.encode("中文");
        bytes.extend_from_slice(&encoded);
        bytes.extend_from_slice(b"</p>");
        let text = decode(&bytes);
        assert!(text.contains("中文"));
    }
}

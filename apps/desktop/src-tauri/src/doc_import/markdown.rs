use super::{escape_attr, escape_text, split_html_chapters, ChapterHtml, Conversion, ImageStore};
use pulldown_cmark::{html, CowStr, Event, Options, Parser, Tag, TagEnd};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

/// 文件夹导入时，把指向另一个 Markdown 的链接改写到它的章节文件。
pub(super) type LinkTargets = HashMap<PathBuf, String>;

pub(super) struct BodyConversion {
    pub html: String,
    pub title: Option<String>,
    pub author: Option<String>,
    pub degraded: Vec<String>,
}

fn decode_percent(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).unwrap_or("");
            if let Ok(byte) = u8::from_str_radix(hex, 16) {
                out.push(byte);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn resolve_image(destination: &str, base_dir: &Path) -> Option<PathBuf> {
    let destination = decode_percent(destination.split(['#', '?']).next().unwrap_or(destination));
    let destination = destination.trim();
    if destination.is_empty()
        || destination.starts_with("http://")
        || destination.starts_with("https://")
        || destination.starts_with("data:")
    {
        return None;
    }
    let path = if let Some(rest) = destination.strip_prefix("file://") {
        PathBuf::from(rest)
    } else {
        let candidate = PathBuf::from(destination);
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

fn is_dangerous_link(destination: &str) -> bool {
    let lower = destination.trim().to_ascii_lowercase();
    lower.starts_with("javascript:") || lower.starts_with("data:") || lower.starts_with("vbscript:")
}

/// 只在文件夹导入时生效：同目录/子目录的 Markdown、以及带 README 的目录，
/// 都映射到对应章节。找不到映射时保持原链接不动。
fn rewrite_link(destination: &str, base_dir: &Path, links: &LinkTargets) -> Option<String> {
    if destination.is_empty() || destination.starts_with('#') {
        return None;
    }
    if destination.contains("://") || is_dangerous_link(destination) {
        return None;
    }
    let (raw_path, anchor) = match destination.split_once('#') {
        Some((path, anchor)) => (path, format!("#{anchor}")),
        None => (destination, String::new()),
    };
    let raw_path = raw_path.split('?').next().unwrap_or(raw_path);
    let decoded = decode_percent(raw_path).trim().to_string();
    if decoded.is_empty() {
        return None;
    }
    let candidate = PathBuf::from(&decoded);
    let candidate = if candidate.is_absolute() {
        candidate
    } else {
        base_dir.join(&candidate)
    };
    let mut candidates = vec![candidate.clone()];
    for readme in ["README.md", "readme.md", "Readme.md", "index.md"] {
        candidates.push(candidate.join(readme));
    }
    for path in candidates {
        let Ok(canonical) = path.canonicalize() else {
            continue;
        };
        if let Some(target) = links.get(&canonical) {
            return Some(format!("{target}{anchor}"));
        }
    }
    None
}

fn strip_front_matter(text: &str) -> (Option<String>, Option<String>, String) {
    let mut lines = text.lines();
    if lines.next().map(str::trim) != Some("---") {
        return (None, None, text.to_string());
    }
    let mut title = None;
    let mut author = None;
    let mut rest = Vec::new();
    let mut closed = false;
    for line in lines {
        if !closed {
            if line.trim() == "---" {
                closed = true;
                continue;
            }
            if let Some((key, value)) = line.split_once(':') {
                let value = value.trim().trim_matches(['"', '\'']).to_string();
                match key.trim().to_ascii_lowercase().as_str() {
                    "title" if !value.is_empty() => title = Some(value),
                    "author" if !value.is_empty() => author = Some(value),
                    _ => {}
                }
            }
            continue;
        }
        rest.push(line);
    }
    if !closed {
        return (None, None, text.to_string());
    }
    (title, author, rest.join("\n"))
}

/// 单个 Markdown 文件转成整段 HTML：不切章，图片写进共享的 ImageStore。
pub(super) fn convert_body(
    path: &Path,
    store: &mut ImageStore,
    links: &LinkTargets,
) -> Result<BodyConversion, String> {
    let raw = fs::read(path).map_err(|error| format!("读取文档失败：{error}"))?;
    let text = String::from_utf8_lossy(&raw)
        .trim_start_matches('\u{feff}')
        .to_string();
    let (front_title, front_author, body) = strip_front_matter(&text);
    let base_dir = path.parent().unwrap_or_else(|| Path::new("."));

    let options =
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_FOOTNOTES;
    let parser = Parser::new_ext(&body, options);

    let mut events: Vec<Event> = Vec::new();
    let mut degraded_html = 0usize;
    let mut skipped_links = 0usize;
    let mut image: Option<(Option<String>, String, String)> = None;
    let mut heading: Option<(String, bool)> = None;
    let mut first_heading: Option<String> = None;

    for event in parser {
        if let Some((_, alt, _)) = image.as_mut() {
            match &event {
                Event::Text(value) | Event::Code(value) => alt.push_str(value),
                Event::End(TagEnd::Image) => {}
                _ => {}
            }
            if let Event::End(TagEnd::Image) = event {
                let (source, alt, title) = image.take().unwrap_or_default();
                match source {
                    Some(source) => {
                        let title_attr = if title.is_empty() {
                            String::new()
                        } else {
                            format!(" title=\"{}\"", escape_attr(&title))
                        };
                        events.push(Event::Html(
                            format!(
                                "<img src=\"{}\" alt=\"{}\"{}/>",
                                escape_attr(&source),
                                escape_attr(&alt),
                                title_attr
                            )
                            .into(),
                        ));
                    }
                    None => {
                        if !alt.trim().is_empty() {
                            events.push(Event::Html(
                                format!(
                                    "<span class=\"missing-image\">{}</span>",
                                    escape_text(alt.trim())
                                )
                                .into(),
                            ));
                        }
                    }
                }
            }
            continue;
        }

        match event {
            Event::Start(Tag::Image {
                dest_url, title, ..
            }) => {
                let destination = dest_url.to_string();
                let title = title.to_string();
                let source = resolve_image(&destination, base_dir).and_then(|image_path| {
                    let extension = image_path.extension().and_then(|value| value.to_str())?;
                    let key = image_path.to_string_lossy().to_string();
                    let bytes = fs::read(&image_path).ok()?;
                    store.add(&key, extension, bytes)
                });
                image = Some((source, String::new(), title));
            }
            Event::Start(Tag::Link {
                link_type,
                dest_url,
                title,
                id,
            }) => {
                if is_dangerous_link(&dest_url) {
                    skipped_links += 1;
                } else {
                    let dest_url = rewrite_link(&dest_url, base_dir, links)
                        .map(CowStr::from)
                        .unwrap_or(dest_url);
                    events.push(Event::Start(Tag::Link {
                        link_type,
                        dest_url,
                        title,
                        id,
                    }));
                }
            }
            Event::End(TagEnd::Link) => {
                if skipped_links > 0 {
                    skipped_links -= 1;
                } else {
                    events.push(Event::End(TagEnd::Link));
                }
            }
            Event::Start(Tag::Heading { level, .. }) => {
                heading = Some((
                    String::new(),
                    matches!(level, pulldown_cmark::HeadingLevel::H1),
                ));
                events.push(Event::Start(Tag::Heading {
                    level,
                    id: None,
                    classes: Vec::new(),
                    attrs: Vec::new(),
                }));
            }
            Event::End(TagEnd::Heading(level)) => {
                if let Some((title, is_first)) = heading.take() {
                    if is_first && first_heading.is_none() && !title.trim().is_empty() {
                        first_heading = Some(title.trim().to_string());
                    }
                }
                events.push(Event::End(TagEnd::Heading(level)));
            }
            Event::Text(value) => {
                if let Some((title, _)) = heading.as_mut() {
                    title.push_str(&value);
                }
                events.push(Event::Text(value));
            }
            Event::Html(_) | Event::InlineHtml(_) => {
                degraded_html += 1;
            }
            other => events.push(other),
        }
    }

    let mut rendered = String::new();
    html::push_html(&mut rendered, events.into_iter());

    let mut degraded = Vec::new();
    if degraded_html > 0 {
        degraded.push(format!("已移除 {degraded_html} 段原始 HTML"));
    }

    Ok(BodyConversion {
        html: rendered,
        title: front_title.or(first_heading),
        author: front_author,
        degraded,
    })
}

pub fn convert(path: &Path) -> Result<Conversion, String> {
    let mut store = ImageStore::new();
    let body = convert_body(path, &mut store, &LinkTargets::new())?;
    let chapters: Vec<ChapterHtml> =
        split_html_chapters(&body.html, body.title.as_deref().unwrap_or("正文"));

    Ok(Conversion {
        title: body.title,
        author: body.author,
        language: Some("zh".to_string()),
        chapters,
        images: store.images,
        degraded: body.degraded,
        toc: Vec::new(),
    })
}

fn first_heading(text: &str) -> Option<String> {
    let options =
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_FOOTNOTES;
    let mut capturing = false;
    let mut title = String::new();
    for event in Parser::new_ext(text, options) {
        match event {
            Event::Start(Tag::Heading { .. }) => {
                capturing = true;
                title.clear();
            }
            Event::End(TagEnd::Heading(_)) if capturing => {
                let value = title.trim().to_string();
                if !value.is_empty() {
                    return Some(value);
                }
                capturing = false;
            }
            Event::Text(value) | Event::Code(value) if capturing => title.push_str(&value),
            _ => {}
        }
    }
    None
}

pub fn metadata(path: &Path) -> Result<(Option<String>, Option<String>), String> {
    let raw = fs::read(path).map_err(|error| format!("读取文档失败：{error}"))?;
    let text = String::from_utf8_lossy(&raw)
        .trim_start_matches('\u{feff}')
        .to_string();
    let (front_title, front_author, body) = strip_front_matter(&text);
    Ok((front_title.or_else(|| first_heading(&body)), front_author))
}

/// 原版 Markdown：不切章、保留内联 HTML（清洗后），图片内联成 data URI。
pub fn render_original(path: &Path) -> Result<super::OriginalHtml, String> {
    let raw = fs::read(path).map_err(|error| format!("读取文档失败：{error}"))?;
    let text = String::from_utf8_lossy(&raw)
        .trim_start_matches('\u{feff}')
        .to_string();
    let (front_title, front_author, body) = strip_front_matter(&text);
    let base_dir = path.parent().unwrap_or_else(|| Path::new("."));

    let options =
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_FOOTNOTES;
    let mut rendered = String::new();
    html::push_html(&mut rendered, Parser::new_ext(&body, options));

    let (html, css, degraded) = super::html::sanitize_inline_html(&rendered, base_dir);
    let title = front_title.or_else(|| first_heading(&body)).or_else(|| {
        path.file_stem()
            .and_then(|value| value.to_str())
            .map(str::to_string)
    });
    Ok(super::OriginalHtml {
        title,
        author: front_author,
        language: Some("zh".to_string()),
        html,
        css,
        degraded,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_front_matter_title_and_author() {
        let (title, author, body) =
            strip_front_matter("---\ntitle: 书名\nauthor: 某人\n---\n# 第一章\n");
        assert_eq!(title.as_deref(), Some("书名"));
        assert_eq!(author.as_deref(), Some("某人"));
        assert!(body.starts_with("# 第一章"));
    }

    #[test]
    fn drops_dangerous_links() {
        assert!(is_dangerous_link("javascript:alert(1)"));
        assert!(is_dangerous_link("DATA:text/html,x"));
        assert!(!is_dangerous_link("https://example.com"));
        assert!(!is_dangerous_link("#section"));
    }

    #[test]
    fn decodes_percent_encoded_paths() {
        assert_eq!(decode_percent("a%20b.png"), "a b.png");
    }
}

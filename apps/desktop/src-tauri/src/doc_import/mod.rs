#[cfg(feature = "conversion-cli")]
pub(crate) mod cli;
pub(crate) mod conversion;
pub(crate) mod diagram;
mod docx;
mod epub_build;
mod folder;
mod html;
mod markdown;
pub(crate) mod ocr;
pub(crate) mod ocr_setup;
pub(crate) mod paddle;
mod svg;

use crate::{db, epub, origin, sha256_file, AppState};
use base64::Engine as _;
use serde::Serialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_SOURCE_BYTES: u64 = 512 * 1024 * 1024;

pub(crate) struct ChapterHtml {
    pub title: String,
    pub body: String,
}

/// 目录树节点；`chapter` 为空的是只有分组意义的文件夹。
pub(crate) struct TocNode {
    pub title: String,
    pub chapter: Option<usize>,
    pub children: Vec<TocNode>,
}

pub(crate) struct ImageAsset {
    pub name: String,
    pub media_type: &'static str,
    pub bytes: Vec<u8>,
}

pub(crate) struct Conversion {
    pub title: Option<String>,
    pub author: Option<String>,
    pub language: Option<String>,
    pub chapters: Vec<ChapterHtml>,
    pub images: Vec<ImageAsset>,
    pub degraded: Vec<String>,
    /// 非空时按它生成嵌套目录；为空则退化成章节平铺。
    pub toc: Vec<TocNode>,
}

/// 原版阅读：清洗后的单篇 HTML 与作者样式，不切章、不改写排版。
pub(crate) struct OriginalHtml {
    pub title: Option<String>,
    pub author: Option<String>,
    pub language: Option<String>,
    pub html: String,
    pub css: String,
    pub degraded: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderedDocument {
    pub title: Option<String>,
    pub author: Option<String>,
    pub language: Option<String>,
    pub html: String,
    pub css: String,
    pub degraded: Vec<String>,
}

fn media_type_for(extension: &str) -> Option<&'static str> {
    match extension.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

fn canonical_extension(extension: &str) -> Option<&'static str> {
    match extension.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => Some("jpg"),
        "png" => Some("png"),
        "gif" => Some("gif"),
        "webp" => Some("webp"),
        "svg" => Some("svg"),
        _ => None,
    }
}

/// EPUB 打包时图片落到 images/；原版阅读没有资源包，直接内联成 data URI。
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum ImageMode {
    Epub,
    Inline,
}

/// 收集文档内图片，同一来源只写一份；返回章节里可用的相对路径。
pub(crate) struct ImageStore {
    mode: ImageMode,
    pub images: Vec<ImageAsset>,
    by_key: HashMap<String, String>,
}

impl ImageStore {
    pub fn new() -> Self {
        Self {
            mode: ImageMode::Epub,
            images: Vec::new(),
            by_key: HashMap::new(),
        }
    }

    pub fn inline() -> Self {
        Self {
            mode: ImageMode::Inline,
            images: Vec::new(),
            by_key: HashMap::new(),
        }
    }

    pub fn add(&mut self, key: &str, extension: &str, bytes: Vec<u8>) -> Option<String> {
        let extension = canonical_extension(extension)?;
        let media_type = media_type_for(extension)?;
        if self.mode == ImageMode::Inline {
            let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
            return Some(format!("data:{media_type};base64,{encoded}"));
        }
        if let Some(name) = self.by_key.get(key) {
            return Some(format!("../images/{name}"));
        }
        let name = format!("img-{}.{extension}", self.images.len() + 1);
        self.images.push(ImageAsset {
            name: name.clone(),
            media_type,
            bytes,
        });
        self.by_key.insert(key.to_string(), name.clone());
        Some(format!("../images/{name}"))
    }
}

fn sha256_text(value: &str) -> String {
    hex::encode(Sha256::digest(value.as_bytes()))
}

fn escape_xml_text(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn escape_xml_attr(value: &str) -> String {
    escape_xml_text(value).replace('"', "&quot;")
}

pub(crate) fn escape_text(value: &str) -> String {
    escape_xml_text(value)
}

pub(crate) fn escape_attr(value: &str) -> String {
    escape_xml_attr(value)
}

fn decode_entities(value: &str) -> String {
    value
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
}

fn strip_tags(value: &str) -> String {
    let mut text = String::new();
    let mut in_tag = false;
    for ch in value.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => text.push(ch),
            _ => {}
        }
    }
    decode_entities(text.trim())
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn heading_title(html: &str, start: usize, level: &str) -> Option<String> {
    let open_end = html[start..].find('>')? + start + 1;
    let close = format!("</{level}>");
    let close_start = html[open_end..].find(&close)? + open_end;
    let title = strip_tags(&html[open_end..close_start]);
    if title.is_empty() {
        None
    } else {
        Some(title.chars().take(120).collect())
    }
}

/// 按 h1（没有 h1 时退到 h2）切章；无标题文档按体积切成若干部分。
fn split_html_chapters(html: &str, fallback_title: &str) -> Vec<ChapterHtml> {
    let level = if html.contains("<h1") {
        "h1"
    } else if html.contains("<h2") {
        "h2"
    } else {
        return split_by_size(html, fallback_title);
    };
    let marker = format!("<{level}");
    let mut positions = Vec::new();
    let mut cursor = 0usize;
    while let Some(found) = html[cursor..].find(&marker) {
        let index = cursor + found;
        positions.push(index);
        cursor = index + marker.len();
    }
    if positions.is_empty() {
        return split_by_size(html, fallback_title);
    }

    let mut chapters = Vec::new();
    let first = positions[0];
    let intro = html[..first].trim();
    if !intro.is_empty() {
        chapters.push(ChapterHtml {
            title: fallback_title.to_string(),
            body: intro.to_string(),
        });
    }
    for (index, start) in positions.iter().enumerate() {
        let end = positions.get(index + 1).copied().unwrap_or(html.len());
        let body = html[*start..end].trim();
        if body.is_empty() {
            continue;
        }
        let title = heading_title(html, *start, level)
            .unwrap_or_else(|| format!("第 {} 节", chapters.len() + 1));
        chapters.push(ChapterHtml {
            title,
            body: body.to_string(),
        });
    }
    if chapters.is_empty() {
        vec![ChapterHtml {
            title: fallback_title.to_string(),
            body: html.trim().to_string(),
        }]
    } else {
        chapters
    }
}

fn split_by_size(html: &str, fallback_title: &str) -> Vec<ChapterHtml> {
    const CHUNK: usize = 160 * 1024;
    if html.len() <= CHUNK {
        return vec![ChapterHtml {
            title: fallback_title.to_string(),
            body: html.to_string(),
        }];
    }
    let mut chapters = Vec::new();
    let mut start = 0usize;
    while start < html.len() {
        let mut end = (start + CHUNK).min(html.len());
        while end < html.len() && !html.is_char_boundary(end) {
            end -= 1;
        }
        if end < html.len() {
            if let Some(relative) = html[start..end].rfind("</p>") {
                let candidate = start + relative + 4;
                if candidate > start + CHUNK / 2 {
                    end = candidate;
                }
            }
        }
        let body = html[start..end].trim();
        if !body.is_empty() {
            chapters.push(ChapterHtml {
                title: if chapters.is_empty() {
                    fallback_title.to_string()
                } else {
                    format!("{fallback_title}（{}）", chapters.len() + 1)
                },
                body: body.to_string(),
            });
        }
        start = end;
    }
    chapters
}

pub(crate) fn detect_kind(path: &Path) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("md") | Some("markdown") => Some("markdown"),
        Some("html") | Some("htm") => Some("html"),
        Some("docx") => Some("docx"),
        _ => None,
    }
}

fn canonical_format(kind: &str) -> Option<&'static str> {
    match kind {
        "markdown" => Some("md"),
        "html" => Some("html"),
        "docx" => Some("docx"),
        _ => None,
    }
}

fn conversion_for(source: &Path, kind: &str) -> Result<Conversion, String> {
    match kind {
        "markdown" => markdown::convert(source),
        "html" => html::convert(source),
        "docx" => docx::convert(source),
        _ => Err("暂不支持该文档格式".to_string()),
    }
}

fn metadata_for(source: &Path, kind: &str) -> (Option<String>, Option<String>, Option<String>) {
    let (title, author, language) = match kind {
        "markdown" => markdown::metadata(source)
            .map(|(title, author)| (title, author, None))
            .unwrap_or_default(),
        "html" => html::metadata(source).unwrap_or_default(),
        "docx" => docx::metadata(source).unwrap_or_default(),
        _ => (None, None, None),
    };
    (title, author, language)
}

fn normalized_title(title: Option<String>, source: &Path) -> String {
    title
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| {
            source
                .file_stem()
                .and_then(|value| value.to_str())
                .unwrap_or("未命名文档")
                .to_string()
        })
        .chars()
        .take(300)
        .collect()
}

/// mode = "native" 原样入库；其他值（含缺省）转成 EPUB。
/// 传入文件夹时按「一个文件夹 = 一本书」合并成一个 EPUB，mode 被忽略。
pub fn import(state: &AppState, raw_path: &str, mode: &str) -> Result<db::Book, String> {
    let source = PathBuf::from(raw_path.trim());
    if source.as_os_str().is_empty() {
        return Err("请选择一个文件或文件夹".to_string());
    }
    let metadata = fs::metadata(&source).map_err(|error| format!("无法读取文件：{error}"))?;
    if metadata.is_dir() {
        return folder::import(state, &source);
    }
    let kind = detect_kind(&source)
        .ok_or_else(|| "只支持 Markdown、HTML 与 Word .docx 文档".to_string())?;
    if !metadata.is_file() {
        return Err("请选择一个文件或文件夹".to_string());
    }
    if metadata.len() > MAX_SOURCE_BYTES {
        return Err("文件超过 512MB，暂不支持".to_string());
    }

    if mode == "native" {
        import_native(state, &source, kind)
    } else {
        import_epub(state, &source, kind)
    }
}

/// 文件夹里按阅读顺序排好的 Markdown 相对路径；空数组表示不是书稿目录。
pub fn list_markdown_files(root: &Path) -> Result<Vec<String>, String> {
    folder::list(root)
}

fn import_epub(state: &AppState, source: &Path, kind: &str) -> Result<db::Book, String> {
    let conversion = conversion_for(source, kind)?;
    if conversion.chapters.is_empty() {
        return Err("文档里没有可读正文".to_string());
    }

    let id = sha256_file(source)?;
    {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        if let Some(existing) = db::find_by_hash(&conn, &id)? {
            return db::get_book(&conn, &existing)?.ok_or_else(|| "重复书籍记录缺失".to_string());
        }
    }

    let source_name = source
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("文档")
        .to_string();
    build_epub_book(
        state,
        source,
        kind,
        conversion,
        &id,
        &id,
        &source_name,
        json!({ "reading_mode": "epub" }),
    )
}

fn import_native(state: &AppState, source: &Path, kind: &str) -> Result<db::Book, String> {
    let format = canonical_format(kind).ok_or_else(|| "暂不支持该文档格式".to_string())?;
    let source_hash = sha256_file(source)?;
    // 同一份源文件可以同时存在「原样」和「转 EPUB」两本，用形态后缀区分主键。
    let id = sha256_text(&format!("{source_hash}:native"));
    {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        if let Some(existing) = db::find_by_hash(&conn, &id)? {
            return db::get_book(&conn, &existing)?.ok_or_else(|| "重复书籍记录缺失".to_string());
        }
    }

    // 元数据解析同时充当可读性校验：打不开的 Word / HTML 在这里就失败。
    let (title, author, language) = metadata_for(source, kind);
    let title = normalized_title(title, source);
    let source_name = source
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("文档")
        .to_string();

    let file_name = format!("{id}.{format}");
    let destination = state.books_dir.join(&file_name);
    let staging = state.books_dir.join(format!("{file_name}.part"));
    let sidecar = origin::file_name(&id);
    let staging_sidecar = state.books_dir.join(format!("{sidecar}.part"));

    let result = (|| -> Result<db::Book, String> {
        fs::copy(source, &staging).map_err(|error| format!("复制文件失败：{error}"))?;
        let detail = json!({
            "source_name": source_name,
            "source_hash": source_hash,
            "reading_mode": "native",
        });
        origin::write(&staging_sidecar, kind, crate::now_millis(), detail)?;
        fs::rename(&staging, &destination).map_err(|error| format!("保存文档失败：{error}"))?;
        fs::rename(&staging_sidecar, state.books_dir.join(&sidecar))
            .map_err(|error| format!("保存来源信息失败：{error}"))?;

        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        let new_book = db::NewBook {
            id: &id,
            title: &title,
            author: author.as_deref(),
            language: language.as_deref(),
            format,
            // file_hash 在 books 表上唯一；这里用形态化 id，源哈希留在 sidecar 里。
            file_hash: &id,
            file_name: &file_name,
            cover_name: None,
            created_at: crate::now_millis(),
        };
        db::insert_book(&conn, &new_book).map_err(|error| error.to_string())
    })();

    if result.is_err() {
        let _ = fs::remove_file(&staging);
        let _ = fs::remove_file(&staging_sidecar);
        let _ = fs::remove_file(&destination);
        let _ = fs::remove_file(state.books_dir.join(&sidecar));
    }
    result
}

#[allow(clippy::too_many_arguments)]
fn build_epub_book(
    state: &AppState,
    source: &Path,
    kind: &str,
    mut conversion: Conversion,
    id: &str,
    source_hash: &str,
    source_name: &str,
    extra_detail: serde_json::Value,
) -> Result<db::Book, String> {
    let title = normalized_title(conversion.title.take(), source);
    conversion.title = Some(title.clone());
    if conversion.language.as_deref().unwrap_or("").is_empty() {
        conversion.language = Some("zh".to_string());
    }

    let file_name = format!("{id}.epub");
    let destination = state.books_dir.join(&file_name);
    let staging = state.books_dir.join(format!("{file_name}.part"));
    let sidecar = origin::file_name(id);
    let staging_sidecar = state.books_dir.join(format!("{sidecar}.part"));
    let mut cover_written: Option<PathBuf> = None;

    let result = (|| -> Result<db::Book, String> {
        epub_build::write(&staging, &conversion, id)?;
        let parsed = epub::parse(&staging)?;

        let mut detail = json!({
            "source_name": source_name,
            "source_hash": source_hash,
            "degraded": conversion.degraded,
        });
        if let (Some(detail), Some(extra)) = (detail.as_object_mut(), extra_detail.as_object()) {
            for (key, value) in extra {
                detail.insert(key.clone(), value.clone());
            }
        }
        origin::write(&staging_sidecar, kind, crate::now_millis(), detail)?;

        let cover = parsed.cover.as_ref().and_then(|cover| {
            let name = format!("{id}.{}", cover.extension);
            let path = state.covers_dir.join(&name);
            fs::write(&path, &cover.bytes).ok().map(|_| {
                cover_written = Some(path);
                name
            })
        });

        fs::rename(&staging, &destination).map_err(|error| format!("保存 EPUB 失败：{error}"))?;
        fs::rename(&staging_sidecar, state.books_dir.join(&sidecar))
            .map_err(|error| format!("保存来源信息失败：{error}"))?;

        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        let new_book = db::NewBook {
            id,
            title: &title,
            author: conversion.author.as_deref(),
            language: conversion.language.as_deref(),
            format: "epub",
            file_hash: id,
            file_name: &file_name,
            cover_name: cover.as_deref(),
            created_at: crate::now_millis(),
        };
        db::insert_book(&conn, &new_book).map_err(|error| error.to_string())
    })();

    if result.is_err() {
        let _ = fs::remove_file(&staging);
        let _ = fs::remove_file(&staging_sidecar);
        let _ = fs::remove_file(&destination);
        let _ = fs::remove_file(state.books_dir.join(&sidecar));
        if let Some(path) = &cover_written {
            let _ = fs::remove_file(path);
        }
    }
    result
}

/// 原版文档按原文件渲染；Word 由前端 docx-preview 渲染，不走这里。
pub fn render_document(state: &AppState, id: &str) -> Result<RenderedDocument, String> {
    let (format, file_name) = {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        let book = db::get_book(&conn, id)?.ok_or_else(|| "书籍不存在".to_string())?;
        let file_name = db::file_name(&conn, id)?.ok_or_else(|| "书籍不存在".to_string())?;
        (book.format, file_name)
    };
    let path = state.books_dir.join(file_name);
    let original = match format.as_str() {
        "md" => markdown::render_original(&path)?,
        "html" => html::render_original(&path)?,
        "docx" => {
            return Err("Word 文档由本地渲染器打开，无需预渲染".to_string());
        }
        _ => return Err("这本书不是原版文档".to_string()),
    };
    Ok(RenderedDocument {
        title: original.title,
        author: original.author,
        language: original.language,
        html: original.html,
        css: original.css,
        degraded: original.degraded,
    })
}

/// 把原版文档另存为 EPUB；已存在同一来源的转换版时直接返回。
pub fn convert_to_epub(state: &AppState, id: &str) -> Result<db::Book, String> {
    let (book, file_name) = {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        let book = db::get_book(&conn, id)?.ok_or_else(|| "书籍不存在".to_string())?;
        let file_name = db::file_name(&conn, id)?.ok_or_else(|| "书籍不存在".to_string())?;
        (book, file_name)
    };
    let kind = match book.format.as_str() {
        "md" => "markdown",
        "html" => "html",
        "docx" => "docx",
        _ => return Err("只有原版 Markdown / HTML / Word 可以转成 EPUB".to_string()),
    };
    let source = state.books_dir.join(file_name);
    let source_hash = sha256_file(&source)?;
    let converted_id = sha256_text(&format!("{source_hash}:epub"));
    let source_name = origin::read(&state.books_dir.join(origin::file_name(id)))
        .ok()
        .flatten()
        .and_then(|manifest| {
            manifest
                .detail
                .get("source_name")
                .and_then(|value| value.as_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| book.title.clone());

    {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        // 老版本把源哈希直接当主键：先认它，避免同一份源文件出现两本 EPUB。
        for existing in [source_hash.as_str(), converted_id.as_str()] {
            if let Some(found) = db::get_book(&conn, existing)? {
                return Ok(found);
            }
        }
    }

    let conversion = conversion_for(&source, kind)?;
    if conversion.chapters.is_empty() {
        return Err("文档里没有可读正文".to_string());
    }
    build_epub_book(
        state,
        &source,
        kind,
        conversion,
        &converted_id,
        &source_hash,
        &source_name,
        json!({ "converted_from": id, "reading_mode": "epub" }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_chapters_at_h1() {
        let html = "<p>前言</p><h1>第一章</h1><p>甲</p><h1>第二章</h1><p>乙</p>";
        let chapters = split_html_chapters(html, "书名");
        assert_eq!(chapters.len(), 3);
        assert_eq!(chapters[0].title, "书名");
        assert_eq!(chapters[1].title, "第一章");
        assert_eq!(chapters[2].title, "第二章");
    }

    #[test]
    fn keeps_single_chapter_without_headings() {
        let chapters = split_html_chapters("<p>只有正文</p>", "书名");
        assert_eq!(chapters.len(), 1);
        assert_eq!(chapters[0].title, "书名");
    }

    #[test]
    fn image_store_dedupes_by_key() {
        let mut store = ImageStore::new();
        let first = store.add("a", "jpeg", vec![1, 2]).unwrap();
        let second = store.add("a", "jpeg", vec![3, 4]).unwrap();
        assert_eq!(first, second);
        assert_eq!(store.images.len(), 1);
        assert_eq!(store.images[0].media_type, "image/jpeg");
        assert!(first.ends_with(".jpg"));
    }
}

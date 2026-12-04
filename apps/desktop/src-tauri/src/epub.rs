use roxmltree::Document;
use std::fs::File;
use std::io::{Read, Seek};
use std::path::Path;
use zip::ZipArchive;

pub struct Cover {
    pub bytes: Vec<u8>,
    pub extension: &'static str,
}

pub struct ParsedEpub {
    pub title: Option<String>,
    pub author: Option<String>,
    pub language: Option<String>,
    pub cover: Option<Cover>,
}

pub fn parse(path: &Path) -> Result<ParsedEpub, String> {
    let file = File::open(path).map_err(|error| format!("无法打开 EPUB：{error}"))?;
    parse_reader(file, None)
}

pub(crate) fn parse_reader<R: Read + Seek>(
    file: R,
    limit: Option<u64>,
) -> Result<ParsedEpub, String> {
    let mut archive = ZipArchive::new(file).map_err(|error| format!("EPUB 容器损坏：{error}"))?;

    let container_xml = read_entry(&mut archive, "META-INF/container.xml", limit)?;
    let container_text =
        String::from_utf8(container_xml).map_err(|_| "container.xml 不是 UTF-8".to_string())?;
    let container = Document::parse(&container_text)
        .map_err(|error| format!("container.xml 解析失败：{error}"))?;

    let rootfile = container
        .descendants()
        .find(|node| node.is_element() && node.tag_name().name() == "rootfile")
        .and_then(|node| node.attribute("full-path"))
        .ok_or_else(|| "EPUB 缺少 rootfile".to_string())?
        .to_string();

    let opf_xml = read_entry(&mut archive, &rootfile, limit)?;
    let opf_text = String::from_utf8(opf_xml).map_err(|_| "OPF 不是 UTF-8".to_string())?;
    let opf = Document::parse(&opf_text).map_err(|error| format!("OPF 解析失败：{error}"))?;

    let package = opf.root_element();
    let metadata = package
        .children()
        .find(|node| node.is_element() && node.tag_name().name() == "metadata");

    let title = metadata.and_then(|node| child_text(node, "title"));
    let author = metadata.and_then(|node| child_text(node, "creator"));
    let language = metadata.and_then(|node| child_text(node, "language"));

    let manifest = package
        .children()
        .find(|node| node.is_element() && node.tag_name().name() == "manifest");

    let cover_id = metadata.and_then(|node| {
        node.children()
            .find(|child| {
                child.is_element()
                    && child.tag_name().name() == "meta"
                    && child.attribute("name") == Some("cover")
            })
            .and_then(|child| child.attribute("content"))
            .map(str::to_string)
    });

    let mut cover_item: Option<(String, &'static str)> = None;
    if let Some(manifest) = manifest {
        for item in manifest
            .children()
            .filter(|node| node.is_element() && node.tag_name().name() == "item")
        {
            let media_type = item.attribute("media-type").unwrap_or_default();
            let properties = item.attribute("properties").unwrap_or_default();
            let id = item.attribute("id").unwrap_or_default();
            let is_cover = properties
                .split_whitespace()
                .any(|value| value == "cover-image")
                || cover_id.as_deref() == Some(id);

            if is_cover {
                if let (Some(href), Some(extension)) =
                    (item.attribute("href"), image_extension(media_type))
                {
                    cover_item = Some((href.to_string(), extension));
                    break;
                }
            }
        }
    }

    let cover = match cover_item {
        Some((href, extension)) => {
            let name = resolve_href(&rootfile, &href);
            match read_entry(&mut archive, &name, limit) {
                Ok(bytes) if !bytes.is_empty() => Some(Cover { bytes, extension }),
                _ => None,
            }
        }
        None => None,
    };

    Ok(ParsedEpub {
        title,
        author,
        language,
        cover,
    })
}

fn child_text(node: roxmltree::Node<'_, '_>, name: &str) -> Option<String> {
    node.children()
        .find(|child| child.is_element() && child.tag_name().name() == name)
        .and_then(|child| child.text())
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

fn read_entry<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
    limit: Option<u64>,
) -> Result<Vec<u8>, String> {
    let mut entry = archive
        .by_name(name)
        .map_err(|_| format!("EPUB 缺少文件：{name}"))?;
    let mut bytes = Vec::new();
    if let Some(limit) = limit {
        if entry.size() > limit {
            return Err("epub_preview_entry_too_large".into());
        }
        entry
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("读取 EPUB 文件失败：{error}"))?;
        if bytes.len() as u64 > limit {
            return Err("epub_preview_entry_too_large".into());
        }
    } else {
        entry
            .read_to_end(&mut bytes)
            .map_err(|error| format!("读取 EPUB 文件失败：{error}"))?;
    }
    Ok(bytes)
}

fn image_extension(media_type: &str) -> Option<&'static str> {
    match media_type {
        "image/jpeg" => Some("jpg"),
        "image/png" => Some("png"),
        "image/gif" => Some("gif"),
        "image/webp" => Some("webp"),
        "image/svg+xml" => Some("svg"),
        _ => None,
    }
}

fn resolve_href(opf_path: &str, href: &str) -> String {
    let href = href.split(['#', '?']).next().unwrap_or(href);
    let href = href.replace("%20", " ");
    let base: Vec<&str> = opf_path.split('/').collect();
    let mut parts: Vec<&str> = base[..base.len().saturating_sub(1)].to_vec();

    for part in href.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }

    parts.join("/")
}

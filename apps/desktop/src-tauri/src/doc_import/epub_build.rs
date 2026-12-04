use super::{escape_attr, escape_text, Conversion};
use std::fs::File;
use std::io::Write;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

const CSS: &str = r#"body { font-family: serif; line-height: 1.75; margin: 1.2em; }
h1, h2, h3, h4 { line-height: 1.35; margin: 1.4em 0 0.6em; }
p { margin: 0 0 0.85em; text-align: justify; }
blockquote { margin: 1em 1.4em; padding-left: 0.8em; border-left: 3px solid #c9c1b2; color: #555; }
pre { white-space: pre-wrap; word-break: break-word; background: #f5f2ec; padding: 0.8em; }
code { font-family: monospace; }
img { max-width: 100%; height: auto; }
table { border-collapse: collapse; margin: 1em 0; }
th, td { border: 1px solid #c9c1b2; padding: 0.35em 0.6em; vertical-align: top; }
.missing-image { color: #8a8276; font-style: italic; }
.math { font-style: italic; }
"#;

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn modified_timestamp() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0);
    let days = seconds.div_euclid(86_400);
    let rem = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

fn cover_svg(title: &str) -> String {
    let text = escape_xml(title);
    format!(
        r##"<?xml version="1.0" encoding="utf-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800">
  <rect width="600" height="800" fill="#f3eee4"/>
  <rect x="36" y="36" width="528" height="728" fill="none" stroke="#c9bfae" stroke-width="2"/>
  <text x="300" y="380" text-anchor="middle" font-family="serif" font-size="42" fill="#2f2a24">{text}</text>
</svg>"##
    )
}

fn escape_xml(value: &str) -> String {
    escape_text(value)
}

fn chapter_document(chapter: &super::ChapterHtml, language: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n\
         <!DOCTYPE html>\n\
         <html xmlns=\"http://www.w3.org/1999/xhtml\" xml:lang=\"{}\">\n\
         <head><meta charset=\"utf-8\"/><title>{}</title>\
         <link rel=\"stylesheet\" type=\"text/css\" href=\"../style.css\"/></head>\n\
         <body>{}</body>\n</html>",
        escape_attr(language),
        escape_text(&chapter.title),
        chapter.body
    )
}

fn nav_items(nodes: &[super::TocNode], out: &mut String) {
    out.push_str("<ol>");
    for node in nodes {
        match node.chapter {
            Some(index) => out.push_str(&format!(
                "<li><a href=\"text/chapter-{}.xhtml\">{}</a>",
                index + 1,
                escape_text(&node.title)
            )),
            None => out.push_str(&format!("<li><span>{}</span>", escape_text(&node.title))),
        }
        if !node.children.is_empty() {
            nav_items(&node.children, out);
        }
        out.push_str("</li>");
    }
    out.push_str("</ol>");
}

fn nav_document(conversion: &Conversion, language: &str) -> String {
    let mut items = String::new();
    if conversion.toc.is_empty() {
        items.push_str("<ol>");
        for (index, chapter) in conversion.chapters.iter().enumerate() {
            items.push_str(&format!(
                "<li><a href=\"text/chapter-{}.xhtml\">{}</a></li>",
                index + 1,
                escape_text(&chapter.title)
            ));
        }
        items.push_str("</ol>");
    } else {
        nav_items(&conversion.toc, &mut items);
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n\
         <!DOCTYPE html>\n\
         <html xmlns=\"http://www.w3.org/1999/xhtml\" xmlns:epub=\"http://www.idpf.org/2007/ops\" xml:lang=\"{}\">\n\
         <head><meta charset=\"utf-8\"/><title>目录</title></head>\n\
         <body><nav epub:type=\"toc\" id=\"toc\"><h1>目录</h1>{items}</nav></body>\n</html>",
        escape_attr(language)
    )
}

fn content_opf(conversion: &Conversion, id: &str, cover_href: &str, cover_type: &str) -> String {
    let title = conversion.title.as_deref().unwrap_or("未命名文档");
    let language = conversion.language.as_deref().unwrap_or("zh");
    let mut manifest = String::from(
        "<item id=\"nav\" href=\"nav.xhtml\" media-type=\"application/xhtml+xml\" properties=\"nav\"/>\
         <item id=\"style\" href=\"style.css\" media-type=\"text/css\"/>",
    );
    manifest.push_str(&format!(
        "<item id=\"cover-image\" href=\"{}\" media-type=\"{}\" properties=\"cover-image\"/>",
        escape_attr(cover_href),
        escape_attr(cover_type)
    ));
    for (index, image) in conversion.images.iter().enumerate() {
        // 首图已作为封面登记，manifest 里不再重复
        if image.name == cover_href.trim_start_matches("images/") {
            continue;
        }
        manifest.push_str(&format!(
            "<item id=\"img-{}\" href=\"images/{}\" media-type=\"{}\"/>",
            index + 1,
            escape_attr(&image.name),
            escape_attr(image.media_type)
        ));
    }
    let mut spine = String::new();
    for index in 0..conversion.chapters.len() {
        manifest.push_str(&format!(
            "<item id=\"chapter-{}\" href=\"text/chapter-{}.xhtml\" media-type=\"application/xhtml+xml\"/>",
            index + 1,
            index + 1
        ));
        spine.push_str(&format!("<itemref idref=\"chapter-{}\"/>", index + 1));
    }

    let author = conversion
        .author
        .as_deref()
        .map(|author| format!("<dc:creator>{}</dc:creator>", escape_text(author)))
        .unwrap_or_default();

    format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n\
         <package xmlns=\"http://www.idpf.org/2007/opf\" version=\"3.0\" unique-identifier=\"bookid\" xml:lang=\"{}\">\n\
         <metadata xmlns:dc=\"http://purl.org/dc/elements/1.1/\">\
         <dc:identifier id=\"bookid\">urn:sha256:{}</dc:identifier>\
         <dc:title>{}</dc:title>\
         <dc:language>{}</dc:language>{}\
         <meta property=\"dcterms:modified\">{}</meta>\
         <meta name=\"cover\" content=\"cover-image\"/>\
         </metadata>\n\
         <manifest>{}</manifest>\n\
         <spine>{}</spine>\n\
         </package>",
        escape_attr(language),
        escape_attr(id),
        escape_text(title),
        escape_text(language),
        author,
        modified_timestamp(),
        manifest,
        spine
    )
}

pub fn write(path: &Path, conversion: &Conversion, id: &str) -> Result<(), String> {
    let file = File::create(path).map_err(|error| format!("创建 EPUB 失败：{error}"))?;
    let mut zip = ZipWriter::new(file);
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    let language = conversion.language.as_deref().unwrap_or("zh");

    let (cover_href, cover_type, cover_bytes) = match conversion.images.first() {
        Some(image) => (format!("images/{}", image.name), image.media_type, None),
        None => (
            "images/cover.svg".to_string(),
            "image/svg+xml",
            Some(cover_svg(conversion.title.as_deref().unwrap_or("未命名文档")).into_bytes()),
        ),
    };

    zip.start_file("mimetype", stored)
        .map_err(|error| error.to_string())?;
    zip.write_all(b"application/epub+zip")
        .map_err(|error| error.to_string())?;

    zip.start_file("META-INF/container.xml", deflated)
        .map_err(|error| error.to_string())?;
    zip.write_all(
        b"<?xml version=\"1.0\" encoding=\"utf-8\"?>\
          <container version=\"1.0\" xmlns=\"urn:oasis:names:tc:opendocument:xmlns:container\">\
          <rootfiles><rootfile full-path=\"OEBPS/content.opf\" media-type=\"application/oebps-package+xml\"/>\
          </rootfiles></container>",
    )
    .map_err(|error| error.to_string())?;

    zip.start_file("OEBPS/content.opf", deflated)
        .map_err(|error| error.to_string())?;
    zip.write_all(content_opf(conversion, id, &cover_href, cover_type).as_bytes())
        .map_err(|error| error.to_string())?;

    zip.start_file("OEBPS/nav.xhtml", deflated)
        .map_err(|error| error.to_string())?;
    zip.write_all(nav_document(conversion, language).as_bytes())
        .map_err(|error| error.to_string())?;

    zip.start_file("OEBPS/style.css", deflated)
        .map_err(|error| error.to_string())?;
    zip.write_all(CSS.as_bytes())
        .map_err(|error| error.to_string())?;

    for (index, chapter) in conversion.chapters.iter().enumerate() {
        zip.start_file(format!("OEBPS/text/chapter-{}.xhtml", index + 1), deflated)
            .map_err(|error| error.to_string())?;
        zip.write_all(chapter_document(chapter, language).as_bytes())
            .map_err(|error| error.to_string())?;
    }

    for image in &conversion.images {
        zip.start_file(format!("OEBPS/images/{}", image.name), stored)
            .map_err(|error| error.to_string())?;
        zip.write_all(&image.bytes)
            .map_err(|error| error.to_string())?;
    }
    if let Some(bytes) = cover_bytes {
        zip.start_file("OEBPS/images/cover.svg", stored)
            .map_err(|error| error.to_string())?;
        zip.write_all(&bytes).map_err(|error| error.to_string())?;
    }

    zip.finish().map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamp_has_rfc3339_shape() {
        let stamp = modified_timestamp();
        assert_eq!(stamp.len(), 20);
        assert!(stamp.ends_with('Z'));
        assert_eq!(&stamp[4..5], "-");
    }

    #[test]
    fn civil_date_handles_epoch() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(20_000), (2024, 10, 4));
    }

    #[test]
    fn writes_nested_nav_from_toc() {
        let dir = std::env::temp_dir().join(format!(
            "glossa-doc-nav-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|value| value.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("book.epub");
        let chapter = |title: &str| super::super::ChapterHtml {
            title: title.to_string(),
            body: format!("<h1>{title}</h1>"),
        };
        let conversion = Conversion {
            title: Some("文件夹书".to_string()),
            author: None,
            language: Some("zh".to_string()),
            chapters: vec![chapter("第一章"), chapter("附赠")],
            images: Vec::new(),
            degraded: Vec::new(),
            toc: vec![super::super::TocNode {
                title: "第一章".to_string(),
                chapter: Some(0),
                children: vec![super::super::TocNode {
                    title: "附赠".to_string(),
                    chapter: Some(1),
                    children: Vec::new(),
                }],
            }],
        };
        write(&path, &conversion, "abc123").unwrap();

        let file = std::fs::File::open(&path).unwrap();
        let mut archive = zip::ZipArchive::new(file).unwrap();
        let mut nav = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("OEBPS/nav.xhtml").unwrap(), &mut nav)
            .unwrap();
        assert!(
            nav.contains("<li><a href=\"text/chapter-1.xhtml\">第一章</a><ol>"),
            "{nav}"
        );
        assert!(nav.contains("<li><a href=\"text/chapter-2.xhtml\">附赠</a></li>"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn writes_epub_that_parses_back() {
        let dir = std::env::temp_dir().join(format!(
            "glossa-doc-epub-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|value| value.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("book.epub");
        let conversion = Conversion {
            title: Some("测试书".to_string()),
            author: Some("作者".to_string()),
            language: Some("zh".to_string()),
            chapters: vec![super::super::ChapterHtml {
                title: "第一章".to_string(),
                body: "<h1>第一章</h1><p>正文</p>".to_string(),
            }],
            images: Vec::new(),
            degraded: Vec::new(),
            toc: Vec::new(),
        };
        write(&path, &conversion, "abc123").unwrap();
        let parsed = crate::epub::parse(&path).unwrap();
        assert_eq!(parsed.title.as_deref(), Some("测试书"));
        assert_eq!(parsed.author.as_deref(), Some("作者"));
        assert_eq!(parsed.language.as_deref(), Some("zh"));
        assert_eq!(
            parsed.cover.as_ref().map(|cover| cover.extension),
            Some("svg")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}

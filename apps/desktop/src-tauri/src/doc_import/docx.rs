use super::{escape_attr, escape_text, ChapterHtml, Conversion, ImageStore};
use roxmltree::Node;
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use zip::ZipArchive;

struct Relation {
    target: String,
    external: bool,
    image: bool,
}

#[derive(Default)]
struct Degraded {
    formulas: usize,
    footnotes: usize,
    textboxes: usize,
    objects: usize,
    images: usize,
}

impl Degraded {
    fn messages(&self) -> Vec<String> {
        let mut messages = Vec::new();
        if self.formulas > 0 {
            messages.push(format!("{} 处公式已简化", self.formulas));
        }
        if self.footnotes > 0 {
            messages.push(format!("{} 处脚注已简化", self.footnotes));
        }
        if self.textboxes > 0 {
            messages.push(format!("{} 个文本框已跳过", self.textboxes));
        }
        if self.objects > 0 {
            messages.push(format!("{} 个嵌入对象已跳过", self.objects));
        }
        if self.images > 0 {
            messages.push(format!("{} 张图片无法嵌入", self.images));
        }
        messages
    }
}

struct InlineCtx<'a> {
    rels: &'a HashMap<String, Relation>,
    zip: &'a mut ZipArchive<File>,
    store: &'a mut ImageStore,
    degraded: &'a mut Degraded,
}

fn tag<'a>(node: Node<'a, 'a>) -> &'a str {
    node.tag_name().name()
}

fn attr_local<'a>(node: Node<'a, 'a>, name: &str) -> Option<&'a str> {
    node.attributes()
        .find(|attribute| attribute.name() == name)
        .map(|attribute| attribute.value())
}

fn child_element<'a>(node: Node<'a, 'a>, name: &str) -> Option<Node<'a, 'a>> {
    node.children()
        .find(|child| child.is_element() && tag(*child) == name)
}

fn descendant<'a>(node: Node<'a, 'a>, name: &str) -> Option<Node<'a, 'a>> {
    node.descendants()
        .find(|child| child.is_element() && tag(*child) == name)
}

fn read_entry(zip: &mut ZipArchive<File>, name: &str) -> Option<Vec<u8>> {
    let mut entry = zip.by_name(name).ok()?;
    let mut bytes = Vec::new();
    entry.read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

fn parse_rels(xml: &str) -> HashMap<String, Relation> {
    let mut rels = HashMap::new();
    let Ok(document) = roxmltree::Document::parse(xml) else {
        return rels;
    };
    for node in document
        .descendants()
        .filter(|node| node.is_element() && node.tag_name().name() == "Relationship")
    {
        let (Some(id), Some(target)) = (attr_local(node, "Id"), attr_local(node, "Target")) else {
            continue;
        };
        let kind = attr_local(node, "Type").unwrap_or("");
        rels.insert(
            id.to_string(),
            Relation {
                target: target.to_string(),
                external: attr_local(node, "TargetMode")
                    .map(|mode| mode.eq_ignore_ascii_case("External"))
                    .unwrap_or(false),
                image: kind.ends_with("/image"),
            },
        );
    }
    rels
}

fn run_property(node: Node<'_, '_>, name: &str) -> bool {
    let Some(properties) = child_element(node, "rPr") else {
        return false;
    };
    match child_element(properties, name) {
        Some(element) => {
            let value = attr_local(element, "val").unwrap_or("true");
            !matches!(value, "0" | "false" | "off")
        }
        None => false,
    }
}

fn collect_text(node: Node<'_, '_>, out: &mut String) {
    if tag(node) == "t" {
        if let Some(text) = node.text() {
            out.push_str(text);
        }
        return;
    }
    for child in node.children().filter(|child| child.is_element()) {
        collect_text(child, out);
    }
}

fn image_path(target: &str) -> String {
    let target = target.trim_start_matches('/');
    if target.starts_with("word/") {
        target.to_string()
    } else {
        format!("word/{target}")
    }
}

fn render_image(node: Node<'_, '_>, ctx: &mut InlineCtx<'_>) -> String {
    let blip = descendant(node, "blip").or_else(|| descendant(node, "imagedata"));
    let Some(blip) = blip else {
        ctx.degraded.images += 1;
        return String::new();
    };
    let id = attr_local(blip, "embed")
        .or_else(|| attr_local(blip, "id"))
        .unwrap_or("");
    let Some(relation) = ctx.rels.get(id).filter(|relation| relation.image) else {
        ctx.degraded.images += 1;
        return String::new();
    };
    let entry_name = image_path(&relation.target);
    let extension = Path::new(&entry_name)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    let Some(bytes) = read_entry(ctx.zip, &entry_name) else {
        ctx.degraded.images += 1;
        return String::new();
    };
    let key = format!("docx:{entry_name}");
    let Some(source) = ctx.store.add(&key, extension, bytes) else {
        ctx.degraded.images += 1;
        return String::new();
    };
    let alt = descendant(node, "docPr")
        .and_then(|doc_pr| attr_local(doc_pr, "descr"))
        .unwrap_or("")
        .trim()
        .to_string();
    format!(
        "<img src=\"{}\" alt=\"{}\"/>",
        escape_attr(&source),
        escape_attr(&alt)
    )
}

fn render_inline(node: Node<'_, '_>, ctx: &mut InlineCtx<'_>) -> String {
    if !node.is_element() {
        return String::new();
    }
    let name = tag(node);
    match name {
        "pPr" | "rPr" | "sectPr" | "p" | "tbl" => return String::new(),
        "t" => return escape_text(node.text().unwrap_or("")),
        "tab" => return " ".to_string(),
        "br" | "cr" => return "<br/>".to_string(),
        "drawing" | "pict" | "object" => {
            if name == "object" {
                ctx.degraded.objects += 1;
                return String::new();
            }
            return render_image(node, ctx);
        }
        "footnoteReference" | "endnoteReference" => {
            ctx.degraded.footnotes += 1;
            let id = attr_local(node, "id").unwrap_or("");
            return format!("<sup>[{id}]</sup>");
        }
        "oMath" | "oMathPara" => {
            ctx.degraded.formulas += 1;
            let mut text = String::new();
            collect_text(node, &mut text);
            let text = text.trim();
            if text.is_empty() {
                return "<span class=\"math\">（公式）</span>".to_string();
            }
            return format!("<span class=\"math\">{}</span>", escape_text(text));
        }
        "txbxContent" => {
            ctx.degraded.textboxes += 1;
            return String::new();
        }
        "del" | "instrText" | "fldChar" | "proofErr" => return String::new(),
        "hyperlink" => {
            let inner: String = node
                .children()
                .map(|child| render_inline(child, ctx))
                .collect();
            let href = attr_local(node, "anchor")
                .map(|anchor| format!("#{anchor}"))
                .or_else(|| {
                    attr_local(node, "id")
                        .and_then(|id| ctx.rels.get(id))
                        .filter(|relation| relation.external)
                        .map(|relation| relation.target.clone())
                        .filter(|target| {
                            let lower = target.to_ascii_lowercase();
                            lower.starts_with("http://")
                                || lower.starts_with("https://")
                                || lower.starts_with("mailto:")
                        })
                });
            return match href {
                Some(href) => format!("<a href=\"{}\">{}</a>", escape_attr(&href), inner),
                None => inner,
            };
        }
        "r" => {
            let bold = run_property(node, "b");
            let italic = run_property(node, "i");
            let underline = run_property(node, "u");
            let mut inner: String = node
                .children()
                .map(|child| render_inline(child, ctx))
                .collect();
            if underline {
                inner = format!("<u>{inner}</u>");
            }
            if italic {
                inner = format!("<em>{inner}</em>");
            }
            if bold {
                inner = format!("<strong>{inner}</strong>");
            }
            return inner;
        }
        "AlternateContent" => {
            if let Some(choice) = child_element(node, "Choice") {
                return render_inline(choice, ctx);
            }
            if let Some(fallback) = child_element(node, "Fallback") {
                return render_inline(fallback, ctx);
            }
            return String::new();
        }
        _ => {}
    }
    node.children()
        .map(|child| render_inline(child, ctx))
        .collect()
}

fn paragraph_heading_level(node: Node<'_, '_>) -> Option<u8> {
    let properties = child_element(node, "pPr")?;
    if let Some(style) =
        child_element(properties, "pStyle").and_then(|element| attr_local(element, "val"))
    {
        let lower = style.to_ascii_lowercase();
        for level in 1..=6u8 {
            if lower == format!("heading{level}")
                || lower.contains(&format!("heading {level}"))
                || lower.contains(&format!("标题{level}"))
                || lower == format!("h{level}")
            {
                return Some(level);
            }
        }
        if lower == "title" {
            return Some(1);
        }
        if lower == "subtitle" {
            return Some(2);
        }
    }
    if let Some(outline) = child_element(properties, "outlineLvl")
        .and_then(|element| attr_local(element, "val"))
        .and_then(|value| value.parse::<u8>().ok())
    {
        if outline < 6 {
            return Some(outline + 1);
        }
    }
    None
}

fn paragraph_is_list(node: Node<'_, '_>) -> bool {
    child_element(node, "pPr")
        .and_then(|properties| child_element(properties, "numPr"))
        .is_some()
}

fn render_paragraph_inline(node: Node<'_, '_>, ctx: &mut InlineCtx<'_>) -> String {
    node.children()
        .map(|child| render_inline(child, ctx))
        .collect()
}

fn render_table(node: Node<'_, '_>, ctx: &mut InlineCtx<'_>) -> String {
    let mut html = String::from("<table>");
    for row in node
        .children()
        .filter(|child| child.is_element() && tag(*child) == "tr")
    {
        html.push_str("<tr>");
        for cell in row
            .children()
            .filter(|child| child.is_element() && tag(*child) == "tc")
        {
            let properties = child_element(cell, "tcPr");
            let colspan = properties
                .and_then(|properties| child_element(properties, "gridSpan"))
                .and_then(|element| attr_local(element, "val"))
                .filter(|value| value.chars().all(|ch| ch.is_ascii_digit()));
            let mut content = String::new();
            for item in cell.children().filter(|child| child.is_element()) {
                match tag(item) {
                    "p" => {
                        let inner = render_paragraph_inline(item, ctx);
                        if !inner.trim().is_empty() {
                            content.push_str(&format!("<p>{inner}</p>"));
                        }
                    }
                    "tbl" => content.push_str(&render_table(item, ctx)),
                    _ => {}
                }
            }
            html.push_str("<td");
            if let Some(colspan) = colspan {
                html.push_str(&format!(" colspan=\"{colspan}\""));
            }
            html.push('>');
            html.push_str(&content);
            html.push_str("</td>");
        }
        html.push_str("</tr>");
    }
    html.push_str("</table>");
    html
}

struct Chapters {
    chapters: Vec<ChapterHtml>,
    current: String,
    title: Option<String>,
    fallback: String,
    list_open: bool,
}

impl Chapters {
    fn new(fallback: String) -> Self {
        Self {
            chapters: Vec::new(),
            current: String::new(),
            title: None,
            fallback,
            list_open: false,
        }
    }

    fn close_list(&mut self) {
        if self.list_open {
            self.current.push_str("</ul>");
            self.list_open = false;
        }
    }

    fn flush(&mut self) {
        self.close_list();
        if self.current.trim().is_empty() {
            return;
        }
        let body = std::mem::take(&mut self.current).trim().to_string();
        let title = self.title.take().unwrap_or_else(|| self.fallback.clone());
        self.chapters.push(ChapterHtml { title, body });
    }

    fn heading(&mut self, level: u8, text: String, html: String) {
        if level <= 2 {
            if !self.current.trim().is_empty() {
                self.flush();
            }
            self.title = Some(text);
            self.current.push_str(&html);
            return;
        }
        self.close_list();
        self.current.push_str(&html);
    }

    fn block(&mut self, html: String) {
        self.close_list();
        self.current.push_str(&html);
    }

    fn list_item(&mut self, html: String) {
        if !self.list_open {
            self.current.push_str("<ul>");
            self.list_open = true;
        }
        self.current.push_str(&html);
    }

    fn finish(mut self) -> Vec<ChapterHtml> {
        self.flush();
        self.chapters
    }
}

fn walk_blocks(node: Node<'_, '_>, ctx: &mut InlineCtx<'_>, chapters: &mut Chapters) {
    for child in node.children() {
        if !child.is_element() {
            continue;
        }
        match tag(child) {
            "p" => {
                let inner = render_paragraph_inline(child, ctx);
                if inner.trim().is_empty() && !inner.contains("<img") && !inner.contains("<br") {
                    continue;
                }
                let level = paragraph_heading_level(child);
                if let Some(level) = level {
                    let text = descendant(child, "t")
                        .and_then(|text| text.text())
                        .unwrap_or("")
                        .trim()
                        .chars()
                        .take(120)
                        .collect::<String>();
                    let text = if text.is_empty() {
                        chapters.fallback.clone()
                    } else {
                        text
                    };
                    chapters.heading(level, text, format!("<h{level}>{inner}</h{level}>"));
                } else if paragraph_is_list(child) {
                    chapters.list_item(format!("<li>{inner}</li>"));
                } else {
                    chapters.block(format!("<p>{inner}</p>"));
                }
            }
            "tbl" => {
                let table = render_table(child, ctx);
                chapters.block(table);
            }
            "sdt" => {
                if let Some(content) = child_element(child, "sdtContent") {
                    walk_blocks(content, ctx, chapters);
                }
            }
            "sectPr" | "bookmarkStart" | "bookmarkEnd" => {}
            _ => {}
        }
    }
}

fn core_property(document: &roxmltree::Document<'_>, name: &str) -> Option<String> {
    document
        .descendants()
        .find(|node| node.is_element() && node.tag_name().name() == name)
        .and_then(|node| node.text())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

pub fn convert(path: &Path) -> Result<Conversion, String> {
    let file = File::open(path).map_err(|error| format!("无法打开 Word 文档：{error}"))?;
    let mut zip = ZipArchive::new(file).map_err(|error| format!("Word 文档已损坏：{error}"))?;

    let document_xml =
        read_entry(&mut zip, "word/document.xml").ok_or_else(|| "Word 文档缺少正文".to_string())?;
    let document_text = String::from_utf8_lossy(&document_xml);
    let document = roxmltree::Document::parse(&document_text)
        .map_err(|error| format!("Word 正文解析失败：{error}"))?;

    let rels = read_entry(&mut zip, "word/_rels/document.xml.rels")
        .map(|bytes| parse_rels(&String::from_utf8_lossy(&bytes)))
        .unwrap_or_default();

    let core_xml = read_entry(&mut zip, "docProps/core.xml");
    let core_text = core_xml
        .as_ref()
        .map(|bytes| String::from_utf8_lossy(bytes).to_string());
    let core = core_text
        .as_deref()
        .and_then(|text| roxmltree::Document::parse(text).ok());

    let fallback = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("未命名文档")
        .to_string();
    let title = core
        .as_ref()
        .and_then(|document| core_property(document, "title"));
    let author = core
        .as_ref()
        .and_then(|document| core_property(document, "creator"));
    let language = core
        .as_ref()
        .and_then(|document| core_property(document, "language"))
        .or_else(|| Some("zh".to_string()));

    let body = document
        .root_element()
        .children()
        .find(|node| node.is_element() && tag(*node) == "body")
        .ok_or_else(|| "Word 文档缺少正文".to_string())?;

    let mut store = ImageStore::new();
    let mut degraded = Degraded::default();
    let mut chapters = Chapters::new(fallback.clone());
    {
        let mut ctx = InlineCtx {
            rels: &rels,
            zip: &mut zip,
            store: &mut store,
            degraded: &mut degraded,
        };
        walk_blocks(body, &mut ctx, &mut chapters);
    }

    Ok(Conversion {
        title,
        author,
        language,
        chapters: chapters.finish(),
        images: store.images,
        degraded: degraded.messages(),
        toc: Vec::new(),
    })
}

/// 原版阅读只取元数据并验一次正文，不改写内容。
pub fn metadata(path: &Path) -> Result<(Option<String>, Option<String>, Option<String>), String> {
    let file = File::open(path).map_err(|error| format!("无法打开 Word 文档：{error}"))?;
    let mut zip = ZipArchive::new(file).map_err(|error| format!("Word 文档已损坏：{error}"))?;
    let document_xml =
        read_entry(&mut zip, "word/document.xml").ok_or_else(|| "Word 文档缺少正文".to_string())?;
    let document_text = String::from_utf8_lossy(&document_xml);
    roxmltree::Document::parse(&document_text)
        .map_err(|error| format!("Word 正文解析失败：{error}"))?;

    let core_text = read_entry(&mut zip, "docProps/core.xml")
        .map(|bytes| String::from_utf8_lossy(&bytes).to_string());
    let core = core_text
        .as_deref()
        .and_then(|text| roxmltree::Document::parse(text).ok());
    let property = |name: &str| {
        core.as_ref()
            .and_then(|document| core_property(document, name))
    };
    Ok((property("title"), property("creator"), property("language")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_heading_levels_from_style_and_outline() {
        let xml = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
            <w:body>
              <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>标题</w:t></w:r></w:p>
              <w:p><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:r><w:t>小节</w:t></w:r></w:p>
            </w:body>
          </w:document>"#;
        let document = roxmltree::Document::parse(xml).unwrap();
        let paragraphs: Vec<_> = document
            .descendants()
            .filter(|node| node.is_element() && tag(*node) == "p")
            .collect();
        assert_eq!(paragraph_heading_level(paragraphs[0]), Some(1));
        assert_eq!(paragraph_heading_level(paragraphs[1]), Some(2));
    }

    #[test]
    fn markup_prefix_keeps_word_directory() {
        assert_eq!(image_path("media/image1.png"), "word/media/image1.png");
        assert_eq!(image_path("/word/media/a.jpg"), "word/media/a.jpg");
    }

    #[test]
    fn relation_type_detects_images() {
        let xml = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
            <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/a.png"/>
            <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/>
          </Relationships>"#;
        let rels = parse_rels(xml);
        assert!(rels.get("rId1").unwrap().image);
        assert!(rels.get("rId2").unwrap().external);
    }
}

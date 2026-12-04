//! Local scan recognition and export of reviewed text and original-page crops.
use super::conversion::{book_source, converter, destination, publish, run, write_epub, Target};
use crate::AppState;
use base64::Engine;
use serde::Deserialize;
use serde_json::Value;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use tempfile::Builder;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum ReviewedBlock {
    Text { text: String, level: u8 },
    Image { jpeg: String, alt: String },
}

fn pdf_book(state: &AppState, id: &str) -> Result<(crate::db::Book, PathBuf), String> {
    let (book, path) = book_source(state, id)?;
    if book.format != "pdf" {
        return Err("请选择扫描 PDF 或图片书".into());
    }
    Ok((book, path))
}

pub(crate) fn recognize(state: &AppState, id: &str) -> Result<Value, String> {
    let (_, source) = pdf_book(state, id)?;
    let stage = tempfile::tempdir().map_err(|error| format!("准备识别失败：{error}"))?;
    let mut command = converter("docling", "Docling")?;
    if std::env::var_os("DOCLING_ARTIFACTS_PATH").is_none() {
        if let Some(cache) = std::env::home_dir().map(|home| home.join(".cache/docling/models")) {
            if [
                "docling-project--docling-layout-heron",
                "docling-project--docling-models",
                "RapidOcr",
            ]
            .iter()
            .all(|folder| cache.join(folder).is_dir())
            {
                command.env("DOCLING_ARTIFACTS_PATH", cache);
            }
        }
    }
    command
        .env("HF_HUB_OFFLINE", "1")
        .env("HF_HUB_DISABLE_TELEMETRY", "1")
        .args([
            "--to",
            "json",
            "--ocr-engine",
            "rapidocr",
            "--ocr-lang",
            "ch",
            "--image-export-mode",
            "placeholder",
            "--output",
        ])
        .arg(stage.path())
        .arg(&source);
    run(command, "Docling", stage.path())?;

    let name = source.file_stem().ok_or("书籍文件名无效")?;
    let result = stage.path().join(name).with_extension("json");
    let file =
        fs::File::open(result).map_err(|error| format!("Docling 未生成识别结果：{error}"))?;
    let document: Value = serde_json::from_reader(std::io::BufReader::new(file))
        .map_err(|error| format!("读取识别结果失败：{error}"))?;
    if document["schema_name"] != "DoclingDocument" || !document["pages"].is_object() {
        return Err("Docling 返回了不兼容的版面格式".into());
    }
    Ok(document)
}

pub(crate) fn save(
    state: &AppState,
    id: &str,
    path: &Path,
    target: Target,
    blocks: Vec<ReviewedBlock>,
) -> Result<String, String> {
    let (book, _) = pdf_book(state, id)?;
    if target == Target::Pdf {
        return Err("识别结果可另存为 EPUB 或 Markdown".into());
    }
    let path = destination(path, target)?;
    let parent = path.parent().ok_or("请选择有效的另存位置")?;
    let stage = Builder::new()
        .prefix(".glossa-ocr-")
        .tempdir_in(parent)
        .map_err(|error| format!("准备另存失败：{error}"))?;
    let mut media = None;
    let has_images = blocks
        .iter()
        .any(|block| matches!(block, ReviewedBlock::Image { .. }));
    let image_path = if target == Target::Md && has_images {
        let directory = Builder::new()
            .prefix("glossa-media-")
            .tempdir_in(parent)
            .map_err(|error| format!("准备保存裁切图片失败：{error}"))?;
        let path = directory.path().to_owned();
        media = Some(directory);
        path
    } else {
        let path = stage.path().join("images");
        if has_images {
            fs::create_dir(&path).map_err(|error| format!("准备保存裁切图片失败：{error}"))?;
        }
        path
    };
    let markdown = reviewed_markdown(blocks, &image_path)?;
    let markdown_path = stage.path().join("reviewed.md");
    fs::write(&markdown_path, markdown).map_err(|error| format!("写入识别文字失败：{error}"))?;
    if target == Target::Md {
        return publish(&markdown_path, target, &path, media);
    }
    let epub = stage.path().join("reviewed.epub");
    write_epub(&markdown_path, "markdown", &book, &epub)?;
    publish(&epub, target, &path, None)
}

fn reviewed_markdown(blocks: Vec<ReviewedBlock>, directory: &Path) -> Result<String, String> {
    let mut markdown = String::new();
    for (index, block) in blocks.into_iter().enumerate() {
        match block {
            ReviewedBlock::Text { text, level } => {
                let text = text.trim();
                if text.is_empty() {
                    continue;
                }
                if level > 0 {
                    let heading = text.split_whitespace().collect::<Vec<_>>().join(" ");
                    let _ = writeln!(
                        markdown,
                        "{} {}\n",
                        "#".repeat(level.min(6).into()),
                        escape(&heading)
                    );
                } else {
                    for line in text.lines() {
                        let line = line.trim();
                        if line.starts_with(['-', '+', '='])
                            || line.split_once(['.', ')']).is_some_and(|(first, rest)| {
                                !first.is_empty()
                                    && first.bytes().all(|b| b.is_ascii_digit())
                                    && rest.starts_with(' ')
                            })
                        {
                            // A leading punctuation block must remain ordinary text.
                            let marker = line.find(['-', '+', '.', ')', '=']).unwrap_or_default();
                            let _ = writeln!(
                                markdown,
                                "{}\\{}",
                                escape(&line[..marker]),
                                escape(&line[marker..])
                            );
                        } else {
                            let _ = writeln!(markdown, "{}", escape(line));
                        }
                    }
                    markdown.push('\n');
                }
            }
            ReviewedBlock::Image { jpeg, alt } => {
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(jpeg)
                    .map_err(|error| format!("裁切图片编码无效：{error}"))?;
                if image::guess_format(&bytes).ok() != Some(image::ImageFormat::Jpeg) {
                    return Err("裁切结果不是 JPEG 图片".into());
                }
                let name = format!("crop-{}.jpg", index + 1);
                fs::write(directory.join(&name), bytes)
                    .map_err(|error| format!("保存裁切图片失败：{error}"))?;
                let folder = directory
                    .file_name()
                    .and_then(|part| part.to_str())
                    .ok_or("附件目录无效")?;
                let alt = alt.split_whitespace().collect::<Vec<_>>().join(" ");
                let _ = writeln!(markdown, "![{}]({folder}/{name})\n", escape(&alt));
            }
        }
    }
    if markdown.trim().is_empty() {
        return Err("请保留至少一段文字或一张图片".into());
    }
    Ok(markdown)
}

fn escape(text: &str) -> String {
    let mut escaped = String::new();
    for ch in text.chars().filter(|ch| !ch.is_control()) {
        if matches!(
            ch,
            '\\' | '`' | '*' | '_' | '[' | ']' | '<' | '>' | '&' | '#' | '~' | '|'
        ) {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use image::codecs::jpeg::JpegEncoder;
    use std::io::Read;

    fn state_at(root: &Path) -> AppState {
        let books_dir = root.join("books");
        let covers_dir = root.join("covers");
        fs::create_dir_all(&books_dir).unwrap();
        fs::create_dir_all(&covers_dir).unwrap();
        let db_path = root.join("glossa.sqlite3");
        AppState {
            db: std::sync::Mutex::new(db::open(&db_path).unwrap()),
            db_path,
            books_dir,
            covers_dir,
            data_dir: root.to_owned(),
            resource_dir: root.join("resources"),
            plugin_storage: std::sync::Mutex::new(()),
            plugin_data_gate: std::sync::RwLock::new(()),
        }
    }

    #[test]
    fn keeps_original_image_book_and_exports_reviewed_text_and_crops() {
        let root = tempfile::tempdir().unwrap();
        let state = state_at(root.path());
        let source = root.path().join("page.jpg");
        let image = image::RgbImage::from_pixel(20, 15, image::Rgb([20, 120, 80]));
        image.save(&source).unwrap();
        let book = crate::image_book::import(
            &state,
            vec![source.to_str().unwrap().into()],
            Some("扫描章节".into()),
        )
        .unwrap();
        let (_, pdf) = pdf_book(&state, &book.id).unwrap();
        let original_hash = crate::sha256_file(&pdf).unwrap();

        let mut jpeg = Vec::new();
        JpegEncoder::new(&mut jpeg).encode_image(&image).unwrap();
        let blocks = || {
            vec![
                ReviewedBlock::Text {
                    text: "第一章".into(),
                    level: 1,
                },
                ReviewedBlock::Text {
                    text: "校对后的正文。".into(),
                    level: 0,
                },
                ReviewedBlock::Image {
                    jpeg: base64::engine::general_purpose::STANDARD.encode(&jpeg),
                    alt: "插图一".into(),
                },
                ReviewedBlock::Text {
                    text: "图一的图注。".into(),
                    level: 0,
                },
                ReviewedBlock::Text {
                    text: "第二章".into(),
                    level: 1,
                },
                ReviewedBlock::Text {
                    text: "章末文字。".into(),
                    level: 0,
                },
            ]
        };
        let markdown = root.path().join("扫描章节.md");
        let epub = root.path().join("扫描章节.epub");
        save(&state, &book.id, &markdown, Target::Md, blocks()).unwrap();
        save(&state, &book.id, &epub, Target::Epub, blocks()).unwrap();
        assert_eq!(crate::sha256_file(&pdf).unwrap(), original_hash);
        assert_eq!(db::list_books(&state.db.lock().unwrap()).unwrap().len(), 1);

        let md = fs::read_to_string(&markdown).unwrap();
        let attached = md
            .split("![插图一](")
            .nth(1)
            .unwrap()
            .split(')')
            .next()
            .unwrap();
        assert_eq!(fs::read(root.path().join(attached)).unwrap(), jpeg);
        assert!(md.contains(&format!("]({attached})\n\n图一的图注。")));
        assert!(save(&state, &book.id, &markdown, Target::Md, blocks()).is_err());

        let mut zip = zip::ZipArchive::new(fs::File::open(epub).unwrap()).unwrap();
        let mut nav = String::new();
        zip.by_name("OEBPS/nav.xhtml")
            .unwrap()
            .read_to_string(&mut nav)
            .unwrap();
        assert!(nav.contains("<h1>目录</h1><ol><li><a href=\"text/chapter-1.xhtml\">第一章"));
        assert!(nav.contains("第二章</a></li></ol></nav>"));
        let mut chapter = String::new();
        zip.by_name("OEBPS/text/chapter-1.xhtml")
            .unwrap()
            .read_to_string(&mut chapter)
            .unwrap();
        assert!(chapter.contains("校对后的正文。"));
        assert!(chapter.find("<img").unwrap() < chapter.find("图一的图注。").unwrap());
        assert!(zip
            .file_names()
            .any(|name| name.starts_with("OEBPS/images/") && name.ends_with(".jpg")));
    }

    #[test]
    #[ignore = "requires local Docling and the generated OCR comparison corpus"]
    fn local_docling_keeps_existing_text_and_recognizes_scanned_regions() {
        let root = tempfile::tempdir().unwrap();
        let state = state_at(root.path());
        let corpus = PathBuf::from(std::env::var_os("GLOSSA_OCR_TEST_CORPUS").unwrap());
        let source = corpus.join("mixed-layer.pdf");
        let book = crate::imports::import_book_path(&state, source.to_str().unwrap()).unwrap();
        let original_hash = crate::sha256_file(&source).unwrap();
        let doc = recognize(&state, &book.id).unwrap();
        assert_eq!(doc["pages"].as_object().unwrap().len(), 3);
        let texts = doc["texts"].as_array().unwrap();
        assert!(texts
            .iter()
            .any(|node| node["text"] == "This header is stored as searchable text."));
        assert!(texts.iter().any(|node| node["text"]
            .as_str()
            .unwrap_or_default()
            .contains("这一段只有图像")));
        assert!(doc["pictures"].as_array().unwrap().iter().any(|node| {
            node["captions"]
                .as_array()
                .is_some_and(|captions| !captions.is_empty())
                && node["prov"][0]["page_no"] == 3
        }));
        assert_eq!(crate::sha256_file(&source).unwrap(), original_hash);
    }

    const DESKTOP_SAMPLES: [&str; 5] = [
        "english-photo.jpg",
        "chinese-photo.jpg",
        "photocopy.pdf",
        "two-column.pdf",
        "mixed-layer.pdf",
    ];

    fn desktop_corpus() -> PathBuf {
        PathBuf::from(std::env::var_os("GLOSSA_OCR_DESKTOP_RUN").unwrap())
    }

    fn import_sample(state: &AppState, path: &Path) -> crate::db::Book {
        let input = path.to_str().unwrap();
        if path.extension().is_some_and(|ext| ext == "jpg") {
            crate::image_book::import(state, vec![input.into()], None).unwrap()
        } else {
            crate::imports::import_book_path(state, input).unwrap()
        }
    }

    #[test]
    #[ignore = "requires the five-sample OCR desktop acceptance corpus and local models"]
    fn prepare_desktop_ocr_corpus() {
        let acceptance = desktop_corpus();
        let output = acceptance.join("desktop-previews");
        fs::create_dir_all(&output).unwrap();
        let root = tempfile::tempdir().unwrap();
        let state = state_at(root.path());
        for file in DESKTOP_SAMPLES {
            let input = acceptance.join("corpus").join(file);
            let original_hash = crate::sha256_file(&input).unwrap();
            let stem = input.file_stem().unwrap();
            let book = import_sample(&state, &input);
            let doc = recognize(&state, &book.id).unwrap_or_else(|error| panic!("{file}: {error}"));
            assert_eq!(crate::sha256_file(&input).unwrap(), original_hash);
            let (_, pdf) = pdf_book(&state, &book.id).unwrap();
            fs::copy(pdf, output.join(stem).with_extension("pdf")).unwrap();
            let result = fs::File::create(output.join(stem).with_extension("json")).unwrap();
            serde_json::to_writer(result, &doc).unwrap();
        }
    }

    #[test]
    #[ignore = "requires reviewed crop payloads from the OCR desktop browser scenarios"]
    fn export_reviewed_desktop_ocr_corpus() {
        let acceptance = desktop_corpus();
        let metrics = fs::File::open(acceptance.join("desktop-review/metrics.json")).unwrap();
        let metrics: Value = serde_json::from_reader(std::io::BufReader::new(metrics)).unwrap();
        let scenarios = metrics["scenarios"].as_array().unwrap();
        let output = acceptance.join("desktop-exports");
        let root = tempfile::tempdir().unwrap();
        let state = state_at(root.path());
        for file in DESKTOP_SAMPLES {
            let input = acceptance.join("corpus").join(file);
            let stem = input.file_stem().unwrap().to_str().unwrap();
            let original_hash = crate::sha256_file(&input).unwrap();
            let book = import_sample(&state, &input);
            let (_, pdf) = pdf_book(&state, &book.id).unwrap();
            let pdf_hash = crate::sha256_file(&pdf).unwrap();
            let scenario = scenarios
                .iter()
                .find(|scenario| scenario["name"] == format!("ocr-desktop-{stem}"))
                .unwrap();
            assert_eq!(scenario["passed"], true, "{file}");
            let details = scenario["checks"]
                .as_array()
                .unwrap()
                .iter()
                .find(|check| check["id"] == "OCR-CORPUS-PAYLOAD")
                .unwrap();
            let json = details["detail"].as_str().unwrap();
            let destination = output.join(stem);
            fs::create_dir_all(&destination).unwrap();
            for (target, extension) in [(Target::Epub, "epub"), (Target::Md, "md")] {
                let blocks: Vec<ReviewedBlock> = serde_json::from_str(json).unwrap();
                let result = destination.join(stem).with_extension(extension);
                save(&state, &book.id, &result, target, blocks).unwrap();
            }
            assert_eq!(crate::sha256_file(&input).unwrap(), original_hash);
            assert_eq!(crate::sha256_file(&pdf).unwrap(), pdf_hash);
        }
    }
}

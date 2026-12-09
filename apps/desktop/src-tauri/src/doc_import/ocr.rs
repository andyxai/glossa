//! Local scan recognition and export of reviewed text and original-page crops.
use super::conversion::{
    book_source, calibre, destination, publish, write_epub_with_metadata, Publication, Target,
};
use super::{diagram, ocr_setup, paddle};
use crate::AppState;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fmt::Write as _;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::ops::RangeInclusive;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::Duration;
use tempfile::{Builder, NamedTempFile};

#[derive(Default)]
pub(crate) struct Jobs(Mutex<HashMap<String, Arc<AtomicBool>>>);

struct Running<'a> {
    jobs: &'a Jobs,
    id: &'a str,
    cancelled: Arc<AtomicBool>,
}

impl Jobs {
    fn start<'a>(&'a self, id: &'a str) -> Result<Running<'a>, String> {
        let mut jobs = self.0.lock().map_err(|error| error.to_string())?;
        if jobs.contains_key(id) {
            return Err("这本书已有识别任务，请稍后重试".into());
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        jobs.insert(id.to_owned(), Arc::clone(&cancelled));
        Ok(Running {
            jobs: self,
            id,
            cancelled,
        })
    }

    pub(crate) fn cancel(&self, id: &str) -> Result<(), String> {
        if let Some(cancelled) = self.0.lock().map_err(|error| error.to_string())?.get(id) {
            cancelled.store(true, Ordering::Relaxed);
        }
        Ok(())
    }
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        if let Ok(mut jobs) = self.jobs.0.lock() {
            jobs.remove(self.id);
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum ReviewedBlock {
    Text {
        text: String,
        level: u8,
    },
    Image {
        jpeg: String,
        alt: String,
        #[serde(default)]
        diagram: bool,
    },
}

#[derive(Serialize)]
pub(crate) struct VectorExport {
    pub path: String,
    pub converted: usize,
    pub kept: usize,
}

static VECTORIZATION: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Engine {
    #[default]
    Docling,
    PaddleocrVl,
}

pub(super) enum Recognizer {
    Docling(ModelSize),
    Paddle(paddle::Profile),
}

impl Recognizer {
    pub(super) fn new(engine: Engine, model: ModelSize) -> Result<Self, String> {
        match engine {
            Engine::Docling => Ok(Self::Docling(model)),
            Engine::PaddleocrVl => Ok(Self::Paddle(paddle::Profile::load()?)),
        }
    }

    pub(super) fn cache_key(&self) -> Option<String> {
        match self {
            Self::Docling(_) => None,
            Self::Paddle(profile) => Some(profile.cache_key()),
        }
    }

    pub(super) fn recognize(
        &self,
        source: &Path,
        range: Option<&RangeInclusive<u32>>,
        cancelled: &AtomicBool,
    ) -> Result<Value, String> {
        match self {
            Self::Docling(model) => recognize_docling(source, range, *model, cancelled),
            Self::Paddle(profile) => profile.recognize(source, range, cancelled),
        }
    }

    fn read_cache(&self, path: &Path) -> Result<Value, String> {
        match self {
            Self::Docling(_) => read_docling_output(path),
            Self::Paddle(_) => read_ocr_output(path, paddle::SCHEMA, "PaddleOCR-VL"),
        }
    }
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum ModelSize {
    Tiny,
    #[default]
    Small,
    Medium,
}

impl ModelSize {
    fn setting(self) -> &'static str {
        match self {
            Self::Tiny => "model_size=tiny",
            Self::Small => "model_size=small",
            Self::Medium => "model_size=medium",
        }
    }
}

fn pdf_book(state: &AppState, id: &str) -> Result<(crate::db::Book, PathBuf), String> {
    let (book, path) = book_source(state, id)?;
    if book.format != "pdf" {
        return Err("请选择扫描 PDF 或图片书".into());
    }
    Ok((book, path))
}

fn cache_dir(state: &AppState, source: &Path) -> Result<PathBuf, String> {
    let key = source.file_stem().ok_or("书籍文件名无效")?;
    Ok(state.data_dir.join("ocr-v1").join(key))
}

fn store_json(path: &Path, value: &Value) -> Result<(), String> {
    let directory = path.parent().ok_or("识别结果目录无效")?;
    fs::create_dir_all(directory).map_err(|error| format!("创建识别结果目录失败：{error}"))?;
    let mut temporary = NamedTempFile::new_in(directory).map_err(|error| error.to_string())?;
    serde_json::to_writer(temporary.as_file_mut(), value).map_err(|error| error.to_string())?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| error.to_string())?;
    temporary.persist(path).map_err(|error| error.to_string())?;
    Ok(())
}

fn review_path(state: &AppState, source: &Path, engine: Engine) -> Result<PathBuf, String> {
    let file = match engine {
        Engine::Docling => "review.json",
        Engine::PaddleocrVl => "review-paddleocr-vl.json",
    };
    Ok(cache_dir(state, source)?.join(file))
}

pub(crate) fn load_review(
    state: &AppState,
    id: &str,
    engine: Engine,
) -> Result<Option<Value>, String> {
    let (_, source) = pdf_book(state, id)?;
    let path = review_path(state, &source, engine)?;
    let file = match fs::File::open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("打开校对稿失败：{error}")),
    };
    serde_json::from_reader(std::io::BufReader::new(file))
        .map(Some)
        .map_err(|error| format!("读取校对稿失败：{error}"))
}

pub(crate) fn save_review(
    state: &AppState,
    id: &str,
    review: &Value,
    engine: Engine,
) -> Result<(), String> {
    let (_, source) = pdf_book(state, id)?;
    if !review.get("pages").is_some_and(Value::is_array) {
        return Err("校对稿格式无效".into());
    }
    store_json(&review_path(state, &source, engine)?, review)
}

pub(crate) fn recognize(
    state: &AppState,
    jobs: &Jobs,
    id: &str,
    range: Option<RangeInclusive<u32>>,
    refresh: bool,
    engine: Engine,
) -> Result<Value, String> {
    let (_, source) = pdf_book(state, id)?;
    let job = jobs.start(id)?;
    let recognizer = Recognizer::new(engine, ModelSize::Small)?;
    let Some(range) = range else {
        return recognizer.recognize(&source, None, &job.cancelled);
    };
    let (first, last) = (*range.start(), *range.end());
    if first == 0 || last < first || last - first >= 16 {
        return Err("识别页码范围无效".into());
    }
    let mut cache = cache_dir(state, &source)?;
    if let Some(key) = recognizer.cache_key() {
        cache.push(key);
    }
    let cache = cache.join(format!("{first}-{last}.json"));
    if !refresh && cache.is_file() {
        if let Ok(document) = recognizer.read_cache(&cache) {
            if has_pages(&document, &range) {
                return Ok(document);
            }
        }
    }
    let document = recognizer.recognize(&source, Some(&range), &job.cancelled)?;
    if !has_pages(&document, &range) {
        return Err(format!("识别结果缺页，请重试第 {first}–{last} 页"));
    }
    store_json(&cache, &document)?;
    Ok(document)
}

pub(super) fn has_pages(document: &Value, range: &RangeInclusive<u32>) -> bool {
    document["pages"].as_object().is_some_and(|pages| {
        range
            .clone()
            .all(|page| pages.contains_key(&page.to_string()))
    })
}

fn recognize_docling(
    source: &Path,
    range: Option<&RangeInclusive<u32>>,
    model: ModelSize,
    cancelled: &AtomicBool,
) -> Result<Value, String> {
    let stage = tempfile::tempdir().map_err(|error| format!("准备识别失败：{error}"))?;
    let name = source.file_stem().ok_or("书籍文件名无效")?;
    let result = stage.path().join(name).with_extension("json");
    let mut command = ocr_setup::docling_command()?;
    if let Some(cache) = ocr_setup::docling_artifacts() {
        command.env("DOCLING_ARTIFACTS_PATH", cache);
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
            "--ocr-option",
            model.setting(),
            "--image-export-mode",
            "placeholder",
            "--output",
        ])
        .arg(stage.path())
        .arg(&source);
    if let Some(range) = range {
        command.args([
            "--page-range",
            &format!("{}-{}", range.start(), range.end()),
        ]);
    }
    if let Err(primary) = run_ocr(&mut command, "Docling", stage.path(), cancelled) {
        if cancelled.load(Ordering::Relaxed) {
            return Err(primary);
        }
        // Different PDF parsers support different historical scan encodings.
        clear_docling_output(&result)?;
        command.args(["--pdf-backend", "pypdfium2"]);
        run_ocr(&mut command, "Docling", stage.path(), cancelled)
            .map_err(|fallback| format!("{primary}\n\n{fallback}"))?;
    }

    let document = read_docling_output(&result)?;
    if !has_broken_text_encoding(&document) {
        return Ok(document);
    }
    // A damaged old text layer can suppress OCR even though the scan is legible.
    clear_docling_output(&result)?;
    command.args(["--ocr-mode", "full_page"]);
    run_ocr(&mut command, "Docling", stage.path(), cancelled)?;
    read_docling_output(&result)
}

pub(super) fn run_ocr(
    command: &mut Command,
    label: &str,
    stage: &Path,
    cancelled: &AtomicBool,
) -> Result<(), String> {
    if cancelled.load(Ordering::Relaxed) {
        return Err("识别已暂停".into());
    }
    let log = stage.join("ocr.log");
    let output = fs::File::create(&log).map_err(|error| error.to_string())?;
    let errors = output.try_clone().map_err(|error| error.to_string())?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let mut child = command
        .current_dir(stage)
        .stdin(Stdio::null())
        .stdout(output)
        .stderr(errors)
        .spawn()
        .map_err(|error| format!("无法启动 {label}：{error}"))?;
    loop {
        if cancelled.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("识别已暂停".into());
        }
        if let Some(status) = child.try_wait().map_err(|error| error.to_string())? {
            if status.success() {
                return Ok(());
            }
            let mut file = fs::File::open(&log).map_err(|error| error.to_string())?;
            let end = file.metadata().map_err(|error| error.to_string())?.len();
            file.seek(SeekFrom::Start(end.saturating_sub(4096)))
                .map_err(|error| error.to_string())?;
            let mut data = Vec::new();
            file.read_to_end(&mut data)
                .map_err(|error| error.to_string())?;
            let detail = String::from_utf8_lossy(&data);
            return Err(format!("{label} 转换失败（{status}）\n{}", detail.trim()));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn clear_docling_output(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("清理不完整的识别结果失败：{error}")),
    }
}

fn read_docling_output(path: &Path) -> Result<Value, String> {
    read_ocr_output(path, "DoclingDocument", "Docling")
}

pub(super) fn read_ocr_output(path: &Path, schema: &str, label: &str) -> Result<Value, String> {
    let file = fs::File::open(path).map_err(|error| format!("{label} 未生成识别结果：{error}"))?;
    let document: Value = serde_json::from_reader(std::io::BufReader::new(file))
        .map_err(|error| format!("读取识别结果失败：{error}"))?;
    if document["schema_name"] != schema || !document["pages"].is_object() {
        return Err(format!("{label} 返回了不兼容的版面格式"));
    }
    Ok(document)
}

fn has_broken_text_encoding(document: &Value) -> bool {
    let mut total = 0usize;
    let mut invalid = 0usize;
    if let Some(texts) = document["texts"].as_array() {
        for text in texts.iter().filter_map(|node| node["text"].as_str()) {
            for character in text.chars() {
                total += 1;
                if character == '\u{fffd}'
                    || (character.is_control() && !matches!(character, '\t' | '\n' | '\r'))
                {
                    invalid += 1;
                }
            }
        }
    }
    invalid >= 8 && invalid >= total.div_ceil(100)
}

pub(crate) fn save(
    state: &AppState,
    id: &str,
    path: &Path,
    target: Target,
    blocks: Vec<ReviewedBlock>,
) -> Result<String, String> {
    let paths = save_paths(state, id, &[(target, path.to_owned())], blocks)?;
    paths.into_iter().next().ok_or("未生成转换结果".into())
}

pub(crate) fn save_vectorized_epub(
    state: &AppState,
    id: &str,
    path: &Path,
    blocks: Vec<ReviewedBlock>,
) -> Result<VectorExport, String> {
    let (book, _) = pdf_book(state, id)?;
    let path = destination(path, Target::Epub)?;
    if path.exists() {
        return Err("该位置已有同名文件，请选择新的文件名".into());
    }
    let diagrams = blocks
        .iter()
        .enumerate()
        .filter_map(|(index, block)| match block {
            ReviewedBlock::Image {
                jpeg,
                diagram: true,
                ..
            } => Some((index, jpeg)),
            _ => None,
        })
        .collect::<Vec<_>>();
    let mut vectors = HashMap::new();
    if !diagrams.is_empty() {
        let _guard = VECTORIZATION
            .try_lock()
            .map_err(|_| "已有插图正在矢量化，请稍后再试")?;
        if let Ok(runtime) = diagram::Runtime::discover() {
            for &(index, jpeg) in &diagrams {
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(jpeg)
                    .map_err(|_| "裁切图片编码无效")?;
                if let Ok(svg) = runtime.redraw(&bytes) {
                    vectors.insert(index, svg);
                }
            }
        }
    }
    let converted = vectors.len();
    let kept = diagrams.len() - converted;
    let publication = Publication {
        title: &book.title,
        author: book.author.as_deref(),
        language: book.language.as_deref(),
        id: &book.id,
    };
    let paths = save_outputs_with_vectors(&publication, &[(Target::Epub, path)], blocks, &vectors)?;
    Ok(VectorExport {
        path: paths.into_iter().next().ok_or("未生成转换结果")?,
        converted,
        kept,
    })
}

pub(crate) fn save_many(
    state: &AppState,
    id: &str,
    directory: &Path,
    stem: &str,
    targets: Vec<Target>,
    blocks: Vec<ReviewedBlock>,
) -> Result<Vec<String>, String> {
    let outputs = output_paths(directory, stem, &targets)?;
    save_paths(state, id, &outputs, blocks)
}

pub(super) fn output_paths(
    directory: &Path,
    stem: &str,
    targets: &[Target],
) -> Result<Vec<(Target, PathBuf)>, String> {
    if !directory.is_absolute()
        || !directory.is_dir()
        || stem.trim().is_empty()
        || stem.ends_with(['.', ' '])
        || stem.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || stem.chars().any(char::is_control)
        || targets.is_empty()
    {
        return Err("请选择有效的输出目录、文件名和目标格式".into());
    }
    let mut outputs = Vec::new();
    for &target in targets {
        if outputs.iter().any(|(existing, _)| *existing == target) {
            return Err("目标格式重复".into());
        }
        outputs.push((
            target,
            directory.join(format!("{stem}.{}", target.extension())),
        ));
    }
    Ok(outputs)
}

fn save_paths(
    state: &AppState,
    id: &str,
    outputs: &[(Target, PathBuf)],
    blocks: Vec<ReviewedBlock>,
) -> Result<Vec<String>, String> {
    let (book, _) = pdf_book(state, id)?;
    save_outputs(
        &Publication {
            title: &book.title,
            author: book.author.as_deref(),
            language: book.language.as_deref(),
            id: &book.id,
        },
        outputs,
        blocks,
    )
}

pub(super) fn save_outputs(
    publication: &Publication<'_>,
    outputs: &[(Target, PathBuf)],
    blocks: Vec<ReviewedBlock>,
) -> Result<Vec<String>, String> {
    save_outputs_with_vectors(publication, outputs, blocks, &HashMap::new())
}

fn save_outputs_with_vectors(
    publication: &Publication<'_>,
    outputs: &[(Target, PathBuf)],
    blocks: Vec<ReviewedBlock>,
    vectors: &HashMap<usize, String>,
) -> Result<Vec<String>, String> {
    let outputs = outputs
        .iter()
        .map(|(target, path)| destination(path, *target).map(|path| (*target, path)))
        .collect::<Result<Vec<_>, _>>()?;
    let parent = outputs
        .first()
        .and_then(|(_, path)| path.parent())
        .ok_or("请选择有效的另存位置")?;
    if outputs
        .iter()
        .any(|(_, path)| path.parent() != Some(parent))
    {
        return Err("请选择同一个输出目录".into());
    }
    let stage = Builder::new()
        .prefix(".glossa-ocr-")
        .tempdir_in(parent)
        .map_err(|error| format!("准备另存失败：{error}"))?;
    let wants = |target| outputs.iter().any(|(selected, _)| *selected == target);
    let has_images = blocks
        .iter()
        .any(|block| matches!(block, ReviewedBlock::Image { .. }));
    let mut media = if wants(Target::Md) && has_images {
        Some(
            Builder::new()
                .prefix("glossa-media-")
                .tempdir_in(parent)
                .map_err(|error| format!("准备保存裁切图片失败：{error}"))?,
        )
    } else {
        None
    };
    let media_name = media
        .as_ref()
        .and_then(|directory| directory.path().file_name())
        .unwrap_or_else(|| std::ffi::OsStr::new("images"));
    let image_path = stage.path().join(media_name);
    if has_images {
        fs::create_dir(&image_path).map_err(|error| format!("准备保存裁切图片失败：{error}"))?;
    }
    let markdown = reviewed_markdown(blocks, &image_path, vectors)?;
    let markdown_path = stage.path().join("reviewed.md");
    fs::write(&markdown_path, markdown).map_err(|error| format!("写入识别文字失败：{error}"))?;
    let epub = stage.path().join("reviewed.epub");
    let pdf = stage.path().join("reviewed.pdf");
    if wants(Target::Epub) || wants(Target::Pdf) {
        write_epub_with_metadata(&markdown_path, "markdown", publication, &epub)?;
    }
    if wants(Target::Pdf) {
        calibre(&epub, &pdf, stage.path())?;
    }
    if let Some(directory) = &media {
        for entry in fs::read_dir(&image_path).map_err(|error| error.to_string())? {
            let entry = entry.map_err(|error| error.to_string())?;
            fs::rename(entry.path(), directory.path().join(entry.file_name()))
                .map_err(|error| format!("保存图片附件失败：{error}"))?;
        }
    }
    let mut saved = Vec::new();
    for (target, path) in outputs {
        let (file, assets) = match target {
            Target::Md => (&markdown_path, media.take()),
            Target::Epub => (&epub, None),
            Target::Pdf => (&pdf, None),
        };
        match publish(file, target, &path, assets) {
            Ok(path) => saved.push(path),
            Err(error) if !saved.is_empty() => {
                return Err(format!("{error}\n已保存：{}", saved.join("\n")));
            }
            Err(error) => return Err(error),
        }
    }
    Ok(saved)
}

fn reviewed_markdown(
    blocks: Vec<ReviewedBlock>,
    directory: &Path,
    vectors: &HashMap<usize, String>,
) -> Result<String, String> {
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
            ReviewedBlock::Image { jpeg, alt, .. } => {
                let (bytes, extension) = if let Some(vector) = vectors.get(&index) {
                    (vector.as_bytes().to_owned(), "svg")
                } else {
                    let bytes = base64::engine::general_purpose::STANDARD
                        .decode(jpeg)
                        .map_err(|error| format!("裁切图片编码无效：{error}"))?;
                    if image::guess_format(&bytes).ok() != Some(image::ImageFormat::Jpeg) {
                        return Err("裁切结果不是 JPEG 图片".into());
                    }
                    (bytes, "jpg")
                };
                let name = format!("crop-{}.{extension}", index + 1);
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

    #[test]
    fn retries_corrupt_text_without_treating_multilingual_text_as_corruption() {
        let intact =
            serde_json::json!({"texts": [{"text": "中文\tEnglish\n한글\r\nالعربية\u{fffd}"}]});
        let broken = serde_json::json!({"texts": [{"text": "联\u{93}合\u{94}国\u{95}\u{90}大\u{89}\u{98}会\u{fffd}\u{18}"}]});
        assert!(!has_broken_text_encoding(&intact));
        assert!(has_broken_text_encoding(&broken));
    }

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
    fn writes_svg_for_accepted_diagrams_and_keeps_other_crops() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("diagram.epub");
        let mut jpeg = Vec::new();
        JpegEncoder::new(&mut jpeg)
            .encode_image(&image::RgbImage::new(12, 10))
            .unwrap();
        let jpeg = base64::engine::general_purpose::STANDARD.encode(jpeg);
        let blocks = vec![
            ReviewedBlock::Image {
                jpeg: jpeg.clone(),
                alt: "架构图".into(),
                diagram: true,
            },
            ReviewedBlock::Image {
                jpeg: jpeg.clone(),
                alt: "原始裁图".into(),
                diagram: false,
            },
            ReviewedBlock::Image {
                jpeg,
                alt: "重绘失败的裁图".into(),
                diagram: true,
            },
        ];
        let raw = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><text y='8'>节点</text></svg>";
        let svg = super::super::svg::static_svg(raw).unwrap();
        save_outputs_with_vectors(
            &Publication {
                title: "架构笔记",
                author: None,
                language: Some("zh"),
                id: "diagram",
            },
            &[(Target::Epub, path.clone())],
            blocks,
            &HashMap::from([(0, svg)]),
        )
        .unwrap();

        let mut zip = zip::ZipArchive::new(fs::File::open(path).unwrap()).unwrap();
        let asset_names = zip
            .file_names()
            .filter(|name| name.starts_with("OEBPS/images/"))
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let svg_name = asset_names
            .iter()
            .find(|name| name.ends_with(".svg"))
            .unwrap();
        assert!(asset_names.iter().any(|name| name.ends_with(".jpg")));
        let mut chapter = String::new();
        zip.by_name("OEBPS/text/chapter-1.xhtml")
            .unwrap()
            .read_to_string(&mut chapter)
            .unwrap();
        assert!(chapter.contains("原始裁图") && chapter.contains("重绘失败的裁图"));
        let mut asset = String::new();
        zip.by_name(svg_name)
            .unwrap()
            .read_to_string(&mut asset)
            .unwrap();
        assert_eq!(asset, raw);
        let mut manifest = String::new();
        zip.by_name("OEBPS/content.opf")
            .unwrap()
            .read_to_string(&mut manifest)
            .unwrap();
        assert!(manifest.contains("image/svg+xml"));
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
                    diagram: false,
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
        let draft = serde_json::json!({"pages": [{"number": 1, "blocks": []}]});
        assert!(load_review(&state, &book.id, Engine::Docling)
            .unwrap()
            .is_none());
        save_review(&state, &book.id, &draft, Engine::Docling).unwrap();
        let paddle_draft = serde_json::json!({"pages": [{"number": 2, "blocks": []}]});
        assert!(load_review(&state, &book.id, Engine::PaddleocrVl)
            .unwrap()
            .is_none());
        save_review(&state, &book.id, &paddle_draft, Engine::PaddleocrVl).unwrap();
        assert_eq!(
            load_review(&state, &book.id, Engine::Docling).unwrap(),
            Some(draft)
        );
        assert_eq!(
            load_review(&state, &book.id, Engine::PaddleocrVl).unwrap(),
            Some(paddle_draft)
        );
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
        let doc = recognize(
            &state,
            &Jobs::default(),
            &book.id,
            None,
            false,
            Engine::Docling,
        )
        .unwrap();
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

    #[derive(Deserialize)]
    struct DesktopSample {
        name: String,
        files: Vec<String>,
    }

    impl DesktopSample {
        fn paths(&self, run: &Path) -> Vec<PathBuf> {
            self.files
                .iter()
                .map(|file| run.join("corpus").join(file))
                .collect()
        }

        fn hashes(&self, run: &Path) -> Vec<String> {
            self.paths(run)
                .iter()
                .map(|path| crate::sha256_file(path).unwrap())
                .collect()
        }

        fn import(&self, state: &AppState, run: &Path) -> crate::db::Book {
            let paths = self.paths(run);
            let names: Vec<_> = paths.iter().map(|path| path.to_str().unwrap()).collect();
            if paths.len() == 1 && paths[0].extension().is_some_and(|ext| ext == "pdf") {
                crate::imports::import_book_path(state, names[0]).unwrap()
            } else {
                crate::image_book::import(
                    state,
                    names.into_iter().map(str::to_owned).collect(),
                    Some(self.name.clone()),
                )
                .unwrap()
            }
        }
    }

    fn desktop_samples(run: &Path) -> Vec<DesktopSample> {
        match fs::File::open(run.join("desktop-samples.json")) {
            Ok(file) => serde_json::from_reader(std::io::BufReader::new(file)).unwrap(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => DESKTOP_SAMPLES
                .iter()
                .map(|file| DesktopSample {
                    name: Path::new(file)
                        .file_stem()
                        .unwrap()
                        .to_str()
                        .unwrap()
                        .into(),
                    files: vec![(*file).into()],
                })
                .collect(),
            Err(error) => panic!("could not open sample list: {error}"),
        }
    }

    #[test]
    #[ignore = "requires an OCR desktop acceptance corpus and local models"]
    fn prepare_desktop_ocr_corpus() {
        let acceptance = desktop_corpus();
        let output = acceptance.join("desktop-previews");
        fs::create_dir_all(&output).unwrap();
        let root = tempfile::tempdir().unwrap();
        let state = state_at(root.path());
        for sample in desktop_samples(&acceptance) {
            let original_hashes = sample.hashes(&acceptance);
            let stem = &sample.name;
            let book = sample.import(&state, &acceptance);
            let doc = recognize(
                &state,
                &Jobs::default(),
                &book.id,
                None,
                false,
                Engine::Docling,
            )
            .unwrap_or_else(|error| panic!("{stem}: {error}"));
            assert_eq!(sample.hashes(&acceptance), original_hashes);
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
        for sample in desktop_samples(&acceptance) {
            let stem = &sample.name;
            let original_hashes = sample.hashes(&acceptance);
            let book = sample.import(&state, &acceptance);
            let (_, pdf) = pdf_book(&state, &book.id).unwrap();
            let pdf_hash = crate::sha256_file(&pdf).unwrap();
            let scenario = scenarios
                .iter()
                .find(|scenario| scenario["name"] == format!("ocr-desktop-{stem}"))
                .unwrap();
            assert_eq!(scenario["passed"], true, "{stem}");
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
            assert_eq!(sample.hashes(&acceptance), original_hashes);
            assert_eq!(crate::sha256_file(&pdf).unwrap(), pdf_hash);
        }
    }
}

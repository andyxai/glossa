use super::conversion::{converter, Publication, Target};
use super::ocr::{self, Engine, ModelSize, Recognizer, ReviewedBlock};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

#[derive(Deserialize)]
#[serde(tag = "task", rename_all = "snake_case")]
enum Request {
    SetupPaddleocr,
    Doctor {
        #[serde(default)]
        engine: Engine,
    },
    Photos {
        source: PathBuf,
        destination: PathBuf,
        title: String,
    },
    Recognize {
        source: PathBuf,
        first: u32,
        last: u32,
        #[serde(default)]
        model_size: ModelSize,
        #[serde(default)]
        engine: Engine,
        cache_key: Option<String>,
    },
    Export {
        directory: PathBuf,
        stem: String,
        id: String,
        title: String,
        author: Option<String>,
        language: Option<String>,
        targets: Vec<Target>,
        blocks: Vec<ReviewedBlock>,
    },
}

pub(crate) fn run() -> Result<(), String> {
    let request = serde_json::from_reader(io::stdin().lock()).map_err(|error| error.to_string())?;
    let output = execute(request)?;
    serde_json::to_writer(io::stdout().lock(), &output).map_err(|error| error.to_string())
}

fn execute(request: Request) -> Result<Value, String> {
    match request {
        Request::SetupPaddleocr => Ok(json!({
            "engine": "paddleocr-vl",
            "python": super::paddle::install_runtime()?,
        })),
        Request::Doctor { engine } => {
            let mut report = json!({
                "docling": super::ocr_setup::docling_command().is_ok(),
                "calibre": converter("ebook-convert", "Calibre").is_ok(),
            });
            if let Engine::PaddleocrVl = engine {
                match super::paddle::Profile::load() {
                    Ok(profile) => {
                        report["ocrCacheKey"] = json!(profile.cache_key());
                        let check = profile.doctor();
                        report["paddleocrVl"] = json!(check.is_ok());
                        report["ocrError"] = json!(check.err());
                    }
                    Err(error) => {
                        report["paddleocrVl"] = json!(false);
                        report["ocrError"] = json!(error);
                    }
                }
            }
            Ok(report)
        }
        Request::Photos {
            source,
            destination,
            title,
        } => {
            let pages = crate::image_book::export_folder_pdf(&source, &destination, &title)?;
            Ok(json!({ "pages": pages }))
        }
        Request::Recognize {
            source,
            first,
            last,
            model_size,
            engine,
            cache_key,
        } => {
            if !source.is_absolute() || first == 0 || last < first || last - first >= 16 {
                return Err("识别文件或页码范围无效".into());
            }
            let range = first..=last;
            let recognizer = Recognizer::new(engine, model_size)?;
            if cache_key.is_some() && recognizer.cache_key() != cache_key {
                return Err("OCR 配置在转换期间发生变化，请重新运行转换".into());
            }
            let document = recognizer.recognize(&source, Some(&range), &AtomicBool::new(false))?;
            if !ocr::has_pages(&document, &range) {
                return Err(format!("识别结果缺页，请重试第 {first}–{last} 页"));
            }
            Ok(document)
        }
        Request::Export {
            directory,
            stem,
            id,
            title,
            author,
            language,
            targets,
            blocks,
        } => {
            let targets = ocr::output_paths(&directory, &stem, &targets)?;
            let publication = Publication {
                id: &id,
                title: &title,
                author: author.as_deref(),
                language: language.as_deref(),
            };
            let paths = ocr::save_outputs(&publication, &targets, blocks)?;
            Ok(json!({ "paths": paths }))
        }
    }
}

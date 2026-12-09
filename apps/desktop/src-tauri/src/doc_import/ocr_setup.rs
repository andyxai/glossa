use super::{conversion::converter, ocr::Engine, paddle};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Command;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ModelSource {
    Modelscope,
    Huggingface,
}

impl ModelSource {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Modelscope => "modelscope",
            Self::Huggingface => "huggingface",
        }
    }
}

#[derive(Deserialize)]
struct Artifact {
    path: String,
    bytes: u64,
    #[cfg(feature = "ai")]
    sha256: String,
    #[cfg(feature = "ai")]
    modelscope: String,
    #[cfg(feature = "ai")]
    huggingface: String,
}

fn artifacts() -> Vec<Artifact> {
    serde_json::from_str(include_str!("ocr-models.json")).expect("valid OCR artifact manifest")
}

fn docling_dir() -> Result<PathBuf, String> {
    Ok(std::env::home_dir()
        .ok_or("找不到 OCR 使用的用户目录")?
        .join(".glossa/docling"))
}

fn runtime_bin(directory: &std::path::Path, executable: &str) -> PathBuf {
    if cfg!(windows) {
        directory.join("Scripts").join(format!("{executable}.exe"))
    } else {
        directory.join("bin").join(executable)
    }
}

pub(super) fn docling_command() -> Result<Command, String> {
    let binary = runtime_bin(&docling_dir()?.join("venv"), "docling");
    if binary.is_file() {
        Ok(Command::new(binary))
    } else {
        converter("docling", "Docling")
    }
}

pub(super) fn docling_artifacts() -> Option<PathBuf> {
    let home = std::env::home_dir()?;
    let expected = artifacts();
    let configured = std::env::var_os("DOCLING_ARTIFACTS_PATH").map(PathBuf::from);
    configured
        .into_iter()
        .chain([
            home.join(".cache/docling/models"),
            home.join(".glossa/docling/models"),
        ])
        .find(|directory| {
            expected.iter().all(|file| {
                directory
                    .join(&file.path)
                    .metadata()
                    .is_ok_and(|info| info.len() == file.bytes)
            })
        })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Readiness {
    runtime_ready: bool,
    models_ready: bool,
    model_bytes: Option<u64>,
}

pub(crate) fn status(engine: Engine) -> Readiness {
    match engine {
        Engine::Docling => Readiness {
            runtime_ready: docling_command().is_ok(),
            models_ready: docling_artifacts().is_some(),
            model_bytes: Some(artifacts().iter().map(|file| file.bytes).sum()),
        },
        Engine::PaddleocrVl => {
            let runtime_ready = paddle::check_runtime().is_ok();
            Readiness {
                runtime_ready,
                models_ready: runtime_ready
                    && paddle::Profile::load()
                        .and_then(|profile| profile.models_ready())
                        .is_ok(),
                model_bytes: None,
            }
        }
    }
}

pub(crate) fn prepare(engine: Engine, source: ModelSource) -> Result<(), String> {
    #[cfg(feature = "ai")]
    {
        use std::sync::Mutex;
        static PREPARATION: Mutex<()> = Mutex::new(());
        let _job = PREPARATION
            .try_lock()
            .map_err(|_| "已有 OCR 准备任务正在运行")?;
        match engine {
            Engine::Docling => {
                if docling_artifacts().is_none() {
                    download_docling(source)?;
                }
                if docling_command().is_err() {
                    install_docling()?;
                }
            }
            Engine::PaddleocrVl => {
                if paddle::check_runtime().is_err() {
                    ensure_uv()?;
                    paddle::install_runtime()?;
                }
                paddle::Profile::load()?.prepare_models(source)?;
            }
        }
        Ok(())
    }
    #[cfg(not(feature = "ai"))]
    {
        let _ = (engine, source);
        Err("当前构建不支持下载 OCR 模型".into())
    }
}

#[cfg(feature = "ai")]
fn ensure_uv() -> Result<(), String> {
    if converter("uv", "uv").is_err() {
        crate::ai_setup::user_installer(
            "https://astral.sh/uv/install.sh",
            "https://astral.sh/uv/install.ps1",
            &[("UV_NO_MODIFY_PATH", "1")],
        )?;
    }
    converter("uv", "uv").map(|_| ())
}

#[cfg(feature = "ai")]
fn install_docling() -> Result<(), String> {
    use super::ocr::run_ocr;
    use std::sync::atomic::AtomicBool;
    ensure_uv()?;
    let dir = docling_dir()?.join("venv");
    let python = runtime_bin(&dir, "python");
    let stage = tempfile::tempdir().map_err(|error| error.to_string())?;
    let cancel = AtomicBool::new(false);
    if !python.is_file() {
        let mut create = converter("uv", "uv")?;
        create
            .args(["venv", "--allow-existing", "--python", "3.12"])
            .arg(&dir);
        run_ocr(&mut create, "Docling 环境创建", stage.path(), &cancel)?;
    }
    let mut install = converter("uv", "uv")?;
    install
        .args(["pip", "install", "--python"])
        .arg(python)
        .args([
            "docling[rapidocr]==2.156.0",
            "rapidocr==3.10.0",
            "onnxruntime==1.32.0",
        ]);
    run_ocr(&mut install, "Docling 运行库安装", stage.path(), &cancel)?;
    docling_command().map(|_| ())
}

#[cfg(feature = "ai")]
fn download_docling(source: ModelSource) -> Result<(), String> {
    download_artifacts(&docling_dir()?.join("models"), source, artifacts())
}

#[cfg(feature = "ai")]
fn download_artifacts(
    directory: &std::path::Path,
    source: ModelSource,
    files: impl IntoIterator<Item = Artifact>,
) -> Result<(), String> {
    use std::{fs, time::Duration};
    let client = reqwest::blocking::Client::builder()
        .https_only(true)
        .user_agent(concat!("Glossa/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|error| error.to_string())?;
    for file in files {
        let target = directory.join(&file.path);
        if target.metadata().is_ok_and(|info| info.len() == file.bytes)
            && crate::sha256_file(&target).is_ok_and(|checksum| checksum == file.sha256)
        {
            continue;
        }
        let parent = target.parent().ok_or("OCR 文件目录无效")?;
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        let url = match source {
            ModelSource::Modelscope => &file.modelscope,
            ModelSource::Huggingface => &file.huggingface,
        };
        let mut temporary =
            tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
        let mut position = 0;
        let mut chunk = 8 * 1024 * 1024;
        let mut failures = 0;
        while position < file.bytes {
            let end = (position + chunk).min(file.bytes) - 1;
            let url = if matches!(source, ModelSource::Modelscope) {
                // ModelScope's redirect URL is short-lived. Request a fresh one for every range.
                let stamp = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos();
                format!("{url}&glossa={stamp}")
            } else {
                url.clone()
            };
            match download_range(
                &client,
                &url,
                temporary.as_file_mut(),
                position,
                end,
                file.bytes,
            ) {
                Ok(count) => {
                    position += count;
                    failures = 0;
                }
                Err(error) if failures >= 3 => {
                    return Err(format!(
                        "{} 下载 {} 失败：{error}",
                        source.as_str(),
                        file.path
                    ));
                }
                Err(_) => {
                    failures += 1;
                    chunk = 1024 * 1024;
                    std::thread::sleep(Duration::from_millis(250 * failures));
                }
            }
        }
        if temporary
            .as_file()
            .metadata()
            .map_err(|error| error.to_string())?
            .len()
            != file.bytes
            || crate::sha256_file(temporary.path())? != file.sha256
        {
            return Err(format!(
                "{} 文件完整性校验失败：{}",
                source.as_str(),
                file.path
            ));
        }
        temporary
            .persist(&target)
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(feature = "ai")]
fn download_range(
    client: &reqwest::blocking::Client,
    url: &str,
    destination: &mut std::fs::File,
    offset: u64,
    end: u64,
    size: u64,
) -> Result<u64, String> {
    use reqwest::{header, StatusCode};
    use std::io::{self, Read, Seek, SeekFrom};
    let response = client
        .get(url)
        .header(header::RANGE, format!("bytes={offset}-{end}"))
        .send()
        .and_then(|response| response.error_for_status())
        .map_err(|error| error.without_url().to_string())?;
    let count = match response.status() {
        StatusCode::PARTIAL_CONTENT => {
            let expected = format!("bytes {offset}-{end}/{size}");
            if response
                .headers()
                .get(header::CONTENT_RANGE)
                .and_then(|value| value.to_str().ok())
                != Some(expected.as_str())
            {
                return Err("服务器返回的模型文件分段不匹配".into());
            }
            end - offset + 1
        }
        StatusCode::OK if offset == 0 => size,
        _ => return Err("服务器不支持续传模型文件".into()),
    };
    destination
        .seek(SeekFrom::Start(offset))
        .map_err(|error| error.to_string())?;
    let actual =
        io::copy(&mut response.take(count + 1), destination).map_err(|error| error.to_string())?;
    if actual != count {
        return Err("服务器返回的模型文件不完整".into());
    }
    Ok(count)
}

#[cfg(all(test, feature = "ai"))]
mod tests {
    use super::*;

    #[test]
    #[ignore = "downloads the entire default Docling model package from a public hub"]
    fn downloads_and_checks_default_package() {
        let source = match std::env::var("GLOSSA_OCR_DOWNLOAD_TEST_SOURCE").as_deref() {
            Ok("huggingface") => ModelSource::Huggingface,
            _ => ModelSource::Modelscope,
        };
        let directory = tempfile::tempdir().unwrap();
        let files = || {
            artifacts().into_iter().filter(|file| {
                std::env::var("GLOSSA_OCR_DOWNLOAD_TEST_FILE")
                    .map_or(true, |name| file.path.ends_with(&name))
            })
        };
        assert!(files().count() > 0, "the selected model file must exist");
        download_artifacts(directory.path(), source, files()).unwrap();
        // An immediate retry reuses files only after validating their checksums.
        download_artifacts(directory.path(), source, files()).unwrap();
    }
}

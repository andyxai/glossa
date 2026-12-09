use super::conversion::converter;
use super::ocr::{read_ocr_output, run_ocr};
use super::ocr_setup::ModelSource;
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::ops::RangeInclusive;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{atomic::AtomicBool, Mutex};

const DRIVER: &str = include_str!("paddle_ocr.py");
pub(super) const SCHEMA: &str = "GlossaOcrPagesV1";
static INSTALLATION: Mutex<()> = Mutex::new(());

fn runtime_directory() -> Result<PathBuf, String> {
    Ok(std::env::home_dir()
        .ok_or("找不到用户目录，无法定位 PaddleOCR-VL")?
        .join(".glossa/paddleocr-vl"))
}

fn venv_python(venv: &Path) -> PathBuf {
    venv.join(if cfg!(windows) {
        "Scripts/python.exe"
    } else {
        "bin/python"
    })
}

pub(crate) fn install_runtime() -> Result<PathBuf, String> {
    if !cfg!(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64"),
        all(
            target_os = "linux",
            any(target_arch = "x86_64", target_arch = "aarch64")
        )
    )) {
        return Err("当前系统没有 PaddleOCR-VL 的预编译 CPU 运行库".into());
    }
    let _installation = INSTALLATION
        .try_lock()
        .map_err(|_| "PaddleOCR-VL 正在安装")?;
    let directory = runtime_directory()?;
    std::fs::create_dir_all(&directory).map_err(|error| format!("创建运行库目录失败：{error}"))?;
    let venv = directory.join("venv");
    let python = venv_python(&venv);
    let stage = tempfile::tempdir().map_err(|error| error.to_string())?;
    let not_cancelled = AtomicBool::new(false);
    if !python.is_file() {
        let mut create = converter("uv", "uv")?;
        create
            .args(["venv", "--allow-existing", "--python", "3.12"])
            .arg(&venv);
        run_ocr(
            &mut create,
            "PaddleOCR-VL 环境创建",
            stage.path(),
            &not_cancelled,
        )?;
    }
    let mut install = converter("uv", "uv")?;
    install
        .args(["pip", "install", "--python"])
        .arg(&python)
        .args([
            "--only-binary",
            ":all:",
            "paddlepaddle==3.2.1",
            "paddleocr[doc-parser]==3.8.0",
        ]);
    run_ocr(
        &mut install,
        "PaddleOCR-VL 运行库安装",
        stage.path(),
        &not_cancelled,
    )?;
    Ok(python)
}

pub(crate) fn check_runtime() -> Result<(), String> {
    Profile::load()?.check(true)
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Backend {
    #[default]
    Cpu,
    Mlx,
    Vllm,
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Settings {
    backend: Backend,
    port: Option<u16>,
    model: Option<String>,
}

pub(super) struct Profile {
    directory: PathBuf,
    settings: Settings,
}

impl Profile {
    pub(super) fn load() -> Result<Self, String> {
        let directory = runtime_directory()?;
        let settings = match std::fs::read(directory.join("backend.json")) {
            Ok(data) => serde_json::from_slice(&data)
                .map_err(|error| format!("PaddleOCR-VL backend.json 无效：{error}"))?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Settings::default(),
            Err(error) => return Err(format!("读取 PaddleOCR-VL 配置失败：{error}")),
        };
        Ok(Self {
            directory,
            settings,
        })
    }

    fn service(&self) -> Option<(&'static str, u16, &str)> {
        let (backend, port, model) = match self.settings.backend {
            Backend::Cpu => return None,
            Backend::Mlx => (
                "mlx-vlm-server",
                8111,
                "mlx-community/PaddleOCR-VL-1.8-8bit",
            ),
            Backend::Vllm => ("vllm-server", 8118, "PaddleOCR-VL-1.8-0.9B"),
        };
        Some((
            backend,
            self.settings.port.unwrap_or(port),
            self.settings.model.as_deref().unwrap_or(model),
        ))
    }

    pub(super) fn cache_key(&self) -> String {
        match self.service() {
            None => "paddleocr-vl-1.8-cpu-v1".into(),
            Some((backend, port, model)) => {
                let digest = Sha256::digest(format!("{backend}\n{port}\n{model}"));
                format!("paddleocr-vl-1.8-v1-{}", hex::encode(&digest[..12]))
            }
        }
    }

    fn command(&self) -> Result<Command, String> {
        let python = std::env::var_os("GLOSSA_PADDLEOCR_PYTHON")
            .map(PathBuf::from)
            .unwrap_or_else(|| venv_python(&self.directory.join("venv")));
        if !python.is_absolute() || !python.is_file() {
            return Err("PaddleOCR-VL 运行库未安装。请在转换对话框安装运行库，或运行 node scripts/glossa-convert.mjs --setup-paddleocr。".into());
        }
        let mut command = Command::new(python);
        command.args(["-I", "-X", "utf8", "-c", DRIVER]);
        if std::env::var_os("PADDLE_PDX_MODEL_SOURCE").is_none() {
            let region_is_cn = sys_locale::get_locale().is_some_and(|tag| {
                tag.split(['-', '_'])
                    .skip(1)
                    .any(|part| part.eq_ignore_ascii_case("CN"))
            });
            let source = if region_is_cn {
                ModelSource::Modelscope
            } else {
                ModelSource::Huggingface
            };
            command.env("PADDLE_PDX_MODEL_SOURCE", source.as_str());
        }
        if let Some((backend, port, model)) = self.service() {
            if port == 0 || model.trim().is_empty() {
                return Err("PaddleOCR-VL 的本地推理服务端口或模型名无效".into());
            }
            command.args([
                "--backend",
                backend,
                "--port",
                &port.to_string(),
                "--model",
                model,
            ]);
            // The runtime connects to a local service only. Do not proxy those requests.
            command.env("NO_PROXY", "localhost,127.0.0.1,::1");
            command.env("no_proxy", "localhost,127.0.0.1,::1");
        }
        Ok(command)
    }

    pub(super) fn doctor(&self) -> Result<(), String> {
        self.check(false)
    }

    pub(super) fn models_ready(&self) -> Result<(), String> {
        let stage = tempfile::tempdir().map_err(|error| error.to_string())?;
        let mut command = self.command()?;
        command.arg("--check-models");
        run_ocr(
            &mut command,
            "PaddleOCR-VL",
            stage.path(),
            &AtomicBool::new(false),
        )
    }

    #[cfg(feature = "ai")]
    pub(super) fn prepare_models(&self, source: ModelSource) -> Result<(), String> {
        let stage = tempfile::tempdir().map_err(|error| error.to_string())?;
        let mut command = self.command()?;
        command
            .arg("--prepare")
            .env("PADDLE_PDX_MODEL_SOURCE", source.as_str());
        run_ocr(
            &mut command,
            "PaddleOCR-VL 模型下载",
            stage.path(),
            &AtomicBool::new(false),
        )?;
        self.models_ready()
    }

    fn check(&self, runtime_only: bool) -> Result<(), String> {
        let stage = tempfile::tempdir().map_err(|error| error.to_string())?;
        let mut command = self.command()?;
        command.arg("--check");
        if runtime_only {
            command.arg("--runtime-only");
        }
        run_ocr(
            &mut command,
            "PaddleOCR-VL",
            stage.path(),
            &AtomicBool::new(false),
        )
    }

    pub(super) fn recognize(
        &self,
        source: &Path,
        range: Option<&RangeInclusive<u32>>,
        cancelled: &AtomicBool,
    ) -> Result<Value, String> {
        let stage = tempfile::tempdir().map_err(|error| format!("准备识别失败：{error}"))?;
        let output = stage.path().join("pages.json");
        let mut command = self.command()?;
        command
            .arg("--input")
            .arg(source)
            .arg("--output")
            .arg(&output);
        if let Some(range) = range {
            command.args([
                "--first",
                &range.start().to_string(),
                "--last",
                &range.end().to_string(),
            ]);
        }
        run_ocr(&mut command, "PaddleOCR-VL", stage.path(), cancelled)?;
        read_ocr_output(&output, SCHEMA, "PaddleOCR-VL")
    }
}

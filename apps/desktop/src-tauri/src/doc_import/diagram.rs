use super::{conversion::converter, svg};
use base64::Engine as _;
use image::{imageops, DynamicImage, ImageFormat, Rgb, RgbImage};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const GIB: u64 = 1024 * 1024 * 1024;
const MODEL_NAME: &str = "Unlimited-SVG";
const SIDE: u32 = 2048;
const INFERENCE_TIMEOUT: Duration = Duration::from_secs(360);

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Config {
    python: Option<PathBuf>,
    weights: Option<PathBuf>,
    port: Option<u16>,
    model: Option<String>,
}

impl Config {
    fn read() -> Result<(Self, PathBuf), String> {
        let directory = std::env::home_dir()
            .ok_or("找不到用户目录")?
            .join(".glossa/unlimited-svg");
        let config = match fs::read(directory.join("backend.json")) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|error| format!("Unlimited-SVG 配置无效：{error}"))?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Self::default(),
            Err(error) => return Err(format!("读取 Unlimited-SVG 配置失败：{error}")),
        };
        Ok((config, directory))
    }
}

pub(super) enum Runtime {
    Mlx { python: PathBuf, weights: PathBuf },
    Service { port: u16, model: String },
}

impl Runtime {
    pub(super) fn discover() -> Result<Self, String> {
        let (config, directory) = Config::read()?;
        if is_apple_silicon() && config.port.is_none() {
            let python = config
                .python
                .unwrap_or_else(|| directory.join("venv/bin/python"));
            let weights = config.weights.unwrap_or_else(|| directory.join("weights"));
            if python.is_absolute()
                && python.is_file()
                && weights.is_absolute()
                && weights.join("config.json").is_file()
                && weights.join("model.safetensors").is_file()
            {
                let mut check = Command::new(&python);
                check.args(["-I", "-c", "from importlib.util import find_spec; raise SystemExit(0 if find_spec('unlimited_svg_mlx') and find_spec('mlx_vlm') else 1)"]);
                if run(&mut check, Duration::from_secs(3)).is_ok() {
                    return Ok(Self::Mlx { python, weights });
                }
            }
        }

        let port = config.port.unwrap_or(10000);
        if port == 0 {
            return Err("Unlimited-SVG 的本机服务端口无效".into());
        }
        let model = config.model.as_deref().unwrap_or(MODEL_NAME);
        let stage = tempfile::tempdir().map_err(|error| error.to_string())?;
        let result = stage.path().join("models.json");
        curl(port, "models", &result, None, Duration::from_secs(3))?;
        let models: Value =
            serde_json::from_slice(&fs::read(&result).map_err(|error| error.to_string())?)
                .map_err(|_| "本机服务未返回模型列表")?;
        let list = models["data"].as_array().ok_or("本机服务未返回模型列表")?;
        let found = list
            .iter()
            .find_map(|entry| {
                entry["id"].as_str().filter(|found| {
                    *found == model || (config.model.is_none() && *found == "baidu/Unlimited-SVG")
                })
            })
            .ok_or("本机服务尚未加载 Unlimited-SVG")?;
        Ok(Self::Service {
            port,
            model: found.into(),
        })
    }

    pub(super) fn redraw(&self, jpeg: &[u8]) -> Result<String, String> {
        let stage = tempfile::tempdir().map_err(|error| error.to_string())?;
        let output = stage.path().join("diagram.svg");
        let generated = match self {
            Self::Mlx { python, weights } => {
                let source = stage.path().join("original.jpg");
                fs::write(&source, jpeg).map_err(|error| error.to_string())?;
                let mut command = Command::new(python);
                command
                    .args(["-I", "-X", "utf8", "-m", "unlimited_svg_mlx.cli"])
                    .arg(source)
                    .arg(&output)
                    .arg("--weights")
                    .arg(weights)
                    .args(["--temperature", "0", "--max-tokens", "12000"]);
                run(&mut command, INFERENCE_TIMEOUT)?;
                let file = fs::File::open(&output).map_err(|error| error.to_string())?;
                if file.metadata().map_err(|error| error.to_string())?.len() > svg::MAX_BYTES {
                    return Err("矢量图超过文件大小限制".into());
                }
                fs::read_to_string(&output).map_err(|error| error.to_string())?
            }
            Self::Service { port, model } => {
                let image = layout_canvas(jpeg)?;
                let data = base64::engine::general_purpose::STANDARD.encode(image);
                let payload = json!({
                    "model": model,
                    "messages": [{"role": "user", "content": [
                        {"type": "image_url", "image_url": {"url": format!("data:image/png;base64,{data}")}},
                        {"type": "text", "text": "<image> SVG:"}
                    ]}],
                    "temperature": 0,
                    "max_tokens": 12000,
                    "stream": false
                });
                let request = stage.path().join("request.json");
                let file = fs::File::create(&request).map_err(|error| error.to_string())?;
                serde_json::to_writer(file, &payload).map_err(|error| error.to_string())?;
                curl(
                    *port,
                    "chat/completions",
                    &output,
                    Some(&request),
                    INFERENCE_TIMEOUT,
                )?;
                let file = fs::File::open(&output).map_err(|error| error.to_string())?;
                let result: Value =
                    serde_json::from_reader(file).map_err(|error| error.to_string())?;
                result["choices"][0]["message"]["content"]
                    .as_str()
                    .ok_or("本机服务未返回 SVG")?
                    .to_owned()
            }
        };
        svg::static_svg(&generated)
    }
}

fn layout_canvas(jpeg: &[u8]) -> Result<Vec<u8>, String> {
    let source = image::load_from_memory_with_format(jpeg, ImageFormat::Jpeg)
        .map_err(|error| error.to_string())?;
    let resized = source
        .resize(SIDE, SIDE, imageops::FilterType::CatmullRom)
        .to_rgb8();
    let mut canvas = RgbImage::from_pixel(SIDE, SIDE, Rgb([127, 127, 127]));
    imageops::replace(
        &mut canvas,
        &resized,
        ((SIDE - resized.width()) / 2).into(),
        ((SIDE - resized.height()) / 2).into(),
    );
    let mut output = Cursor::new(Vec::new());
    DynamicImage::ImageRgb8(canvas)
        .write_to(&mut output, ImageFormat::Png)
        .map_err(|error| error.to_string())?;
    Ok(output.into_inner())
}

fn curl(
    port: u16,
    api: &str,
    output: &Path,
    request: Option<&Path>,
    timeout: Duration,
) -> Result<(), String> {
    let mut command = converter("curl", "curl")?;
    // Fixed loopback address, no redirects, platform proxy, or curlrc overrides.
    command
        .args([
            "--disable",
            "--noproxy",
            "*",
            "--proto",
            "=http",
            "--connect-timeout",
            "2",
            "--max-time",
            &timeout.as_secs().to_string(),
            "--max-filesize",
            "4194304",
            "--silent",
            "--fail",
            "--output",
        ])
        .arg(output);
    if let Some(request) = request {
        let mut data = std::ffi::OsString::from("@");
        data.push(request);
        command
            .args([
                "--header",
                "Content-Type: application/json",
                "--data-binary",
            ])
            .arg(data);
    }
    command.arg(format!("http://127.0.0.1:{port}/v1/{api}"));
    run(&mut command, timeout)
}

fn run(command: &mut Command, timeout: Duration) -> Result<(), String> {
    run_to(command, timeout, Stdio::null())
}

fn run_to(command: &mut Command, timeout: Duration, stdout: Stdio) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(stdout)
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("启动本机工具失败：{error}"))?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => return Err(format!("本机工具执行失败（{status}）")),
            Ok(None) if start.elapsed() < timeout => std::thread::sleep(Duration::from_millis(40)),
            result => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(result
                    .err()
                    .map(|error| error.to_string())
                    .unwrap_or_else(|| "本机工具超时".into()));
            }
        }
    }
}

fn capture(command: &mut Command) -> Option<String> {
    let output = tempfile::NamedTempFile::new().ok()?;
    run_to(
        command,
        Duration::from_secs(3),
        Stdio::from(output.reopen().ok()?),
    )
    .ok()?;
    fs::read_to_string(output.path()).ok()
}

fn is_apple_silicon() -> bool {
    cfg!(all(target_os = "macos", target_arch = "aarch64"))
}

#[cfg(target_os = "macos")]
fn physical_memory() -> Option<u64> {
    capture(Command::new("/usr/sbin/sysctl").args(["-n", "hw.memsize"]))?
        .trim()
        .parse()
        .ok()
}

#[cfg(target_os = "linux")]
fn physical_memory() -> Option<u64> {
    fs::read_to_string("/proc/meminfo")
        .ok()?
        .lines()
        .find_map(|line| {
            line.strip_prefix("MemTotal:")?
                .split_whitespace()
                .next()?
                .parse::<u64>()
                .ok()?
                .checked_mul(1024)
        })
}

#[cfg(target_os = "windows")]
fn physical_memory() -> Option<u64> {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut memory: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
    memory.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    (unsafe { GlobalMemoryStatusEx(&mut memory) } != 0).then_some(memory.ullTotalPhys)
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
fn physical_memory() -> Option<u64> {
    None
}

fn video_memory() -> Option<u64> {
    let mut command = converter("nvidia-smi", "NVIDIA SMI").ok()?;
    command.args(["--query-gpu=memory.total", "--format=csv,noheader,nounits"]);
    capture(&mut command)?
        .lines()
        .filter_map(|line| line.trim().parse::<u64>().ok())
        .max()?
        .checked_mul(1024 * 1024)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Advice {
    Recommended,
    Caution,
    Unavailable,
}

fn recommended_hardware(apple: bool, memory: Option<u64>, vram: Option<u64>) -> bool {
    (apple && memory.is_some_and(|bytes| bytes >= 24 * GIB))
        || (!apple && vram.is_some_and(|bytes| bytes >= 16 * GIB))
}

fn advice(ready: bool, apple: bool, memory: Option<u64>, vram: Option<u64>) -> Advice {
    if !ready {
        Advice::Unavailable
    } else if recommended_hardware(apple, memory, vram) {
        Advice::Recommended
    } else {
        Advice::Caution
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    advice: Advice,
    recommended_hardware: bool,
    apple_silicon: bool,
    memory_gib: Option<u64>,
    video_memory_gib: Option<u64>,
}

pub(crate) fn status() -> Status {
    let apple_silicon = is_apple_silicon();
    let memory = physical_memory();
    let vram = if apple_silicon { None } else { video_memory() };
    let ready = Runtime::discover().is_ok();
    Status {
        advice: advice(ready, apple_silicon, memory, vram),
        recommended_hardware: recommended_hardware(apple_silicon, memory, vram),
        apple_silicon,
        memory_gib: memory.map(|value| value / GIB),
        video_memory_gib: vram.map(|value| value / GIB),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;

    #[test]
    fn offers_opt_in_only_when_a_local_runtime_is_ready() {
        assert_eq!(
            advice(false, true, Some(32 * GIB), None),
            Advice::Unavailable
        );
        assert_eq!(
            advice(true, true, Some(32 * GIB), None),
            Advice::Recommended
        );
        assert_eq!(advice(true, true, Some(16 * GIB), None), Advice::Caution);
        assert_eq!(
            advice(true, false, Some(64 * GIB), Some(8 * GIB)),
            Advice::Caution
        );
        assert_eq!(
            advice(true, false, Some(32 * GIB), Some(16 * GIB)),
            Advice::Recommended
        );
        assert_eq!(advice(true, false, None, None), Advice::Caution);
    }

    #[test]
    fn sends_the_whole_crop_to_a_local_service_and_reads_a_vector_asset() {
        if converter("curl", "curl").is_err() {
            return;
        }
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let svg = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 20'><text y='10'>服务 A</text></svg>";
        let response = json!({"choices": [{"message": {"content": svg}}]}).to_string();
        let backend = std::thread::spawn(move || {
            let (mut connection, _) = listener.accept().unwrap();
            connection
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut reader = BufReader::new(&mut connection);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert!(line.starts_with("POST /v1/chat/completions "));
            let mut length = 0;
            loop {
                line.clear();
                reader.read_line(&mut line).unwrap();
                if line.trim().is_empty() {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse::<usize>().unwrap();
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let payload: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(payload["model"], MODEL_NAME);
            assert_eq!(payload["temperature"], 0);
            let image_url = payload["messages"][0]["content"][0]["image_url"]["url"]
                .as_str()
                .unwrap();
            let image = base64::engine::general_purpose::STANDARD
                .decode(image_url.strip_prefix("data:image/png;base64,").unwrap())
                .unwrap();
            let canvas = image::load_from_memory(&image).unwrap().to_rgb8();
            assert_eq!(canvas.dimensions(), (SIDE, SIDE));
            assert_eq!(*canvas.get_pixel(0, 0), Rgb([127, 127, 127]));
            assert_eq!(*canvas.get_pixel(SIDE / 2, SIDE / 2), Rgb([255, 255, 255]));
            write!(
                connection,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{response}",
                response.len()
            )
            .unwrap();
        });
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut jpeg)
            .encode_image(&RgbImage::from_pixel(40, 20, Rgb([255, 255, 255])))
            .unwrap();
        assert_eq!(
            Runtime::Service {
                port,
                model: MODEL_NAME.into()
            }
            .redraw(&jpeg)
            .unwrap(),
            svg
        );
        backend.join().unwrap();
    }
}

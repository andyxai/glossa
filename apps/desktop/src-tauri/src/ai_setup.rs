use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use tauri::Manager;

const INSTALL_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const INSTALL_SCRIPT_URL: &str = "https://ollama.com/install.sh";
const INSTALL_PS1_URL: &str = "https://ollama.com/install.ps1";
const OUTPUT_LIMIT: usize = 8_000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemResources {
    pub platform: String,
    pub arch: String,
    pub total_memory_bytes: u64,
    pub free_disk_bytes: u64,
    pub home_dir: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OllamaInstallInfo {
    pub platform: String,
    pub command: String,
    pub requires_admin: bool,
}

#[tauri::command]
pub fn system_resources(app: tauri::AppHandle) -> Result<SystemResources, String> {
    let home = app
        .path()
        .home_dir()
        .map_err(|error| format!("无法定位用户目录：{error}"))?;
    Ok(SystemResources {
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        total_memory_bytes: total_memory()?,
        free_disk_bytes: free_disk(&home).unwrap_or(0),
        home_dir: home.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn ollama_install_info() -> OllamaInstallInfo {
    let (command, requires_admin) = if cfg!(target_os = "windows") {
        (format!("irm {INSTALL_PS1_URL} | iex"), false)
    } else {
        (format!("curl -fsSL {INSTALL_SCRIPT_URL} | sh"), true)
    };
    OllamaInstallInfo {
        platform: std::env::consts::OS.to_string(),
        command,
        requires_admin,
    }
}

/// 只执行写死的官方脚本；不接受前端传入命令，避免变成任意命令执行入口。
#[tauri::command]
pub fn ollama_install() -> Result<String, String> {
    if cfg!(target_os = "windows") {
        let script = format!("irm {INSTALL_PS1_URL} | iex");
        let mut command = Command::new("powershell");
        command
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command"])
            .arg(&script);
        return run_with_timeout(command);
    }

    if cfg!(target_os = "macos") {
        let script = format!(
            "do shell script \"curl -fsSL {INSTALL_SCRIPT_URL} | sh\" with administrator privileges"
        );
        let mut command = Command::new("osascript");
        command.args(["-e"]).arg(&script);
        return run_with_timeout(command).map_err(|error| {
            format!("{error}\n如果无法弹出管理员授权，请在终端手动执行安装命令。")
        });
    }

    let script = format!("curl -fsSL {INSTALL_SCRIPT_URL} | sh");
    // 安装需要 root；优先用 polkit 弹图形授权，没有就回落到提示用户手动执行
    if Command::new("pkexec").arg("--version").output().is_ok() {
        let mut command = Command::new("pkexec");
        command.args(["sh", "-c"]).arg(&script);
        return run_with_timeout(command).map_err(|error| {
            format!("{error}\n安装脚本需要管理员权限，请在终端手动执行安装命令。")
        });
    }
    let mut command = Command::new("sh");
    command.args(["-c"]).arg(&script);
    run_with_timeout(command)
        .map_err(|error| format!("{error}\n安装脚本需要管理员权限，请在终端手动执行安装命令。"))
}

/// 安装完成后拉起官方服务；已在运行时前端不会调用，端口冲突也不会报给用户。
#[tauri::command]
pub fn ollama_start() -> Result<(), String> {
    let binary = ollama_binary();
    Command::new(binary)
        .arg("serve")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("无法启动 Ollama 服务：{error}"))
}

fn ollama_binary() -> PathBuf {
    if cfg!(target_os = "windows") {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            for candidate in [
                PathBuf::from(&local)
                    .join("Programs")
                    .join("Ollama")
                    .join("ollama.exe"),
                PathBuf::from(&local).join("Ollama").join("ollama.exe"),
            ] {
                if candidate.exists() {
                    return candidate;
                }
            }
        }
        if let Ok(programs) = std::env::var("ProgramFiles") {
            let candidate = PathBuf::from(programs).join("Ollama").join("ollama.exe");
            if candidate.exists() {
                return candidate;
            }
        }
    }
    if cfg!(target_os = "macos") {
        // 以 .app 形式安装时，命令行工具不一定在 launchd 的 PATH 里
        for candidate in [
            "/Applications/Ollama.app/Contents/Resources/ollama",
            "/usr/local/bin/ollama",
            "/opt/homebrew/bin/ollama",
        ] {
            let path = PathBuf::from(candidate);
            if path.exists() {
                return path;
            }
        }
    }
    PathBuf::from("ollama")
}

#[cfg(unix)]
fn free_disk(path: &Path) -> Result<u64, String> {
    crate::backup::available_space(path)
}

#[cfg(not(unix))]
fn free_disk(path: &Path) -> Result<u64, String> {
    let drive = path
        .to_string_lossy()
        .chars()
        .next()
        .ok_or_else(|| "无法确定模型目录所在磁盘".to_string())?;
    let output = Command::new("powershell")
        .args(["-NoProfile", "-Command"])
        .arg(format!("(Get-PSDrive -Name '{drive}').Free"))
        .output()
        .map_err(|error| format!("无法读取磁盘剩余空间：{error}"))?;
    parse_number(&output.stdout).ok_or_else(|| "无法解析磁盘剩余空间".to_string())
}

#[cfg(target_os = "macos")]
fn total_memory() -> Result<u64, String> {
    let output = Command::new("sysctl")
        .args(["-n", "hw.memsize"])
        .output()
        .map_err(|error| format!("无法读取物理内存：{error}"))?;
    parse_number(&output.stdout).ok_or_else(|| "无法解析物理内存".to_string())
}

#[cfg(target_os = "linux")]
fn total_memory() -> Result<u64, String> {
    let text = std::fs::read_to_string("/proc/meminfo")
        .map_err(|error| format!("无法读取物理内存：{error}"))?;
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("MemTotal:") {
            let kb = rest
                .trim()
                .trim_end_matches("kB")
                .trim()
                .parse::<u64>()
                .map_err(|_| "无法解析物理内存".to_string())?;
            return Ok(kb * 1024);
        }
    }
    Err("无法读取物理内存".to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn total_memory() -> Result<u64, String> {
    let output = Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            "(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory",
        ])
        .output()
        .map_err(|error| format!("无法读取物理内存：{error}"))?;
    parse_number(&output.stdout).ok_or_else(|| "无法解析物理内存".to_string())
}

fn parse_number(bytes: &[u8]) -> Option<u64> {
    String::from_utf8_lossy(bytes)
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|value| value.is_finite() && *value >= 0.0)
        .map(|value| value as u64)
}

fn run_with_timeout(mut command: Command) -> Result<String, String> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("无法启动安装程序：{error}"))?;

    let mut stdout = child.stdout.take();
    let stdout_reader = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(stream) = stdout.as_mut() {
            let _ = stream.read_to_string(&mut text);
        }
        text
    });
    let mut stderr = child.stderr.take();
    let stderr_reader = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(stream) = stderr.as_mut() {
            let _ = stream.read_to_string(&mut text);
        }
        text
    });

    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() > INSTALL_TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("安装超时，请稍后重试或用命令行安装。".to_string());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(200)),
            Err(error) => return Err(format!("无法等待安装进程：{error}")),
        }
    };

    let stdout = stdout_reader.join().unwrap_or_default();
    let stderr = stderr_reader.join().unwrap_or_default();
    let combined = format!("{stdout}{stderr}");
    if status.success() {
        Ok(tail(&combined))
    } else {
        Err(format!(
            "安装失败（退出码 {}）：{}",
            status.code().unwrap_or(-1),
            tail(&combined)
        ))
    }
}

fn tail(text: &str) -> String {
    let trimmed = text.trim();
    let mut start = trimmed.len().saturating_sub(OUTPUT_LIMIT);
    while start < trimmed.len() && !trimmed.is_char_boundary(start) {
        start += 1;
    }
    trimmed[start..].to_string()
}

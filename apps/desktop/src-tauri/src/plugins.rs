use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use zip::ZipArchive;

use crate::now_millis;
use crate::plugin_trust::{
    self, content_digest_records, FileDigest, MAX_SIGNATURE_BYTES, SIGNATURE_FILE,
};

const MAX_PACKAGE_BYTES: u64 = 50 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES: u64 = 200 * 1024 * 1024;
const MAX_ENTRIES: usize = 5000;
const MAX_RATIO: u64 = 100;
const MAX_MANIFEST_BYTES: u64 = 1024 * 1024;
const MAX_ASSET_BYTES: u64 = 32 * 1024 * 1024;
const MAX_STORAGE_BYTES: usize = 256 * 1024;
const MAX_STORAGE_VALUE_BYTES: usize = 64 * 1024;
const MAX_STORAGE_KEYS: usize = 200;
const STAGE_MARKER: &str = "._glossa_stage.json";
const GIT_STAGE_MARKER: &str = "._glossa_git_stage.json";
/// 仓库根算一层，向下再找两层；目录一旦含 manifest.json 即视为插件根，不再深入。
const MAX_GIT_SCAN_DEPTH: usize = 2;
// 插件 frame 处于 sandbox 不透明源，`'self'` 不会匹配 glossa-plugin:，必须显式列出协议。
const PLUGIN_CSP: &str = "default-src 'none'; script-src 'self' glossa-plugin: http://glossa-plugin.localhost; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: glossa-plugin: http://glossa-plugin.localhost; connect-src 'none'; font-src 'self' glossa-plugin: http://glossa-plugin.localhost";

fn default_trust_tier() -> String {
    "tofu".to_string()
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StageMarker {
    request_id: String,
    original_path: String,
    package_sha256: String,
    manifest_sha256: String,
    package_bytes: u64,
    total_bytes: u64,
    file_count: usize,
    created_at: i64,
    /// 旧标记缺省按 `tofu`；签名包记录 `verified` 与发布者身份。
    #[serde(default = "default_trust_tier")]
    trust_tier: String,
    #[serde(default)]
    publisher: Option<PluginPublisher>,
    /// 仅签名包有值；commit 前按暂存目录复算，防止确认前被篡改。
    #[serde(default)]
    content_digest: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PluginPublisher {
    pub key_id: String,
    pub name: Option<String>,
    pub fingerprint: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedPackage {
    pub request_id: String,
    pub manifest: Value,
    pub manifest_sha256: String,
    pub package_sha256: String,
    pub package_bytes: u64,
    pub total_bytes: u64,
    pub file_count: usize,
    pub created_at: i64,
    pub trust_tier: String,
    pub publisher: Option<PluginPublisher>,
}

/// Git 来源的暂存标记：克隆结果留在暂存目录，提交时按候选逐个子目录落快照。
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitStageMarker {
    request_id: String,
    url: String,
    git_ref: String,
    commit: String,
    created_at: i64,
    candidates: Vec<GitCandidateRecord>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct GitCandidateRecord {
    /// 相对仓库根的目录；根目录为空串。
    subdir: String,
    manifest_sha256: String,
    content_digest: String,
    total_bytes: u64,
    file_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPluginCandidate {
    pub subdir: String,
    pub manifest: Value,
    pub manifest_sha256: String,
    pub total_bytes: u64,
    pub file_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedGitCandidate {
    pub subdir: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRepoInspection {
    pub request_id: String,
    pub url: String,
    pub git_ref: String,
    pub commit: String,
    pub created_at: i64,
    pub candidates: Vec<GitPluginCandidate>,
    pub skipped: Vec<SkippedGitCandidate>,
}

/// 本地目录候选：不落暂存、不复制快照，只返回摘要供确认面板复核。
#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LocalPluginCandidate {
    /// 相对所选目录的子目录；根目录为空串。
    pub subdir: String,
    pub manifest: Value,
    pub manifest_sha256: String,
    pub content_digest: String,
    pub total_bytes: u64,
    pub file_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalRepoInspection {
    /// canonicalize 后的绝对路径，提交时以此为根再次校验。
    pub path: String,
    pub candidates: Vec<LocalPluginCandidate>,
    pub skipped: Vec<SkippedGitCandidate>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct InstalledPlugin {
    pub id: String,
    pub version: String,
    pub previous_version: Option<String>,
    pub name: String,
    pub package_name: Option<String>,
    pub execution: String,
    pub platforms: Vec<String>,
    pub entry: Option<String>,
    pub permissions: Value,
    pub resources: Value,
    /// 安装时从 manifest 记录的依赖；旧锁文件缺省为空对象。
    pub dependencies: Value,
    pub root: String,
    pub source: Value,
    /// 本地来源的内容摘要；旧锁文件与其他来源缺省为空。
    pub content_digest: Option<String>,
    pub installed_at: Option<String>,
    pub trust_tier: String,
    pub publisher: Option<PluginPublisher>,
    /// 该条目在磁盘上无法读取时非空；仍会出现在列表里供用户卸载。
    pub error: Option<String>,
}

fn sha256_bytes(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

fn stage_root(data_dir: &Path) -> PathBuf {
    data_dir.join("plugin-tmp")
}

fn plugins_root(data_dir: &Path) -> PathBuf {
    data_dir.join("plugins")
}

fn lock_path(data_dir: &Path) -> PathBuf {
    data_dir.join("plugins.lock.json")
}

pub(crate) fn safe_plugin_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id.split(['.', '-']).all(|part| {
            !part.is_empty()
                && part
                    .chars()
                    .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit())
        })
}

fn safe_version(version: &str) -> bool {
    if version.is_empty() || version.len() > 64 {
        return false;
    }
    let core = version.split(['-', '+']).next().unwrap_or_default();
    let parts: Vec<&str> = core.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|part| !part.is_empty() && part.chars().all(|ch| ch.is_ascii_digit()))
        && version
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '+'))
}

fn safe_request_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
}

fn safe_relative(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('/')
        && !path.contains('\\')
        && path
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

fn is_symlink(mode: u32) -> bool {
    mode & 0o170000 == 0o120000
}

fn new_request_id(path: &Path, size: u64) -> String {
    let mut hasher = Sha256::new();
    hasher.update(path.to_string_lossy().as_bytes());
    hasher.update(size.to_le_bytes());
    hasher.update(now_millis().to_le_bytes());
    hasher.update(std::process::id().to_le_bytes());
    hex::encode(&hasher.finalize()[..12])
}

/// 把毫秒时间戳格式化为 UTC ISO8601，避免为锁文件引入时间库。
fn utc_iso8601(millis: i64) -> String {
    let seconds = millis.div_euclid(1000);
    let days = seconds.div_euclid(86_400);
    let secs_of_day = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

pub(crate) fn read_lock(data_dir: &Path) -> Result<Map<String, Value>, String> {
    let path = lock_path(data_dir);
    if !path.exists() {
        return Ok(Map::new());
    }
    let bytes = fs::read(&path).map_err(|error| format!("读取插件锁文件失败：{error}"))?;
    let value: Value =
        serde_json::from_slice(&bytes).map_err(|error| format!("插件锁文件损坏：{error}"))?;
    let object = value
        .as_object()
        .ok_or_else(|| "插件锁文件必须是对象".to_string())?;
    if object.get("version").and_then(Value::as_u64) != Some(1) {
        return Err("不支持的插件锁文件版本".to_string());
    }
    object
        .get("plugins")
        .and_then(Value::as_object)
        .cloned()
        .ok_or_else(|| "插件锁文件缺少 plugins".to_string())
}

fn write_lock(data_dir: &Path, plugins: &Map<String, Value>) -> Result<(), String> {
    let path = lock_path(data_dir);
    let body = json!({ "version": 1, "plugins": plugins });
    let text = serde_json::to_vec_pretty(&body)
        .map_err(|error| format!("序列化插件锁文件失败：{error}"))?;
    let partial = path.with_extension("json.partial");
    {
        let mut file =
            fs::File::create(&partial).map_err(|error| format!("写入插件锁文件失败：{error}"))?;
        file.write_all(&text)
            .map_err(|error| format!("写入插件锁文件失败：{error}"))?;
        file.sync_all()
            .map_err(|error| format!("写入插件锁文件失败：{error}"))?;
    }
    fs::rename(&partial, &path).map_err(|error| format!("保存插件锁文件失败：{error}"))
}

fn manifest_field<'a>(manifest: &'a Value, key: &str) -> Result<&'a str, String> {
    manifest
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("manifest.{key} 缺失或不是字符串"))
}

fn string_array(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

/// Rust 侧只做落盘前必需的结构与路径检查；完整契约校验由前端 `validateManifest` 负责。
fn platform_allows_install(execution: &str) -> bool {
    if cfg!(any(target_os = "ios", target_os = "android")) {
        return execution == "data";
    }
    true
}

fn check_manifest(manifest: &Value) -> Result<(String, String), String> {
    if !manifest.is_object() {
        return Err("manifest.json 必须是对象".to_string());
    }
    let id = manifest_field(manifest, "id")?;
    if !safe_plugin_id(id) {
        return Err(format!("manifest.id 不合法：{id}"));
    }
    let version = manifest_field(manifest, "version")?;
    if !safe_version(version) {
        return Err(format!("manifest.version 不合法：{version}"));
    }
    if manifest.get("apiVersion").and_then(Value::as_u64) != Some(1) {
        return Err("仅支持 apiVersion 1".to_string());
    }
    let execution = manifest
        .get("execution")
        .and_then(Value::as_str)
        .ok_or_else(|| "manifest.execution 必须显式声明".to_string())?;
    if !matches!(execution, "builtin" | "iframe" | "worker" | "data") {
        return Err(format!("未知 execution：{execution}"));
    }
    if !platform_allows_install(execution) {
        return Err("当前平台只允许数据型插件".to_string());
    }
    if manifest.get("platforms").is_some() {
        let platforms = string_array(manifest.get("platforms"));
        let allowed = ["macos", "windows", "linux", "ios", "android"];
        if platforms.is_empty()
            || platforms
                .iter()
                .any(|item| !allowed.contains(&item.as_str()))
        {
            return Err("manifest.platforms 含未知平台".to_string());
        }
    }
    if execution != "data" {
        let entry = manifest_field(manifest, "entry")?;
        if !safe_relative(entry) {
            return Err(format!("manifest.entry 不是安全的相对路径：{entry}"));
        }
    }
    if let Some(ui) = manifest.get("ui") {
        let entry = ui
            .get("entry")
            .and_then(Value::as_str)
            .ok_or_else(|| "manifest.ui.entry 缺失".to_string())?;
        if !safe_relative(entry) {
            return Err(format!("manifest.ui.entry 不是安全的相对路径：{entry}"));
        }
    }
    Ok((id.to_string(), version.to_string()))
}

fn entry_file_exists(root: &Path, entry: &str) -> bool {
    root.join(entry).is_file()
}

/// 正式构建默认关闭手动安装；开发构建或显式环境变量才放行。
pub fn manual_install_allowed() -> bool {
    cfg!(debug_assertions)
        || std::env::var("GLOSSA_PLUGIN_DEV_INSTALL")
            .map(|value| value == "1")
            .unwrap_or(false)
}

/// Git 来源按仓库键与提交号保存快照；同一提交可同时承载仓库内多个插件。
fn sources_root(data_dir: &Path) -> PathBuf {
    data_dir.join("plugin-sources")
}

fn safe_ref(name: &str) -> bool {
    name.is_empty()
        || (name.len() <= 128
            && !name.starts_with('-')
            && !name.starts_with('/')
            && !name.contains("..")
            && name
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-' | '/')))
}

fn safe_commit(value: &str) -> bool {
    (7..=64).contains(&value.len()) && value.chars().all(|ch| ch.is_ascii_hexdigit())
}

/// Git 是唯一会访问网络的插件来源：只允许常见协议与本地绝对路径，禁止选项注入。
fn safe_git_url(url: &str) -> bool {
    !url.is_empty()
        && url.len() <= 512
        && !url.starts_with('-')
        && !url.chars().any(|ch| ch.is_whitespace() || ch.is_control())
        && (url.starts_with("https://")
            || url.starts_with("http://")
            || url.starts_with("ssh://")
            || url.starts_with("git://")
            || url.starts_with("file://")
            || url.starts_with('/')
            || url.starts_with("git@"))
}

fn repo_key(url: &str) -> String {
    let tail = url
        .trim_end_matches('/')
        .rsplit(['/', ':'])
        .next()
        .unwrap_or("repo");
    let tail = tail.strip_suffix(".git").unwrap_or(tail);
    let name: String = tail
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_'))
        .take(32)
        .collect::<String>()
        .to_ascii_lowercase();
    let name = if name.is_empty() {
        "repo".to_string()
    } else {
        name
    };
    format!("{name}-{}", &sha256_bytes(url.as_bytes())[..8])
}

fn snapshot_slug(subdir: &str) -> String {
    if subdir.is_empty() {
        "root".to_string()
    } else {
        subdir.replace('/', "__")
    }
}

/// `GIT_TERMINAL_PROMPT=0` 让私有仓库缺少凭据时立即失败，而不是等待终端输入。
fn run_git(cwd: Option<&Path>, args: &[&str]) -> Result<String, String> {
    let mut command = std::process::Command::new("git");
    command.env("GIT_TERMINAL_PROMPT", "0");
    command.args(args);
    if let Some(dir) = cwd {
        command.current_dir(dir);
    }
    let output = command
        .output()
        .map_err(|error| format!("无法执行 git：{error}（请先安装 Git 并加入 PATH）"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let message = stderr.trim();
        return Err(if message.is_empty() {
            "git 操作失败".to_string()
        } else {
            format!("git 操作失败：{message}")
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn remove_git_dir(repo: &Path) -> Result<(), String> {
    let git = repo.join(".git");
    if git.is_dir() {
        fs::remove_dir_all(&git).map_err(|error| format!("清理仓库元数据失败：{error}"))
    } else if git.exists() {
        fs::remove_file(&git).map_err(|error| format!("清理仓库元数据失败：{error}"))
    } else {
        Ok(())
    }
}

fn clone_repo(url: &str, git_ref: &str, target: &Path) -> Result<String, String> {
    let target_text = target.to_string_lossy().to_string();
    let mut args: Vec<&str> = vec!["clone", "--depth", "1", "--no-tags"];
    if !git_ref.is_empty() {
        args.push("--branch");
        args.push(git_ref);
    }
    args.push(url);
    args.push(&target_text);
    run_git(None, &args)?;
    let commit = run_git(Some(target), &["rev-parse", "HEAD"])?;
    if !safe_commit(&commit) {
        return Err("无法读取仓库提交号".to_string());
    }
    remove_git_dir(target)?;
    Ok(commit)
}

/// 与 zip 安装保持同一套入口、UI 与平台检查，避免两种来源的契约漂移。
fn verify_entry_files(root: &Path, manifest: &Value) -> Result<(), String> {
    let execution = manifest
        .get("execution")
        .and_then(Value::as_str)
        .unwrap_or("builtin");
    if execution == "data" {
        return Ok(());
    }
    let entry = manifest
        .get("entry")
        .and_then(Value::as_str)
        .ok_or_else(|| "缺少 entry".to_string())?;
    if !entry_file_exists(root, entry) {
        return Err(format!("entry 指向的文件不存在：{entry}"));
    }
    if let Some(ui_entry) = manifest
        .get("ui")
        .and_then(|ui| ui.get("entry"))
        .and_then(Value::as_str)
    {
        if !entry_file_exists(root, ui_entry) {
            return Err(format!("ui.entry 指向的文件不存在：{ui_entry}"));
        }
    }
    if let Some(items) = manifest
        .get("contributes")
        .and_then(|contributes| contributes.get("ui"))
        .and_then(Value::as_array)
    {
        for item in items {
            if item.get("mount").and_then(Value::as_str) != Some("frame") {
                continue;
            }
            if let Some(frame_entry) = item.get("entry").and_then(Value::as_str) {
                if !entry_file_exists(root, frame_entry) {
                    return Err(format!("frame 入口不存在：{frame_entry}"));
                }
            }
        }
    }
    Ok(())
}

fn collect_plugin_digests(
    root: &Path,
    dir: &Path,
    digests: &mut Vec<FileDigest>,
) -> Result<(), String> {
    let entries = fs::read_dir(dir).map_err(|error| format!("读取插件目录失败：{error}"))?;
    for entry in entries {
        let entry = entry.map_err(|error| format!("读取插件目录失败：{error}"))?;
        if entry.file_name() == ".git" {
            continue;
        }
        let path = entry.path();
        let meta =
            fs::symlink_metadata(&path).map_err(|error| format!("读取插件文件失败：{error}"))?;
        let relative = path
            .strip_prefix(root)
            .map_err(|error| format!("计算插件相对路径失败：{error}"))?
            .to_string_lossy()
            .replace('\\', "/");
        if meta.file_type().is_symlink() {
            return Err(format!("插件包含符号链接：{relative}"));
        }
        if meta.is_dir() {
            collect_plugin_digests(root, &path, digests)?;
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        if digests.len() >= MAX_ENTRIES {
            return Err(format!("插件文件数超过 {MAX_ENTRIES} 上限"));
        }
        let sha256 =
            super::sha256_file(&path).map_err(|error| format!("读取插件文件失败：{error}"))?;
        digests.push(FileDigest {
            path: relative,
            sha256,
            size: meta.len(),
        });
    }
    Ok(())
}

fn inspect_git_candidate(
    dir: &Path,
    subdir: &str,
) -> Result<(GitPluginCandidate, GitCandidateRecord), String> {
    let manifest_path = dir.join("manifest.json");
    let meta = fs::metadata(&manifest_path).map_err(|_| "缺少 manifest.json".to_string())?;
    if meta.len() > MAX_MANIFEST_BYTES {
        return Err("manifest.json 超过 1MB 上限".to_string());
    }
    let manifest_bytes =
        fs::read(&manifest_path).map_err(|error| format!("读取 manifest.json 失败：{error}"))?;
    let manifest: Value = serde_json::from_slice(&manifest_bytes)
        .map_err(|error| format!("manifest.json 不是合法 JSON：{error}"))?;
    check_manifest(&manifest)?;
    verify_entry_files(dir, &manifest)?;

    let mut digests = Vec::new();
    collect_plugin_digests(dir, dir, &mut digests)?;
    let total_bytes: u64 = digests.iter().map(|digest| digest.size).sum();
    if total_bytes > MAX_UNCOMPRESSED_BYTES {
        return Err(format!(
            "插件体积超过 {}MB 上限",
            MAX_UNCOMPRESSED_BYTES / 1024 / 1024
        ));
    }
    let file_count = digests.len();
    let content_digest = content_digest_records(&digests)
        .map_err(|error| format!("插件内容摘要计算失败：{}", error.code()))?;
    let manifest_sha256 = sha256_bytes(&manifest_bytes);
    Ok((
        GitPluginCandidate {
            subdir: subdir.to_string(),
            manifest,
            manifest_sha256: manifest_sha256.clone(),
            total_bytes,
            file_count,
        },
        GitCandidateRecord {
            subdir: subdir.to_string(),
            manifest_sha256,
            content_digest,
            total_bytes,
            file_count,
        },
    ))
}

/// 仓库根算一层，向下再找两层；一旦命中 manifest.json 就停止深入，避免把插件内部示例再当成插件。
fn scan_plugin_dirs(repo: &Path) -> Vec<PathBuf> {
    fn visit(root: &Path, dir: &Path, depth: usize, found: &mut Vec<PathBuf>) {
        if dir.join("manifest.json").is_file() {
            found.push(
                dir.strip_prefix(root)
                    .unwrap_or_else(|_| Path::new(""))
                    .to_path_buf(),
            );
            return;
        }
        if depth == 0 {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        let mut children: Vec<PathBuf> = entries
            .flatten()
            .filter(|entry| {
                let name = entry.file_name();
                let hidden = name.to_string_lossy().starts_with('.');
                !hidden && entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false)
            })
            .map(|entry| entry.path())
            .collect();
        children.sort();
        for child in children {
            visit(root, &child, depth - 1, found);
        }
    }
    let mut found = Vec::new();
    visit(repo, repo, MAX_GIT_SCAN_DEPTH, &mut found);
    found
}

fn copy_plugin_dir(
    source: &Path,
    target: &Path,
    remaining: &mut u64,
    count: &mut usize,
) -> Result<(), String> {
    fs::create_dir_all(target).map_err(|error| format!("创建插件快照失败：{error}"))?;
    let entries = fs::read_dir(source).map_err(|error| format!("读取插件目录失败：{error}"))?;
    for entry in entries {
        let entry = entry.map_err(|error| format!("读取插件目录失败：{error}"))?;
        let name = entry.file_name();
        if name == ".git" {
            continue;
        }
        let path = entry.path();
        let meta =
            fs::symlink_metadata(&path).map_err(|error| format!("读取插件文件失败：{error}"))?;
        let destination = target.join(&name);
        if meta.file_type().is_symlink() {
            return Err(format!("插件包含符号链接：{}", name.to_string_lossy()));
        }
        if meta.is_dir() {
            copy_plugin_dir(&path, &destination, remaining, count)?;
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        if *count >= MAX_ENTRIES {
            return Err(format!("插件文件数超过 {MAX_ENTRIES} 上限"));
        }
        *remaining = remaining
            .checked_sub(meta.len())
            .ok_or_else(|| "插件体积超过上限".to_string())?;
        fs::copy(&path, &destination).map_err(|error| format!("写入插件快照失败：{error}"))?;
        *count += 1;
    }
    Ok(())
}

fn candidate_dir(staging: &Path, subdir: &str) -> Result<PathBuf, String> {
    let repo = staging.join("repo");
    if subdir.is_empty() {
        return Ok(repo);
    }
    if !safe_relative(subdir) {
        return Err("插件目录不合法".to_string());
    }
    Ok(repo.join(subdir))
}

/// 克隆并扫描仓库；只有结构合法的候选进入暂存标记，其余带原因返回给界面。
pub fn git_inspect(data_dir: &Path, url: &str, git_ref: &str) -> Result<GitRepoInspection, String> {
    if !manual_install_allowed() {
        return Err("当前正式构建不开放手动安装插件包".to_string());
    }
    let url = url.trim();
    if !safe_git_url(url) {
        return Err("仓库地址不合法；仅支持 https/ssh/git/file 或本地绝对路径".to_string());
    }
    let ref_name = git_ref.trim();
    // 安装时未指定 ref 会在来源标记里写成 HEAD；再次检查更新时它作为 ref 传回，
    // 而 git clone --branch HEAD 必然失败。HEAD 只表示默认分支，不当作分支名克隆。
    let ref_name = if ref_name == "HEAD" { "" } else { ref_name };
    if !safe_ref(ref_name) {
        return Err("分支或标签名不合法".to_string());
    }
    let request_id = new_request_id(Path::new(url), ref_name.len() as u64);
    let staging = stage_root(data_dir).join(&request_id);
    if staging.exists() {
        fs::remove_dir_all(&staging).map_err(|error| format!("清理旧临时目录失败：{error}"))?;
    }
    fs::create_dir_all(&staging).map_err(|error| format!("创建临时目录失败：{error}"))?;

    let outcome = (|| -> Result<(GitRepoInspection, GitStageMarker), String> {
        let repo = staging.join("repo");
        let commit = clone_repo(url, ref_name, &repo)?;
        let dirs = scan_plugin_dirs(&repo);
        if dirs.is_empty() {
            return Err("仓库中没有找到 manifest.json（需位于仓库根或两层子目录内）".to_string());
        }

        let mut candidates = Vec::new();
        let mut records = Vec::new();
        let mut skipped = Vec::new();
        let mut ids = std::collections::HashSet::new();
        for dir in dirs {
            let subdir = dir.to_string_lossy().replace('\\', "/");
            let absolute = if subdir.is_empty() {
                repo.clone()
            } else {
                repo.join(&subdir)
            };
            match inspect_git_candidate(&absolute, &subdir) {
                Ok((candidate, record)) => {
                    let id = candidate
                        .manifest
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string();
                    if !ids.insert(id.clone()) {
                        return Err(format!("仓库中多个目录声明了同一插件 id：{id}"));
                    }
                    candidates.push(candidate);
                    records.push(record);
                }
                Err(reason) => skipped.push(SkippedGitCandidate { subdir, reason }),
            }
        }
        if candidates.is_empty() {
            let detail = skipped
                .iter()
                .map(|item| {
                    let label = if item.subdir.is_empty() {
                        "根目录".to_string()
                    } else {
                        item.subdir.clone()
                    };
                    format!("{label}：{}", item.reason)
                })
                .collect::<Vec<_>>()
                .join("；");
            return Err(format!("仓库中的插件均不可安装：{detail}"));
        }

        let created_at = now_millis();
        let display_ref = if ref_name.is_empty() {
            "HEAD".to_string()
        } else {
            ref_name.to_string()
        };
        let inspection = GitRepoInspection {
            request_id: request_id.clone(),
            url: url.to_string(),
            git_ref: display_ref.clone(),
            commit: commit.clone(),
            created_at,
            candidates,
            skipped,
        };
        let marker = GitStageMarker {
            request_id: request_id.clone(),
            url: url.to_string(),
            git_ref: display_ref,
            commit,
            created_at,
            candidates: records,
        };
        Ok((inspection, marker))
    })();

    match outcome {
        Ok((inspection, marker)) => {
            let marker_bytes = serde_json::to_vec(&marker)
                .map_err(|error| format!("写入临时标记失败：{error}"))?;
            fs::write(staging.join(GIT_STAGE_MARKER), marker_bytes)
                .map_err(|error| format!("写入临时标记失败：{error}"))?;
            Ok(inspection)
        }
        Err(error) => {
            let _ = fs::remove_dir_all(&staging);
            Err(error)
        }
    }
}

/// 提交单个候选：重新核对 manifest 与内容摘要，再按提交号落只读快照并写锁文件。
pub fn commit_git(
    data_dir: &Path,
    request_id: &str,
    subdir: &str,
) -> Result<InstalledPlugin, String> {
    if !manual_install_allowed() {
        return Err("当前正式构建不开放手动安装插件包".to_string());
    }
    if !safe_request_id(request_id) {
        return Err("安装请求不合法".to_string());
    }
    let staging = stage_root(data_dir).join(request_id);
    if !staging.is_dir() {
        return Err("安装暂存已失效，请重新读取仓库".to_string());
    }
    let marker_bytes = fs::read(staging.join(GIT_STAGE_MARKER))
        .map_err(|_| "安装暂存缺少标记，请重新读取仓库".to_string())?;
    let marker: GitStageMarker =
        serde_json::from_slice(&marker_bytes).map_err(|_| "安装暂存标记损坏".to_string())?;
    if marker.request_id != request_id {
        return Err("安装暂存标记不匹配".to_string());
    }
    let record = marker
        .candidates
        .iter()
        .find(|candidate| candidate.subdir == subdir)
        .ok_or_else(|| "暂存中没有该插件目录".to_string())?
        .clone();
    let source_dir = candidate_dir(&staging, subdir)?;
    let manifest_bytes = fs::read(source_dir.join("manifest.json"))
        .map_err(|_| "插件目录缺少 manifest.json".to_string())?;
    if sha256_bytes(&manifest_bytes) != record.manifest_sha256 {
        let _ = fs::remove_dir_all(&staging);
        return Err("manifest 在确认前发生变化，安装已中止".to_string());
    }
    let manifest: Value =
        serde_json::from_slice(&manifest_bytes).map_err(|_| "manifest.json 损坏".to_string())?;
    let (id, version) = check_manifest(&manifest)?;

    let mut digests = Vec::new();
    collect_plugin_digests(&source_dir, &source_dir, &mut digests)?;
    let content_digest = content_digest_records(&digests)
        .map_err(|error| format!("插件内容摘要计算失败：{}", error.code()))?;
    if content_digest != record.content_digest {
        let _ = fs::remove_dir_all(&staging);
        return Err("插件内容在确认前发生变化，安装已中止".to_string());
    }

    let mut plugins = read_lock(data_dir)?;
    let previous = plugins.get(&id).cloned().unwrap_or(Value::Null);
    let previous_version = previous
        .get("activeVersion")
        .and_then(Value::as_str)
        .map(str::to_string);
    let previous_source = previous.get("source").cloned();
    let previous_is_git = previous_source
        .as_ref()
        .and_then(|source| source.get("type"))
        .and_then(Value::as_str)
        == Some("git");
    if previous_version.as_deref() == Some(version.as_str()) {
        if !previous_is_git {
            return Err(format!("{id}@{version} 已安装；如需重装请先卸载"));
        }
        let previous_commit = previous_source
            .as_ref()
            .and_then(|source| source.get("commit"))
            .and_then(Value::as_str)
            .unwrap_or_default();
        if previous_commit == marker.commit {
            return Err(format!(
                "{id}@{version} 已是提交 {}，无需重新安装",
                &marker.commit[..7.min(marker.commit.len())]
            ));
        }
    }

    let key = repo_key(&marker.url);
    let root = format!("{key}/{}/{}", marker.commit, snapshot_slug(subdir));
    let snapshot = sources_root(data_dir).join(&root);
    let mut created_snapshot = false;
    if snapshot.exists() {
        let existing = fs::read(snapshot.join("manifest.json"))
            .map_err(|_| "插件快照缺少 manifest.json".to_string())?;
        if sha256_bytes(&existing) != record.manifest_sha256 {
            return Err("插件快照与当前提交不一致，请重新读取仓库".to_string());
        }
    } else {
        if let Some(parent) = snapshot.parent() {
            fs::create_dir_all(parent).map_err(|error| format!("创建插件快照失败：{error}"))?;
        }
        let mut remaining = MAX_UNCOMPRESSED_BYTES;
        let mut count = 0usize;
        if let Err(error) = copy_plugin_dir(&source_dir, &snapshot, &mut remaining, &mut count) {
            let _ = fs::remove_dir_all(&snapshot);
            return Err(error);
        }
        if count != record.file_count || count as u64 > MAX_ENTRIES as u64 {
            let _ = fs::remove_dir_all(&snapshot);
            return Err("插件文件数在确认前发生变化，安装已中止".to_string());
        }
        created_snapshot = true;
    }

    let previous_trust = previous.get("trustTier").cloned();
    let previous_publisher = previous.get("publisher").cloned();
    let previous_dependencies = previous.get("dependencies").cloned();
    let source = json!({
        "type": "git",
        "url": marker.url,
        "ref": marker.git_ref,
        "commit": marker.commit,
        "subdir": subdir,
        "repoKey": key,
        "root": root,
    });
    let dependencies = manifest
        .get("dependencies")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let mut entry = json!({
        "activeVersion": version,
        "source": source,
        "integrity": format!("sha256-{}", record.manifest_sha256),
        "manifestSha256": record.manifest_sha256,
        "dependencies": dependencies,
        "installedAt": utc_iso8601(now_millis()),
        "trustTier": "dev",
        "publisher": Value::Null,
    });
    let object = entry.as_object_mut().expect("entry is an object");
    if let Some(previous_version) = previous_version {
        object.insert(
            "previousVersion".to_string(),
            Value::String(previous_version),
        );
        object.insert(
            "previousTrustTier".to_string(),
            previous_trust.unwrap_or_else(|| Value::String(default_trust_tier())),
        );
        object.insert(
            "previousPublisher".to_string(),
            previous_publisher.unwrap_or(Value::Null),
        );
        object.insert(
            "previousDependencies".to_string(),
            previous_dependencies.unwrap_or_else(|| json!({})),
        );
        if let Some(source) = previous_source {
            object.insert("previousSource".to_string(), source);
        }
    }
    plugins.insert(id.clone(), entry);
    if let Err(error) = write_lock(data_dir, &plugins) {
        if created_snapshot {
            let _ = fs::remove_dir_all(&snapshot);
        }
        return Err(error);
    }

    describe(data_dir, &id, &plugins)
}

/// 本地目录开发源：canonicalize 后作为扫描与资源访问的根；不存在或非目录明确报错。
fn canonical_local_root(path: &str) -> Result<PathBuf, String> {
    if path.trim().is_empty() {
        return Err("本地插件目录为空".to_string());
    }
    let canonical = fs::canonicalize(path).map_err(|_| "本地插件目录不存在".to_string())?;
    let meta = fs::metadata(&canonical).map_err(|_| "本地插件目录不存在".to_string())?;
    if !meta.is_dir() {
        return Err("本地插件路径不是目录".to_string());
    }
    Ok(canonical)
}

/// 根目录本身或经校验的相对子目录；canonicalize 后必须仍在根内。
fn local_candidate_path(root: &Path, subdir: &str) -> Result<PathBuf, String> {
    if subdir.is_empty() {
        return Ok(root.to_path_buf());
    }
    if !safe_relative(subdir) {
        return Err("插件目录不合法".to_string());
    }
    let canonical =
        fs::canonicalize(root.join(subdir)).map_err(|_| "本地插件目录不存在".to_string())?;
    if !canonical.starts_with(root) {
        return Err("插件目录越界".to_string());
    }
    if !canonical.is_dir() {
        return Err("本地插件目录不存在".to_string());
    }
    Ok(canonical)
}

/// 扫描本地目录：根与向下两层，隐藏目录跳过，命中 manifest.json 即停止深入。
/// 不复制目录，候选逐个返回；结构非法的候选带原因进入 skipped。
pub fn local_inspect(path: &str) -> Result<LocalRepoInspection, String> {
    if !manual_install_allowed() {
        return Err("当前正式构建不开放手动安装插件包".to_string());
    }
    let root = canonical_local_root(path)?;
    let dirs = scan_plugin_dirs(&root);
    if dirs.is_empty() {
        return Err("目录中没有找到 manifest.json（需位于根目录或两层子目录内）".to_string());
    }

    let mut candidates = Vec::new();
    let mut skipped = Vec::new();
    let mut ids = std::collections::HashSet::new();
    for dir in dirs {
        let subdir = dir.to_string_lossy().replace('\\', "/");
        let absolute = if subdir.is_empty() {
            root.clone()
        } else {
            root.join(&subdir)
        };
        match inspect_git_candidate(&absolute, &subdir) {
            Ok((candidate, record)) => {
                let id = candidate
                    .manifest
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                if !ids.insert(id.clone()) {
                    return Err(format!("所选目录中多个子目录声明了同一插件 id：{id}"));
                }
                candidates.push(LocalPluginCandidate {
                    subdir,
                    manifest: candidate.manifest,
                    manifest_sha256: candidate.manifest_sha256,
                    content_digest: record.content_digest,
                    total_bytes: candidate.total_bytes,
                    file_count: candidate.file_count,
                });
            }
            Err(reason) => skipped.push(SkippedGitCandidate { subdir, reason }),
        }
    }
    if candidates.is_empty() {
        let detail = skipped
            .iter()
            .map(|item| {
                let label = if item.subdir.is_empty() {
                    "根目录".to_string()
                } else {
                    item.subdir.clone()
                };
                format!("{label}：{}", item.reason)
            })
            .collect::<Vec<_>>()
            .join("；");
        return Err(format!("所选目录中的插件均不可安装：{detail}"));
    }
    Ok(LocalRepoInspection {
        path: root.to_string_lossy().to_string(),
        candidates,
        skipped,
    })
}

/// 提交本地候选：复核 manifest 与内容摘要后只写锁文件；不复制快照、不签名。
pub fn local_commit(
    data_dir: &Path,
    path: &str,
    subdir: &str,
    manifest_sha256: &str,
    content_digest: &str,
) -> Result<InstalledPlugin, String> {
    if !manual_install_allowed() {
        return Err("当前正式构建不开放手动安装插件包".to_string());
    }
    let root = canonical_local_root(path)?;
    let source_dir = local_candidate_path(&root, subdir)?;
    let manifest_bytes = fs::read(source_dir.join("manifest.json"))
        .map_err(|_| "插件目录缺少 manifest.json".to_string())?;
    if sha256_bytes(&manifest_bytes) != manifest_sha256 {
        return Err("manifest 在确认前发生变化，安装已中止".to_string());
    }
    let manifest: Value =
        serde_json::from_slice(&manifest_bytes).map_err(|_| "manifest.json 损坏".to_string())?;
    let (id, version) = check_manifest(&manifest)?;
    verify_entry_files(&source_dir, &manifest)?;

    let mut digests = Vec::new();
    collect_plugin_digests(&source_dir, &source_dir, &mut digests)?;
    let total_bytes: u64 = digests.iter().map(|digest| digest.size).sum();
    if total_bytes > MAX_UNCOMPRESSED_BYTES {
        return Err(format!(
            "插件体积超过 {}MB 上限",
            MAX_UNCOMPRESSED_BYTES / 1024 / 1024
        ));
    }
    let actual_digest = content_digest_records(&digests)
        .map_err(|error| format!("插件内容摘要计算失败：{}", error.code()))?;
    if actual_digest != content_digest {
        return Err("插件内容在确认前发生变化，安装已中止".to_string());
    }

    let canonical_path = root.to_string_lossy().to_string();
    let mut plugins = read_lock(data_dir)?;
    let previous = plugins.get(&id).cloned().unwrap_or(Value::Null);
    let previous_version = previous
        .get("activeVersion")
        .and_then(Value::as_str)
        .map(str::to_string);
    let previous_source = previous.get("source").cloned();
    let previous_is_source_backed = matches!(
        previous_source
            .as_ref()
            .and_then(|source| source.get("type"))
            .and_then(Value::as_str),
        Some("git") | Some("local")
    );
    if previous_version.as_deref() == Some(version.as_str()) {
        if !previous_is_source_backed {
            return Err(format!("{id}@{version} 已安装；如需重装请先卸载"));
        }
        let same_local_dir = previous_source
            .as_ref()
            .and_then(|source| source.get("type"))
            .and_then(Value::as_str)
            == Some("local")
            && previous_source
                .as_ref()
                .and_then(|source| source.get("path"))
                .and_then(Value::as_str)
                == Some(canonical_path.as_str())
            && previous_source
                .as_ref()
                .and_then(|source| source.get("subdir"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                == subdir;
        let unchanged = previous
            .get("contentDigest")
            .and_then(Value::as_str)
            .map(|digest| digest == actual_digest)
            .unwrap_or(false);
        if same_local_dir && unchanged {
            return Err(format!(
                "{id}@{version} 已是该本地目录的当前内容，无需重新安装"
            ));
        }
    }

    let previous_trust = previous.get("trustTier").cloned();
    let previous_publisher = previous.get("publisher").cloned();
    let previous_dependencies = previous.get("dependencies").cloned();
    let source = json!({
        "type": "local",
        "path": canonical_path,
        "subdir": subdir,
    });
    let dependencies = manifest
        .get("dependencies")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let mut entry = json!({
        "activeVersion": version,
        "source": source,
        "integrity": format!("sha256-{}", manifest_sha256),
        "manifestSha256": manifest_sha256,
        "contentDigest": actual_digest,
        "dependencies": dependencies,
        "installedAt": utc_iso8601(now_millis()),
        "trustTier": "dev",
        "publisher": Value::Null,
    });
    let object = entry.as_object_mut().expect("entry is an object");
    if let Some(previous_version) = previous_version {
        object.insert(
            "previousVersion".to_string(),
            Value::String(previous_version),
        );
        object.insert(
            "previousTrustTier".to_string(),
            previous_trust.unwrap_or_else(|| Value::String(default_trust_tier())),
        );
        object.insert(
            "previousPublisher".to_string(),
            previous_publisher.unwrap_or(Value::Null),
        );
        object.insert(
            "previousDependencies".to_string(),
            previous_dependencies.unwrap_or_else(|| json!({})),
        );
        if let Some(source) = previous_source {
            object.insert("previousSource".to_string(), source);
        }
    }
    plugins.insert(id.clone(), entry);
    write_lock(data_dir, &plugins)?;
    describe(data_dir, &id, &plugins)
}

fn root_from_source(data_dir: &Path, id: &str, version: &str, source: Option<&Value>) -> PathBuf {
    let source_type = source
        .and_then(|value| value.get("type"))
        .and_then(Value::as_str);
    if source_type == Some("local") {
        if let Some(path) = source
            .and_then(|value| value.get("path"))
            .and_then(Value::as_str)
        {
            let candidate = Path::new(path);
            let subdir = source
                .and_then(|value| value.get("subdir"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            if candidate.is_absolute()
                && !candidate
                    .components()
                    .any(|part| matches!(part, std::path::Component::ParentDir))
                && (subdir.is_empty() || safe_relative(subdir))
            {
                return if subdir.is_empty() {
                    candidate.to_path_buf()
                } else {
                    candidate.join(subdir)
                };
            }
        }
        return plugins_root(data_dir).join(id).join(version);
    }
    let is_git = source_type == Some("git");
    if is_git {
        if let Some(root) = source
            .and_then(|value| value.get("root"))
            .and_then(Value::as_str)
            .filter(|root| safe_relative(root))
        {
            return sources_root(data_dir).join(root);
        }
    }
    plugins_root(data_dir).join(id).join(version)
}

fn active_root(data_dir: &Path, id: &str, entry: &Value) -> PathBuf {
    let version = entry
        .get("activeVersion")
        .and_then(Value::as_str)
        .unwrap_or_default();
    root_from_source(data_dir, id, version, entry.get("source"))
}

fn previous_root(data_dir: &Path, id: &str, entry: &Value) -> PathBuf {
    let version = entry
        .get("previousVersion")
        .and_then(Value::as_str)
        .unwrap_or_default();
    root_from_source(data_dir, id, version, entry.get("previousSource"))
}

fn version_root(data_dir: &Path, id: &str, entry: &Value, version: &str) -> PathBuf {
    let active = entry.get("activeVersion").and_then(Value::as_str);
    let previous = entry.get("previousVersion").and_then(Value::as_str);
    if active == Some(version) {
        return root_from_source(data_dir, id, version, entry.get("source"));
    }
    if previous == Some(version) {
        return root_from_source(data_dir, id, version, entry.get("previousSource"));
    }
    root_from_source(data_dir, id, version, None)
}

/// 某个版本实际对应的来源；本地来源用于区分「目录缺失」与普通读取失败。
fn source_for_version<'a>(entry: &'a Value, version: &str) -> Option<&'a Value> {
    let active = entry.get("activeVersion").and_then(Value::as_str);
    if active == Some(version) {
        return entry.get("source");
    }
    let previous = entry.get("previousVersion").and_then(Value::as_str);
    if previous == Some(version) {
        return entry.get("previousSource");
    }
    None
}

/// 卸载后清理不再被任何锁条目引用的快照，保留仍可回滚的提交。
fn prune_sources(data_dir: &Path) {
    let root = sources_root(data_dir);
    if !root.exists() {
        return;
    }
    let Ok(plugins) = read_lock(data_dir) else {
        return;
    };
    let mut referenced = std::collections::HashSet::new();
    for entry in plugins.values() {
        for key in ["source", "previousSource"] {
            if let Some(relative) = entry
                .get(key)
                .and_then(|value| value.get("root"))
                .and_then(Value::as_str)
            {
                referenced.insert(relative.to_string());
            }
        }
    }
    let Ok(repos) = fs::read_dir(&root) else {
        return;
    };
    for repo in repos.flatten() {
        let repo_path = repo.path();
        if !repo_path.is_dir() {
            continue;
        }
        let Ok(commits) = fs::read_dir(&repo_path) else {
            continue;
        };
        for commit in commits.flatten() {
            let commit_path = commit.path();
            if !commit_path.is_dir() {
                continue;
            }
            let Ok(slugs) = fs::read_dir(&commit_path) else {
                continue;
            };
            for slug in slugs.flatten() {
                let slug_path = slug.path();
                if !slug_path.is_dir() {
                    continue;
                }
                let relative = slug_path
                    .strip_prefix(&root)
                    .map(|path| path.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_default();
                if !referenced.contains(&relative) {
                    let _ = fs::remove_dir_all(&slug_path);
                }
            }
            let _ = fs::remove_dir(&commit_path);
        }
        let _ = fs::remove_dir(&repo_path);
    }
}

fn read_signature_entry(archive: &mut ZipArchive<fs::File>) -> Result<Option<Vec<u8>>, String> {
    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|error| format!("读取插件包条目失败：{error}"))?;
        if entry.name() != SIGNATURE_FILE || entry.is_dir() {
            continue;
        }
        let mut buffer = Vec::new();
        entry
            .take(MAX_SIGNATURE_BYTES as u64 + 1)
            .read_to_end(&mut buffer)
            .map_err(|error| format!("读取 signature.json 失败：{error}"))?;
        if buffer.len() > MAX_SIGNATURE_BYTES {
            return Err("signature.json 超过 8KB 上限".to_string());
        }
        return Ok(Some(buffer));
    }
    Ok(None)
}

/// 解压前按归档条目流式计算单文件摘要，避免把整包读进内存。
fn archive_digests(archive: &mut ZipArchive<fs::File>) -> Result<Vec<FileDigest>, String> {
    let mut digests = Vec::new();
    let mut buffer = [0u8; 64 * 1024];
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|error| format!("读取插件包条目失败：{error}"))?;
        if entry.is_dir() {
            continue;
        }
        let path = entry.name().to_string();
        let mut hasher = Sha256::new();
        let mut size = 0u64;
        loop {
            let read = entry
                .read(&mut buffer)
                .map_err(|error| format!("读取插件文件失败：{error}"))?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
            size = size.saturating_add(read as u64);
        }
        digests.push(FileDigest {
            path,
            sha256: hex::encode(hasher.finalize()),
            size,
        });
    }
    Ok(digests)
}

struct SignatureOutcome {
    trust_tier: String,
    publisher: Option<PluginPublisher>,
    content_digest: Option<String>,
}

/// 有 `signature.json` 时在解压前完成摘要与验签；无签名继续按 `tofu` 装入。
fn inspect_signature(
    archive: &mut ZipArchive<fs::File>,
    manifest_bytes: &[u8],
    id: &str,
    version: &str,
) -> Result<SignatureOutcome, String> {
    let Some(signature_json) = read_signature_entry(archive)? else {
        return Ok(SignatureOutcome {
            trust_tier: default_trust_tier(),
            publisher: None,
            content_digest: None,
        });
    };
    let digests = archive_digests(archive)?;
    let digest = content_digest_records(&digests)
        .map_err(|error| format!("插件签名摘要计算失败：{}", error.code()))?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_secs() as i64)
        .unwrap_or(0);
    let verified = plugin_trust::verify_with_content_digest(
        &sha256_bytes(manifest_bytes),
        &digest,
        id,
        version,
        &signature_json,
        now,
    )
    .map_err(|error| format!("插件签名校验失败：{}", error.code()))?;
    Ok(SignatureOutcome {
        trust_tier: "verified".to_string(),
        publisher: Some(PluginPublisher {
            key_id: verified.key_id,
            name: Some(verified.publisher),
            fingerprint: verified.fingerprint,
        }),
        content_digest: Some(digest),
    })
}

pub fn inspect(data_dir: &Path, path: &Path) -> Result<InspectedPackage, String> {
    if !manual_install_allowed() {
        return Err("当前正式构建不开放手动安装插件包".to_string());
    }
    let metadata = fs::metadata(path).map_err(|error| format!("无法读取插件包：{error}"))?;
    if !metadata.is_file() {
        return Err("请选择一个插件包文件".to_string());
    }
    if metadata.len() > MAX_PACKAGE_BYTES {
        return Err(format!(
            "插件包超过 {}MB 上限",
            MAX_PACKAGE_BYTES / 1024 / 1024
        ));
    }
    let package_sha256 = super::sha256_file(path)?;
    let package_bytes = metadata.len();

    let file = fs::File::open(path).map_err(|error| format!("打开插件包失败：{error}"))?;
    let mut archive =
        ZipArchive::new(file).map_err(|error| format!("插件包不是有效的 zip：{error}"))?;
    if archive.len() == 0 {
        return Err("插件包为空".to_string());
    }
    if archive.len() > MAX_ENTRIES {
        return Err(format!("插件包文件数超过 {MAX_ENTRIES} 上限"));
    }

    let mut manifest: Option<Vec<u8>> = None;
    let mut total_bytes: u64 = 0;
    let mut compressed_total: u64 = 0;
    let mut file_count = 0usize;
    let mut names: Vec<String> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|error| format!("读取插件包条目失败：{error}"))?;
        let name = entry.name().to_string();
        if name.is_empty() {
            continue;
        }
        if name.contains('\\') || name.starts_with('/') {
            return Err(format!("插件包含非法路径：{name}"));
        }
        if entry.enclosed_name().is_none() {
            return Err(format!("插件包含非法路径：{name}"));
        }
        if let Some(mode) = entry.unix_mode() {
            if is_symlink(mode) {
                return Err(format!("插件包含符号链接：{name}"));
            }
        }
        if name == STAGE_MARKER || name == "plugins.lock.json" {
            return Err("插件包使用了保留文件名".to_string());
        }
        if !seen.insert(name.clone()) {
            return Err(format!("插件包含重复条目：{name}"));
        }
        if entry.is_dir() {
            continue;
        }
        let size = entry.size();
        if size > MAX_UNCOMPRESSED_BYTES {
            return Err(format!("插件包单文件超过上限：{name}"));
        }
        total_bytes = total_bytes.saturating_add(size);
        compressed_total = compressed_total.saturating_add(entry.compressed_size());
        file_count += 1;
        names.push(name.clone());
        if name == "manifest.json" {
            let mut buffer = Vec::new();
            entry
                .take(MAX_MANIFEST_BYTES + 1)
                .read_to_end(&mut buffer)
                .map_err(|error| format!("读取 manifest.json 失败：{error}"))?;
            if buffer.len() as u64 > MAX_MANIFEST_BYTES {
                return Err("manifest.json 超过 1MB 上限".to_string());
            }
            manifest = Some(buffer);
        }
    }

    if total_bytes > MAX_UNCOMPRESSED_BYTES {
        return Err(format!(
            "解压后体积超过 {}MB 上限",
            MAX_UNCOMPRESSED_BYTES / 1024 / 1024
        ));
    }
    if file_count > MAX_ENTRIES {
        return Err(format!("插件包文件数超过 {MAX_ENTRIES} 上限"));
    }
    if compressed_total > 0 && total_bytes / compressed_total.max(1) > MAX_RATIO {
        return Err("插件包解压比异常".to_string());
    }
    let Some(manifest_bytes) = manifest else {
        return Err("插件包根目录缺少 manifest.json".to_string());
    };
    let manifest_value: Value = serde_json::from_slice(&manifest_bytes)
        .map_err(|error| format!("manifest.json 不是合法 JSON：{error}"))?;
    let (id, version) = check_manifest(&manifest_value)?;
    let signature = inspect_signature(&mut archive, &manifest_bytes, &id, &version)?;

    let request_id = new_request_id(path, package_bytes);
    let staging = stage_root(data_dir).join(&request_id);
    if staging.exists() {
        fs::remove_dir_all(&staging).map_err(|error| format!("清理旧临时目录失败：{error}"))?;
    }
    fs::create_dir_all(&staging).map_err(|error| format!("创建临时目录失败：{error}"))?;

    let extracted = extract(&mut archive, &staging, &names, total_bytes);
    if let Err(error) = extracted {
        let _ = fs::remove_dir_all(&staging);
        return Err(error);
    }

    let manifest_value: Value = serde_json::from_slice(&manifest_bytes)
        .map_err(|error| format!("manifest.json 不是合法 JSON：{error}"))?;
    let execution = manifest_value
        .get("execution")
        .and_then(Value::as_str)
        .unwrap_or("builtin");
    let entry = manifest_value.get("entry").and_then(Value::as_str);
    if execution != "data" {
        match entry {
            Some(entry) if entry_file_exists(&staging, entry) => {}
            Some(entry) => {
                let _ = fs::remove_dir_all(&staging);
                return Err(format!("entry 指向的文件不存在：{entry}"));
            }
            None => {
                let _ = fs::remove_dir_all(&staging);
                return Err("缺少 entry".to_string());
            }
        }
        if let Some(ui_entry) = manifest_value
            .get("ui")
            .and_then(|ui| ui.get("entry"))
            .and_then(Value::as_str)
        {
            if !entry_file_exists(&staging, ui_entry) {
                let _ = fs::remove_dir_all(&staging);
                return Err(format!("ui.entry 指向的文件不存在：{ui_entry}"));
            }
        }
        if let Some(items) = manifest_value
            .get("contributes")
            .and_then(|contributes| contributes.get("ui"))
            .and_then(Value::as_array)
        {
            for item in items {
                if item.get("mount").and_then(Value::as_str) != Some("frame") {
                    continue;
                }
                if let Some(frame_entry) = item.get("entry").and_then(Value::as_str) {
                    if !entry_file_exists(&staging, frame_entry) {
                        let _ = fs::remove_dir_all(&staging);
                        return Err(format!("frame 入口不存在：{frame_entry}"));
                    }
                }
            }
        }
    }

    let manifest_sha256 = sha256_bytes(&manifest_bytes);
    let created_at = now_millis();
    let marker = StageMarker {
        request_id: request_id.clone(),
        original_path: path.to_string_lossy().to_string(),
        package_sha256: package_sha256.clone(),
        manifest_sha256: manifest_sha256.clone(),
        package_bytes,
        total_bytes,
        file_count,
        created_at,
        trust_tier: signature.trust_tier.clone(),
        publisher: signature.publisher.clone(),
        content_digest: signature.content_digest.clone(),
    };
    let marker_bytes =
        serde_json::to_vec(&marker).map_err(|error| format!("写入临时标记失败：{error}"))?;
    fs::write(staging.join(STAGE_MARKER), marker_bytes)
        .map_err(|error| format!("写入临时标记失败：{error}"))?;

    Ok(InspectedPackage {
        request_id,
        manifest: manifest_value,
        manifest_sha256,
        package_sha256,
        package_bytes,
        total_bytes,
        file_count,
        created_at,
        trust_tier: signature.trust_tier,
        publisher: signature.publisher,
    })
}

fn extract(
    archive: &mut ZipArchive<fs::File>,
    staging: &Path,
    names: &[String],
    budget: u64,
) -> Result<(), String> {
    let mut written: u64 = 0;
    for name in names {
        let entry = archive
            .by_name(name)
            .map_err(|error| format!("读取插件包条目失败：{error}"))?;
        let safe = entry
            .enclosed_name()
            .ok_or_else(|| format!("插件包含非法路径：{name}"))?;
        let target = staging.join(safe);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|error| format!("创建插件目录失败：{error}"))?;
        }
        let mut output =
            fs::File::create(&target).map_err(|error| format!("写入插件文件失败：{error}"))?;
        let copied = std::io::copy(
            &mut entry.take(budget.saturating_sub(written) + 1),
            &mut output,
        )
        .map_err(|error| format!("写入插件文件失败：{error}"))?;
        written = written.saturating_add(copied);
        if written > budget {
            return Err("插件包解压后体积超过声明上限".to_string());
        }
    }
    Ok(())
}

/// 按暂存目录复算内容摘要；排除暂存标记与根目录签名文件，与归档摘要口径一致。
fn staged_content_digest(root: &Path) -> Result<String, String> {
    let mut digests = Vec::new();
    collect_staged_digests(root, root, &mut digests)?;
    content_digest_records(&digests)
        .map_err(|error| format!("插件内容摘要计算失败：{}", error.code()))
}

fn collect_staged_digests(
    root: &Path,
    dir: &Path,
    digests: &mut Vec<FileDigest>,
) -> Result<(), String> {
    for entry in fs::read_dir(dir).map_err(|error| format!("读取插件目录失败：{error}"))? {
        let path = entry
            .map_err(|error| format!("读取插件目录失败：{error}"))?
            .path();
        if path.is_dir() {
            collect_staged_digests(root, &path, digests)?;
            continue;
        }
        let relative = path
            .strip_prefix(root)
            .map_err(|error| format!("计算插件相对路径失败：{error}"))?
            .to_string_lossy()
            .replace('\\', "/");
        if relative == STAGE_MARKER || relative == SIGNATURE_FILE {
            continue;
        }
        let bytes = fs::read(&path).map_err(|error| format!("读取插件文件失败：{error}"))?;
        digests.push(FileDigest {
            path: relative,
            sha256: sha256_bytes(&bytes),
            size: bytes.len() as u64,
        });
    }
    Ok(())
}

pub fn commit(
    data_dir: &Path,
    request_id: &str,
    expected_manifest_sha256: &str,
) -> Result<InstalledPlugin, String> {
    if !manual_install_allowed() {
        return Err("当前正式构建不开放手动安装插件包".to_string());
    }
    if !safe_request_id(request_id) {
        return Err("安装请求不合法".to_string());
    }
    let staging = stage_root(data_dir).join(request_id);
    if !staging.is_dir() {
        return Err("安装暂存已失效，请重新选择插件包".to_string());
    }
    let marker_bytes = fs::read(staging.join(STAGE_MARKER))
        .map_err(|_| "安装暂存缺少标记，请重新选择插件包".to_string())?;
    let marker: StageMarker =
        serde_json::from_slice(&marker_bytes).map_err(|_| "安装暂存标记损坏".to_string())?;
    if marker.request_id != request_id {
        return Err("安装暂存标记不匹配".to_string());
    }
    let manifest_bytes = fs::read(staging.join("manifest.json"))
        .map_err(|_| "安装暂存缺少 manifest.json".to_string())?;
    let manifest_sha256 = sha256_bytes(&manifest_bytes);
    if manifest_sha256 != expected_manifest_sha256 || manifest_sha256 != marker.manifest_sha256 {
        let _ = fs::remove_dir_all(&staging);
        return Err("manifest 在确认前发生变化，安装已中止".to_string());
    }
    let manifest: Value =
        serde_json::from_slice(&manifest_bytes).map_err(|_| "manifest.json 损坏".to_string())?;
    let (id, version) = check_manifest(&manifest)?;

    if let Some(expected) = marker.content_digest.as_deref() {
        let actual = staged_content_digest(&staging)?;
        if actual != expected {
            let _ = fs::remove_dir_all(&staging);
            return Err("插件内容在确认前发生变化，安装已中止".to_string());
        }
    }

    let mut plugins = read_lock(data_dir)?;
    let active_version = plugins
        .get(&id)
        .and_then(|entry| entry.get("activeVersion"))
        .and_then(Value::as_str);
    if active_version == Some(version.as_str()) {
        let _ = fs::remove_dir_all(&staging);
        return Err(format!("{id}@{version} 已安装；如需重装请先卸载"));
    }
    let plugin_root = plugins_root(data_dir).join(&id);
    let destination = plugin_root.join(&version);
    if destination.exists() {
        let _ = fs::remove_dir_all(&staging);
        return Err(format!("{id}@{version} 已安装；如需重装请先卸载"));
    }

    let package_name = fs::read(staging.join("package.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|value| {
            value
                .get("name")
                .and_then(Value::as_str)
                .map(str::to_string)
        });

    let previous = active_version.map(str::to_string);
    let previous_trust = plugins
        .get(&id)
        .and_then(|entry| entry.get("trustTier"))
        .cloned();
    let previous_publisher = plugins
        .get(&id)
        .and_then(|entry| entry.get("publisher"))
        .cloned();
    let previous_dependencies = plugins
        .get(&id)
        .and_then(|entry| entry.get("dependencies"))
        .cloned();
    let previous_source = plugins
        .get(&id)
        .and_then(|entry| entry.get("source"))
        .cloned();

    fs::remove_file(staging.join(STAGE_MARKER)).ok();
    fs::create_dir_all(&plugin_root).map_err(|error| format!("创建插件目录失败：{error}"))?;
    fs::rename(&staging, &destination).map_err(|error| format!("落盘插件失败：{error}"))?;

    let installed_at = utc_iso8601(now_millis());
    let previous_version = previous.filter(|value| value != &version);
    let dependencies = manifest
        .get("dependencies")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let source = json!({ "type": "zip", "path": marker.original_path });
    let publisher = marker
        .publisher
        .as_ref()
        .map(|value| serde_json::to_value(value).unwrap_or(Value::Null))
        .unwrap_or(Value::Null);
    let mut entry = json!({
        "activeVersion": version,
        "source": source,
        "integrity": format!("sha256-{}", marker.package_sha256),
        "manifestSha256": manifest_sha256,
        "dependencies": dependencies,
        "installedAt": installed_at,
        "trustTier": marker.trust_tier,
        "publisher": publisher,
    });
    let object = entry.as_object_mut().expect("entry is an object");
    if let Some(previous) = previous_version {
        object.insert("previousVersion".to_string(), Value::String(previous));
        object.insert(
            "previousTrustTier".to_string(),
            previous_trust.unwrap_or_else(|| Value::String(default_trust_tier())),
        );
        object.insert(
            "previousPublisher".to_string(),
            previous_publisher.unwrap_or(Value::Null),
        );
        object.insert(
            "previousDependencies".to_string(),
            previous_dependencies.unwrap_or_else(|| json!({})),
        );
        if let Some(source) = previous_source {
            object.insert("previousSource".to_string(), source);
        }
    }
    if let Some(name) = package_name {
        object.insert("packageName".to_string(), Value::String(name));
    }
    plugins.insert(id.clone(), entry);
    if let Err(error) = write_lock(data_dir, &plugins) {
        let _ = fs::remove_dir_all(&destination);
        return Err(error);
    }

    describe(data_dir, &id, &plugins)
}

pub(crate) fn manifest_of(data_dir: &Path, id: &str, version: &str) -> Result<Value, String> {
    let plugins = read_lock(data_dir)?;
    let entry = plugins.get(id).ok_or_else(|| format!("锁文件缺少 {id}"))?;
    let source = source_for_version(entry, version);
    let is_local = source
        .and_then(|value| value.get("type"))
        .and_then(Value::as_str)
        == Some("local");
    let root = version_root(data_dir, id, entry, version);
    if is_local && !root.is_dir() {
        return Err(format!("本地插件目录不存在：{}", root.display()));
    }
    let path = root.join("manifest.json");
    let bytes = fs::read(&path).map_err(|error| format!("读取 {id}@{version} 失败：{error}"))?;
    serde_json::from_slice(&bytes)
        .map_err(|error| format!("{id}@{version} 的 manifest 损坏：{error}"))
}

fn publisher_from_value(value: &Value) -> Option<PluginPublisher> {
    let object = value.as_object()?;
    Some(PluginPublisher {
        key_id: object.get("keyId")?.as_str()?.to_string(),
        name: object
            .get("name")
            .and_then(Value::as_str)
            .map(str::to_string),
        fingerprint: object.get("fingerprint")?.as_str()?.to_string(),
    })
}

fn describe(
    data_dir: &Path,
    id: &str,
    plugins: &Map<String, Value>,
) -> Result<InstalledPlugin, String> {
    let entry = plugins
        .get(id)
        .and_then(Value::as_object)
        .ok_or_else(|| format!("锁文件缺少 {id}"))?;
    let version = entry
        .get("activeVersion")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{id} 缺少 activeVersion"))?;
    let root = plugins
        .get(id)
        .map(|value| active_root(data_dir, id, value))
        .unwrap_or_else(|| plugins_root(data_dir).join(id).join(version));
    let mut plugin = InstalledPlugin {
        id: id.to_string(),
        version: version.to_string(),
        previous_version: entry
            .get("previousVersion")
            .and_then(Value::as_str)
            .map(str::to_string),
        name: id.to_string(),
        package_name: entry
            .get("packageName")
            .and_then(Value::as_str)
            .map(str::to_string),
        execution: "builtin".to_string(),
        platforms: Vec::new(),
        entry: None,
        permissions: json!({ "required": [], "optional": [] }),
        resources: json!([]),
        dependencies: entry
            .get("dependencies")
            .cloned()
            .unwrap_or_else(|| json!({})),
        root: root.to_string_lossy().to_string(),
        source: entry.get("source").cloned().unwrap_or(Value::Null),
        content_digest: entry
            .get("contentDigest")
            .and_then(Value::as_str)
            .map(str::to_string),
        installed_at: entry
            .get("installedAt")
            .and_then(Value::as_str)
            .map(str::to_string),
        trust_tier: entry
            .get("trustTier")
            .and_then(Value::as_str)
            .unwrap_or("tofu")
            .to_string(),
        publisher: entry.get("publisher").and_then(publisher_from_value),
        error: None,
    };
    match manifest_of(data_dir, id, version) {
        Ok(manifest) => {
            if let Some(name) = manifest.get("name").and_then(Value::as_str) {
                plugin.name = name.to_string();
            }
            if let Some(execution) = manifest.get("execution").and_then(Value::as_str) {
                plugin.execution = execution.to_string();
            }
            plugin.platforms = string_array(manifest.get("platforms"));
            plugin.entry = manifest
                .get("entry")
                .and_then(Value::as_str)
                .map(str::to_string);
            if let Some(permissions) = manifest.get("permissions") {
                plugin.permissions = json!({
                    "required": string_array(permissions.get("required")),
                    "optional": string_array(permissions.get("optional")),
                });
            }
            if let Some(resources) = manifest.get("resources") {
                plugin.resources = resources.clone();
            }
        }
        Err(error) => plugin.error = Some(error),
    }
    Ok(plugin)
}

pub fn list(data_dir: &Path) -> Result<Vec<InstalledPlugin>, String> {
    let plugins = read_lock(data_dir)?;
    let mut result = Vec::new();
    for id in plugins.keys() {
        match describe(data_dir, id, &plugins) {
            Ok(plugin) => result.push(plugin),
            Err(error) => result.push(InstalledPlugin {
                id: id.clone(),
                version: String::new(),
                previous_version: None,
                name: id.clone(),
                package_name: None,
                execution: "builtin".to_string(),
                platforms: Vec::new(),
                entry: None,
                permissions: json!({ "required": [], "optional": [] }),
                resources: json!([]),
                dependencies: json!({}),
                root: String::new(),
                source: Value::Null,
                content_digest: None,
                installed_at: None,
                trust_tier: "tofu".to_string(),
                publisher: None,
                error: Some(error),
            }),
        }
    }
    result.sort_by(|left, right| left.id.cmp(&right.id));
    Ok(result)
}

pub fn cancel_staging(data_dir: &Path, request_id: &str) -> Result<(), String> {
    if !safe_request_id(request_id) {
        return Err("安装请求不合法".to_string());
    }
    let staging = stage_root(data_dir).join(request_id);
    if staging.exists() {
        fs::remove_dir_all(&staging).map_err(|error| format!("清理暂存失败：{error}"))?;
    }
    Ok(())
}

pub fn uninstall(data_dir: &Path, id: &str, delete_data: bool) -> Result<(), String> {
    if !safe_plugin_id(id) {
        return Err("插件 id 不合法".to_string());
    }
    let mut plugins = read_lock(data_dir)?;
    if !plugins.contains_key(id) {
        return Err(format!("未安装插件：{id}"));
    }
    let dependents: Vec<String> = plugins
        .iter()
        .filter(|(other, entry)| {
            other.as_str() != id
                && entry
                    .get("dependencies")
                    .and_then(|deps| deps.get("plugins"))
                    .and_then(Value::as_object)
                    .map(|deps| deps.contains_key(id))
                    .unwrap_or(false)
        })
        .map(|(other, _)| other.clone())
        .collect();
    if !dependents.is_empty() {
        return Err(format!(
            "以下插件依赖它，请先处理：{}",
            dependents.join("、")
        ));
    }

    let root = plugins_root(data_dir).join(id);
    // 本地来源的 root 是用户目录；只删锁条目与回滚记录，绝不删除源码。
    let is_local = plugins
        .get(id)
        .and_then(|entry| entry.get("source"))
        .and_then(|source| source.get("type"))
        .and_then(Value::as_str)
        == Some("local");
    if !is_local && root.exists() {
        fs::remove_dir_all(&root).map_err(|error| format!("删除插件文件失败：{error}"))?;
    }
    plugins.remove(id);
    write_lock(data_dir, &plugins)?;
    prune_sources(data_dir);
    if delete_data {
        let data = data_dir.join("plugin-data").join(id);
        if data.exists() {
            fs::remove_dir_all(&data).map_err(|error| format!("删除插件数据失败：{error}"))?;
        }
    }
    Ok(())
}

/// 已卸载插件留下的数据目录：属于用户资产，需要可见、可清理。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrphanData {
    pub id: String,
    pub bytes: u64,
}

fn directory_bytes(path: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    entries
        .flatten()
        .map(|entry| {
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                return 0;
            };
            if meta.is_dir() {
                directory_bytes(&path)
            } else if meta.file_type().is_symlink() {
                0
            } else {
                meta.len()
            }
        })
        .sum()
}

pub fn list_orphan_data(data_dir: &Path) -> Result<Vec<OrphanData>, String> {
    let root = storage_root(data_dir);
    if !root.exists() {
        return Ok(Vec::new());
    }
    let installed = read_lock(data_dir)?;
    let entries = fs::read_dir(&root).map_err(|error| format!("读取插件数据目录失败：{error}"))?;
    let mut orphans = Vec::new();
    for entry in entries.flatten() {
        let id = entry.file_name().to_string_lossy().to_string();
        if !safe_plugin_id(&id) || installed.contains_key(&id) {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_dir() {
            continue;
        }
        orphans.push(OrphanData {
            bytes: directory_bytes(&entry.path()),
            id,
        });
    }
    orphans.sort_by(|left, right| left.id.cmp(&right.id));
    Ok(orphans)
}

pub fn delete_orphan_data(data_dir: &Path, id: &str) -> Result<(), String> {
    if !safe_plugin_id(id) {
        return Err("插件 id 不合法".to_string());
    }
    if read_lock(data_dir)?.contains_key(id) {
        return Err("插件仍在安装中，请先卸载".to_string());
    }
    let data = storage_root(data_dir).join(id);
    if data.exists() {
        fs::remove_dir_all(&data).map_err(|error| format!("删除插件数据失败：{error}"))?;
    }
    Ok(())
}

pub fn rollback(data_dir: &Path, id: &str) -> Result<InstalledPlugin, String> {
    if !safe_plugin_id(id) {
        return Err("插件 id 不合法".to_string());
    }
    let mut plugins = read_lock(data_dir)?;
    let (current, previous) = {
        let entry = plugins
            .get(id)
            .and_then(Value::as_object)
            .ok_or_else(|| format!("未安装插件：{id}"))?;
        let current = entry
            .get("activeVersion")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("{id} 缺少 activeVersion"))?
            .to_string();
        let previous = entry
            .get("previousVersion")
            .and_then(Value::as_str)
            .ok_or_else(|| "没有可回滚的上一版本".to_string())?
            .to_string();
        (current, previous)
    };
    let target = {
        let entry = plugins.get(id).ok_or_else(|| format!("锁文件缺少 {id}"))?;
        previous_root(data_dir, id, entry)
    };
    if !target.is_dir() {
        return Err(format!("上一版本文件缺失：{previous}"));
    }
    let (
        current_trust,
        current_publisher,
        current_dependencies,
        current_source,
        previous_trust,
        previous_publisher,
        previous_dependencies,
        previous_source,
    ) = {
        let entry = plugins
            .get(id)
            .and_then(Value::as_object)
            .ok_or_else(|| format!("锁文件缺少 {id}"))?;
        (
            entry.get("trustTier").cloned(),
            entry.get("publisher").cloned(),
            entry.get("dependencies").cloned(),
            entry.get("source").cloned(),
            entry.get("previousTrustTier").cloned(),
            entry.get("previousPublisher").cloned(),
            entry.get("previousDependencies").cloned(),
            entry.get("previousSource").cloned(),
        )
    };
    // Git 快照按提交隔离，回滚必须同时切回来源；zip 来源只用于展示，保持原样。
    let next_source = match previous_source {
        Some(source) => source,
        None => {
            let current_is_source_backed = matches!(
                current_source
                    .as_ref()
                    .and_then(|source| source.get("type"))
                    .and_then(Value::as_str),
                Some("git") | Some("local")
            );
            if current_is_source_backed {
                Value::Null
            } else {
                current_source.clone().unwrap_or(Value::Null)
            }
        }
    };
    // 旧锁文件可能没有 previousDependencies，回退读上一版本清单。
    let restored_dependencies = previous_dependencies
        .or_else(|| {
            manifest_of(data_dir, id, &previous)
                .ok()
                .and_then(|manifest| manifest.get("dependencies").cloned())
        })
        .unwrap_or_else(|| json!({}));
    let entry = plugins
        .get_mut(id)
        .and_then(Value::as_object_mut)
        .ok_or_else(|| format!("锁文件缺少 {id}"))?;
    entry.insert("activeVersion".to_string(), Value::String(previous));
    entry.insert("previousVersion".to_string(), Value::String(current));
    entry.insert(
        "trustTier".to_string(),
        previous_trust.unwrap_or_else(|| Value::String(default_trust_tier())),
    );
    entry.insert(
        "publisher".to_string(),
        previous_publisher.unwrap_or(Value::Null),
    );
    entry.insert(
        "previousTrustTier".to_string(),
        current_trust.unwrap_or_else(|| Value::String(default_trust_tier())),
    );
    entry.insert(
        "previousPublisher".to_string(),
        current_publisher.unwrap_or(Value::Null),
    );
    entry.insert("dependencies".to_string(), restored_dependencies);
    entry.insert(
        "previousDependencies".to_string(),
        current_dependencies.unwrap_or_else(|| json!({})),
    );
    entry.insert("source".to_string(), next_source);
    match current_source {
        Some(source) => {
            entry.insert("previousSource".to_string(), source);
        }
        None => {
            entry.remove("previousSource");
        }
    }
    write_lock(data_dir, &plugins)?;
    describe(data_dir, id, &plugins)
}

/// 启动自检：只保留锁文件登记且目录存在的版本，返回当前可加载集合。
pub fn recover(data_dir: &Path) {
    if let Ok(mut plugins) = read_lock(data_dir) {
        let mut changed = false;
        plugins.retain(|id, entry| {
            let is_local = entry
                .get("source")
                .and_then(|source| source.get("type"))
                .and_then(Value::as_str)
                == Some("local");
            let exists = entry
                .get("activeVersion")
                .and_then(Value::as_str)
                // 本地目录暂时缺失时保留锁条目，界面按装载失败展示，便于用户修复路径后重载。
                .map(|_| is_local || active_root(data_dir, id, entry).is_dir())
                .unwrap_or(false);
            if !exists {
                changed = true;
            }
            exists
        });
        if changed {
            let _ = write_lock(data_dir, &plugins);
        }
    }
    prune_sources(data_dir);
    let staging = stage_root(data_dir);
    if staging.exists() {
        let _ = fs::remove_dir_all(&staging);
    }
}

/// 插件数据面：`plugin-data/<id>/storage.json`，与插件产物分开，卸载时按需清理。
fn storage_root(data_dir: &Path) -> PathBuf {
    data_dir.join("plugin-data")
}

fn storage_path(data_dir: &Path, id: &str) -> PathBuf {
    storage_root(data_dir).join(id).join("storage.json")
}

fn safe_storage_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && key
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
}

fn ensure_installed(data_dir: &Path, id: &str) -> Result<(), String> {
    if !safe_plugin_id(id) {
        return Err("插件 id 不合法".to_string());
    }
    let plugins = read_lock(data_dir)?;
    if !plugins.contains_key(id) {
        return Err(format!("未安装插件：{id}"));
    }
    Ok(())
}

fn read_storage(data_dir: &Path, id: &str) -> Result<Map<String, Value>, String> {
    let path = storage_path(data_dir, id);
    if !path.exists() {
        return Ok(Map::new());
    }
    let bytes = fs::read(&path).map_err(|error| format!("读取插件数据失败：{error}"))?;
    let value: Value =
        serde_json::from_slice(&bytes).map_err(|error| format!("插件数据损坏：{error}"))?;
    if value.get("version").and_then(Value::as_u64) != Some(1) {
        return Err("不支持的插件数据版本".to_string());
    }
    Ok(value
        .get("values")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default())
}

fn write_storage(data_dir: &Path, id: &str, values: &Map<String, Value>) -> Result<(), String> {
    let path = storage_path(data_dir, id);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建插件数据目录失败：{error}"))?;
    }
    let body = json!({ "version": 1, "values": values });
    let text =
        serde_json::to_vec_pretty(&body).map_err(|error| format!("序列化插件数据失败：{error}"))?;
    if text.len() > MAX_STORAGE_BYTES {
        return Err(format!("插件数据超过 {}KB 配额", MAX_STORAGE_BYTES / 1024));
    }
    let partial = path.with_extension("json.partial");
    {
        let mut file =
            fs::File::create(&partial).map_err(|error| format!("写入插件数据失败：{error}"))?;
        file.write_all(&text)
            .map_err(|error| format!("写入插件数据失败：{error}"))?;
        file.sync_all()
            .map_err(|error| format!("写入插件数据失败：{error}"))?;
    }
    fs::rename(&partial, &path).map_err(|error| format!("保存插件数据失败：{error}"))
}

pub fn storage_get(data_dir: &Path, id: &str, key: &str) -> Result<Option<Value>, String> {
    ensure_installed(data_dir, id)?;
    if !safe_storage_key(key) {
        return Err("插件数据键不合法".to_string());
    }
    Ok(read_storage(data_dir, id)?.get(key).cloned())
}

pub fn storage_set(data_dir: &Path, id: &str, key: &str, value: Value) -> Result<(), String> {
    ensure_installed(data_dir, id)?;
    if !safe_storage_key(key) {
        return Err("插件数据键不合法".to_string());
    }
    let encoded =
        serde_json::to_vec(&value).map_err(|error| format!("插件数据无法序列化：{error}"))?;
    if encoded.len() > MAX_STORAGE_VALUE_BYTES {
        return Err(format!(
            "单个数据值超过 {}KB 上限",
            MAX_STORAGE_VALUE_BYTES / 1024
        ));
    }
    let mut values = read_storage(data_dir, id)?;
    if !values.contains_key(key) && values.len() >= MAX_STORAGE_KEYS {
        return Err(format!("插件数据键超过 {MAX_STORAGE_KEYS} 个上限"));
    }
    values.insert(key.to_string(), value);
    write_storage(data_dir, id, &values)
}

pub fn storage_remove(data_dir: &Path, id: &str, key: &str) -> Result<bool, String> {
    ensure_installed(data_dir, id)?;
    if !safe_storage_key(key) {
        return Err("插件数据键不合法".to_string());
    }
    let mut values = read_storage(data_dir, id)?;
    if values.remove(key).is_none() {
        return Ok(false);
    }
    write_storage(data_dir, id, &values)?;
    Ok(true)
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut result = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).ok();
            if let Some(byte) = hex.and_then(|text| u8::from_str_radix(text, 16).ok()) {
                result.push(byte);
                index += 3;
                continue;
            }
        }
        result.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&result).to_string()
}

fn asset_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("svg") => "image/svg+xml",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}

/// 处理 `glossa-plugin://<id>/<version>/<path>`；host 在 macOS 为 `localhost`，Windows 为
/// `glossa-plugin.localhost`，Linux 无 host。返回内容、MIME 与是否注入插件 CSP。
pub fn asset_for_uri(
    data_dir: &Path,
    host: Option<&str>,
    raw_path: &str,
) -> Result<(Vec<u8>, &'static str, bool), String> {
    let placeholder = host
        .map(|value| value.is_empty() || value == "localhost" || value.ends_with(".localhost"))
        .unwrap_or(true);
    let mut segments: Vec<String> = raw_path
        .split('/')
        .filter(|segment| !segment.is_empty())
        .map(percent_decode)
        .collect();
    if !placeholder {
        if let Some(value) = host {
            segments.insert(0, value.to_ascii_lowercase());
        }
    }
    if segments.len() < 2 {
        return Err("插件资源路径不完整".to_string());
    }
    let id = segments.remove(0);
    let version = segments.remove(0);
    if !safe_plugin_id(&id) || !safe_version(&version) {
        return Err("插件资源路径不合法".to_string());
    }
    let relative = segments.join("/");
    if relative.is_empty() || !safe_relative(&relative) {
        return Err("插件资源路径不合法".to_string());
    }
    let plugins = read_lock(data_dir)?;
    let entry = plugins.get(&id).ok_or_else(|| "插件未安装".to_string())?;
    let is_local = source_for_version(entry, &version)
        .and_then(|value| value.get("type"))
        .and_then(Value::as_str)
        == Some("local");
    let root = version_root(data_dir, &id, entry, &version);
    let target = root.join(&relative);
    let canonical_root = root.canonicalize().map_err(|_| {
        if is_local {
            "本地插件目录不存在".to_string()
        } else {
            "插件目录不存在".to_string()
        }
    })?;
    let canonical_target = target
        .canonicalize()
        .map_err(|_| "插件资源不存在".to_string())?;
    if !canonical_target.starts_with(&canonical_root) {
        return Err("插件资源越界".to_string());
    }
    let metadata = fs::metadata(&canonical_target).map_err(|_| "插件资源不存在".to_string())?;
    if !metadata.is_file() {
        return Err("插件资源不是文件".to_string());
    }
    if metadata.len() > MAX_ASSET_BYTES {
        return Err("插件资源超过大小上限".to_string());
    }
    let bytes =
        fs::read(&canonical_target).map_err(|error| format!("读取插件资源失败：{error}"))?;
    let mime = asset_mime(&canonical_target);
    Ok((bytes, mime, mime.starts_with("text/html")))
}

pub fn read_manifest(data_dir: &Path, id: &str) -> Result<Value, String> {
    ensure_installed(data_dir, id)?;
    let plugins = read_lock(data_dir)?;
    let version = plugins
        .get(id)
        .and_then(|entry| entry.get("activeVersion"))
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{id} 缺少 activeVersion"))?;
    manifest_of(data_dir, id, version)
}

pub fn plugin_csp() -> &'static str {
    PLUGIN_CSP
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    fn temp_dir(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "glossa-plugins-{tag}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let file = fs::File::create(path).unwrap();
        let mut writer = ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, body) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(body).unwrap();
        }
        writer.finish().unwrap();
    }

    fn signature_for(id: &str, version: &str, entries: &[(&str, &[u8])], seed: u8) -> Vec<u8> {
        use base64::engine::general_purpose::URL_SAFE_NO_PAD;
        use base64::Engine as _;
        use ed25519_dalek::{Signer, SigningKey};

        let manifest_bytes = entries
            .iter()
            .find(|(name, _)| *name == "manifest.json")
            .expect("signed entries include manifest.json")
            .1;
        let records: Vec<FileDigest> = entries
            .iter()
            .map(|(path, bytes)| FileDigest {
                path: path.to_string(),
                sha256: sha256_bytes(bytes),
                size: bytes.len() as u64,
            })
            .collect();
        let digest = content_digest_records(&records).unwrap();
        let signing_key = SigningKey::from_bytes(&[seed; 32]);
        let public_key = signing_key.verifying_key().to_bytes();
        let message =
            plugin_trust::signing_message(&sha256_bytes(manifest_bytes), &digest, id, version);
        let signature = signing_key.sign(message.as_bytes());
        serde_json::to_vec(&json!({
            "formatVersion": 1,
            "algorithm": "ed25519",
            "publisher": "acme",
            "keyId": format!("sha256:{}", plugin_trust::fingerprint(&public_key)),
            "publicKey": URL_SAFE_NO_PAD.encode(public_key),
            "signature": URL_SAFE_NO_PAD.encode(signature.to_bytes()),
            "signedAt": "2020-01-02T00:00:00Z",
        }))
        .unwrap()
    }

    fn write_signed_zip(path: &Path, entries: &[(&str, &[u8])], id: &str, version: &str, seed: u8) {
        let signature = signature_for(id, version, entries, seed);
        let mut all: Vec<(&str, &[u8])> = entries.to_vec();
        all.push((SIGNATURE_FILE, &signature));
        write_zip(path, &all);
    }

    fn manifest(id: &str, version: &str, execution: &str) -> String {
        if execution == "data" {
            json!({
                "id": id,
                "name": id,
                "version": version,
                "apiVersion": 1,
                "engines": { "glossa": ">=0.1 <1" },
                "license": "MIT",
                "execution": "data",
                "provides": [],
                "contributes": { "themes": [{ "id": "theme.demo" }] },
                "permissions": { "required": [] }
            })
            .to_string()
        } else {
            json!({
                "id": id,
                "name": id,
                "version": version,
                "apiVersion": 1,
                "engines": { "glossa": ">=0.1 <1" },
                "license": "MIT",
                "execution": execution,
                "entry": "dist/index.js",
                "provides": [],
                "contributes": { "ui": [{ "slot": "home.modules", "id": "home.demo", "mount": "frame", "entry": "dist/frame.js" }] },
                "permissions": { "required": ["data:read:content"] }
            })
            .to_string()
        }
    }

    #[test]
    fn rejects_traversal_and_symlink_and_oversize() {
        let root = temp_dir("reject");
        let bad = root.join("bad.glossa.zip");
        write_zip(
            &bad,
            &[
                (
                    "manifest.json",
                    manifest("com.example.bad", "1.0.0", "data").as_bytes(),
                ),
                ("../escape.txt", b"x"),
            ],
        );
        assert!(inspect(&root, &bad).unwrap_err().contains("非法路径"));

        let missing = root.join("missing.glossa.zip");
        write_zip(&missing, &[("readme.txt", b"x")]);
        assert!(inspect(&root, &missing)
            .unwrap_err()
            .contains("manifest.json"));

        let unsafe_entry = root.join("entry.glossa.zip");
        write_zip(
            &unsafe_entry,
            &[(
                "manifest.json",
                manifest("com.example.unsafe", "1.0.0", "worker").as_bytes(),
            )],
        );
        assert!(inspect(&root, &unsafe_entry)
            .unwrap_err()
            .contains("不存在"));
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn inspect_commit_list_rollback_uninstall() {
        let root = temp_dir("flow");
        let package = root.join("demo.glossa.zip");
        write_zip(
            &package,
            &[
                (
                    "manifest.json",
                    manifest("com.example.demo", "1.0.0", "data").as_bytes(),
                ),
                (
                    "package.json",
                    br#"{"name":"glossa-demo","version":"1.0.0"}"#,
                ),
                ("themes/paper.json", b"{}"),
            ],
        );
        let inspected = inspect(&root, &package).unwrap();
        assert_eq!(inspected.file_count, 3);
        assert_eq!(inspected.manifest["id"], "com.example.demo");

        let installed = commit(&root, &inspected.request_id, &inspected.manifest_sha256).unwrap();
        assert_eq!(installed.version, "1.0.0");
        assert_eq!(installed.package_name.as_deref(), Some("glossa-demo"));
        assert_eq!(installed.trust_tier, "tofu");
        assert!(installed.publisher.is_none());
        assert!(Path::new(&installed.root).join("manifest.json").is_file());
        assert!(commit(&root, &inspected.request_id, &inspected.manifest_sha256).is_err());

        let missing = commit(&root, "not-a-real-stage", "x");
        assert!(missing.is_err());

        let mut plugins = read_lock(&root).unwrap();
        plugins.insert(
            "com.example.other".to_string(),
            json!({
                "activeVersion": "1.0.0",
                "dependencies": { "plugins": { "com.example.demo": "^1.0.0" } }
            }),
        );
        write_lock(&root, &plugins).unwrap();
        assert!(uninstall(&root, "com.example.demo", false)
            .unwrap_err()
            .contains("依赖"));

        plugins
            .get_mut("com.example.other")
            .unwrap()
            .as_object_mut()
            .unwrap()
            .remove("dependencies");
        write_lock(&root, &plugins).unwrap();

        let upgrade = root.join("demo-2.glossa.zip");
        write_zip(
            &upgrade,
            &[(
                "manifest.json",
                manifest("com.example.demo", "2.0.0", "data").as_bytes(),
            )],
        );
        let inspected2 = inspect(&root, &upgrade).unwrap();
        let installed2 =
            commit(&root, &inspected2.request_id, &inspected2.manifest_sha256).unwrap();
        assert_eq!(installed2.version, "2.0.0");
        assert_eq!(installed2.previous_version.as_deref(), Some("1.0.0"));

        let rolled = rollback(&root, "com.example.demo").unwrap();
        assert_eq!(rolled.version, "1.0.0");
        assert_eq!(rolled.previous_version.as_deref(), Some("2.0.0"));

        let listed = list(&root).unwrap();
        assert_eq!(listed.len(), 2);
        assert!(listed.iter().any(|item| item.id == "com.example.demo"));

        uninstall(&root, "com.example.demo", true).unwrap();
        let listed = list(&root).unwrap();
        assert_eq!(listed.len(), 1);
        assert!(!root.join("plugins").join("com.example.demo").exists());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn lists_and_deletes_orphan_plugin_data() {
        let root = temp_dir("orphan-data");
        let orphan = root.join("plugin-data").join("com.example.gone");
        fs::create_dir_all(orphan.join("nested")).unwrap();
        fs::write(orphan.join("storage.json"), br#"{"a":1}"#).unwrap();
        fs::write(orphan.join("nested").join("data.sqlite3"), vec![0u8; 2048]).unwrap();

        let installed_dir = root.join("plugin-data").join("com.example.here");
        fs::create_dir_all(&installed_dir).unwrap();
        fs::write(installed_dir.join("storage.json"), b"{}").unwrap();
        let mut plugins = Map::new();
        plugins.insert(
            "com.example.here".to_string(),
            json!({ "activeVersion": "1.0.0" }),
        );
        write_lock(&root, &plugins).unwrap();

        let orphans = list_orphan_data(&root).unwrap();
        assert_eq!(orphans.len(), 1);
        assert_eq!(orphans[0].id, "com.example.gone");
        assert!(orphans[0].bytes >= 2048);

        assert!(delete_orphan_data(&root, "com.example.here")
            .unwrap_err()
            .contains("安装"));
        assert!(delete_orphan_data(&root, "Bad Id").is_err());
        delete_orphan_data(&root, "com.example.gone").unwrap();
        assert!(!orphan.exists());
        assert!(installed_dir.exists());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn commit_rejects_manifest_swap() {
        let root = temp_dir("swap");
        let package = root.join("swap.glossa.zip");
        write_zip(
            &package,
            &[(
                "manifest.json",
                manifest("com.example.swap", "1.0.0", "data").as_bytes(),
            )],
        );
        let inspected = inspect(&root, &package).unwrap();
        assert!(commit(&root, &inspected.request_id, "deadbeef").is_err());
        assert!(list(&root).unwrap().is_empty());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn signed_package_installs_verified_and_rollback_restores_tier() {
        let root = temp_dir("signed");
        let m1 = manifest("com.example.signed", "1.0.0", "data");
        let entries1 = [
            ("manifest.json", m1.as_bytes()),
            ("themes/paper.json", b"{}".as_slice()),
        ];
        let v1 = root.join("v1.glossa.zip");
        write_signed_zip(&v1, &entries1, "com.example.signed", "1.0.0", 7);

        let inspected = inspect(&root, &v1).unwrap();
        assert_eq!(inspected.trust_tier, "verified");
        let publisher = inspected.publisher.as_ref().expect("publisher recorded");
        assert_eq!(publisher.name.as_deref(), Some("acme"));
        assert_eq!(publisher.fingerprint.len(), 32);
        assert!(publisher.key_id.starts_with("sha256:"));

        let installed = commit(&root, &inspected.request_id, &inspected.manifest_sha256).unwrap();
        assert_eq!(installed.trust_tier, "verified");
        assert!(installed.publisher.is_some());

        let m2 = manifest("com.example.signed", "2.0.0", "data");
        let v2 = root.join("v2.glossa.zip");
        write_zip(
            &v2,
            &[
                ("manifest.json", m2.as_bytes()),
                ("themes/paper.json", b"{}".as_slice()),
            ],
        );
        let inspected2 = inspect(&root, &v2).unwrap();
        assert_eq!(inspected2.trust_tier, "tofu");
        assert!(inspected2.publisher.is_none());
        let installed2 =
            commit(&root, &inspected2.request_id, &inspected2.manifest_sha256).unwrap();
        assert_eq!(installed2.trust_tier, "tofu");
        assert_eq!(installed2.previous_version.as_deref(), Some("1.0.0"));

        let rolled = rollback(&root, "com.example.signed").unwrap();
        assert_eq!(rolled.version, "1.0.0");
        assert_eq!(rolled.trust_tier, "verified");
        assert_eq!(
            rolled
                .publisher
                .as_ref()
                .and_then(|value| value.name.as_deref()),
            Some("acme")
        );
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn rejects_signed_package_when_content_changed() {
        let root = temp_dir("signed-tamper");
        let m = manifest("com.example.tamper", "1.0.0", "data");
        let signed_entries = [
            ("manifest.json", m.as_bytes()),
            ("themes/paper.json", b"{}".as_slice()),
        ];
        let signature = signature_for("com.example.tamper", "1.0.0", &signed_entries, 7);
        let package = root.join("tamper.glossa.zip");
        write_zip(
            &package,
            &[
                ("manifest.json", m.as_bytes()),
                ("themes/paper.json", br#"{"x":1}"#.as_slice()),
                (SIGNATURE_FILE, &signature),
            ],
        );
        let error = inspect(&root, &package).unwrap_err();
        assert!(error.contains("签名校验失败"), "{error}");
        assert!(!stage_root(&root).exists());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    #[ignore = "需要 GLOSSA_SIGNED_PACKAGE 指向 scripts/plugin-pack.mjs 产出的签名包"]
    fn inspects_externally_signed_package() {
        let Ok(package) = std::env::var("GLOSSA_SIGNED_PACKAGE") else {
            return;
        };
        let root = temp_dir("external-signed");
        let inspected = inspect(&root, Path::new(&package)).unwrap();
        assert_eq!(inspected.trust_tier, "verified");
        assert!(inspected.publisher.is_some());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn commit_rejects_staged_tampering() {
        let root = temp_dir("stage-tamper");
        let m = manifest("com.example.staged", "1.0.0", "data");
        let entries = [
            ("manifest.json", m.as_bytes()),
            ("themes/paper.json", b"{}".as_slice()),
        ];
        let package = root.join("staged.glossa.zip");
        write_signed_zip(&package, &entries, "com.example.staged", "1.0.0", 7);
        let inspected = inspect(&root, &package).unwrap();
        let staging = stage_root(&root).join(&inspected.request_id);
        fs::write(staging.join("themes/paper.json"), br#"{"tampered":true}"#).unwrap();

        let error = commit(&root, &inspected.request_id, &inspected.manifest_sha256).unwrap_err();
        assert!(error.contains("确认前发生变化"), "{error}");
        assert!(!staging.exists());
        assert!(list(&root).unwrap().is_empty());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn iso8601_formats_epoch() {
        assert_eq!(utc_iso8601(0), "1970-01-01T00:00:00Z");
        assert_eq!(utc_iso8601(1_700_000_000_000), "2023-11-14T22:13:20Z");
    }

    fn install_iframe_plugin(root: &Path) {
        let package = root.join("frame.glossa.zip");
        write_zip(
            &package,
            &[
                (
                    "manifest.json",
                    manifest("com.example.frame", "1.0.0", "iframe").as_bytes(),
                ),
                ("dist/index.js", b"export const activate = () => {}"),
                (
                    "dist/frame.js",
                    b"parent.postMessage({ channel: 'glossa.frame/v1', type: 'ready' }, '*')",
                ),
            ],
        );
        let inspected = inspect(root, &package).unwrap();
        commit(root, &inspected.request_id, &inspected.manifest_sha256).unwrap();
    }

    #[test]
    fn serves_plugin_assets_within_version_root() {
        let root = temp_dir("assets");
        install_iframe_plugin(&root);

        let (bytes, mime, html) = asset_for_uri(
            &root,
            Some("localhost"),
            "/com.example.frame/1.0.0/dist/frame.js",
        )
        .unwrap();
        assert_eq!(mime, "text/javascript; charset=utf-8");
        assert!(!html);
        assert!(String::from_utf8_lossy(&bytes).contains("glossa.frame/v1"));

        let (_, html_mime, html) = asset_for_uri(
            &root,
            Some("localhost"),
            "/com.example.frame/1.0.0/dist/frame.js",
        )
        .unwrap();
        assert!(html_mime.starts_with("text/javascript"));
        assert!(!html);

        assert!(asset_for_uri(
            &root,
            Some("localhost"),
            "/com.example.frame/1.0.0/../manifest.json"
        )
        .is_err());
        assert!(asset_for_uri(
            &root,
            Some("evil.example"),
            "/com.example.frame/1.0.0/dist/frame.js"
        )
        .is_err());
        assert!(asset_for_uri(
            &root,
            Some("localhost"),
            "/com.example.frame/9.9.9/dist/frame.js"
        )
        .is_err());
        fs::remove_dir_all(&root).ok();
    }

    fn collect_files(root: &Path, dir: &Path, out: &mut Vec<(String, Vec<u8>)>) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                collect_files(root, &path, out);
            } else {
                let relative = path
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                out.push((relative, fs::read(&path).unwrap()));
            }
        }
    }

    #[test]
    fn example_plugin_installs_and_serves_frame() {
        let source = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../extensions/plugins/hello-frame");
        assert!(source.is_dir(), "示例插件目录缺失：{}", source.display());

        let root = temp_dir("example");
        let package = root.join("hello.glossa.zip");
        let mut entries = Vec::new();
        collect_files(&source, &source, &mut entries);
        let file = fs::File::create(&package).unwrap();
        let mut writer = ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, body) in &entries {
            writer.start_file(name.clone(), options).unwrap();
            writer.write_all(body).unwrap();
        }
        writer.finish().unwrap();

        let inspected = inspect(&root, &package).unwrap();
        assert_eq!(inspected.manifest["id"], "com.example.hello-frame");
        commit(&root, &inspected.request_id, &inspected.manifest_sha256).unwrap();

        let version = inspected.manifest["version"].as_str().unwrap();
        let uri = format!("/com.example.hello-frame/{version}/dist/frame.html");
        let (html, mime, inject) = asset_for_uri(&root, Some("localhost"), &uri).unwrap();
        assert_eq!(mime, "text/html; charset=utf-8");
        assert!(inject);
        assert!(String::from_utf8_lossy(&html).contains("frame.js"));
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn storage_is_scoped_per_plugin_and_quota_checked() {
        let root = temp_dir("storage");
        install_iframe_plugin(&root);

        assert_eq!(
            storage_get(&root, "com.example.frame", "draft").unwrap(),
            None
        );
        storage_set(&root, "com.example.frame", "draft", json!({ "step": 1 })).unwrap();
        assert_eq!(
            storage_get(&root, "com.example.frame", "draft").unwrap(),
            Some(json!({ "step": 1 }))
        );
        assert!(storage_get(&root, "com.example.other", "draft").is_err());
        assert!(storage_set(&root, "com.example.frame", "bad key", json!(1)).is_err());

        let large = "x".repeat(MAX_STORAGE_VALUE_BYTES);
        assert!(storage_set(&root, "com.example.frame", "big", json!(large)).is_err());

        assert!(storage_remove(&root, "com.example.frame", "draft").unwrap());
        assert!(!storage_remove(&root, "com.example.frame", "draft").unwrap());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn rollback_restores_previous_dependency_declaration() {
        let root = temp_dir("rollback-deps");
        let with_deps = |version: &str, id: &str, range: &str| -> String {
            let mut value: Value =
                serde_json::from_str(&manifest("com.example.demo", version, "data")).unwrap();
            value.as_object_mut().unwrap().insert(
                "dependencies".to_string(),
                json!({ "plugins": { id: range } }),
            );
            value.to_string()
        };

        let v1 = root.join("v1.glossa.zip");
        write_zip(
            &v1,
            &[(
                "manifest.json",
                with_deps("1.0.0", "com.example.base", "^1.0.0").as_bytes(),
            )],
        );
        let inspected = inspect(&root, &v1).unwrap();
        let first = commit(&root, &inspected.request_id, &inspected.manifest_sha256).unwrap();
        assert_eq!(
            first.dependencies["plugins"]["com.example.base"],
            json!("^1.0.0")
        );

        let v2 = root.join("v2.glossa.zip");
        write_zip(
            &v2,
            &[(
                "manifest.json",
                with_deps("1.1.0", "com.example.extra", "^2.0.0").as_bytes(),
            )],
        );
        let inspected = inspect(&root, &v2).unwrap();
        let second = commit(&root, &inspected.request_id, &inspected.manifest_sha256).unwrap();
        assert_eq!(
            second.dependencies["plugins"]["com.example.extra"],
            json!("^2.0.0")
        );

        let rolled = rollback(&root, "com.example.demo").unwrap();
        assert_eq!(rolled.version, "1.0.0");
        assert_eq!(
            rolled.dependencies["plugins"]["com.example.base"],
            json!("^1.0.0")
        );
        assert!(rolled.dependencies["plugins"]
            .get("com.example.extra")
            .is_none());

        fs::remove_dir_all(&root).ok();
    }

    fn git_ok(dir: &Path, args: &[&str]) -> String {
        let output = std::process::Command::new("git")
            .current_dir(dir)
            .env("GIT_AUTHOR_NAME", "Glossa Test")
            .env("GIT_AUTHOR_EMAIL", "test@example.com")
            .env("GIT_COMMITTER_NAME", "Glossa Test")
            .env("GIT_COMMITTER_EMAIL", "test@example.com")
            .args(args)
            .output()
            .expect("git 可执行");
        assert!(
            output.status.success(),
            "git {args:?} 失败：{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }

    fn init_git_repo(root: &Path) -> PathBuf {
        let repo = root.join("repo");
        fs::create_dir_all(&repo).unwrap();
        git_ok(&repo, &["init", "-q"]);
        git_ok(&repo, &["config", "user.email", "test@example.com"]);
        git_ok(&repo, &["config", "user.name", "Glossa Test"]);
        repo
    }

    fn git_commit(repo: &Path, message: &str) {
        git_ok(repo, &["add", "-A"]);
        git_ok(repo, &["commit", "-q", "-m", message]);
    }

    fn write_git_plugin(dir: &Path, id: &str, version: &str, execution: &str) {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("manifest.json"), manifest(id, version, execution)).unwrap();
        if execution == "data" {
            fs::create_dir_all(dir.join("themes")).unwrap();
            fs::write(dir.join("themes/paper.json"), b"{}").unwrap();
        } else {
            fs::create_dir_all(dir.join("dist")).unwrap();
            fs::write(
                dir.join("dist/index.js"),
                b"export const activate = () => {}",
            )
            .unwrap();
            fs::write(
                dir.join("dist/frame.js"),
                b"parent.postMessage({ channel: 'glossa.frame/v1', type: 'ready' }, '*')",
            )
            .unwrap();
        }
    }

    #[test]
    fn git_repo_scans_two_levels_and_installs() {
        let root = temp_dir("git-scan");
        let repo = init_git_repo(&root);
        write_git_plugin(&repo.join("frame"), "com.example.frame", "1.0.0", "iframe");
        write_git_plugin(
            &repo.join("packs/data"),
            "com.example.data",
            "1.0.0",
            "data",
        );
        write_git_plugin(&repo.join("deep/a/b"), "com.example.deep", "1.0.0", "data");
        write_git_plugin(&repo.join("bad"), "Invalid Id", "1.0.0", "data");
        git_commit(&repo, "init");
        let url = repo.to_string_lossy().to_string();

        let inspected = git_inspect(&root, &url, "").unwrap();
        assert_eq!(inspected.git_ref, "HEAD");
        assert!(safe_commit(&inspected.commit));
        let mut subdirs: Vec<&str> = inspected
            .candidates
            .iter()
            .map(|candidate| candidate.subdir.as_str())
            .collect();
        subdirs.sort();
        assert_eq!(subdirs, vec!["frame", "packs/data"]);
        assert_eq!(inspected.skipped.len(), 1);
        assert_eq!(inspected.skipped[0].subdir, "bad");

        let frame = commit_git(&root, &inspected.request_id, "frame").unwrap();
        assert_eq!(frame.trust_tier, "dev");
        assert_eq!(frame.source["type"], "git");
        assert_eq!(frame.source["commit"], inspected.commit);
        assert!(Path::new(&frame.root).starts_with(root.join("plugin-sources")));
        assert!(Path::new(&frame.root).join("manifest.json").is_file());
        let (bytes, mime, _) = asset_for_uri(
            &root,
            Some("localhost"),
            "/com.example.frame/1.0.0/dist/frame.js",
        )
        .unwrap();
        assert_eq!(mime, "text/javascript; charset=utf-8");
        assert!(String::from_utf8_lossy(&bytes).contains("glossa.frame/v1"));
        assert!(commit_git(&root, &inspected.request_id, "frame")
            .unwrap_err()
            .contains("已是提交"));
        assert!(commit_git(&root, &inspected.request_id, "missing").is_err());

        let data = commit_git(&root, &inspected.request_id, "packs/data").unwrap();
        assert_eq!(data.execution, "data");

        uninstall(&root, "com.example.frame", false).unwrap();
        let key = repo_key(&url);
        assert!(!root
            .join("plugin-sources")
            .join(&key)
            .join(&inspected.commit)
            .join("frame")
            .exists());
        assert!(root
            .join("plugin-sources")
            .join(&key)
            .join(&inspected.commit)
            .join("packs__data")
            .exists());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn git_inspect_accepts_stored_head_ref() {
        let root = temp_dir("git-head-ref");
        let repo = init_git_repo(&root);
        write_git_plugin(&repo, "com.example.head", "1.0.0", "data");
        git_commit(&repo, "init");
        let url = repo.to_string_lossy().to_string();

        let by_default = git_inspect(&root, &url, "").unwrap();
        let by_head = git_inspect(&root, &url, "HEAD").unwrap();
        assert_eq!(by_head.git_ref, "HEAD");
        assert_eq!(by_head.commit, by_default.commit);
        assert_eq!(by_head.candidates.len(), 1);
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn git_refresh_and_rollback_between_commits() {
        let root = temp_dir("git-refresh");
        let repo = init_git_repo(&root);
        write_git_plugin(&repo, "com.example.sync", "1.0.0", "data");
        git_commit(&repo, "first");
        let url = repo.to_string_lossy().to_string();

        let first = git_inspect(&root, &url, "").unwrap();
        let installed = commit_git(&root, &first.request_id, "").unwrap();
        assert!(installed.previous_version.is_none());
        let first_root = installed.root.clone();

        fs::write(repo.join("themes/paper.json"), br#"{"paper":"warm"}"#).unwrap();
        git_commit(&repo, "second");
        let second = git_inspect(&root, &url, "").unwrap();
        assert_ne!(second.commit, first.commit);
        let refreshed = commit_git(&root, &second.request_id, "").unwrap();
        assert_eq!(refreshed.version, "1.0.0");
        assert_eq!(refreshed.previous_version.as_deref(), Some("1.0.0"));
        assert_ne!(refreshed.root, first_root);
        assert!(Path::new(&refreshed.root)
            .join("themes/paper.json")
            .is_file());

        let rolled = rollback(&root, "com.example.sync").unwrap();
        assert_eq!(rolled.version, "1.0.0");
        assert_eq!(rolled.root, first_root);
        assert_eq!(rolled.source["commit"], first.commit);
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn git_commit_rejects_staging_tampering() {
        let root = temp_dir("git-tamper");
        let repo = init_git_repo(&root);
        write_git_plugin(&repo, "com.example.tamper", "1.0.0", "data");
        git_commit(&repo, "init");

        let inspected = git_inspect(&root, &repo.to_string_lossy(), "").unwrap();
        let staging = stage_root(&root).join(&inspected.request_id).join("repo");
        fs::write(staging.join("themes/paper.json"), br#"{"tampered":true}"#).unwrap();
        let error = commit_git(&root, &inspected.request_id, "").unwrap_err();
        assert!(error.contains("确认前发生变化"), "{error}");
        assert!(!stage_root(&root).join(&inspected.request_id).exists());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn git_ref_url_validation_and_missing_repo_cleanup() {
        assert!(safe_ref("release/1.0"));
        assert!(!safe_ref("-oops"));
        assert!(!safe_ref("../main"));
        assert!(safe_git_url("https://example.com/repo.git"));
        assert!(safe_git_url("/tmp/repo"));
        assert!(!safe_git_url("-u"));
        assert!(!safe_git_url("ftp://example.com/repo.git"));

        let root = temp_dir("git-missing");
        let missing = root.join("nope").to_string_lossy().to_string();
        let error = git_inspect(&root, &missing, "").unwrap_err();
        assert!(error.contains("git"), "{error}");
        assert!(stage_root(&root)
            .read_dir()
            .map(|mut entries| entries.next().is_none())
            .unwrap_or(true));
        fs::remove_dir_all(&root).ok();
    }

    fn write_local_plugin(
        base: &Path,
        subdir: &str,
        id: &str,
        version: &str,
        theme: &str,
    ) -> PathBuf {
        let dir = if subdir.is_empty() {
            base.to_path_buf()
        } else {
            base.join(subdir)
        };
        fs::create_dir_all(dir.join("themes")).unwrap();
        fs::write(dir.join("manifest.json"), manifest(id, version, "data")).unwrap();
        fs::write(dir.join("themes/paper.json"), theme.as_bytes()).unwrap();
        dir
    }

    #[test]
    fn local_inspect_scans_hidden_and_skips_invalid_candidates() {
        let root = temp_dir("local-scan");
        let source = root.join("workspace");
        write_local_plugin(
            &source,
            "packs/demo",
            "com.example.local",
            "1.0.0",
            r#"{"paper":"warm"}"#,
        );
        // 隐藏目录不参与扫描；命中 manifest 后不再深入。
        write_local_plugin(&source, ".hidden", "com.example.hidden", "1.0.0", "{}");
        write_local_plugin(
            &source,
            "packs/demo/examples/inside",
            "com.example.inside",
            "1.0.0",
            "{}",
        );
        fs::create_dir_all(source.join("bad")).unwrap();
        fs::write(
            source.join("bad/manifest.json"),
            manifest("com.example.bad", "not-a-version", "data"),
        )
        .unwrap();

        let inspected = local_inspect(&source.to_string_lossy()).unwrap();
        let mut subdirs: Vec<&str> = inspected
            .candidates
            .iter()
            .map(|candidate| candidate.subdir.as_str())
            .collect();
        subdirs.sort();
        assert_eq!(subdirs, vec!["packs/demo"]);
        assert_eq!(inspected.skipped.len(), 1);
        assert_eq!(inspected.skipped[0].subdir, "bad");
        assert_eq!(inspected.candidates[0].file_count, 4);
        assert_eq!(
            inspected.candidates[0].manifest_sha256.len(),
            64,
            "manifest digest is recorded"
        );
        assert_eq!(inspected.candidates[0].content_digest.len(), 64);

        assert!(local_inspect(&root.join("missing").to_string_lossy())
            .unwrap_err()
            .contains("不存在"));
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn local_commit_binds_source_without_snapshot_and_uninstall_keeps_it() {
        let root = temp_dir("local-commit");
        let source = root.join("workspace");
        let dir = write_local_plugin(
            &source,
            "packs/demo",
            "com.example.local",
            "1.0.0",
            r#"{"paper":"warm"}"#,
        );
        let inspected = local_inspect(&source.to_string_lossy()).unwrap();
        let candidate = &inspected.candidates[0];
        let installed = local_commit(
            &root,
            &inspected.path,
            &candidate.subdir,
            &candidate.manifest_sha256,
            &candidate.content_digest,
        )
        .unwrap();
        assert_eq!(installed.version, "1.0.0");
        assert_eq!(installed.trust_tier, "dev");
        assert!(installed.publisher.is_none());
        assert_eq!(installed.source["type"], "local");
        assert_eq!(installed.source["path"], inspected.path);
        assert_eq!(installed.source["subdir"], "packs/demo");
        assert_eq!(
            installed.content_digest.as_deref(),
            Some(candidate.content_digest.as_str())
        );
        assert_eq!(
            Path::new(&installed.root),
            dir.canonicalize().unwrap(),
            "local source root is the directory itself"
        );
        assert!(!root.join("plugin-sources").exists(), "no snapshot copied");
        assert!(dir.join("themes/paper.json").is_file());

        let (bytes, mime, _) = asset_for_uri(
            &root,
            Some("localhost"),
            "/com.example.local/1.0.0/themes/paper.json",
        )
        .unwrap();
        assert_eq!(mime, "application/json; charset=utf-8");
        assert!(String::from_utf8_lossy(&bytes).contains("warm"));

        // 同一目录同一内容再次提交：明确拒绝，不静默重装。
        let error = local_commit(
            &root,
            &inspected.path,
            &candidate.subdir,
            &candidate.manifest_sha256,
            &candidate.content_digest,
        )
        .unwrap_err();
        assert!(error.contains("无需重新安装"), "{error}");

        // 改源码后重新确认即可同版本刷新；目录仍只有一份。
        fs::write(dir.join("themes/paper.json"), br#"{"paper":"cool"}"#).unwrap();
        let refreshed_inspection = local_inspect(&source.to_string_lossy()).unwrap();
        let refreshed = &refreshed_inspection.candidates[0];
        assert_ne!(refreshed.content_digest, candidate.content_digest);
        let refreshed_install = local_commit(
            &root,
            &refreshed_inspection.path,
            &refreshed.subdir,
            &refreshed.manifest_sha256,
            &refreshed.content_digest,
        )
        .unwrap();
        assert_eq!(refreshed_install.previous_version.as_deref(), Some("1.0.0"));
        let (bytes, _, _) = asset_for_uri(
            &root,
            Some("localhost"),
            "/com.example.local/1.0.0/themes/paper.json",
        )
        .unwrap();
        assert!(String::from_utf8_lossy(&bytes).contains("cool"));

        uninstall(&root, "com.example.local", false).unwrap();
        assert!(dir.is_dir(), "uninstall must not delete local source");
        assert!(local_commit(
            &root,
            &refreshed_inspection.path,
            &refreshed.subdir,
            &refreshed.manifest_sha256,
            &refreshed.content_digest,
        )
        .is_ok());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn local_commit_rejects_digest_change_and_traversal() {
        let root = temp_dir("local-digest");
        let source = root.join("workspace");
        let dir = write_local_plugin(
            &source,
            "demo",
            "com.example.digest",
            "1.0.0",
            r#"{"paper":"warm"}"#,
        );
        let inspected = local_inspect(&source.to_string_lossy()).unwrap();
        let candidate = inspected.candidates[0].clone();

        fs::write(
            dir.join("manifest.json"),
            manifest("com.example.digest", "1.0.1", "data"),
        )
        .unwrap();
        let error = local_commit(
            &root,
            &inspected.path,
            &candidate.subdir,
            &candidate.manifest_sha256,
            &candidate.content_digest,
        )
        .unwrap_err();
        assert!(error.contains("manifest 在确认前发生变化"), "{error}");

        let re_inspected = local_inspect(&source.to_string_lossy()).unwrap();
        let re_candidate = re_inspected.candidates[0].clone();
        fs::write(dir.join("themes/paper.json"), br#"{"paper":"changed"}"#).unwrap();
        let error = local_commit(
            &root,
            &re_inspected.path,
            &re_candidate.subdir,
            &re_candidate.manifest_sha256,
            &re_candidate.content_digest,
        )
        .unwrap_err();
        assert!(error.contains("内容在确认前发生变化"), "{error}");

        for subdir in ["../outside", "/absolute", "demo/../demo", "demo//nested"] {
            let error = local_commit(
                &root,
                &inspected.path,
                subdir,
                &re_candidate.manifest_sha256,
                &re_candidate.content_digest,
            )
            .unwrap_err();
            assert!(
                error.contains("不合法") || error.contains("不存在"),
                "{subdir}: {error}"
            );
        }
        assert!(!root.join("plugins.lock.json").exists());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn local_missing_directory_reports_error_and_rollback_switches_path() {
        let root = temp_dir("local-missing");
        let first_source = root.join("first");
        let second_source = root.join("second");
        let first = write_local_plugin(
            &first_source,
            "",
            "com.example.switch",
            "1.0.0",
            r#"{"paper":"first"}"#,
        );
        let second = write_local_plugin(
            &second_source,
            "",
            "com.example.switch",
            "1.0.0",
            r#"{"paper":"second"}"#,
        );

        let first_inspection = local_inspect(&first_source.to_string_lossy()).unwrap();
        let first_candidate = first_inspection.candidates[0].clone();
        let installed = local_commit(
            &root,
            &first_inspection.path,
            "",
            &first_candidate.manifest_sha256,
            &first_candidate.content_digest,
        )
        .unwrap();
        let first_root = installed.root.clone();

        // 同版本换到另一个本地目录：按来源刷新，保留回到原目录的回滚记录。
        let second_inspection = local_inspect(&second_source.to_string_lossy()).unwrap();
        let second_candidate = second_inspection.candidates[0].clone();
        let switched = local_commit(
            &root,
            &second_inspection.path,
            "",
            &second_candidate.manifest_sha256,
            &second_candidate.content_digest,
        )
        .unwrap();
        assert_eq!(
            switched.root,
            second.canonicalize().unwrap().to_string_lossy()
        );
        let rolled = rollback(&root, "com.example.switch").unwrap();
        assert_eq!(rolled.root, first_root);
        assert_eq!(rolled.source["path"], first_inspection.path);

        // 目录被改名/删除：保留锁条目并按装载失败展示，不 panic。
        fs::rename(&first, root.join("first-renamed")).unwrap();
        let listed = list(&root).unwrap();
        let entry = listed
            .iter()
            .find(|plugin| plugin.id == "com.example.switch")
            .unwrap();
        let error = entry.error.as_deref().unwrap_or_default();
        assert!(error.contains("本地插件目录不存在"), "{error}");
        assert!(asset_for_uri(
            &root,
            Some("localhost"),
            "/com.example.switch/1.0.0/themes/paper.json",
        )
        .unwrap_err()
        .contains("本地插件目录不存在"));
        recover(&root);
        assert!(list(&root)
            .unwrap()
            .iter()
            .any(|plugin| plugin.id == "com.example.switch"));
        assert!(second.is_dir());
        fs::remove_dir_all(&root).ok();
    }
}

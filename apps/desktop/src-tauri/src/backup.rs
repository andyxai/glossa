use crate::db;
use crate::AppState;
use rusqlite::Connection;
use rusqlite::OpenFlags;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const FORMAT_VERSION: u32 = 1;
const MANIFEST: &str = "manifest.json";
const MARKER: &str = ".restore-in-progress";
const ROOTS: [&str; 5] = ["library.db", "books", "covers", "dicts", "plugin-data"];

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum BackupErrorCode {
    Unreadable,
    InvalidArchive,
    Integrity,
    NewerVersion,
    InsufficientSpace,
    RestoreMarker,
    #[cfg(target_os = "android")]
    SelectAgain,
    Other,
}

#[derive(Debug, Serialize)]
pub(crate) struct BackupError {
    code: BackupErrorCode,
    detail: String,
}

impl BackupError {
    pub(crate) fn new(code: BackupErrorCode, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: detail.into(),
        }
    }
}

impl From<String> for BackupError {
    fn from(detail: String) -> Self {
        Self::new(BackupErrorCode::Other, detail)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupFile {
    pub path: String,
    pub sha256: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub format_version: u32,
    pub app_version: String,
    pub schema_version: i64,
    pub created_at: i64,
    pub files: Vec<BackupFile>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSummary {
    pub format_version: u32,
    pub app_version: String,
    pub schema_version: i64,
    pub created_at: i64,
    pub file_count: usize,
    pub total_bytes: u64,
    pub book_count: i64,
    pub annotation_count: i64,
    pub bookmark_count: i64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestoreMarker {
    id: String,
}

#[cfg(unix)]
pub(crate) fn available_space(path: &Path) -> Result<u64, String> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let target =
        CString::new(path.as_os_str().as_bytes()).map_err(|_| "路径包含非法字符".to_string())?;
    let mut stats: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(target.as_ptr(), &mut stats) } != 0 {
        return Err(format!(
            "无法读取磁盘剩余空间：{}",
            std::io::Error::last_os_error()
        ));
    }
    let block_size = if stats.f_frsize > 0 {
        stats.f_frsize as u64
    } else {
        stats.f_bsize as u64
    };
    Ok(stats.f_bavail as u64 * block_size)
}

#[cfg(not(unix))]
fn available_space(_path: &Path) -> Result<u64, String> {
    Ok(u64::MAX)
}

fn ensure_space(target: &Path, needed: u64, what: &str) -> Result<(), BackupError> {
    let available = available_space(target)?;
    if available < needed {
        return Err(BackupError::new(
            BackupErrorCode::InsufficientSpace,
            format!(
                "磁盘剩余空间不足：{what}约需 {}，当前可用 {}",
                format_bytes(needed),
                format_bytes(available)
            ),
        ));
    }
    Ok(())
}

fn format_bytes(bytes: u64) -> String {
    if bytes < 1024 {
        return format!("{bytes} B");
    }
    let units = ["KB", "MB", "GB", "TB"];
    let mut value = bytes as f64 / 1024.0;
    let mut unit = 0;
    while value >= 1024.0 && unit < units.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    format!("{value:.1} {}", units[unit])
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis() as i64)
        .unwrap_or(0)
}

fn new_id() -> String {
    format!("{}-{}", now_ms(), std::process::id())
}

fn safe_relative(path: &str) -> Result<PathBuf, String> {
    let candidate = Path::new(path);
    if path.is_empty() || candidate.is_absolute() {
        return Err(format!("备份包含非法路径：{path}"));
    }
    let mut clean = PathBuf::new();
    for component in candidate.components() {
        match component {
            Component::Normal(value) => clean.push(value),
            _ => return Err(format!("备份包含非法路径：{path}")),
        }
    }
    let first = clean
        .components()
        .next()
        .and_then(|component| match component {
            Component::Normal(value) => value.to_str(),
            _ => None,
        })
        .unwrap_or_default();
    if !ROOTS.contains(&first) {
        return Err(format!("备份包含未知目录：{path}"));
    }
    Ok(clean)
}

fn sha256_file(path: &Path) -> Result<(String, u64), String> {
    let mut file = File::open(path).map_err(|error| format!("无法读取文件：{error}"))?;
    let mut hasher = Sha256::new();
    let mut total = 0u64;
    let mut buffer = [0u8; 256 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("读取文件失败：{error}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        total += read as u64;
    }
    Ok((hex::encode(hasher.finalize()), total))
}

fn collect_files(data_dir: &Path) -> Result<Vec<BackupFile>, String> {
    let mut files = Vec::new();
    for root in ["books", "covers", "dicts"] {
        let dir = data_dir.join(root);
        if !dir.is_dir() {
            continue;
        }
        let mut names: Vec<String> = fs::read_dir(&dir)
            .map_err(|error| format!("读取 {root} 目录失败：{error}"))?
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.path().is_file())
            .filter_map(|entry| entry.file_name().to_str().map(str::to_string))
            .collect();
        names.sort();
        for name in names {
            let path = dir.join(&name);
            let (sha256, size) = sha256_file(&path)?;
            files.push(BackupFile {
                path: format!("{root}/{name}"),
                sha256,
                size,
            });
        }
    }
    Ok(files)
}

fn add_file(
    zip: &mut ZipWriter<File>,
    source: &Path,
    name: &str,
    hasher: &mut Sha256,
) -> Result<u64, String> {
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o644);
    zip.start_file(name, options)
        .map_err(|error| format!("写入压缩包失败：{error}"))?;
    let mut file = File::open(source).map_err(|error| format!("无法读取文件：{error}"))?;
    let mut total = 0u64;
    let mut buffer = [0u8; 256 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("读取文件失败：{error}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        zip.write_all(&buffer[..read])
            .map_err(|error| format!("写入压缩包失败：{error}"))?;
        total += read as u64;
    }
    Ok(total)
}

fn checkpoint(conn: &Connection) -> Result<(), String> {
    conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
        .map(|_| ())
        .map_err(|error| format!("整理数据库失败：{error}"))
}

fn read_manifest(archive: &mut ZipArchive<File>) -> Result<BackupManifest, BackupError> {
    let mut entry = archive
        .by_name(MANIFEST)
        .map_err(|error| BackupError::new(BackupErrorCode::InvalidArchive, error.to_string()))?;
    let mut text = String::new();
    entry
        .read_to_string(&mut text)
        .map_err(|error| BackupError::new(BackupErrorCode::InvalidArchive, error.to_string()))?;
    drop(entry);
    let manifest: BackupManifest = serde_json::from_str(&text)
        .map_err(|error| BackupError::new(BackupErrorCode::InvalidArchive, error.to_string()))?;
    if manifest.format_version != FORMAT_VERSION {
        let code = if manifest.format_version > FORMAT_VERSION {
            BackupErrorCode::NewerVersion
        } else {
            BackupErrorCode::InvalidArchive
        };
        return Err(BackupError::new(
            code,
            format!(
                "不支持的备份格式 {}，当前应用支持 {FORMAT_VERSION}",
                manifest.format_version
            ),
        ));
    }
    Ok(manifest)
}

fn verify_entries(archive: &mut ZipArchive<File>, manifest: &BackupManifest) -> Result<(), String> {
    let mut seen = HashSet::new();
    for file in &manifest.files {
        let relative = safe_relative(&file.path)?;
        if relative == Path::new(MANIFEST) || !seen.insert(file.path.clone()) {
            return Err(format!("备份清单包含重复或非法条目：{}", file.path));
        }
        let mut entry = archive
            .by_name(&file.path)
            .map_err(|_| format!("备份缺少文件：{}", file.path))?;
        if entry.is_dir() {
            return Err(format!("备份条目类型错误：{}", file.path));
        }
        if let Some(mode) = entry.unix_mode() {
            if mode & 0o170000 == 0o120000 {
                return Err(format!("备份包含符号链接：{}", file.path));
            }
        }
        let mut hasher = Sha256::new();
        let mut total = 0u64;
        let mut buffer = [0u8; 256 * 1024];
        loop {
            let read = entry
                .read(&mut buffer)
                .map_err(|error| format!("读取备份条目失败：{error}"))?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
            total += read as u64;
        }
        if total != file.size {
            return Err(format!("备份文件大小不符：{}", file.path));
        }
        if hex::encode(hasher.finalize()) != file.sha256 {
            return Err(format!("备份文件校验失败：{}", file.path));
        }
    }
    Ok(())
}

fn validate_database(path: &Path) -> Result<(i64, i64, i64, i64), BackupError> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| format!("打开备份数据库失败：{error}"))?;
    let integrity: String = conn
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(|error| format!("校验备份数据库失败：{error}"))?;
    if integrity.to_ascii_lowercase() != "ok" {
        return Err(BackupError::new(
            BackupErrorCode::Integrity,
            format!("备份数据库损坏：{integrity}"),
        ));
    }
    let schema = db::schema_version(&conn)?;
    if schema > db::SCHEMA_VERSION {
        return Err(BackupError::new(
            BackupErrorCode::NewerVersion,
            format!(
                "备份数据库版本 {schema} 高于当前应用支持的 {}，请升级应用后再恢复",
                db::SCHEMA_VERSION
            ),
        ));
    }
    let count = |table: &str| -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .unwrap_or(0)
    };
    Ok((
        schema,
        count("books"),
        count("annotations"),
        count("bookmarks"),
    ))
}

fn extract_library_db(
    archive: &mut ZipArchive<File>,
    manifest: &BackupManifest,
    destination: &Path,
) -> Result<PathBuf, String> {
    if !manifest.files.iter().any(|file| file.path == "library.db") {
        return Err("备份缺少数据库快照".to_string());
    }
    let mut entry = archive
        .by_name("library.db")
        .map_err(|_| "备份缺少数据库快照".to_string())?;
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建临时目录失败：{error}"))?;
    }
    let mut output =
        File::create(destination).map_err(|error| format!("写入临时文件失败：{error}"))?;
    std::io::copy(&mut entry, &mut output).map_err(|error| format!("解压数据库失败：{error}"))?;
    output
        .sync_all()
        .map_err(|error| format!("写入临时文件失败：{error}"))?;
    Ok(destination.to_path_buf())
}

fn staging_directory(data_dir: &Path, folder: &str) -> std::io::Result<tempfile::TempDir> {
    let root = data_dir.join(folder);
    fs::create_dir_all(&root)?;
    tempfile::tempdir_in(root)
}

pub(crate) fn create(state: &AppState, destination: &Path) -> Result<BackupSummary, BackupError> {
    let staging = staging_directory(&state.data_dir, ".backup")
        .map_err(|error| format!("创建备份临时目录失败：{error}"))?;
    let _gate = state
        .plugin_data_gate
        .read()
        .map_err(|_| "插件数据忙".to_string())?;

    let snapshot = staging.path().join("library.db");
    {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        checkpoint(&conn)?;
        let page_count: i64 = conn
            .query_row("PRAGMA page_count", [], |row| row.get(0))
            .map_err(|error| format!("读取数据库大小失败：{error}"))?;
        let page_size: i64 = conn
            .query_row("PRAGMA page_size", [], |row| row.get(0))
            .map_err(|error| format!("读取数据库页大小失败：{error}"))?;
        let estimate = page_count.max(0) as u64 * page_size.max(0) as u64;
        ensure_space(&state.data_dir, estimate, "数据库快照")?;
        conn.execute("VACUUM INTO ?1", [snapshot.to_string_lossy().to_string()])
            .map_err(|error| format!("导出数据库快照失败：{error}"))?;
    }

    let plugin_entries = crate::plugin_store::backup_entries(&state.data_dir, staging.path())?;
    let plugin_bytes = plugin_entries
        .iter()
        .map(|(_, path)| fs::metadata(path).map(|meta| meta.len()).unwrap_or(0))
        .sum::<u64>();
    let manifest = BackupManifest {
        format_version: FORMAT_VERSION,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        schema_version: db::SCHEMA_VERSION,
        created_at: now_ms(),
        files: collect_files(&state.data_dir)?,
    };

    let (_, book_count, annotation_count, bookmark_count) = validate_database(&snapshot)?;

    let partial = destination.with_extension("zip.part");
    let snapshot_size = fs::metadata(&snapshot)
        .map(|metadata| metadata.len())
        .unwrap_or(0);
    let destination_dir = destination
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(destination_dir).map_err(|error| format!("创建备份目录失败：{error}"))?;
    let estimated_total =
        snapshot_size + plugin_bytes + manifest.files.iter().map(|file| file.size).sum::<u64>();
    ensure_space(destination_dir, estimated_total, "备份文件")?;
    let result = (|| -> Result<(), String> {
        let output =
            File::create(&partial).map_err(|error| format!("创建备份文件失败：{error}"))?;
        let mut zip = ZipWriter::new(output);
        let (sha256, size) = sha256_file(&snapshot)?;
        let mut hasher = Sha256::new();
        let written = add_file(&mut zip, &snapshot, "library.db", &mut hasher)?;
        if written != size || hex::encode(hasher.finalize()) != sha256 {
            return Err("数据库快照写入校验失败".to_string());
        }
        let mut files = vec![BackupFile {
            path: "library.db".to_string(),
            sha256,
            size,
        }];
        for file in &manifest.files {
            let mut hasher = Sha256::new();
            let written = add_file(
                &mut zip,
                &state.data_dir.join(&file.path),
                &file.path,
                &mut hasher,
            )?;
            if written != file.size || hex::encode(hasher.finalize()) != file.sha256 {
                return Err(format!("备份文件写入校验失败：{}", file.path));
            }
            files.push(file.clone());
        }
        for (name, source) in &plugin_entries {
            let (sha256, size) = sha256_file(source)?;
            let mut hasher = Sha256::new();
            let written = add_file(&mut zip, source, name, &mut hasher)?;
            if written != size || hex::encode(hasher.finalize()) != sha256 {
                return Err(format!("插件数据写入校验失败：{name}"));
            }
            files.push(BackupFile {
                path: name.clone(),
                sha256,
                size,
            });
        }
        let mut full = manifest.clone();
        full.files = files;
        let text = serde_json::to_string_pretty(&full)
            .map_err(|error| format!("生成备份清单失败：{error}"))?;
        zip.start_file(
            MANIFEST,
            SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
        )
        .map_err(|error| format!("写入备份清单失败：{error}"))?;
        zip.write_all(text.as_bytes())
            .map_err(|error| format!("写入备份清单失败：{error}"))?;
        let output = zip
            .finish()
            .map_err(|error| format!("完成备份失败：{error}"))?;
        output
            .sync_all()
            .map_err(|error| format!("写入备份文件失败：{error}"))?;
        fs::rename(&partial, destination).map_err(|error| format!("保存备份失败：{error}"))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&partial);
    }
    result?;

    Ok(BackupSummary {
        format_version: FORMAT_VERSION,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        schema_version: db::SCHEMA_VERSION,
        created_at: manifest.created_at,
        file_count: manifest.files.len() + plugin_entries.len() + 1,
        total_bytes: manifest.files.iter().map(|file| file.size).sum::<u64>()
            + plugin_bytes
            + snapshot_size,
        book_count,
        annotation_count,
        bookmark_count,
    })
}

fn verified_archive(source: &Path) -> Result<(ZipArchive<File>, BackupManifest), BackupError> {
    let file = File::open(source)
        .map_err(|error| BackupError::new(BackupErrorCode::Unreadable, error.to_string()))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|error| BackupError::new(BackupErrorCode::InvalidArchive, error.to_string()))?;
    let manifest = read_manifest(&mut archive)?;
    verify_entries(&mut archive, &manifest)
        .map_err(|error| BackupError::new(BackupErrorCode::Integrity, error))?;
    Ok((archive, manifest))
}

pub(crate) fn inspect(state: &AppState, source: &Path) -> Result<BackupSummary, BackupError> {
    let (mut archive, manifest) = verified_archive(source)?;

    let staging = staging_directory(&state.data_dir, ".inspect")
        .map_err(|error| format!("创建预览临时目录失败：{error}"))?;
    let snapshot = staging.path().join("library.db");
    extract_library_db(&mut archive, &manifest, &snapshot)?;
    let (schema, book_count, annotation_count, bookmark_count) = validate_database(&snapshot)?;

    Ok(BackupSummary {
        format_version: manifest.format_version,
        app_version: manifest.app_version,
        schema_version: schema,
        created_at: manifest.created_at,
        file_count: manifest.files.len(),
        total_bytes: manifest.files.iter().map(|file| file.size).sum(),
        book_count,
        annotation_count,
        bookmark_count,
    })
}

fn extract_all(
    archive: &mut ZipArchive<File>,
    manifest: &BackupManifest,
    destination: &Path,
) -> Result<(), String> {
    for file in &manifest.files {
        let relative = safe_relative(&file.path)?;
        let mut entry = archive
            .by_name(&file.path)
            .map_err(|_| format!("备份缺少文件：{}", file.path))?;
        if entry.is_dir() {
            return Err(format!("备份条目类型错误：{}", file.path));
        }
        if let Some(mode) = entry.unix_mode() {
            if mode & 0o170000 == 0o120000 {
                return Err(format!("备份包含符号链接：{}", file.path));
            }
        }
        let output_path = destination.join(&relative);
        if let Some(parent) = output_path.parent() {
            fs::create_dir_all(parent).map_err(|error| format!("创建解压目录失败：{error}"))?;
        }
        let mut output =
            File::create(&output_path).map_err(|error| format!("写入解压文件失败：{error}"))?;
        let mut hasher = Sha256::new();
        let mut total = 0u64;
        let mut buffer = [0u8; 256 * 1024];
        loop {
            let read = entry
                .read(&mut buffer)
                .map_err(|error| format!("读取备份条目失败：{error}"))?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
            output
                .write_all(&buffer[..read])
                .map_err(|error| format!("写入解压文件失败：{error}"))?;
            total += read as u64;
        }
        output
            .sync_all()
            .map_err(|error| format!("写入解压文件失败：{error}"))?;
        if total != file.size || hex::encode(hasher.finalize()) != file.sha256 {
            return Err(format!("备份文件校验失败：{}", file.path));
        }
    }
    Ok(())
}

fn rollback(data_dir: &Path, id: &str) -> Vec<String> {
    let mut errors = Vec::new();
    let suffix = format!(".bak-{id}");
    for name in [
        "glossa.sqlite3",
        "glossa.sqlite3-wal",
        "glossa.sqlite3-shm",
        "books",
        "covers",
        "dicts",
        "plugin-data",
    ] {
        let backup = data_dir.join(format!("{name}{suffix}"));
        // 没有 .bak 说明这一项还没被移走，动目标文件只会丢数据。
        if !backup.exists() {
            continue;
        }
        let target = data_dir.join(name);
        if target.exists() {
            let removed = if target.is_dir() {
                fs::remove_dir_all(&target)
            } else {
                fs::remove_file(&target)
            };
            if let Err(error) = removed {
                errors.push(format!("清理 {name} 失败：{error}"));
                continue;
            }
        }
        if let Err(error) = fs::rename(&backup, &target) {
            errors.push(format!("恢复 {name} 失败：{error}"));
        }
    }
    errors
}

pub(crate) fn restore(state: &AppState, source: &Path) -> Result<BackupSummary, BackupError> {
    let summary = inspect(state, source)?;
    let (mut archive, manifest) = verified_archive(source)?;

    let id = new_id();
    let staging = staging_directory(&state.data_dir, ".restore")
        .map_err(|error| format!("创建恢复临时目录失败：{error}"))?;
    extract_all(&mut archive, &manifest, staging.path())?;

    let staged_db = staging.path().join("library.db");
    if !staged_db.is_file() {
        return Err(BackupError::new(
            BackupErrorCode::InvalidArchive,
            "备份缺少数据库快照",
        ));
    }
    validate_database(&staged_db)?;

    // 旧备份没有插件数据条目：保持现有 plugin-data 不动，避免恢复时误清用户资产。
    let has_plugin_data = manifest
        .files
        .iter()
        .any(|file| file.path.starts_with("plugin-data/"));
    let mut names = vec![
        "glossa.sqlite3",
        "glossa.sqlite3-wal",
        "glossa.sqlite3-shm",
        "books",
        "covers",
        "dicts",
    ];
    if has_plugin_data {
        names.push("plugin-data");
    }
    let _gate = state
        .plugin_data_gate
        .write()
        .map_err(|_| "插件数据忙".to_string())?;

    let mut guard = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    checkpoint(&guard)?;
    let placeholder =
        Connection::open_in_memory().map_err(|error| format!("重置数据库连接失败：{error}"))?;
    let marker_path = state.data_dir.join(MARKER);
    write_restore_marker(staging.path(), &marker_path, &id)
        .map_err(|error| BackupError::new(BackupErrorCode::RestoreMarker, error.to_string()))?;

    // WAL 模式下关闭连接会按路径清理 -wal/-shm。必须先把旧连接断开再换文件，
    // 否则旧连接关闭时可能动到换入新库的 WAL 文件。
    let previous = std::mem::replace(&mut *guard, placeholder);
    drop(previous);

    let suffix = format!(".bak-{id}");
    let mut failure: Option<String> = None;
    for name in names.iter().copied() {
        let current = state.data_dir.join(name);
        if !current.exists() {
            continue;
        }
        let backup = state.data_dir.join(format!("{name}{suffix}"));
        match fs::rename(&current, &backup) {
            Ok(()) => {}
            Err(error) => {
                failure = Some(format!("暂存 {name} 失败：{error}"));
                break;
            }
        }
    }
    if failure.is_none() {
        if let Err(error) = fs::rename(&staged_db, state.data_dir.join("glossa.sqlite3")) {
            failure = Some(format!("写入新数据库失败：{error}"));
        }
    }
    if failure.is_none() {
        for name in ["books", "covers", "dicts"] {
            let from = staging.path().join(name);
            let to = state.data_dir.join(name);
            if from.is_dir() {
                if let Err(error) = fs::rename(&from, &to) {
                    failure = Some(format!("写入 {name} 失败：{error}"));
                    break;
                }
            } else if let Err(error) = fs::create_dir_all(&to) {
                failure = Some(format!("创建 {name} 目录失败：{error}"));
                break;
            }
        }
    }
    if failure.is_none() && has_plugin_data {
        let from = staging.path().join("plugin-data");
        match fs::rename(&from, state.data_dir.join("plugin-data")) {
            Ok(()) => {}
            Err(error) => failure = Some(format!("写入 plugin-data 失败：{error}")),
        }
    }

    if failure.is_none() {
        match db::open(&state.db_path) {
            Ok(connection) => {
                *guard = connection;
            }
            Err(error) => failure = Some(format!("打开恢复后的数据库失败：{error}")),
        }
    }

    if let Some(error) = failure {
        let mut errors = rollback(&state.data_dir, &id);
        match db::open(&state.db_path) {
            Ok(connection) => *guard = connection,
            Err(open_error) => errors.push(format!("重新打开数据库失败：{open_error}")),
        }
        drop(guard);
        let _ = fs::remove_file(&marker_path);
        let detail = if errors.is_empty() {
            "已回滚到恢复前状态".to_string()
        } else {
            format!("回滚时出现问题：{}", errors.join("；"))
        };
        return Err(format!("{error}；{detail}").into());
    }

    // 先删标记再删旧库备份：中途崩溃最多残留 .bak，不会把成功的恢复回滚掉。
    let _ = fs::remove_file(&marker_path);
    for name in names.iter().copied() {
        let backup = state.data_dir.join(format!("{name}{suffix}"));
        if !backup.exists() {
            continue;
        }
        let _ = if backup.is_dir() {
            fs::remove_dir_all(&backup)
        } else {
            fs::remove_file(&backup)
        };
    }
    Ok(summary)
}

fn write_restore_marker(staging: &Path, marker_path: &Path, id: &str) -> std::io::Result<()> {
    let mut marker = tempfile::NamedTempFile::new_in(staging)?;
    serde_json::to_writer(&mut marker, &RestoreMarker { id: id.to_string() })?;
    marker.as_file().sync_all()?;
    marker.persist_noclobber(marker_path)?;
    Ok(())
}

pub fn recover_interrupted(data_dir: &Path) {
    let marker_path = data_dir.join(MARKER);
    let Ok(text) = fs::read_to_string(&marker_path) else {
        return;
    };
    let Ok(marker) = serde_json::from_str::<RestoreMarker>(&text) else {
        let _ = fs::remove_file(&marker_path);
        return;
    };
    let errors = rollback(data_dir, &marker.id);
    if !errors.is_empty() {
        eprintln!("恢复中断回滚失败：{}", errors.join("；"));
    }
    let _ = fs::remove_file(&marker_path);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_paths_that_escape_the_archive() {
        assert!(safe_relative("../outside").is_err());
        assert!(safe_relative("/etc/passwd").is_err());
        assert!(safe_relative("books/../../x").is_err());
        assert!(safe_relative("other/file").is_err());
        assert!(safe_relative("books/chapter.epub").is_ok());
        assert!(safe_relative("library.db").is_ok());
    }

    fn test_state(root: &Path) -> AppState {
        let data_dir = root.join("data");
        fs::create_dir_all(data_dir.join("books")).unwrap();
        fs::create_dir_all(data_dir.join("covers")).unwrap();
        fs::create_dir_all(data_dir.join("dicts")).unwrap();
        let db_path = data_dir.join("glossa.sqlite3");
        let connection = db::open(&db_path).unwrap();
        AppState {
            db: std::sync::Mutex::new(connection),
            data_dir: data_dir.clone(),
            db_path,
            books_dir: data_dir.join("books"),
            covers_dir: data_dir.join("covers"),
            resource_dir: root.join("resources"),
            plugin_storage: std::sync::Mutex::new(()),
            plugin_data_gate: std::sync::RwLock::new(()),
        }
    }

    fn sha(bytes: &[u8]) -> String {
        let mut hasher = Sha256::new();
        hasher.update(bytes);
        hex::encode(hasher.finalize())
    }

    fn write_archive(path: &Path, entries: &[(&str, &[u8])]) {
        let file = File::create(path).unwrap();
        let mut zip = ZipWriter::new(file);
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .unix_permissions(0o644);
        for (name, bytes) in entries {
            zip.start_file(*name, options).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }

    fn stack_archive(path: &Path, file: BackupFile, content: &[u8]) {
        let manifest = BackupManifest {
            format_version: FORMAT_VERSION,
            app_version: "test".to_string(),
            schema_version: db::SCHEMA_VERSION,
            created_at: 0,
            files: vec![file],
        };
        let text = serde_json::to_vec(&manifest).unwrap();
        write_archive(
            path,
            &[("manifest.json", &text), ("books/one.epub", content)],
        );
    }

    #[test]
    fn rejects_tampered_archive() {
        let root = std::env::temp_dir().join(format!("glossa-backup-tamper-{}", new_id()));
        let state = test_state(&root);
        let archive = root.join("tampered.zip");
        stack_archive(
            &archive,
            BackupFile {
                path: "books/one.epub".to_string(),
                sha256: sha(b"good"),
                size: 4,
            },
            b"bad!",
        );
        let error = inspect(&state, &archive).unwrap_err();
        assert_eq!(error.code, BackupErrorCode::Integrity);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn rejected_future_database_does_not_leave_a_preview_copy() {
        let root = tempfile::tempdir().unwrap();
        let state = test_state(root.path());
        let future_db = root.path().join("future.sqlite3");
        let next_version = db::SCHEMA_VERSION + 1;
        {
            let connection = db::open(&future_db).unwrap();
            connection
                .execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, 0)",
                    [next_version],
                )
                .unwrap();
            checkpoint(&connection).unwrap();
        }
        let data = fs::read(&future_db).unwrap();
        let manifest = serde_json::to_vec(&BackupManifest {
            format_version: FORMAT_VERSION,
            app_version: "test".to_string(),
            schema_version: next_version,
            created_at: 0,
            files: vec![BackupFile {
                path: "library.db".to_string(),
                sha256: sha(&data),
                size: data.len() as u64,
            }],
        })
        .unwrap();
        let archive = root.path().join("future.zip");
        write_archive(&archive, &[(MANIFEST, &manifest), ("library.db", &data)]);

        let error = inspect(&state, &archive).unwrap_err();
        assert_eq!(error.code, BackupErrorCode::NewerVersion);
        assert!(fs::read_dir(state.data_dir.join(".inspect"))
            .unwrap()
            .next()
            .is_none());
    }

    #[test]
    fn failure_to_record_restore_keeps_the_live_library_open() {
        let root = tempfile::tempdir().unwrap();
        let state = test_state(root.path());
        let archive = root.path().join("library.zip");
        create(&state, &archive).unwrap();
        let marker = state.data_dir.join(MARKER);
        fs::create_dir(&marker).unwrap();

        let error = restore(&state, &archive).unwrap_err();
        assert_eq!(error.code, BackupErrorCode::RestoreMarker);
        assert_eq!(
            db::schema_version(&state.db.lock().unwrap()).unwrap(),
            db::SCHEMA_VERSION
        );
        assert!(marker.is_dir());
        assert!(fs::read_dir(state.data_dir.join(".restore"))
            .unwrap()
            .next()
            .is_none());
    }

    #[test]
    fn rejects_archive_with_escaping_path() {
        let root = std::env::temp_dir().join(format!("glossa-backup-escape-{}", new_id()));
        let state = test_state(&root);
        let archive = root.join("escape.zip");
        stack_archive(
            &archive,
            BackupFile {
                path: "../outside.epub".to_string(),
                sha256: sha(b"bad"),
                size: 3,
            },
            b"bad",
        );
        let error = inspect(&state, &archive).unwrap_err();
        assert_eq!(error.code, BackupErrorCode::Integrity);
        assert!(error.detail.contains("非法路径"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn rollback_restores_only_staged_entries() {
        let root = std::env::temp_dir().join(format!("glossa-backup-rollback-{}", new_id()));
        let data = root.join("data");
        fs::create_dir_all(data.join("books")).unwrap();
        fs::write(data.join("books").join("new.txt"), b"new").unwrap();
        fs::create_dir_all(data.join("books.bak-x")).unwrap();
        fs::write(data.join("books.bak-x").join("old.txt"), b"old").unwrap();
        fs::create_dir_all(data.join("covers")).unwrap();
        fs::write(data.join("covers").join("keep.png"), b"keep").unwrap();

        let errors = rollback(&data, "x");
        assert!(errors.is_empty(), "{errors:?}");
        assert!(data.join("books").join("old.txt").exists());
        assert!(!data.join("books").join("new.txt").exists());
        assert!(data.join("covers").join("keep.png").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn backup_and_restore_roundtrip() {
        let root = std::env::temp_dir().join(format!("glossa-backup-{}", new_id()));
        let data_dir = root.join("data");
        fs::create_dir_all(data_dir.join("books")).unwrap();
        fs::create_dir_all(data_dir.join("covers")).unwrap();
        fs::create_dir_all(data_dir.join("dicts")).unwrap();
        fs::write(data_dir.join("books").join("one.epub"), b"book").unwrap();
        fs::write(data_dir.join("covers").join("one.png"), b"cover").unwrap();
        let db_path = data_dir.join("glossa.sqlite3");
        let connection = db::open(&db_path).unwrap();
        db::set_setting(
            &connection,
            "ui.theme",
            "global",
            &serde_json::json!("dark"),
        )
        .unwrap();
        db::insert_book(
            &connection,
            &db::NewBook {
                id: "b1",
                title: "测试书",
                author: Some("作者"),
                language: Some("zh"),
                format: "epub",
                file_hash: "hash",
                file_name: "one.epub",
                cover_name: None,
                created_at: 1,
            },
        )
        .unwrap();
        db::save_progress(&connection, "b1", Some("cfi-1"), 0.42, Some(5)).unwrap();
        db::set_book_shelf_flag(&connection, "b1", db::BookShelfFlag::Favorite, true).unwrap();
        db::set_book_shelf_flag(&connection, "b1", db::BookShelfFlag::ReadLater, true).unwrap();
        db::save_passage(
            &connection,
            db::NewSavedPassage {
                book_id: "b1".into(),
                cfi: "cfi-1".into(),
                quote: "收藏原句".into(),
                section: 0,
                fraction: 0.42,
                chapter: None,
                language: Some("zh".into()),
                anchor: None,
                anchor_kind: None,
            },
        )
        .unwrap();
        db::insert_annotation(
            &connection,
            &db::NewAnnotation {
                book_id: "b1",
                cfi: "cfi-1",
                section: 0,
                fraction: 0.42,
                chapter: None,
                quote: "原文",
                quote_prefix: None,
                quote_suffix: None,
                kind: "highlight",
                style: "highlight",
                color: "yellow",
                note: Some("笔记"),
                anchor: None,
                anchor_kind: None,
            },
        )
        .unwrap();

        // 三期学习数据必须随库快照一起备份/恢复，不做二次导出。
        connection
            .execute(
                "INSERT INTO entities (id, canonical_name, type, created_at, updated_at)
                 VALUES ('e1', '概念', 'concept', 0, 0)",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO mastery (entity_id, value, confidence, state, evidence_count,
                    decay_params_json, model_version, updated_at)
                 VALUES ('e1', 60, 0.5, 'learning', 1, '{}', 1, 0)",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO review_items (id, entity_id, book_id, state, due_at,
                    interval_days, ease, reps, lapses, fsrs_json, params_version, paused,
                    updated_at)
                 VALUES ('r1', 'e1', 'b1', 'new', 0, 0, 0, 0, 0, '{}', 1, 0, 0)",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO learning_sessions (id, kind, book_id, status, draft,
                    rubric_version, prompt_version, created_at, updated_at)
                 VALUES ('s1', 'feynman', 'b1', 'draft', '讲述稿', 1, 1, 0, 0)",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO learning_turns (id, session_id, role, content, created_at)
                 VALUES ('t1', 's1', 'user', '第一句', 0)",
                [],
            )
            .unwrap();

        let state = AppState {
            db: std::sync::Mutex::new(connection),
            data_dir: data_dir.clone(),
            db_path: db_path.clone(),
            books_dir: data_dir.join("books"),
            covers_dir: data_dir.join("covers"),
            resource_dir: root.join("resources"),
            plugin_storage: std::sync::Mutex::new(()),
            plugin_data_gate: std::sync::RwLock::new(()),
        };
        let archive = root.join("library.zip");
        let created = create(&state, &archive).unwrap();
        assert_eq!(created.file_count, 3);
        assert_eq!(
            fs::read(data_dir.join("books").join("one.epub")).unwrap(),
            b"book"
        );

        fs::remove_file(data_dir.join("books").join("one.epub")).unwrap();
        fs::write(data_dir.join("books").join("two.epub"), b"extra").unwrap();
        {
            let conn = state.db.lock().unwrap();
            db::set_setting(&conn, "ui.theme", "global", &serde_json::json!("light")).unwrap();
            db::set_book_shelf_flag(&conn, "b1", db::BookShelfFlag::Favorite, false).unwrap();
            let passages = db::list_saved_passages(&conn).unwrap();
            db::remove_saved_passage(&conn, &passages[0].id).unwrap();
        }

        let inspected = inspect(&state, &archive).unwrap();
        assert_eq!(inspected.created_at, created.created_at);
        restore(&state, &archive).unwrap();

        assert_eq!(
            fs::read(data_dir.join("books").join("one.epub")).unwrap(),
            b"book"
        );
        assert!(!data_dir.join("books").join("two.epub").exists());
        let conn = state.db.lock().unwrap();
        let payload = db::get_settings(&conn, None).unwrap();
        assert_eq!(
            payload.global.get("ui.theme"),
            Some(&serde_json::json!("dark"))
        );
        let progress = db::get_progress(&conn, "b1").unwrap().unwrap();
        assert!((progress.fraction - 0.42).abs() < f64::EPSILON);
        let book = db::get_book(&conn, "b1").unwrap().unwrap();
        assert!(book.favorite && book.read_later);
        let passages = db::list_saved_passages(&conn).unwrap();
        assert_eq!(passages.len(), 1);
        assert_eq!(passages[0].quote, "收藏原句");
        assert_eq!(passages[0].cfi, "cfi-1");
        let annotations = db::list_annotations(&conn, "b1").unwrap();
        assert_eq!(annotations.len(), 1);
        assert_eq!(annotations[0].quote, "原文");
        assert_eq!(annotations[0].note.as_deref(), Some("笔记"));

        let mastery: f64 = conn
            .query_row(
                "SELECT value FROM mastery WHERE entity_id = 'e1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!((mastery - 60.0).abs() < f64::EPSILON);
        let review_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM review_items WHERE entity_id = 'e1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(review_count, 1);
        let draft: String = conn
            .query_row(
                "SELECT draft FROM learning_sessions WHERE id = 's1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(draft, "讲述稿");
        let turn_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM learning_turns WHERE session_id = 's1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(turn_count, 1);
        drop(conn);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn backup_preserves_trashed_book_and_its_reading_data() {
        let root = std::env::temp_dir().join(format!("glossa-backup-trash-{}", new_id()));
        fs::create_dir_all(&root).unwrap();
        let state = test_state(&root);
        let file = state.books_dir.join("b1.txt");
        fs::write(&file, b"book in trash").unwrap();
        let archive = root.join("trash.zip");
        {
            let conn = state.db.lock().unwrap();
            db::insert_book(
                &conn,
                &db::NewBook {
                    id: "b1",
                    title: "Trashed book",
                    author: None,
                    language: None,
                    format: "txt",
                    file_hash: "hash",
                    file_name: "b1.txt",
                    cover_name: None,
                    created_at: 1,
                },
            )
            .unwrap();
            db::save_progress(&conn, "b1", Some("cfi-1"), 0.42, Some(5)).unwrap();
            db::insert_bookmark(
                &conn,
                &db::NewBookmark {
                    book_id: "b1",
                    cfi: "cfi-1",
                    fraction: 0.42,
                    chapter: None,
                    label: "Mark",
                },
            )
            .unwrap();
            db::trash_book(&conn, "b1").unwrap();
        }

        create(&state, &archive).unwrap();
        crate::book_files::delete_book_inner(&state, "b1").unwrap();
        assert!(!file.exists());
        restore(&state, &archive).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"book in trash");
        let conn = state.db.lock().unwrap();
        assert!(db::list_books(&conn).unwrap().is_empty());
        assert_eq!(db::list_trashed_books(&conn).unwrap()[0].book.id, "b1");
        let book = db::restore_trashed_book(&conn, "b1").unwrap();
        assert_eq!(book.cfi.as_deref(), Some("cfi-1"));
        assert_eq!(
            db::get_progress(&conn, "b1").unwrap().unwrap().stable_page,
            Some(5)
        );
        assert_eq!(db::list_bookmarks(&conn, "b1").unwrap()[0].label, "Mark");
        drop(conn);
        let _ = fs::remove_dir_all(root);
    }

    fn install_plugin(data_dir: &Path, id: &str) {
        let version = "1.0.0";
        let root = data_dir.join("plugins").join(id).join(version);
        fs::create_dir_all(&root).unwrap();
        fs::write(
            root.join("manifest.json"),
            serde_json::to_vec(&serde_json::json!({
                "id": id,
                "version": version,
                "permissions": { "required": ["storage:sql"] },
                "storage": { "sqlite": { "quotaMb": 8 } }
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(
            data_dir.join("plugins.lock.json"),
            serde_json::to_vec(&serde_json::json!({
                "version": 1,
                "plugins": { id: { "activeVersion": version } }
            }))
            .unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn backs_up_and_restores_plugin_data() {
        let root = std::env::temp_dir().join(format!("glossa-backup-plugin-{}", new_id()));
        fs::create_dir_all(&root).unwrap();
        let state = test_state(&root);
        let data_dir = state.data_dir.clone();
        let id = "com.example.notes";
        install_plugin(&data_dir, id);
        crate::plugin_store::exec(
            &data_dir,
            id,
            "CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT)",
            &[],
        )
        .unwrap();
        crate::plugin_store::exec(
            &data_dir,
            id,
            "INSERT INTO notes (title) VALUES ('备份前')",
            &[],
        )
        .unwrap();
        crate::plugins::storage_set(&data_dir, id, "kind", serde_json::json!("示例数据")).unwrap();

        let archive = root.join("library.zip");
        create(&state, &archive).unwrap();

        crate::plugin_store::exec(
            &data_dir,
            id,
            "INSERT INTO notes (title) VALUES ('备份后')",
            &[],
        )
        .unwrap();
        crate::plugins::storage_set(&data_dir, id, "kind", serde_json::json!("已改动")).unwrap();
        restore(&state, &archive).unwrap();

        let rows = crate::plugin_store::query(&data_dir, id, "SELECT title FROM notes", &[], None)
            .unwrap();
        assert_eq!(rows.rows, vec![vec![serde_json::json!("备份前")]]);
        assert_eq!(
            crate::plugins::storage_get(&data_dir, id, "kind").unwrap(),
            Some(serde_json::json!("示例数据"))
        );
        let _ = fs::remove_dir_all(root);
    }
}

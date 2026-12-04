//! Local and cloud ingestion, staging ownership, metadata and file validation.
use crate::db;
use crate::epub;
use crate::imports::metadata::{read_extra_metadata, ExtraMetadata};
use crate::{now_millis, AppState};
use rusqlite::Connection;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

pub(crate) mod metadata;

#[cfg(test)]
mod tests;

pub(crate) const IMPORT_EXTENSIONS: &[&str] = &[
    "epub", "pdf", "txt", "mobi", "azw", "azw3", "fb2", "fbz", "cbz",
];

pub(crate) const MAX_IMPORT_BYTES: u64 = 512 * 1024 * 1024;
static STAGING_SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// Owns a private staging file until ingestion moves it into the library.
struct StagedImport(PathBuf);

impl Drop for StagedImport {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn copy_to_staging(
    source: &Path,
    books_dir: &Path,
    extension: &str,
) -> Result<StagedImport, String> {
    let input = fs::File::open(source).map_err(|error| format!("无法读取文件：{error}"))?;
    for _ in 0..32 {
        let sequence = STAGING_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let path = books_dir.join(format!(
            "import-{}-{}-{sequence}.{extension}.part",
            now_millis(),
            std::process::id()
        ));
        let mut output = match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("创建导入暂存失败：{error}")),
        };
        let staged = StagedImport(path);
        let copied = std::io::copy(&mut input.take(MAX_IMPORT_BYTES + 1), &mut output);
        drop(output);
        let copied = copied.map_err(|error| format!("复制文件失败：{error}"))?;
        if copied > MAX_IMPORT_BYTES {
            return Err("文件超过 512MB，暂不支持".to_string());
        }
        return Ok(staged);
    }
    Err("无法创建唯一的导入暂存文件，请重试".to_string())
}

pub(crate) fn import_book_path(state: &AppState, path: &str) -> Result<db::Book, String> {
    let source = PathBuf::from(path);
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| "文件没有扩展名".to_string())?;
    validate_import_extension(&extension)?;

    let metadata = fs::metadata(&source).map_err(|error| format!("无法读取文件：{error}"))?;
    if !metadata.is_file() {
        return Err("请选择一个文件".to_string());
    }
    if metadata.len() > MAX_IMPORT_BYTES {
        return Err("文件超过 512MB，暂不支持".to_string());
    }

    let hash = sha256_file(&source)?;
    {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        if let Some(existing) = db::find_by_hash(&conn, &hash)? {
            db::ensure_book_project(&conn, &existing)?;
            return db::get_book(&conn, &existing)?.ok_or_else(|| "重复书籍记录缺失".to_string());
        }
    }

    // Large file copies do not hold the database mutex. Ingestion checks the
    // hash again under the lock, so simultaneous imports still produce one row.
    let staging = copy_to_staging(&source, &state.books_dir, &extension)?;
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;

    let fallback_title = source
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("未命名");
    ingest_staged(
        &conn,
        &state.books_dir,
        &state.covers_dir,
        &staging.0,
        &extension,
        &hash,
        fallback_title,
    )
}

fn validate_import_extension(extension: &str) -> Result<(), String> {
    if IMPORT_EXTENSIONS.contains(&extension) {
        Ok(())
    } else {
        Err(format!("暂不支持 .{extension} 格式"))
    }
}

/// 本地导入与网盘下载共用的入库流程：
/// `staged` 是已经下载/复制完成、内容不会再变的文件，成功后被搬到 `books/{hash}.{ext}`。
pub(crate) fn ingest_staged(
    conn: &Connection,
    books_dir: &Path,
    covers_dir: &Path,
    staged: &Path,
    extension: &str,
    hash: &str,
    fallback_title: &str,
) -> Result<db::Book, String> {
    validate_import_extension(extension)?;
    if let Some(existing) = db::find_by_hash(conn, hash)? {
        db::ensure_book_project(conn, &existing)?;
        let _ = fs::remove_file(staged);
        return db::get_book(conn, &existing)?.ok_or_else(|| "重复书籍记录缺失".to_string());
    }

    let id = hash.to_string();
    let file_name = format!("{id}.{extension}");
    let destination = books_dir.join(&file_name);
    if destination.exists() {
        let _ = fs::remove_file(&destination);
    }
    if let Err(error) = move_file(staged, &destination) {
        let _ = fs::remove_file(staged);
        return Err(format!("保存书籍失败：{error}"));
    }

    let parsed = if extension == "epub" {
        match epub::parse(&destination) {
            Ok(parsed) => Some(parsed),
            Err(error) => {
                let _ = fs::remove_file(&destination);
                return Err(error);
            }
        }
    } else {
        None
    };
    let extra = if parsed.is_none() {
        read_extra_metadata(&destination, extension)
    } else {
        ExtraMetadata::default()
    };

    let title = parsed
        .as_ref()
        .and_then(|parsed| parsed.title.clone())
        .or(extra.title)
        .unwrap_or_else(|| fallback_title.to_string())
        .chars()
        .take(300)
        .collect::<String>();
    let author = parsed
        .as_ref()
        .and_then(|parsed| parsed.author.clone())
        .or(extra.author);
    let language = parsed
        .as_ref()
        .and_then(|parsed| parsed.language.clone())
        .or(extra.language);

    let cover = parsed
        .as_ref()
        .and_then(|parsed| {
            parsed
                .cover
                .as_ref()
                .map(|cover| (cover.extension.to_string(), cover.bytes.clone()))
        })
        .or(extra.cover);
    let cover_name = cover.and_then(|(extension, bytes)| {
        let cover_name = format!("{id}.{extension}");
        fs::write(covers_dir.join(&cover_name), &bytes)
            .ok()
            .map(|_| cover_name)
    });

    let created_at = now_millis();
    let new_book = db::NewBook {
        id: &id,
        title: &title,
        author: author.as_deref(),
        language: language.as_deref(),
        format: extension,
        file_hash: hash,
        file_name: &file_name,
        cover_name: cover_name.as_deref(),
        created_at,
    };

    match db::insert_book(conn, &new_book) {
        Ok(book) => Ok(book),
        Err(error) => {
            let _ = fs::remove_file(&destination);
            if let Some(cover_name) = &cover_name {
                let _ = fs::remove_file(covers_dir.join(cover_name));
            }
            Err(error)
        }
    }
}

/// 暂存目录与书库在同一个盘时用 rename；跨盘（用户把书库放到外置盘）退化成复制。
fn move_file(source: &Path, destination: &Path) -> std::io::Result<()> {
    match fs::rename(source, destination) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::CrossesDevices => {
            fs::copy(source, destination)?;
            fs::remove_file(source)
        }
        Err(error) => Err(error),
    }
}

pub(crate) fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|error| format!("无法打开文件：{error}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("读取文件失败：{error}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

pub(crate) fn validate_file_name(file_name: &str, id: &str) -> Result<(), String> {
    let rest = file_name
        .strip_prefix(id)
        .and_then(|value| value.strip_prefix('.'))
        .ok_or_else(|| "书籍文件记录不合法".to_string())?;
    if !IMPORT_EXTENSIONS.contains(&rest) {
        return Err("书籍文件记录不合法".to_string());
    }
    Ok(())
}

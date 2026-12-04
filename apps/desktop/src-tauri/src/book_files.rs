//! Book file lifecycle and interrupted-operation recovery.
use crate::{db, now_millis, AppState};
use crate::{origin, validate_file_name, wiki_fs};
use std::fs;
use std::path::{Path, PathBuf};

pub(crate) fn delete_book_inner(state: &AppState, id: &str) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    if !db::book_is_trashed(&conn, id)? {
        return Err("book_not_in_trash".into());
    }
    let file_name = db::file_name(&conn, id)?;
    let cover_name = db::cover_name(&conn, id)?;

    let trash = state
        .books_dir
        .parent()
        .map(|parent| {
            parent
                .join("staging")
                .join(format!("trash-{id}-{}", now_millis()))
        })
        .ok_or_else(|| "数据目录不合法".to_string())?;
    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();

    let staged = (|| -> Result<(), String> {
        if let Some(name) = file_name.as_deref() {
            if validate_file_name(name, id).is_ok() {
                stage_file(&state.books_dir.join(name), &trash.join(name), &mut moved)?;
            }
        }
        if let Some(name) = cover_name.as_deref() {
            if safe_file_name(name) {
                stage_file(
                    &state.covers_dir.join(name),
                    &trash.join(format!("cover-{name}")),
                    &mut moved,
                )?;
            }
        }
        for sidecar in [origin::file_name(id), origin::legacy_image_file_name(id)] {
            stage_file(
                &state.books_dir.join(&sidecar),
                &trash.join(&sidecar),
                &mut moved,
            )?;
        }
        Ok(())
    })();

    if let Err(error) = staged {
        restore_moved(&moved);
        let _ = fs::remove_dir_all(&trash);
        return Err(error);
    }

    match db::delete_book(&conn, id) {
        Ok(()) => {
            drop(conn);
            if let Ok(root) = wiki_fs::book_root(&state.data_dir, id) {
                let _ = fs::remove_dir_all(&root);
            }
            let _ = fs::remove_dir_all(&trash);
            Ok(())
        }
        Err(error) => {
            drop(conn);
            restore_moved(&moved);
            let _ = fs::remove_dir_all(&trash);
            Err(error)
        }
    }
}

pub(crate) fn safe_file_name(name: &str) -> bool {
    !name.is_empty() && Path::new(name).file_name().and_then(|value| value.to_str()) == Some(name)
}

/// 清理中断的导入（.part）并恢复/丢弃中断删除留下的 trash 目录。
pub(crate) fn recover_staging(
    data_dir: &Path,
    books_dir: &Path,
    covers_dir: &Path,
    conn: &rusqlite::Connection,
) {
    if let Ok(entries) = fs::read_dir(books_dir) {
        for entry in entries.flatten() {
            if entry.file_name().to_string_lossy().ends_with(".part") {
                let _ = fs::remove_file(entry.path());
            }
        }
    }

    // 网盘 dlink 与令牌都随进程失效，跨启动续传没有意义，启动时清掉半截文件。
    let _ = fs::remove_dir_all(data_dir.join("cloud-staging"));

    let staging = data_dir.join("staging");
    let Ok(entries) = fs::read_dir(&staging) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(rest) = name.strip_prefix("trash-") else {
            continue;
        };
        let Some((id, _)) = rest.rsplit_once('-') else {
            continue;
        };
        // 删书记录还在：把暂存文件搬回原位；记录已删：直接丢弃
        if let Ok(Some(file_name)) = db::file_name(conn, id) {
            let source = path.join(&file_name);
            let target = books_dir.join(&file_name);
            if source.exists() && !target.exists() {
                let _ = fs::rename(&source, &target);
            }
            if let Ok(Some(cover)) = db::cover_name(conn, id) {
                let source = path.join(format!("cover-{cover}"));
                let target = covers_dir.join(&cover);
                if source.exists() && !target.exists() {
                    let _ = fs::rename(&source, &target);
                }
            }
            for sidecar in [origin::file_name(id), origin::legacy_image_file_name(id)] {
                let source = path.join(&sidecar);
                let target = books_dir.join(&sidecar);
                if source.exists() && !target.exists() {
                    let _ = fs::rename(&source, &target);
                }
            }
        }
        let _ = fs::remove_dir_all(&path);
    }
}

pub(crate) fn stage_file(
    source: &Path,
    destination: &Path,
    moved: &mut Vec<(PathBuf, PathBuf)>,
) -> Result<(), String> {
    if !source.exists() {
        return Ok(());
    }
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建暂存目录失败：{error}"))?;
    }
    fs::rename(source, destination).map_err(|error| format!("暂存文件失败：{error}"))?;
    moved.push((source.to_path_buf(), destination.to_path_buf()));
    Ok(())
}

pub(crate) fn restore_moved(moved: &[(PathBuf, PathBuf)]) {
    for (source, destination) in moved.iter().rev() {
        let _ = fs::rename(destination, source);
    }
}

#[cfg(test)]
mod staging_tests {
    use super::*;

    #[test]
    fn recovers_interrupted_delete_and_drops_partial_imports() {
        let root = std::env::temp_dir().join(format!(
            "glossa-staging-{}-{}",
            std::process::id(),
            now_millis()
        ));
        let data_dir = root.join("data");
        let books = data_dir.join("books");
        let covers = data_dir.join("covers");
        fs::create_dir_all(&books).unwrap();
        fs::create_dir_all(&covers).unwrap();
        let conn = db::open(&data_dir.join("glossa.sqlite3")).unwrap();
        db::insert_book(
            &conn,
            &db::NewBook {
                id: "book-1",
                title: "保留的书",
                author: None,
                language: None,
                format: "epub",
                file_hash: "hash-1",
                file_name: "book-1.epub",
                cover_name: None,
                created_at: 1,
            },
        )
        .unwrap();

        fs::write(books.join("half.epub.part"), b"partial").unwrap();
        let live_trash = data_dir.join("staging").join("trash-book-1-1");
        fs::create_dir_all(&live_trash).unwrap();
        fs::write(live_trash.join("book-1.epub"), b"content").unwrap();
        let dead_trash = data_dir.join("staging").join("trash-gone-1");
        fs::create_dir_all(&dead_trash).unwrap();
        fs::write(dead_trash.join("gone.epub"), b"gone").unwrap();

        recover_staging(&data_dir, &books, &covers, &conn);

        assert_eq!(fs::read(books.join("book-1.epub")).unwrap(), b"content");
        assert!(!books.join("half.epub.part").exists());
        assert!(!live_trash.exists());
        assert!(!dead_trash.exists());
        let _ = fs::remove_dir_all(&root);
    }
}

//! Save a new copy of a library book in a different format.
use super::{conversion_for, epub_build};
use crate::{db, imports::validate_file_name, AppState};
use serde::Deserialize;
use std::env;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tempfile::{Builder, NamedTempFile, TempDir};

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Target {
    Epub,
    Md,
    Pdf,
}

impl Target {
    pub(super) fn extension(self) -> &'static str {
        match self {
            Self::Epub => "epub",
            Self::Md => "md",
            Self::Pdf => "pdf",
        }
    }
}

pub(super) fn destination(path: &Path, target: Target) -> Result<PathBuf, String> {
    if !path.is_absolute() || path.file_name().is_none() {
        return Err("请选择有效的另存位置".into());
    }
    let path = match path.extension() {
        None => path.with_extension(target.extension()),
        Some(extension) if extension.eq_ignore_ascii_case(target.extension()) => path.to_owned(),
        _ => return Err(format!("文件名应以 .{} 结尾", target.extension())),
    };
    match fs::symlink_metadata(&path) {
        Ok(_) => Err("该位置已有同名文件，请选择新的文件名".into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(path),
        Err(error) => Err(format!("检查另存位置失败：{error}")),
    }
}

pub(crate) fn save(
    state: &AppState,
    id: &str,
    path: &Path,
    target: Target,
    pdf_markdown: Option<&str>,
) -> Result<String, String> {
    let (book, source) = book_source(state, id)?;
    let kind = match book.format.as_str() {
        "md" => Some("markdown"),
        "html" => Some("html"),
        "docx" => Some("docx"),
        "epub" | "pdf" => None,
        _ => return Err("此书籍格式暂不支持转换".into()),
    };
    if book.format == target.extension() || (book.format != "pdf" && pdf_markdown.is_some()) {
        return Err("请选择不同的目标格式".into());
    }

    let path = destination(path, target)?;
    let parent = path.parent().ok_or("请选择有效的另存位置")?;
    let stage = Builder::new()
        .prefix(".glossa-conversion-")
        .tempdir_in(parent)
        .map_err(|error| format!("准备转换失败：{error}"))?;
    let output = stage
        .path()
        .join(format!("converted.{}", target.extension()));

    let mut media = None;
    if book.format == "pdf" {
        let text = pdf_markdown
            .filter(|text| !text.trim().is_empty())
            .ok_or("PDF 里没有可读的文字层")?;
        match target {
            Target::Epub => {
                let markdown = stage.path().join("source.md");
                fs::write(&markdown, text).map_err(|error| format!("暂存文字失败：{error}"))?;
                write_epub(&markdown, "markdown", &book, &output)?;
            }
            Target::Md => {
                fs::write(&output, text).map_err(|error| format!("暂存 Markdown 失败：{error}"))?;
            }
            Target::Pdf => unreachable!("source and target have already been checked"),
        }
    } else {
        let epub = if let Some(kind) = kind {
            if target == Target::Epub {
                write_epub(&source, kind, &book, &output)?;
                return publish(&output, target, &path, None);
            }
            let epub = stage.path().join("source.epub");
            write_epub(&source, kind, &book, &epub)?;
            epub
        } else {
            source
        };
        match target {
            Target::Md => media = pandoc(&epub, &output, stage.path(), parent)?,
            Target::Pdf => calibre(&epub, &output, stage.path())?,
            Target::Epub => unreachable!("source and target have already been checked"),
        }
    }
    publish(&output, target, &path, media)
}

pub(super) fn book_source(state: &AppState, id: &str) -> Result<(db::Book, PathBuf), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    db::require_active_book(&conn, id)?;
    let book = db::get_book(&conn, id)?.ok_or("书籍不存在")?;
    let file_name = db::file_name(&conn, id)?.ok_or("书籍不存在")?;
    validate_file_name(&file_name, id)?;
    Ok((book, state.books_dir.join(file_name)))
}

pub(super) fn write_epub(
    source: &Path,
    kind: &str,
    book: &db::Book,
    output: &Path,
) -> Result<(), String> {
    write_epub_with_metadata(
        source,
        kind,
        &Publication {
            title: &book.title,
            author: book.author.as_deref(),
            language: book.language.as_deref(),
            id: &book.id,
        },
        output,
    )
}

pub(super) struct Publication<'a> {
    pub title: &'a str,
    pub author: Option<&'a str>,
    pub language: Option<&'a str>,
    pub id: &'a str,
}

pub(super) fn write_epub_with_metadata(
    source: &Path,
    kind: &str,
    publication: &Publication<'_>,
    output: &Path,
) -> Result<(), String> {
    let mut content = conversion_for(source, kind)?;
    if content.chapters.is_empty() {
        return Err("文档里没有可读正文".into());
    }
    content.title = Some(publication.title.to_owned());
    content.author = publication.author.map(str::to_owned).or(content.author);
    content.language = publication.language.map(str::to_owned).or(content.language);
    content.language.get_or_insert_with(|| "und".into());
    epub_build::write(output, &content, publication.id)
}

pub(super) fn publish(
    output: &Path,
    target: Target,
    path: &Path,
    media: Option<TempDir>,
) -> Result<String, String> {
    let mut file = File::open(output).map_err(|error| format!("转换器未生成文件：{error}"))?;
    if file.metadata().map_err(|error| error.to_string())?.len() == 0 {
        return Err("转换器生成了空文件".into());
    }
    match target {
        Target::Epub => {
            crate::epub::parse(output)?;
        }
        Target::Pdf => {
            let mut header = [0; 5];
            if file.read_exact(&mut header).is_err() || &header != b"%PDF-" {
                return Err("转换结果不是有效的 PDF".into());
            }
            file = File::open(output).map_err(|error| error.to_string())?;
        }
        Target::Md => {}
    }
    let parent = path.parent().ok_or("请选择有效的另存位置")?;
    let mut pending =
        NamedTempFile::new_in(parent).map_err(|error| format!("准备另存失败：{error}"))?;
    io::copy(&mut file, &mut pending).map_err(|error| format!("写入转换结果失败：{error}"))?;
    pending
        .as_file()
        .sync_all()
        .map_err(|error| format!("保存转换结果失败：{error}"))?;
    pending.persist_noclobber(path).map_err(|failure| {
        if failure.error.kind() == io::ErrorKind::AlreadyExists {
            "该位置已有同名文件，请选择新的文件名".into()
        } else {
            format!("保存转换结果失败：{}", failure.error)
        }
    })?;
    if let Some(media) = media {
        let _ = media.keep();
    }
    Ok(path.to_string_lossy().into_owned())
}

fn pandoc(
    source: &Path,
    output: &Path,
    stage: &Path,
    parent: &Path,
) -> Result<Option<TempDir>, String> {
    let mut command = converter("pandoc", "Pandoc")?;
    let media = Builder::new()
        .prefix("glossa-media-")
        .tempdir_in(parent)
        .map_err(|error| format!("准备导出附件失败：{error}"))?;
    let folder = media.path().file_name().ok_or("无法生成附件目录")?;
    command
        .args([
            "--sandbox",
            "--from=epub",
            "--to=gfm",
            "--wrap=none",
            "--extract-media",
        ])
        .arg(folder)
        .arg("--output")
        .arg(output)
        .arg(source);
    run(&mut command, "Pandoc", stage)?;

    let extracted = stage.join(folder);
    if !extracted.is_dir() {
        return Ok(None);
    }
    for entry in fs::read_dir(extracted).map_err(|error| format!("读取附件失败：{error}"))? {
        let entry = entry.map_err(|error| format!("读取附件失败：{error}"))?;
        fs::rename(entry.path(), media.path().join(entry.file_name()))
            .map_err(|error| format!("保存附件失败：{error}"))?;
    }
    Ok(Some(media))
}

pub(super) fn calibre(source: &Path, output: &Path, stage: &Path) -> Result<(), String> {
    let mut command = converter("ebook-convert", "Calibre")?;
    command.arg(source).arg(output);
    run(&mut command, "Calibre", stage)
}

pub(crate) fn converter(executable: &str, label: &str) -> Result<Command, String> {
    let mut directories: Vec<PathBuf> = env::var_os("PATH")
        .map(|path| {
            env::split_paths(&path)
                .filter(|path| path.is_absolute())
                .collect()
        })
        .unwrap_or_default();
    if cfg!(windows) {
        for key in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
            if let Some(root) = env::var_os(key).map(PathBuf::from) {
                directories.extend(
                    [
                        "Calibre2",
                        "Pandoc",
                        "Programs/Pandoc",
                        "Microsoft/WinGet/Links",
                    ]
                    .map(|suffix| root.join(suffix)),
                );
            }
        }
    } else {
        directories.extend(
            [
                "/opt/homebrew/bin",
                "/usr/local/bin",
                "/usr/bin",
                "/Applications/calibre.app/Contents/MacOS",
            ]
            .map(PathBuf::from),
        );
    }
    if let Some(home) = env::home_dir() {
        directories.extend(
            [".local/bin", "Applications/calibre.app/Contents/MacOS"].map(|part| home.join(part)),
        );
    }
    let name = if cfg!(windows) {
        format!("{executable}.exe")
    } else {
        executable.into()
    };
    let path = directories
        .into_iter()
        .map(|directory| directory.join(&name))
        .find(|candidate| is_executable(candidate))
        .ok_or_else(|| format!("找不到 {label}（{executable}）。请安装后重试。"))?;
    Ok(Command::new(path))
}

fn is_executable(path: &Path) -> bool {
    let Ok(metadata) = path.metadata() else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    true
}

pub(super) fn run(command: &mut Command, name: &str, stage: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let result = command
        .current_dir(stage)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("无法启动 {name}：{error}"))?;
    if result.status.success() {
        return Ok(());
    }
    let detail = String::from_utf8_lossy(if result.stderr.is_empty() {
        &result.stdout
    } else {
        &result.stderr
    });
    Err(format!(
        "{name} 转换失败（{}）\n{}",
        result.status,
        detail.trim().chars().take(800).collect::<String>(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conversion_keeps_existing_output_and_rejects_invalid_pdf() {
        let folder = tempfile::tempdir().unwrap();
        let incoming = folder.path().join("pending");
        let output = folder.path().join("book.pdf");
        fs::write(&incoming, "not a PDF").unwrap();
        assert!(publish(&incoming, Target::Pdf, &output, None).is_err());
        assert!(!output.exists());

        fs::write(&incoming, "%PDF-1.7\n").unwrap();
        fs::write(&output, "keep me").unwrap();
        assert!(publish(&incoming, Target::Pdf, &output, None).is_err());
        assert_eq!(fs::read_to_string(&output).unwrap(), "keep me");
    }

    #[test]
    fn save_dialog_paths_are_checked() {
        let folder = tempfile::tempdir().unwrap();
        assert_eq!(
            destination(&folder.path().join("book"), Target::Md).unwrap(),
            folder.path().join("book.md")
        );
        assert!(destination(&folder.path().join("book.pdf"), Target::Md).is_err());
        assert!(destination(Path::new("relative.md"), Target::Md).is_err());
    }

    #[test]
    fn exports_pdf_text_as_markdown_and_reflowable_epub_without_importing_a_copy() {
        let work = tempfile::tempdir().unwrap();
        let root = work.path();
        let books_dir = root.join("books");
        fs::create_dir(&books_dir).unwrap();
        fs::write(books_dir.join("source.pdf"), b"%PDF-1.7\n").unwrap();
        let db_path = root.join("glossa.sqlite3");
        let conn = db::open(&db_path).unwrap();
        db::insert_book(
            &conn,
            &db::NewBook {
                id: "source",
                title: "图文读本",
                author: None,
                language: Some("zh-CN"),
                format: "pdf",
                file_hash: "source",
                file_name: "source.pdf",
                cover_name: None,
                created_at: 0,
            },
        )
        .unwrap();
        let state = AppState {
            db: std::sync::Mutex::new(conn),
            data_dir: root.to_owned(),
            db_path,
            books_dir,
            covers_dir: root.join("covers"),
            resource_dir: root.join("resources"),
            plugin_storage: std::sync::Mutex::new(()),
            plugin_data_gate: std::sync::RwLock::new(()),
        };
        let text = "# 第一章\n\n这里是正文。\n\n# 第二章\n\n这是第二段。\n";
        let markdown = root.join("输出.md");
        let epub = root.join("输出.epub");
        save(&state, "source", &markdown, Target::Md, Some(text)).unwrap();
        save(&state, "source", &epub, Target::Epub, Some(text)).unwrap();
        assert_eq!(fs::read_to_string(markdown).unwrap(), text);
        assert_eq!(
            crate::epub::parse(&epub).unwrap().title.as_deref(),
            Some("图文读本")
        );
        let mut zip = zip::ZipArchive::new(File::open(epub).unwrap()).unwrap();
        let mut nav = String::new();
        zip.by_name("OEBPS/nav.xhtml")
            .unwrap()
            .read_to_string(&mut nav)
            .unwrap();
        assert!(nav.contains("第一章") && nav.contains("第二章"));
        assert_eq!(db::list_books(&state.db.lock().unwrap()).unwrap().len(), 1);
    }
}

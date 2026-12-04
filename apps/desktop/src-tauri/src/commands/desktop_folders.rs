//! Desktop implementation of the reader folder picker, scan and import preview.
use crate::{imports, AppState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Manager, Window};
use tauri_plugin_dialog::DialogExt;

const MAX_FOLDERS: usize = 24;
const MAX_VISITED: usize = 25_000;
const MAX_DEPTH: usize = 24;
const PAGE_SIZE: usize = 100;

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub(super) struct ScanOptions {
    pub formats: Vec<String>,
    pub excluded: Vec<String>,
}

impl Default for ScanOptions {
    fn default() -> Self {
        Self {
            formats: super::reader_platform::DEFAULT_SCAN_FORMATS
                .map(str::to_owned)
                .into(),
            excluded: Vec::new(),
        }
    }
}

#[derive(Default, Deserialize, Serialize)]
struct Sources {
    custom: BTreeMap<String, PathBuf>,
    options: BTreeMap<String, ScanOptions>,
}

impl Sources {
    fn load(path: &Path) -> Result<Self, String> {
        match fs::File::open(path) {
            Ok(file) => serde_json::from_reader(file).map_err(|_| "folder_unavailable".into()),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(Self::default()),
            Err(_) => Err("folder_unavailable".into()),
        }
    }

    fn save(&self, path: &Path) -> Result<(), String> {
        let parent = path.parent().ok_or("folder_unavailable")?;
        let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|_| "folder_unavailable")?;
        serde_json::to_writer(file.as_file_mut(), self).map_err(|_| "folder_unavailable")?;
        file.persist(path).map_err(|_| "folder_unavailable")?;
        Ok(())
    }
}

#[derive(PartialEq)]
struct ScanRequest {
    id: String,
    root: PathBuf,
    options: ScanOptions,
}

#[derive(Default)]
struct ScanResult {
    files: Vec<ScanFile>,
    visited: usize,
    ignored: usize,
    limited: bool,
}

#[derive(Clone)]
struct ScanFile {
    path: PathBuf,
    size_bytes: u64,
}

struct Preview {
    id: String,
    source_id: String,
    root: PathBuf,
    files: Vec<ScanFile>,
}

#[derive(Default)]
struct ScanState {
    active: Option<(String, Arc<AtomicBool>)>,
    snapshot: Option<(ScanRequest, Arc<ScanResult>)>,
    preview: Option<Preview>,
    sequence: u64,
}

impl ScanState {
    fn invalidate(&mut self, source_id: &str) {
        if let Some((id, cancelled)) = &self.active {
            if id == source_id {
                cancelled.store(true, Ordering::Relaxed);
            }
        }
        if self
            .snapshot
            .as_ref()
            .is_some_and(|(request, _)| request.id == source_id)
        {
            self.snapshot = None;
        }
        if self
            .preview
            .as_ref()
            .is_some_and(|preview| preview.source_id == source_id)
        {
            self.preview = None;
        }
    }
}

#[derive(Default)]
pub(crate) struct DesktopFolders(Mutex<ScanState>);

fn with_state<T>(
    window: &Window,
    operation: impl FnOnce(&mut ScanState, &Path) -> Result<T, String>,
) -> Result<T, String> {
    if window.label() != "main" {
        return Err("unavailable".into());
    }
    let state = window.state::<DesktopFolders>();
    let mut state = state.0.lock().map_err(|_| "folder_unavailable")?;
    let path = window
        .state::<AppState>()
        .data_dir
        .join("reader-scan-folders.json");
    operation(&mut state, &path)
}

fn presets(window: &Window) -> [(String, Option<PathBuf>); 2] {
    [
        ("downloads".into(), window.path().download_dir().ok()),
        ("documents".into(), window.path().document_dir().ok()),
    ]
}

fn folder_json(sources: &Sources, id: &str, path: &Path, preset: bool) -> Value {
    let options = sources.options.get(id).cloned().unwrap_or_default();
    json!({
        "id": id, "name": path.file_name().unwrap_or(path.as_os_str()).to_string_lossy(),
        "available": preset || path.is_dir(), "formats": options.formats,
        "excluded": options.excluded, "pending": 0, "location": path.to_string_lossy(),
        "preset": preset.then_some(id),
    })
}

pub(super) fn list(window: &Window) -> Result<Value, String> {
    with_state(window, |_, config| {
        let sources = Sources::load(config)?;
        let mut folders: Vec<_> = presets(window)
            .into_iter()
            .filter_map(|(id, path)| Some(folder_json(&sources, &id, &path?, true)))
            .collect();
        folders.extend(
            sources
                .custom
                .iter()
                .map(|(id, path)| folder_json(&sources, id, path, false)),
        );
        Ok(json!({ "folders": folders }))
    })
}

pub(super) fn pick(window: &Window, replace: Option<String>) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("unavailable".into());
    }
    let Some(path) = window
        .dialog()
        .file()
        .set_parent(window)
        .blocking_pick_folder()
    else {
        return Ok(Value::Null);
    };
    let path = path
        .into_path()
        .ok()
        .and_then(|path| path.canonicalize().ok())
        .filter(|path| path.is_dir() && path.to_str().is_some())
        .ok_or("folder_unavailable")?;
    with_state(window, |state, config| {
        let mut sources = Sources::load(config)?;
        let id = if let Some(id) = replace {
            if !sources.custom.contains_key(&id) {
                return Err("folder_unavailable".into());
            }
            id
        } else {
            let existing = sources.custom.iter().find(|(_, saved)| **saved == path);
            if let Some((id, _)) = existing {
                return Ok(folder_json(&sources, id, &path, false));
            }
            if sources.custom.len() >= MAX_FOLDERS {
                return Err("folder_unavailable".into());
            }
            format!(
                "custom-{:x}",
                Sha256::digest(path.as_os_str().as_encoded_bytes())
            )
        };
        let duplicate = sources
            .custom
            .iter()
            .find_map(|(other, saved)| (other != &id && saved == &path).then(|| other.clone()));
        if let Some(duplicate) = &duplicate {
            sources.custom.remove(duplicate);
            sources.options.remove(duplicate);
        }
        sources.custom.insert(id.clone(), path.clone());
        sources.save(config)?;
        if let Some(duplicate) = duplicate {
            state.invalidate(&duplicate);
        }
        state.invalidate(&id);
        Ok(folder_json(&sources, &id, &path, false))
    })
}

pub(super) fn forget(window: &Window, id: &str) -> Result<(), String> {
    with_state(window, |state, config| {
        let mut sources = Sources::load(config)?;
        if sources.custom.remove(id).is_some() {
            sources.options.remove(id);
            sources.save(config)?;
            state.invalidate(id);
        }
        Ok(())
    })
}

pub(super) fn cancel(window: &Window, id: &str) -> Result<(), String> {
    with_state(window, |state, _| {
        if let Some((source, cancelled)) = &state.active {
            if source == id {
                cancelled.store(true, Ordering::Relaxed);
            }
        }
        Ok(())
    })
}

pub(super) fn scan(
    window: &Window,
    id: String,
    offset: u32,
    options: ScanOptions,
) -> Result<Value, String> {
    let started = with_state(window, |state, config| {
        if state.active.is_some() {
            return Ok(Err("busy"));
        }
        let mut sources = Sources::load(config)?;
        let preset = presets(window).into_iter().find(|(key, _)| key == &id);
        let (path, is_preset) = match preset {
            Some((_, path)) => (path, true),
            None => (sources.custom.get(&id).cloned(), false),
        };
        let Some(path) = path else {
            return Ok(Err("permission"));
        };
        let Ok(root) = path.canonicalize() else {
            return Ok(Err(if is_preset { "failed" } else { "permission" }));
        };
        if !is_preset && root != path {
            return Ok(Err("permission"));
        }
        if sources.options.get(&id) != Some(&options) {
            sources.options.insert(id.clone(), options.clone());
            sources.save(config)?;
        }
        let request = ScanRequest { id, root, options };
        let snapshot = state.snapshot.as_ref().and_then(|(previous, result)| {
            (offset > 0 && previous == &request).then(|| result.clone())
        });
        let cancelled = Arc::new(AtomicBool::new(false));
        state.preview = None;
        state.active = Some((request.id.clone(), cancelled.clone()));
        Ok(Ok((request, snapshot, cancelled)))
    })?;
    let (request, snapshot, cancelled) = match started {
        Ok(started) => started,
        Err(status) => return Ok(json!({ "status": status })),
    };
    let result = snapshot.map_or_else(
        || walk(&request.root, &request.options, &cancelled).map(Arc::new),
        Ok,
    );
    with_state(window, |state, _| {
        state.active = None;
        if cancelled.load(Ordering::Relaxed) {
            return Ok(json!({ "status": "cancelled" }));
        }
        let result = match result {
            Ok(result) => result,
            Err(_) => return Ok(json!({ "status": "failed" })),
        };
        let offset = offset as usize;
        let page: Vec<_> = result
            .files
            .iter()
            .skip(offset)
            .take(PAGE_SIZE)
            .cloned()
            .collect();
        let mut response = json!({
            "status": "ok", "visited": result.visited, "ignored": result.ignored, "limited": result.limited,
        });
        if !page.is_empty() {
            state.sequence += 1;
            let id = format!("desktop-scan-{}", state.sequence);
            response["selection"] = json!({ "id": id, "files": page.iter().map(|file| json!({
                "name": file.path.file_name().unwrap_or(file.path.as_os_str()).to_string_lossy(),
                "supported": true, "relativePath": relative_label(&file.path), "sizeBytes": file.size_bytes,
            })).collect::<Vec<_>>() });
            state.preview = Some(Preview {
                id,
                source_id: request.id.clone(),
                root: request.root.clone(),
                files: page,
            });
        }
        if offset + PAGE_SIZE < result.files.len() {
            response["nextOffset"] = json!(offset + PAGE_SIZE);
        }
        state.snapshot = Some((request, result));
        Ok(response)
    })
}

pub(super) fn stage(
    window: &Window,
    id: &str,
    selected_indexes: Option<&[usize]>,
) -> Result<Value, String> {
    let preview = with_state(window, |state, _| {
        if state.preview.as_ref().is_none_or(|preview| {
            preview.id != id
                || selected_indexes.is_some_and(|indexes| {
                    indexes.iter().any(|&index| index >= preview.files.len())
                })
        }) {
            return Err("invalid_batch".into());
        }
        state.preview.take().ok_or_else(|| "invalid_batch".into())
    })?;
    let mut paths = Vec::new();
    let mut failures = Vec::new();
    for (index, entry) in preview.files.into_iter().enumerate() {
        if selected_indexes.is_some_and(|indexes| indexes.binary_search(&index).is_err()) {
            continue;
        }
        let file = preview.root.join(&entry.path);
        match current_file(&file) {
            Ok(()) => paths.push(file),
            Err(code) => {
                failures.push(json!({ "name": relative_label(&entry.path), "code": code }))
            }
        }
    }
    Ok(json!({ "paths": paths, "failures": failures }))
}

pub(super) fn release(window: &Window, id: &str) -> Result<(), String> {
    with_state(window, |state, _| {
        if state
            .preview
            .as_ref()
            .is_some_and(|preview| preview.id == id)
        {
            state.preview = None;
        }
        Ok(())
    })
}

pub(super) fn preview_file(
    window: &Window,
    id: &str,
    index: usize,
) -> Result<(fs::File, String), String> {
    let path = with_state(window, |state, _| {
        let preview = state
            .preview
            .as_ref()
            .filter(|preview| preview.id == id)
            .ok_or("invalid_preview")?;
        let candidate = preview.files.get(index).ok_or("invalid_preview")?;
        Ok(preview.root.join(&candidate.path))
    })?;
    let format = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !matches!(format.as_str(), "pdf" | "epub") {
        return Err("invalid_preview".into());
    }
    current_file(&path)?;
    let file = fs::File::open(path).map_err(|_| "invalid_preview")?;
    Ok((file, format))
}

fn current_file(path: &Path) -> Result<(), &'static str> {
    if path.canonicalize().ok().as_deref() != Some(path) {
        return Err("unreadable");
    }
    let metadata = path.symlink_metadata().map_err(|_| "unreadable")?;
    if !metadata.is_file() {
        return Err("unreadable");
    }
    if metadata.len() > imports::MAX_IMPORT_BYTES {
        return Err("oversized");
    }
    Ok(())
}

fn walk(root: &Path, options: &ScanOptions, cancelled: &AtomicBool) -> std::io::Result<ScanResult> {
    let mut result = ScanResult::default();
    let mut queue = vec![(PathBuf::new(), 0)];
    'scan: while let Some((parent, depth)) = queue.pop() {
        let directory = root.join(&parent);
        if depth > 0 && directory.canonicalize().ok().as_deref() != Some(directory.as_path()) {
            result.ignored += 1;
            continue;
        }
        let entries = match directory.read_dir() {
            Ok(entries) => entries,
            Err(error) if depth == 0 => return Err(error),
            Err(_) => {
                result.ignored += 1;
                continue;
            }
        };
        for entry in entries {
            if result.visited == MAX_VISITED || cancelled.load(Ordering::Relaxed) {
                result.limited = true;
                break 'scan;
            }
            result.visited += 1;
            let Ok(entry) = entry else {
                result.ignored += 1;
                continue;
            };
            let relative = parent.join(entry.file_name());
            let Some(name) = entry.file_name().into_string().ok() else {
                result.ignored += 1;
                continue;
            };
            if name.starts_with('.') || options.excluded.contains(&relative_label(&relative)) {
                result.ignored += 1;
                continue;
            }
            match entry.file_type() {
                Ok(kind) if kind.is_dir() && depth < MAX_DEPTH => {
                    queue.push((relative, depth + 1));
                }
                Ok(kind) if kind.is_dir() => result.limited = true,
                Ok(kind) if kind.is_file() && is_readable(&relative, &options.formats) => {
                    match entry.metadata() {
                        Ok(meta) if meta.len() <= imports::MAX_IMPORT_BYTES => {
                            result.files.push(ScanFile {
                                path: relative,
                                size_bytes: meta.len(),
                            });
                        }
                        _ => result.ignored += 1,
                    }
                }
                _ => result.ignored += 1,
            }
        }
    }
    result.files.sort_unstable_by(|left, right| {
        right
            .size_bytes
            .cmp(&left.size_bytes)
            .then_with(|| left.path.cmp(&right.path))
    });
    Ok(result)
}

fn relative_label(path: &Path) -> String {
    let path = path.to_string_lossy();
    if cfg!(windows) {
        path.replace('\\', "/")
    } else {
        path.into_owned()
    }
}

fn is_readable(path: &Path, formats: &[String]) -> bool {
    let Some(extension) = path.extension().and_then(|value| value.to_str()) else {
        return false;
    };
    formats
        .iter()
        .any(|format| format.eq_ignore_ascii_case(extension))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_folder_defaults_to_pdf_and_epub_without_losing_exclusions() {
        let options: ScanOptions = serde_json::from_value(json!({
            "include_txt": true, "excluded": ["archive"]
        }))
        .unwrap();
        assert_eq!(options.excluded, ["archive"]);
        for name in ["book.pdf", "book.EPUB"] {
            assert!(is_readable(Path::new(name), &options.formats));
        }
        assert!(!is_readable(Path::new("book.txt"), &options.formats));
    }

    #[test]
    fn scans_nested_reading_formats_by_size_and_applies_exclusions() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        for dir in ["nested", "exclude", ".hidden"] {
            fs::create_dir(root.join(dir)).unwrap();
        }
        for (file, size) in [
            ("paper.PDF", 40),
            ("book.EPUB", 3),
            ("notes.txt", 400),
            ("nested/a.docx", 65),
            ("nested/b.markdown", 40),
            ("nested/skip.html", 400),
            ("exclude/hidden.pdf", 400),
            (".hidden/secret.txt", 400),
            ("sample.png", 400),
        ] {
            fs::write(root.join(file), vec![0; size]).unwrap();
        }
        let options = ScanOptions {
            formats: ["pdf", "epub", "docx", "markdown", "html"]
                .map(str::to_owned)
                .into(),
            excluded: vec!["exclude".into(), "nested/skip.html".into()],
        };
        let cancelled = AtomicBool::new(false);
        let result = walk(&root, &options, &cancelled).unwrap();
        assert_eq!(
            result
                .files
                .into_iter()
                .map(|file| (file.path, file.size_bytes))
                .collect::<Vec<_>>(),
            [
                (PathBuf::from("nested").join("a.docx"), 65),
                (PathBuf::from("nested").join("b.markdown"), 40),
                (PathBuf::from("paper.PDF"), 40),
                (PathBuf::from("book.EPUB"), 3),
            ]
        );
        assert!(!result.limited);
        assert_eq!(result.ignored, 5);
    }

    #[cfg(unix)]
    #[test]
    fn ignores_symlinks_and_rechecks_candidates_before_import() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap().join("scan");
        fs::create_dir(&root).unwrap();
        let outside = root.with_file_name("outside.pdf");
        fs::write(&outside, b"fixture").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("link.pdf")).unwrap();
        let accepted = root.join("book.pdf");
        fs::write(&accepted, b"fixture").unwrap();
        let result = walk(&root, &ScanOptions::default(), &AtomicBool::new(false)).unwrap();
        assert_eq!(result.files[0].path, PathBuf::from("book.pdf"));
        assert_eq!(result.files.len(), 1);
        assert_eq!(current_file(&accepted), Ok(()));
        fs::remove_file(&accepted).unwrap();
        std::os::unix::fs::symlink(outside, &accepted).unwrap();
        assert_eq!(current_file(&accepted), Err("unreadable"));
    }
}

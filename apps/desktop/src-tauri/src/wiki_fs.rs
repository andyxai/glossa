/**
 * wiki 文件层：原子写、用户编辑保护、索引与 JSON 产物。
 * 只负责落盘；内容合并策略由 packages/knowledge 决定后传入最终文本。
 */
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Debug, PartialEq)]
pub enum WriteOutcome {
    Written,
    /// 用户在上次编译后手动改过，保留磁盘版本并提示调用方。
    SkippedUserEdit,
}

fn safe_segment(value: &str) -> Option<&str> {
    if value.is_empty()
        || value == "."
        || value == ".."
        || value.contains('/')
        || value.contains('\\')
        || value.contains('\0')
    {
        None
    } else {
        Some(value)
    }
}

fn safe_relative(path: &str) -> Option<&Path> {
    if path.trim().is_empty() || path.contains('\\') || path.contains('\0') {
        return None;
    }
    let candidate = Path::new(path);
    if candidate.is_absolute()
        || candidate
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return None;
    }
    if path.ends_with('/') {
        return None;
    }
    Some(candidate)
}

pub fn book_root(data_dir: &Path, book_id: &str) -> Result<PathBuf, String> {
    let id = safe_segment(book_id).ok_or_else(|| "书籍 id 非法".to_string())?;
    Ok(data_dir.join("wiki").join(id))
}

pub fn raw_root(data_dir: &Path, book_id: &str) -> Result<PathBuf, String> {
    let id = safe_segment(book_id).ok_or_else(|| "书籍 id 非法".to_string())?;
    Ok(data_dir.join("raw").join(id))
}

/**
 * 编译输入快照：每次编译新增一个文件，只增不改。
 * 返回数据目录下的相对路径，便于界面展示。
 */
pub fn write_raw_snapshot(data_dir: &Path, book_id: &str, content: &str) -> Result<String, String> {
    let root = raw_root(data_dir, book_id)?;
    let stamp = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let mut target = root.join(format!("compile-{stamp}.json"));
    let mut suffix = 1;
    while target.exists() {
        target = root.join(format!("compile-{stamp}-{suffix}.json"));
        suffix += 1;
    }
    atomic_write(&target, content)?;
    let name = target
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("snapshot.json");
    Ok(format!("raw/{book_id}/{name}"))
}

pub fn page_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let relative = safe_relative(relative).ok_or_else(|| "wiki 路径非法".to_string())?;
    Ok(root.join(relative))
}

fn temp_path(target: &Path) -> PathBuf {
    let stamp = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let name = target
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("page");
    target.with_file_name(format!(".{name}.{}-{stamp}.tmp", std::process::id()))
}

pub fn atomic_write(target: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建目录失败：{error}"))?;
    }
    let temp = temp_path(target);
    {
        let mut file =
            fs::File::create(&temp).map_err(|error| format!("创建临时文件失败：{error}"))?;
        file.write_all(content.as_bytes())
            .map_err(|error| format!("写入临时文件失败：{error}"))?;
        file.sync_all()
            .map_err(|error| format!("同步临时文件失败：{error}"))?;
    }
    fs::rename(&temp, target).map_err(|error| {
        let _ = fs::remove_file(&temp);
        format!("替换 wiki 文件失败：{error}")
    })
}

pub fn modified_at(path: &Path) -> Option<i64> {
    fs::metadata(path)
        .ok()
        .and_then(|meta| meta.modified().ok())
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
}

/** 文件修改时间晚于应用上次同步时间，说明用户在应用之外手改过。 */
pub fn user_edited_after(path: &Path, synced_at: Option<i64>) -> bool {
    let Some(synced) = synced_at else {
        return false;
    };
    modified_at(path).map_or(false, |modified| modified > synced)
}

pub fn write_page(
    root: &Path,
    relative: &str,
    content: &str,
    last_synced_at: Option<i64>,
    preserve_user_edit: bool,
) -> Result<WriteOutcome, String> {
    let target = page_path(root, relative)?;
    if preserve_user_edit && target.exists() && user_edited_after(&target, last_synced_at) {
        // 保留用户版本的同时留存本次编译结果，供用户选择采用或手动合并。
        save_pending(root, relative, content)?;
        return Ok(WriteOutcome::SkippedUserEdit);
    }
    snapshot_page(root, relative, content)?;
    atomic_write(&target, content)?;
    // 覆盖成功即视为冲突已处理，清掉旧暂存，避免冲突卡停留在过期内容上。
    clear_pending(root, relative)?;
    Ok(WriteOutcome::Written)
}

const VERSIONS_DIR: &str = ".versions";
const PENDING_DIR: &str = ".pending";
const VERSION_LIMIT: usize = 20;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiVersion {
    pub id: String,
    pub size: u64,
    pub saved_at: i64,
}

fn versions_dir(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let relative = safe_relative(relative).ok_or_else(|| "wiki 路径非法".to_string())?;
    Ok(root.join(VERSIONS_DIR).join(relative))
}

fn version_id_parts(id: &str) -> Option<(u128, u128)> {
    let mut parts = id.split('-');
    let millis = parts.next()?;
    let nanos = parts.next()?;
    if parts.next().is_some() || millis.is_empty() || nanos.is_empty() {
        return None;
    }
    if millis.len() > 24 || nanos.len() > 24 {
        return None;
    }
    if !millis.bytes().all(|byte| byte.is_ascii_digit())
        || !nanos.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    Some((millis.parse().ok()?, nanos.parse().ok()?))
}

fn version_snapshot(dir: &Path, content: &str) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|error| format!("创建版本目录失败：{error}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let millis = stamp / 1_000_000;
    atomic_write(&dir.join(format!("{millis}-{stamp}.md")), content)?;
    prune_versions(dir)
}

fn prune_versions(dir: &Path) -> Result<(), String> {
    let entries = fs::read_dir(dir).map_err(|error| format!("读取版本目录失败：{error}"))?;
    let mut names: Vec<((u128, u128), String)> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_str().map(str::to_string)?;
            let parts = version_id_parts(name.strip_suffix(".md")?)?;
            Some((parts, name))
        })
        .collect();
    if names.len() <= VERSION_LIMIT {
        return Ok(());
    }
    names.sort_by(|left, right| left.0.cmp(&right.0));
    for (_, name) in names.iter().take(names.len() - VERSION_LIMIT) {
        fs::remove_file(dir.join(name)).map_err(|error| format!("清理旧版本失败：{error}"))?;
    }
    Ok(())
}

/** 覆盖前保留上一版内容；内容相同或旧文件为空时不产生冗余版本。 */
fn snapshot_page(root: &Path, relative: &str, content: &str) -> Result<(), String> {
    let target = page_path(root, relative)?;
    let existing = match fs::read_to_string(&target) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("读取旧版 wiki 失败：{error}")),
    };
    if existing.trim().is_empty() || existing == content {
        return Ok(());
    }
    version_snapshot(&versions_dir(root, relative)?, &existing)
}

pub fn list_versions(root: &Path, relative: &str) -> Result<Vec<WikiVersion>, String> {
    let dir = versions_dir(root, relative)?;
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("读取版本目录失败：{error}")),
    };
    let mut versions: Vec<((u128, u128), WikiVersion)> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(id) = name.strip_suffix(".md") else {
            continue;
        };
        let Some(parts) = version_id_parts(id) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        versions.push((
            parts,
            WikiVersion {
                id: id.to_string(),
                size: meta.len(),
                saved_at: parts.0 as i64,
            },
        ));
    }
    versions.sort_by(|left, right| right.0.cmp(&left.0));
    Ok(versions.into_iter().map(|(_, version)| version).collect())
}

pub fn read_version(root: &Path, relative: &str, id: &str) -> Result<Option<String>, String> {
    if version_id_parts(id).is_none() {
        return Err("版本标识非法".to_string());
    }
    let target = versions_dir(root, relative)?.join(format!("{id}.md"));
    match fs::read_to_string(&target) {
        Ok(content) => Ok(Some(content)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("读取历史版本失败：{error}")),
    }
}

pub fn restore_version(
    root: &Path,
    relative: &str,
    id: &str,
) -> Result<Option<WriteOutcome>, String> {
    let Some(content) = read_version(root, relative, id)? else {
        return Ok(None);
    };
    write_page(root, relative, &content, None, false).map(Some)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingWikiPage {
    pub path: String,
    pub saved_at: i64,
}

fn pending_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let relative = safe_relative(relative).ok_or_else(|| "wiki 路径非法".to_string())?;
    Ok(root.join(PENDING_DIR).join(relative))
}

/** 用户手改导致跳过覆盖时暂存新编译内容，不进入正式 wiki 目录。 */
pub fn save_pending(root: &Path, relative: &str, content: &str) -> Result<(), String> {
    atomic_write(&pending_path(root, relative)?, content)
}

pub fn read_pending(root: &Path, relative: &str) -> Result<Option<String>, String> {
    match fs::read_to_string(pending_path(root, relative)?) {
        Ok(content) => Ok(Some(content)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("读取待处理编译版失败：{error}")),
    }
}

/** 用户已做选择（采用/合并/保留）后清理暂存内容；没有暂存时返回 false。 */
pub fn clear_pending(root: &Path, relative: &str) -> Result<bool, String> {
    let target = pending_path(root, relative)?;
    match fs::remove_file(&target) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("清理待处理编译版失败：{error}")),
    }
}

pub fn list_pending(root: &Path) -> Result<Vec<PendingWikiPage>, String> {
    let base = root.join(PENDING_DIR);
    let mut pending = Vec::new();
    collect_pending(&base, &base, &mut pending)?;
    pending.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(pending)
}

fn collect_pending(
    base: &Path,
    dir: &Path,
    pending: &mut Vec<PendingWikiPage>,
) -> Result<(), String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("读取待处理目录失败：{error}")),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            collect_pending(base, &path, pending)?;
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        // 中断写入留下的临时文件不算待处理版本。
        if name.starts_with('.') && name.ends_with(".tmp") {
            continue;
        }
        let Ok(relative) = path.strip_prefix(base) else {
            continue;
        };
        let Some(relative) = relative.to_str() else {
            continue;
        };
        pending.push(PendingWikiPage {
            path: relative.replace('\\', "/"),
            saved_at: modified_at(&path).unwrap_or(0),
        });
    }
    Ok(())
}

/**
 * 只改 front matter 的 stale 标记，保留正文和用户的其它修改。
 * 返回可推进的同步时间；应用这次没有覆盖用户内容时返回 None，保留旧基线。
 */
pub fn mark_stale(
    root: &Path,
    relative: &str,
    file_synced_at: Option<i64>,
) -> Result<Option<i64>, String> {
    let target = page_path(root, relative)?;
    let content = match fs::read_to_string(&target) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("读取 wiki 页失败：{error}")),
    };
    let Some(updated) = with_stale_flag(&content, true) else {
        return Ok(None);
    };
    if updated == content {
        return Ok(None);
    }
    let user_edited = user_edited_after(&target, file_synced_at);
    atomic_write(&target, &updated)?;
    if user_edited {
        Ok(None)
    } else {
        Ok(modified_at(&target))
    }
}

fn with_stale_flag(content: &str, stale: bool) -> Option<String> {
    let rest = content.strip_prefix("---\n")?;
    let end = rest.find("\n---\n")?;
    let head = &rest[..end];
    let tail = &rest[end..];
    let value = if stale { "true" } else { "false" };
    let mut replaced = false;
    let mut lines: Vec<String> = Vec::new();
    for line in head.split('\n') {
        if line.trim_start().starts_with("stale:") {
            lines.push(format!("stale: {value}"));
            replaced = true;
        } else {
            lines.push(line.to_string());
        }
    }
    if !replaced {
        lines.push(format!("stale: {value}"));
    }
    Some(format!("---\n{}{}", lines.join("\n"), tail))
}

pub fn read_page(root: &Path, relative: &str) -> Result<Option<String>, String> {
    let target = page_path(root, relative)?;
    match fs::read_to_string(&target) {
        Ok(content) => Ok(Some(content)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("读取 wiki 页失败：{error}")),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexEntry {
    pub title: String,
    pub path: String,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexSections {
    pub chapters: Vec<IndexEntry>,
    pub concepts: Vec<IndexEntry>,
    pub entities: Vec<IndexEntry>,
    pub relations: Vec<IndexEntry>,
}

fn sort_entries(entries: &mut [IndexEntry]) {
    entries.sort_by(|a, b| a.title.cmp(&b.title).then_with(|| a.path.cmp(&b.path)));
}

fn link_label(title: &str) -> String {
    title
        .replace('[', "［")
        .replace(']', "］")
        .replace('\n', " ")
        .trim()
        .to_string()
}

fn push_section(out: &mut String, heading: &str, entries: &mut [IndexEntry]) {
    if entries.is_empty() {
        return;
    }
    sort_entries(entries);
    out.push_str(&format!("\n## {heading}\n\n"));
    for entry in entries {
        let label = link_label(&entry.title);
        out.push_str(&format!("- [{}]({})\n", label, entry.path));
    }
}

pub fn render_index(book_title: &str, sections: &IndexSections) -> String {
    let mut out = format!("# {} · 知识库\n\n", book_title.trim());
    out.push_str("> 由 Glossa 编译生成；可直接编辑，重新编译会保留你的修改。\n");
    push_section(&mut out, "章节", &mut sections.chapters.clone());
    push_section(&mut out, "概念", &mut sections.concepts.clone());
    push_section(&mut out, "实体", &mut sections.entities.clone());
    push_section(&mut out, "关系", &mut sections.relations.clone());
    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityFile {
    pub id: String,
    pub canonical_name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub aliases: Vec<String>,
    pub source_cfis: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelationFile {
    pub src_entity_id: String,
    pub dst_entity_id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub weight: f64,
    pub provenance_cfis: Vec<String>,
}

pub fn render_entities(mut entities: Vec<EntityFile>) -> Result<String, String> {
    entities.sort_by(|a, b| a.id.cmp(&b.id));
    for entity in &mut entities {
        entity.aliases.sort();
        entity.aliases.dedup();
        entity.source_cfis.sort();
        entity.source_cfis.dedup();
    }
    serde_json::to_string_pretty(&entities)
        .map(|text| format!("{text}\n"))
        .map_err(|error| format!("序列化实体失败：{error}"))
}

pub fn render_relations(mut relations: Vec<RelationFile>) -> Result<String, String> {
    relations.sort_by(|a, b| {
        a.src_entity_id
            .cmp(&b.src_entity_id)
            .then_with(|| a.kind.cmp(&b.kind))
            .then_with(|| a.dst_entity_id.cmp(&b.dst_entity_id))
    });
    for relation in &mut relations {
        relation.provenance_cfis.sort();
        relation.provenance_cfis.dedup();
    }
    serde_json::to_string_pretty(&relations)
        .map(|text| format!("{text}\n"))
        .map_err(|error| format!("序列化关系失败：{error}"))
}

/** 清理中断写入留下的临时文件；只处理 wiki 根目录的直接子文件。 */
pub fn cleanup_temp_files(root: &Path) -> Result<usize, String> {
    if !root.exists() {
        return Ok(0);
    }
    let mut removed = 0;
    let entries = fs::read_dir(root).map_err(|error| format!("读取 wiki 目录失败：{error}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let is_temp = path
            .file_name()
            .and_then(|value| value.to_str())
            .map_or(false, |name| {
                name.starts_with('.') && name.ends_with(".tmp")
            });
        if is_temp && path.is_file() {
            fs::remove_file(&path).map_err(|error| format!("清理临时文件失败：{error}"))?;
            removed += 1;
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "glossa-wiki-fs-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn writes_atomically_and_reads_back() {
        let root = temp_root("write");
        assert_eq!(
            write_page(&root, "concepts/a.md", "# A", None, true).unwrap(),
            WriteOutcome::Written
        );
        assert_eq!(read_page(&root, "concepts/a.md").unwrap().unwrap(), "# A");
        assert_eq!(cleanup_temp_files(&root).unwrap(), 0);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn raw_snapshots_are_append_only() {
        let data = temp_root("raw");
        let first = write_raw_snapshot(&data, "b1", "{\"v\":1}").unwrap();
        let second = write_raw_snapshot(&data, "b1", "{\"v\":2}").unwrap();
        assert_ne!(first, second);
        assert_eq!(fs::read_to_string(data.join(&first)).unwrap(), "{\"v\":1}");
        assert_eq!(fs::read_to_string(data.join(&second)).unwrap(), "{\"v\":2}");
        assert!(write_raw_snapshot(&data, "../b1", "{}").is_err());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn rejects_traversal_paths() {
        let root = temp_root("traversal");
        for path in ["../a.md", "/etc/a.md", "a/../../b.md", "a\\b.md"] {
            assert!(write_page(&root, path, "x", None, false).is_err(), "{path}");
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn preserves_newer_user_edit() {
        let root = temp_root("edit");
        write_page(&root, "concepts/a.md", "# 用户版", None, true).unwrap();
        assert_eq!(
            write_page(&root, "concepts/a.md", "# 新编译版", Some(0), true).unwrap(),
            WriteOutcome::SkippedUserEdit
        );
        assert_eq!(
            read_page(&root, "concepts/a.md").unwrap().unwrap(),
            "# 用户版"
        );
        assert_eq!(
            write_page(&root, "concepts/a.md", "# 新编译版", Some(i64::MAX), true).unwrap(),
            WriteOutcome::Written
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn skipped_write_stores_pending_and_adopt_clears_it() {
        let root = temp_root("pending");
        write_page(&root, "concepts/a.md", "# 用户版", None, true).unwrap();
        assert!(list_pending(&root).unwrap().is_empty());

        assert_eq!(
            write_page(&root, "concepts/a.md", "# 新编译版", Some(0), true).unwrap(),
            WriteOutcome::SkippedUserEdit
        );
        assert_eq!(
            read_pending(&root, "concepts/a.md").unwrap().unwrap(),
            "# 新编译版"
        );
        let pending = list_pending(&root).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].path, "concepts/a.md");

        // 采用新编译版：用户版本进入历史，暂存清空。
        assert_eq!(
            write_page(&root, "concepts/a.md", "# 新编译版", None, false).unwrap(),
            WriteOutcome::Written
        );
        assert!(read_pending(&root, "concepts/a.md").unwrap().is_none());
        let versions = list_versions(&root, "concepts/a.md").unwrap();
        assert_eq!(versions.len(), 1);
        assert_eq!(
            read_version(&root, "concepts/a.md", &versions[0].id)
                .unwrap()
                .unwrap(),
            "# 用户版"
        );

        // 清理幂等；非法路径直接拒绝。
        assert!(!clear_pending(&root, "concepts/a.md").unwrap());
        assert!(read_pending(&root, "../a.md").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn snapshots_previous_content_and_restores_it() {
        let root = temp_root("versions");
        write_page(&root, "concepts/a.md", "# 第一版", None, false).unwrap();
        assert!(list_versions(&root, "concepts/a.md").unwrap().is_empty());

        write_page(&root, "concepts/a.md", "# 第二版", None, false).unwrap();
        let versions = list_versions(&root, "concepts/a.md").unwrap();
        assert_eq!(versions.len(), 1);
        let saved = read_version(&root, "concepts/a.md", &versions[0].id)
            .unwrap()
            .unwrap();
        assert_eq!(saved, "# 第一版");

        // 相同内容重复写入不产生新版本
        write_page(&root, "concepts/a.md", "# 第二版", None, false).unwrap();
        assert_eq!(list_versions(&root, "concepts/a.md").unwrap().len(), 1);

        assert_eq!(
            restore_version(&root, "concepts/a.md", &versions[0].id).unwrap(),
            Some(WriteOutcome::Written)
        );
        assert_eq!(
            read_page(&root, "concepts/a.md").unwrap().unwrap(),
            "# 第一版"
        );
        // 恢复本身也可回退：第二版已进入历史
        let after = list_versions(&root, "concepts/a.md").unwrap();
        assert_eq!(after.len(), 2);
        assert_eq!(
            read_version(&root, "concepts/a.md", &after[0].id)
                .unwrap()
                .unwrap(),
            "# 第二版"
        );
        assert!(restore_version(&root, "concepts/a.md", "not-a-version").is_err());
        assert!(restore_version(&root, "concepts/a.md", "999-999")
            .unwrap()
            .is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn version_history_is_capped() {
        let root = temp_root("version-limit");
        for index in 0..(VERSION_LIMIT + 5) {
            write_page(&root, "index.md", &format!("# 版本 {index}"), None, false).unwrap();
        }
        let versions = list_versions(&root, "index.md").unwrap();
        assert_eq!(versions.len(), VERSION_LIMIT);
        let latest = read_version(&root, "index.md", &versions[0].id)
            .unwrap()
            .unwrap();
        assert_eq!(latest, format!("# 版本 {}", VERSION_LIMIT + 3));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn marks_stale_in_front_matter_only() {
        let root = temp_root("stale");
        let page = "---\ntitle: \"A\"\nkind: concept\nversion: 2\ncompiled_at: 1\nanchors_hash: \"h\"\nstale: false\nsource_cfis:\n  - \"c1\"\n---\n# 正文\n";
        write_page(&root, "concepts/a.md", page, None, false).unwrap();
        assert!(mark_stale(&root, "concepts/a.md", None).unwrap().is_some());
        let text = read_page(&root, "concepts/a.md").unwrap().unwrap();
        assert!(text.contains("stale: true"));
        assert!(!text.contains("stale: false"));
        assert!(text.contains("# 正文"));
        assert!(mark_stale(&root, "concepts/a.md", None).unwrap().is_none());
        assert!(mark_stale(&root, "concepts/missing.md", None)
            .unwrap()
            .is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn stale_flag_is_inserted_when_absent() {
        assert_eq!(
            with_stale_flag("---\ntitle: \"A\"\n---\nbody", true).unwrap(),
            "---\ntitle: \"A\"\nstale: true\n---\nbody"
        );
        assert_eq!(with_stale_flag("# 无 front matter", true), None);
    }

    #[test]
    fn app_stale_write_is_not_a_user_edit() {
        let root = temp_root("stale-edit");
        let page = "---\ntitle: \"A\"\nstale: false\n---\n# 正文\n";
        write_page(&root, "concepts/a.md", page, None, false).unwrap();
        let target = page_path(&root, "concepts/a.md").unwrap();
        let synced = modified_at(&target).unwrap();
        // 应用写文件后把文件时间记为同步时间：不算用户编辑。
        assert!(!user_edited_after(&target, Some(synced)));
        // 标脏会重写 front matter；没有用户手改时推进同步时间。
        let advanced = mark_stale(&root, "concepts/a.md", Some(synced))
            .unwrap()
            .unwrap();
        assert!(advanced >= synced);
        assert!(!user_edited_after(&target, Some(advanced)));

        // 用户手改后再标脏：保留旧基线，手改标记不能被应用写入掩盖。
        write_page(&root, "concepts/b.md", page, None, false).unwrap();
        let edited = page_path(&root, "concepts/b.md").unwrap();
        let edited_synced = modified_at(&edited).unwrap();
        let edited_baseline = edited_synced - 1;
        assert!(user_edited_after(&edited, Some(edited_baseline)));
        assert!(mark_stale(&root, "concepts/b.md", Some(edited_baseline))
            .unwrap()
            .is_none());
        assert!(user_edited_after(&edited, Some(edited_baseline)));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn index_and_json_are_deterministic() {
        let sections = IndexSections {
            chapters: vec![
                IndexEntry {
                    title: "第二章".to_string(),
                    path: "chapters/1.md".to_string(),
                },
                IndexEntry {
                    title: "第一章".to_string(),
                    path: "chapters/0.md".to_string(),
                },
            ],
            ..Default::default()
        };
        let index = render_index("系统之美", &sections);
        assert!(index.starts_with("# 系统之美 · 知识库"));
        let first = index.find("第一章").unwrap();
        let second = index.find("第二章").unwrap();
        assert!(first < second);
        assert!(!index.contains("## 概念"));

        let entities = render_entities(vec![
            EntityFile {
                id: "b".to_string(),
                canonical_name: "乙".to_string(),
                kind: "concept".to_string(),
                aliases: vec!["2".to_string(), "1".to_string(), "1".to_string()],
                source_cfis: vec!["c2".to_string(), "c1".to_string()],
            },
            EntityFile {
                id: "a".to_string(),
                canonical_name: "甲".to_string(),
                kind: "term".to_string(),
                aliases: vec![],
                source_cfis: vec![],
            },
        ])
        .unwrap();
        assert!(entities.find("\"a\"").unwrap() < entities.find("\"b\"").unwrap());
        assert_eq!(render_entities(Vec::new()).unwrap(), "[]\n");
    }
}

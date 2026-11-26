use super::markdown::{self, LinkTargets};
use super::{build_epub_book, ChapterHtml, Conversion, ImageStore, TocNode};
use crate::{db, AppState};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_FILES: usize = 5_000;
const MAX_DEPTH: usize = 12;
const MAX_BYTES: u64 = 512 * 1024 * 1024;
/// 依赖目录里的 Markdown 不是书稿；隐藏目录（.git/.github/.venv）另行跳过。
const SKIP_DIRS: [&str; 7] = [
    "node_modules",
    "target",
    "dist",
    "build",
    "vendor",
    "__pycache__",
    "venv",
];

struct SourceFile {
    rel: Vec<String>,
    path: PathBuf,
}

/// 前端用它判断「拖进来的是不是 Markdown 书稿目录」，顺带给出阅读顺序预览。
pub fn list(root: &Path) -> Result<Vec<String>, String> {
    let files = scan(root)?;
    Ok(files.iter().map(|file| file.rel.join("/")).collect())
}

pub fn import(state: &AppState, root: &Path) -> Result<db::Book, String> {
    let files = scan(root)?;
    if files.is_empty() {
        return Err("这个文件夹里没有 Markdown 文件".to_string());
    }

    let id = folder_hash(&files)?;
    {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        if let Some(book) = db::get_book(&conn, &id)? {
            return Ok(book);
        }
        if let Some(existing) = db::find_by_hash(&conn, &id)? {
            return db::get_book(&conn, &existing)?.ok_or_else(|| "重复书籍记录缺失".to_string());
        }
    }

    let mut links: LinkTargets = HashMap::new();
    for (index, file) in files.iter().enumerate() {
        let Ok(canonical) = file.path.canonicalize() else {
            continue;
        };
        let href = format!("chapter-{}.xhtml", index + 1);
        links.insert(canonical, href.clone());
        // 目录名链接（如 ch03/）指向该目录的 README 章节。
        if is_readme(&file.rel) {
            if let Some(parent) = file.path.parent().and_then(|path| path.canonicalize().ok()) {
                links.insert(parent, href);
            }
        }
    }

    let root_name = root
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("Markdown 书")
        .to_string();
    let mut store = ImageStore::new();
    let mut chapters = Vec::new();
    let mut titles = Vec::new();
    let mut degraded: Vec<String> = Vec::new();
    let mut book_title: Option<String> = None;
    let mut book_author: Option<String> = None;

    for (index, file) in files.iter().enumerate() {
        let body = markdown::convert_body(&file.path, &mut store, &links)?;
        let is_root_readme = index == 0 && file.rel.len() == 1 && is_readme(&file.rel);
        if is_root_readme {
            book_title = body.title.clone();
            book_author = body.author.clone();
        }
        let title = body
            .title
            .unwrap_or_else(|| fallback_title(&file.rel, &root_name));
        for item in body.degraded {
            if !degraded.iter().any(|existing| existing == &item) {
                degraded.push(item);
            }
        }
        titles.push(title.clone());
        chapters.push(ChapterHtml {
            title,
            body: body.html,
        });
    }

    let ordered: Vec<(&[String], usize)> = files
        .iter()
        .enumerate()
        .map(|(index, file)| (file.rel.as_slice(), index))
        .collect();
    let mut toc = group(&ordered, 0, &titles);
    // 纯分组目录也指向它下面第一篇，避免目录里出现点不动的条目。
    link_groups(&mut toc);
    let language = if chapters[0].body.chars().any(is_cjk) {
        "zh"
    } else {
        "en"
    };

    let conversion = Conversion {
        title: Some(book_title.unwrap_or_else(|| root_name.clone())),
        author: book_author,
        language: Some(language.to_string()),
        chapters,
        images: store.images,
        degraded,
        toc,
    };

    build_epub_book(
        state,
        root,
        "markdown-folder",
        conversion,
        &id,
        &id,
        &root_name,
        json!({ "reading_mode": "epub", "file_count": files.len() }),
    )
}

fn scan(root: &Path) -> Result<Vec<SourceFile>, String> {
    let mut files = Vec::new();
    let mut visited = HashSet::new();
    collect(root, &mut Vec::new(), &mut files, &mut visited, 0)?;
    files.sort_by(|left, right| compare_rel(&left.rel, &right.rel));
    Ok(files)
}

fn collect(
    dir: &Path,
    rel: &mut Vec<String>,
    out: &mut Vec<SourceFile>,
    visited: &mut HashSet<PathBuf>,
    depth: usize,
) -> Result<(), String> {
    if depth > MAX_DEPTH {
        return Ok(());
    }
    let canonical = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
    if !visited.insert(canonical) {
        return Ok(());
    }
    let entries = fs::read_dir(dir).map_err(|error| format!("无法读取文件夹：{error}"))?;
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by(|left, right| {
        let left_name = left.file_name().to_string_lossy().to_string();
        let right_name = right.file_name().to_string_lossy().to_string();
        sort_key(&left_name).cmp(&sort_key(&right_name))
    });
    for entry in entries {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let Ok(metadata) = fs::metadata(&path) else {
            continue;
        };
        if metadata.is_dir() {
            if skipped_dir(&name) {
                continue;
            }
            rel.push(name);
            collect(&path, rel, out, visited, depth + 1)?;
            rel.pop();
            continue;
        }
        if !metadata.is_file() || !is_markdown(&path) {
            continue;
        }
        if out.len() >= MAX_FILES {
            return Err(format!("Markdown 文件超过 {MAX_FILES} 个，暂不支持"));
        }
        rel.push(name);
        out.push(SourceFile {
            rel: rel.clone(),
            path: path.clone(),
        });
        rel.pop();
    }
    Ok(())
}

fn skipped_dir(name: &str) -> bool {
    name.starts_with('.') || SKIP_DIRS.iter().any(|item| name.eq_ignore_ascii_case(item))
}

fn is_markdown(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|value| value.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("md") | Some("markdown")
    )
}

fn stem(name: &str) -> &str {
    name.rsplit_once('.').map(|(stem, _)| stem).unwrap_or(name)
}

fn is_readme_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower == "readme" || lower == "index"
}

fn is_readme(rel: &[String]) -> bool {
    rel.last().map(|name| is_readme_name(stem(name))) == Some(true)
}

fn fallback_title(rel: &[String], root_name: &str) -> String {
    let Some(name) = rel.last() else {
        return root_name.to_string();
    };
    let stem = stem(name);
    if is_readme_name(stem) {
        if rel.len() >= 2 {
            return rel[rel.len() - 2].clone();
        }
        return root_name.to_string();
    }
    stem.to_string()
}

fn is_cjk(ch: char) -> bool {
    matches!(ch,
        '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{ac00}'..='\u{d7af}')
}

fn is_chapter_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("ch") {
        if rest.as_bytes().first().is_some_and(u8::is_ascii_digit) {
            return true;
        }
    }
    lower.starts_with("chapter") || lower.starts_with("part") || lower.starts_with('第')
}

fn is_appendix_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with("appendix") || lower.starts_with('附')
}

/// 书的自然阅读顺序：README/索引 → 章节 → 其它 → 附录。
fn section_rank(name: &str) -> u8 {
    let stem = stem(name);
    if is_readme_name(stem) {
        0
    } else if is_chapter_name(stem) {
        1
    } else if is_appendix_name(stem) {
        3
    } else {
        2
    }
}

fn sort_key(name: &str) -> (u8, Vec<u32>, String) {
    (
        section_rank(name),
        digit_runs(name),
        name.to_ascii_lowercase(),
    )
}

fn digit_runs(value: &str) -> Vec<u32> {
    let mut runs = Vec::new();
    let mut current = String::new();
    for ch in value.chars() {
        if ch.is_ascii_digit() {
            current.push(ch);
        } else if !current.is_empty() {
            runs.push(current.parse().unwrap_or(u32::MAX));
            current.clear();
        }
    }
    if !current.is_empty() {
        runs.push(current.parse().unwrap_or(u32::MAX));
    }
    runs
}

fn compare_rel(left: &[String], right: &[String]) -> std::cmp::Ordering {
    for (a, b) in left.iter().zip(right.iter()) {
        let ordering = sort_key(a).cmp(&sort_key(b));
        if ordering != std::cmp::Ordering::Equal {
            return ordering;
        }
    }
    left.len().cmp(&right.len())
}

fn folder_hash(files: &[SourceFile]) -> Result<String, String> {
    let mut hasher = Sha256::new();
    let mut total = 0u64;
    for file in files {
        let bytes = fs::read(&file.path).map_err(|error| format!("读取文档失败：{error}"))?;
        total += bytes.len() as u64;
        if total > MAX_BYTES {
            return Err("文件夹里的 Markdown 总量超过 512MB，暂不支持".to_string());
        }
        hasher.update(file.rel.join("/").as_bytes());
        hasher.update([0u8]);
        hasher.update(Sha256::digest(&bytes));
        hasher.update([b'\n']);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn first_chapter(nodes: &[TocNode]) -> Option<usize> {
    nodes
        .iter()
        .find_map(|node| node.chapter.or_else(|| first_chapter(&node.children)))
}

fn link_groups(nodes: &mut [TocNode]) {
    for node in nodes.iter_mut() {
        if node.chapter.is_none() {
            node.chapter = first_chapter(&node.children);
        }
        link_groups(&mut node.children);
    }
}

fn group(entries: &[(&[String], usize)], depth: usize, titles: &[String]) -> Vec<TocNode> {
    let mut nodes = Vec::new();
    let mut index = 0;
    while index < entries.len() {
        let rel = entries[index].0;
        if rel.len() == depth + 1 {
            nodes.push(TocNode {
                title: titles[entries[index].1].clone(),
                chapter: Some(entries[index].1),
                children: Vec::new(),
            });
            index += 1;
            continue;
        }
        let component = rel[depth].clone();
        let start = index;
        while index < entries.len()
            && entries[index].0.len() > depth + 1
            && entries[index].0[depth] == component
        {
            index += 1;
        }
        let mut children = group(&entries[start..index], depth + 1, titles);
        if children.is_empty() {
            continue;
        }
        // 目录自带 README 时，用它当目录项本身，右侧再挂该目录下的其它文件。
        let own_readme = entries[start].0.len() == depth + 2 && is_readme(entries[start].0);
        let node = if own_readme {
            let mut own = children.remove(0);
            own.children = children;
            own
        } else {
            TocNode {
                title: component,
                chapter: None,
                children,
            }
        };
        nodes.push(node);
    }
    nodes
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "glossa-folder-{tag}-{}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|value| value.as_nanos())
                .unwrap_or(0),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write(dir: &Path, rel: &str, text: &str) {
        let path = dir.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    #[test]
    fn scans_in_book_order_and_skips_noise() {
        let dir = temp_dir("order");
        write(&dir, "README.md", "# 书名\n");
        write(&dir, "ch10/README.md", "# 第十章\n");
        write(&dir, "ch02/README.md", "# 第二章\n");
        write(&dir, "ch02/01_bonus/README.md", "# 附赠\n");
        write(&dir, "appendix-A/README.md", "# 附录 A\n");
        write(&dir, "node_modules/pkg/README.md", "# 依赖\n");
        write(&dir, ".github/README.md", "# 模板\n");

        let files = scan(&dir).unwrap();
        let order: Vec<String> = files.iter().map(|file| file.rel.join("/")).collect();
        assert_eq!(
            order,
            vec![
                "README.md",
                "ch02/README.md",
                "ch02/01_bonus/README.md",
                "ch10/README.md",
                "appendix-A/README.md",
            ]
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn builds_nested_toc_from_directories() {
        let dir = temp_dir("toc");
        write(&dir, "README.md", "# 书名\n");
        write(&dir, "ch02/README.md", "# 第二章\n");
        write(&dir, "ch02/01_bonus/README.md", "# 附赠\n");

        let files = scan(&dir).unwrap();
        let titles: Vec<String> = files
            .iter()
            .map(|file| fallback_title(&file.rel, "书名"))
            .collect();
        let ordered: Vec<(&[String], usize)> = files
            .iter()
            .enumerate()
            .map(|(index, file)| (file.rel.as_slice(), index))
            .collect();
        let toc = group(&ordered, 0, &titles);
        assert_eq!(toc.len(), 2);
        assert_eq!(toc[0].chapter, Some(0));
        assert_eq!(toc[1].title, "ch02");
        assert_eq!(toc[1].chapter, Some(1));
        assert_eq!(toc[1].children.len(), 1);
        assert_eq!(toc[1].children[0].title, "01_bonus");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn links_group_without_readme_to_first_chapter() {
        let dir = temp_dir("group-link");
        write(&dir, "pkg/sub/one.md", "# 一\n");
        let files = scan(&dir).unwrap();
        let titles: Vec<String> = files
            .iter()
            .map(|file| fallback_title(&file.rel, "书"))
            .collect();
        let ordered: Vec<(&[String], usize)> = files
            .iter()
            .enumerate()
            .map(|(index, file)| (file.rel.as_slice(), index))
            .collect();
        let mut toc = group(&ordered, 0, &titles);
        link_groups(&mut toc);
        assert_eq!(toc.len(), 1);
        assert_eq!(toc[0].title, "pkg");
        assert_eq!(toc[0].chapter, Some(0));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn hash_is_stable_across_order_of_creation() {
        let first = temp_dir("hash-a");
        write(&first, "README.md", "# 书\n");
        write(&first, "ch01/README.md", "# 一\n");
        let second = temp_dir("hash-b");
        write(&second, "ch01/README.md", "# 一\n");
        write(&second, "README.md", "# 书\n");

        let left = folder_hash(&scan(&first).unwrap()).unwrap();
        let right = folder_hash(&scan(&second).unwrap()).unwrap();
        assert_eq!(left, right);
        let _ = fs::remove_dir_all(&first);
        let _ = fs::remove_dir_all(&second);
    }

    #[test]
    fn list_reports_empty_folder() {
        let dir = temp_dir("empty");
        write(&dir, "notes.txt", "x");
        assert!(scan(&dir).unwrap().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    /// 用真实书稿目录跑完整导入：生成 EPUB、写来源、二次导入去重。
    /// `GLOSSA_MD_FOLDER=/path cargo test -- --ignored real_folder_import`
    #[test]
    #[ignore = "需要 GLOSSA_MD_FOLDER 指向真实书稿目录"]
    fn real_folder_import_writes_epub_and_dedupes() {
        let Ok(root) = std::env::var("GLOSSA_MD_FOLDER") else {
            return;
        };
        let root = PathBuf::from(root);
        let dir = temp_dir("import");
        let state = test_state(&dir);

        let book = import(&state, &root).unwrap();
        assert_eq!(book.format, "epub");
        let epub_path = state.books_dir.join(format!("{}.epub", book.id));
        assert!(epub_path.is_file());
        let parsed = crate::epub::parse(&epub_path).unwrap();
        assert_eq!(
            parsed.title.as_deref(),
            Some("Build a Large Language Model (From Scratch)")
        );

        let manifest =
            crate::origin::read(&state.books_dir.join(crate::origin::file_name(&book.id)))
                .unwrap()
                .expect("应写来源 sidecar");
        assert_eq!(manifest.origin, "markdown-folder");

        let file = fs::File::open(&epub_path).unwrap();
        let mut archive = zip::ZipArchive::new(file).unwrap();
        let mut nav = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("OEBPS/nav.xhtml").unwrap(), &mut nav)
            .unwrap();
        assert!(nav.contains("<ol><li>"), "目录应嵌套");
        assert!(nav.contains("chapter-1.xhtml"));

        let again = import(&state, &root).unwrap();
        assert_eq!(again.id, book.id);
        let _ = fs::remove_dir_all(&dir);
    }

    fn test_state(root: &Path) -> AppState {
        let data_dir = root.join("data");
        fs::create_dir_all(data_dir.join("books")).unwrap();
        fs::create_dir_all(data_dir.join("covers")).unwrap();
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

    /// 用真实书稿目录跑一遍解析：`GLOSSA_MD_FOLDER=/path cargo test -- --ignored real_folder`
    #[test]
    #[ignore = "需要 GLOSSA_MD_FOLDER 指向真实书稿目录"]
    fn real_folder_parses_end_to_end() {
        let Ok(root) = std::env::var("GLOSSA_MD_FOLDER") else {
            return;
        };
        let root = PathBuf::from(root);
        let files = scan(&root).unwrap();
        assert!(files.len() > 1, "目录里应有多个 Markdown");

        let mut links: LinkTargets = HashMap::new();
        for (index, file) in files.iter().enumerate() {
            links.insert(
                file.path.canonicalize().unwrap(),
                format!("chapter-{}.xhtml", index + 1),
            );
        }
        let mut store = ImageStore::new();
        let mut titles = Vec::new();
        for file in &files {
            let body = markdown::convert_body(&file.path, &mut store, &links).unwrap();
            assert!(
                !body.html.trim().is_empty(),
                "{} 解析为空",
                file.rel.join("/")
            );
            titles.push(
                body.title
                    .unwrap_or_else(|| fallback_title(&file.rel, "书")),
            );
        }
        let ordered: Vec<(&[String], usize)> = files
            .iter()
            .enumerate()
            .map(|(index, file)| (file.rel.as_slice(), index))
            .collect();
        let mut toc = group(&ordered, 0, &titles);
        link_groups(&mut toc);
        println!(
            "{} 个文件，{} 张图，目录顶层：{:?}",
            files.len(),
            store.images.len(),
            toc.iter()
                .map(|node| node.title.as_str())
                .collect::<Vec<_>>()
        );
        assert!(!toc.is_empty());
    }
}

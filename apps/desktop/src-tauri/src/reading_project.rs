//! 阅读项目导入：递归扫描选中的文件夹，保留目录层级。
//!
//! 目录分类顺序：纯图片目录 → 图片书；Markdown 书稿目录 → 一本书；
//! 其余目录 → 文件夹节点并递归。书仍是普通 `books` 行，树节点只保存结构。

use crate::{db, doc_import, image_book, AppState};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const BOOK_EXTENSIONS: &[&str] = &[
    "epub", "pdf", "txt", "mobi", "azw", "azw3", "fb2", "fbz", "cbz",
];
const DOC_EXTENSIONS: &[&str] = &["md", "markdown", "html", "htm", "docx"];
const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "__pycache__",
    "dist",
    "build",
];
const MAX_DEPTH: usize = 8;
const MAX_NODES: usize = 2000;
const MAX_BOOKS: usize = 500;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedEntry {
    pub name: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectImportReport {
    pub project: db::Project,
    pub books: Vec<db::Book>,
    pub skipped: Vec<SkippedEntry>,
}

/// 扫描预览里的一项：只描述“会变成什么”，不落库。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanEntry {
    /// folder / book / document / image_book / manuscript
    pub kind: String,
    pub name: String,
    pub relative_path: String,
    pub book_count: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<ScanEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderScanReport {
    pub scan_id: String,
    pub root_path: String,
    pub title: String,
    /// folder / image_book / manuscript
    pub kind: String,
    pub entries: Vec<ScanEntry>,
    pub book_count: usize,
    pub skipped: Vec<SkippedEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectToolImport {
    pub project: db::Project,
    pub books: Vec<db::Book>,
    pub skipped: Vec<SkippedEntry>,
    pub audit_id: String,
}

/// 审计里的完整结果；重放时反序列化后再补 auditId。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectImportPayload {
    project: db::Project,
    books: Vec<db::Book>,
    skipped: Vec<SkippedEntry>,
}

struct ImportContext<'a> {
    state: &'a AppState,
    project_id: String,
    books: Vec<db::Book>,
    skipped: Vec<SkippedEntry>,
    nodes: usize,
    truncated: bool,
}

impl ImportContext<'_> {
    fn limit_reached(&mut self, name: &str) -> bool {
        if self.nodes < MAX_NODES && self.books.len() < MAX_BOOKS {
            return false;
        }
        if !self.truncated {
            self.truncated = true;
            self.skipped.push(SkippedEntry {
                name: name.to_string(),
                reason: format!(
                    "项目超过 {MAX_NODES} 个节点或 {MAX_BOOKS} 本书，已停止导入剩余内容"
                ),
            });
        }
        true
    }

    fn skip(&mut self, name: &str, reason: impl Into<String>) {
        self.skipped.push(SkippedEntry {
            name: name.to_string(),
            reason: reason.into(),
        });
    }

    fn attach(
        &mut self,
        book: db::Book,
        parent_id: Option<&str>,
        name: &str,
        relative_path: &str,
        position: i64,
    ) -> Result<(), String> {
        {
            let conn = self.state.db.lock().map_err(|_| "数据库忙".to_string())?;
            db::attach_book_to_project(
                &conn,
                &book.id,
                &self.project_id,
                parent_id,
                name,
                relative_path,
                position,
            )?;
        }
        self.nodes += 1;
        if !self.books.iter().any(|item| item.id == book.id) {
            self.books.push(book);
        }
        Ok(())
    }
}

pub fn import_folder(state: &AppState, raw_path: &str) -> Result<ProjectImportReport, String> {
    let root = PathBuf::from(raw_path.trim());
    if root.as_os_str().is_empty() {
        return Err("请选择一个文件夹".to_string());
    }
    let metadata = fs::metadata(&root).map_err(|error| format!("无法读取文件夹：{error}"))?;
    if !metadata.is_dir() {
        return Err("请选择一个文件夹".to_string());
    }
    let canonical = root.canonicalize().unwrap_or_else(|_| root.clone());
    let title = folder_title(&root);
    let project_id = project_id_for(&canonical);

    {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        db::ensure_project(
            &conn,
            &project_id,
            &title,
            "folder",
            Some(&canonical.to_string_lossy()),
        )?;
    }

    let mut context = ImportContext {
        state,
        project_id: project_id.clone(),
        books: Vec::new(),
        skipped: Vec::new(),
        nodes: 0,
        truncated: false,
    };

    if subtree_is_images(&root)? {
        import_image_folder(&mut context, &root, None, "", &title, 0)?;
    } else if is_manuscript_folder(&root) {
        import_document(&mut context, &root, None, "", &title, 0, true)?;
    } else {
        scan_directory(&mut context, &root, None, "", 0)?;
    }

    let has_trashed_books = context
        .skipped
        .iter()
        .any(|item| item.reason.starts_with("book_in_trash:"));
    if context.books.is_empty() && !has_trashed_books {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        db::delete_project(&conn, &project_id)?;
        let detail = context
            .skipped
            .iter()
            .map(|item| format!("{}：{}", item.name, item.reason))
            .collect::<Vec<_>>()
            .join("；");
        return Err(if detail.is_empty() {
            "文件夹是空的，没有可导入的书".to_string()
        } else {
            format!("没有找到可导入的书。{detail}")
        });
    }

    let project = {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        db::get_project(&conn, &project_id)?.ok_or_else(|| "导入后未找到项目".to_string())?
    };

    Ok(ProjectImportReport {
        project,
        books: context.books,
        skipped: context.skipped,
    })
}

/// 扫到一个文件夹的只读预览；路径只在这里由原生选择器提供，助手工具只认 scanId。
pub fn scan_folder(raw_path: &str) -> Result<FolderScanReport, String> {
    let root = PathBuf::from(raw_path.trim());
    if root.as_os_str().is_empty() {
        return Err("请选择一个文件夹".to_string());
    }
    let metadata = fs::metadata(&root).map_err(|error| format!("无法读取文件夹：{error}"))?;
    if !metadata.is_dir() {
        return Err("请选择一个文件夹".to_string());
    }
    let canonical = root.canonicalize().unwrap_or_else(|_| root.clone());
    let scan_id = remember_scan(&canonical);
    build_scan(&canonical, scan_id)
}

pub fn scan_folder_by_id(scan_id: &str) -> Result<FolderScanReport, String> {
    let root = scan_ticket(scan_id)?;
    build_scan(&root, scan_id.to_string())
}

fn build_scan(root: &Path, scan_id: String) -> Result<FolderScanReport, String> {
    let title = folder_title(root);
    let mut context = ScanContext {
        nodes: 0,
        books: 0,
        truncated: false,
        skipped: Vec::new(),
    };
    let (kind, entries) = if subtree_is_images(root)? {
        context.books = 1;
        context.nodes = 1;
        (
            "image_book".to_string(),
            vec![ScanEntry {
                kind: "image_book".to_string(),
                name: title.clone(),
                relative_path: title.clone(),
                book_count: 1,
                children: Vec::new(),
            }],
        )
    } else if is_manuscript_folder(root) {
        context.books = 1;
        context.nodes = 1;
        (
            "manuscript".to_string(),
            vec![ScanEntry {
                kind: "manuscript".to_string(),
                name: title.clone(),
                relative_path: title.clone(),
                book_count: 1,
                children: Vec::new(),
            }],
        )
    } else {
        (
            "folder".to_string(),
            scan_entries(&mut context, root, "", 0)?,
        )
    };
    Ok(FolderScanReport {
        scan_id,
        root_path: root.to_string_lossy().to_string(),
        title,
        kind,
        entries,
        book_count: context.books,
        skipped: context.skipped,
    })
}

/// 导入时按 scanId 取回路径，模型永远不直接传路径。
pub fn import_scan(
    state: &AppState,
    scan_id: &str,
    source_id: Option<&str>,
    tool_call_id: Option<&str>,
) -> Result<ProjectToolImport, String> {
    let root = scan_ticket(scan_id)?;
    let canonical = root.canonicalize().unwrap_or_else(|_| root.clone());
    // 导入有文件系统副作用：先看同一 tool call 是否已有终态。
    {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        if let Some((audit_id, result_json)) = crate::learning::replay_done(
            &conn,
            source_id.unwrap_or(""),
            tool_call_id,
            "导入文件夹",
        )? {
            let payload: ProjectImportPayload = serde_json::from_str(&result_json)
                .map_err(|error| format!("解析上次导入结果失败：{error}"))?;
            return Ok(ProjectToolImport {
                project: payload.project,
                books: payload.books,
                skipped: payload.skipped,
                audit_id,
            });
        }
    }
    let project_id = project_id_for(&canonical);
    let snapshot = {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        snapshot_before_import(&conn, &project_id)?
    };
    let known: Vec<String> = snapshot["bookProjects"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter_map(|row| row["bookId"].as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let args = json!({ "scanId": scan_id, "folder": canonical.to_string_lossy() });
    let audit_id = {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        crate::learning::insert_audit_full(
            &conn,
            "project_import_folder",
            source_id.unwrap_or(""),
            tool_call_id,
            &args,
            None,
            None,
            "running",
            crate::now_millis(),
        )?
    };
    let report = match import_folder(state, &canonical.to_string_lossy()) {
        Ok(report) => report,
        Err(reason) => {
            if let Ok(conn) = state.db.lock() {
                let _ = crate::learning::fail_audit(&conn, &audit_id, &reason);
            }
            return Err(reason);
        }
    };
    let created: Vec<String> = report
        .books
        .iter()
        .filter(|book| !known.contains(&book.id))
        .map(|book| book.id.clone())
        .collect();
    let undo = json!({
        "projectId": report.project.id,
        "projectExisted": snapshot["projectExisted"],
        "createdBookIds": created,
        "projects": snapshot["projects"],
        "nodes": snapshot["nodes"],
        "bookProjects": snapshot["bookProjects"],
    });
    let payload = ProjectImportPayload {
        project: report.project.clone(),
        books: report.books.clone(),
        skipped: report.skipped.clone(),
    };
    let result =
        serde_json::to_value(&payload).map_err(|error| format!("序列化导入结果失败：{error}"))?;
    {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        if let Err(reason) = crate::learning::finish_audit(&conn, &audit_id, &result, &undo) {
            // 审计写不进去就整单回滚，避免留下“写了但撤不回”的项目。
            let _ = crate::learning::fail_audit(&conn, &audit_id, &reason);
            undo_project_import(&conn, &state.data_dir, &undo)?;
            return Err(reason);
        }
    }
    Ok(ProjectToolImport {
        project: report.project,
        books: report.books,
        skipped: report.skipped,
        audit_id,
    })
}

struct ScanContext {
    nodes: usize,
    books: usize,
    truncated: bool,
    skipped: Vec<SkippedEntry>,
}

impl ScanContext {
    fn limit_reached(&mut self, name: &str) -> bool {
        if self.nodes < MAX_NODES && self.books < MAX_BOOKS {
            return false;
        }
        if !self.truncated {
            self.truncated = true;
            self.skipped.push(SkippedEntry {
                name: name.to_string(),
                reason: format!(
                    "项目超过 {MAX_NODES} 个节点或 {MAX_BOOKS} 本书，已停止扫描剩余内容"
                ),
            });
        }
        true
    }

    fn skip(&mut self, name: &str, reason: impl Into<String>) {
        self.skipped.push(SkippedEntry {
            name: name.to_string(),
            reason: reason.into(),
        });
    }

    fn book(&mut self, entry: ScanEntry) -> ScanEntry {
        self.nodes += 1;
        self.books += 1;
        entry
    }
}

fn scan_entries(
    context: &mut ScanContext,
    dir: &Path,
    prefix: &str,
    depth: usize,
) -> Result<Vec<ScanEntry>, String> {
    if depth > MAX_DEPTH {
        context.skip(&relative_label(prefix, dir), "目录层级超过 8 层，已跳过");
        return Ok(Vec::new());
    }
    let mut entries = visible_entries(dir)?;
    entries.sort_by_key(|path| entry_name(path).to_lowercase());

    let mut result = Vec::new();
    let mut images = 0usize;
    let mut first_image: Option<usize> = None;

    for entry in entries.iter() {
        if context.limit_reached(&entry_name(entry)) {
            break;
        }
        let name = entry_name(entry);
        if entry.is_file() && image_book::is_supported_image(entry) {
            images += 1;
            if first_image.is_none() {
                first_image = Some(result.len());
            }
            continue;
        }
        if entry.is_file() {
            let relative = join_relative(prefix, &name);
            if is_book_file(entry) {
                let stem = file_stem(entry);
                result.push(context.book(ScanEntry {
                    kind: "book".to_string(),
                    name: stem,
                    relative_path: relative,
                    book_count: 1,
                    children: Vec::new(),
                }));
            } else if is_doc_file(entry) {
                let stem = file_stem(entry);
                result.push(context.book(ScanEntry {
                    kind: "document".to_string(),
                    name: stem,
                    relative_path: relative,
                    book_count: 1,
                    children: Vec::new(),
                }));
            } else {
                context.skip(&relative, "不是支持的书或文档格式");
            }
            continue;
        }

        if !entry.is_dir() || is_skipped_dir(entry) {
            continue;
        }
        let relative = join_relative(prefix, &name);
        if depth + 1 > MAX_DEPTH {
            context.skip(&relative, "目录层级超过 8 层，已跳过");
            continue;
        }
        if subtree_is_images(entry)? {
            result.push(context.book(ScanEntry {
                kind: "image_book".to_string(),
                name: name.clone(),
                relative_path: relative,
                book_count: 1,
                children: Vec::new(),
            }));
        } else if is_manuscript_folder(entry) {
            result.push(context.book(ScanEntry {
                kind: "manuscript".to_string(),
                name: name.clone(),
                relative_path: relative,
                book_count: 1,
                children: Vec::new(),
            }));
        } else {
            let children = scan_entries(context, entry, &relative, depth + 1)?;
            let book_count = children.iter().map(|child| child.book_count).sum();
            context.nodes += 1;
            result.push(ScanEntry {
                kind: "folder".to_string(),
                name,
                relative_path: relative,
                book_count,
                children,
            });
        }
    }

    if images > 0 {
        let name = if prefix.is_empty() {
            "图片".to_string()
        } else {
            format!("{} 图片", dir_name(dir))
        };
        let relative = join_relative(prefix, &name);
        let entry = context.book(ScanEntry {
            kind: "image_book".to_string(),
            name,
            relative_path: relative,
            book_count: 1,
            children: Vec::new(),
        });
        let index = first_image.unwrap_or(result.len()).min(result.len());
        result.insert(index, entry);
    }

    Ok(result)
}

const SCAN_TICKET_LIMIT: usize = 8;

fn scan_tickets() -> &'static Mutex<Vec<(String, PathBuf)>> {
    static TICKETS: OnceLock<Mutex<Vec<(String, PathBuf)>>> = OnceLock::new();
    TICKETS.get_or_init(|| Mutex::new(Vec::new()))
}

fn remember_scan(root: &Path) -> String {
    let digest =
        Sha256::digest(format!("{}:{}", root.to_string_lossy(), crate::now_millis()).as_bytes());
    let id = format!("scan-{}", &hex::encode(digest)[..24]);
    let mut tickets = scan_tickets()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    tickets.push((id.clone(), root.to_path_buf()));
    if tickets.len() > SCAN_TICKET_LIMIT {
        let overflow = tickets.len() - SCAN_TICKET_LIMIT;
        tickets.drain(0..overflow);
    }
    id
}

fn scan_ticket(scan_id: &str) -> Result<PathBuf, String> {
    let tickets = scan_tickets()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    tickets
        .iter()
        .rev()
        .find(|(id, _)| id == scan_id)
        .map(|(_, path)| path.clone())
        .ok_or_else(|| "扫描结果已过期，请重新选择文件夹".to_string())
}

fn folder_title(root: &Path) -> String {
    root.file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.trim().is_empty())
        .unwrap_or("未命名项目")
        .chars()
        .take(300)
        .collect()
}

/// 导入前的完整快照：撤销时用它把项目树、书与项目的归属原样还原。
fn snapshot_before_import(conn: &Connection, project_id: &str) -> Result<Value, String> {
    let project_existed = conn
        .query_row(
            "SELECT 1 FROM projects WHERE id = ?1",
            params![project_id],
            |_| Ok(true),
        )
        .optional()
        .map_err(|error| format!("读取项目状态失败：{error}"))?
        .unwrap_or(false);

    let mut projects = Vec::new();
    {
        let mut statement = conn
            .prepare("SELECT id, title, created_at, kind, source_path FROM projects")
            .map_err(|error| format!("准备项目快照失败：{error}"))?;
        let rows = statement
            .query_map([], |row| {
                Ok(json!({
                    "id": row.get::<_, String>(0)?,
                    "title": row.get::<_, String>(1)?,
                    "createdAt": row.get::<_, i64>(2)?,
                    "kind": row.get::<_, String>(3)?,
                    "sourcePath": row.get::<_, Option<String>>(4)?,
                }))
            })
            .map_err(|error| format!("读取项目快照失败：{error}"))?;
        for row in rows {
            projects.push(row.map_err(|error| format!("读取项目快照失败：{error}"))?);
        }
    }

    let mut nodes = Vec::new();
    {
        let mut statement = conn
            .prepare(
                "SELECT id, project_id, parent_id, kind, name, relative_path, book_id, position
                 FROM project_nodes
                 WHERE project_id = ?1
                    OR book_id IN (
                        SELECT id FROM books WHERE project_id IS NOT NULL AND project_id <> ?1
                    )",
            )
            .map_err(|error| format!("准备目录快照失败：{error}"))?;
        let rows = statement
            .query_map(params![project_id], |row| {
                Ok(json!({
                    "id": row.get::<_, String>(0)?,
                    "projectId": row.get::<_, String>(1)?,
                    "parentId": row.get::<_, Option<String>>(2)?,
                    "kind": row.get::<_, String>(3)?,
                    "name": row.get::<_, String>(4)?,
                    "relativePath": row.get::<_, String>(5)?,
                    "bookId": row.get::<_, Option<String>>(6)?,
                    "position": row.get::<_, i64>(7)?,
                }))
            })
            .map_err(|error| format!("读取目录快照失败：{error}"))?;
        for row in rows {
            nodes.push(row.map_err(|error| format!("读取目录快照失败：{error}"))?);
        }
    }

    let mut book_projects = Vec::new();
    {
        let mut statement = conn
            .prepare("SELECT id, project_id FROM books")
            .map_err(|error| format!("准备书籍归属快照失败：{error}"))?;
        let rows = statement
            .query_map([], |row| {
                Ok(json!({
                    "bookId": row.get::<_, String>(0)?,
                    "projectId": row.get::<_, Option<String>>(1)?,
                }))
            })
            .map_err(|error| format!("读取书籍归属快照失败：{error}"))?;
        for row in rows {
            book_projects.push(row.map_err(|error| format!("读取书籍归属快照失败：{error}"))?);
        }
    }

    Ok(json!({
        "projectExisted": project_existed,
        "projects": projects,
        "nodes": nodes,
        "bookProjects": book_projects,
    }))
}

pub(crate) fn undo_project_import(
    conn: &Connection,
    data_dir: &Path,
    undo: &Value,
) -> Result<(), String> {
    let project_id = undo["projectId"]
        .as_str()
        .ok_or_else(|| "撤销载荷缺少项目".to_string())?;
    let created: Vec<String> = undo["createdBookIds"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter_map(|row| row.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();

    let mut moved = Vec::new();
    let mut trash_dirs = Vec::new();
    for book_id in &created {
        trash_dirs.push(stage_book_files(conn, data_dir, book_id, &mut moved)?);
    }

    let outcome = (|| -> Result<(), String> {
        for book_id in &created {
            db::delete_book(conn, book_id)?;
        }
        let tx = conn
            .unchecked_transaction()
            .map_err(|error| format!("开启撤销事务失败：{error}"))?;
        tx.execute(
            "DELETE FROM project_nodes WHERE project_id = ?1",
            params![project_id],
        )
        .map_err(|error| format!("清理项目目录失败：{error}"))?;
        if let Some(projects) = undo["projects"].as_array() {
            for row in projects {
                tx.execute(
                    "INSERT OR IGNORE INTO projects (id, title, created_at, kind, source_path)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        row["id"].as_str().unwrap_or_default(),
                        row["title"].as_str().unwrap_or_default(),
                        row["createdAt"].as_i64().unwrap_or(0),
                        row["kind"].as_str().unwrap_or("folder"),
                        row["sourcePath"].as_str(),
                    ],
                )
                .map_err(|error| format!("恢复项目失败：{error}"))?;
            }
        }
        if let Some(nodes) = undo["nodes"].as_array() {
            for node in nodes {
                tx.execute(
                    "INSERT OR REPLACE INTO project_nodes
                        (id, project_id, parent_id, kind, name, relative_path, book_id, position)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                    params![
                        node["id"].as_str().unwrap_or_default(),
                        node["projectId"].as_str().unwrap_or_default(),
                        node["parentId"].as_str(),
                        node["kind"].as_str().unwrap_or("folder"),
                        node["name"].as_str().unwrap_or_default(),
                        node["relativePath"].as_str().unwrap_or_default(),
                        node["bookId"].as_str(),
                        node["position"].as_i64().unwrap_or(0),
                    ],
                )
                .map_err(|error| format!("恢复项目目录失败：{error}"))?;
            }
        }
        if let Some(books) = undo["bookProjects"].as_array() {
            for row in books {
                tx.execute(
                    "UPDATE books SET project_id = ?2 WHERE id = ?1",
                    params![
                        row["bookId"].as_str().unwrap_or_default(),
                        row["projectId"].as_str()
                    ],
                )
                .map_err(|error| format!("恢复书籍归属失败：{error}"))?;
            }
        }
        if !undo["projectExisted"].as_bool().unwrap_or(false) {
            tx.execute("DELETE FROM projects WHERE id = ?1", params![project_id])
                .map_err(|error| format!("清理导入项目失败：{error}"))?;
        }
        tx.commit()
            .map_err(|error| format!("提交撤销事务失败：{error}"))
    })();

    match outcome {
        Ok(()) => {
            for book_id in &created {
                if let Ok(root) = crate::wiki_fs::book_root(data_dir, book_id) {
                    let _ = fs::remove_dir_all(root);
                }
            }
            for trash in &trash_dirs {
                let _ = fs::remove_dir_all(trash);
            }
            Ok(())
        }
        Err(reason) => {
            crate::restore_moved(&moved);
            Err(reason)
        }
    }
}

fn stage_book_files(
    conn: &Connection,
    data_dir: &Path,
    book_id: &str,
    moved: &mut Vec<(PathBuf, PathBuf)>,
) -> Result<PathBuf, String> {
    let file_name = db::file_name(conn, book_id)?;
    let cover_name = db::cover_name(conn, book_id)?;
    let books_dir = data_dir.join("books");
    let covers_dir = data_dir.join("covers");
    let trash = data_dir
        .join("staging")
        .join(format!("trash-{book_id}-{}", crate::now_millis()));
    if let Some(name) = file_name.as_deref() {
        if crate::validate_file_name(name, book_id).is_ok() {
            crate::stage_file(&books_dir.join(name), &trash.join(name), moved)?;
        }
    }
    if let Some(name) = cover_name.as_deref() {
        if crate::safe_file_name(name) {
            crate::stage_file(
                &covers_dir.join(name),
                &trash.join(format!("cover-{name}")),
                moved,
            )?;
        }
    }
    for sidecar in [
        crate::origin::file_name(book_id),
        crate::origin::legacy_image_file_name(book_id),
    ] {
        crate::stage_file(&books_dir.join(&sidecar), &trash.join(&sidecar), moved)?;
    }
    Ok(trash)
}

fn scan_directory(
    context: &mut ImportContext<'_>,
    dir: &Path,
    parent_id: Option<&str>,
    prefix: &str,
    depth: usize,
) -> Result<(), String> {
    if depth > MAX_DEPTH {
        context.skip(&relative_label(prefix, dir), "目录层级超过 8 层，已跳过");
        return Ok(());
    }
    let mut entries = visible_entries(dir)?;
    entries.sort_by_key(|path| entry_name(path).to_lowercase());

    let images = entries
        .iter()
        .filter(|path| path.is_file() && image_book::is_supported_image(path))
        .cloned()
        .collect::<Vec<_>>();
    let first_image_position = entries
        .iter()
        .position(|path| path.is_file() && image_book::is_supported_image(path));

    for (position, entry) in entries.iter().enumerate() {
        if context.limit_reached(&entry_name(entry)) {
            break;
        }
        let name = entry_name(entry);
        if entry.is_file() && image_book::is_supported_image(entry) {
            continue;
        }
        if entry.is_file() {
            let relative = join_relative(prefix, &name);
            if is_book_file(entry) {
                let stem = file_stem(entry);
                match crate::import_book_path(context.state, &entry.to_string_lossy()) {
                    Ok(book) => {
                        context.attach(book, parent_id, &stem, &relative, position as i64)?;
                    }
                    Err(reason) => context.skip(&relative, reason),
                }
            } else if is_doc_file(entry) {
                let stem = file_stem(entry);
                import_document(
                    context,
                    entry,
                    parent_id,
                    prefix,
                    &stem,
                    position as i64,
                    false,
                )?;
            } else {
                context.skip(&relative, "不是支持的书或文档格式");
            }
            continue;
        }

        if !entry.is_dir() {
            continue;
        }
        if is_skipped_dir(entry) {
            continue;
        }
        let relative = join_relative(prefix, &name);
        if depth + 1 > MAX_DEPTH {
            context.skip(&relative, "目录层级超过 8 层，已跳过");
            continue;
        }
        if subtree_is_images(entry)? {
            import_image_folder(context, entry, parent_id, prefix, &name, position as i64)?;
        } else if is_manuscript_folder(entry) {
            import_document(
                context,
                entry,
                parent_id,
                prefix,
                &name,
                position as i64,
                true,
            )?;
        } else {
            let folder_id = db::folder_node_id(&context.project_id, &relative);
            {
                let conn = context
                    .state
                    .db
                    .lock()
                    .map_err(|_| "数据库忙".to_string())?;
                db::ensure_folder_node(
                    &conn,
                    &context.project_id,
                    parent_id,
                    &name,
                    &relative,
                    position as i64,
                )?;
            }
            context.nodes += 1;
            scan_directory(context, entry, Some(&folder_id), &relative, depth + 1)?;
        }
    }

    // 同一目录下散落的图片合成一本图片书，位置取第一张图的位置。
    if let (Some(position), false) = (first_image_position, images.is_empty()) {
        let name = if prefix.is_empty() {
            "图片".to_string()
        } else {
            format!("{} 图片", dir_name(dir))
        };
        let relative = join_relative(prefix, &name);
        let paths = images
            .iter()
            .map(|path| path.to_string_lossy().to_string())
            .collect::<Vec<_>>();
        import_image(context, paths, parent_id, &name, &relative, position as i64);
    }

    Ok(())
}

/// 整棵子树只有图片时，整个目录成为一本图片书，不再生成文件夹节点。
fn import_image_folder(
    context: &mut ImportContext<'_>,
    dir: &Path,
    parent_id: Option<&str>,
    prefix: &str,
    name: &str,
    position: i64,
) -> Result<(), String> {
    let paths = match image_book::list_images(dir) {
        Ok(paths) => paths
            .iter()
            .map(|path| path.to_string_lossy().to_string())
            .collect::<Vec<_>>(),
        Err(reason) => {
            context.skip(name, reason);
            return Ok(());
        }
    };
    let relative = join_relative(prefix, name);
    import_image(context, paths, parent_id, name, &relative, position);
    Ok(())
}

fn import_image(
    context: &mut ImportContext<'_>,
    paths: Vec<String>,
    parent_id: Option<&str>,
    name: &str,
    relative_path: &str,
    position: i64,
) {
    if paths.is_empty() {
        return;
    }
    match image_book::import(context.state, paths, Some(name.to_string())) {
        Ok(book) => {
            if let Err(reason) = context.attach(book, parent_id, name, relative_path, position) {
                context.skip(relative_path, reason);
            }
        }
        Err(reason) => context.skip(relative_path, reason),
    }
}

fn import_document(
    context: &mut ImportContext<'_>,
    path: &Path,
    parent_id: Option<&str>,
    prefix: &str,
    name: &str,
    position: i64,
    is_folder: bool,
) -> Result<(), String> {
    let relative = if is_folder {
        join_relative(prefix, name)
    } else {
        join_relative(prefix, &file_name_with_extension(path))
    };
    match doc_import::import(context.state, &path.to_string_lossy(), "epub") {
        Ok(book) => {
            let ensured = {
                let conn = context
                    .state
                    .db
                    .lock()
                    .map_err(|_| "数据库忙".to_string())?;
                db::ensure_book_project(&conn, &book.id)
            };
            if let Err(reason) = ensured {
                context.skip(&relative, reason);
                return Ok(());
            }
            if let Err(reason) = context.attach(book, parent_id, name, &relative, position) {
                context.skip(&relative, reason);
            }
        }
        Err(reason) => context.skip(&relative, reason),
    }
    Ok(())
}

fn visible_entries(dir: &Path) -> Result<Vec<PathBuf>, String> {
    fs::read_dir(dir)
        .map_err(|error| format!("无法读取文件夹：{error}"))?
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|path| {
            !path
                .file_name()
                .and_then(|name| name.to_str())
                .map(|name| name.starts_with('.'))
                .unwrap_or(false)
        })
        .collect::<Vec<_>>()
        .into_iter()
        .map(Ok)
        .collect()
}

/// 递归判断子树是否只有图片：有任意书/文档就返回 false。
fn subtree_is_images(dir: &Path) -> Result<bool, String> {
    let mut has_image = false;
    let mut stack = vec![(dir.to_path_buf(), 0usize)];
    while let Some((current, depth)) = stack.pop() {
        if depth > MAX_DEPTH {
            return Ok(false);
        }
        for entry in visible_entries(&current)? {
            if entry.is_dir() {
                if !is_skipped_dir(&entry) {
                    stack.push((entry, depth + 1));
                }
                continue;
            }
            if image_book::is_supported_image(&entry) {
                has_image = true;
            } else if is_book_file(&entry) || is_doc_file(&entry) {
                return Ok(false);
            }
        }
    }
    Ok(has_image)
}

/// 直接放在目录里的 Markdown 书稿：至少两篇、没有书/图片/子目录。
fn is_manuscript_folder(dir: &Path) -> bool {
    let Ok(entries) = visible_entries(dir) else {
        return false;
    };
    let mut markdown = 0;
    for entry in entries {
        if entry.is_dir() {
            return false;
        }
        if image_book::is_supported_image(&entry) || is_book_file(&entry) {
            return false;
        }
        if is_markdown(&entry) {
            markdown += 1;
        } else {
            return false;
        }
    }
    markdown >= 2
}

fn is_book_file(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .map(|value| BOOK_EXTENSIONS.contains(&value.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn is_doc_file(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .map(|value| DOC_EXTENSIONS.contains(&value.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn is_markdown(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .map(|value| matches!(value.to_ascii_lowercase().as_str(), "md" | "markdown"))
        .unwrap_or(false)
}

fn is_skipped_dir(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .map(|name| SKIP_DIRS.contains(&name))
        .unwrap_or(false)
}

fn entry_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string())
}

fn file_stem(path: &Path) -> String {
    path.file_stem()
        .map(|name| name.to_string_lossy().to_string())
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| entry_name(path))
}

fn file_name_with_extension(path: &Path) -> String {
    entry_name(path)
}

fn dir_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| "未命名".to_string())
}

fn relative_label(prefix: &str, dir: &Path) -> String {
    join_relative(prefix, &dir_name(dir))
}

fn join_relative(prefix: &str, name: &str) -> String {
    if prefix.is_empty() {
        name.to_string()
    } else {
        format!("{prefix}/{name}")
    }
}

/// 同一个文件夹重复导入时复用同一个项目，靠规范化路径哈希保证稳定。
fn project_id_for(root: &Path) -> String {
    let digest = Sha256::digest(root.to_string_lossy().as_bytes());
    format!("project-{}", &hex::encode(digest)[..24])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "glossa-project-{tag}-{}-{}-{}",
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

    #[test]
    fn project_id_is_stable_for_the_same_folder() {
        let dir = temp_dir("stable");
        assert_eq!(project_id_for(&dir), project_id_for(&dir));
        let other = temp_dir("other");
        assert_ne!(project_id_for(&dir), project_id_for(&other));
    }

    #[test]
    fn recursive_import_keeps_two_folder_levels() {
        let root = temp_dir("tree");
        write(&root, "01-起诉/起诉状.txt", "第一行\n第二行\n");
        write(&root, "02-证据/合同/合同.txt", "合同正文\n");
        write(&root, "说明.md", "# 说明\n正文\n");

        let state = test_state(&temp_dir("state-tree"));
        let report = import_folder(&state, &root.to_string_lossy()).unwrap();
        assert_eq!(report.books.len(), 3);
        assert_eq!(report.project.kind, "folder");
        assert_eq!(report.project.book_count, 3);

        let conn = state.db.lock().unwrap();
        let nodes = db::list_project_nodes(&conn, &report.project.id).unwrap();
        assert!(nodes
            .iter()
            .any(|node| node.kind == "folder" && node.name == "01-起诉"));
        assert!(nodes
            .iter()
            .any(|node| node.kind == "folder" && node.name == "合同"));
        let nested = nodes
            .iter()
            .find(|node| node.relative_path == "02-证据/合同/合同.txt")
            .unwrap();
        assert!(nested.parent_id.is_some());
        let root_node = nodes
            .iter()
            .find(|node| node.relative_path == "说明.md")
            .unwrap();
        assert!(root_node.parent_id.is_none());
    }

    #[test]
    fn reimporting_the_same_folder_reuses_the_project() {
        let root = temp_dir("again");
        write(&root, "案卷/说明.txt", "第一行\n第二行\n");

        let state = test_state(&temp_dir("state-again"));
        let first = import_folder(&state, &root.to_string_lossy()).unwrap();
        let second = import_folder(&state, &root.to_string_lossy()).unwrap();
        assert_eq!(first.project.id, second.project.id);
        assert_eq!(second.project.book_count, 1);
        assert_eq!(second.books.len(), 1);

        let conn = state.db.lock().unwrap();
        let projects = db::list_projects(&conn).unwrap();
        assert_eq!(projects.len(), 1);
    }

    #[test]
    fn deleting_the_last_book_removes_the_project() {
        let root = temp_dir("delete");
        write(&root, "案卷/说明.txt", "第一行\n第二行\n");

        let state = test_state(&temp_dir("state-delete"));
        let report = import_folder(&state, &root.to_string_lossy()).unwrap();
        {
            let conn = state.db.lock().unwrap();
            db::delete_book(&conn, &report.books[0].id).unwrap();
            assert!(db::get_project(&conn, &report.project.id)
                .unwrap()
                .is_none());
            assert!(db::list_project_nodes(&conn, &report.project.id)
                .unwrap()
                .is_empty());
        }
    }

    #[test]
    fn scanning_a_folder_previews_books_without_writing() {
        let root = temp_dir("scan");
        write(&root, "01-起诉/起诉状.txt", "第一行\n第二行\n");
        write(&root, "02-证据/合同.txt", "合同正文\n");

        let report = scan_folder(&root.to_string_lossy()).unwrap();
        assert_eq!(report.kind, "folder");
        assert_eq!(report.book_count, 2);
        let folder = report
            .entries
            .iter()
            .find(|entry| entry.kind == "folder" && entry.name == "02-证据")
            .unwrap();
        assert_eq!(folder.book_count, 1);
        assert_eq!(folder.children[0].kind, "book");
        assert!(report.root_path.ends_with(report.title.as_str()));

        let again = scan_folder_by_id(&report.scan_id).unwrap();
        assert_eq!(again.book_count, 2);
        assert!(scan_folder_by_id("scan-missing").is_err());
    }

    #[test]
    fn importing_a_scan_is_audited_and_undo_removes_everything() {
        let root = temp_dir("scan-import");
        write(&root, "案卷/说明.txt", "第一行\n第二行\n");

        let state = test_state(&temp_dir("state-scan-import"));
        let scan = scan_folder(&root.to_string_lossy()).unwrap();
        let imported = import_scan(&state, &scan.scan_id, Some("s1"), None).unwrap();
        assert_eq!(imported.project.book_count, 1);
        assert!(!imported.audit_id.is_empty());

        let undo: Value = {
            let conn = state.db.lock().unwrap();
            let raw: String = conn
                .query_row(
                    "SELECT undo_json FROM tool_audit WHERE id = ?1",
                    params![imported.audit_id],
                    |row| row.get(0),
                )
                .unwrap();
            serde_json::from_str(&raw).unwrap()
        };
        {
            let conn = state.db.lock().unwrap();
            undo_project_import(&conn, &state.data_dir, &undo).unwrap();
            assert!(db::get_project(&conn, &imported.project.id)
                .unwrap()
                .is_none());
            assert!(db::list_projects(&conn).unwrap().is_empty());
            assert!(db::list_books(&conn).unwrap().is_empty());
        }
    }

    #[test]
    fn undoing_an_import_returns_a_moved_book_to_its_old_project() {
        let first = temp_dir("undo-first");
        write(&first, "书.txt", "同一本书\n");
        let second = temp_dir("undo-second");
        write(&second, "书.txt", "同一本书\n");

        let state = test_state(&temp_dir("state-undo"));
        let original = import_folder(&state, &first.to_string_lossy()).unwrap();
        let scan = scan_folder(&second.to_string_lossy()).unwrap();
        let moved = import_scan(&state, &scan.scan_id, None, None).unwrap();
        assert_ne!(moved.project.id, original.project.id);
        {
            let conn = state.db.lock().unwrap();
            let owner: Option<String> = conn
                .query_row(
                    "SELECT project_id FROM books WHERE id = ?1",
                    params![original.books[0].id],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(owner.as_deref(), Some(moved.project.id.as_str()));
        }

        let undo: Value = {
            let conn = state.db.lock().unwrap();
            let raw: String = conn
                .query_row(
                    "SELECT undo_json FROM tool_audit WHERE id = ?1",
                    params![moved.audit_id],
                    |row| row.get(0),
                )
                .unwrap();
            serde_json::from_str(&raw).unwrap()
        };
        {
            let conn = state.db.lock().unwrap();
            undo_project_import(&conn, &state.data_dir, &undo).unwrap();
            let owner: Option<String> = conn
                .query_row(
                    "SELECT project_id FROM books WHERE id = ?1",
                    params![original.books[0].id],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(owner.as_deref(), Some(original.project.id.as_str()));
            assert!(db::get_project(&conn, &moved.project.id).unwrap().is_none());
            let nodes = db::list_project_nodes(&conn, &original.project.id).unwrap();
            assert!(nodes
                .iter()
                .any(|node| node.book_id.as_deref() == Some(original.books[0].id.as_str())));
        }
    }
}

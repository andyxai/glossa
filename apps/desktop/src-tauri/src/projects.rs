//! 学习项目：目标 + 书单，一轮学习的组织单位。
//!
//! 项目只存自身与书单关系；章节进度、复习到期、掌握度全部实时从既有表算，
//! 避免第二份事实。写入统一在事务里，删除项目不碰书与学习记录。

use crate::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

const MAX_TITLE: usize = 120;
const MAX_GOAL: usize = 500;
const MAX_BOOKS: usize = 200;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectBookRow {
    pub book_id: String,
    pub title: String,
    pub author: Option<String>,
    pub format: String,
    pub role: String,
    pub position: i64,
    pub fraction: f64,
    pub chapter_count: i64,
    pub read_chapters: i64,
    pub concept_count: i64,
    pub solid_plus: i64,
    pub due: i64,
    pub pending_checks: i64,
    pub next_chapter_id: Option<String>,
    pub next_chapter_label: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MasteryDistribution {
    pub untested: i64,
    pub weak: i64,
    pub learning: i64,
    pub solid: i64,
    pub mastered: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRow {
    pub id: String,
    pub title: String,
    pub goal: String,
    pub kind: String,
    pub status: String,
    /// 影响任务语义的修改后递增，供范围快照判断是否过期。
    pub revision: String,
    pub domain_id: Option<String>,
    pub domain_name: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub book_count: i64,
    pub chapter_count: i64,
    pub read_chapters: i64,
    pub concept_count: i64,
    pub solid_plus: i64,
    pub due: i64,
    pub pending_checks: i64,
    pub mastery: MasteryDistribution,
    pub books: Vec<ProjectBookRow>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectActivityRow {
    pub id: String,
    pub kind: String,
    pub project_id: Option<String>,
    pub project_title: Option<String>,
    pub book_id: Option<String>,
    pub title: String,
    pub detail: String,
    pub at: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectBookInput {
    pub book_id: String,
    #[serde(default)]
    pub role: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCreateInput {
    pub title: String,
    #[serde(default)]
    pub goal: Option<String>,
    #[serde(default)]
    pub domain_id: Option<String>,
    #[serde(default)]
    pub books: Vec<ProjectBookInput>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectUpdateInput {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub goal: Option<String>,
    #[serde(default)]
    pub domain_id: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectBooksInput {
    pub project_id: String,
    #[serde(default)]
    pub books: Vec<ProjectBookInput>,
}

fn new_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let counter = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!(
        "project-{}-{}-{}",
        crate::now_millis(),
        std::process::id(),
        counter
    )
}

fn clean_title(raw: &str) -> Result<String, String> {
    let title = raw.trim();
    if title.is_empty() {
        return Err("项目名称不能为空".to_string());
    }
    if title.chars().count() > MAX_TITLE {
        return Err(format!("项目名称最多 {MAX_TITLE} 字"));
    }
    Ok(title.to_string())
}

fn clean_goal(raw: Option<&str>) -> Result<String, String> {
    let goal = raw.unwrap_or("").trim();
    if goal.chars().count() > MAX_GOAL {
        return Err(format!("项目目标最多 {MAX_GOAL} 字"));
    }
    Ok(goal.to_string())
}

fn clean_domain(conn: &Connection, raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(value) = raw.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM domains WHERE id = ?1",
            params![value],
            |row| row.get(0),
        )
        .map_err(|error| format!("检查领域失败：{error}"))?;
    if exists == 0 {
        return Err("关联的领域不存在".to_string());
    }
    Ok(Some(value.to_string()))
}

fn clean_books(
    conn: &Connection,
    raw: &[ProjectBookInput],
) -> Result<Vec<(String, String)>, String> {
    if raw.is_empty() {
        return Err("项目至少需要一本书".to_string());
    }
    if raw.len() > MAX_BOOKS {
        return Err(format!("一个项目最多 {MAX_BOOKS} 本书"));
    }
    let mut seen = std::collections::HashSet::new();
    let mut books = Vec::with_capacity(raw.len());
    for item in raw {
        let book_id = item.book_id.trim();
        if book_id.is_empty() {
            return Err("书单里有空的书籍 id".to_string());
        }
        if !seen.insert(book_id.to_string()) {
            return Err("同一本书不能在项目里重复出现".to_string());
        }
        let role = item.role.as_deref().unwrap_or("core");
        if role != "core" && role != "reference" {
            return Err("书籍角色只能是 core 或 reference".to_string());
        }
        let exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM active_books WHERE id = ?1",
                params![book_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("检查书籍失败：{error}"))?;
        if exists == 0 {
            return Err(format!("书籍不存在：{book_id}"));
        }
        books.push((book_id.to_string(), role.to_string()));
    }
    Ok(books)
}

fn mastery_distribution(
    conn: &Connection,
    project_id: &str,
) -> Result<MasteryDistribution, String> {
    let mut statement = conn
        .prepare(
            "SELECT COALESCE(m.state, 'untested') AS state, COUNT(DISTINCT e.id)
             FROM entities e
             JOIN entity_sources s ON s.entity_id = e.id
             LEFT JOIN mastery m ON m.entity_id = e.id
             WHERE e.merged_into IS NULL
               AND s.book_id IN (
                 SELECT book_id FROM learning_project_books WHERE project_id = ?1
               )
             GROUP BY state",
        )
        .map_err(|error| format!("准备项目掌握度失败：{error}"))?;
    let rows = statement
        .query_map(params![project_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(|error| format!("查询项目掌握度失败：{error}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取项目掌握度失败：{error}"))?;
    let mut distribution = MasteryDistribution::default();
    for (state, count) in rows {
        match state.as_str() {
            "weak" => distribution.weak = count,
            "learning" => distribution.learning = count,
            "solid" => distribution.solid = count,
            "mastered" => distribution.mastered = count,
            _ => distribution.untested = count,
        }
    }
    Ok(distribution)
}

fn project_books(
    conn: &Connection,
    project_id: &str,
    now: i64,
) -> Result<Vec<ProjectBookRow>, String> {
    let mut statement = conn
        .prepare(
            "SELECT pb.book_id, b.title, b.author, b.format, pb.role, pb.position,
                    COALESCE(r.fraction, 0)
             FROM learning_project_books pb
             JOIN active_books b ON b.id = pb.book_id
             LEFT JOIN reading_progress r ON r.book_id = b.id
             WHERE pb.project_id = ?1
             ORDER BY pb.position, pb.created_at",
        )
        .map_err(|error| format!("准备项目书单失败：{error}"))?;
    let base = statement
        .query_map(params![project_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, f64>(6)?,
            ))
        })
        .map_err(|error| format!("查询项目书单失败：{error}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取项目书单失败：{error}"))?;

    let mut books = Vec::with_capacity(base.len());
    for (book_id, title, author, format, role, position, fraction) in base {
        let fraction = fraction.clamp(0.0, 1.0);
        let chapter_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM chapters WHERE book_id = ?1",
                params![book_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("查询章节数失败：{error}"))?;
        let read_chapters =
            ((fraction * chapter_count as f64).round() as i64).clamp(0, chapter_count);

        let (concept_count, solid_plus): (i64, i64) = conn
            .query_row(
                "SELECT COUNT(DISTINCT e.id),
                        COALESCE(SUM(CASE WHEN m.state IN ('solid','mastered') THEN 1 ELSE 0 END), 0)
                 FROM entities e
                 JOIN entity_sources s ON s.entity_id = e.id
                 LEFT JOIN mastery m ON m.entity_id = e.id
                 WHERE e.merged_into IS NULL AND s.book_id = ?1",
                params![book_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|error| format!("查询书籍掌握度失败：{error}"))?;

        let (due, pending_checks): (i64, i64) = conn
            .query_row(
                "SELECT
                   (SELECT COUNT(*) FROM review_items
                    WHERE book_id = ?1 AND deleted_at IS NULL AND paused = 0 AND due_at <= ?2),
                   (SELECT COUNT(*) FROM chapter_checks
                    WHERE book_id = ?1 AND status = 'pending')",
                params![book_id, now],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|error| format!("查询书籍复习提醒失败：{error}"))?;

        let (next_chapter_id, next_chapter_label) =
            if chapter_count > 0 && read_chapters < chapter_count {
                // 下一章必须和 read_chapters 用同一口径（round），否则会指向已读章节。
                let offset = read_chapters.clamp(0, chapter_count - 1);
                conn.query_row(
                    "SELECT id, COALESCE(NULLIF(label, ''), '第 ' || (idx + 1) || ' 章')
                 FROM chapters WHERE book_id = ?1 ORDER BY idx LIMIT 1 OFFSET ?2",
                    params![book_id, offset],
                    |row| {
                        Ok((
                            Some(row.get::<_, String>(0)?),
                            Some(row.get::<_, String>(1)?),
                        ))
                    },
                )
                .optional()
                .map_err(|error| format!("查询下一章失败：{error}"))?
                .unwrap_or((None, None))
            } else {
                (None, None)
            };

        books.push(ProjectBookRow {
            book_id,
            title,
            author,
            format,
            role,
            position,
            fraction,
            chapter_count,
            read_chapters,
            concept_count,
            solid_plus,
            due,
            pending_checks,
            next_chapter_id,
            next_chapter_label,
        });
    }
    Ok(books)
}

fn load_project(
    conn: &Connection,
    project_id: &str,
    now: i64,
) -> Result<Option<ProjectRow>, String> {
    let header = conn
        .query_row(
            "SELECT p.id, p.title, p.goal, p.kind, p.status, p.domain_id, d.name, p.revision,
                    p.created_at, p.updated_at
             FROM learning_projects p
             LEFT JOIN domains d ON d.id = p.domain_id
             WHERE p.id = ?1",
            params![project_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, i64>(8)?,
                    row.get::<_, i64>(9)?,
                ))
            },
        )
        .optional()
        .map_err(|error| format!("读取项目失败：{error}"))?;
    let Some((
        id,
        title,
        goal,
        kind,
        status,
        domain_id,
        domain_name,
        revision,
        created_at,
        updated_at,
    )) = header
    else {
        return Ok(None);
    };

    let books = project_books(conn, &id, now)?;
    let mastery = mastery_distribution(conn, &id)?;
    let concept_count =
        mastery.untested + mastery.weak + mastery.learning + mastery.solid + mastery.mastered;
    let solid_plus = mastery.solid + mastery.mastered;
    let chapter_count = books.iter().map(|book| book.chapter_count).sum();
    let read_chapters = books.iter().map(|book| book.read_chapters).sum();
    let due = books.iter().map(|book| book.due).sum();
    let pending_checks = books.iter().map(|book| book.pending_checks).sum();

    Ok(Some(ProjectRow {
        id,
        title,
        goal,
        kind,
        status,
        revision,
        domain_id,
        domain_name,
        created_at,
        updated_at,
        book_count: books.len() as i64,
        chapter_count,
        read_chapters,
        concept_count,
        solid_plus,
        due,
        pending_checks,
        mastery,
        books,
    }))
}

fn list_locked(
    conn: &Connection,
    include_archived: bool,
    project_id: Option<&str>,
) -> Result<Vec<ProjectRow>, String> {
    let mut statement = conn
        .prepare(
            "SELECT p.id FROM learning_projects p
             WHERE (?1 = 1 OR p.status = 'active')
               AND (?2 IS NULL OR p.id = ?2)
             ORDER BY CASE p.status WHEN 'active' THEN 0 ELSE 1 END,
                      p.updated_at DESC, p.created_at DESC",
        )
        .map_err(|error| format!("准备项目列表失败：{error}"))?;
    let ids = statement
        .query_map(params![i64::from(include_archived), project_id], |row| {
            row.get::<_, String>(0)
        })
        .map_err(|error| format!("查询项目列表失败：{error}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取项目列表失败：{error}"))?;
    let now = crate::now_millis();
    let mut projects = Vec::with_capacity(ids.len());
    for id in ids {
        if let Some(project) = load_project(conn, &id, now)? {
            projects.push(project);
        }
    }
    Ok(projects)
}

#[tauri::command]
pub fn learning_projects_list(
    state: State<'_, AppState>,
    include_archived: Option<bool>,
) -> Result<Vec<ProjectRow>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    list_locked(&conn, include_archived.unwrap_or(false), None)
}

#[tauri::command]
pub fn learning_project_get(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<ProjectRow, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    load_project(&conn, project_id.trim(), crate::now_millis())?
        .ok_or_else(|| "项目不存在".to_string())
}

#[tauri::command]
pub fn learning_project_create(
    state: State<'_, AppState>,
    input: ProjectCreateInput,
) -> Result<ProjectRow, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    create_project_row(&conn, &input)
}

fn create_project_row(conn: &Connection, input: &ProjectCreateInput) -> Result<ProjectRow, String> {
    let title = clean_title(&input.title)?;
    let goal = clean_goal(input.goal.as_deref())?;
    let domain_id = clean_domain(conn, input.domain_id.as_deref())?;
    let books = clean_books(conn, &input.books)?;
    let id = new_id();
    let now = crate::now_millis();
    let kind = if books.len() > 1 { "multi" } else { "single" };

    let transaction = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启项目事务失败：{error}"))?;
    transaction
        .execute(
            "INSERT INTO learning_projects
               (id, title, goal, kind, domain_id, status, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'active', ?6, ?6)",
            params![id, title, goal, kind, domain_id, now],
        )
        .map_err(|error| format!("创建项目失败：{error}"))?;
    for (position, (book_id, role)) in books.iter().enumerate() {
        transaction
            .execute(
                "INSERT INTO learning_project_books
                   (project_id, book_id, position, role, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, book_id, position as i64, role, now],
            )
            .map_err(|error| format!("写入项目书单失败：{error}"))?;
    }
    transaction
        .commit()
        .map_err(|error| format!("提交项目失败：{error}"))?;
    load_project(conn, &id, now)?.ok_or_else(|| "项目创建后读取失败".to_string())
}

#[tauri::command]
pub fn learning_project_update(
    state: State<'_, AppState>,
    input: ProjectUpdateInput,
) -> Result<ProjectRow, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    update_project_row(&conn, &input)
}

fn update_project_row(conn: &Connection, input: &ProjectUpdateInput) -> Result<ProjectRow, String> {
    let id = input.id.trim();
    let title = clean_title(&input.title)?;
    let goal = clean_goal(input.goal.as_deref())?;
    let domain_id = clean_domain(conn, input.domain_id.as_deref())?;
    let status = input.status.as_deref().unwrap_or("active");
    if status != "active" && status != "archived" {
        return Err("项目状态只能是 active 或 archived".to_string());
    }
    let now = crate::now_millis();
    let changed = conn
        .execute(
            "UPDATE learning_projects
             SET title = ?2, goal = ?3, domain_id = ?4, status = ?5,
                 revision = CAST(revision AS INTEGER) + 1, updated_at = ?6
             WHERE id = ?1",
            params![id, title, goal, domain_id, status, now],
        )
        .map_err(|error| format!("更新项目失败：{error}"))?;
    if changed == 0 {
        return Err("项目不存在".to_string());
    }
    load_project(conn, id, now)?.ok_or_else(|| "项目更新后读取失败".to_string())
}

#[tauri::command]
pub fn learning_project_books_set(
    state: State<'_, AppState>,
    input: ProjectBooksInput,
) -> Result<ProjectRow, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    replace_project_books(&conn, &input.project_id, &input.books)
}

fn replace_project_books(
    conn: &Connection,
    project_id: &str,
    raw_books: &[ProjectBookInput],
) -> Result<ProjectRow, String> {
    let id = project_id.trim();
    let books = clean_books(conn, raw_books)?;
    let now = crate::now_millis();
    let kind = if books.len() > 1 { "multi" } else { "single" };
    let transaction = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启书单事务失败：{error}"))?;
    let exists: i64 = transaction
        .query_row(
            "SELECT COUNT(*) FROM learning_projects WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .map_err(|error| format!("检查项目失败：{error}"))?;
    if exists == 0 {
        return Err("项目不存在".to_string());
    }
    transaction
        .execute(
            "DELETE FROM learning_project_books WHERE project_id = ?1",
            params![id],
        )
        .map_err(|error| format!("清空项目书单失败：{error}"))?;
    for (position, (book_id, role)) in books.iter().enumerate() {
        transaction
            .execute(
                "INSERT INTO learning_project_books
                   (project_id, book_id, position, role, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, book_id, position as i64, role, now],
            )
            .map_err(|error| format!("写入项目书单失败：{error}"))?;
    }
    transaction
        .execute(
            "UPDATE learning_projects
             SET kind = ?2, revision = CAST(revision AS INTEGER) + 1, updated_at = ?3
             WHERE id = ?1",
            params![id, kind, now],
        )
        .map_err(|error| format!("更新项目失败：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("提交书单失败：{error}"))?;
    load_project(conn, id, now)?.ok_or_else(|| "书单更新后读取失败".to_string())
}

#[tauri::command]
pub fn learning_project_delete(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let changed = conn
        .execute(
            "DELETE FROM learning_projects WHERE id = ?1",
            params![project_id.trim()],
        )
        .map_err(|error| format!("删除项目失败：{error}"))?;
    if changed == 0 {
        return Err("项目不存在".to_string());
    }
    Ok(())
}

fn push_activity(
    rows: &mut Vec<ProjectActivityRow>,
    seen: &mut std::collections::HashSet<String>,
    row: ProjectActivityRow,
) {
    if seen.insert(row.id.clone()) {
        rows.push(row);
    }
}

#[tauri::command]
pub fn learning_project_activity(
    state: State<'_, AppState>,
    project_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<ProjectActivityRow>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    activity_rows(&conn, project_id.as_deref(), limit)
}

fn activity_rows(
    conn: &Connection,
    project_id: Option<&str>,
    limit: Option<i64>,
) -> Result<Vec<ProjectActivityRow>, String> {
    let filter = project_id.map(str::trim).filter(|id| !id.is_empty());
    let limit = limit.unwrap_or(12).clamp(1, 50);
    let mut rows = Vec::new();
    let mut seen = std::collections::HashSet::new();

    let mut statement = conn
        .prepare(
            "SELECT c.id, pb.project_id, p.title, b.id, b.title,
                    COALESCE(NULLIF(ch.label, ''), '第 ' || (ch.idx + 1) || ' 章'),
                    c.completed_at
             FROM chapter_checks c
             JOIN chapters ch ON ch.id = c.chapter_id
             JOIN active_books b ON b.id = c.book_id
             JOIN learning_project_books pb ON pb.book_id = b.id
             JOIN learning_projects p ON p.id = pb.project_id
             WHERE c.status = 'completed' AND c.completed_at IS NOT NULL
               AND (?1 IS NULL OR pb.project_id = ?1)
             ORDER BY c.completed_at DESC LIMIT ?2",
        )
        .map_err(|error| format!("准备项目章节动态失败：{error}"))?;
    let chapters = statement
        .query_map(params![filter, limit], |row| {
            Ok(ProjectActivityRow {
                id: format!("chapter-{}", row.get::<_, String>(0)?),
                kind: "chapter".to_string(),
                project_id: Some(row.get(1)?),
                project_title: Some(row.get(2)?),
                book_id: Some(row.get(3)?),
                title: format!(
                    "读完《{}》{}",
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?
                ),
                detail: "章末检验已完成".to_string(),
                at: row.get(6)?,
            })
        })
        .map_err(|error| format!("查询项目章节动态失败：{error}"))?;
    for row in chapters {
        push_activity(
            &mut rows,
            &mut seen,
            row.map_err(|error| error.to_string())?,
        );
    }

    let mut statement = conn
        .prepare(
            "SELECT ev.id, pb.project_id, p.title, ev.book_id, b.title,
                    e.canonical_name, ev.kind, ev.created_at
             FROM mastery_evidence ev
             JOIN entities e ON e.id = ev.entity_id
             LEFT JOIN books b ON b.id = ev.book_id
             JOIN learning_project_books pb ON pb.book_id = ev.book_id
             JOIN learning_projects p ON p.id = pb.project_id
             WHERE ev.deleted_at IS NULL
               AND (?1 IS NULL OR pb.project_id = ?1)
             ORDER BY ev.created_at DESC LIMIT ?2",
        )
        .map_err(|error| format!("准备项目证据动态失败：{error}"))?;
    let evidence = statement
        .query_map(params![filter, limit], |row| {
            let kind: String = row.get(6)?;
            let label = match kind.as_str() {
                "choice_correct" => "选择题答对",
                "choice_incorrect" => "选择题答错",
                "short_answer" => "简答评分",
                "feynman" => "费曼讲述",
                "socratic" => "苏格拉底确认",
                "self_rating" => "复习自评",
                _ => "手动修正",
            };
            Ok(ProjectActivityRow {
                id: format!("evidence-{}", row.get::<_, String>(0)?),
                kind: "evidence".to_string(),
                project_id: Some(row.get(1)?),
                project_title: Some(row.get(2)?),
                book_id: row.get(3)?,
                title: format!("{} · {}", row.get::<_, String>(5)?, label),
                detail: row
                    .get::<_, Option<String>>(4)?
                    .map(|title| format!("《{title}》"))
                    .unwrap_or_else(|| "学习证据".to_string()),
                at: row.get(7)?,
            })
        })
        .map_err(|error| format!("查询项目证据动态失败：{error}"))?;
    for row in evidence {
        push_activity(
            &mut rows,
            &mut seen,
            row.map_err(|error| error.to_string())?,
        );
    }

    let mut statement = conn
        .prepare(
            "SELECT s.id, pb.project_id, p.title, s.book_id, b.title,
                    COALESCE(e.canonical_name, '整本书'), s.completed_at
             FROM learning_sessions s
             JOIN learning_project_books pb ON pb.book_id = s.book_id
             JOIN learning_projects p ON p.id = pb.project_id
             JOIN active_books b ON b.id = s.book_id
             LEFT JOIN entities e ON e.id = s.entity_id
             WHERE s.status = 'completed' AND s.completed_at IS NOT NULL
               AND (?1 IS NULL OR pb.project_id = ?1)
             ORDER BY s.completed_at DESC LIMIT ?2",
        )
        .map_err(|error| format!("准备项目讲述动态失败：{error}"))?;
    let sessions = statement
        .query_map(params![filter, limit], |row| {
            Ok(ProjectActivityRow {
                id: format!("session-{}", row.get::<_, String>(0)?),
                kind: "session".to_string(),
                project_id: Some(row.get(1)?),
                project_title: Some(row.get(2)?),
                book_id: Some(row.get(3)?),
                title: format!("讲了一遍「{}」", row.get::<_, String>(5)?),
                detail: format!("《{}》", row.get::<_, String>(4)?),
                at: row.get(6)?,
            })
        })
        .map_err(|error| format!("查询项目讲述动态失败：{error}"))?;
    for row in sessions {
        push_activity(
            &mut rows,
            &mut seen,
            row.map_err(|error| error.to_string())?,
        );
    }

    if filter.is_none() {
        let mut statement = conn
            .prepare(
                "SELECT id, title, created_at FROM learning_projects
                 ORDER BY created_at DESC LIMIT ?1",
            )
            .map_err(|error| format!("准备项目动态失败：{error}"))?;
        let projects = statement
            .query_map(params![limit], |row| {
                Ok(ProjectActivityRow {
                    id: format!("project-{}", row.get::<_, String>(0)?),
                    kind: "project".to_string(),
                    project_id: Some(row.get(0)?),
                    project_title: Some(row.get(1)?),
                    book_id: None,
                    title: format!("新建项目「{}」", row.get::<_, String>(1)?),
                    detail: "开始一轮学习".to_string(),
                    at: row.get(2)?,
                })
            })
            .map_err(|error| format!("查询项目动态失败：{error}"))?;
        for row in projects {
            push_activity(
                &mut rows,
                &mut seen,
                row.map_err(|error| error.to_string())?,
            );
        }
    }

    rows.sort_by(|left, right| right.at.cmp(&left.at));
    rows.truncate(limit as usize);
    Ok(rows)
}

// ---------------------------------------------------------------------------
// 助手写工具：走与界面相同的写入路径，成功后立即落一条可撤销审计。
// 撤销载荷只存反演所需的最小字段，不复制项目统计。
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectToolResult {
    pub project: ProjectRow,
    pub audit_id: String,
}

fn snapshot_project_fields(
    conn: &Connection,
    project_id: &str,
) -> Result<serde_json::Value, String> {
    let row: Option<(String, String, Option<String>, String)> = conn
        .query_row(
            "SELECT title, goal, domain_id, status FROM learning_projects WHERE id = ?1",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| format!("读取项目旧值失败：{error}"))?;
    let Some((title, goal, domain_id, status)) = row else {
        return Err("项目不存在".to_string());
    };
    Ok(serde_json::json!({
        "title": title,
        "goal": goal,
        "domainId": domain_id,
        "status": status,
    }))
}

fn snapshot_project_books(
    conn: &Connection,
    project_id: &str,
) -> Result<Vec<serde_json::Value>, String> {
    let mut statement = conn
        .prepare(
            "SELECT book_id, role, position FROM learning_project_books
             WHERE project_id = ?1 ORDER BY position",
        )
        .map_err(|error| format!("准备读取项目书单失败：{error}"))?;
    let rows = statement
        .query_map(params![project_id], |row| {
            Ok(serde_json::json!({
                "bookId": row.get::<_, String>(0)?,
                "role": row.get::<_, String>(1)?,
                "position": row.get::<_, i64>(2)?,
            }))
        })
        .map_err(|error| format!("查询项目书单失败：{error}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取项目书单失败：{error}"))?;
    Ok(rows)
}

fn record_project_audit(
    conn: &Connection,
    tool_id: &str,
    source_id: Option<&str>,
    tool_call_id: Option<&str>,
    args: &serde_json::Value,
    result: &serde_json::Value,
    undo: &serde_json::Value,
) -> Result<String, String> {
    crate::learning::insert_audit_full(
        conn,
        tool_id,
        source_id.unwrap_or("assistant"),
        tool_call_id,
        args,
        Some(result),
        Some(undo),
        "done",
        crate::now_millis(),
    )
}

/// done 重放：按结果里的 projectId 重新读当前项目，返回与首次一致的结构。
fn replay_project(
    conn: &Connection,
    source_id: Option<&str>,
    tool_call_id: Option<&str>,
    label: &str,
) -> Result<Option<ProjectToolResult>, String> {
    let Some((audit_id, result_json)) =
        crate::learning::replay_done(conn, source_id.unwrap_or("assistant"), tool_call_id, label)?
    else {
        return Ok(None);
    };
    let result: serde_json::Value = serde_json::from_str(&result_json)
        .map_err(|error| format!("解析上次项目结果失败：{error}"))?;
    let project_id = result
        .get("projectId")
        .and_then(|value| value.as_str())
        .ok_or_else(|| "上次项目审计缺少项目 id".to_string())?;
    let project = load_project(conn, project_id, crate::now_millis())?
        .ok_or_else(|| "上次操作的项目已不存在".to_string())?;
    Ok(Some(ProjectToolResult { project, audit_id }))
}

#[tauri::command]
pub fn learning_tool_project_create(
    state: State<'_, AppState>,
    input: ProjectCreateInput,
    source_id: Option<String>,
    tool_call_id: Option<String>,
) -> Result<ProjectToolResult, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    if let Some(result) = replay_project(
        &conn,
        source_id.as_deref(),
        tool_call_id.as_deref(),
        "创建项目",
    )? {
        return Ok(result);
    }
    let args =
        serde_json::to_value(&input).map_err(|error| format!("序列化工具参数失败：{error}"))?;
    let project = create_project_row(&conn, &input)?;
    let undo = serde_json::json!({ "projectId": project.id });
    let result = serde_json::json!({
        "projectId": project.id,
        "title": project.title,
        "bookCount": project.book_count,
    });
    let audit_id = match record_project_audit(
        &conn,
        "project_create",
        source_id.as_deref(),
        tool_call_id.as_deref(),
        &args,
        &result,
        &undo,
    ) {
        Ok(id) => id,
        Err(error) => {
            // 审计没落库就把项目撤回，避免出现“操作了但查不到记录”。
            let _ = undo_project_create(&conn, &undo);
            return Err(error);
        }
    };
    Ok(ProjectToolResult { project, audit_id })
}

#[tauri::command]
pub fn learning_tool_project_update(
    state: State<'_, AppState>,
    input: ProjectUpdateInput,
    source_id: Option<String>,
    tool_call_id: Option<String>,
) -> Result<ProjectToolResult, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    if let Some(result) = replay_project(
        &conn,
        source_id.as_deref(),
        tool_call_id.as_deref(),
        "修改项目",
    )? {
        return Ok(result);
    }
    let project_id = input.id.trim().to_string();
    let previous = snapshot_project_fields(&conn, &project_id)?;
    let args =
        serde_json::to_value(&input).map_err(|error| format!("序列化工具参数失败：{error}"))?;
    let project = update_project_row(&conn, &input)?;
    let undo = serde_json::json!({ "projectId": project_id, "previous": previous });
    let result = serde_json::json!({
        "projectId": project.id,
        "title": project.title,
        "status": project.status,
    });
    let audit_id = match record_project_audit(
        &conn,
        "project_update",
        source_id.as_deref(),
        tool_call_id.as_deref(),
        &args,
        &result,
        &undo,
    ) {
        Ok(id) => id,
        Err(error) => {
            let _ = undo_project_update(&conn, &undo);
            return Err(error);
        }
    };
    Ok(ProjectToolResult { project, audit_id })
}

#[tauri::command]
pub fn learning_tool_project_books_set(
    state: State<'_, AppState>,
    input: ProjectBooksInput,
    source_id: Option<String>,
    tool_call_id: Option<String>,
) -> Result<ProjectToolResult, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    if let Some(result) = replay_project(
        &conn,
        source_id.as_deref(),
        tool_call_id.as_deref(),
        "调整书单",
    )? {
        return Ok(result);
    }
    let project_id = input.project_id.trim().to_string();
    snapshot_project_fields(&conn, &project_id)?;
    let previous = snapshot_project_books(&conn, &project_id)?;
    let args =
        serde_json::to_value(&input).map_err(|error| format!("序列化工具参数失败：{error}"))?;
    let project = replace_project_books(&conn, &input.project_id, &input.books)?;
    let undo = serde_json::json!({ "projectId": project_id, "previous": previous });
    let result = serde_json::json!({
        "projectId": project.id,
        "title": project.title,
        "bookCount": project.book_count,
    });
    let audit_id = match record_project_audit(
        &conn,
        "project_books_set",
        source_id.as_deref(),
        tool_call_id.as_deref(),
        &args,
        &result,
        &undo,
    ) {
        Ok(id) => id,
        Err(error) => {
            let _ = undo_project_books(&conn, &undo);
            return Err(error);
        }
    };
    Ok(ProjectToolResult { project, audit_id })
}

pub(crate) fn undo_project_create(
    conn: &Connection,
    undo: &serde_json::Value,
) -> Result<(), String> {
    let project_id = undo["projectId"]
        .as_str()
        .ok_or_else(|| "撤销载荷缺少项目".to_string())?;
    conn.execute(
        "DELETE FROM learning_project_books WHERE project_id = ?1",
        params![project_id],
    )
    .map_err(|error| format!("撤销项目书单失败：{error}"))?;
    conn.execute(
        "DELETE FROM learning_projects WHERE id = ?1",
        params![project_id],
    )
    .map_err(|error| format!("撤销项目失败：{error}"))?;
    Ok(())
}

pub(crate) fn undo_project_update(
    conn: &Connection,
    undo: &serde_json::Value,
) -> Result<(), String> {
    let project_id = undo["projectId"]
        .as_str()
        .ok_or_else(|| "撤销载荷缺少项目".to_string())?;
    let previous = &undo["previous"];
    let title = previous["title"]
        .as_str()
        .ok_or_else(|| "撤销载荷缺少项目旧名称".to_string())?;
    let goal = previous["goal"].as_str().unwrap_or("");
    let domain_id = previous["domainId"].as_str();
    let status = previous["status"].as_str().unwrap_or("active");
    let changed = conn
        .execute(
            "UPDATE learning_projects
             SET title = ?2, goal = ?3, domain_id = ?4, status = ?5,
                 revision = CAST(revision AS INTEGER) + 1, updated_at = ?6
             WHERE id = ?1",
            params![
                project_id,
                title,
                goal,
                domain_id,
                status,
                crate::now_millis()
            ],
        )
        .map_err(|error| format!("撤销项目修改失败：{error}"))?;
    if changed == 0 {
        return Err("项目不存在".to_string());
    }
    Ok(())
}

pub(crate) fn undo_project_books(
    conn: &Connection,
    undo: &serde_json::Value,
) -> Result<(), String> {
    let project_id = undo["projectId"]
        .as_str()
        .ok_or_else(|| "撤销载荷缺少项目".to_string())?;
    let previous = undo["previous"]
        .as_array()
        .ok_or_else(|| "撤销载荷缺少旧书单".to_string())?;
    conn.execute(
        "DELETE FROM learning_project_books WHERE project_id = ?1",
        params![project_id],
    )
    .map_err(|error| format!("撤销书单失败：{error}"))?;
    let now = crate::now_millis();
    for item in previous {
        let book_id = item["bookId"]
            .as_str()
            .ok_or_else(|| "撤销载荷缺少书籍".to_string())?;
        let role = item["role"].as_str().unwrap_or("core");
        let position = item["position"].as_i64().unwrap_or(0);
        conn.execute(
            "INSERT INTO learning_project_books
               (project_id, book_id, position, role, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![project_id, book_id, position, role, now],
        )
        .map_err(|error| format!("恢复项目书单失败：{error}"))?;
    }
    let kind = if previous.len() > 1 {
        "multi"
    } else {
        "single"
    };
    let changed = conn
        .execute(
            "UPDATE learning_projects
             SET kind = ?2, revision = CAST(revision AS INTEGER) + 1, updated_at = ?3
             WHERE id = ?1",
            params![project_id, kind, now],
        )
        .map_err(|error| format!("恢复项目类型失败：{error}"))?;
    if changed == 0 {
        return Err("项目不存在".to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&conn).unwrap();
        conn
    }

    fn add_book(conn: &Connection, id: &str, title: &str) {
        conn.execute(
            "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
             VALUES (?1, ?2, 'epub', ?3, ?4, 1)",
            params![id, title, format!("hash-{id}"), format!("{id}.epub")],
        )
        .unwrap();
    }

    fn add_chapter(conn: &Connection, book_id: &str, idx: i64) {
        conn.execute(
            "INSERT INTO chapters
               (id, book_id, idx, label, href, char_start, char_count,
                hidden_flow, extract_version, created_at, text_hash)
             VALUES (?1, ?2, ?3, ?4, '', 0, 100, 0, 1, 1, '')",
            params![
                format!("{book_id}-ch-{idx}"),
                book_id,
                idx,
                format!("第 {} 章", idx + 1)
            ],
        )
        .unwrap();
    }

    fn add_progress(conn: &Connection, book_id: &str, fraction: f64) {
        conn.execute(
            "INSERT INTO reading_progress (book_id, fraction, updated_at)
             VALUES (?1, ?2, 1)",
            params![book_id, fraction],
        )
        .unwrap();
    }

    fn add_entity(conn: &Connection, id: &str, state: Option<&str>) {
        conn.execute(
            "INSERT INTO entities (id, canonical_name, type, created_at, updated_at)
             VALUES (?1, ?1, 'concept', 1, 1)",
            params![id],
        )
        .unwrap();
        if let Some(state) = state {
            conn.execute(
                "INSERT INTO mastery
                   (entity_id, value, confidence, state, evidence_count,
                    decay_params_json, model_version, manual_override, updated_at)
                 VALUES (?1, 60, 0.8, ?2, 1, '{}', 1, 0, 1)",
                params![id, state],
            )
            .unwrap();
        }
    }

    fn add_source(conn: &Connection, entity_id: &str, book_id: &str) {
        conn.execute(
            "INSERT INTO entity_sources (entity_id, book_id) VALUES (?1, ?2)",
            params![entity_id, book_id],
        )
        .unwrap();
    }

    fn create(conn: &Connection, books: &[&str]) -> ProjectRow {
        let books = books
            .iter()
            .map(|book_id| ProjectBookInput {
                book_id: (*book_id).to_string(),
                role: None,
            })
            .collect();
        let input = ProjectCreateInput {
            title: "测试项目".to_string(),
            goal: Some("讲清楚".to_string()),
            domain_id: None,
            books,
        };
        // 走与 `learning_project_create` 命令相同的实现，测试不再复制事务逻辑。
        create_project_row(conn, &input).unwrap()
    }

    #[test]
    fn creating_a_project_rejects_invalid_input() {
        let conn = memory_db();
        add_book(&conn, "b1", "书一");
        let base = ProjectCreateInput {
            title: "测试项目".to_string(),
            goal: None,
            domain_id: None,
            books: vec![ProjectBookInput {
                book_id: "b1".to_string(),
                role: None,
            }],
        };
        assert!(create_project_row(
            &conn,
            &ProjectCreateInput {
                title: "   ".to_string(),
                ..base.clone()
            },
        )
        .is_err());
        assert!(create_project_row(
            &conn,
            &ProjectCreateInput {
                goal: Some("x".repeat(501)),
                ..base.clone()
            },
        )
        .is_err());
        assert!(create_project_row(
            &conn,
            &ProjectCreateInput {
                domain_id: Some("missing-domain".to_string()),
                ..base.clone()
            },
        )
        .is_err());
        assert!(create_project_row(
            &conn,
            &ProjectCreateInput {
                books: Vec::new(),
                ..base
            },
        )
        .is_err());
        assert_eq!(list_locked(&conn, false, None).unwrap().len(), 0);
    }

    #[test]
    fn single_and_multi_projects_keep_book_order() {
        let conn = memory_db();
        add_book(&conn, "b1", "书一");
        add_book(&conn, "b2", "书二");
        let single = create(&conn, &["b1"]);
        assert_eq!(single.kind, "single");
        assert_eq!(single.book_count, 1);
        let multi = create(&conn, &["b2", "b1"]);
        assert_eq!(multi.kind, "multi");
        assert_eq!(multi.books[0].book_id, "b2");
        assert_eq!(multi.books[1].book_id, "b1");
    }

    #[test]
    fn aggregates_chapters_progress_due_and_mastery_across_books() {
        let conn = memory_db();
        add_book(&conn, "b1", "书一");
        add_book(&conn, "b2", "书二");
        for idx in 0..4 {
            add_chapter(&conn, "b1", idx);
        }
        for idx in 0..2 {
            add_chapter(&conn, "b2", idx);
        }
        add_progress(&conn, "b1", 0.5);
        add_progress(&conn, "b2", 1.0);
        add_entity(&conn, "e1", Some("solid"));
        add_entity(&conn, "e2", Some("weak"));
        add_entity(&conn, "e3", None);
        add_source(&conn, "e1", "b1");
        add_source(&conn, "e1", "b2");
        add_source(&conn, "e2", "b1");
        add_source(&conn, "e3", "b2");
        conn.execute(
            "INSERT INTO review_items
               (id, entity_id, book_id, state, due_at, interval_days, ease, reps,
                lapses, fsrs_json, params_version, paused, updated_at)
             VALUES ('r1', 'e1', 'b1', 'review', 0, 1, 2.5, 1, 0, '{}', 1, 0, 1)",
            [],
        )
        .unwrap();

        let project = create(&conn, &["b1", "b2"]);
        assert_eq!(project.chapter_count, 6);
        assert_eq!(project.read_chapters, 4);
        assert_eq!(project.concept_count, 3);
        assert_eq!(project.solid_plus, 1);
        assert_eq!(project.due, 1);
        assert_eq!(project.mastery.solid, 1);
        assert_eq!(project.mastery.weak, 1);
        assert_eq!(project.mastery.untested, 1);
        assert_eq!(
            project.books[0].next_chapter_label.as_deref(),
            Some("第 3 章")
        );
        assert!(project.books[1].next_chapter_id.is_none());
    }

    #[test]
    fn next_chapter_follows_the_same_rounding_as_read_chapters() {
        let conn = memory_db();
        add_book(&conn, "b1", "书一");
        for idx in 0..3 {
            add_chapter(&conn, "b1", idx);
        }
        // 0.2 × 3 = 0.6，读章数按 round 记 1 章，下一章应是第 2 章而不是第 1 章。
        add_progress(&conn, "b1", 0.2);
        let project = create(&conn, &["b1"]);
        assert_eq!(project.read_chapters, 1);
        assert_eq!(
            project.books[0].next_chapter_label.as_deref(),
            Some("第 2 章")
        );

        conn.execute(
            "UPDATE reading_progress SET fraction = 0.8 WHERE book_id = 'b1'",
            [],
        )
        .unwrap();
        let project = load_project(&conn, &project.id, crate::now_millis())
            .unwrap()
            .unwrap();
        assert_eq!(project.read_chapters, 2);
        assert_eq!(
            project.books[0].next_chapter_label.as_deref(),
            Some("第 3 章")
        );

        conn.execute(
            "UPDATE reading_progress SET fraction = 1.0 WHERE book_id = 'b1'",
            [],
        )
        .unwrap();
        let project = load_project(&conn, &project.id, crate::now_millis())
            .unwrap()
            .unwrap();
        assert_eq!(project.read_chapters, 3);
        assert!(project.books[0].next_chapter_id.is_none());
    }

    #[test]
    fn rejects_empty_and_duplicate_books() {
        let conn = memory_db();
        add_book(&conn, "b1", "书一");
        assert!(clean_books(&conn, &[]).is_err());
        let duplicate = vec![
            ProjectBookInput {
                book_id: "b1".to_string(),
                role: None,
            },
            ProjectBookInput {
                book_id: "b1".to_string(),
                role: None,
            },
        ];
        assert!(clean_books(&conn, &duplicate).is_err());
        let missing = vec![ProjectBookInput {
            book_id: "missing".to_string(),
            role: None,
        }];
        assert!(clean_books(&conn, &missing).is_err());
    }

    #[test]
    fn archived_projects_are_filtered_by_default() {
        let conn = memory_db();
        add_book(&conn, "b1", "书一");
        let project = create(&conn, &["b1"]);
        conn.execute(
            "UPDATE learning_projects SET status = 'archived' WHERE id = ?1",
            params![project.id],
        )
        .unwrap();
        assert!(list_locked(&conn, false, None).unwrap().is_empty());
        assert_eq!(list_locked(&conn, true, None).unwrap().len(), 1);
    }

    #[test]
    fn deleting_a_project_keeps_books_and_mastery() {
        let conn = memory_db();
        add_book(&conn, "b1", "书一");
        add_entity(&conn, "e1", Some("solid"));
        add_source(&conn, "e1", "b1");
        let project = create(&conn, &["b1"]);
        conn.execute(
            "DELETE FROM learning_projects WHERE id = ?1",
            params![project.id],
        )
        .unwrap();
        let books: i64 = conn
            .query_row("SELECT COUNT(*) FROM books", [], |row| row.get(0))
            .unwrap();
        let mastery: i64 = conn
            .query_row("SELECT COUNT(*) FROM mastery", [], |row| row.get(0))
            .unwrap();
        let links: i64 = conn
            .query_row("SELECT COUNT(*) FROM learning_project_books", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!((books, mastery, links), (1, 1, 0));
    }

    #[test]
    fn replacing_books_recomputes_kind_and_keeps_order_and_roles() {
        let conn = memory_db();
        add_book(&conn, "b1", "书一");
        add_book(&conn, "b2", "书二");
        let project = create(&conn, &["b1"]);
        assert_eq!(project.kind, "single");

        let expanded = replace_project_books(
            &conn,
            &project.id,
            &[
                ProjectBookInput {
                    book_id: "b2".to_string(),
                    role: Some("reference".to_string()),
                },
                ProjectBookInput {
                    book_id: "b1".to_string(),
                    role: Some("core".to_string()),
                },
            ],
        )
        .unwrap();
        assert_eq!(expanded.kind, "multi");
        assert_eq!(
            expanded
                .books
                .iter()
                .map(|book| book.book_id.as_str())
                .collect::<Vec<_>>(),
            vec!["b2", "b1"]
        );
        assert_eq!(expanded.books[0].role, "reference");
        assert_eq!(expanded.books[1].role, "core");

        let shrunk = replace_project_books(
            &conn,
            &project.id,
            &[ProjectBookInput {
                book_id: "b2".to_string(),
                role: None,
            }],
        )
        .unwrap();
        assert_eq!(shrunk.kind, "single");
        assert_eq!(shrunk.book_count, 1);
        assert_eq!(shrunk.books[0].role, "core");

        assert!(replace_project_books(
            &conn,
            "missing",
            &[ProjectBookInput {
                book_id: "b1".to_string(),
                role: None,
            }],
        )
        .is_err());
    }

    #[test]
    fn revision_increments_on_update_and_book_replacement() {
        let conn = memory_db();
        add_book(&conn, "b1", "书一");
        add_book(&conn, "b2", "书二");
        let project = create(&conn, &["b1"]);
        assert_eq!(project.revision, "1");

        let renamed = update_project_row(
            &conn,
            &ProjectUpdateInput {
                id: project.id.clone(),
                title: "改名".to_string(),
                goal: Some("新目标".to_string()),
                domain_id: None,
                status: None,
            },
        )
        .unwrap();
        assert_eq!(renamed.revision, "2");

        let replaced = replace_project_books(
            &conn,
            &project.id,
            &[ProjectBookInput {
                book_id: "b2".to_string(),
                role: None,
            }],
        )
        .unwrap();
        assert_eq!(replaced.revision, "3");
    }

    #[test]
    fn updating_project_keeps_books_and_round_trips_archive() {
        let conn = memory_db();
        add_book(&conn, "b1", "书一");
        let project = create(&conn, &["b1"]);
        let input = ProjectUpdateInput {
            id: project.id.clone(),
            title: "改名后的项目".to_string(),
            goal: Some("新的目标".to_string()),
            domain_id: None,
            status: Some("archived".to_string()),
        };
        let archived = update_project_row(&conn, &input).unwrap();
        assert_eq!(archived.title, "改名后的项目");
        assert_eq!(archived.goal, "新的目标");
        assert_eq!(archived.status, "archived");
        assert_eq!(archived.book_count, 1);
        assert!(list_locked(&conn, false, None).unwrap().is_empty());
        assert_eq!(list_locked(&conn, true, None).unwrap().len(), 1);

        let restored = update_project_row(
            &conn,
            &ProjectUpdateInput {
                status: Some("active".to_string()),
                ..input
            },
        )
        .unwrap();
        assert_eq!(restored.status, "active");
        assert_eq!(list_locked(&conn, false, None).unwrap().len(), 1);

        assert!(update_project_row(
            &conn,
            &ProjectUpdateInput {
                id: project.id.clone(),
                title: "改名后的项目".to_string(),
                goal: None,
                domain_id: None,
                status: Some("paused".to_string()),
            },
        )
        .is_err());
        assert!(update_project_row(
            &conn,
            &ProjectUpdateInput {
                id: "missing".to_string(),
                title: "x".to_string(),
                goal: None,
                domain_id: None,
                status: None,
            },
        )
        .is_err());
        assert!(update_project_row(
            &conn,
            &ProjectUpdateInput {
                id: project.id,
                title: "   ".to_string(),
                goal: None,
                domain_id: None,
                status: None,
            },
        )
        .is_err());
    }

    #[test]
    fn activity_lists_completed_chapters_and_respects_project_filter() {
        let conn = memory_db();
        add_book(&conn, "b1", "书一");
        add_chapter(&conn, "b1", 0);
        let project = create(&conn, &["b1"]);
        conn.execute(
            "INSERT INTO chapter_checks
               (id, book_id, chapter_id, status, created_at, completed_at)
             VALUES ('cc1', 'b1', 'b1-ch-0', 'completed', 500, 500)",
            [],
        )
        .unwrap();

        let all = activity_rows(&conn, None, Some(10)).unwrap();
        assert!(all.iter().any(|row| {
            row.kind == "chapter" && row.project_id.as_deref() == Some(project.id.as_str())
        }));
        assert!(all.iter().any(|row| row.kind == "project"));

        let scoped = activity_rows(&conn, Some(&project.id), Some(10)).unwrap();
        assert_eq!(scoped.len(), 1);
        assert_eq!(scoped[0].title, "读完《书一》第 1 章");
        assert_eq!(scoped[0].detail, "章末检验已完成");
        assert!(scoped.iter().all(|row| row.kind != "project"));
        assert_eq!(
            activity_rows(&conn, Some(&project.id), Some(1))
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn undo_create_removes_project_and_book_links() {
        let conn = memory_db();
        add_book(&conn, "b1", "书一");
        let project = create(&conn, &["b1"]);
        let undo = serde_json::json!({ "projectId": project.id });

        undo_project_create(&conn, &undo).unwrap();

        let projects: i64 = conn
            .query_row("SELECT COUNT(*) FROM learning_projects", [], |row| {
                row.get(0)
            })
            .unwrap();
        let links: i64 = conn
            .query_row("SELECT COUNT(*) FROM learning_project_books", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(projects, 0);
        assert_eq!(links, 0);
    }

    #[test]
    fn undo_update_restores_previous_fields() {
        let conn = memory_db();
        add_book(&conn, "b1", "书一");
        let project = create(&conn, &["b1"]);
        let previous = snapshot_project_fields(&conn, &project.id).unwrap();
        update_project_row(
            &conn,
            &ProjectUpdateInput {
                id: project.id.clone(),
                title: "改名后".to_string(),
                goal: Some("新目标".to_string()),
                domain_id: None,
                status: Some("archived".to_string()),
            },
        )
        .unwrap();

        undo_project_update(
            &conn,
            &serde_json::json!({ "projectId": project.id, "previous": previous }),
        )
        .unwrap();

        let row = load_project(&conn, &project.id, crate::now_millis())
            .unwrap()
            .unwrap();
        assert_eq!(row.title, "测试项目");
        assert_eq!(row.goal, "讲清楚");
        assert_eq!(row.status, "active");
    }

    #[test]
    fn undo_books_set_restores_order_roles_and_kind() {
        let conn = memory_db();
        add_book(&conn, "b1", "书一");
        add_book(&conn, "b2", "书二");
        let project = create(&conn, &["b1", "b2"]);
        let previous = snapshot_project_books(&conn, &project.id).unwrap();
        replace_project_books(
            &conn,
            &project.id,
            &[ProjectBookInput {
                book_id: "b2".to_string(),
                role: Some("reference".to_string()),
            }],
        )
        .unwrap();
        assert_eq!(
            load_project(&conn, &project.id, crate::now_millis())
                .unwrap()
                .unwrap()
                .kind,
            "single"
        );

        undo_project_books(
            &conn,
            &serde_json::json!({ "projectId": project.id, "previous": previous }),
        )
        .unwrap();

        let restored = load_project(&conn, &project.id, crate::now_millis())
            .unwrap()
            .unwrap();
        assert_eq!(restored.kind, "multi");
        assert_eq!(
            restored
                .books
                .iter()
                .map(|book| (book.book_id.as_str(), book.role.as_str()))
                .collect::<Vec<_>>(),
            vec![("b1", "core"), ("b2", "core")]
        );
    }
}

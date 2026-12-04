//! 知识检索：wiki/领域页 FTS、回填与统一三种作用域的 search_knowledge。
//!
//! 索引侧：`wiki_fts` / `domain_fts` 是独立 fts5 表（非 external content），
//! 中文先经 `db::index_text()` 逐字切分；查询经 `db::index_query()` 包成短语。
//! 写入按页整体替换（先删后插），回填按批提交，重复执行不会累积重复行。
//!
//! 检索侧：优先 FTS5 `MATCH`；索引状态缺失、版本不匹配或 FTS 查询失败时
//! 回退 `LIKE`/`instr`，命中仍返回并标 `not_indexed`。排序项：
//! `0.65 × bm25 归一 + 0.15 × pin/role + 0.12 × 图谱邻近 + 0.08 × 新鲜度`，
//! 缺少钉选/图谱/编译时间的数据时对应项按 0 计，不报错。

use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, params_from_iter, Connection, OptionalExtension};

use crate::db::{index_query, index_text, with_transaction};

/// 与迁移 74 写入 `knowledge_index_state` 的版本保持一致。
const INDEX_VERSION: i64 = 1;
/// 回填每批页数；按 id 顺序推进，可随时中断后重跑。
const BACKFILL_BATCH: usize = 200;
/// 检索候选上限系数：先多取再按合成分数截断。
const CANDIDATE_FACTOR: usize = 4;
const CANDIDATE_CAP: usize = 400;
const DAY_MS: i64 = 86_400_000;
const FRESHNESS_DAYS: f64 = 365.0;

/// 单条检索命中。`not_indexed` 表示该结果来自降级路径（FTS 不可用）。
/// `record` 表示该命中来自骨架召回（章还没编出 wiki 页），载体是论点/要点。
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SearchHit {
    pub path: String,
    pub title: String,
    pub snippet: String,
    pub book_id: Option<String>,
    pub domain_id: Option<String>,
    pub stale: bool,
    pub not_indexed: bool,
    pub record: bool,
    /// 骨架命中的证据锚点（命中原文块或关键点的 cfi）；页级命中为 null。
    pub cfi: Option<String>,
    pub score: f64,
}

/// 回填结果：实际写入索引的 wiki 页与领域页数量。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct BackfillReport {
    pub wiki_pages: usize,
    pub domain_pages: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Scope {
    Book,
    Domain,
    Library,
}

impl Scope {
    fn parse(raw: &str) -> Self {
        match raw.trim() {
            "book" => Scope::Book,
            "domain" => Scope::Domain,
            _ => Scope::Library,
        }
    }
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

/* ------------------------------------------------------------------ */
/* 写入索引                                                            */
/* ------------------------------------------------------------------ */

/// 重建单页 wiki 索引：同事务删除旧行，再按 `wiki_pages` 当前内容插入。
/// 页不存在时只删除旧行（用于删页后的清理），不报错。
pub(crate) fn index_wiki_page(conn: &Connection, page_id: &str) -> Result<(), String> {
    with_transaction(conn, |tx| {
        tx.execute("DELETE FROM wiki_fts WHERE page_id = ?1", params![page_id])
            .map_err(|error| format!("清理 wiki 索引失败：{error}"))?;
        let row: Option<(String, String, Option<String>)> = tx
            .query_row(
                "SELECT book_id, COALESCE(content, ''), title FROM wiki_pages WHERE id = ?1",
                params![page_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(|error| format!("读取 wiki 页失败：{error}"))?;
        if let Some((book_id, content, title)) = row {
            let title = title.unwrap_or_default();
            tx.execute(
                "INSERT INTO wiki_fts (page_id, book_id, title, text)
                 VALUES (?1, ?2, ?3, ?4)",
                params![page_id, book_id, index_text(&title), index_text(&content)],
            )
            .map_err(|error| format!("写入 wiki 索引失败：{error}"))?;
        }
        Ok(())
    })
}

/// 重建单页领域索引：同事务删除旧行，再按 `domain_pages` 当前内容插入。
pub(crate) fn index_domain_page(conn: &Connection, page_id: &str) -> Result<(), String> {
    with_transaction(conn, |tx| {
        tx.execute(
            "DELETE FROM domain_fts WHERE page_id = ?1",
            params![page_id],
        )
        .map_err(|error| format!("清理领域索引失败：{error}"))?;
        let row: Option<(String, String, Option<String>)> = tx
            .query_row(
                "SELECT domain_id, content, title FROM domain_pages WHERE id = ?1",
                params![page_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(|error| format!("读取领域页失败：{error}"))?;
        if let Some((domain_id, content, title)) = row {
            let title = title.unwrap_or_default();
            tx.execute(
                "INSERT INTO domain_fts (page_id, domain_id, title, text)
                 VALUES (?1, ?2, ?3, ?4)",
                params![page_id, domain_id, index_text(&title), index_text(&content)],
            )
            .map_err(|error| format!("写入领域索引失败：{error}"))?;
        }
        Ok(())
    })
}

fn set_state(conn: &Connection, key: &str, version: i64) -> Result<(), String> {
    conn.execute(
        "INSERT INTO knowledge_index_state (key, version, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET
            version = excluded.version,
            updated_at = excluded.updated_at",
        params![key, version, now_millis()],
    )
    .map_err(|error| format!("写入索引状态失败：{error}"))?;
    Ok(())
}

fn state_version(conn: &Connection, key: &str) -> Option<i64> {
    conn.query_row(
        "SELECT version FROM knowledge_index_state WHERE key = ?1",
        params![key],
        |row| row.get(0),
    )
    .optional()
    .ok()
    .flatten()
}

/// 索引是否就绪：`book`/`library` 只看 `wiki_fts`，`domain` 两表都要。
/// 状态行或 FTS 表缺失时返回 false，让调用方把空结果标 `not_indexed`。
pub(crate) fn index_ready(conn: &Connection, scope: &str) -> bool {
    let wiki = state_version(conn, "wiki_fts") == Some(INDEX_VERSION)
        && fts_table_exists(conn, "wiki_fts");
    match Scope::parse(scope) {
        Scope::Book | Scope::Library => wiki,
        Scope::Domain => {
            wiki && state_version(conn, "domain_fts") == Some(INDEX_VERSION)
                && fts_table_exists(conn, "domain_fts")
        }
    }
}

fn fts_table_exists(conn: &Connection, table: &str) -> bool {
    conn.prepare(&format!("SELECT 1 FROM {table} LIMIT 0"))
        .is_ok()
}

/// 幂等重建两个 FTS 表。先置状态版本为 0（检索自动降级），分批提交，
/// 完成后写回版本 1；中断后重跑会从头覆盖，不会产生重复行。
pub(crate) fn backfill(conn: &Connection) -> Result<BackfillReport, String> {
    set_state(conn, "wiki_fts", 0)?;
    set_state(conn, "domain_fts", 0)?;
    let wiki_pages = rebuild_wiki(conn)?;
    let domain_pages = rebuild_domain(conn)?;
    set_state(conn, "wiki_fts", INDEX_VERSION)?;
    set_state(conn, "domain_fts", INDEX_VERSION)?;
    Ok(BackfillReport {
        wiki_pages,
        domain_pages,
    })
}

fn rebuild_wiki(conn: &Connection) -> Result<usize, String> {
    let mut cursor = String::new();
    let mut total = 0_usize;
    loop {
        let batch: Vec<(String, String, String, Option<String>)> = {
            let mut statement = conn
                .prepare(
                    "SELECT id, book_id, COALESCE(content, ''), title
                     FROM wiki_pages WHERE id > ?1 ORDER BY id LIMIT ?2",
                )
                .map_err(|error| format!("准备回填 wiki 索引失败：{error}"))?;
            let mapped = statement
                .query_map(params![cursor, BACKFILL_BATCH as i64], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
                })
                .map_err(|error| format!("读取 wiki 页失败：{error}"))?;
            let rows = mapped
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|error| format!("读取 wiki 页失败：{error}"))?;
            rows
        };
        let Some(last) = batch.last() else { break };
        cursor = last.0.clone();
        total += batch.len();
        with_transaction(conn, |tx| {
            let mut delete = tx
                .prepare("DELETE FROM wiki_fts WHERE page_id = ?1")
                .map_err(|error| format!("准备清理 wiki 索引失败：{error}"))?;
            let mut insert = tx
                .prepare(
                    "INSERT INTO wiki_fts (page_id, book_id, title, text)
                     VALUES (?1, ?2, ?3, ?4)",
                )
                .map_err(|error| format!("准备写入 wiki 索引失败：{error}"))?;
            for (id, book_id, content, title) in &batch {
                delete
                    .execute(params![id])
                    .map_err(|error| format!("清理 wiki 索引失败：{error}"))?;
                insert
                    .execute(params![
                        id,
                        book_id,
                        index_text(title.as_deref().unwrap_or("")),
                        index_text(content)
                    ])
                    .map_err(|error| format!("写入 wiki 索引失败：{error}"))?;
            }
            Ok(())
        })?;
    }
    conn.execute(
        "DELETE FROM wiki_fts WHERE page_id NOT IN (SELECT id FROM wiki_pages)",
        [],
    )
    .map_err(|error| format!("清理孤立 wiki 索引失败：{error}"))?;
    Ok(total)
}

fn rebuild_domain(conn: &Connection) -> Result<usize, String> {
    let mut cursor = String::new();
    let mut total = 0_usize;
    loop {
        let batch: Vec<(String, String, String, Option<String>)> = {
            let mut statement = conn
                .prepare(
                    "SELECT id, domain_id, content, title
                     FROM domain_pages WHERE id > ?1 ORDER BY id LIMIT ?2",
                )
                .map_err(|error| format!("准备回填领域索引失败：{error}"))?;
            let mapped = statement
                .query_map(params![cursor, BACKFILL_BATCH as i64], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
                })
                .map_err(|error| format!("读取领域页失败：{error}"))?;
            let rows = mapped
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|error| format!("读取领域页失败：{error}"))?;
            rows
        };
        let Some(last) = batch.last() else { break };
        cursor = last.0.clone();
        total += batch.len();
        with_transaction(conn, |tx| {
            let mut delete = tx
                .prepare("DELETE FROM domain_fts WHERE page_id = ?1")
                .map_err(|error| format!("准备清理领域索引失败：{error}"))?;
            let mut insert = tx
                .prepare(
                    "INSERT INTO domain_fts (page_id, domain_id, title, text)
                     VALUES (?1, ?2, ?3, ?4)",
                )
                .map_err(|error| format!("准备写入领域索引失败：{error}"))?;
            for (id, domain_id, content, title) in &batch {
                delete
                    .execute(params![id])
                    .map_err(|error| format!("清理领域索引失败：{error}"))?;
                insert
                    .execute(params![
                        id,
                        domain_id,
                        index_text(title.as_deref().unwrap_or("")),
                        index_text(content)
                    ])
                    .map_err(|error| format!("写入领域索引失败：{error}"))?;
            }
            Ok(())
        })?;
    }
    conn.execute(
        "DELETE FROM domain_fts WHERE page_id NOT IN (SELECT id FROM domain_pages)",
        [],
    )
    .map_err(|error| format!("清理孤立领域索引失败：{error}"))?;
    Ok(total)
}

/* ------------------------------------------------------------------ */
/* 检索                                                                */
/* ------------------------------------------------------------------ */

struct RawRow {
    path: String,
    title: String,
    content: String,
    book_id: Option<String>,
    domain_id: Option<String>,
    stale: bool,
    compiled_at: i64,
    bm25: Option<f64>,
    entity_ids: Vec<String>,
    /// 领域 scope 下书单角色（core/adjacent），用于 pin/role 项。
    book_role: Option<String>,
    /// 来自骨架召回（`chapter_record_fts`）而不是 wiki 页。
    record: bool,
    cfi: Option<String>,
}

struct Candidate {
    hit: SearchHit,
    bm25: Option<f64>,
    pin_role: f64,
    graph: f64,
    freshness: f64,
    dedup_key: String,
}

/// 统一检索入口。
///
/// - `scope`：`book` / `domain` / `library`，其他值按 `library` 处理。
/// - `owner_id`：`book` 传 book_id，`domain` 传 domain_id，`library` 忽略。
///
/// 排序：`0.65 × bm25 归一 + 0.15 × pin/role + 0.12 × 图谱邻近 + 0.08 × 新鲜度`。
/// - bm25 归一：同一批候选内 `(bm25 - 最差) / (最好 - 最差)`；bm25 越接近 0 越好。
///   整批都走 LIKE 降级时该证据没有 bm25，统一记 1.0。
/// - pin/role：领域 scope 下成员书 `core = 1.0`、`adjacent = 0.5`；页关联实体
///   被领域钉选时为 1.0 取大；无领域上下文（book/library）为 0。
/// - 图谱邻近：领域钉选实体为种子，页实体 0 跳 = 1.0、1 跳 = 0.5、2 跳 = 0.25；
///   没有钉选或关系数据时为 0。
/// - 新鲜度：按 `compiled_at`（缺省 `updated_at`）线性衰减，365 天归零。
pub(crate) fn search(
    conn: &Connection,
    scope: &str,
    owner_id: &str,
    query: &str,
    limit: usize,
) -> Vec<SearchHit> {
    let needle = query.trim();
    if needle.is_empty() {
        return Vec::new();
    }
    let scope = Scope::parse(scope);
    let owner = owner_id.trim();
    let limit = limit.clamp(1, 200);
    let fetch = (limit.saturating_mul(CANDIDATE_FACTOR)).clamp(limit, CANDIDATE_CAP);

    let mut degraded = !index_ready(
        conn,
        match scope {
            Scope::Book => "book",
            Scope::Domain => "domain",
            Scope::Library => "library",
        },
    );

    // 领域 scope 先取书单角色，用于过滤与 pin/role 打分。
    let member_roles: HashMap<String, String> = if scope == Scope::Domain {
        domain_member_roles(conn, owner)
    } else {
        HashMap::new()
    };

    let mut rows: Vec<RawRow> = Vec::new();

    if scope != Scope::Domain {
        // book / library：只查 book wiki。
        let book_filter = if scope == Scope::Book {
            Some(owner)
        } else {
            None
        };
        match wiki_fts_rows(conn, needle, book_filter, fetch) {
            Ok(mut found) => rows.append(&mut found),
            Err(_) => {
                degraded = true;
                if let Ok(mut found) = wiki_like_rows(conn, needle, book_filter, fetch) {
                    rows.append(&mut found);
                }
            }
        }
    } else {
        // domain：领域页 + 成员书 wiki，跨书命中再用 domain_books 过滤一次。
        match wiki_fts_rows_in_domain(conn, needle, owner, fetch) {
            Ok(mut found) => rows.append(&mut found),
            Err(_) => {
                degraded = true;
                if let Ok(mut found) = wiki_like_rows_in_domain(conn, needle, owner, fetch) {
                    rows.append(&mut found);
                }
            }
        }
        match domain_fts_rows(conn, needle, Some(owner), fetch) {
            Ok(mut found) => rows.append(&mut found),
            Err(_) => {
                degraded = true;
                if let Ok(mut found) = domain_like_rows(conn, needle, Some(owner), fetch) {
                    rows.append(&mut found);
                }
            }
        }
        // 兜底过滤：FTS 行本身可能残留非成员书（书单变更后未重编）。
        rows.retain(|row| match &row.book_id {
            Some(book_id) => member_roles.contains_key(book_id),
            None => true,
        });
        for row in &mut rows {
            if let Some(book_id) = &row.book_id {
                row.book_role = member_roles.get(book_id).cloned();
            }
        }
    }

    // library 同时覆盖全部领域页。
    if scope == Scope::Library {
        match domain_fts_rows(conn, needle, None, fetch) {
            Ok(mut found) => rows.append(&mut found),
            Err(_) => {
                degraded = true;
                if let Ok(mut found) = domain_like_rows(conn, needle, None, fetch) {
                    rows.append(&mut found);
                }
            }
        }
    }

    // 一级骨架召回：页级召回覆盖不到、但章已有记录时，用论点/要点补候选。
    // 不改打分公式；骨架 bm25 与页级不同表不同量纲，整批取页级最差值，
    // 使其排在页级命中之后（同章去重仍保留页级）。
    let record_book = if scope == Scope::Book {
        Some(owner)
    } else {
        None
    };
    let record_domain = if scope == Scope::Domain {
        Some(owner)
    } else {
        None
    };
    if let Ok(mut found) = record_fts_rows(conn, needle, record_book, record_domain, fetch) {
        let page_bm25_complete = !rows.is_empty() && rows.iter().all(|row| row.bm25.is_some());
        if page_bm25_complete {
            let worst = rows
                .iter()
                .filter_map(|row| row.bm25)
                .fold(f64::NEG_INFINITY, f64::max);
            for row in &mut found {
                row.bm25 = Some(worst);
            }
        }
        if scope == Scope::Domain {
            for row in &mut found {
                if let Some(book_id) = &row.book_id {
                    row.book_role = member_roles.get(book_id).cloned();
                }
            }
        }
        rows.append(&mut found);
    }

    if rows.is_empty() {
        return Vec::new();
    }

    let pinned = pinned_entities(conn, scope, owner);
    let graph_enabled = scope == Scope::Domain && !pinned.is_empty();
    let mut candidates: Vec<Candidate> = Vec::with_capacity(rows.len());

    for row in rows {
        let page_entities = if graph_enabled || scope == Scope::Domain {
            page_entity_ids(conn, &row)
        } else {
            Vec::new()
        };
        let pin_role = pin_role_score(scope, &row, &page_entities, &pinned);
        let graph = if graph_enabled {
            graph_proximity(conn, &pinned, &page_entities)
        } else {
            0.0
        };
        let freshness = freshness_score(row.compiled_at);
        let title = if row.title.trim().is_empty() {
            row.path.clone()
        } else {
            row.title.clone()
        };
        let snippet = snippet_for(&row.content, &title, needle);
        let dedup_key = match (&row.book_id, &row.domain_id) {
            (_, Some(domain_id)) => format!("domain:{domain_id}:{}", row.path),
            (Some(book_id), None) => format!("book:{book_id}:{}", row.path),
            _ => format!("path:{}", row.path),
        };
        candidates.push(Candidate {
            hit: SearchHit {
                path: row.path,
                title,
                snippet,
                book_id: row.book_id,
                domain_id: row.domain_id,
                stale: row.stale,
                not_indexed: false,
                record: row.record,
                cfi: row.cfi,
                score: 0.0,
            },
            bm25: row.bm25,
            pin_role,
            graph,
            freshness,
            dedup_key,
        });
    }

    // bm25 归一到 [0,1]；只要有一批走 LIKE（无 bm25），整批都不使用 bm25 排序证据。
    let bm25_floor = candidates
        .iter()
        .filter_map(|candidate| candidate.bm25)
        .fold(f64::INFINITY, f64::min);
    let bm25_ceil = candidates
        .iter()
        .filter_map(|candidate| candidate.bm25)
        .fold(f64::NEG_INFINITY, f64::max);
    let has_missing_bm25 = candidates.iter().any(|candidate| candidate.bm25.is_none());
    let span = bm25_ceil - bm25_floor;

    for candidate in &mut candidates {
        let bm25_norm = if has_missing_bm25 || !span.is_finite() || span.abs() < 1e-9 {
            1.0
        } else {
            match candidate.bm25 {
                Some(value) => (value - bm25_floor) / span,
                None => 1.0,
            }
        };
        candidate.hit.not_indexed = degraded;
        candidate.hit.score = 0.65 * bm25_norm
            + 0.15 * candidate.pin_role
            + 0.12 * candidate.graph
            + 0.08 * candidate.freshness;
    }

    candidates.sort_by(|left, right| {
        right
            .hit
            .score
            .partial_cmp(&left.hit.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| left.hit.path.cmp(&right.hit.path))
    });

    let mut seen = HashSet::new();
    let mut hits = Vec::with_capacity(limit);
    for candidate in candidates {
        if !seen.insert(candidate.dedup_key) {
            continue;
        }
        hits.push(candidate.hit);
        if hits.len() >= limit {
            break;
        }
    }
    hits
}

fn domain_member_roles(conn: &Connection, domain_id: &str) -> HashMap<String, String> {
    let mut roles = HashMap::new();
    let Ok(mut statement) =
        conn.prepare("SELECT book_id, role FROM domain_books WHERE domain_id = ?1")
    else {
        return roles;
    };
    let Ok(rows) = statement.query_map(params![domain_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    }) else {
        return roles;
    };
    for row in rows.flatten() {
        roles.insert(row.0, row.1);
    }
    roles
}

fn pinned_entities(conn: &Connection, scope: Scope, domain_id: &str) -> HashSet<String> {
    let mut pinned = HashSet::new();
    if scope != Scope::Domain {
        return pinned;
    }
    let Ok(mut statement) =
        conn.prepare("SELECT entity_id FROM domain_concepts WHERE domain_id = ?1 AND mode = 'pin'")
    else {
        return pinned;
    };
    let Ok(rows) = statement.query_map(params![domain_id], |row| row.get::<_, String>(0)) else {
        return pinned;
    };
    for entity_id in rows.flatten() {
        pinned.insert(entity_id);
    }
    pinned
}

fn wiki_fts_rows(
    conn: &Connection,
    needle: &str,
    book_id: Option<&str>,
    fetch: usize,
) -> Result<Vec<RawRow>, String> {
    let matcher = index_query(needle);
    let mut rows = Vec::new();
    match book_id {
        Some(book_id) => {
            let mut statement = conn
                .prepare(
                    "SELECT w.path, COALESCE(w.title, ''), COALESCE(w.content, ''),
                            w.book_id, w.stale,
                            COALESCE(w.compiled_at, w.updated_at), bm25(wiki_fts)
                     FROM wiki_fts
                     JOIN wiki_pages w ON w.id = wiki_fts.page_id
                     JOIN active_books b ON b.id = w.book_id
                     WHERE wiki_fts MATCH ?1 AND w.book_id = ?2
                     ORDER BY bm25(wiki_fts) LIMIT ?3",
                )
                .map_err(|error| format!("准备 wiki 检索失败：{error}"))?;
            let mapped = statement
                .query_map(params![matcher, book_id, fetch as i64], map_wiki_row)
                .map_err(|error| format!("执行 wiki 检索失败：{error}"))?;
            for row in mapped {
                rows.push(row.map_err(|error| format!("读取 wiki 命中失败：{error}"))?);
            }
        }
        None => {
            let mut statement = conn
                .prepare(
                    "SELECT w.path, COALESCE(w.title, ''), COALESCE(w.content, ''),
                            w.book_id, w.stale,
                            COALESCE(w.compiled_at, w.updated_at), bm25(wiki_fts)
                     FROM wiki_fts
                     JOIN wiki_pages w ON w.id = wiki_fts.page_id
                     JOIN active_books b ON b.id = w.book_id
                     WHERE wiki_fts MATCH ?1
                     ORDER BY bm25(wiki_fts) LIMIT ?2",
                )
                .map_err(|error| format!("准备 wiki 检索失败：{error}"))?;
            let mapped = statement
                .query_map(params![matcher, fetch as i64], map_wiki_row)
                .map_err(|error| format!("执行 wiki 检索失败：{error}"))?;
            for row in mapped {
                rows.push(row.map_err(|error| format!("读取 wiki 命中失败：{error}"))?);
            }
        }
    }
    Ok(rows)
}

fn wiki_fts_rows_in_domain(
    conn: &Connection,
    needle: &str,
    domain_id: &str,
    fetch: usize,
) -> Result<Vec<RawRow>, String> {
    let matcher = index_query(needle);
    let mut statement = conn
        .prepare(
            "SELECT w.path, COALESCE(w.title, ''), COALESCE(w.content, ''),
                    w.book_id, w.stale, COALESCE(w.compiled_at, w.updated_at),
                    bm25(wiki_fts)
             FROM wiki_fts
             JOIN wiki_pages w ON w.id = wiki_fts.page_id
             JOIN active_books b ON b.id = w.book_id
             WHERE wiki_fts MATCH ?1
               AND w.book_id IN (SELECT book_id FROM domain_books WHERE domain_id = ?2)
             ORDER BY bm25(wiki_fts) LIMIT ?3",
        )
        .map_err(|error| format!("准备领域内 wiki 检索失败：{error}"))?;
    let mapped = statement
        .query_map(params![matcher, domain_id, fetch as i64], map_wiki_row)
        .map_err(|error| format!("执行领域内 wiki 检索失败：{error}"))?;
    mapped
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取领域内 wiki 命中失败：{error}"))
}

fn domain_fts_rows(
    conn: &Connection,
    needle: &str,
    domain_id: Option<&str>,
    fetch: usize,
) -> Result<Vec<RawRow>, String> {
    let matcher = index_query(needle);
    let mut rows = Vec::new();
    match domain_id {
        Some(domain_id) => {
            let mut statement = conn
                .prepare(
                    "SELECT p.path, COALESCE(p.title, ''), p.content, p.domain_id,
                            p.stale, COALESCE(p.compiled_at, p.updated_at),
                            p.entity_ids_json, bm25(domain_fts)
                     FROM domain_fts
                     JOIN visible_domain_pages p ON p.id = domain_fts.page_id
                     WHERE domain_fts MATCH ?1 AND p.domain_id = ?2
                     ORDER BY bm25(domain_fts) LIMIT ?3",
                )
                .map_err(|error| format!("准备领域检索失败：{error}"))?;
            let mapped = statement
                .query_map(params![matcher, domain_id, fetch as i64], map_domain_row)
                .map_err(|error| format!("执行领域检索失败：{error}"))?;
            for row in mapped {
                rows.push(row.map_err(|error| format!("读取领域命中失败：{error}"))?);
            }
        }
        None => {
            let mut statement = conn
                .prepare(
                    "SELECT p.path, COALESCE(p.title, ''), p.content, p.domain_id,
                            p.stale, COALESCE(p.compiled_at, p.updated_at),
                            p.entity_ids_json, bm25(domain_fts)
                     FROM domain_fts
                     JOIN visible_domain_pages p ON p.id = domain_fts.page_id
                     WHERE domain_fts MATCH ?1
                     ORDER BY bm25(domain_fts) LIMIT ?2",
                )
                .map_err(|error| format!("准备领域检索失败：{error}"))?;
            let mapped = statement
                .query_map(params![matcher, fetch as i64], map_domain_row)
                .map_err(|error| format!("执行领域检索失败：{error}"))?;
            for row in mapped {
                rows.push(row.map_err(|error| format!("读取领域命中失败：{error}"))?);
            }
        }
    }
    Ok(rows)
}

fn wiki_like_rows(
    conn: &Connection,
    needle: &str,
    book_id: Option<&str>,
    fetch: usize,
) -> Result<Vec<RawRow>, String> {
    let sql = match book_id {
        Some(_) => {
            "SELECT path, COALESCE(title, ''), COALESCE(content, ''), book_id, stale,
                     COALESCE(compiled_at, updated_at)
              FROM wiki_pages
              WHERE book_id = ?2 AND book_id IN (SELECT id FROM active_books)
                AND (instr(lower(COALESCE(content, '')), lower(?1)) > 0
                     OR instr(lower(COALESCE(title, '')), lower(?1)) > 0)
              ORDER BY updated_at DESC LIMIT ?3"
        }
        None => {
            "SELECT path, COALESCE(title, ''), COALESCE(content, ''), book_id, stale,
                     COALESCE(compiled_at, updated_at)
              FROM wiki_pages
              WHERE book_id IN (SELECT id FROM active_books)
                AND (instr(lower(COALESCE(content, '')), lower(?1)) > 0
                  OR instr(lower(COALESCE(title, '')), lower(?1)) > 0)
              ORDER BY updated_at DESC LIMIT ?2"
        }
    };
    let mut statement = conn
        .prepare(sql)
        .map_err(|error| format!("准备 wiki 降级检索失败：{error}"))?;
    let mapped = match book_id {
        Some(book_id) => statement
            .query_map(params![needle, book_id, fetch as i64], map_like_wiki_row)
            .map_err(|error| format!("执行 wiki 降级检索失败：{error}"))?,
        None => statement
            .query_map(params![needle, fetch as i64], map_like_wiki_row)
            .map_err(|error| format!("执行 wiki 降级检索失败：{error}"))?,
    };
    mapped
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取 wiki 降级命中失败：{error}"))
}

fn wiki_like_rows_in_domain(
    conn: &Connection,
    needle: &str,
    domain_id: &str,
    fetch: usize,
) -> Result<Vec<RawRow>, String> {
    let mut statement = conn
        .prepare(
            "SELECT path, COALESCE(title, ''), COALESCE(content, ''), book_id, stale,
                    COALESCE(compiled_at, updated_at)
             FROM wiki_pages
             WHERE book_id IN (SELECT book_id FROM domain_books WHERE domain_id = ?2)
               AND book_id IN (SELECT id FROM active_books)
               AND (instr(lower(COALESCE(content, '')), lower(?1)) > 0
                    OR instr(lower(COALESCE(title, '')), lower(?1)) > 0)
             ORDER BY updated_at DESC LIMIT ?3",
        )
        .map_err(|error| format!("准备领域内 wiki 降级检索失败：{error}"))?;
    let mapped = statement
        .query_map(params![needle, domain_id, fetch as i64], map_like_wiki_row)
        .map_err(|error| format!("执行领域内 wiki 降级检索失败：{error}"))?;
    mapped
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取领域内 wiki 降级命中失败：{error}"))
}

fn domain_like_rows(
    conn: &Connection,
    needle: &str,
    domain_id: Option<&str>,
    fetch: usize,
) -> Result<Vec<RawRow>, String> {
    let sql = match domain_id {
        Some(_) => {
            "SELECT path, COALESCE(title, ''), content, domain_id, stale,
                     COALESCE(compiled_at, updated_at), entity_ids_json
              FROM visible_domain_pages
              WHERE domain_id = ?2
                AND (instr(lower(content), lower(?1)) > 0
                     OR instr(lower(COALESCE(title, '')), lower(?1)) > 0)
              ORDER BY updated_at DESC LIMIT ?3"
        }
        None => {
            "SELECT path, COALESCE(title, ''), content, domain_id, stale,
                     COALESCE(compiled_at, updated_at), entity_ids_json
              FROM visible_domain_pages
              WHERE instr(lower(content), lower(?1)) > 0
                 OR instr(lower(COALESCE(title, '')), lower(?1)) > 0
              ORDER BY updated_at DESC LIMIT ?2"
        }
    };
    let mut statement = conn
        .prepare(sql)
        .map_err(|error| format!("准备领域降级检索失败：{error}"))?;
    let mapped = match domain_id {
        Some(domain_id) => statement
            .query_map(
                params![needle, domain_id, fetch as i64],
                map_like_domain_row,
            )
            .map_err(|error| format!("执行领域降级检索失败：{error}"))?,
        None => statement
            .query_map(params![needle, fetch as i64], map_like_domain_row)
            .map_err(|error| format!("执行领域降级检索失败：{error}"))?,
    };
    mapped
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取领域降级命中失败：{error}"))
}

fn wiki_slug(id: &str) -> String {
    let mut safe = String::with_capacity(id.len());
    let mut last_dash = false;
    for ch in id.chars() {
        let mapped = match ch {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            c if (c as u32) < 0x20 => '-',
            c if c.is_whitespace() => '-',
            c => c,
        };
        if mapped == '-' {
            if last_dash {
                continue;
            }
            last_dash = true;
        } else {
            last_dash = false;
        }
        safe.push(mapped);
    }
    let trimmed = safe.trim_matches(|c: char| c == '.' || c == '-' || c.is_whitespace());
    let cut: String = trimmed.chars().take(64).collect();
    if cut.is_empty() {
        "page".to_string()
    } else {
        cut
    }
}

/// 记录正文：论点 + 要点文本，用于骨架命中的摘要与降级匹配。
fn record_content(thesis: Option<String>, key_points_json: &str) -> String {
    let points = serde_json::from_str::<serde_json::Value>(key_points_json)
        .ok()
        .and_then(|value| {
            value.as_array().map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.get("text").and_then(|text| text.as_str()))
                    .collect::<Vec<_>>()
                    .join("\n")
            })
        })
        .unwrap_or_default();
    match thesis.filter(|text| !text.trim().is_empty()) {
        Some(thesis) => format!("{thesis}\n{points}"),
        None => points,
    }
}

/// 一级骨架召回：命中记录里的论点/要点/概念名，产出章级候选行。
///
/// 行载体是 `chapters/{chapter_id}.md`，与章 wiki 页同路径，去重时页级命中优先；
/// 原始正文不在这里展开，靠 hits 里的 `record` 标记交给上层做二级展开。
/// 只取 `complete` / `partial`：其余状态（uncompiled/stale/skipped）按无骨架
/// 处理，回落现有块级检索。
fn record_fts_rows(
    conn: &Connection,
    needle: &str,
    book_id: Option<&str>,
    domain_id: Option<&str>,
    fetch: usize,
) -> Result<Vec<RawRow>, String> {
    let matcher = index_query(needle);
    let mut values: Vec<rusqlite::types::Value> = vec![matcher.into()];
    let mut sql = String::from(
        "SELECT c.id, c.book_id, c.idx, COALESCE(c.label, ''), r.thesis,
                r.key_points_json, r.compiled_at, bm25(chapter_record_fts)
         FROM chapter_record_fts
         JOIN chapters c ON c.id = chapter_record_fts.chapter_id
         JOIN active_books b ON b.id = c.book_id
         JOIN chapter_records r ON r.chapter_id = c.id
           AND r.record_version = (
                SELECT MAX(record_version) FROM chapter_records
                WHERE chapter_id = c.id)
         WHERE chapter_record_fts MATCH ?1
           AND r.status IN ('complete', 'partial')",
    );
    if let Some(book_id) = book_id {
        values.push(book_id.to_string().into());
        sql.push_str(&format!(" AND c.book_id = ?{}", values.len()));
    }
    if let Some(domain_id) = domain_id {
        values.push(domain_id.to_string().into());
        sql.push_str(&format!(
            " AND c.book_id IN (SELECT book_id FROM domain_books WHERE domain_id = ?{})",
            values.len()
        ));
    }
    values.push((fetch as i64).into());
    sql.push_str(&format!(
        " ORDER BY bm25(chapter_record_fts) LIMIT ?{}",
        values.len()
    ));

    let mut statement = conn
        .prepare(&sql)
        .map_err(|error| format!("准备骨架检索失败：{error}"))?;
    let mapped = statement
        .query_map(params_from_iter(values), |row| {
            let chapter_id: String = row.get(0)?;
            let idx: i64 = row.get(2)?;
            let label: String = row.get(3)?;
            let thesis: Option<String> = row.get(4)?;
            let key_points_json: String = row.get(5)?;
            let title = if label.trim().is_empty() {
                format!("第 {} 章", idx + 1)
            } else {
                label
            };
            let raw = RawRow {
                path: format!("chapters/{}.md", wiki_slug(&chapter_id)),
                title,
                content: record_content(thesis, &key_points_json),
                book_id: Some(row.get(1)?),
                domain_id: None,
                stale: false,
                compiled_at: row.get(6)?,
                bm25: row.get(7)?,
                entity_ids: Vec::new(),
                book_role: None,
                record: true,
                cfi: None,
            };
            Ok((chapter_id, raw))
        })
        .map_err(|error| format!("执行骨架检索失败：{error}"))?;
    let mut rows = mapped
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取骨架命中失败：{error}"))?;

    // 二级：用章内原文块补证据。命中块优先；没有命中块时保留骨架正文。
    for (chapter_id, row) in &mut rows {
        if let Some((text, cfi)) = chapter_evidence(conn, chapter_id, needle) {
            row.content = text;
            row.cfi = cfi;
        }
    }
    Ok(rows.into_iter().map(|(_, row)| row).collect())
}

/// 在该章原文块里找第一处包含查询的片段，作为骨架命中的证据（附 cfi）。
fn chapter_evidence(
    conn: &Connection,
    chapter_id: &str,
    needle: &str,
) -> Option<(String, Option<String>)> {
    conn.query_row(
        "SELECT text, cfi FROM chunks
         WHERE chapter_id = ?1 AND instr(lower(text), lower(?2)) > 0
         ORDER BY char_start LIMIT 1",
        params![chapter_id, needle],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
    .ok()
    .flatten()
}

fn map_wiki_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RawRow> {
    Ok(RawRow {
        path: row.get(0)?,
        title: row.get(1)?,
        content: row.get(2)?,
        book_id: row.get(3)?,
        domain_id: None,
        stale: row.get::<_, i64>(4)? != 0,
        compiled_at: row.get(5)?,
        bm25: row.get(6)?,
        entity_ids: Vec::new(),
        book_role: None,
        record: false,
        cfi: None,
    })
}

fn map_domain_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RawRow> {
    let entity_ids_json: String = row.get(6)?;
    Ok(RawRow {
        path: row.get(0)?,
        title: row.get(1)?,
        content: row.get(2)?,
        book_id: None,
        domain_id: row.get(3)?,
        stale: row.get::<_, i64>(4)? != 0,
        compiled_at: row.get(5)?,
        bm25: row.get(7)?,
        entity_ids: parse_string_array(&entity_ids_json),
        book_role: None,
        record: false,
        cfi: None,
    })
}

fn map_like_wiki_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RawRow> {
    Ok(RawRow {
        path: row.get(0)?,
        title: row.get(1)?,
        content: row.get(2)?,
        book_id: row.get(3)?,
        domain_id: None,
        stale: row.get::<_, i64>(4)? != 0,
        compiled_at: row.get(5)?,
        bm25: None,
        entity_ids: Vec::new(),
        book_role: None,
        record: false,
        cfi: None,
    })
}

fn map_like_domain_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RawRow> {
    let entity_ids_json: String = row.get(6)?;
    Ok(RawRow {
        path: row.get(0)?,
        title: row.get(1)?,
        content: row.get(2)?,
        book_id: None,
        domain_id: row.get(3)?,
        stale: row.get::<_, i64>(4)? != 0,
        compiled_at: row.get(5)?,
        bm25: None,
        entity_ids: parse_string_array(&entity_ids_json),
        book_role: None,
        record: false,
        cfi: None,
    })
}

fn parse_string_array(json: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(json).unwrap_or_default()
}

/// 页关联实体：领域页直接取 `entity_ids_json`；书 wiki 用标题匹配实体名
/// （概念页标题就是 canonicalName），只在该书来源内匹配，避免跨书误关联。
fn page_entity_ids(conn: &Connection, row: &RawRow) -> Vec<String> {
    if !row.entity_ids.is_empty() {
        return row.entity_ids.clone();
    }
    let Some(book_id) = &row.book_id else {
        return Vec::new();
    };
    let title = row.title.trim();
    if title.is_empty() {
        return Vec::new();
    }
    let mut entities = Vec::new();
    let Ok(mut statement) = conn.prepare(
        "SELECT DISTINCT e.id
         FROM entities e
         JOIN entity_sources s ON s.entity_id = e.id
         WHERE s.book_id = ?1 AND lower(e.canonical_name) = lower(?2)",
    ) else {
        return entities;
    };
    let Ok(rows) = statement.query_map(params![book_id, title], |row| row.get::<_, String>(0))
    else {
        return entities;
    };
    for entity_id in rows.flatten() {
        entities.push(entity_id);
    }
    entities
}

/// pin/role 项：领域页看钉选实体，成员书 wiki 看 `domain_books.role`，
/// 被钉选实体覆盖时取 1.0；book/library 没有领域上下文记 0。
fn pin_role_score(
    scope: Scope,
    row: &RawRow,
    page_entities: &[String],
    pinned: &HashSet<String>,
) -> f64 {
    if scope != Scope::Domain {
        return 0.0;
    }
    let pinned_hit = page_entities
        .iter()
        .any(|entity_id| pinned.contains(entity_id));
    if row.domain_id.is_some() {
        return if pinned_hit { 1.0 } else { 0.0 };
    }
    let role = match row.book_role.as_deref() {
        Some("core") => 1.0,
        Some("adjacent") => 0.5,
        _ => 0.0,
    };
    if pinned_hit {
        1.0
    } else {
        role
    }
}

/// 图谱邻近：以领域钉选实体为种子，按关系表无向跳数衰减。
/// `relations` 缺失或为空时返回 0，不报错。
fn graph_proximity(conn: &Connection, seeds: &HashSet<String>, page_entities: &[String]) -> f64 {
    if page_entities.is_empty() || seeds.is_empty() {
        return 0.0;
    }
    if page_entities
        .iter()
        .any(|entity_id| seeds.contains(entity_id))
    {
        return 1.0;
    }
    let first_hop = neighbors(conn, seeds);
    if page_entities
        .iter()
        .any(|entity_id| first_hop.contains(entity_id))
    {
        return 0.5;
    }
    let second_hop = neighbors(conn, &first_hop);
    if page_entities
        .iter()
        .any(|entity_id| second_hop.contains(entity_id))
    {
        return 0.25;
    }
    0.0
}

fn neighbors(conn: &Connection, entities: &HashSet<String>) -> HashSet<String> {
    let mut found = HashSet::new();
    if entities.is_empty() {
        return found;
    }
    let ids: Vec<&String> = entities.iter().collect();
    let placeholders = vec!["?"; ids.len()].join(",");
    let sql = format!(
        "SELECT dst_entity_id FROM relations WHERE src_entity_id IN ({placeholders})
         UNION
         SELECT src_entity_id FROM relations WHERE dst_entity_id IN ({placeholders})"
    );
    let Ok(mut statement) = conn.prepare(&sql) else {
        return found;
    };
    let params_iter = ids.iter().copied().chain(ids.iter().copied());
    let Ok(rows) =
        statement.query_map(params_from_iter(params_iter), |row| row.get::<_, String>(0))
    else {
        return found;
    };
    for entity_id in rows.flatten() {
        found.insert(entity_id);
    }
    found
}

fn freshness_score(compiled_at: i64) -> f64 {
    if compiled_at <= 0 {
        return 0.0;
    }
    let age_days = ((now_millis() - compiled_at).max(0) as f64) / DAY_MS as f64;
    (1.0 - age_days / FRESHNESS_DAYS).clamp(0.0, 1.0)
}

fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 命中片段取原文（不是 FTS 的逐字切分文本），保证中文可读。
fn snippet_for(content: &str, title: &str, needle: &str) -> String {
    let collapsed = collapse_whitespace(content);
    let target = collapse_whitespace(needle).to_lowercase();
    let source = if target.is_empty() || collapsed.to_lowercase().contains(&target) {
        collapsed
    } else {
        collapse_whitespace(title)
    };
    let lowered = source.to_lowercase();
    let Some(byte_index) = lowered.find(&target) else {
        return source.chars().take(80).collect();
    };
    if !source.is_char_boundary(byte_index) {
        return source.chars().take(80).collect();
    }
    let start = source[..byte_index]
        .char_indices()
        .rev()
        .nth(40)
        .map(|(index, _)| index)
        .unwrap_or(0);
    let end = source[byte_index..]
        .char_indices()
        .nth(40 + needle.chars().count())
        .map(|(index, _)| byte_index + index)
        .unwrap_or(source.len());
    let mut snippet = String::new();
    if start > 0 {
        snippet.push('…');
    }
    snippet.push_str(&source[start..end]);
    if end < source.len() {
        snippet.push('…');
    }
    snippet
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrate;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        conn
    }

    fn insert_book(conn: &Connection, id: &str, title: &str) {
        conn.execute(
            "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
             VALUES (?1, ?2, 'txt', ?3, ?3, 0)",
            params![id, title, format!("hash-{id}")],
        )
        .unwrap();
    }

    fn insert_wiki_page(
        conn: &Connection,
        id: &str,
        book_id: &str,
        path: &str,
        title: &str,
        content: &str,
        stale: i64,
    ) {
        conn.execute(
            "INSERT INTO wiki_pages
                (id, book_id, path, title, source_cfis_json, version, stale, updated_at, content)
             VALUES (?1, ?2, ?3, ?4, '[]', 1, ?5, 1, ?6)",
            params![id, book_id, path, title, stale, content],
        )
        .unwrap();
    }

    fn insert_domain(conn: &Connection, id: &str, name: &str) {
        conn.execute(
            "INSERT INTO domains (id, name, created_at, updated_at)
             VALUES (?1, ?2, 0, 0)",
            params![id, name],
        )
        .unwrap();
    }

    fn insert_domain_book(conn: &Connection, domain_id: &str, book_id: &str, role: &str) {
        conn.execute(
            "INSERT INTO domain_books
                (domain_id, book_id, role, weight, created_at, updated_at)
             VALUES (?1, ?2, ?3, 1, 0, 0)",
            params![domain_id, book_id, role],
        )
        .unwrap();
    }

    fn insert_domain_page(
        conn: &Connection,
        id: &str,
        domain_id: &str,
        path: &str,
        title: &str,
        content: &str,
        entity_ids: &str,
    ) {
        conn.execute(
            "INSERT INTO domain_pages
                (id, domain_id, path, kind, title, entity_ids_json, content, version, updated_at)
             VALUES (?1, ?2, ?3, 'topic', ?4, ?5, ?6, 1, 1)",
            params![id, domain_id, path, title, entity_ids, content],
        )
        .unwrap();
    }

    #[test]
    fn chinese_substring_hits() {
        let conn = memory_db();
        insert_book(&conn, "b1", "机器学习入门");
        insert_wiki_page(
            &conn,
            "p1",
            "b1",
            "concepts/supervised.md",
            "监督学习",
            "监督学习是机器学习的一个分支，需要用标注数据训练模型。",
            0,
        );
        insert_wiki_page(
            &conn,
            "p2",
            "b1",
            "concepts/other.md",
            "其他",
            "这本书讲阅读方法，与算法无关。",
            0,
        );
        index_wiki_page(&conn, "p1").unwrap();
        index_wiki_page(&conn, "p2").unwrap();

        let hits = search(&conn, "book", "b1", "机器学习", 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "concepts/supervised.md");
        assert!(hits[0].snippet.contains("机器学习"));
        assert_eq!(hits[0].book_id.as_deref(), Some("b1"));
        assert!(!hits[0].not_indexed);
    }

    #[test]
    fn english_query_is_case_insensitive() {
        let conn = memory_db();
        insert_book(&conn, "b1", "ML");
        insert_wiki_page(
            &conn,
            "p1",
            "b1",
            "index.md",
            "Overview",
            "Machine Learning studies algorithms that generalise.",
            0,
        );
        index_wiki_page(&conn, "p1").unwrap();

        let lower = search(&conn, "book", "b1", "machine", 10);
        let upper = search(&conn, "book", "b1", "MACHINE", 10);
        assert_eq!(lower.len(), 1);
        assert_eq!(upper.len(), 1);
        assert_eq!(lower[0].path, upper[0].path);
    }

    #[test]
    fn stale_pages_are_reported() {
        let conn = memory_db();
        insert_book(&conn, "b1", "机器学习");
        insert_wiki_page(
            &conn,
            "p1",
            "b1",
            "chapters/1.md",
            "第一章",
            "机器学习需要特征工程。",
            1,
        );
        index_wiki_page(&conn, "p1").unwrap();

        let hits = search(&conn, "book", "b1", "机器学习", 10);
        assert_eq!(hits.len(), 1);
        assert!(hits[0].stale);
    }

    #[test]
    fn backfill_is_idempotent() {
        let conn = memory_db();
        insert_book(&conn, "b1", "机器学习");
        insert_wiki_page(&conn, "w1", "b1", "index.md", "索引", "机器学习概览", 0);
        insert_wiki_page(&conn, "w2", "b1", "chapters/1.md", "第一章", "监督学习", 0);
        insert_domain(&conn, "d1", "人工智能");
        insert_domain_book(&conn, "d1", "b1", "core");
        insert_domain_page(
            &conn,
            "dp1",
            "d1",
            "index.md",
            "人工智能",
            "机器学习领域概览",
            "[]",
        );

        let first = backfill(&conn).unwrap();
        assert_eq!(
            first,
            BackfillReport {
                wiki_pages: 2,
                domain_pages: 1
            }
        );
        let second = backfill(&conn).unwrap();
        assert_eq!(first, second);

        let wiki_rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM wiki_fts", [], |row| row.get(0))
            .unwrap();
        let domain_rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM domain_fts", [], |row| row.get(0))
            .unwrap();
        assert_eq!(wiki_rows, 2);
        assert_eq!(domain_rows, 1);
        assert!(index_ready(&conn, "domain"));
    }

    #[test]
    fn domain_scope_filters_non_member_books() {
        let conn = memory_db();
        insert_book(&conn, "b1", "机器学习");
        insert_book(&conn, "b2", "无关书");
        insert_wiki_page(
            &conn,
            "p1",
            "b1",
            "index.md",
            "成员书",
            "机器学习是成员书内容。",
            0,
        );
        insert_wiki_page(
            &conn,
            "p2",
            "b2",
            "index.md",
            "非成员书",
            "机器学习出现在非成员书。",
            0,
        );
        index_wiki_page(&conn, "p1").unwrap();
        index_wiki_page(&conn, "p2").unwrap();
        insert_domain(&conn, "d1", "人工智能");
        insert_domain_book(&conn, "d1", "b1", "core");
        insert_domain_page(
            &conn,
            "dp1",
            "d1",
            "index.md",
            "人工智能",
            "机器学习领域概览",
            "[]",
        );
        index_domain_page(&conn, "dp1").unwrap();

        let hits = search(&conn, "domain", "d1", "机器学习", 10);
        assert_eq!(hits.len(), 2);
        assert!(hits.iter().all(|hit| hit.book_id.as_deref() != Some("b2")));
        assert!(hits
            .iter()
            .any(|hit| hit.domain_id.as_deref() == Some("d1")));

        // library 覆盖全部 wiki 与领域页（含非成员书）。
        let library = search(&conn, "library", "", "机器学习", 10);
        assert_eq!(library.len(), 3);
    }

    #[test]
    fn derived_domain_pages_follow_source_books_in_search_and_reads() {
        let conn = memory_db();
        insert_book(&conn, "b1", "Source A");
        insert_book(&conn, "b2", "Source B");
        insert_domain(&conn, "d1", "Domain");
        insert_domain_book(&conn, "d1", "b1", "core");
        insert_domain_book(&conn, "d1", "b2", "adjacent");
        for (id, path) in [("derived", "derived.md"), ("portable", "portable.md")] {
            insert_domain_page(
                &conn,
                id,
                "d1",
                path,
                "Model index",
                "Domain model evidence",
                "[]",
            );
        }
        conn.execute(
            "UPDATE domain_pages SET source_book_ids_json = ?1 WHERE id = 'derived'",
            [r#"["b1","b2"]"#],
        )
        .unwrap();
        for id in ["derived", "portable"] {
            index_domain_page(&conn, id).unwrap();
        }

        let assert_visible = |derived_visible| {
            for (scope, owner) in [("library", ""), ("domain", "d1")] {
                let hits = search(&conn, scope, owner, "model", 10);
                assert!(hits.iter().any(|hit| hit.path == "portable.md"));
                assert_eq!(
                    hits.iter().any(|hit| hit.path == "derived.md"),
                    derived_visible
                );
            }
            let page = crate::knowledge_domain::get_domain_page(&conn, "d1", "derived.md").unwrap();
            assert_eq!(page.is_some(), derived_visible);
            let pages = crate::knowledge_domain::list_domain_pages(&conn, "d1").unwrap();
            assert_eq!(pages.len(), if derived_visible { 2 } else { 1 });
        };

        assert_visible(true);
        crate::db::trash_book(&conn, "b1").unwrap();
        assert_visible(false);
        conn.execute("DROP TABLE domain_fts", []).unwrap();
        assert_visible(false);
        crate::db::restore_trashed_book(&conn, "b1").unwrap();
        assert_visible(true);
        crate::db::trash_book(&conn, "b2").unwrap();
        conn.execute("DELETE FROM books WHERE id = 'b2'", [])
            .unwrap();
        assert_visible(false);
    }

    #[test]
    fn falls_back_to_like_when_index_missing() {
        let conn = memory_db();
        insert_book(&conn, "b1", "机器学习");
        insert_wiki_page(
            &conn,
            "p1",
            "b1",
            "index.md",
            "索引",
            "机器学习是人工智能的分支。",
            0,
        );
        // 模拟索引未建立：没有状态行、FTS 表也不存在。
        conn.execute("DELETE FROM knowledge_index_state", [])
            .unwrap();
        conn.execute("DROP TABLE wiki_fts", []).unwrap();

        let hits = search(&conn, "book", "b1", "机器学习", 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "index.md");
        assert!(hits[0].not_indexed);
        assert!(!index_ready(&conn, "book"));
    }

    fn insert_chapter(conn: &Connection, book_id: &str, id: &str, idx: i64, label: &str) {
        conn.execute(
            "INSERT INTO chapters (id, book_id, idx, label, extract_version, created_at)
             VALUES (?1, ?2, ?3, ?4, 1, 0)",
            params![id, book_id, idx, label],
        )
        .unwrap();
    }

    fn insert_record(
        conn: &Connection,
        book_id: &str,
        chapter_id: &str,
        thesis: &str,
        points: &[&str],
        status: &str,
    ) {
        let key_points = points
            .iter()
            .enumerate()
            .map(|(index, text)| {
                serde_json::json!({
                    "id": format!("kp:{chapter_id}:{}", index + 1),
                    "text": text,
                    "kind": "机制",
                })
            })
            .collect::<Vec<_>>();
        let draft = crate::chapter_record::NewChapterRecord {
            id: format!("{chapter_id}@1"),
            book_id: book_id.to_string(),
            chapter_id: chapter_id.to_string(),
            record_version: 1,
            schema_version: crate::chapter_record::RECORD_SCHEMA_VERSION,
            status: status.to_string(),
            source_hash: "src".into(),
            extract_version: "l1".into(),
            prompt_version: "kp1/sr1/vr1".into(),
            model: None,
            thesis: Some(thesis.to_string()),
            thesis_cfi: None,
            structure: serde_json::json!([]),
            key_points: serde_json::Value::Array(key_points),
            concepts: serde_json::json!([]),
            layers: serde_json::json!({}),
            coverage: serde_json::json!({}),
            content_hash: "hash".into(),
            compiled_at: 0,
            entities: vec![],
            relations: vec![],
        };
        crate::chapter_record::upsert_chapter_record(conn, &draft).unwrap();
    }

    #[test]
    fn record_hit_surfaces_chapter_without_wiki_page() {
        let conn = memory_db();
        insert_book(&conn, "b1", "长尾知识");
        insert_chapter(&conn, "b1", "c1", 0, "第一章 检索增强");
        insert_record(
            &conn,
            "b1",
            "c1",
            "长尾知识移出参数",
            &["检索增强把知识移出参数"],
            "complete",
        );

        let hits = search(&conn, "book", "b1", "检索增强", 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "chapters/c1.md");
        assert_eq!(hits[0].title, "第一章 检索增强");
        assert!(hits[0].record);
        assert!(hits[0].snippet.contains("检索增强"));
        assert!(!hits[0].not_indexed);
    }

    #[test]
    fn no_records_keeps_page_results_unchanged() {
        let conn = memory_db();
        insert_book(&conn, "b1", "机器学习");
        insert_chapter(&conn, "b1", "c1", 0, "第一章");
        insert_wiki_page(
            &conn,
            "p1",
            "b1",
            "index.md",
            "索引",
            "机器学习是人工智能的分支。",
            0,
        );
        index_wiki_page(&conn, "p1").unwrap();

        let hits = search(&conn, "book", "b1", "机器学习", 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "index.md");
        assert!(!hits[0].record);
    }

    #[test]
    fn skipped_and_stale_records_do_not_join_recall() {
        let conn = memory_db();
        insert_book(&conn, "b1", "长尾知识");
        insert_chapter(&conn, "b1", "c1", 0, "第一章");
        insert_record(
            &conn,
            "b1",
            "c1",
            "长尾知识移出参数",
            &["检索增强把知识移出参数"],
            "stale",
        );

        assert!(search(&conn, "book", "b1", "检索增强", 10).is_empty());
    }

    #[test]
    fn record_hit_expands_to_chapter_evidence_cfi() {
        let conn = memory_db();
        insert_book(&conn, "b1", "长尾知识");
        insert_chapter(&conn, "b1", "c1", 0, "第一章");
        insert_record(
            &conn,
            "b1",
            "c1",
            "长尾知识移出参数",
            &["检索增强把知识移出参数"],
            "complete",
        );
        conn.execute(
            "INSERT INTO chunks (id, book_id, chapter_id, cfi, text, char_start, char_end,
                                 split_version, model_version)
             VALUES ('k1', 'b1', 'c1', 'epubcfi(/6/4!/2)', ?1, 0, 20, 1, 'v1')",
            params!["检索增强把长尾知识移出参数，改由外部索引按需召回。"],
        )
        .unwrap();

        let hits = search(&conn, "book", "b1", "检索增强", 10);
        assert_eq!(hits.len(), 1);
        assert!(hits[0].record);
        assert_eq!(hits[0].cfi.as_deref(), Some("epubcfi(/6/4!/2)"));
        assert!(hits[0].snippet.contains("外部索引"));
    }

    #[test]
    fn page_hit_wins_over_record_for_same_chapter() {
        let conn = memory_db();
        insert_book(&conn, "b1", "长尾知识");
        insert_chapter(&conn, "b1", "c1", 0, "第一章");
        insert_record(
            &conn,
            "b1",
            "c1",
            "长尾知识移出参数",
            &["检索增强把知识移出参数"],
            "complete",
        );
        insert_wiki_page(
            &conn,
            "p1",
            "b1",
            "chapters/c1.md",
            "第一章 检索增强",
            "检索增强是本章主题。",
            0,
        );
        index_wiki_page(&conn, "p1").unwrap();

        let hits = search(&conn, "book", "b1", "检索增强", 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "chapters/c1.md");
        assert!(!hits[0].record);
    }
}

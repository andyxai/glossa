//! 领域对象：领域、书单、概念取舍、规则、主题与领域页/任务的读写命令。
//!
//! 这里只放纯函数：入参 `&Connection`，不依赖 tauri。命令层在 lib.rs 接线。
//! 时间统一用 `crate::now_millis()`，ID 与 learning.rs 一样用「毫秒-进程号-序号」。
//! `rules_json` 是规则的唯一来源，写入前统一校验并补 `version = 1`，未知字段原样保留。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::sync::atomic::{AtomicU64, Ordering};

const RULE_VERSION: i64 = 1;
const TOPICS_MAX_MIN: i64 = 3;
const TOPICS_MAX_MAX: i64 = 24;
const TOPICS_MIN_ENTITIES_MIN: i64 = 2;
const TOPICS_MIN_ENTITIES_MAX: i64 = 8;
const DOMAIN_PATH_MAX: usize = 512;
const CHECKPOINT_LIMIT: usize = 256 * 1024;

/// `topics.preferRelationTypes` 只接受这八种；与 packages/knowledge 的
/// PREFERRED_RELATION_TYPES 保持一致。
const RELATION_TYPES: [&str; 8] = [
    "前置", "包含", "对比", "因果", "应用", "协作", "风险", "扩展",
];
/// 规则里的证据语言（`scope.languages` / `output.language`）。
const LANGUAGES: [&str; 10] = [
    "zh", "zh-Hans", "zh-Hant", "en", "ja", "ko", "fr", "de", "es", "ru",
];
const DOMAIN_STATUSES: [&str; 2] = ["active", "archived"];
const DOMAIN_ACTORS: [&str; 2] = ["user", "assistant"];
const BOOK_ROLES: [&str; 2] = ["core", "adjacent"];
const CONCEPT_MODES: [&str; 2] = ["pin", "exclude"];
const PAGE_KINDS: [&str; 4] = ["index", "topic", "comparison", "open_questions"];
const JOB_STATUSES: [&str; 7] = [
    "estimated",
    "queued",
    "running",
    "paused",
    "completed",
    "failed",
    "cancelled",
];

fn new_id() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let counter = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{}-{}-{}", crate::now_millis(), std::process::id(), counter)
}

fn now_millis() -> i64 {
    crate::now_millis()
}

/* ---------------------------------------------------------------- 数据形状 */

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Domain {
    pub id: String,
    pub name: String,
    pub description: String,
    pub rules: Value,
    pub rules_version: i64,
    pub status: String,
    pub created_by: String,
    pub created_at: i64,
    pub updated_at: i64,
    /// 以下计数来自子表，用于列表页展示，不单独存储。
    pub book_count: i64,
    pub core_book_count: i64,
    pub topic_count: i64,
    pub page_count: i64,
    pub stale_page_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NewDomain {
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// 传 `null` 或 `{}` 时只写入 `{"version":1}`。
    #[serde(default)]
    pub rules: Value,
    #[serde(default)]
    pub created_by: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DomainBook {
    pub domain_id: String,
    pub book_id: String,
    pub title: String,
    pub role: String,
    pub weight: f64,
    pub added_by: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DomainConcept {
    pub domain_id: String,
    /// 已沿 `merged_into` 归一后的实体 ID。
    pub entity_id: String,
    pub entity_name: String,
    pub mode: String,
    pub note: Option<String>,
    pub created_by: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NewDomainTopic {
    #[serde(default)]
    pub id: Option<String>,
    pub domain_id: String,
    pub slug: String,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub entity_ids: Vec<String>,
    #[serde(default)]
    pub book_ids: Vec<String>,
    /// 缺省 1；更新时若不传版本则自动 +1。
    #[serde(default)]
    pub weight: Option<f64>,
    #[serde(default)]
    pub version: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DomainTopic {
    pub id: String,
    pub domain_id: String,
    pub slug: String,
    pub title: String,
    pub summary: String,
    pub entity_ids: Vec<String>,
    pub book_ids: Vec<String>,
    pub weight: f64,
    pub version: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NewDomainPage {
    /// 新建时可缺省，由本模块生成；更新时 id 不参与匹配（按 domain_id + path upsert）。
    #[serde(default)]
    pub id: Option<String>,
    pub domain_id: String,
    pub path: String,
    pub kind: String,
    #[serde(default)]
    pub topic_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub source_book_ids: Vec<String>,
    #[serde(default)]
    pub entity_ids: Vec<String>,
    #[serde(default)]
    pub content: String,
    pub version: i64,
    #[serde(default)]
    pub evidence_hash: Option<String>,
    #[serde(default)]
    pub compiled_at: Option<i64>,
    /// 写入页通常为新编译结果，默认 0；需要保留过期态时显式传 true。
    #[serde(default)]
    pub stale: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DomainPage {
    pub id: String,
    pub domain_id: String,
    pub path: String,
    pub kind: String,
    pub topic_id: Option<String>,
    pub title: Option<String>,
    pub source_book_ids: Vec<String>,
    pub entity_ids: Vec<String>,
    pub content: String,
    pub version: i64,
    pub evidence_hash: Option<String>,
    pub compiled_at: Option<i64>,
    pub stale: bool,
    pub file_synced_at: Option<i64>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NewDomainJob {
    #[serde(default)]
    pub id: Option<String>,
    pub domain_id: String,
    pub status: String,
    pub stage: String,
    #[serde(default)]
    pub cost_estimate: Option<f64>,
    pub version: i64,
    #[serde(default)]
    pub input_hash: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DomainJobUpdate {
    pub status: String,
    pub stage: String,
    pub progress: f64,
    #[serde(default)]
    pub cost_actual: Option<f64>,
    /// `Some` 时整体替换 warnings；`None` 保留原值。
    #[serde(default)]
    pub warnings: Option<Vec<Value>>,
    #[serde(default)]
    pub checkpoint: Option<Value>,
    /// 传空串表示清空错误；不传则保留。
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DomainJob {
    pub id: String,
    pub domain_id: String,
    pub status: String,
    pub stage: String,
    pub progress: f64,
    pub cost_estimate: Option<f64>,
    pub cost_actual: Option<f64>,
    pub version: i64,
    pub input_hash: Option<String>,
    pub warnings: Vec<Value>,
    pub checkpoint: Option<Value>,
    pub error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

/* ---------------------------------------------------------------- 规则校验 */

fn default_rules() -> Value {
    let mut map = Map::new();
    map.insert("version".to_string(), Value::from(RULE_VERSION));
    Value::Object(map)
}

fn expect_object<'a>(value: &'a Value, field: &str) -> Result<&'a Map<String, Value>, String> {
    value
        .as_object()
        .ok_or_else(|| format!("规则字段 {field} 必须是 JSON 对象"))
}

fn check_string_array(
    map: &Map<String, Value>,
    key: &str,
    path: &str,
    allowed: Option<&[&str]>,
) -> Result<(), String> {
    let Some(value) = map.get(key) else {
        return Ok(());
    };
    let array = value
        .as_array()
        .ok_or_else(|| format!("规则字段 {path} 必须是字符串数组"))?;
    for (index, item) in array.iter().enumerate() {
        let text = item
            .as_str()
            .ok_or_else(|| format!("规则字段 {path} 的第 {} 项必须是字符串", index + 1))?;
        if text.trim().is_empty() {
            return Err(format!("规则字段 {path} 的第 {} 项不能为空", index + 1));
        }
        if let Some(allowed) = allowed {
            if !allowed.iter().any(|value| value.eq_ignore_ascii_case(text)) {
                return Err(format!(
                    "规则字段 {path} 的第 {} 项「{text}」不在允许值内：{}",
                    index + 1,
                    allowed.join("、")
                ));
            }
        }
    }
    Ok(())
}

fn check_int_range(
    map: &Map<String, Value>,
    key: &str,
    path: &str,
    min: i64,
    max: i64,
) -> Result<(), String> {
    let Some(value) = map.get(key) else {
        return Ok(());
    };
    let number = value
        .as_i64()
        .ok_or_else(|| format!("规则字段 {path} 必须是整数"))?;
    if number < min || number > max {
        return Err(format!("规则字段 {path} 必须在 {min} 到 {max} 之间"));
    }
    Ok(())
}

fn check_string(map: &Map<String, Value>, key: &str, path: &str) -> Result<(), String> {
    let Some(value) = map.get(key) else {
        return Ok(());
    };
    let text = value
        .as_str()
        .ok_or_else(|| format!("规则字段 {path} 必须是字符串"))?;
    if text.trim().is_empty() {
        return Err(format!("规则字段 {path} 不能为空"));
    }
    Ok(())
}

/// 校验规则并补 `version = 1`。未知字段原样保留（向前兼容），非法枚举指出具体字段。
fn normalize_rules(rules: &Value) -> Result<Value, String> {
    let mut root: Map<String, Value> = match rules {
        Value::Null => Map::new(),
        Value::Object(map) => map.clone(),
        _ => return Err("规则必须是 JSON 对象".to_string()),
    };
    match root.get("version") {
        None => {
            root.insert("version".to_string(), Value::from(RULE_VERSION));
        }
        Some(Value::Number(number)) if number.as_i64() == Some(RULE_VERSION) => {}
        Some(_) => {
            return Err(format!("规则字段 version 必须为 {RULE_VERSION}"));
        }
    }

    if let Some(scope) = root.get("scope") {
        let scope = expect_object(scope, "scope")?;
        check_string_array(scope, "includeKeywords", "scope.includeKeywords", None)?;
        check_string_array(scope, "excludeKeywords", "scope.excludeKeywords", None)?;
        check_string_array(
            scope,
            "languages",
            "scope.languages",
            Some(LANGUAGES.as_slice()),
        )?;
    }

    if let Some(topics) = root.get("topics") {
        let topics = expect_object(topics, "topics")?;
        check_int_range(topics, "max", "topics.max", TOPICS_MAX_MIN, TOPICS_MAX_MAX)?;
        check_int_range(
            topics,
            "minEntities",
            "topics.minEntities",
            TOPICS_MIN_ENTITIES_MIN,
            TOPICS_MIN_ENTITIES_MAX,
        )?;
        check_string_array(
            topics,
            "preferRelationTypes",
            "topics.preferRelationTypes",
            Some(RELATION_TYPES.as_slice()),
        )?;
    }

    if let Some(comparisons) = root.get("comparisons") {
        let array = comparisons
            .as_array()
            .ok_or_else(|| "规则字段 comparisons 必须是数组".to_string())?;
        for (index, item) in array.iter().enumerate() {
            let entry = item
                .as_object()
                .ok_or_else(|| format!("规则字段 comparisons 的第 {} 项必须是对象", index + 1))?;
            for key in ["left", "right"] {
                let field = format!("comparisons[{}].{key}", index + 1);
                check_string(entry, key, &field)?;
                if !entry.contains_key(key) {
                    return Err(format!("规则字段 {field} 不能为空"));
                }
            }
            if let Some(why) = entry.get("why") {
                if !why.is_string() {
                    return Err(format!(
                        "规则字段 comparisons[{}].why 必须是字符串",
                        index + 1
                    ));
                }
            }
        }
    }

    if let Some(questions) = root.get("questions") {
        let questions = expect_object(questions, "questions")?;
        check_string_array(questions, "focus", "questions.focus", None)?;
        check_string_array(questions, "avoid", "questions.avoid", None)?;
    }

    if let Some(output) = root.get("output") {
        let output = expect_object(output, "output")?;
        // language 允许单个字符串（文档默认形态），也兼容数组写法。
        if let Some(language) = output.get("language") {
            match language {
                Value::String(text) => {
                    if text.trim().is_empty() {
                        return Err("规则字段 output.language 不能为空".to_string());
                    }
                    if !LANGUAGES
                        .iter()
                        .any(|value| value.eq_ignore_ascii_case(text))
                    {
                        return Err(format!(
                            "规则字段 output.language「{text}」不在允许值内：{}",
                            LANGUAGES.join("、")
                        ));
                    }
                }
                Value::Array(_) => check_string_array(
                    output,
                    "language",
                    "output.language",
                    Some(LANGUAGES.as_slice()),
                )?,
                _ => return Err("规则字段 output.language 必须是字符串".to_string()),
            }
        }
        check_string(output, "tone", "output.tone")?;
        check_int_range(
            output,
            "maxClaimsPerSection",
            "output.maxClaimsPerSection",
            1,
            100,
        )?;
    }

    Ok(Value::Object(root))
}

/* ---------------------------------------------------------------- 领域 */

fn domain_select() -> &'static str {
    "SELECT d.id, d.name, d.description, d.rules_json, d.rules_version, d.status,
            d.created_by, d.created_at, d.updated_at,
            (SELECT COUNT(*) FROM domain_books b JOIN active_books a ON a.id = b.book_id
                WHERE b.domain_id = d.id),
            (SELECT COUNT(*) FROM domain_books b JOIN active_books a ON a.id = b.book_id
                WHERE b.domain_id = d.id AND b.role = 'core'),
            (SELECT COUNT(*) FROM domain_topics t WHERE t.domain_id = d.id),
            (SELECT COUNT(*) FROM visible_domain_pages p WHERE p.domain_id = d.id),
            (SELECT COUNT(*) FROM visible_domain_pages p
                WHERE p.domain_id = d.id AND p.stale = 1)
     FROM domains d"
}

fn row_to_domain(row: &rusqlite::Row<'_>) -> rusqlite::Result<Domain> {
    let raw: String = row.get(3)?;
    Ok(Domain {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        rules: serde_json::from_str(&raw).unwrap_or_else(|_| default_rules()),
        rules_version: row.get(4)?,
        status: row.get(5)?,
        created_by: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        book_count: row.get(9)?,
        core_book_count: row.get(10)?,
        topic_count: row.get(11)?,
        page_count: row.get(12)?,
        stale_page_count: row.get(13)?,
    })
}

fn escape_like(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

fn duplicate_domain_message(conn: &Connection, name: &str) -> String {
    let pattern = format!("%{}%", escape_like(name));
    let mut candidates = Vec::new();
    if let Ok(mut statement) = conn
        .prepare("SELECT name FROM domains WHERE name LIKE ?1 ESCAPE '\\' ORDER BY name LIMIT 3")
    {
        if let Ok(rows) = statement.query_map(params![pattern], |row| row.get::<_, String>(0)) {
            candidates.extend(rows.flatten());
        }
    }
    if candidates.is_empty() {
        format!("领域名称「{name}」已存在，请换一个名称")
    } else {
        format!("领域名称「{name}」已存在；候选：{}", candidates.join("、"))
    }
}

fn require_domain(conn: &Connection, domain_id: &str) -> Result<(), String> {
    let exists = conn
        .query_row(
            "SELECT 1 FROM domains WHERE id = ?1",
            params![domain_id],
            |_| Ok(()),
        )
        .optional()
        .map_err(|error| format!("读取领域失败：{error}"))?
        .is_some();
    if exists {
        Ok(())
    } else {
        Err(format!("领域不存在：{domain_id}"))
    }
}

pub(crate) fn create_domain(conn: &Connection, input: &NewDomain) -> Result<Domain, String> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err("领域名称不能为空".to_string());
    }
    if name.chars().count() > 120 {
        return Err("领域名称不能超过 120 个字符".to_string());
    }
    let created_by = if input.created_by.trim().is_empty() {
        "user"
    } else {
        input.created_by.trim()
    };
    if !DOMAIN_ACTORS.contains(&created_by) {
        return Err(format!("未知创建者：{created_by}"));
    }
    let rules = normalize_rules(&input.rules)?;
    let duplicate: Option<String> = conn
        .query_row(
            "SELECT id FROM domains WHERE name = ?1 COLLATE NOCASE",
            params![name],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("读取领域失败：{error}"))?;
    if duplicate.is_some() {
        return Err(duplicate_domain_message(conn, name));
    }

    let rules_json =
        serde_json::to_string(&rules).map_err(|error| format!("序列化领域规则失败：{error}"))?;
    let now = now_millis();
    let id = new_id();
    conn.execute(
        "INSERT INTO domains
            (id, name, description, rules_json, rules_version, status,
             created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'active', ?6, ?7, ?7)",
        params![
            id,
            name,
            input.description.trim(),
            rules_json,
            RULE_VERSION,
            created_by,
            now
        ],
    )
    .map_err(|error| {
        if error.to_string().contains("UNIQUE") {
            duplicate_domain_message(conn, name)
        } else {
            format!("创建领域失败：{error}")
        }
    })?;
    get_domain(conn, &id)?.ok_or_else(|| "创建领域后读取失败".to_string())
}

pub(crate) fn list_domains(
    conn: &Connection,
    include_archived: bool,
) -> Result<Vec<Domain>, String> {
    let sql = if include_archived {
        format!("{} ORDER BY d.updated_at DESC, d.name", domain_select())
    } else {
        format!(
            "{} WHERE d.status = 'active' ORDER BY d.updated_at DESC, d.name",
            domain_select()
        )
    };
    let mut statement = conn
        .prepare(&sql)
        .map_err(|error| format!("准备读取领域失败：{error}"))?;
    let rows = statement
        .query_map([], row_to_domain)
        .map_err(|error| format!("读取领域失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取领域失败：{error}"))
}

pub(crate) fn get_domain(conn: &Connection, id: &str) -> Result<Option<Domain>, String> {
    conn.query_row(
        &format!("{} WHERE d.id = ?1", domain_select()),
        params![id],
        row_to_domain,
    )
    .optional()
    .map_err(|error| format!("读取领域失败：{error}"))
}

/// 更新规则。规则未变化时不动版本；变化时 `rules_version + 1` 并把该领域全部页标 stale。
/// 返回的 `Domain` 里带新的版本号与 stale_page_count（旧页已被标脏，`page_count` 不变）。
pub(crate) fn update_domain_rules(
    conn: &Connection,
    id: &str,
    rules: &Value,
) -> Result<Domain, String> {
    let domain = get_domain(conn, id)?.ok_or_else(|| format!("领域不存在：{id}"))?;
    let normalized = normalize_rules(rules)?;
    let previous = normalize_rules(&domain.rules).ok();
    if previous.as_ref() == Some(&normalized) {
        return Ok(domain);
    }
    let rules_json = serde_json::to_string(&normalized)
        .map_err(|error| format!("序列化领域规则失败：{error}"))?;
    let now = now_millis();
    conn.execute(
        "UPDATE domains
         SET rules_json = ?1, rules_version = rules_version + 1, updated_at = ?2
         WHERE id = ?3",
        params![rules_json, now, id],
    )
    .map_err(|error| format!("更新领域规则失败：{error}"))?;
    conn.execute(
        "UPDATE domain_pages SET stale = 1, updated_at = ?1 WHERE domain_id = ?2",
        params![now, id],
    )
    .map_err(|error| format!("标记领域页过期失败：{error}"))?;
    get_domain(conn, id)?.ok_or_else(|| "更新领域规则后读取失败".to_string())
}

/// 归档或恢复。归档不删数据、不动页面；默认列表不再返回。
pub(crate) fn archive_domain(
    conn: &Connection,
    id: &str,
    archived: bool,
) -> Result<Domain, String> {
    let status = if archived { "archived" } else { "active" };
    debug_assert!(DOMAIN_STATUSES.contains(&status));
    let affected = conn
        .execute(
            "UPDATE domains SET status = ?1, updated_at = ?2 WHERE id = ?3",
            params![status, now_millis(), id],
        )
        .map_err(|error| format!("归档领域失败：{error}"))?;
    if affected == 0 {
        return Err(format!("领域不存在：{id}"));
    }
    get_domain(conn, id)?.ok_or_else(|| "归档领域后读取失败".to_string())
}

pub(crate) fn delete_domain(conn: &Connection, id: &str) -> Result<(), String> {
    let affected = conn
        .execute("DELETE FROM domains WHERE id = ?1", params![id])
        .map_err(|error| format!("删除领域失败：{error}"))?;
    if affected == 0 {
        return Err(format!("领域不存在：{id}"));
    }
    Ok(())
}

/* ---------------------------------------------------------------- 书单 */

fn mark_all_pages_stale(conn: &Connection, domain_id: &str, now: i64) -> Result<usize, String> {
    conn.execute(
        "UPDATE domain_pages SET stale = 1, updated_at = ?1 WHERE domain_id = ?2",
        params![now, domain_id],
    )
    .map_err(|error| format!("标记领域页过期失败：{error}"))
}

fn domain_book(
    conn: &Connection,
    domain_id: &str,
    book_id: &str,
) -> Result<Option<DomainBook>, String> {
    conn.query_row(
        "SELECT b.domain_id, b.book_id, books.title, b.role, b.weight, b.added_by,
                b.created_at, b.updated_at
         FROM domain_books b JOIN active_books AS books ON books.id = b.book_id
         WHERE b.domain_id = ?1 AND b.book_id = ?2",
        params![domain_id, book_id],
        |row| {
            Ok(DomainBook {
                domain_id: row.get(0)?,
                book_id: row.get(1)?,
                title: row.get(2)?,
                role: row.get(3)?,
                weight: row.get(4)?,
                added_by: row.get(5)?,
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
            })
        },
    )
    .optional()
    .map_err(|error| format!("读取领域书单失败：{error}"))
}

/// 加书；重复添加更新角色与权重（保留首次 added_by/created_at）。
pub(crate) fn add_domain_book(
    conn: &Connection,
    domain_id: &str,
    book_id: &str,
    role: &str,
    weight: f64,
) -> Result<DomainBook, String> {
    require_domain(conn, domain_id)?;
    if !BOOK_ROLES.contains(&role) {
        return Err(format!("书单角色只能是 core 或 adjacent，收到：{role}"));
    }
    if !weight.is_finite() || weight <= 0.0 || weight > 2.0 {
        return Err("书单权重必须大于 0 且不超过 2".to_string());
    }
    let book_exists = conn
        .query_row(
            "SELECT 1 FROM active_books WHERE id = ?1",
            params![book_id],
            |_| Ok(()),
        )
        .optional()
        .map_err(|error| format!("读取书籍失败：{error}"))?
        .is_some();
    if !book_exists {
        return Err(format!("书籍不存在：{book_id}"));
    }
    let now = now_millis();
    conn.execute(
        "INSERT INTO domain_books
            (domain_id, book_id, role, weight, added_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'user', ?5, ?5)
         ON CONFLICT(domain_id, book_id) DO UPDATE SET
            role = excluded.role,
            weight = excluded.weight,
            updated_at = excluded.updated_at",
        params![domain_id, book_id, role, weight, now],
    )
    .map_err(|error| format!("写入领域书单失败：{error}"))?;
    // 书单变化 → 该领域全部页 stale（数据库触发器只覆盖删除，这里补添加/更新）。
    mark_all_pages_stale(conn, domain_id, now)?;
    domain_book(conn, domain_id, book_id)?.ok_or_else(|| "写入领域书单后读取失败".to_string())
}

/// 删书；`domain_pages.stale` 由迁移 76 的 `trg_domain_books_stale` 触发器标记。
pub(crate) fn remove_domain_book(
    conn: &Connection,
    domain_id: &str,
    book_id: &str,
) -> Result<usize, String> {
    conn.execute(
        "DELETE FROM domain_books WHERE domain_id = ?1 AND book_id = ?2",
        params![domain_id, book_id],
    )
    .map_err(|error| format!("删除领域书单失败：{error}"))
}

pub(crate) fn list_domain_books(
    conn: &Connection,
    domain_id: &str,
) -> Result<Vec<DomainBook>, String> {
    let mut statement = conn
        .prepare(
            "SELECT b.domain_id, b.book_id, books.title, b.role, b.weight, b.added_by,
                    b.created_at, b.updated_at
             FROM domain_books b JOIN active_books AS books ON books.id = b.book_id
             WHERE b.domain_id = ?1
             ORDER BY CASE b.role WHEN 'core' THEN 0 ELSE 1 END,
                      b.weight DESC, books.title",
        )
        .map_err(|error| format!("准备读取领域书单失败：{error}"))?;
    let rows = statement
        .query_map(params![domain_id], |row| {
            Ok(DomainBook {
                domain_id: row.get(0)?,
                book_id: row.get(1)?,
                title: row.get(2)?,
                role: row.get(3)?,
                weight: row.get(4)?,
                added_by: row.get(5)?,
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
            })
        })
        .map_err(|error| format!("读取领域书单失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取领域书单失败：{error}"))
}

/* ---------------------------------------------------------------- 概念取舍 */

struct EntityRef {
    id: String,
    name: String,
}

/// 沿 `merged_into` 走到最终实体；超过 32 跳视为环。
fn resolve_entity(conn: &Connection, entity_id: &str) -> Result<EntityRef, String> {
    let mut current = entity_id.to_string();
    let mut seen: Vec<String> = Vec::new();
    loop {
        if seen.iter().any(|item| item == &current) {
            return Err(format!("实体合并链存在循环：{entity_id}"));
        }
        seen.push(current.clone());
        let row: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT canonical_name, merged_into FROM entities WHERE id = ?1",
                params![current],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|error| format!("读取实体失败：{error}"))?;
        let (name, merged_into) = row.ok_or_else(|| format!("实体不存在：{current}"))?;
        match merged_into {
            Some(next) if !next.trim().is_empty() => current = next,
            _ => return Ok(EntityRef { id: current, name }),
        }
    }
}

fn require_writable_entity(conn: &Connection, entity_id: &str) -> Result<EntityRef, String> {
    let entity_id = entity_id.trim();
    if entity_id.is_empty() {
        return Err("实体 ID 不能为空".to_string());
    }
    let target = resolve_entity(conn, entity_id)?;
    if target.id != entity_id {
        return Err(format!(
            "实体「{entity_id}」已合并到「{}」（{}），请使用目标实体",
            target.id, target.name
        ));
    }
    Ok(target)
}

fn concept_row(
    conn: &Connection,
    domain_id: &str,
    entity_id: &str,
) -> Result<Option<DomainConcept>, String> {
    conn.query_row(
        "SELECT c.domain_id, c.entity_id, e.canonical_name, c.mode, c.note,
                c.created_by, c.created_at
         FROM domain_concepts c JOIN entities e ON e.id = c.entity_id
         WHERE c.domain_id = ?1 AND c.entity_id = ?2",
        params![domain_id, entity_id],
        |row| {
            Ok(DomainConcept {
                domain_id: row.get(0)?,
                entity_id: row.get(1)?,
                entity_name: row.get(2)?,
                mode: row.get(3)?,
                note: row.get(4)?,
                created_by: row.get(5)?,
                created_at: row.get(6)?,
            })
        },
    )
    .optional()
    .map_err(|error| format!("读取领域取舍失败：{error}"))
}

/// 钉选/排除 upsert。已合并实体拒绝写入并提示目标实体。
pub(crate) fn set_domain_concept(
    conn: &Connection,
    domain_id: &str,
    entity_id: &str,
    mode: &str,
    note: Option<&str>,
) -> Result<DomainConcept, String> {
    require_domain(conn, domain_id)?;
    if !CONCEPT_MODES.contains(&mode) {
        return Err(format!("取舍模式只能是 pin 或 exclude，收到：{mode}"));
    }
    let target = require_writable_entity(conn, entity_id)?;
    let now = now_millis();
    let affected = conn
        .execute(
            "INSERT INTO domain_concepts
                (domain_id, entity_id, mode, note, created_by, created_at)
             VALUES (?1, ?2, ?3, ?4, 'user', ?5)
             ON CONFLICT(domain_id, entity_id) DO UPDATE SET
                mode = excluded.mode,
                note = excluded.note",
            params![domain_id, target.id, mode, note, now],
        )
        .map_err(|error| format!("写入领域取舍失败：{error}"))?;
    debug_assert_eq!(affected, 1);
    // 钉选/排除变化 → 该领域全部页 stale。
    mark_all_pages_stale(conn, domain_id, now)?;
    concept_row(conn, domain_id, &target.id)?.ok_or_else(|| "写入领域取舍后读取失败".to_string())
}

pub(crate) fn remove_domain_concept(
    conn: &Connection,
    domain_id: &str,
    entity_id: &str,
) -> Result<usize, String> {
    let target = require_writable_entity(conn, entity_id)?;
    let affected = conn
        .execute(
            "DELETE FROM domain_concepts WHERE domain_id = ?1 AND entity_id = ?2",
            params![domain_id, target.id],
        )
        .map_err(|error| format!("删除领域取舍失败：{error}"))?;
    if affected > 0 {
        mark_all_pages_stale(conn, domain_id, now_millis())?;
    }
    Ok(affected)
}

/// 读取取舍；实体 ID 沿 `merged_into` 归一。同一目标重复时 exclude 优先（排除优先于钉选）。
pub(crate) fn list_domain_concepts(
    conn: &Connection,
    domain_id: &str,
) -> Result<Vec<DomainConcept>, String> {
    let mut statement = conn
        .prepare(
            "SELECT c.domain_id, c.entity_id, c.mode, c.note, c.created_by, c.created_at
             FROM domain_concepts c
             WHERE c.domain_id = ?1
             ORDER BY CASE c.mode WHEN 'pin' THEN 0 ELSE 1 END, c.created_at",
        )
        .map_err(|error| format!("准备读取领域取舍失败：{error}"))?;
    let rows = statement
        .query_map(params![domain_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, i64>(5)?,
            ))
        })
        .map_err(|error| format!("读取领域取舍失败：{error}"))?;
    let mut concepts: Vec<DomainConcept> = Vec::new();
    let mut positions: Vec<(String, usize)> = Vec::new();
    for row in rows {
        let (domain_id, entity_id, mode, note, created_by, created_at) =
            row.map_err(|error| format!("读取领域取舍失败：{error}"))?;
        let target = resolve_entity(conn, &entity_id)?;
        let next = DomainConcept {
            domain_id,
            entity_id: target.id.clone(),
            entity_name: target.name,
            mode,
            note,
            created_by,
            created_at,
        };
        if let Some((_, index)) = positions.iter().find(|(id, _)| id == &target.id) {
            let index = *index;
            if concepts[index].mode != "exclude" && next.mode == "exclude" {
                concepts[index] = next;
            }
        } else {
            positions.push((target.id, concepts.len()));
            concepts.push(next);
        }
    }
    Ok(concepts)
}

/* ---------------------------------------------------------------- 主题 */

fn topic_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<DomainTopic> {
    let entity_ids: String = row.get(5)?;
    let book_ids: String = row.get(6)?;
    Ok(DomainTopic {
        id: row.get(0)?,
        domain_id: row.get(1)?,
        slug: row.get(2)?,
        title: row.get(3)?,
        summary: row.get(4)?,
        entity_ids: serde_json::from_str(&entity_ids).unwrap_or_default(),
        book_ids: serde_json::from_str(&book_ids).unwrap_or_default(),
        weight: row.get(7)?,
        version: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

const TOPIC_SELECT: &str = "SELECT id, domain_id, slug, title, summary, entity_ids_json,
        book_ids_json, weight, version, created_at, updated_at
 FROM domain_topics";

fn get_domain_topic(
    conn: &Connection,
    domain_id: &str,
    slug: &str,
) -> Result<Option<DomainTopic>, String> {
    conn.query_row(
        &format!("{} WHERE domain_id = ?1 AND slug = ?2", TOPIC_SELECT),
        params![domain_id, slug],
        topic_from_row,
    )
    .optional()
    .map_err(|error| format!("读取领域主题失败：{error}"))
}

/// 按 `domain_id + slug` 唯一 upsert。`version` 不传时：新建为 1，更新为原版本 + 1。
pub(crate) fn upsert_domain_topic(
    conn: &Connection,
    input: &NewDomainTopic,
) -> Result<DomainTopic, String> {
    require_domain(conn, &input.domain_id)?;
    let slug = input.slug.trim();
    if slug.is_empty() {
        return Err("主题 slug 不能为空".to_string());
    }
    if slug.chars().count() > 160 {
        return Err("主题 slug 不能超过 160 个字符".to_string());
    }
    let title = input.title.trim();
    if title.is_empty() {
        return Err("主题标题不能为空".to_string());
    }
    let weight = input.weight.unwrap_or(1.0);
    if !weight.is_finite() || weight < 0.0 {
        return Err("主题权重必须是大于等于 0 的数".to_string());
    }
    if let Some(version) = input.version {
        if version < 1 {
            return Err("主题版本必须大于 0".to_string());
        }
    }
    let entity_ids = serde_json::to_string(&input.entity_ids)
        .map_err(|error| format!("序列化主题实体失败：{error}"))?;
    let book_ids = serde_json::to_string(&input.book_ids)
        .map_err(|error| format!("序列化主题书单失败：{error}"))?;
    let id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(new_id);
    let now = now_millis();
    conn.execute(
        "INSERT INTO domain_topics
            (id, domain_id, slug, title, summary, entity_ids_json, book_ids_json,
             weight, version, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)
         ON CONFLICT(domain_id, slug) DO UPDATE SET
            title = excluded.title,
            summary = excluded.summary,
            entity_ids_json = excluded.entity_ids_json,
            book_ids_json = excluded.book_ids_json,
            weight = excluded.weight,
            version = CASE WHEN ?11 IS NULL
                           THEN domain_topics.version + 1
                           ELSE excluded.version END,
            updated_at = excluded.updated_at",
        params![
            id,
            input.domain_id,
            slug,
            title,
            input.summary.trim(),
            entity_ids,
            book_ids,
            weight,
            input.version.unwrap_or(1),
            now,
            input.version
        ],
    )
    .map_err(|error| format!("写入领域主题失败：{error}"))?;
    get_domain_topic(conn, &input.domain_id, slug)?
        .ok_or_else(|| "写入领域主题后读取失败".to_string())
}

pub(crate) fn list_domain_topics(
    conn: &Connection,
    domain_id: &str,
) -> Result<Vec<DomainTopic>, String> {
    let mut statement = conn
        .prepare(&format!(
            "{} WHERE domain_id = ?1 ORDER BY weight DESC, title, slug",
            TOPIC_SELECT
        ))
        .map_err(|error| format!("准备读取领域主题失败：{error}"))?;
    let rows = statement
        .query_map(params![domain_id], topic_from_row)
        .map_err(|error| format!("读取领域主题失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取领域主题失败：{error}"))
}

/* ---------------------------------------------------------------- 领域页 */

fn valid_domain_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= DOMAIN_PATH_MAX
        && path.ends_with(".md")
        && !path.starts_with('/')
        && !path.contains('\\')
        && !path
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
}

fn page_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<DomainPage> {
    let source_book_ids: String = row.get(6)?;
    let entity_ids: String = row.get(7)?;
    Ok(DomainPage {
        id: row.get(0)?,
        domain_id: row.get(1)?,
        path: row.get(2)?,
        kind: row.get(3)?,
        topic_id: row.get(4)?,
        title: row.get(5)?,
        source_book_ids: serde_json::from_str(&source_book_ids).unwrap_or_default(),
        entity_ids: serde_json::from_str(&entity_ids).unwrap_or_default(),
        content: row.get(8)?,
        version: row.get(9)?,
        evidence_hash: row.get(10)?,
        compiled_at: row.get(11)?,
        stale: row.get::<_, i64>(12)? != 0,
        file_synced_at: row.get(13)?,
        updated_at: row.get(14)?,
    })
}

const PAGE_COLUMNS: &str = "id, domain_id, path, kind, topic_id, title,
        source_book_ids_json, entity_ids_json, content, version, evidence_hash,
        compiled_at, stale, file_synced_at, updated_at";

pub(crate) fn list_domain_pages(
    conn: &Connection,
    domain_id: &str,
) -> Result<Vec<DomainPage>, String> {
    let mut statement = conn
        .prepare(&format!(
            "SELECT {PAGE_COLUMNS} FROM visible_domain_pages WHERE domain_id = ?1 ORDER BY kind, path"
        ))
        .map_err(|error| format!("准备读取领域页失败：{error}"))?;
    let rows = statement
        .query_map(params![domain_id], page_from_row)
        .map_err(|error| format!("读取领域页失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取领域页失败：{error}"))
}

pub(crate) fn get_domain_page(
    conn: &Connection,
    domain_id: &str,
    path: &str,
) -> Result<Option<DomainPage>, String> {
    conn.query_row(
        &format!(
            "SELECT {PAGE_COLUMNS} FROM visible_domain_pages WHERE domain_id = ?1 AND path = ?2"
        ),
        params![domain_id, path.trim()],
        page_from_row,
    )
    .optional()
    .map_err(|error| format!("读取领域页失败：{error}"))
}

/// 按 `domain_id + path` upsert 页面；新页返回本模块生成的 id，更新保留原 id。
pub(crate) fn upsert_domain_page(
    conn: &Connection,
    input: &NewDomainPage,
) -> Result<DomainPage, String> {
    require_domain(conn, &input.domain_id)?;
    let path = input.path.trim();
    if !valid_domain_path(path) {
        return Err("领域页路径必须是相对 .md 路径".to_string());
    }
    if !PAGE_KINDS.contains(&input.kind.as_str()) {
        return Err(format!("未知领域页类型：{}", input.kind));
    }
    if input.version < 1 {
        return Err("领域页版本必须大于 0".to_string());
    }
    let source_book_ids = serde_json::to_string(&input.source_book_ids)
        .map_err(|error| format!("序列化页面来源书失败：{error}"))?;
    let entity_ids = serde_json::to_string(&input.entity_ids)
        .map_err(|error| format!("序列化页面实体失败：{error}"))?;
    let id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(new_id);
    let now = now_millis();
    conn.execute(
        "INSERT INTO domain_pages
            (id, domain_id, path, kind, topic_id, title, source_book_ids_json,
             entity_ids_json, content, version, evidence_hash, compiled_at, stale,
             file_synced_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, NULL, ?14)
         ON CONFLICT(domain_id, path) DO UPDATE SET
            kind = excluded.kind,
            topic_id = excluded.topic_id,
            title = excluded.title,
            source_book_ids_json = excluded.source_book_ids_json,
            entity_ids_json = excluded.entity_ids_json,
            content = excluded.content,
            version = excluded.version,
            evidence_hash = excluded.evidence_hash,
            compiled_at = excluded.compiled_at,
            stale = excluded.stale,
            updated_at = excluded.updated_at",
        params![
            id,
            input.domain_id,
            path,
            input.kind,
            input.topic_id,
            input.title,
            source_book_ids,
            entity_ids,
            input.content,
            input.version,
            input.evidence_hash,
            input.compiled_at,
            i64::from(input.stale),
            now
        ],
    )
    .map_err(|error| format!("写入领域页失败：{error}"))?;
    let stored = conn
        .query_row(
            &format!("SELECT {PAGE_COLUMNS} FROM domain_pages WHERE domain_id = ?1 AND path = ?2"),
            params![input.domain_id, path],
            page_from_row,
        )
        .map_err(|error| format!("写入领域页后读取失败：{error}"))?;
    if let Err(error) = crate::knowledge_search::index_domain_page(conn, &stored.id) {
        eprintln!("更新领域检索索引失败：{error}");
    }
    Ok(stored)
}

/// `path = None` 标全部页；返回受影响行数。
pub(crate) fn mark_domain_stale(
    conn: &Connection,
    domain_id: &str,
    path: Option<&str>,
) -> Result<usize, String> {
    let now = now_millis();
    let affected = match path {
        Some(path) => conn.execute(
            "UPDATE domain_pages SET stale = 1, updated_at = ?1
             WHERE domain_id = ?2 AND path = ?3",
            params![now, domain_id, path.trim()],
        ),
        None => conn.execute(
            "UPDATE domain_pages SET stale = 1, updated_at = ?1 WHERE domain_id = ?2",
            params![now, domain_id],
        ),
    }
    .map_err(|error| format!("标记领域页过期失败：{error}"))?;
    // stale 标记进入检索结果，索引需要跟着更新；失败不阻断调用方。
    let ids: Vec<String> = match path {
        Some(path) => conn
            .prepare("SELECT id FROM domain_pages WHERE domain_id = ?1 AND path = ?2")
            .and_then(|mut statement| {
                statement
                    .query_map(params![domain_id, path.trim()], |row| row.get(0))?
                    .collect()
            }),
        None => conn
            .prepare("SELECT id FROM domain_pages WHERE domain_id = ?1")
            .and_then(|mut statement| {
                statement
                    .query_map(params![domain_id], |row| row.get(0))?
                    .collect()
            }),
    }
    .unwrap_or_default();
    for id in ids {
        if let Err(error) = crate::knowledge_search::index_domain_page(conn, &id) {
            eprintln!("同步领域检索索引失败：{error}");
        }
    }
    Ok(affected)
}

/* ---------------------------------------------------------------- 领域任务 */

fn validate_job_state(status: &str, stage: &str, progress: f64) -> Result<(), String> {
    if !JOB_STATUSES.contains(&status) {
        return Err(format!("未知领域任务状态：{status}"));
    }
    if stage.trim().is_empty() {
        return Err("领域任务阶段不能为空".to_string());
    }
    if stage.chars().count() > 60 {
        return Err("领域任务阶段不能超过 60 个字符".to_string());
    }
    if !progress.is_finite() || !(0.0..=1.0).contains(&progress) {
        return Err("领域任务进度必须在 0 到 1 之间".to_string());
    }
    Ok(())
}

/// 与 `compile_jobs` 相同的 7 个状态，不新增 `completed_with_warnings`。
fn can_transition(from: &str, to: &str) -> bool {
    if from == to {
        return true;
    }
    match from {
        "estimated" => matches!(to, "queued" | "cancelled" | "failed"),
        "queued" => matches!(to, "running" | "paused" | "cancelled" | "failed"),
        "running" => matches!(to, "paused" | "completed" | "failed" | "cancelled"),
        "paused" => matches!(to, "running" | "cancelled" | "failed"),
        "failed" => matches!(to, "queued"),
        "completed" | "cancelled" => false,
        _ => false,
    }
}

fn job_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<DomainJob> {
    let warnings: String = row.get(9)?;
    let checkpoint: Option<String> = row.get(10)?;
    Ok(DomainJob {
        id: row.get(0)?,
        domain_id: row.get(1)?,
        status: row.get(2)?,
        stage: row.get(3)?,
        progress: row.get(4)?,
        cost_estimate: row.get(5)?,
        cost_actual: row.get(6)?,
        version: row.get(7)?,
        input_hash: row.get(8)?,
        warnings: serde_json::from_str(&warnings).unwrap_or_default(),
        checkpoint: checkpoint.and_then(|raw| serde_json::from_str(&raw).ok()),
        error: row.get(11)?,
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
    })
}

const JOB_SELECT: &str = "SELECT id, domain_id, status, stage, progress, cost_estimate,
        cost_actual, version, input_hash, warnings_json, checkpoint_json, error,
        created_at, updated_at
 FROM domain_jobs";

fn get_domain_job(conn: &Connection, id: &str) -> Result<Option<DomainJob>, String> {
    conn.query_row(
        &format!("{} WHERE id = ?1", JOB_SELECT),
        params![id],
        job_from_row,
    )
    .optional()
    .map_err(|error| format!("读取领域任务失败：{error}"))
}

pub(crate) fn create_domain_job(
    conn: &Connection,
    input: &NewDomainJob,
) -> Result<DomainJob, String> {
    validate_job_state(&input.status, &input.stage, 0.0)?;
    if !matches!(input.status.as_str(), "estimated" | "queued") {
        return Err("新领域任务只能以 estimated 或 queued 开始".to_string());
    }
    if input.version < 1 {
        return Err("领域任务版本必须大于 0".to_string());
    }
    require_domain(conn, &input.domain_id)?;
    let active: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM domain_jobs
             WHERE domain_id = ?1 AND status IN ('running', 'paused')",
            params![input.domain_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("读取领域任务失败：{error}"))?;
    if active > 0 {
        return Err("该领域已有任务在运行".to_string());
    }
    let id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(new_id);
    let now = now_millis();
    conn.execute(
        "INSERT INTO domain_jobs
            (id, domain_id, status, stage, progress, cost_estimate, cost_actual,
             version, input_hash, warnings_json, checkpoint_json, error,
             created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, 0, ?5, NULL, ?6, ?7, '[]', NULL, NULL, ?8, ?8)",
        params![
            id,
            input.domain_id,
            input.status,
            input.stage.trim(),
            input.cost_estimate,
            input.version,
            input.input_hash,
            now
        ],
    )
    .map_err(|error| format!("创建领域任务失败：{error}"))?;
    get_domain_job(conn, &id)?.ok_or_else(|| "创建领域任务后读取失败".to_string())
}

pub(crate) fn update_domain_job(
    conn: &Connection,
    id: &str,
    update: &DomainJobUpdate,
) -> Result<DomainJob, String> {
    validate_job_state(&update.status, &update.stage, update.progress)?;
    let current = get_domain_job(conn, id)?.ok_or_else(|| format!("领域任务不存在：{id}"))?;
    if !can_transition(&current.status, &update.status) {
        return Err(format!(
            "领域任务不能从 {} 变为 {}",
            current.status, update.status
        ));
    }
    let warnings = match &update.warnings {
        Some(items) => Some(
            serde_json::to_string(items).map_err(|error| format!("序列化任务警告失败：{error}"))?,
        ),
        None => None,
    };
    let checkpoint = match &update.checkpoint {
        Some(value) => {
            let raw = serde_json::to_string(value)
                .map_err(|error| format!("序列化任务检查点失败：{error}"))?;
            if raw.len() > CHECKPOINT_LIMIT {
                return Err("任务检查点过大".to_string());
            }
            Some(raw)
        }
        None => None,
    };
    conn.execute(
        "UPDATE domain_jobs
         SET status = ?1, stage = ?2, progress = ?3,
             cost_actual = COALESCE(?4, cost_actual),
             warnings_json = COALESCE(?5, warnings_json),
             checkpoint_json = COALESCE(?6, checkpoint_json),
             error = COALESCE(?7, error),
             updated_at = ?8
         WHERE id = ?9",
        params![
            update.status,
            update.stage.trim(),
            update.progress,
            update.cost_actual,
            warnings,
            checkpoint,
            update.error,
            now_millis(),
            id
        ],
    )
    .map_err(|error| format!("更新领域任务失败：{error}"))?;
    get_domain_job(conn, id)?.ok_or_else(|| "更新领域任务后读取失败".to_string())
}

pub(crate) fn list_domain_jobs(
    conn: &Connection,
    domain_id: &str,
) -> Result<Vec<DomainJob>, String> {
    let mut statement = conn
        .prepare(&format!(
            "{} WHERE domain_id = ?1 ORDER BY created_at DESC, id DESC",
            JOB_SELECT
        ))
        .map_err(|error| format!("准备读取领域任务失败：{error}"))?;
    let rows = statement
        .query_map(params![domain_id], job_from_row)
        .map_err(|error| format!("读取领域任务失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取领域任务失败：{error}"))
}

/* ------------------------------------------------------------ 编译快照与提交 */

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompileBook {
    pub id: String,
    pub title: String,
    pub role: String,
    pub weight: f64,
    /// 该书知识页的最大版本；未编译为空。
    pub wiki_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompileEntity {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub entity_type: String,
    pub book_ids: Vec<String>,
    pub importance: Option<f64>,
    /// `pin` / `exclude`；没有取舍时为空。
    pub mode: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompileRelation {
    pub from: String,
    pub to: String,
    #[serde(rename = "type")]
    pub relation_type: String,
    pub weight: f64,
}

/// 概念卡即综合证据：id 固定为 `entityId|bookId|card`，正文只取定义与要点。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompileEvidence {
    pub id: String,
    pub entity_id: String,
    pub book_id: String,
    pub definition: String,
    pub points: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompileDomain {
    pub id: String,
    pub name: String,
    pub description: String,
    pub rules: Value,
    pub pinned_entity_ids: Vec<String>,
    pub excluded_entity_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompileSnapshot {
    pub domain: CompileDomain,
    pub books: Vec<CompileBook>,
    pub entities: Vec<CompileEntity>,
    pub relations: Vec<CompileRelation>,
    pub previous_topics: Vec<DomainTopic>,
    pub evidence: Vec<CompileEvidence>,
}

fn parse_string_list(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw)
        .map(|rows| {
            rows.into_iter()
                .map(|item| item.trim().to_string())
                .filter(|item| !item.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

/// 只读快照：成员书、成员实体、领域内关系、上一版主题与概念卡证据。
/// 已合并实体不出现；exclude 仍返回并在 TS 侧统一裁决（排除优先于钉选）。
pub(crate) fn compile_snapshot(
    conn: &Connection,
    domain_id: &str,
) -> Result<CompileSnapshot, String> {
    let (name, description, rules_json, status): (String, String, String, String) = conn
        .query_row(
            "SELECT name, description, rules_json, status FROM domains WHERE id = ?1",
            params![domain_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| format!("读取领域失败：{error}"))?
        .ok_or_else(|| format!("领域不存在：{domain_id}"))?;
    if status != "active" {
        return Err("领域已归档，不能编译".to_string());
    }
    let rules: Value = serde_json::from_str(&rules_json).unwrap_or_else(|_| {
        let mut map = Map::new();
        map.insert("version".to_string(), Value::from(RULE_VERSION));
        Value::Object(map)
    });

    let books = {
        let mut statement = conn
            .prepare(
                "SELECT dbooks.book_id, b.title, dbooks.role, dbooks.weight,
                        (SELECT MAX(w.version) FROM wiki_pages w WHERE w.book_id = dbooks.book_id)
                 FROM domain_books dbooks
                 JOIN active_books b ON b.id = dbooks.book_id
                 WHERE dbooks.domain_id = ?1
                 ORDER BY dbooks.book_id",
            )
            .map_err(|error| format!("准备读取领域书单失败：{error}"))?;
        let rows = statement
            .query_map(params![domain_id], |row| {
                Ok(CompileBook {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    role: row.get(2)?,
                    weight: row.get(3)?,
                    wiki_version: row.get(4)?,
                })
            })
            .map_err(|error| format!("读取领域书单失败：{error}"))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("读取领域书单失败：{error}"))?
    };

    let mode_by_entity: std::collections::HashMap<String, String> =
        list_domain_concepts(conn, domain_id)?
            .into_iter()
            .map(|concept| (concept.entity_id, concept.mode))
            .collect();

    let mut book_ids_by_entity: std::collections::BTreeMap<String, Vec<String>> =
        std::collections::BTreeMap::new();
    let mut name_by_entity: std::collections::HashMap<String, (String, String)> =
        std::collections::HashMap::new();
    {
        let mut statement = conn
            .prepare(
                "SELECT e.id, e.canonical_name, e.type, s.book_id
                 FROM entities e
                 JOIN entity_sources s ON s.entity_id = e.id
                 WHERE e.merged_into IS NULL
                   AND s.book_id IN (SELECT book_id FROM domain_books WHERE domain_id = ?1)
                 ORDER BY e.id, s.book_id",
            )
            .map_err(|error| format!("准备读取领域实体失败：{error}"))?;
        let rows = statement
            .query_map(params![domain_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(|error| format!("读取领域实体失败：{error}"))?;
        for row in rows {
            let (id, name, entity_type, book_id) =
                row.map_err(|error| format!("读取领域实体失败：{error}"))?;
            name_by_entity.insert(id.clone(), (name, entity_type));
            book_ids_by_entity.entry(id).or_default().push(book_id);
        }
    }
    let member_ids: std::collections::HashSet<String> =
        book_ids_by_entity.keys().cloned().collect();
    let entities = book_ids_by_entity
        .into_iter()
        .map(|(id, book_ids)| {
            let (name, entity_type) = name_by_entity
                .remove(&id)
                .unwrap_or_else(|| (id.clone(), "concept".to_string()));
            CompileEntity {
                mode: mode_by_entity.get(&id).cloned(),
                id,
                name,
                entity_type,
                book_ids,
                importance: None,
            }
        })
        .collect::<Vec<_>>();

    let relations = {
        let mut statement = conn
            .prepare(
                "SELECT src_entity_id, dst_entity_id, type, weight
                 FROM relations
                 ORDER BY src_entity_id, dst_entity_id, type",
            )
            .map_err(|error| format!("准备读取领域关系失败：{error}"))?;
        let rows = statement
            .query_map([], |row| {
                Ok(CompileRelation {
                    from: row.get(0)?,
                    to: row.get(1)?,
                    relation_type: row.get(2)?,
                    weight: row.get(3)?,
                })
            })
            .map_err(|error| format!("读取领域关系失败：{error}"))?;
        let mut relations = Vec::new();
        for row in rows {
            let relation = row.map_err(|error| format!("读取领域关系失败：{error}"))?;
            if member_ids.contains(&relation.from) && member_ids.contains(&relation.to) {
                relations.push(relation);
            }
        }
        relations
    };

    let previous_topics = list_domain_topics(conn, domain_id)?;

    let evidence = {
        let mut statement = conn
            .prepare(
                "SELECT cc.entity_id, cc.book_id, cc.definition, cc.points_json
                 FROM concept_cards cc
                 WHERE cc.stale = 0
                   AND cc.book_id IN (SELECT book_id FROM domain_books WHERE domain_id = ?1)
                 ORDER BY cc.entity_id, cc.book_id, cc.updated_at DESC, cc.id",
            )
            .map_err(|error| format!("准备读取概念卡证据失败：{error}"))?;
        let rows = statement
            .query_map(params![domain_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(|error| format!("读取概念卡证据失败：{error}"))?;
        let mut seen = std::collections::HashSet::new();
        let mut evidence = Vec::new();
        for row in rows {
            let (entity_id, book_id, definition, points_json) =
                row.map_err(|error| format!("读取概念卡证据失败：{error}"))?;
            if !member_ids.contains(&entity_id)
                || !seen.insert((entity_id.clone(), book_id.clone()))
            {
                continue;
            }
            evidence.push(CompileEvidence {
                id: format!("{entity_id}|{book_id}|card"),
                entity_id,
                book_id,
                definition,
                points: parse_string_list(&points_json),
            });
        }
        evidence
    };

    Ok(CompileSnapshot {
        domain: CompileDomain {
            id: domain_id.to_string(),
            name,
            description,
            rules,
            pinned_entity_ids: mode_by_entity
                .iter()
                .filter(|(_, mode)| mode.as_str() == "pin")
                .map(|(id, _)| id.clone())
                .collect(),
            excluded_entity_ids: mode_by_entity
                .iter()
                .filter(|(_, mode)| mode.as_str() == "exclude")
                .map(|(id, _)| id.clone())
                .collect(),
        },
        books,
        entities,
        relations,
        previous_topics,
        evidence,
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompileTopicInput {
    pub slug: String,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub entity_ids: Vec<String>,
    #[serde(default)]
    pub book_ids: Vec<String>,
    #[serde(default)]
    pub weight: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompilePageInput {
    pub path: String,
    pub kind: String,
    #[serde(default)]
    pub topic_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub source_book_ids: Vec<String>,
    #[serde(default)]
    pub entity_ids: Vec<String>,
    #[serde(default)]
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompileCommitInput {
    pub domain_id: String,
    pub job_id: String,
    #[serde(default)]
    pub topics: Vec<CompileTopicInput>,
    #[serde(default)]
    pub pages: Vec<CompilePageInput>,
    #[serde(default)]
    pub warnings: Vec<Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompileCommitResult {
    pub topics: Vec<DomainTopic>,
    pub pages: Vec<DomainPage>,
    /// 本次未再产出的旧主题页（已随事务删除）。
    pub removed_pages: usize,
    pub job: DomainJob,
}

fn compile_page_kind_matches(path: &str, kind: &str) -> bool {
    if path == "index.md" {
        return kind == "index";
    }
    if path.starts_with("topics/") {
        return kind == "topic";
    }
    if path.starts_with("comparisons/") {
        return kind == "comparison";
    }
    kind == "open_questions"
}

/// 一次编译的结果在同一事务里落库：主题、页面、旧主题页清理与任务完成。
/// 页面版本按 domain_id + path 自增，调用方无需维护版本号。
pub(crate) fn commit_domain_compile(
    conn: &Connection,
    input: &CompileCommitInput,
) -> Result<CompileCommitResult, String> {
    if input.pages.is_empty() {
        return Err("没有可写入的领域页".to_string());
    }
    for page in &input.pages {
        if !compile_page_kind_matches(page.path.trim(), page.kind.as_str()) {
            return Err(format!(
                "领域页路径与类型不匹配：{} / {}",
                page.path, page.kind
            ));
        }
    }
    let domain = get_domain(conn, &input.domain_id)?
        .ok_or_else(|| format!("领域不存在：{}", input.domain_id))?;
    if domain.status != "active" {
        return Err("领域已归档，不能编译".to_string());
    }
    let job = get_domain_job(conn, &input.job_id)?
        .ok_or_else(|| format!("领域任务不存在：{}", input.job_id))?;
    if job.domain_id != input.domain_id {
        return Err("领域任务不属于该领域".to_string());
    }
    if job.status != "running" {
        return Err(format!("领域任务状态为 {}，不能提交编译结果", job.status));
    }

    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启领域编译事务失败：{error}"))?;
    let mut topics = Vec::new();
    for topic in &input.topics {
        topics.push(upsert_domain_topic(
            &tx,
            &NewDomainTopic {
                id: None,
                domain_id: input.domain_id.clone(),
                slug: topic.slug.clone(),
                title: topic.title.clone(),
                summary: topic.summary.clone(),
                entity_ids: topic.entity_ids.clone(),
                book_ids: topic.book_ids.clone(),
                weight: topic.weight,
                version: None,
            },
        )?);
    }

    let now = now_millis();
    let topic_by_slug: std::collections::HashMap<String, String> = topics
        .iter()
        .map(|topic| (topic.slug.clone(), topic.id.clone()))
        .collect();
    let mut pages = Vec::new();
    for page in &input.pages {
        // 编译结果按 slug 引用主题；这里解析成 domain_topics.id 再写入外键。
        let topic_id = match page
            .topic_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            None => None,
            Some(value) => Some(
                topic_by_slug
                    .get(value)
                    .cloned()
                    .or_else(|| {
                        topics
                            .iter()
                            .find(|topic| topic.id == value)
                            .map(|topic| topic.id.clone())
                    })
                    .ok_or_else(|| format!("领域页引用了不存在的主题：{value}"))?,
            ),
        };
        let current: Option<i64> = tx
            .query_row(
                "SELECT version FROM domain_pages WHERE domain_id = ?1 AND path = ?2",
                params![input.domain_id, page.path.trim()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("读取领域页版本失败：{error}"))?;
        pages.push(upsert_domain_page(
            &tx,
            &NewDomainPage {
                id: None,
                domain_id: input.domain_id.clone(),
                path: page.path.clone(),
                kind: page.kind.clone(),
                topic_id,
                title: page.title.clone(),
                source_book_ids: page.source_book_ids.clone(),
                entity_ids: page.entity_ids.clone(),
                content: page.content.clone(),
                version: current.unwrap_or(0) + 1,
                evidence_hash: None,
                compiled_at: Some(now),
                stale: false,
            },
        )?);
    }

    let keep: std::collections::HashSet<String> = input
        .pages
        .iter()
        .filter(|page| page.kind == "topic")
        .map(|page| page.path.trim().to_string())
        .collect();
    let old_topic_pages = {
        let mut statement = tx
            .prepare("SELECT id, path FROM domain_pages WHERE domain_id = ?1 AND kind = 'topic'")
            .map_err(|error| format!("准备读取旧主题页失败：{error}"))?;
        let rows = statement
            .query_map(params![input.domain_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| format!("读取旧主题页失败：{error}"))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("读取旧主题页失败：{error}"))?
    };
    let mut removed_pages = 0;
    for (id, path) in old_topic_pages {
        if keep.contains(path.trim()) {
            continue;
        }
        tx.execute("DELETE FROM domain_pages WHERE id = ?1", params![id])
            .map_err(|error| format!("删除旧主题页失败：{error}"))?;
        tx.execute("DELETE FROM domain_fts WHERE page_id = ?1", params![id])
            .map_err(|error| format!("删除旧主题页索引失败：{error}"))?;
        removed_pages += 1;
    }

    let job = update_domain_job(
        &tx,
        &input.job_id,
        &DomainJobUpdate {
            status: "completed".to_string(),
            stage: "完成".to_string(),
            progress: 1.0,
            cost_actual: None,
            warnings: Some(input.warnings.clone()),
            checkpoint: None,
            error: Some(String::new()),
        },
    )?;
    tx.commit()
        .map_err(|error| format!("提交领域编译事务失败：{error}"))?;

    // 事务内的 upsert 无法再开子事务，索引在提交后统一重建；失败不阻断编译结果。
    for page in &pages {
        if let Err(error) = crate::knowledge_search::index_domain_page(conn, &page.id) {
            eprintln!("重建领域检索索引失败：{error}");
        }
    }

    Ok(CompileCommitResult {
        topics,
        pages,
        removed_pages,
        job,
    })
}

/* ---------------------------------------------------------------- 测试 */

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use serde_json::json;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        // 迁移 75/76 的级联依赖外键；内存库不经过 db::open，需要显式打开。
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        db::migrate(&conn).unwrap();
        conn
    }

    fn seed_book(conn: &Connection, id: &str) {
        conn.execute(
            "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
             VALUES (?1, ?2, 'epub', ?3, ?4, 1)",
            params![
                id,
                format!("书 {id}"),
                format!("hash-{id}"),
                format!("{id}.epub")
            ],
        )
        .unwrap();
    }

    fn seed_entity(conn: &Connection, id: &str, name: &str, merged_into: Option<&str>) {
        conn.execute(
            "INSERT INTO entities
                (id, canonical_name, type, aliases_json, merged_into, created_at, updated_at)
             VALUES (?1, ?2, 'concept', '[]', ?3, 1, 1)",
            params![id, name, merged_into],
        )
        .unwrap();
    }

    fn new_domain(name: &str) -> NewDomain {
        NewDomain {
            name: name.to_string(),
            description: String::new(),
            rules: Value::Null,
            created_by: String::new(),
        }
    }

    fn page_input(domain_id: &str, path: &str) -> NewDomainPage {
        NewDomainPage {
            id: None,
            domain_id: domain_id.to_string(),
            path: path.to_string(),
            kind: "index".to_string(),
            topic_id: None,
            title: Some("概览".to_string()),
            source_book_ids: Vec::new(),
            entity_ids: Vec::new(),
            content: "正文".to_string(),
            version: 1,
            evidence_hash: None,
            compiled_at: Some(1),
            stale: false,
        }
    }

    #[test]
    fn creates_and_lists_domains_with_counts() {
        let conn = memory_db();
        let domain = create_domain(&conn, &new_domain("机器学习")).unwrap();
        assert_eq!(domain.status, "active");
        assert_eq!(domain.created_by, "user");
        assert_eq!(domain.rules_version, 1);
        assert_eq!(domain.rules["version"], json!(1));
        assert_eq!(domain.book_count, 0);

        seed_book(&conn, "b1");
        add_domain_book(&conn, &domain.id, "b1", "core", 1.5).unwrap();
        let listed = list_domains(&conn, false).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].book_count, 1);
        assert_eq!(listed[0].core_book_count, 1);
        assert_eq!(listed[0].rules_version, 1);
        assert!(get_domain(&conn, &domain.id).unwrap().is_some());
    }

    #[test]
    fn rejects_duplicate_name_case_insensitively_with_candidates() {
        let conn = memory_db();
        create_domain(&conn, &new_domain("Machine Learning")).unwrap();
        let error = create_domain(&conn, &new_domain("machine learning")).unwrap_err();
        assert!(error.contains("已存在"), "{error}");
        assert!(error.contains("候选"), "{error}");
        assert!(error.contains("Machine Learning"), "{error}");
        assert_eq!(list_domains(&conn, true).unwrap().len(), 1);
    }

    #[test]
    fn rejects_invalid_rules_and_preserves_unknown_fields() {
        let conn = memory_db();
        let mut input = new_domain("规则");
        input.rules = json!({"version": 2});
        let error = create_domain(&conn, &input).unwrap_err();
        assert!(error.contains("version 必须为 1"), "{error}");

        input.rules = json!({"version": 1, "topics": {"max": 30}});
        assert!(create_domain(&conn, &input)
            .unwrap_err()
            .contains("topics.max"));
        input.rules = json!({"version": 1, "topics": {"minEntities": 9}});
        assert!(create_domain(&conn, &input)
            .unwrap_err()
            .contains("topics.minEntities"));
        input.rules = json!({"version": 1, "topics": {"preferRelationTypes": ["前置", "支持"]}});
        let error = create_domain(&conn, &input).unwrap_err();
        assert!(error.contains("topics.preferRelationTypes"), "{error}");
        assert!(error.contains("支持"), "{error}");
        input.rules = json!({"version": 1, "scope": {"languages": ["xx"]}});
        assert!(create_domain(&conn, &input)
            .unwrap_err()
            .contains("scope.languages"));

        input.name = "合法规则".to_string();
        input.rules = json!({
            "version": 1,
            "topics": {"max": 12, "minEntities": 3,
                       "preferRelationTypes": ["前置", "包含"]},
            "scope": {"languages": ["zh", "en"], "includeKeywords": ["泛化"]},
            "custom": {"future": true}
        });
        let domain = create_domain(&conn, &input).unwrap();
        assert_eq!(domain.rules["custom"]["future"], json!(true));
        assert_eq!(domain.rules["topics"]["max"], json!(12));
    }

    #[test]
    fn rule_change_bumps_version_and_marks_pages_stale() {
        let conn = memory_db();
        let domain = create_domain(&conn, &new_domain("规则变更")).unwrap();
        upsert_domain_page(&conn, &page_input(&domain.id, "index.md")).unwrap();
        assert_eq!(
            get_domain_page(&conn, &domain.id, "index.md")
                .unwrap()
                .unwrap()
                .stale,
            false
        );

        let updated = update_domain_rules(
            &conn,
            &domain.id,
            &json!({"version": 1, "topics": {"max": 8}}),
        )
        .unwrap();
        assert_eq!(updated.rules_version, 2);
        assert_eq!(updated.page_count, 1);
        assert_eq!(updated.stale_page_count, 1);
        assert!(
            get_domain_page(&conn, &domain.id, "index.md")
                .unwrap()
                .unwrap()
                .stale
        );

        // 规则没变时不重复升版本、不重复标脏。
        let same = update_domain_rules(&conn, &domain.id, &json!({"topics": {"max": 8}})).unwrap();
        assert_eq!(same.rules_version, 2);
    }

    #[test]
    fn archived_domains_hide_from_default_list_and_can_be_restored() {
        let conn = memory_db();
        let domain = create_domain(&conn, &new_domain("归档领域")).unwrap();
        archive_domain(&conn, &domain.id, true).unwrap();
        assert!(list_domains(&conn, false).unwrap().is_empty());
        assert_eq!(list_domains(&conn, true).unwrap().len(), 1);
        archive_domain(&conn, &domain.id, false).unwrap();
        assert_eq!(list_domains(&conn, false).unwrap().len(), 1);
        delete_domain(&conn, &domain.id).unwrap();
        assert!(list_domains(&conn, true).unwrap().is_empty());
    }

    #[test]
    fn removing_book_marks_domain_pages_stale_via_trigger() {
        let conn = memory_db();
        seed_book(&conn, "b1");
        let domain = create_domain(&conn, &new_domain("删书")).unwrap();
        upsert_domain_page(&conn, &page_input(&domain.id, "index.md")).unwrap();
        add_domain_book(&conn, &domain.id, "b1", "core", 1.0).unwrap();
        // 重置 stale，只验证触发器本身。
        conn.execute(
            "UPDATE domain_pages SET stale = 0 WHERE domain_id = ?1",
            params![domain.id],
        )
        .unwrap();

        conn.execute(
            "DELETE FROM domain_books WHERE domain_id = ?1 AND book_id = 'b1'",
            params![domain.id],
        )
        .unwrap();
        let page = get_domain_page(&conn, &domain.id, "index.md")
            .unwrap()
            .unwrap();
        assert!(page.stale, "删书后领域页必须被触发器标 stale");

        // 再通过函数走一遍：加书 → 删书。
        add_domain_book(&conn, &domain.id, "b1", "core", 1.0).unwrap();
        conn.execute(
            "UPDATE domain_pages SET stale = 0 WHERE domain_id = ?1",
            params![domain.id],
        )
        .unwrap();
        assert_eq!(remove_domain_book(&conn, &domain.id, "b1").unwrap(), 1);
        assert!(
            get_domain_page(&conn, &domain.id, "index.md")
                .unwrap()
                .unwrap()
                .stale
        );
    }

    #[test]
    fn pin_and_exclude_upsert_and_follow_merged_entities() {
        let conn = memory_db();
        seed_entity(&conn, "concept:a", "泛化", None);
        seed_entity(&conn, "concept:b", "过拟合", None);
        seed_entity(&conn, "concept:old", "旧实体", Some("concept:a"));
        let domain = create_domain(&conn, &new_domain("取舍")).unwrap();

        set_domain_concept(&conn, &domain.id, "concept:a", "pin", Some("必选")).unwrap();
        let pinned = list_domain_concepts(&conn, &domain.id).unwrap();
        assert_eq!(pinned.len(), 1);
        assert_eq!(pinned[0].mode, "pin");
        assert_eq!(pinned[0].note.as_deref(), Some("必选"));

        // 同一实体 upsert 成 exclude，note 被覆盖。
        set_domain_concept(&conn, &domain.id, "concept:a", "exclude", None).unwrap();
        let excluded = list_domain_concepts(&conn, &domain.id).unwrap();
        assert_eq!(excluded.len(), 1);
        assert_eq!(excluded[0].mode, "exclude");
        assert_eq!(excluded[0].note, None);

        // 已合并实体拒绝写回，并提示目标。
        let error = set_domain_concept(&conn, &domain.id, "concept:old", "pin", None).unwrap_err();
        assert!(error.contains("已合并到"), "{error}");
        assert!(error.contains("concept:a"), "{error}");

        // 直接把旧实体写进表，读取时沿 merged_into 归一；exclude 优先。
        conn.execute(
            "INSERT INTO domain_concepts (domain_id, entity_id, mode, note, created_by, created_at)
             VALUES (?1, 'concept:old', 'pin', NULL, 'user', 1)",
            params![domain.id],
        )
        .unwrap();
        let resolved = list_domain_concepts(&conn, &domain.id).unwrap();
        assert_eq!(resolved.len(), 1);
        assert_eq!(resolved[0].entity_id, "concept:a");
        assert_eq!(resolved[0].mode, "exclude");

        set_domain_concept(&conn, &domain.id, "concept:b", "pin", None).unwrap();
        assert_eq!(
            remove_domain_concept(&conn, &domain.id, "concept:b").unwrap(),
            1
        );
        assert_eq!(list_domain_concepts(&conn, &domain.id).unwrap().len(), 1);
    }

    #[test]
    fn topic_slug_is_unique_per_domain() {
        let conn = memory_db();
        let domain = create_domain(&conn, &new_domain("主题")).unwrap();
        let first = upsert_domain_topic(
            &conn,
            &NewDomainTopic {
                id: Some("t1".to_string()),
                domain_id: domain.id.clone(),
                slug: "generalization".to_string(),
                title: "泛化".to_string(),
                summary: String::new(),
                entity_ids: vec!["concept:a".to_string()],
                book_ids: vec!["b1".to_string()],
                weight: Some(1.0),
                version: None,
            },
        )
        .unwrap();
        assert_eq!(first.version, 1);

        let second = upsert_domain_topic(
            &conn,
            &NewDomainTopic {
                id: Some("t2".to_string()),
                domain_id: domain.id.clone(),
                slug: " generalization ".to_string(),
                title: "泛化（改）".to_string(),
                summary: "更新".to_string(),
                entity_ids: vec!["concept:b".to_string()],
                book_ids: Vec::new(),
                weight: Some(2.0),
                version: None,
            },
        )
        .unwrap();
        // 冲突时保留原 id，版本 +1。
        assert_eq!(second.id, "t1");
        assert_eq!(second.title, "泛化（改）");
        assert_eq!(second.version, 2);
        assert_eq!(second.weight, 2.0);
        let topics = list_domain_topics(&conn, &domain.id).unwrap();
        assert_eq!(topics.len(), 1);
    }

    #[test]
    fn domain_job_state_machine_and_listing() {
        let conn = memory_db();
        let domain = create_domain(&conn, &new_domain("任务")).unwrap();
        let job = create_domain_job(
            &conn,
            &NewDomainJob {
                id: Some("j1".to_string()),
                domain_id: domain.id.clone(),
                status: "estimated".to_string(),
                stage: "estimate".to_string(),
                cost_estimate: Some(0.5),
                version: 1,
                input_hash: Some("hash".to_string()),
            },
        )
        .unwrap();
        assert_eq!(job.status, "estimated");

        let queued = update_domain_job(
            &conn,
            "j1",
            &DomainJobUpdate {
                status: "queued".to_string(),
                stage: "estimate".to_string(),
                progress: 0.0,
                cost_actual: None,
                warnings: None,
                checkpoint: None,
                error: None,
            },
        )
        .unwrap();
        assert_eq!(queued.status, "queued");

        let running = update_domain_job(
            &conn,
            "j1",
            &DomainJobUpdate {
                status: "running".to_string(),
                stage: "plan_topics".to_string(),
                progress: 0.3,
                cost_actual: None,
                warnings: Some(vec![json!({"code": "low_evidence"})]),
                checkpoint: Some(json!({"step": 2})),
                error: None,
            },
        )
        .unwrap();
        assert_eq!(running.progress, 0.3);
        assert_eq!(running.warnings.len(), 1);
        assert_eq!(running.checkpoint.as_ref().unwrap()["step"], json!(2));

        let completed = update_domain_job(
            &conn,
            "j1",
            &DomainJobUpdate {
                status: "completed".to_string(),
                stage: "done".to_string(),
                progress: 1.0,
                cost_actual: Some(0.4),
                warnings: None,
                checkpoint: None,
                error: None,
            },
        )
        .unwrap();
        assert_eq!(completed.status, "completed");
        assert_eq!(completed.warnings.len(), 1, "未传 warnings 时保留原值");

        // completed 是终态，不能回到 running。
        let error = update_domain_job(
            &conn,
            "j1",
            &DomainJobUpdate {
                status: "running".to_string(),
                stage: "plan_topics".to_string(),
                progress: 0.5,
                cost_actual: None,
                warnings: None,
                checkpoint: None,
                error: None,
            },
        )
        .unwrap_err();
        assert!(error.contains("不能从"), "{error}");

        // 同一领域已有 running 时不允许新建。
        create_domain_job(
            &conn,
            &NewDomainJob {
                id: Some("j2".to_string()),
                domain_id: domain.id.clone(),
                status: "queued".to_string(),
                stage: "estimate".to_string(),
                cost_estimate: None,
                version: 2,
                input_hash: None,
            },
        )
        .unwrap();
        update_domain_job(
            &conn,
            "j2",
            &DomainJobUpdate {
                status: "running".to_string(),
                stage: "plan_topics".to_string(),
                progress: 0.1,
                cost_actual: None,
                warnings: None,
                checkpoint: None,
                error: None,
            },
        )
        .unwrap();
        let error = create_domain_job(
            &conn,
            &NewDomainJob {
                id: Some("j3".to_string()),
                domain_id: domain.id.clone(),
                status: "queued".to_string(),
                stage: "estimate".to_string(),
                cost_estimate: None,
                version: 3,
                input_hash: None,
            },
        )
        .unwrap_err();
        assert!(error.contains("已有任务在运行"), "{error}");
        assert_eq!(list_domain_jobs(&conn, &domain.id).unwrap().len(), 2);
    }

    #[test]
    fn upserts_domain_pages_by_path_and_marks_stale() {
        let conn = memory_db();
        let domain = create_domain(&conn, &new_domain("页面")).unwrap();
        let first = upsert_domain_page(&conn, &page_input(&domain.id, "index.md")).unwrap();
        assert_eq!(first.version, 1);
        assert!(!first.stale);

        let mut update = page_input(&domain.id, "index.md");
        update.content = "新正文".to_string();
        update.version = 2;
        update.id = Some("ignored".to_string());
        let second = upsert_domain_page(&conn, &update).unwrap();
        assert_eq!(second.id, first.id, "按路径 upsert 保留原 id");
        assert_eq!(second.content, "新正文");
        assert_eq!(list_domain_pages(&conn, &domain.id).unwrap().len(), 1);

        assert!(upsert_domain_page(&conn, &page_input(&domain.id, "../evil.md")).is_err());
        let mut bad_kind = page_input(&domain.id, "a.md");
        bad_kind.kind = "unknown".to_string();
        assert!(upsert_domain_page(&conn, &bad_kind).is_err());

        assert_eq!(
            mark_domain_stale(&conn, &domain.id, Some("index.md")).unwrap(),
            1
        );
        assert!(
            get_domain_page(&conn, &domain.id, "index.md")
                .unwrap()
                .unwrap()
                .stale
        );
    }

    fn seed_source(conn: &Connection, entity_id: &str, book_id: &str) {
        conn.execute(
            "INSERT OR IGNORE INTO entity_sources (entity_id, book_id) VALUES (?1, ?2)",
            params![entity_id, book_id],
        )
        .unwrap();
    }

    fn seed_relation(conn: &Connection, id: &str, from: &str, to: &str, weight: f64) {
        conn.execute(
            "INSERT INTO relations
                (id, src_entity_id, dst_entity_id, type, weight, provenance_json,
                 version, created_at)
             VALUES (?1, ?2, ?3, '前置', ?4, '[\"cfi-1\"]', 1, 1)",
            params![id, from, to, weight],
        )
        .unwrap();
    }

    fn seed_card(
        conn: &Connection,
        id: &str,
        entity_id: &str,
        book_id: &str,
        definition: &str,
        stale: bool,
        version: i64,
        updated_at: i64,
    ) {
        conn.execute(
            "INSERT INTO concept_cards
                (id, entity_id, book_id, definition, points_json, source_cfis_json,
                 version, stale, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, '[\"要点一\",\"要点二\"]', '[\"cfi-1\"]', ?5, ?6, 1, ?7)",
            params![
                id,
                entity_id,
                book_id,
                definition,
                version,
                if stale { 1i64 } else { 0i64 },
                updated_at
            ],
        )
        .unwrap();
    }

    fn running_job(conn: &Connection, domain_id: &str) -> String {
        create_domain_job(
            conn,
            &NewDomainJob {
                id: None,
                domain_id: domain_id.to_string(),
                status: "queued".to_string(),
                stage: "排队".to_string(),
                cost_estimate: None,
                version: 1,
                input_hash: None,
            },
        )
        .unwrap();
        let job = list_domain_jobs(conn, domain_id).unwrap().remove(0);
        update_domain_job(
            conn,
            &job.id,
            &DomainJobUpdate {
                status: "running".to_string(),
                stage: "综合主题".to_string(),
                progress: 0.2,
                cost_actual: None,
                warnings: None,
                checkpoint: None,
                error: None,
            },
        )
        .unwrap();
        job.id
    }

    #[test]
    fn compile_snapshot_scopes_books_entities_relations_and_evidence() {
        let conn = memory_db();
        seed_book(&conn, "b1");
        seed_book(&conn, "b2");
        seed_book(&conn, "b3");
        conn.execute(
            "INSERT INTO wiki_pages (id, book_id, path, version, updated_at)
             VALUES ('w1', 'b1', 'index.md', 3, 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO wiki_pages (id, book_id, path, version, updated_at)
             VALUES ('w2', 'b1', 'c/1.md', 5, 1)",
            [],
        )
        .unwrap();
        seed_entity(&conn, "concept:a", "泛化", None);
        seed_entity(&conn, "concept:b", "过拟合", None);
        seed_entity(&conn, "concept:old", "旧实体", Some("concept:a"));
        seed_entity(&conn, "concept:out", "范围外", None);
        seed_source(&conn, "concept:a", "b1");
        seed_source(&conn, "concept:a", "b2");
        seed_source(&conn, "concept:b", "b1");
        seed_source(&conn, "concept:old", "b1");
        seed_source(&conn, "concept:out", "b3");
        seed_relation(&conn, "r1", "concept:a", "concept:b", 0.8);
        seed_relation(&conn, "r2", "concept:a", "concept:out", 0.5);
        seed_card(&conn, "c-old", "concept:a", "b1", "旧定义", false, 1, 1);
        seed_card(&conn, "c-new", "concept:a", "b1", "新定义", false, 2, 9);
        seed_card(&conn, "c-stale", "concept:b", "b1", "过期定义", true, 1, 5);
        seed_card(
            &conn,
            "c-out",
            "concept:out",
            "b3",
            "范围外定义",
            false,
            1,
            1,
        );

        let domain = create_domain(&conn, &new_domain("机器学习")).unwrap();
        add_domain_book(&conn, &domain.id, "b1", "core", 1.5).unwrap();
        add_domain_book(&conn, &domain.id, "b2", "adjacent", 0.5).unwrap();
        set_domain_concept(&conn, &domain.id, "concept:b", "exclude", None).unwrap();
        set_domain_concept(&conn, &domain.id, "concept:a", "pin", None).unwrap();
        upsert_domain_topic(
            &conn,
            &NewDomainTopic {
                id: None,
                domain_id: domain.id.clone(),
                slug: "generalization".to_string(),
                title: "泛化".to_string(),
                summary: String::new(),
                entity_ids: vec!["concept:a".to_string()],
                book_ids: vec!["b1".to_string()],
                weight: Some(1.0),
                version: None,
            },
        )
        .unwrap();

        let snapshot = compile_snapshot(&conn, &domain.id).unwrap();
        assert_eq!(snapshot.domain.name, "机器学习");
        assert_eq!(snapshot.books.len(), 2);
        assert_eq!(snapshot.books[0].id, "b1");
        assert_eq!(snapshot.books[0].role, "core");
        assert_eq!(snapshot.books[0].wiki_version, Some(5));
        assert_eq!(snapshot.books[1].role, "adjacent");

        // 已合并与范围外实体都不出现；a 覆盖两本成员书。
        assert_eq!(snapshot.entities.len(), 2);
        let a = snapshot
            .entities
            .iter()
            .find(|entity| entity.id == "concept:a")
            .unwrap();
        assert_eq!(a.book_ids, vec!["b1".to_string(), "b2".to_string()]);
        assert_eq!(a.mode.as_deref(), Some("pin"));
        let b = snapshot
            .entities
            .iter()
            .find(|entity| entity.id == "concept:b")
            .unwrap();
        assert_eq!(b.mode.as_deref(), Some("exclude"));
        assert_eq!(
            snapshot.domain.pinned_entity_ids,
            vec!["concept:a".to_string()]
        );
        assert_eq!(
            snapshot.domain.excluded_entity_ids,
            vec!["concept:b".to_string()]
        );

        // 关系两端都必须在成员实体内。
        assert_eq!(snapshot.relations.len(), 1);
        assert_eq!(snapshot.relations[0].from, "concept:a");

        // 每个实体+书只取最新一张非过期卡；范围外卡不出现。
        assert_eq!(snapshot.evidence.len(), 1);
        assert_eq!(snapshot.evidence[0].id, "concept:a|b1|card");
        assert_eq!(snapshot.evidence[0].definition, "新定义");
        assert_eq!(snapshot.evidence[0].points.len(), 2);

        assert_eq!(snapshot.previous_topics.len(), 1);
        assert_eq!(snapshot.previous_topics[0].slug, "generalization");

        archive_domain(&conn, &domain.id, true).unwrap();
        assert!(compile_snapshot(&conn, &domain.id)
            .unwrap_err()
            .contains("已归档"));
    }

    #[test]
    fn compile_commit_writes_topics_pages_and_finishes_job() {
        let conn = memory_db();
        let domain = create_domain(&conn, &new_domain("编译")).unwrap();
        upsert_domain_page(
            &conn,
            &NewDomainPage {
                id: None,
                domain_id: domain.id.clone(),
                path: "topics/old-topic.md".to_string(),
                kind: "topic".to_string(),
                topic_id: None,
                title: Some("旧主题".to_string()),
                source_book_ids: Vec::new(),
                entity_ids: Vec::new(),
                content: "旧正文".to_string(),
                version: 1,
                evidence_hash: None,
                compiled_at: Some(1),
                stale: false,
            },
        )
        .unwrap();
        let job_id = running_job(&conn, &domain.id);

        let result = commit_domain_compile(
            &conn,
            &CompileCommitInput {
                domain_id: domain.id.clone(),
                job_id: job_id.clone(),
                topics: vec![CompileTopicInput {
                    slug: "generalization".to_string(),
                    title: "泛化".to_string(),
                    summary: "跨书结论".to_string(),
                    entity_ids: vec!["concept:a".to_string()],
                    book_ids: vec!["b1".to_string()],
                    weight: Some(2.0),
                }],
                pages: vec![
                    CompilePageInput {
                        path: "index.md".to_string(),
                        kind: "index".to_string(),
                        topic_id: None,
                        title: Some("概览".to_string()),
                        source_book_ids: vec!["b1".to_string()],
                        entity_ids: Vec::new(),
                        content: "# 概览".to_string(),
                    },
                    CompilePageInput {
                        path: "topics/generalization.md".to_string(),
                        kind: "topic".to_string(),
                        topic_id: Some("generalization".to_string()),
                        title: Some("泛化".to_string()),
                        source_book_ids: vec!["b1".to_string()],
                        entity_ids: vec!["concept:a".to_string()],
                        content: "# 泛化".to_string(),
                    },
                ],
                warnings: vec![json!({"code": "topic_without_evidence"})],
            },
        )
        .unwrap();

        assert_eq!(result.topics.len(), 1);
        assert_eq!(result.topics[0].version, 1);
        assert_eq!(result.topics[0].summary, "跨书结论");
        assert_eq!(result.pages.len(), 2);
        assert_eq!(result.removed_pages, 1, "旧主题页被清理");
        assert_eq!(result.job.status, "completed");
        assert_eq!(result.job.warnings.len(), 1);
        assert!(list_domain_pages(&conn, &domain.id)
            .unwrap()
            .iter()
            .all(|page| page.path != "topics/old-topic.md"));

        // 第二次提交版本自增，且不会重复插入主题。
        let job_id = {
            let job = list_domain_jobs(&conn, &domain.id).unwrap().remove(0);
            assert_eq!(job.status, "completed");
            running_job(&conn, &domain.id)
        };
        let second = commit_domain_compile(
            &conn,
            &CompileCommitInput {
                domain_id: domain.id.clone(),
                job_id,
                topics: vec![CompileTopicInput {
                    slug: "generalization".to_string(),
                    title: "泛化（改）".to_string(),
                    summary: String::new(),
                    entity_ids: vec!["concept:a".to_string()],
                    book_ids: vec!["b1".to_string()],
                    weight: None,
                }],
                pages: vec![CompilePageInput {
                    path: "index.md".to_string(),
                    kind: "index".to_string(),
                    topic_id: None,
                    title: Some("概览".to_string()),
                    source_book_ids: Vec::new(),
                    entity_ids: Vec::new(),
                    content: "# 概览 v2".to_string(),
                }],
                warnings: Vec::new(),
            },
        )
        .unwrap();
        assert_eq!(second.topics[0].version, 2);
        assert_eq!(list_domain_topics(&conn, &domain.id).unwrap().len(), 1);
        let index = get_domain_page(&conn, &domain.id, "index.md")
            .unwrap()
            .unwrap();
        assert_eq!(index.version, 2);
        assert_eq!(second.removed_pages, 1, "未提交的主题页全部清理");
    }

    #[test]
    fn compile_commit_rejects_bad_paths_and_non_running_jobs() {
        let conn = memory_db();
        let domain = create_domain(&conn, &new_domain("校验")).unwrap();
        let job_id = running_job(&conn, &domain.id);
        let error = commit_domain_compile(
            &conn,
            &CompileCommitInput {
                domain_id: domain.id.clone(),
                job_id: job_id.clone(),
                topics: Vec::new(),
                pages: vec![CompilePageInput {
                    path: "topics/x.md".to_string(),
                    kind: "index".to_string(),
                    topic_id: None,
                    title: None,
                    source_book_ids: Vec::new(),
                    entity_ids: Vec::new(),
                    content: "x".to_string(),
                }],
                warnings: Vec::new(),
            },
        )
        .unwrap_err();
        assert!(error.contains("路径与类型不匹配"), "{error}");
        assert!(list_domain_pages(&conn, &domain.id).unwrap().is_empty());

        // 完成后的任务不能再接收提交。
        commit_domain_compile(
            &conn,
            &CompileCommitInput {
                domain_id: domain.id.clone(),
                job_id: job_id.clone(),
                topics: Vec::new(),
                pages: vec![CompilePageInput {
                    path: "index.md".to_string(),
                    kind: "index".to_string(),
                    topic_id: None,
                    title: None,
                    source_book_ids: Vec::new(),
                    entity_ids: Vec::new(),
                    content: "# 概览".to_string(),
                }],
                warnings: Vec::new(),
            },
        )
        .unwrap();
        let error = commit_domain_compile(
            &conn,
            &CompileCommitInput {
                domain_id: domain.id.clone(),
                job_id,
                topics: Vec::new(),
                pages: vec![CompilePageInput {
                    path: "index.md".to_string(),
                    kind: "index".to_string(),
                    topic_id: None,
                    title: None,
                    source_book_ids: Vec::new(),
                    entity_ids: Vec::new(),
                    content: "# 概览 v2".to_string(),
                }],
                warnings: Vec::new(),
            },
        )
        .unwrap_err();
        assert!(error.contains("不能提交编译结果"), "{error}");
    }
}

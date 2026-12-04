//! 领域包导出/导入：领域对象、页、规则与来源书单。
//!
//! 领域包只引用来源书的 `file_hash`，不打包书正文；页内容按原样导出，
//! 每页随包携带 `sha256`，导入时先校验哈希再落库。导入只新建领域副本，
//! 缺书时跳过书单绑定并给出警告，绝不伪造 `books` 行。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

const PACK_FORMAT: &str = "glossa.knowledge-pack";
const PACK_FORMAT_VERSION: i64 = 1;
const MODE_ERROR: &str = "error";
const MODE_RENAME: &str = "rename";
const PAGE_KINDS: [&str; 4] = ["index", "topic", "comparison", "open_questions"];
const CONCEPT_MODES: [&str; 2] = ["pin", "exclude"];
const BOOK_ROLES: [&str; 2] = ["core", "adjacent"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DomainPack {
    /// 固定为 `glossa.knowledge-pack`；导入时若存在则校验。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    pub format_version: i64,
    pub exported_at: i64,
    pub domain: PackDomain,
    #[serde(default)]
    pub books: Vec<PackBook>,
    #[serde(default)]
    pub concepts: Vec<PackConcept>,
    #[serde(default)]
    pub topics: Vec<PackTopic>,
    #[serde(default)]
    pub pages: Vec<PackPage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PackDomain {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_rules_json")]
    pub rules_json: String,
    #[serde(default = "default_rules_version")]
    pub rules_version: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PackBook {
    pub file_hash: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default = "default_role")]
    pub role: String,
    #[serde(default = "default_weight")]
    pub weight: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PackConcept {
    pub entity_name: String,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub entity_type: String,
    #[serde(default = "default_concept_mode")]
    pub mode: String,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PackTopic {
    pub slug: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub summary: String,
    /// 实体以名称携带，回导时按名称/别名归一到目标库实体。
    #[serde(default)]
    pub entity_names: Vec<String>,
    /// 书以 `file_hash` 携带，回导时按哈希匹配现有书。
    #[serde(default)]
    pub book_hashes: Vec<String>,
    #[serde(default = "default_weight")]
    pub weight: f64,
    #[serde(default = "default_rules_version")]
    pub version: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PackPage {
    pub path: String,
    pub kind: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub content: String,
    #[serde(default = "default_rules_version")]
    pub version: i64,
    #[serde(default)]
    pub evidence_hash: Option<String>,
    /// 页内容 sha256，导入时校验。
    #[serde(default)]
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MissingBook {
    pub file_hash: String,
    pub title: String,
    #[serde(rename = "readonly_missing_source")]
    pub readonly_missing_source: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImportReport {
    pub domain_id: String,
    pub domain_name: String,
    pub imported_pages: usize,
    pub imported_books: usize,
    pub missing_books: Vec<MissingBook>,
    pub warnings: Vec<String>,
}

fn default_rules_json() -> String {
    "{}".to_string()
}

fn default_rules_version() -> i64 {
    1
}

fn default_role() -> String {
    BOOK_ROLES[0].to_string()
}

fn default_concept_mode() -> String {
    CONCEPT_MODES[0].to_string()
}

fn default_weight() -> f64 {
    1.0
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn sha256_hex(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

fn short_hash(seed: &str) -> String {
    let digest = Sha256::digest(seed.as_bytes());
    hex::encode(&digest[..16])
}

fn new_domain_id(name: &str) -> String {
    format!(
        "domain:{}",
        short_hash(&format!("{name}\u{1f}{}", now_millis()))
    )
}

fn page_row_id(domain_id: &str, path: &str) -> String {
    format!(
        "domainpage:{}",
        short_hash(&format!("{domain_id}\u{1f}{path}"))
    )
}

fn topic_row_id(domain_id: &str, slug: &str) -> String {
    format!(
        "domaintopic:{}",
        short_hash(&format!("{domain_id}\u{1f}{slug}"))
    )
}

fn normalize_key(value: &str) -> String {
    value.trim().to_lowercase()
}

fn parse_string_list(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

fn clamp_weight(weight: f64) -> f64 {
    if weight > 0.0 && weight <= 2.0 {
        weight
    } else {
        1.0
    }
}

fn entity_name_by_id(conn: &Connection, entity_id: &str) -> Option<String> {
    conn.query_row(
        "SELECT canonical_name FROM entities WHERE id = ?1",
        params![entity_id],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .ok()
    .flatten()
}

fn book_hash_by_id(conn: &Connection, book_id: &str) -> Option<String> {
    conn.query_row(
        "SELECT file_hash FROM books WHERE id = ?1",
        params![book_id],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .ok()
    .flatten()
}

/// 导出一个领域包：领域元数据、书单（仅 `file_hash`）、概念取舍、主题与页。
pub(crate) fn export_domain_pack(conn: &Connection, domain_id: &str) -> Result<String, String> {
    let domain = conn
        .query_row(
            "SELECT name, description, rules_json, rules_version FROM domains WHERE id = ?1",
            params![domain_id],
            |row| {
                Ok(PackDomain {
                    name: row.get(0)?,
                    description: row.get(1)?,
                    rules_json: row.get(2)?,
                    rules_version: row.get(3)?,
                })
            },
        )
        .optional()
        .map_err(|error| format!("读取领域失败：{error}"))?
        .ok_or_else(|| format!("领域不存在：{domain_id}"))?;

    let books = {
        let mut stmt = conn
            .prepare(
                "SELECT b.file_hash, b.title, b.author, dbooks.role, dbooks.weight
                 FROM domain_books dbooks
                 JOIN books b ON b.id = dbooks.book_id
                 WHERE dbooks.domain_id = ?1
                 ORDER BY b.title, b.file_hash",
            )
            .map_err(|error| format!("读取领域书单失败：{error}"))?;
        let rows = stmt
            .query_map(params![domain_id], |row| {
                Ok(PackBook {
                    file_hash: row.get(0)?,
                    title: row.get(1)?,
                    author: row.get(2)?,
                    role: row.get(3)?,
                    weight: row.get(4)?,
                })
            })
            .map_err(|error| format!("读取领域书单失败：{error}"))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("读取领域书单失败：{error}"))?
    };

    let concepts = {
        let mut stmt = conn
            .prepare(
                "SELECT e.canonical_name, e.aliases_json, e.type, dc.mode, dc.note
                 FROM domain_concepts dc
                 JOIN entities e ON e.id = dc.entity_id
                 WHERE dc.domain_id = ?1
                 ORDER BY e.canonical_name",
            )
            .map_err(|error| format!("读取领域概念失败：{error}"))?;
        let rows = stmt
            .query_map(params![domain_id], |row| {
                let aliases_json: String = row.get(1)?;
                Ok(PackConcept {
                    entity_name: row.get(0)?,
                    aliases: parse_string_list(&aliases_json),
                    entity_type: row.get(2)?,
                    mode: row.get(3)?,
                    note: row.get(4)?,
                })
            })
            .map_err(|error| format!("读取领域概念失败：{error}"))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("读取领域概念失败：{error}"))?
    };

    let topic_rows = {
        let mut stmt = conn
            .prepare(
                "SELECT slug, title, summary, entity_ids_json, book_ids_json, weight, version
                 FROM domain_topics
                 WHERE domain_id = ?1
                 ORDER BY slug",
            )
            .map_err(|error| format!("读取领域主题失败：{error}"))?;
        let rows = stmt
            .query_map(params![domain_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, f64>(5)?,
                    row.get::<_, i64>(6)?,
                ))
            })
            .map_err(|error| format!("读取领域主题失败：{error}"))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("读取领域主题失败：{error}"))?
    };
    let topics = topic_rows
        .into_iter()
        .map(
            |(slug, title, summary, entity_ids_json, book_ids_json, weight, version)| PackTopic {
                slug,
                title,
                summary,
                entity_names: parse_string_list(&entity_ids_json)
                    .into_iter()
                    .filter_map(|id| entity_name_by_id(conn, &id))
                    .collect(),
                book_hashes: parse_string_list(&book_ids_json)
                    .into_iter()
                    .filter_map(|id| book_hash_by_id(conn, &id))
                    .collect(),
                weight,
                version,
            },
        )
        .collect();

    let pages = {
        let mut stmt = conn
            .prepare(
                "SELECT path, kind, title, content, version, evidence_hash
                 FROM visible_domain_pages
                 WHERE domain_id = ?1
                 ORDER BY path",
            )
            .map_err(|error| format!("读取领域页失败：{error}"))?;
        let rows = stmt
            .query_map(params![domain_id], |row| {
                let content: String = row.get(3)?;
                Ok(PackPage {
                    path: row.get(0)?,
                    kind: row.get(1)?,
                    title: row.get(2)?,
                    sha256: Some(sha256_hex(&content)),
                    content,
                    version: row.get(4)?,
                    evidence_hash: row.get(5)?,
                })
            })
            .map_err(|error| format!("读取领域页失败：{error}"))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("读取领域页失败：{error}"))?
    };

    let pack = DomainPack {
        format: Some(PACK_FORMAT.to_string()),
        format_version: PACK_FORMAT_VERSION,
        exported_at: now_millis(),
        domain,
        books,
        concepts,
        topics,
        pages,
    };
    serde_json::to_string(&pack).map_err(|error| format!("序列化领域包失败：{error}"))
}

fn domain_name_taken(conn: &Connection, name: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM domains WHERE name = ?1 COLLATE NOCASE)",
        params![name],
        |row| row.get::<_, i64>(0),
    )
    .map(|found| found != 0)
    .map_err(|error| format!("检查领域重名失败：{error}"))
}

fn resolve_domain_name(conn: &Connection, name: &str, mode: &str) -> Result<String, String> {
    if !domain_name_taken(conn, name)? {
        return Ok(name.to_string());
    }
    if mode == MODE_ERROR {
        return Err(format!("领域「{name}」已存在，未导入"));
    }
    let renamed = format!("{name}（导入）");
    if !domain_name_taken(conn, &renamed)? {
        return Ok(renamed);
    }
    for index in 2..1000 {
        let candidate = format!("{name}（导入 {index}）");
        if !domain_name_taken(conn, &candidate)? {
            return Ok(candidate);
        }
    }
    Err("无法为导入领域生成唯一名称".to_string())
}

/// 目标库现有实体（未合并）的名称/别名索引，用于概念归一。
fn load_entity_index(conn: &Connection) -> Result<HashMap<String, String>, String> {
    let mut stmt = conn
        .prepare("SELECT id, canonical_name, aliases_json FROM entities WHERE merged_into IS NULL")
        .map_err(|error| format!("读取实体索引失败：{error}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|error| format!("读取实体索引失败：{error}"))?;
    let entities = rows
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取实体索引失败：{error}"))?;

    let mut index: HashMap<String, String> = HashMap::new();
    // 先登记规范名，别名不覆盖规范名，保证归一优先落到 canonical_name。
    for (id, canonical_name, _) in &entities {
        index
            .entry(normalize_key(canonical_name))
            .or_insert_with(|| id.clone());
    }
    for (id, _, aliases_json) in &entities {
        for alias in parse_string_list(aliases_json) {
            index
                .entry(normalize_key(&alias))
                .or_insert_with(|| id.clone());
        }
    }
    Ok(index)
}

fn find_entity(index: &HashMap<String, String>, concept: &PackConcept) -> Option<String> {
    if let Some(id) = index.get(&normalize_key(&concept.entity_name)) {
        return Some(id.clone());
    }
    concept
        .aliases
        .iter()
        .find_map(|alias| index.get(&normalize_key(alias)).cloned())
}

fn import_book(
    conn: &Connection,
    domain_id: &str,
    book: &PackBook,
    now: i64,
    report: &mut ImportReport,
) -> Result<(), String> {
    let book_id = conn
        .query_row(
            "SELECT id FROM books WHERE file_hash = ?1",
            params![book.file_hash],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| format!("匹配来源书失败：{error}"))?;

    let Some(book_id) = book_id else {
        report.missing_books.push(MissingBook {
            file_hash: book.file_hash.clone(),
            title: book.title.clone(),
            readonly_missing_source: true,
        });
        report.warnings.push(format!(
            "缺少来源书《{}》（file_hash={}），已标记只读缺源并跳过书单绑定",
            book.title, book.file_hash
        ));
        return Ok(());
    };

    let role = if BOOK_ROLES.contains(&book.role.as_str()) {
        book.role.clone()
    } else {
        default_role()
    };
    conn.execute(
        "INSERT INTO domain_books (domain_id, book_id, role, weight, added_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'user', ?5, ?5)
         ON CONFLICT(domain_id, book_id) DO UPDATE SET
             role = excluded.role,
             weight = excluded.weight,
             updated_at = excluded.updated_at",
        params![domain_id, book_id, role, clamp_weight(book.weight), now],
    )
    .map_err(|error| format!("导入领域书单失败：{error}"))?;
    report.imported_books += 1;
    Ok(())
}

fn import_concept(
    conn: &Connection,
    domain_id: &str,
    concept: &PackConcept,
    index: &HashMap<String, String>,
    now: i64,
    report: &mut ImportReport,
) -> Result<(), String> {
    if !CONCEPT_MODES.contains(&concept.mode.as_str()) {
        report.warnings.push(format!(
            "概念「{}」的取舍模式 {} 无效，已跳过",
            concept.entity_name, concept.mode
        ));
        return Ok(());
    }
    let Some(entity_id) = find_entity(index, concept) else {
        report.warnings.push(format!(
            "概念「{}」未匹配到现有实体，已跳过",
            concept.entity_name
        ));
        return Ok(());
    };
    conn.execute(
        "INSERT INTO domain_concepts (domain_id, entity_id, mode, note, created_by, created_at)
         VALUES (?1, ?2, ?3, ?4, 'user', ?5)
         ON CONFLICT(domain_id, entity_id) DO UPDATE SET
             mode = excluded.mode,
             note = excluded.note",
        params![domain_id, entity_id, concept.mode, concept.note, now],
    )
    .map_err(|error| format!("导入领域概念失败：{error}"))?;
    Ok(())
}

fn import_topic(
    conn: &Connection,
    domain_id: &str,
    topic: &PackTopic,
    entity_index: &HashMap<String, String>,
    now: i64,
    report: &mut ImportReport,
) -> Result<(), String> {
    let mut entity_ids = Vec::new();
    let mut unresolved = 0usize;
    for name in &topic.entity_names {
        match entity_index.get(&normalize_key(name)) {
            Some(id) => entity_ids.push(id.clone()),
            None => unresolved += 1,
        }
    }
    if unresolved > 0 {
        report.warnings.push(format!(
            "主题「{}」有 {unresolved} 个实体未匹配，已忽略",
            topic.slug
        ));
    }

    let mut book_ids = Vec::new();
    let mut missing_books = 0usize;
    for file_hash in &topic.book_hashes {
        match conn
            .query_row(
                "SELECT id FROM books WHERE file_hash = ?1",
                params![file_hash],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|error| format!("匹配主题来源书失败：{error}"))?
        {
            Some(id) => book_ids.push(id),
            None => missing_books += 1,
        }
    }
    if missing_books > 0 {
        report.warnings.push(format!(
            "主题「{}」有 {missing_books} 本来源书缺失，已忽略引用",
            topic.slug
        ));
    }

    let entity_ids_json = serde_json::to_string(&entity_ids)
        .map_err(|error| format!("序列化主题实体失败：{error}"))?;
    let book_ids_json =
        serde_json::to_string(&book_ids).map_err(|error| format!("序列化主题书单失败：{error}"))?;
    conn.execute(
        "INSERT INTO domain_topics (id, domain_id, slug, title, summary, entity_ids_json,
             book_ids_json, weight, version, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)
         ON CONFLICT(domain_id, slug) DO UPDATE SET
             title = excluded.title,
             summary = excluded.summary,
             entity_ids_json = excluded.entity_ids_json,
             book_ids_json = excluded.book_ids_json,
             weight = excluded.weight,
             version = excluded.version,
             updated_at = excluded.updated_at",
        params![
            topic_row_id(domain_id, &topic.slug),
            domain_id,
            topic.slug,
            topic.title,
            topic.summary,
            entity_ids_json,
            book_ids_json,
            clamp_weight(topic.weight),
            topic.version.max(1),
            now
        ],
    )
    .map_err(|error| format!("导入领域主题失败：{error}"))?;
    Ok(())
}

fn import_page(
    conn: &Connection,
    domain_id: &str,
    page: &PackPage,
    now: i64,
    report: &mut ImportReport,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO domain_pages (id, domain_id, path, kind, topic_id, title,
             source_book_ids_json, entity_ids_json, content, version, evidence_hash,
             compiled_at, stale, file_synced_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, NULL, ?5, '[]', '[]', ?6, ?7, ?8, ?9, 0, NULL, ?9)
         ON CONFLICT(domain_id, path) DO UPDATE SET
             kind = excluded.kind,
             title = excluded.title,
             content = excluded.content,
             version = excluded.version,
             evidence_hash = excluded.evidence_hash,
             compiled_at = excluded.compiled_at,
             stale = excluded.stale,
             updated_at = excluded.updated_at",
        params![
            page_row_id(domain_id, &page.path),
            domain_id,
            page.path,
            page.kind,
            page.title,
            page.content,
            page.version.max(1),
            page.evidence_hash,
            now
        ],
    )
    .map_err(|error| format!("导入领域页失败：{error}"))?;
    report.imported_pages += 1;
    Ok(())
}

/// 把包内容写入已存在的领域；按 `(domain_id, path)` / `(domain_id, slug)` upsert，
/// 因而对同一领域重复执行不会产生重复页或主题。
fn import_into_domain(
    conn: &Connection,
    domain_id: &str,
    pack: &DomainPack,
    report: &mut ImportReport,
) -> Result<(), String> {
    let now = now_millis();
    let entity_index = load_entity_index(conn)?;

    for book in &pack.books {
        import_book(conn, domain_id, book, now, report)?;
    }
    for concept in &pack.concepts {
        import_concept(conn, domain_id, concept, &entity_index, now, report)?;
    }
    for topic in &pack.topics {
        import_topic(conn, domain_id, topic, &entity_index, now, report)?;
    }
    for page in &pack.pages {
        import_page(conn, domain_id, page, now, report)?;
    }
    Ok(())
}

fn validate_pack(pack: &DomainPack) -> Result<(), String> {
    if pack.format_version != PACK_FORMAT_VERSION {
        return Err(format!(
            "不支持的领域包版本：{}（当前支持 {PACK_FORMAT_VERSION}）",
            pack.format_version
        ));
    }
    if let Some(format) = pack.format.as_deref() {
        if !format.is_empty() && format != PACK_FORMAT {
            return Err(format!("不是有效的领域包：format={format}"));
        }
    }
    if pack.domain.name.trim().is_empty() {
        return Err("领域包缺少领域名称".to_string());
    }
    for page in &pack.pages {
        if !PAGE_KINDS.contains(&page.kind.as_str()) {
            return Err(format!("页「{}」类型未知：{}", page.path, page.kind));
        }
        if let Some(expected) = page.sha256.as_deref() {
            if !expected.is_empty() && sha256_hex(&page.content) != expected {
                return Err(format!("页「{}」内容哈希校验失败", page.path));
            }
        }
    }
    Ok(())
}

/// 导入领域包。重名时 `mode=error` 拒绝、`mode=rename` 新建「名称（导入）」副本。
/// 缺书不伪造 `books` 行，只跳过绑定并在报告与 warnings 中标记只读缺源。
pub(crate) fn import_domain_pack(
    conn: &Connection,
    json: &str,
    mode: &str,
) -> Result<ImportReport, String> {
    if mode != MODE_ERROR && mode != MODE_RENAME {
        return Err(format!("未知的导入模式：{mode}"));
    }
    let pack: DomainPack =
        serde_json::from_str(json).map_err(|error| format!("领域包格式无效：{error}"))?;
    validate_pack(&pack)?;

    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启导入事务失败：{error}"))?;
    let name = resolve_domain_name(&tx, pack.domain.name.trim(), mode)?;
    let domain_id = new_domain_id(&name);
    let now = now_millis();
    tx.execute(
        "INSERT INTO domains (id, name, description, rules_json, rules_version, status,
             created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'active', 'user', ?6, ?6)",
        params![
            domain_id,
            name,
            pack.domain.description,
            pack.domain.rules_json,
            pack.domain.rules_version.max(1),
            now
        ],
    )
    .map_err(|error| format!("创建导入领域失败：{error}"))?;

    let mut report = ImportReport {
        domain_id: domain_id.clone(),
        domain_name: name,
        ..ImportReport::default()
    };
    import_into_domain(&tx, &domain_id, &pack, &mut report)?;
    tx.commit()
        .map_err(|error| format!("提交导入事务失败：{error}"))?;
    Ok(report)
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

    fn seed_book(conn: &Connection, id: &str, file_hash: &str) {
        conn.execute(
            "INSERT INTO books (id, title, author, format, file_hash, file_name, created_at)
             VALUES (?1, '控制论导论', '维纳', 'pdf', ?2, 'book.pdf', 1)",
            params![id, file_hash],
        )
        .unwrap();
    }

    fn seed_entity(conn: &Connection, id: &str, name: &str, aliases: &[&str]) {
        let aliases_json = serde_json::to_string(&aliases).unwrap();
        conn.execute(
            "INSERT INTO entities (id, canonical_name, type, aliases_json, created_at, updated_at)
             VALUES (?1, ?2, 'concept', ?3, 1, 1)",
            params![id, name, aliases_json],
        )
        .unwrap();
    }

    fn insert_page(
        conn: &Connection,
        id: &str,
        path: &str,
        kind: &str,
        title: Option<&str>,
        content: &str,
        version: i64,
        evidence_hash: Option<&str>,
    ) {
        conn.execute(
            "INSERT INTO domain_pages (id, domain_id, path, kind, title, content, version,
                 evidence_hash, compiled_at, updated_at)
             VALUES (?1, 'd-1', ?2, ?3, ?4, ?5, ?6, ?7, 1, 1)",
            params![id, path, kind, title, content, version, evidence_hash],
        )
        .unwrap();
    }

    fn seed_source(conn: &Connection) -> &'static str {
        conn.execute(
            "INSERT INTO domains (id, name, description, rules_json, rules_version, status,
                 created_by, created_at, updated_at)
             VALUES ('d-1', '控制论', '控制与反馈', '{\"tone\":\"学术\"}', 3, 'active', 'user', 1, 1)",
            [],
        )
        .unwrap();
        seed_book(conn, "b-1", "hash-1");
        seed_entity(conn, "e-1", "反馈回路", &["feedback loop"]);
        conn.execute(
            "INSERT INTO domain_books (domain_id, book_id, role, weight, added_by, created_at, updated_at)
             VALUES ('d-1', 'b-1', 'core', 1.5, 'user', 1, 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO domain_concepts (domain_id, entity_id, mode, note, created_by, created_at)
             VALUES ('d-1', 'e-1', 'pin', '核心概念', 'user', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO domain_topics (id, domain_id, slug, title, summary, entity_ids_json,
                 book_ids_json, weight, version, created_at, updated_at)
             VALUES ('t-1', 'd-1', 'feedback', '反馈', '负反馈与正反馈',
                 '[\"e-1\"]', '[\"b-1\"]', 1.2, 2, 1, 1)",
            [],
        )
        .unwrap();
        insert_page(
            conn,
            "p-1",
            "index.md",
            "index",
            Some("总览"),
            "# 总览\n控制论领域",
            3,
            Some("ev-1"),
        );
        insert_page(
            conn,
            "p-2",
            "topics/feedback.md",
            "topic",
            Some("反馈"),
            "# 反馈\n负反馈稳定系统",
            2,
            None,
        );
        "d-1"
    }

    fn export_source() -> String {
        let src = memory_db();
        let domain_id = seed_source(&src);
        export_domain_pack(&src, domain_id).unwrap()
    }

    #[test]
    fn export_then_import_roundtrip_keeps_pages_and_rules() {
        let json = export_source();
        let pack: DomainPack = serde_json::from_str(&json).unwrap();
        assert_eq!(pack.format_version, 1);
        assert_eq!(pack.domain.name, "控制论");
        assert_eq!(pack.books.len(), 1);
        assert_eq!(pack.concepts.len(), 1);
        assert_eq!(pack.topics.len(), 1);
        assert_eq!(pack.pages.len(), 2);
        assert_eq!(pack.topics[0].entity_names, vec!["反馈回路"]);
        assert_eq!(pack.topics[0].book_hashes, vec!["hash-1"]);
        for page in &pack.pages {
            assert_eq!(
                page.sha256.as_deref(),
                Some(sha256_hex(&page.content).as_str())
            );
        }

        let dst = memory_db();
        seed_book(&dst, "target-b", "hash-1");
        seed_entity(&dst, "target-e", "反馈回路", &[]);
        let report = import_domain_pack(&dst, &json, "error").unwrap();
        assert_eq!(report.imported_pages, 2);
        assert_eq!(report.imported_books, 1);
        assert!(report.missing_books.is_empty());
        assert!(report.warnings.is_empty(), "{:?}", report.warnings);

        let (rules_json, rules_version): (String, i64) = dst
            .query_row(
                "SELECT rules_json, rules_version FROM domains WHERE id = ?1",
                params![report.domain_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(rules_json, "{\"tone\":\"学术\"}");
        assert_eq!(rules_version, 3);

        for page in &pack.pages {
            let (content, evidence, version): (String, Option<String>, i64) = dst
                .query_row(
                    "SELECT content, evidence_hash, version FROM domain_pages
                     WHERE domain_id = ?1 AND path = ?2",
                    params![report.domain_id, page.path],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .unwrap();
            assert_eq!(content, page.content);
            assert_eq!(evidence, page.evidence_hash);
            assert_eq!(version, page.version);
            assert_eq!(sha256_hex(&content), page.sha256.clone().unwrap());
        }
    }

    #[test]
    fn import_warns_and_marks_missing_books_without_faking_rows() {
        let json = export_source();
        let dst = memory_db();
        seed_entity(&dst, "target-e", "反馈回路", &[]);

        let report = import_domain_pack(&dst, &json, "error").unwrap();
        assert_eq!(report.imported_books, 0);
        assert_eq!(report.imported_pages, 2);
        assert_eq!(report.missing_books.len(), 1);
        assert_eq!(report.missing_books[0].file_hash, "hash-1");
        assert!(report.missing_books[0].readonly_missing_source);
        assert!(report
            .warnings
            .iter()
            .any(|warning| warning.contains("缺少来源书")));

        let books: i64 = dst
            .query_row("SELECT COUNT(*) FROM books", [], |row| row.get(0))
            .unwrap();
        let bindings: i64 = dst
            .query_row("SELECT COUNT(*) FROM domain_books", [], |row| row.get(0))
            .unwrap();
        assert_eq!(books, 0);
        assert_eq!(bindings, 0);
    }

    #[test]
    fn duplicate_domain_name_respects_error_and_rename_modes() {
        let json = export_source();
        let dst = memory_db();
        seed_book(&dst, "target-b", "hash-1");
        seed_entity(&dst, "target-e", "反馈回路", &[]);

        let first = import_domain_pack(&dst, &json, "error").unwrap();
        assert_eq!(first.domain_name, "控制论");

        let error = import_domain_pack(&dst, &json, "error").unwrap_err();
        assert!(error.contains("已存在"), "{error}");

        let renamed = import_domain_pack(&dst, &json, "rename").unwrap();
        assert_eq!(renamed.domain_name, "控制论（导入）");
        assert_ne!(renamed.domain_id, first.domain_id);
        assert_eq!(renamed.imported_pages, 2);

        let again = import_domain_pack(&dst, &json, "rename").unwrap();
        assert_eq!(again.domain_name, "控制论（导入 2）");

        let domains: i64 = dst
            .query_row("SELECT COUNT(*) FROM domains", [], |row| row.get(0))
            .unwrap();
        assert_eq!(domains, 3);
    }

    #[test]
    fn unmatched_concepts_are_skipped_with_warning() {
        let json = export_source();
        let dst = memory_db();
        seed_book(&dst, "target-b", "hash-1");

        let report = import_domain_pack(&dst, &json, "error").unwrap();
        assert_eq!(report.imported_pages, 2);
        assert!(report
            .warnings
            .iter()
            .any(|warning| warning.contains("概念「反馈回路」未匹配")));
        let concepts: i64 = dst
            .query_row("SELECT COUNT(*) FROM domain_concepts", [], |row| row.get(0))
            .unwrap();
        assert_eq!(concepts, 0);
    }

    #[test]
    fn repeated_import_into_same_domain_is_idempotent() {
        let json = export_source();
        let pack: DomainPack = serde_json::from_str(&json).unwrap();
        let dst = memory_db();
        seed_book(&dst, "target-b", "hash-1");
        seed_entity(&dst, "target-e", "反馈回路", &[]);

        let first = import_domain_pack(&dst, &json, "error").unwrap();
        let mut second = ImportReport {
            domain_id: first.domain_id.clone(),
            domain_name: first.domain_name.clone(),
            ..ImportReport::default()
        };
        import_into_domain(&dst, &first.domain_id, &pack, &mut second).unwrap();

        let pages: i64 = dst
            .query_row(
                "SELECT COUNT(*) FROM domain_pages WHERE domain_id = ?1",
                params![first.domain_id],
                |row| row.get(0),
            )
            .unwrap();
        let topics: i64 = dst
            .query_row(
                "SELECT COUNT(*) FROM domain_topics WHERE domain_id = ?1",
                params![first.domain_id],
                |row| row.get(0),
            )
            .unwrap();
        let domains: i64 = dst
            .query_row("SELECT COUNT(*) FROM domains", [], |row| row.get(0))
            .unwrap();
        assert_eq!(pages, 2);
        assert_eq!(topics, 1);
        assert_eq!(domains, 1);
    }

    #[test]
    fn corrupted_page_hash_is_rejected() {
        let json = export_source();
        let mut pack: DomainPack = serde_json::from_str(&json).unwrap();
        pack.pages[0].content.push_str("被篡改");
        let tampered = serde_json::to_string(&pack).unwrap();
        let dst = memory_db();
        let error = import_domain_pack(&dst, &tampered, "error").unwrap_err();
        assert!(error.contains("哈希校验失败"), "{error}");
        let domains: i64 = dst
            .query_row("SELECT COUNT(*) FROM domains", [], |row| row.get(0))
            .unwrap();
        assert_eq!(domains, 0);
    }
}

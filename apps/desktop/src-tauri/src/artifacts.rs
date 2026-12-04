//! 插件产物草稿与发布：草稿有配额、只进宿主草稿区；发布必须由宿主确认
//! （revision + inputHash 绑定）后落 artifacts envelope。插件不能直接写产物表。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const MAX_CONTENT_BYTES: usize = 256 * 1024;
const MAX_FALLBACK_CHARS: usize = 64_000;
const MAX_EVIDENCE_REFS: usize = 32;
const MAX_OPEN_PROPOSALS: i64 = 20;
const MAX_LIST_LIMIT: i64 = 200;
const OWNER_KINDS: [&str; 4] = ["book", "project", "library", "plugin"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactOwner {
    pub kind: String,
    #[serde(default)]
    pub id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactContentSchema {
    pub id: String,
    pub version: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactProposalInput {
    pub plugin_id: String,
    pub plugin_version: String,
    pub kind: String,
    pub title: String,
    pub owner: ArtifactOwner,
    pub content: Value,
    pub content_schema: ArtifactContentSchema,
    pub fallback_media_type: String,
    pub fallback: String,
    #[serde(default)]
    pub evidence_refs: Vec<String>,
    #[serde(default)]
    pub skill_ref: Option<String>,
    #[serde(default)]
    pub run_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactProposal {
    pub id: String,
    pub plugin_id: String,
    pub plugin_version: String,
    pub kind: String,
    pub title: String,
    pub owner_kind: String,
    pub owner_id: Option<String>,
    pub content_schema_id: String,
    pub content_schema_version: i64,
    pub content: Value,
    pub fallback_media_type: String,
    pub fallback: String,
    pub evidence_refs: Vec<String>,
    pub skill_ref: Option<String>,
    pub run_id: Option<String>,
    pub input_hash: String,
    pub revision: String,
    pub status: String,
    pub artifact_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub owner_kind: String,
    pub owner_id: Option<String>,
    pub revision: String,
    pub content_schema_id: String,
    pub content_schema_version: i64,
    pub content: Value,
    pub fallback_media_type: String,
    pub fallback: String,
    pub provenance: Value,
    pub publication: String,
    pub freshness: String,
    pub plugin_id: String,
    pub proposal_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn new_id(prefix: &str) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let counter = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{}-{}-{counter}", now_millis(), std::process::id())
}

fn valid_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 200 && !value.chars().any(|c| c.is_whitespace())
}

/// 小写点/横线分段的命名空间 kind，如 `table`、`example.compare-table`。
fn valid_kind(value: &str) -> bool {
    if value.is_empty() || value.len() > 64 {
        return false;
    }
    let mut chars = value.chars();
    match chars.next() {
        Some(c) if c.is_ascii_lowercase() => {}
        _ => return false,
    }
    let mut previous_separator = false;
    for c in chars {
        if c == '.' || c == '-' {
            if previous_separator {
                return false;
            }
            previous_separator = true;
            continue;
        }
        if !(c.is_ascii_lowercase() || c.is_ascii_digit()) {
            return false;
        }
        previous_separator = false;
    }
    !previous_separator
}

fn verify_owner(conn: &Connection, plugin_id: &str, owner: &ArtifactOwner) -> Result<(), String> {
    if !OWNER_KINDS.contains(&owner.kind.as_str()) {
        return Err("产物归属必须是 book/project/library/plugin".to_string());
    }
    match owner.kind.as_str() {
        "book" => {
            let id = owner
                .id
                .as_deref()
                .filter(|value| valid_id(value))
                .ok_or_else(|| "book 归属缺少书籍 id".to_string())?;
            let exists: Option<i64> = conn
                .query_row("SELECT 1 FROM books WHERE id = ?1", params![id], |row| {
                    row.get(0)
                })
                .optional()
                .map_err(|error| format!("校验书籍归属失败：{error}"))?;
            if exists.is_none() {
                return Err("产物归属的书籍不存在".to_string());
            }
        }
        "project" => {
            let id = owner
                .id
                .as_deref()
                .filter(|value| valid_id(value))
                .ok_or_else(|| "project 归属缺少项目 id".to_string())?;
            let exists: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM learning_projects WHERE id = ?1",
                    params![id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| format!("校验项目归属失败：{error}"))?;
            if exists.is_none() {
                return Err("产物归属的学习项目不存在".to_string());
            }
        }
        "library" => {
            if owner.id.as_deref().is_some_and(|value| !value.is_empty()) {
                return Err("library 归属不能带 id".to_string());
            }
        }
        _ => {
            if owner.id.as_deref().unwrap_or(plugin_id) != plugin_id {
                return Err("plugin 归属只能是当前插件".to_string());
            }
        }
    }
    Ok(())
}

fn content_json_of(content: &Value) -> Result<String, String> {
    let encoded =
        serde_json::to_string(content).map_err(|error| format!("序列化产物内容失败：{error}"))?;
    if encoded.len() > MAX_CONTENT_BYTES {
        return Err("产物内容超过 256KB 上限".to_string());
    }
    Ok(encoded)
}

/// 绑定草稿内容的哈希：宿主确认时按同一输入复核，避免确认后被替换。
fn proposal_hash(
    input: &ArtifactProposalInput,
    content_json: &str,
    evidence: &[String],
) -> Result<String, String> {
    let payload = json!({
        "pluginId": input.plugin_id,
        "pluginVersion": input.plugin_version,
        "kind": input.kind,
        "title": input.title,
        "ownerKind": input.owner.kind,
        "ownerId": input.owner.id,
        "contentSchemaId": input.content_schema.id,
        "contentSchemaVersion": input.content_schema.version,
        "content": content_json,
        "fallbackMediaType": input.fallback_media_type,
        "fallback": input.fallback,
        "evidenceRefs": evidence,
        "skillRef": input.skill_ref,
        "runId": input.run_id,
        "revision": "1",
    });
    let bytes =
        serde_json::to_vec(&payload).map_err(|error| format!("计算产物哈希失败：{error}"))?;
    Ok(hex::encode(Sha256::digest(&bytes)))
}

fn normalize_evidence(refs: &[String]) -> Result<Vec<String>, String> {
    if refs.len() > MAX_EVIDENCE_REFS {
        return Err(format!("来源引用超过 {MAX_EVIDENCE_REFS} 条上限"));
    }
    let mut out = Vec::with_capacity(refs.len());
    for item in refs {
        let trimmed = item.trim();
        if trimmed.is_empty() || trimmed.chars().count() > 200 {
            return Err("来源引用必须非空且不超过 200 字符".to_string());
        }
        out.push(trimmed.to_string());
    }
    Ok(out)
}

fn open_proposal_count(conn: &Connection, plugin_id: &str) -> Result<i64, String> {
    conn.query_row(
        "SELECT COUNT(*) FROM artifact_proposals
         WHERE plugin_id = ?1 AND status IN ('draft','commit_requested')",
        params![plugin_id],
        |row| row.get(0),
    )
    .map_err(|error| format!("统计产物草稿失败：{error}"))
}

fn chunk_text_hash(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

/**
 * 发布时快照本次来源引用的切分块正文哈希：重切后据此精确判断产物是否过期。
 * 解析不到切分块（wiki 路径、外部资料等）的引用不进入快照，调用方按无快照处理。
 */
fn evidence_snapshot(
    conn: &Connection,
    owner_kind: &str,
    owner_id: Option<&str>,
    refs: &[String],
) -> Result<serde_json::Map<String, Value>, String> {
    let mut snapshot = serde_json::Map::new();
    let (Some(book_id), "book") = (owner_id, owner_kind) else {
        return Ok(snapshot);
    };
    let mut statement = conn
        .prepare("SELECT text FROM chunks WHERE id = ?1 AND book_id = ?2")
        .map_err(|error| format!("准备来源快照查询失败：{error}"))?;
    for reference in refs {
        let text: Option<String> = statement
            .query_row(params![reference, book_id], |row| row.get(0))
            .optional()
            .map_err(|error| format!("读取来源快照失败：{error}"))?;
        if let Some(text) = text {
            snapshot.insert(reference.clone(), Value::String(chunk_text_hash(&text)));
        }
    }
    Ok(snapshot)
}

/**
 * 切分重建后按证据快照判定过期：快照里有记录的引用逐一比对正文哈希，
 * 缺失或不一致即过期；没有快照的旧产物无法核验，按保守策略标记过期。
 * 只影响该书 published/current 产物。
 */
pub fn propagate_chunk_reindex(conn: &Connection, book_id: &str) -> Result<usize, String> {
    crate::db::with_transaction(conn, |tx| {
        let rows: Vec<(String, String)> = {
            let mut statement = tx
                .prepare(
                    "SELECT id, provenance_json FROM artifacts
                     WHERE owner_kind = 'book' AND owner_id = ?1
                       AND publication = 'published' AND freshness = 'current'",
                )
                .map_err(|error| format!("准备过期判定查询失败：{error}"))?;
            let mapped = statement
                .query_map(params![book_id], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(|error| format!("查询待判定产物失败：{error}"))?;
            mapped
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|error| format!("读取待判定产物失败：{error}"))?
        };
        let mut lookup = tx
            .prepare("SELECT text FROM chunks WHERE id = ?1 AND book_id = ?2")
            .map_err(|error| format!("准备来源核验查询失败：{error}"))?;
        let now = now_millis();
        let mut marked = 0;
        for (artifact_id, provenance_json) in rows {
            let provenance: Value = serde_json::from_str(&provenance_json).unwrap_or(Value::Null);
            let snapshot = provenance
                .get("evidenceSnapshot")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            let stale = if snapshot.is_empty() {
                true
            } else {
                let mut stale = false;
                for (chunk_id, expected) in &snapshot {
                    let current: Option<String> = lookup
                        .query_row(params![chunk_id, book_id], |row| row.get(0))
                        .optional()
                        .map_err(|error| format!("核验来源失败：{error}"))?;
                    let matches = current
                        .as_deref()
                        .map(|text| Value::String(chunk_text_hash(text)) == *expected)
                        .unwrap_or(false);
                    if !matches {
                        stale = true;
                        break;
                    }
                }
                stale
            };
            if stale {
                marked += tx
                    .execute(
                        "UPDATE artifacts SET freshness = 'stale', updated_at = ?2 WHERE id = ?1",
                        params![artifact_id, now],
                    )
                    .map_err(|error| format!("标记产物过期失败：{error}"))?;
                record_event(
                    tx,
                    Some(&artifact_id),
                    None,
                    "marked_stale",
                    Some("chunk_reindex"),
                )?;
            }
        }
        Ok(marked)
    })
}

pub fn propose(
    conn: &Connection,
    input: &ArtifactProposalInput,
) -> Result<ArtifactProposal, String> {
    if !valid_id(&input.plugin_id) || !valid_id(&input.plugin_version) {
        return Err("插件 id 或版本非法".to_string());
    }
    if !valid_kind(&input.kind) {
        return Err("产物 kind 必须是小写命名空间".to_string());
    }
    let title = input.title.trim();
    if title.is_empty() || title.chars().count() > 200 {
        return Err("产物标题必须为 1–200 字符".to_string());
    }
    if !matches!(
        input.fallback_media_type.as_str(),
        "text/markdown" | "text/plain"
    ) {
        return Err("fallback 只支持 text/markdown 或 text/plain".to_string());
    }
    let fallback = input.fallback.trim();
    if fallback.is_empty() {
        return Err("产物草稿必须带 fallback 通用内容".to_string());
    }
    if fallback.chars().count() > MAX_FALLBACK_CHARS {
        return Err(format!("fallback 超过 {MAX_FALLBACK_CHARS} 字符上限"));
    }
    if !valid_id(&input.content_schema.id) || input.content_schema.version < 1 {
        return Err("contentSchema 需要合法 id 与 >=1 的版本".to_string());
    }
    verify_owner(conn, &input.plugin_id, &input.owner)?;
    let content_json = content_json_of(&input.content)?;
    let evidence = normalize_evidence(&input.evidence_refs)?;
    if open_proposal_count(conn, &input.plugin_id)? >= MAX_OPEN_PROPOSALS {
        return Err(format!(
            "未处理的产物草稿已达到 {MAX_OPEN_PROPOSALS} 条上限"
        ));
    }
    let id = new_id("prop");
    let now = now_millis();
    let input_hash = proposal_hash(input, &content_json, &evidence)?;
    let evidence_json =
        serde_json::to_string(&evidence).map_err(|error| format!("序列化来源引用失败：{error}"))?;
    conn.execute(
        "INSERT INTO artifact_proposals
            (id, plugin_id, plugin_version, kind, title, owner_kind, owner_id,
             content_schema_id, content_schema_version, content_json,
             fallback_media_type, fallback_text, evidence_refs_json,
             skill_ref, run_id, input_hash, revision, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16,
                 '1', 'draft', ?17, ?17)",
        params![
            id,
            input.plugin_id,
            input.plugin_version,
            input.kind,
            title,
            input.owner.kind,
            input.owner.id,
            input.content_schema.id,
            input.content_schema.version,
            content_json,
            input.fallback_media_type,
            fallback,
            evidence_json,
            input.skill_ref,
            input.run_id,
            input_hash,
            now
        ],
    )
    .map_err(|error| format!("写入产物草稿失败：{error}"))?;
    get_proposal(conn, &input.plugin_id, &id)?.ok_or_else(|| "产物草稿写入后读取失败".to_string())
}

fn row_to_proposal(row: &rusqlite::Row<'_>) -> rusqlite::Result<ArtifactProposal> {
    let content_json: String = row.get(9)?;
    let evidence_json: String = row.get(12)?;
    Ok(ArtifactProposal {
        id: row.get(0)?,
        plugin_id: row.get(1)?,
        plugin_version: row.get(2)?,
        kind: row.get(3)?,
        title: row.get(4)?,
        owner_kind: row.get(5)?,
        owner_id: row.get(6)?,
        content_schema_id: row.get(7)?,
        content_schema_version: row.get(8)?,
        content: serde_json::from_str(&content_json).unwrap_or(Value::Null),
        fallback_media_type: row.get(10)?,
        fallback: row.get(11)?,
        evidence_refs: serde_json::from_str(&evidence_json).unwrap_or_default(),
        skill_ref: row.get(13)?,
        run_id: row.get(14)?,
        input_hash: row.get(15)?,
        revision: row.get(16)?,
        status: row.get(17)?,
        artifact_id: row.get(18)?,
        created_at: row.get(19)?,
        updated_at: row.get(20)?,
    })
}

const PROPOSAL_COLUMNS: &str = "id, plugin_id, plugin_version, kind, title, owner_kind, owner_id,
    content_schema_id, content_schema_version, content_json, fallback_media_type, fallback_text,
    evidence_refs_json, skill_ref, run_id, input_hash, revision, status, artifact_id,
    created_at, updated_at";

pub fn get_proposal(
    conn: &Connection,
    plugin_id: &str,
    id: &str,
) -> Result<Option<ArtifactProposal>, String> {
    conn.query_row(
        &format!(
            "SELECT {PROPOSAL_COLUMNS} FROM artifact_proposals
             WHERE plugin_id = ?1 AND id = ?2"
        ),
        params![plugin_id, id],
        row_to_proposal,
    )
    .optional()
    .map_err(|error| format!("读取产物草稿失败：{error}"))
}

pub fn list_proposals(
    conn: &Connection,
    plugin_id: Option<&str>,
    statuses: &[String],
    limit: i64,
) -> Result<Vec<ArtifactProposal>, String> {
    let limit = limit.clamp(1, MAX_LIST_LIMIT);
    // 状态白名单由宿主 UI 传入；这里只接受已知值，拼进 SQL 前先过滤。
    let allowed: Vec<&str> = statuses
        .iter()
        .map(String::as_str)
        .filter(|value| {
            matches!(
                *value,
                "draft" | "commit_requested" | "committed" | "discarded"
            )
        })
        .collect();
    let status_clause = if allowed.is_empty() {
        String::new()
    } else {
        format!(
            " AND status IN ({})",
            allowed
                .iter()
                .map(|value| format!("'{value}'"))
                .collect::<Vec<_>>()
                .join(",")
        )
    };
    let sql = format!(
        "SELECT {PROPOSAL_COLUMNS} FROM artifact_proposals
         WHERE (?1 IS NULL OR plugin_id = ?1){status_clause}
         ORDER BY created_at DESC, id ASC
         LIMIT ?2"
    );
    let mut statement = conn
        .prepare(&sql)
        .map_err(|error| format!("准备产物草稿查询失败：{error}"))?;
    let rows = statement
        .query_map(params![plugin_id, limit], row_to_proposal)
        .map_err(|error| format!("查询产物草稿失败：{error}"))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|error| format!("解析产物草稿失败：{error}"))?);
    }
    Ok(out)
}

/// 插件侧只表达「请求保存」；真正发布仍要宿主确认 revision 与 inputHash。
pub fn request_commit(
    conn: &Connection,
    plugin_id: &str,
    id: &str,
    expected_revision: &str,
) -> Result<ArtifactProposal, String> {
    let proposal =
        get_proposal(conn, plugin_id, id)?.ok_or_else(|| "产物草稿不存在".to_string())?;
    if proposal.revision != expected_revision {
        return Err("产物草稿版本已变化，请重新读取".to_string());
    }
    match proposal.status.as_str() {
        "draft" => {
            conn.execute(
                "UPDATE artifact_proposals SET status = 'commit_requested', updated_at = ?3
                 WHERE plugin_id = ?1 AND id = ?2",
                params![plugin_id, id, now_millis()],
            )
            .map_err(|error| format!("更新产物草稿状态失败：{error}"))?;
            get_proposal(conn, plugin_id, id)?.ok_or_else(|| "产物草稿更新后读取失败".to_string())
        }
        "commit_requested" | "committed" => Ok(proposal),
        _ => Err("产物草稿已丢弃，不能提交".to_string()),
    }
}

/// 宿主确认后的发布：同一事务里写 envelope 并切换草稿状态。
pub fn commit_proposal(
    conn: &Connection,
    plugin_id: &str,
    id: &str,
    expected_revision: &str,
    input_hash: &str,
) -> Result<ArtifactProposal, String> {
    let proposal =
        get_proposal(conn, plugin_id, id)?.ok_or_else(|| "产物草稿不存在".to_string())?;
    if proposal.status == "committed" {
        return Ok(proposal);
    }
    if !matches!(proposal.status.as_str(), "draft" | "commit_requested") {
        return Err("产物草稿已丢弃，不能发布".to_string());
    }
    if proposal.revision != expected_revision {
        return Err("产物草稿版本已变化，请刷新后重试".to_string());
    }
    if proposal.input_hash != input_hash {
        return Err("产物内容已变化，确认失效".to_string());
    }
    let artifact_id = new_id("art");
    let now = now_millis();
    let evidence_hashes = evidence_snapshot(
        conn,
        &proposal.owner_kind,
        proposal.owner_id.as_deref(),
        &proposal.evidence_refs,
    )?;
    let mut provenance = json!({
        "pluginId": proposal.plugin_id,
        "pluginVersion": proposal.plugin_version,
        "skillRef": proposal.skill_ref,
        "runId": proposal.run_id,
        "evidenceRefs": proposal.evidence_refs,
    });
    if !evidence_hashes.is_empty() {
        provenance["evidenceSnapshot"] = Value::Object(evidence_hashes);
    }
    let content_json = serde_json::to_string(&proposal.content)
        .map_err(|error| format!("序列化产物内容失败：{error}"))?;
    let provenance_json = serde_json::to_string(&provenance)
        .map_err(|error| format!("序列化产物来源失败：{error}"))?;
    crate::db::with_transaction(conn, |tx| {
        tx.execute(
            "INSERT INTO artifacts
                (id, kind, title, owner_kind, owner_id, revision, content_schema_id,
                 content_schema_version, content_json, fallback_media_type, fallback_text,
                 provenance_json, publication, freshness, plugin_id, proposal_id,
                 created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12,
                     'published', 'current', ?13, ?14, ?15, ?15)",
            params![
                artifact_id,
                proposal.kind,
                proposal.title,
                proposal.owner_kind,
                proposal.owner_id,
                proposal.revision,
                proposal.content_schema_id,
                proposal.content_schema_version,
                content_json,
                proposal.fallback_media_type,
                proposal.fallback,
                provenance_json,
                proposal.plugin_id,
                proposal.id,
                now
            ],
        )
        .map_err(|error| format!("写入产物失败：{error}"))?;
        tx.execute(
            "UPDATE artifact_proposals
             SET status = 'committed', artifact_id = ?3, updated_at = ?4
             WHERE plugin_id = ?1 AND id = ?2",
            params![plugin_id, id, artifact_id, now],
        )
        .map_err(|error| format!("更新产物草稿状态失败：{error}"))?;
        record_event(
            tx,
            Some(&artifact_id),
            Some(&proposal.id),
            "committed",
            None,
        )?;
        Ok(())
    })?;
    get_proposal(conn, plugin_id, id)?.ok_or_else(|| "产物发布后读取草稿失败".to_string())
}

pub fn discard_proposal(conn: &Connection, plugin_id: &str, id: &str) -> Result<bool, String> {
    crate::db::with_transaction(conn, |tx| {
        let changed = tx
            .execute(
                "UPDATE artifact_proposals SET status = 'discarded', updated_at = ?3
                 WHERE plugin_id = ?1 AND id = ?2 AND status IN ('draft','commit_requested')",
                params![plugin_id, id, now_millis()],
            )
            .map_err(|error| format!("丢弃产物草稿失败：{error}"))?;
        if changed > 0 {
            record_event(tx, None, Some(id), "discarded", None)?;
        }
        Ok(changed > 0)
    })
}

fn row_to_artifact(row: &rusqlite::Row<'_>) -> rusqlite::Result<Artifact> {
    let content_json: String = row.get(8)?;
    let provenance_json: String = row.get(11)?;
    Ok(Artifact {
        id: row.get(0)?,
        kind: row.get(1)?,
        title: row.get(2)?,
        owner_kind: row.get(3)?,
        owner_id: row.get(4)?,
        revision: row.get(5)?,
        content_schema_id: row.get(6)?,
        content_schema_version: row.get(7)?,
        content: serde_json::from_str(&content_json).unwrap_or(Value::Null),
        fallback_media_type: row.get(9)?,
        fallback: row.get(10)?,
        provenance: serde_json::from_str(&provenance_json).unwrap_or(Value::Null),
        publication: row.get(12)?,
        freshness: row.get(13)?,
        plugin_id: row.get(14)?,
        proposal_id: row.get(15)?,
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
    })
}

/// 已发布产物是宿主资产：插件卸载或删除数据都不清除这里的内容。
pub fn list_artifacts(conn: &Connection, limit: i64) -> Result<Vec<Artifact>, String> {
    let limit = limit.clamp(1, MAX_LIST_LIMIT);
    let mut statement = conn
        .prepare(
            "SELECT id, kind, title, owner_kind, owner_id, revision, content_schema_id,
                    content_schema_version, content_json, fallback_media_type, fallback_text,
                    provenance_json, publication, freshness, plugin_id, proposal_id,
                    created_at, updated_at
             FROM artifacts WHERE publication != 'archived'
             ORDER BY created_at DESC, id ASC
             LIMIT ?1",
        )
        .map_err(|error| format!("准备产物查询失败：{error}"))?;
    let rows = statement
        .query_map(params![limit], row_to_artifact)
        .map_err(|error| format!("查询产物失败：{error}"))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|error| format!("解析产物失败：{error}"))?);
    }
    Ok(out)
}

/// 产物审计日志：发布、丢弃与过期标记各留一条，和时间戳一起供宿主核对。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactEvent {
    pub seq: i64,
    pub artifact_id: Option<String>,
    pub proposal_id: Option<String>,
    pub event: String,
    pub reason: Option<String>,
    pub at: i64,
}

fn record_event(
    conn: &Connection,
    artifact_id: Option<&str>,
    proposal_id: Option<&str>,
    event: &str,
    reason: Option<&str>,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO artifact_events (artifact_id, proposal_id, event, reason, at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![artifact_id, proposal_id, event, reason, now_millis()],
    )
    .map_err(|error| format!("写入产物审计日志失败：{error}"))?;
    Ok(())
}

/// 沿 provenance.editedFrom 回溯同一产物的历史版本 id：人工编辑会归档旧行并新建一行，
/// 只按当前 id 查日志会让「保存」等祖先事件在界面上消失。
fn artifact_lineage(conn: &Connection, id: &str) -> Result<Vec<String>, String> {
    let mut chain = vec![id.to_string()];
    let mut cursor = id.to_string();
    while chain.len() < 32 {
        let raw: Option<String> = conn
            .query_row(
                "SELECT provenance_json FROM artifacts WHERE id = ?1",
                params![cursor],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("读取产物来源失败：{error}"))?;
        let parent = raw
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .and_then(|value| {
                value
                    .get("editedFrom")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            });
        let Some(parent) = parent else { break };
        if chain.iter().any(|item| item == &parent) {
            break;
        }
        chain.push(parent.clone());
        cursor = parent;
    }
    Ok(chain)
}

fn row_to_event(row: &rusqlite::Row<'_>) -> rusqlite::Result<ArtifactEvent> {
    Ok(ArtifactEvent {
        seq: row.get(0)?,
        artifact_id: row.get(1)?,
        proposal_id: row.get(2)?,
        event: row.get(3)?,
        reason: row.get(4)?,
        at: row.get(5)?,
    })
}

pub fn list_events(
    conn: &Connection,
    artifact_id: Option<&str>,
    limit: i64,
) -> Result<Vec<ArtifactEvent>, String> {
    let limit = limit.clamp(1, MAX_LIST_LIMIT);
    let lineage = match artifact_id {
        Some(id) => artifact_lineage(conn, id)?,
        None => Vec::new(),
    };
    if lineage.is_empty() {
        let mut statement = conn
            .prepare(
                "SELECT seq, artifact_id, proposal_id, event, reason, at
                 FROM artifact_events
                 ORDER BY seq DESC
                 LIMIT ?1",
            )
            .map_err(|error| format!("准备产物审计查询失败：{error}"))?;
        let rows = statement
            .query_map(params![limit], row_to_event)
            .map_err(|error| format!("查询产物审计失败：{error}"))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|error| format!("读取产物审计失败：{error}"))?);
        }
        return Ok(out);
    }
    let mut statement = conn
        .prepare(
            "SELECT seq, artifact_id, proposal_id, event, reason, at
             FROM artifact_events
             WHERE artifact_id = ?1
             ORDER BY seq DESC
             LIMIT ?2",
        )
        .map_err(|error| format!("准备产物审计查询失败：{error}"))?;
    let mut out = Vec::new();
    for id in &lineage {
        let rows = statement
            .query_map(params![id, limit], row_to_event)
            .map_err(|error| format!("查询产物审计失败：{error}"))?;
        for row in rows {
            out.push(row.map_err(|error| format!("读取产物审计失败：{error}"))?);
        }
    }
    out.sort_by(|left, right| right.seq.cmp(&left.seq));
    out.truncate(limit as usize);
    Ok(out)
}

pub fn get_artifact(conn: &Connection, id: &str) -> Result<Option<Artifact>, String> {
    conn.query_row(
        "SELECT id, kind, title, owner_kind, owner_id, revision, content_schema_id,
                content_schema_version, content_json, fallback_media_type, fallback_text,
                provenance_json, publication, freshness, plugin_id, proposal_id,
                created_at, updated_at
         FROM artifacts WHERE id = ?1",
        params![id],
        row_to_artifact,
    )
    .optional()
    .map_err(|error| format!("读取产物失败：{error}"))
}

fn next_revision(current: &str) -> String {
    current
        .parse::<u32>()
        .map(|value| (value + 1).to_string())
        .unwrap_or_else(|_| format!("{current}+1"))
}

/**
 * 人工编辑已发布产物：保留旧行并归档，新行带新 revision；
 * 内容 schema、来源快照与新鲜度沿用，来源仍变化时编辑不会把它洗回 current。
 */
pub fn revise_artifact(
    conn: &Connection,
    id: &str,
    expected_revision: &str,
    fallback: &str,
) -> Result<Artifact, String> {
    let current = get_artifact(conn, id)?.ok_or_else(|| "产物不存在".to_string())?;
    if current.publication != "published" {
        return Err("只能编辑当前已发布的产物".to_string());
    }
    if current.revision != expected_revision {
        return Err("产物版本已变化，请刷新后重试".to_string());
    }
    let fallback = fallback.trim();
    if fallback.is_empty() {
        return Err("产物内容不能为空".to_string());
    }
    if fallback.chars().count() > MAX_FALLBACK_CHARS {
        return Err(format!("产物内容超过 {MAX_FALLBACK_CHARS} 字符上限"));
    }
    let new_artifact_id = new_id("art");
    let revision = next_revision(&current.revision);
    let now = now_millis();
    let content_json = serde_json::to_string(&current.content)
        .map_err(|error| format!("序列化产物内容失败：{error}"))?;
    let mut provenance = match current.provenance.clone() {
        Value::Object(map) => map,
        _ => serde_json::Map::new(),
    };
    provenance.insert("editedBy".to_string(), json!("user"));
    provenance.insert("editedFrom".to_string(), json!(current.id));
    provenance.insert("editedAt".to_string(), json!(now));
    let provenance_json = serde_json::to_string(&Value::Object(provenance))
        .map_err(|error| format!("序列化产物来源失败：{error}"))?;
    crate::db::with_transaction(conn, |tx| {
        tx.execute(
            "INSERT INTO artifacts
                (id, kind, title, owner_kind, owner_id, revision, content_schema_id,
                 content_schema_version, content_json, fallback_media_type, fallback_text,
                 provenance_json, publication, freshness, plugin_id, proposal_id,
                 created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12,
                     'published', ?13, ?14, NULL, ?15, ?15)",
            params![
                new_artifact_id,
                current.kind,
                current.title,
                current.owner_kind,
                current.owner_id,
                revision,
                current.content_schema_id,
                current.content_schema_version,
                content_json,
                current.fallback_media_type,
                fallback,
                provenance_json,
                current.freshness,
                current.plugin_id,
                now
            ],
        )
        .map_err(|error| format!("写入产物新版本失败：{error}"))?;
        tx.execute(
            "UPDATE artifacts SET publication = 'archived', updated_at = ?2 WHERE id = ?1",
            params![current.id, now],
        )
        .map_err(|error| format!("归档旧产物失败：{error}"))?;
        record_event(
            tx,
            Some(&new_artifact_id),
            None,
            "revised",
            Some("user_edit"),
        )?;
        Ok(())
    })?;
    get_artifact(conn, &new_artifact_id)?.ok_or_else(|| "编辑后读取产物失败".to_string())
}

/// 来源内容被整体替换后，把该归属下仍为 current 的已发布产物标记为 stale。
/// 只处理 book/project；library/plugin 没有可替换的来源快照。
#[cfg(test)]
fn mark_owner_stale(conn: &Connection, owner_kind: &str, owner_id: &str) -> Result<usize, String> {
    mark_owner_stale_reason(conn, owner_kind, owner_id, "owner_replace")
}

fn mark_owner_stale_reason(
    conn: &Connection,
    owner_kind: &str,
    owner_id: &str,
    reason: &str,
) -> Result<usize, String> {
    if owner_kind != "book" && owner_kind != "project" {
        return Err(format!("不支持的产物归属类型：{owner_kind}"));
    }
    if owner_id.trim().is_empty() {
        return Err("产物归属 id 不能为空".to_string());
    }
    crate::db::with_transaction(conn, |tx| {
        let ids = {
            let mut statement = tx
                .prepare(
                    "SELECT id FROM artifacts
                     WHERE owner_kind = ?1 AND owner_id = ?2
                       AND publication = 'published' AND freshness = 'current'",
                )
                .map_err(|error| format!("准备过期产物查询失败：{error}"))?;
            let mapped = statement
                .query_map(params![owner_kind, owner_id], |row| row.get(0))
                .map_err(|error| format!("查询待过期产物失败：{error}"))?;
            mapped
                .collect::<rusqlite::Result<Vec<String>>>()
                .map_err(|error| format!("读取待过期产物失败：{error}"))?
        };
        let changed = tx
            .execute(
                "UPDATE artifacts
                 SET freshness = 'stale', updated_at = ?1
                 WHERE owner_kind = ?2 AND owner_id = ?3
                   AND publication = 'published' AND freshness = 'current'",
                params![now_millis(), owner_kind, owner_id],
            )
            .map_err(|error| format!("标记产物过期失败：{error}"))?;
        for id in ids {
            record_event(tx, Some(&id), None, "marked_stale", Some(reason))?;
        }
        Ok(changed)
    })
}

/**
 * 替换章节/切分前后各取一次签名，只有来源确实变化时才标记 stale。
 * before 为空说明替换前本就无来源，不构成过期理由。
 */
pub fn mark_stale_after_replace(
    conn: &Connection,
    owner_kind: &str,
    owner_id: &str,
    before: &[String],
    after: &[String],
) -> Result<usize, String> {
    if before.is_empty() || before == after {
        return Ok(0);
    }
    mark_owner_stale_reason(conn, owner_kind, owner_id, "chapter_replace")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&conn).unwrap();
        conn.execute(
            "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
             VALUES ('book-1', '测试书', 'epub', 'hash-1', 'a.epub', 1)",
            [],
        )
        .unwrap();
        conn
    }

    fn input(owner: ArtifactOwner) -> ArtifactProposalInput {
        ArtifactProposalInput {
            plugin_id: "com.example.compare".to_string(),
            plugin_version: "1.0.0".to_string(),
            kind: "example.compare-table".to_string(),
            title: "对照表".to_string(),
            owner,
            content: json!({"rows": [{"book": "A", "claim": "x"}]}),
            content_schema: ArtifactContentSchema {
                id: "example.compare-table".to_string(),
                version: 1,
            },
            fallback_media_type: "text/markdown".to_string(),
            fallback: "# 对照表\n\n- A: x".to_string(),
            evidence_refs: vec!["chunk-1".to_string()],
            skill_ref: Some("builtin.compare".to_string()),
            run_id: Some("run-1".to_string()),
        }
    }

    #[test]
    fn propose_binds_host_identity_and_rejects_bad_owner() {
        let conn = setup();
        let saved = propose(
            &conn,
            &input(ArtifactOwner {
                kind: "book".to_string(),
                id: Some("book-1".to_string()),
            }),
        )
        .unwrap();
        assert_eq!(saved.plugin_id, "com.example.compare");
        assert_eq!(saved.status, "draft");
        assert_eq!(saved.revision, "1");
        assert_eq!(saved.input_hash.len(), 64);

        let missing = propose(
            &conn,
            &input(ArtifactOwner {
                kind: "book".to_string(),
                id: Some("book-x".to_string()),
            }),
        );
        assert!(missing.unwrap_err().contains("书籍不存在"));
        let wrong = propose(
            &conn,
            &input(ArtifactOwner {
                kind: "plugin".to_string(),
                id: Some("other.plugin".to_string()),
            }),
        );
        assert!(wrong.unwrap_err().contains("当前插件"));
        let library = propose(
            &conn,
            &input(ArtifactOwner {
                kind: "library".to_string(),
                id: Some("x".to_string()),
            }),
        );
        assert!(library.unwrap_err().contains("不能带 id"));
    }

    #[test]
    fn propose_enforces_quota_and_content_limits() {
        let conn = setup();
        let owner = ArtifactOwner {
            kind: "book".to_string(),
            id: Some("book-1".to_string()),
        };
        for _ in 0..MAX_OPEN_PROPOSALS {
            propose(&conn, &input(owner.clone())).unwrap();
        }
        let blocked = propose(&conn, &input(owner.clone()));
        assert!(blocked.unwrap_err().contains("上限"));

        let mut huge = input(owner);
        huge.content = json!({ "text": "x".repeat(MAX_CONTENT_BYTES) });
        assert!(propose(&conn, &huge).unwrap_err().contains("256KB"));
    }

    #[test]
    fn commit_requires_matching_confirmation_and_is_idempotent() {
        let conn = setup();
        let owner = ArtifactOwner {
            kind: "book".to_string(),
            id: Some("book-1".to_string()),
        };
        let proposal = propose(&conn, &input(owner)).unwrap();
        let requested = request_commit(&conn, &proposal.plugin_id, &proposal.id, "1").unwrap();
        assert_eq!(requested.status, "commit_requested");

        assert!(commit_proposal(
            &conn,
            &proposal.plugin_id,
            &proposal.id,
            "2",
            &proposal.input_hash
        )
        .unwrap_err()
        .contains("版本"));
        assert!(commit_proposal(
            &conn,
            &proposal.plugin_id,
            &proposal.id,
            "1",
            &"0".repeat(64)
        )
        .unwrap_err()
        .contains("确认失效"));

        let committed = commit_proposal(
            &conn,
            &proposal.plugin_id,
            &proposal.id,
            "1",
            &proposal.input_hash,
        )
        .unwrap();
        assert_eq!(committed.status, "committed");
        assert!(committed.artifact_id.is_some());

        let again = commit_proposal(
            &conn,
            &proposal.plugin_id,
            &proposal.id,
            "1",
            &proposal.input_hash,
        )
        .unwrap();
        assert_eq!(again.artifact_id, committed.artifact_id);
        assert_eq!(list_artifacts(&conn, 10).unwrap().len(), 1);
    }

    #[test]
    fn proposals_are_isolated_per_plugin_and_host_can_list_pending() {
        let conn = setup();
        let owner = ArtifactOwner {
            kind: "book".to_string(),
            id: Some("book-1".to_string()),
        };
        let proposal = propose(&conn, &input(owner)).unwrap();
        assert!(get_proposal(&conn, "other.plugin", &proposal.id)
            .unwrap()
            .is_none());
        assert!(request_commit(&conn, "other.plugin", &proposal.id, "1").is_err());

        let pending = list_proposals(
            &conn,
            None,
            &["draft".to_string(), "commit_requested".to_string()],
            10,
        )
        .unwrap();
        assert_eq!(pending.len(), 1);
        assert!(discard_proposal(&conn, &proposal.plugin_id, &proposal.id).unwrap());
        assert_eq!(
            list_proposals(&conn, None, &["draft".to_string()], 10)
                .unwrap()
                .len(),
            0
        );
        assert!(list_artifacts(&conn, 10).unwrap().is_empty());
    }

    #[test]
    fn published_artifact_survives_plugin_data_cleanup() {
        let conn = setup();
        let owner = ArtifactOwner {
            kind: "book".to_string(),
            id: Some("book-1".to_string()),
        };
        let proposal = propose(&conn, &input(owner)).unwrap();
        commit_proposal(
            &conn,
            &proposal.plugin_id,
            &proposal.id,
            "1",
            &proposal.input_hash,
        )
        .unwrap();
        crate::learning_records::cleanup_records(&conn, &proposal.plugin_id, true).unwrap();
        let artifacts = list_artifacts(&conn, 10).unwrap();
        assert_eq!(artifacts.len(), 1);
        assert_eq!(artifacts[0].fallback, "# 对照表\n\n- A: x");
    }

    #[test]
    fn audit_log_records_commit_discard_and_stale_marks() {
        let conn = setup();
        let owner = || ArtifactOwner {
            kind: "book".to_string(),
            id: Some("book-1".to_string()),
        };
        let proposal_id = publish(&conn, owner());

        let events = list_events(&conn, None, 10).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event, "committed");
        assert_eq!(events[0].proposal_id.as_deref(), Some(proposal_id.as_str()));
        assert_eq!(events[0].reason, None);
        let artifact_id = events[0]
            .artifact_id
            .clone()
            .expect("发布日志应回填产物 id");
        assert_eq!(list_events(&conn, Some(&artifact_id), 10).unwrap().len(), 1);

        assert_eq!(
            mark_stale_after_replace(
                &conn,
                "book",
                "book-1",
                &["a".to_string()],
                &["b".to_string()]
            )
            .unwrap(),
            1
        );
        let events = list_events(&conn, None, 10).unwrap();
        assert_eq!(events[0].event, "marked_stale");
        assert_eq!(events[0].reason.as_deref(), Some("chapter_replace"));
        assert_eq!(events[0].artifact_id.as_deref(), Some(artifact_id.as_str()));

        // 已 stale 的产物不会重复标记，也不再追加日志。
        assert_eq!(mark_owner_stale(&conn, "book", "book-1").unwrap(), 0);
        assert_eq!(list_events(&conn, None, 10).unwrap().len(), 2);

        let proposal = propose(&conn, &input(owner())).unwrap();
        assert!(discard_proposal(&conn, &proposal.plugin_id, &proposal.id).unwrap());
        let latest = list_events(&conn, None, 1).unwrap();
        assert_eq!(latest.len(), 1);
        assert_eq!(latest[0].event, "discarded");
        assert_eq!(latest[0].proposal_id.as_deref(), Some(proposal.id.as_str()));

        // 重复丢弃不追加。
        assert!(!discard_proposal(&conn, &proposal.plugin_id, &proposal.id).unwrap());
        assert_eq!(list_events(&conn, None, 10).unwrap().len(), 3);
    }

    #[test]
    fn host_edit_creates_new_revision_and_archives_previous() {
        let conn = setup();
        seed_chunks(&conn, &[("book-1:0#0", "原文一")]);
        let owner = || ArtifactOwner {
            kind: "book".to_string(),
            id: Some("book-1".to_string()),
        };
        let mut seeded = input(owner());
        seeded.evidence_refs = vec!["book-1:0#0".to_string()];
        publish_input(&conn, seeded);

        let original = list_artifacts(&conn, 10).unwrap().remove(0);
        let snapshot = original
            .provenance
            .get("evidenceSnapshot")
            .cloned()
            .expect("发布时应写证据快照");

        assert!(revise_artifact(&conn, &original.id, "9", "改过")
            .unwrap_err()
            .contains("版本"));
        assert!(revise_artifact(&conn, &original.id, "1", "   ")
            .unwrap_err()
            .contains("不能为空"));

        let revised =
            revise_artifact(&conn, &original.id, "1", "# 对照表\n\n- A: x（人工修订）").unwrap();
        assert_eq!(revised.revision, "2");
        assert_eq!(revised.fallback, "# 对照表\n\n- A: x（人工修订）");
        assert_eq!(revised.freshness, "current");
        assert_eq!(revised.owner_id.as_deref(), Some("book-1"));
        assert_eq!(revised.plugin_id, original.plugin_id);
        assert_eq!(revised.content, original.content);
        assert_eq!(revised.provenance.get("editedBy"), Some(&json!("user")));
        assert_eq!(
            revised.provenance.get("editedFrom"),
            Some(&json!(original.id))
        );
        assert_eq!(revised.provenance.get("evidenceSnapshot"), Some(&snapshot));

        // 旧版本归档后不再出现在列表与助手发现里，新版本继续可编辑。
        let listed = list_artifacts(&conn, 10).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, revised.id);
        assert_eq!(
            get_artifact(&conn, &original.id)
                .unwrap()
                .unwrap()
                .publication,
            "archived"
        );
        assert!(revise_artifact(&conn, &original.id, "1", "再来一次")
            .unwrap_err()
            .contains("已发布"));

        let events = list_events(&conn, Some(&revised.id), 10).unwrap();
        assert_eq!(events[0].event, "revised");
        assert_eq!(events[0].reason.as_deref(), Some("user_edit"));
        // 编辑后仍能看到上一版的「保存」记录：沿 provenance.editedFrom 串联祖先事件。
        assert!(events.iter().any(|event| {
            event.event == "committed" && event.artifact_id.as_deref() == Some(original.id.as_str())
        }));

        // 反查旧版只拿到它自己的历史，不会串到新版的人工编辑事件。
        let old_events = list_events(&conn, Some(&original.id), 10).unwrap();
        assert!(old_events.iter().all(|event| event.event != "revised"));
    }

    #[test]
    fn host_edit_keeps_stale_freshness_after_source_change() {
        let conn = setup();
        let owner = ArtifactOwner {
            kind: "book".to_string(),
            id: Some("book-1".to_string()),
        };
        publish(&conn, owner);
        mark_owner_stale(&conn, "book", "book-1").unwrap();
        let stale = list_artifacts(&conn, 10).unwrap().remove(0);
        let revised = revise_artifact(&conn, &stale.id, "1", "编辑但来源仍变过").unwrap();
        assert_eq!(revised.freshness, "stale");
    }

    fn publish(conn: &Connection, owner: ArtifactOwner) -> String {
        publish_input(conn, input(owner))
    }

    fn publish_input(conn: &Connection, proposal_input: ArtifactProposalInput) -> String {
        let proposal = propose(conn, &proposal_input).unwrap();
        commit_proposal(
            conn,
            &proposal.plugin_id,
            &proposal.id,
            "1",
            &proposal.input_hash,
        )
        .unwrap();
        proposal.id
    }

    fn seed_chunks(conn: &Connection, chunks: &[(&str, &str)]) {
        for (id, text) in chunks {
            conn.execute(
                "INSERT INTO chunks
                    (id, book_id, chapter_id, cfi, text, char_start, char_end,
                     split_version, model_version)
                 VALUES (?1, 'book-1', NULL, NULL, ?2, 0, ?3, 1, 'm1')",
                params![id, text, text.chars().count() as i64],
            )
            .unwrap();
        }
    }

    #[test]
    fn chunk_reindex_marks_only_artifacts_whose_evidence_changed() {
        let conn = setup();
        seed_chunks(&conn, &[("book-1:0#0", "原文一"), ("book-1:0#1", "原文二")]);
        let owner = || ArtifactOwner {
            kind: "book".to_string(),
            id: Some("book-1".to_string()),
        };
        let mut refs_a = input(owner());
        refs_a.evidence_refs = vec!["book-1:0#0".to_string()];
        let mut refs_b = input(owner());
        refs_b.evidence_refs = vec!["book-1:0#1".to_string()];
        publish_input(&conn, refs_a);
        publish_input(&conn, refs_b);

        let artifact_of = |conn: &Connection, evidence: &str| {
            list_artifacts(conn, 10)
                .unwrap()
                .into_iter()
                .find(|artifact| {
                    artifact
                        .provenance
                        .get("evidenceRefs")
                        .and_then(Value::as_array)
                        .map(|refs| refs.iter().any(|item| item == evidence))
                        .unwrap_or(false)
                })
                .unwrap()
        };
        assert!(artifact_of(&conn, "book-1:0#0")
            .provenance
            .get("evidenceSnapshot")
            .and_then(|snapshot| snapshot.get("book-1:0#0"))
            .is_some_and(Value::is_string));

        conn.execute(
            "UPDATE chunks SET text = '原文一（修订）' WHERE id = 'book-1:0#0'",
            [],
        )
        .unwrap();
        assert_eq!(propagate_chunk_reindex(&conn, "book-1").unwrap(), 1);
        assert_eq!(artifact_of(&conn, "book-1:0#0").freshness, "stale");
        assert_eq!(artifact_of(&conn, "book-1:0#1").freshness, "current");
        let latest = list_events(&conn, None, 1).unwrap();
        assert_eq!(latest[0].event, "marked_stale");
        assert_eq!(latest[0].reason.as_deref(), Some("chunk_reindex"));

        // 没有可解析快照的产物无法核验，按保守策略标记过期。
        let mut external = input(owner());
        external.evidence_refs = vec!["wiki/concepts/x.md".to_string()];
        publish_input(&conn, external);
        assert_eq!(propagate_chunk_reindex(&conn, "book-1").unwrap(), 1);
        assert_eq!(artifact_of(&conn, "wiki/concepts/x.md").freshness, "stale");
    }

    fn freshness_by_owner(conn: &Connection) -> std::collections::BTreeMap<String, String> {
        list_artifacts(conn, 10)
            .unwrap()
            .into_iter()
            .map(|artifact| {
                (
                    format!(
                        "{}:{}",
                        artifact.owner_kind,
                        artifact.owner_id.unwrap_or_default()
                    ),
                    artifact.freshness,
                )
            })
            .collect()
    }

    #[test]
    fn source_replace_marks_only_that_owners_published_artifacts_stale() {
        let conn = setup();
        conn.execute(
            "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
             VALUES ('book-2', '另一本', 'epub', 'hash-2', 'b.epub', 1)",
            [],
        )
        .unwrap();
        publish(
            &conn,
            ArtifactOwner {
                kind: "book".to_string(),
                id: Some("book-1".to_string()),
            },
        );
        publish(
            &conn,
            ArtifactOwner {
                kind: "book".to_string(),
                id: Some("book-2".to_string()),
            },
        );
        publish(
            &conn,
            ArtifactOwner {
                kind: "library".to_string(),
                id: None,
            },
        );

        // 内容未变、或替换前无来源，都不是过期理由
        let same = vec!["b1:0:abc".to_string()];
        assert_eq!(
            mark_stale_after_replace(&conn, "book", "book-1", &same, &same).unwrap(),
            0
        );
        assert_eq!(
            mark_stale_after_replace(&conn, "book", "book-1", &[], &same).unwrap(),
            0
        );

        let changed = vec!["b1:0:def".to_string()];
        assert_eq!(
            mark_stale_after_replace(&conn, "book", "book-1", &same, &changed).unwrap(),
            1
        );
        let freshness = freshness_by_owner(&conn);
        assert_eq!(freshness["book:book-1"], "stale");
        assert_eq!(freshness["book:book-2"], "current");
        assert_eq!(freshness["library:"], "current");

        // 已 stale 不重复计数，重复替换不改变其他归属
        assert_eq!(mark_owner_stale(&conn, "book", "book-1").unwrap(), 0);
        assert!(mark_owner_stale(&conn, "library", "").is_err());
        assert!(mark_owner_stale(&conn, "book", " ").is_err());
    }
}

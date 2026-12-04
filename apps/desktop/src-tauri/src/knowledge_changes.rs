//! 知识变更单：预览、应用、撤销与冲突检测/解决。
//!
//! 设计要点（TECHNICAL §9）：
//! - 写入口只有类型化 changeset，未知 op / 未知 scope 直接拒绝，书内文本不会被解释成 op；
//! - 预览只读（唯一的写是插入 `knowledge_changes` 预览行），返回影响面与基线哈希；
//! - 应用单事务，每个实际执行的操作写一行 `tool_audit`（`undo_json` 保存反向操作）；
//! - 撤销按审计行逆序执行反向操作，全部成功才提交；
//! - 冲突检测按 `detection_key` 幂等，已解决的行不会被重新打开。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

/// 基线不一致：重新预览后再应用。
pub(crate) const ERR_STALE_BASE: &str = "stale_base";
/// 批量或高风险变更必须显式确认。
pub(crate) const ERR_CONFIRM_REQUIRED: &str = "confirmation_required";

const MAX_OPS: usize = 50;
const CONFIRM_OP_COUNT: usize = 11;
const MAX_CONTENT: usize = 200_000;
const SCOPES: [&str; 3] = ["book", "domain", "library"];
const RESOLUTION_KINDS: [&str; 5] = [
    "prefer_source",
    "merge_entities",
    "mark_scope",
    "dismiss",
    "edit_card",
];
/// 只能单向成立的关系类型；双向同时出现视为矛盾。
#[cfg(test)]
const ASYMMETRIC_RELATIONS: [&str; 6] = [
    "part_of",
    "depends_on",
    "causes",
    "instance_of",
    "subset_of",
    "prerequisite_of",
];

/// 关系类型偏好集合与同义词，与 packages/knowledge `PREFERRED_RELATION_TYPES` 保持一致。
const PREFERRED_RELATION_TYPES: [&str; 8] = [
    "前置", "包含", "对比", "因果", "应用", "协作", "风险", "扩展",
];
const RELATION_TYPE_SYNONYMS: [(&str, &str); 88] = [
    ("前置", "前置"),
    ("前提", "前置"),
    ("前序", "前置"),
    ("先于", "前置"),
    ("prerequisite", "前置"),
    ("prerequisites", "前置"),
    ("requires", "前置"),
    ("require", "前置"),
    ("包含", "包含"),
    ("包括", "包含"),
    ("涵盖", "包含"),
    ("含有", "包含"),
    ("contains", "包含"),
    ("contain", "包含"),
    ("includes", "包含"),
    ("include", "包含"),
    ("has_part", "包含"),
    ("对比", "对比"),
    ("比较", "对比"),
    ("对照", "对比"),
    ("区别", "对比"),
    ("异同", "对比"),
    ("compare", "对比"),
    ("compares", "对比"),
    ("contrast", "对比"),
    ("versus", "对比"),
    ("vs", "对比"),
    ("difference", "对比"),
    ("因果", "因果"),
    ("导致", "因果"),
    ("引起", "因果"),
    ("造成", "因果"),
    ("产生", "因果"),
    ("因此", "因果"),
    ("cause", "因果"),
    ("causes", "因果"),
    ("leads_to", "因果"),
    ("results_in", "因果"),
    ("implies", "因果"),
    ("imply", "因果"),
    ("应用", "应用"),
    ("用于", "应用"),
    ("用例", "应用"),
    ("实践", "应用"),
    ("运用", "应用"),
    ("apply", "应用"),
    ("applies", "应用"),
    ("application", "应用"),
    ("used_for", "应用"),
    ("uses", "应用"),
    ("协作", "协作"),
    ("协同", "协作"),
    ("配合", "协作"),
    ("衔接", "协作"),
    ("搭档", "协作"),
    ("联动", "协作"),
    ("搭配", "协作"),
    ("collaboration", "协作"),
    ("collaborates", "协作"),
    ("cooperation", "协作"),
    ("cooperates", "协作"),
    ("works_with", "协作"),
    ("pairs_with", "协作"),
    ("风险", "风险"),
    ("失败", "风险"),
    ("陷阱", "风险"),
    ("坑", "风险"),
    ("反例", "风险"),
    ("失控", "风险"),
    ("过载", "风险"),
    ("隐患", "风险"),
    ("代价", "风险"),
    ("risk", "风险"),
    ("risks", "风险"),
    ("failure", "风险"),
    ("pitfall", "风险"),
    ("tradeoff", "风险"),
    ("扩展", "扩展"),
    ("延伸", "扩展"),
    ("拓展", "扩展"),
    ("补充", "扩展"),
    ("补足", "扩展"),
    ("深入", "扩展"),
    ("extension", "扩展"),
    ("extends", "扩展"),
    ("extend", "扩展"),
    ("supplements", "扩展"),
    ("builds_on", "扩展"),
];

// ---------------------------------------------------------------------------
// 类型化 op（TECHNICAL §9.2 白名单）
// ---------------------------------------------------------------------------

fn default_role() -> String {
    "core".to_string()
}

fn default_weight() -> f64 {
    1.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpBook {
    pub id: String,
    #[serde(default = "default_role")]
    pub role: String,
    #[serde(default = "default_weight")]
    pub weight: f64,
}

/// 变更单操作。`op` 为 serde tag，未知取值反序列化失败（直接拒绝）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op")]
pub enum ChangeOp {
    #[serde(rename = "domain.create")]
    DomainCreate {
        name: String,
        #[serde(default)]
        description: String,
        #[serde(default)]
        rules: Option<Value>,
        #[serde(default)]
        books: Vec<OpBook>,
    },
    #[serde(rename = "domain.update")]
    DomainUpdate { domain: String, patch: Value },
    #[serde(rename = "domain.archive")]
    DomainArchive { domain: String },
    #[serde(rename = "domain.add_books")]
    DomainAddBooks { domain: String, books: Vec<OpBook> },
    #[serde(rename = "domain.remove_books")]
    DomainRemoveBooks {
        domain: String,
        #[serde(rename = "bookIds")]
        book_ids: Vec<String>,
    },
    #[serde(rename = "domain.pin_concepts")]
    DomainPinConcepts {
        domain: String,
        mode: String,
        entities: Vec<String>,
    },
    #[serde(rename = "topic.rename")]
    TopicRename { topic: String, title: String },
    #[serde(rename = "topic.merge")]
    TopicMerge {
        #[serde(rename = "sourceTopics")]
        source_topics: Vec<String>,
        #[serde(rename = "targetTopic")]
        target_topic: String,
    },
    #[serde(rename = "entity.merge")]
    EntityMerge { source: String, target: String },
    #[serde(rename = "entity.split")]
    EntitySplit {
        entity: String,
        #[serde(rename = "newName")]
        new_name: String,
        #[serde(default)]
        aliases: Vec<String>,
        #[serde(default)]
        sources: Vec<String>,
        #[serde(default)]
        cards: Vec<String>,
    },
    #[serde(rename = "entity.update")]
    EntityUpdate {
        entity: String,
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        aliases: Option<Vec<String>>,
        #[serde(default)]
        description: Option<String>,
    },
    #[serde(rename = "relation.upsert")]
    RelationUpsert {
        src: String,
        dst: String,
        #[serde(rename = "type")]
        kind: String,
        weight: f64,
        provenance: Value,
    },
    #[serde(rename = "relation.delete")]
    RelationDelete {
        #[serde(rename = "relationId")]
        relation_id: String,
    },
    #[serde(rename = "page.update")]
    PageUpdate {
        scope: String,
        #[serde(rename = "ownerId")]
        owner_id: String,
        path: String,
        content: String,
        #[serde(rename = "baseHash")]
        base_hash: String,
    },
    #[serde(rename = "concept_card.upsert")]
    ConceptCardUpsert {
        entity: String,
        book: String,
        definition: String,
        #[serde(default)]
        points: Vec<String>,
        #[serde(default)]
        cfis: Vec<String>,
    },
    #[serde(rename = "compile.start")]
    CompileStart {
        scope: String,
        #[serde(rename = "ownerId")]
        owner_id: String,
    },
}

impl ChangeOp {
    pub(crate) fn name(&self) -> &'static str {
        match self {
            ChangeOp::DomainCreate { .. } => "domain.create",
            ChangeOp::DomainUpdate { .. } => "domain.update",
            ChangeOp::DomainArchive { .. } => "domain.archive",
            ChangeOp::DomainAddBooks { .. } => "domain.add_books",
            ChangeOp::DomainRemoveBooks { .. } => "domain.remove_books",
            ChangeOp::DomainPinConcepts { .. } => "domain.pin_concepts",
            ChangeOp::TopicRename { .. } => "topic.rename",
            ChangeOp::TopicMerge { .. } => "topic.merge",
            ChangeOp::EntityMerge { .. } => "entity.merge",
            ChangeOp::EntitySplit { .. } => "entity.split",
            ChangeOp::EntityUpdate { .. } => "entity.update",
            ChangeOp::RelationUpsert { .. } => "relation.upsert",
            ChangeOp::RelationDelete { .. } => "relation.delete",
            ChangeOp::PageUpdate { .. } => "page.update",
            ChangeOp::ConceptCardUpsert { .. } => "concept_card.upsert",
            ChangeOp::CompileStart { .. } => "compile.start",
        }
    }

    /// 四类破坏性操作：确认界面必须红色分区并单独勾选。
    pub(crate) fn is_high_risk(&self) -> bool {
        matches!(
            self,
            ChangeOp::DomainRemoveBooks { .. }
                | ChangeOp::EntityMerge { .. }
                | ChangeOp::EntitySplit { .. }
                | ChangeOp::RelationDelete { .. }
        )
    }

    /// K4-3 起除概念卡 upsert 外的白名单 op 全部落库；未知 op 在反序列化阶段已被拒绝。
    pub(crate) fn is_enabled_v1(&self) -> bool {
        !matches!(self, ChangeOp::ConceptCardUpsert { .. })
    }
}

// ---------------------------------------------------------------------------
// 预览 / 应用 / 撤销的数据结构
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewRequest {
    pub title: String,
    #[serde(default)]
    pub intent: String,
    #[serde(default = "default_actor")]
    pub actor: String,
    pub scope: String,
    #[serde(default)]
    pub owner_id: String,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub message_id: Option<String>,
    pub ops: Vec<ChangeOp>,
}

fn default_actor() -> String {
    "user".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Impact {
    pub pages: i64,
    pub books: i64,
    pub entities: i64,
    pub relations_need_review: i64,
    pub topics: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub id: String,
    pub ops_hash: String,
    pub impact: Impact,
    pub base_hash: String,
    pub requires_confirm: bool,
    pub warnings: Vec<String>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyResult {
    pub id: String,
    pub status: String,
    pub applied_ops: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RevertResult {
    pub id: String,
    pub status: String,
    pub reverted_ops: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BaseItem {
    key: String,
    hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BaseSnapshot {
    hash: String,
    items: Vec<BaseItem>,
}

/// 反向操作。审计行 `undo_json` 保存其中一种。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "undo")]
enum UndoAction {
    #[serde(rename = "domain.delete")]
    DomainDelete { id: String },
    #[serde(rename = "domain.restore")]
    DomainRestore {
        id: String,
        name: String,
        description: String,
        rules_json: String,
        status: String,
        updated_at: i64,
    },
    #[serde(rename = "domain.books")]
    DomainBooks {
        domain: String,
        added: Vec<BookUndo>,
        updated: Vec<BookUndo>,
    },
    #[serde(rename = "domain.concepts")]
    DomainConcepts {
        domain: String,
        previous: Vec<ConceptUndo>,
        created: Vec<String>,
    },
    #[serde(rename = "page.restore")]
    PageRestore {
        page: String,
        content: String,
        version: i64,
        stale: i64,
        updated_at: i64,
        applied_hash: String,
    },
    #[serde(rename = "job.cancel")]
    JobCancel { table: String, id: String },
    #[serde(rename = "domain.status")]
    DomainStatus {
        id: String,
        status: String,
        updated_at: i64,
    },
    #[serde(rename = "domain.books_removed")]
    DomainBooksRemoved {
        domain: String,
        books: Vec<BookRowUndo>,
    },
    #[serde(rename = "topic.rename")]
    TopicRename {
        topic: String,
        title: String,
        version: i64,
        updated_at: i64,
    },
    #[serde(rename = "topic.merge")]
    TopicMerge {
        target: String,
        target_before: TopicRowUndo,
        removed: Vec<TopicRowUndo>,
        pages: Vec<PageTopicUndo>,
    },
    #[serde(rename = "entity.merge")]
    EntityMerge {
        source: String,
        target: String,
        sources: Vec<SourceUndo>,
        added_sources: Vec<SourceUndo>,
        relations: Vec<RelationRowUndo>,
        concepts: Vec<PinUndo>,
    },
    #[serde(rename = "entity.split")]
    EntitySplitUndo {
        new_entity: String,
        entity: String,
        sources: Vec<SourceUndo>,
        cards: Vec<CardUndo>,
    },
    #[serde(rename = "entity.restore")]
    EntityRestore {
        entity: String,
        name: String,
        aliases_json: String,
        description: Option<String>,
        updated_at: i64,
    },
    #[serde(rename = "relation.upsert")]
    RelationUpsert {
        src: String,
        dst: String,
        kind: String,
        previous: Option<RelationRowUndo>,
    },
    #[serde(rename = "relation.restore")]
    RelationRestore { row: RelationRowUndo },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BookRowUndo {
    book: String,
    role: String,
    weight: f64,
    added_by: String,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SourceUndo {
    entity: String,
    book: String,
    first_cfi: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RelationRowUndo {
    id: String,
    src: String,
    dst: String,
    kind: String,
    weight: f64,
    provenance_json: String,
    version: i64,
    created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PinUndo {
    domain: String,
    entity: String,
    mode: String,
    note: Option<String>,
    created_by: String,
    created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CardUndo {
    card: String,
    book: String,
    version: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct TopicRowUndo {
    id: String,
    domain: String,
    slug: String,
    title: String,
    summary: String,
    entity_ids_json: String,
    book_ids_json: String,
    weight: f64,
    version: i64,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PageTopicUndo {
    page: String,
    topic: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BookUndo {
    book: String,
    role: String,
    weight: f64,
    updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ConceptUndo {
    entity: String,
    mode: String,
    note: Option<String>,
    created_at: i64,
}

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

fn hash_text(value: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(value.as_bytes());
    hex::encode(hasher.finalize())
}

/// 页面基线哈希：对页面正文做稳定 sha256，供 `page.update.baseHash` 使用。
pub(crate) fn page_content_hash(content: &str) -> String {
    hash_text(content)
}

fn new_id(prefix: &str) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let counter = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!(
        "{prefix}:{}-{}-{counter}",
        crate::now_millis(),
        std::process::id()
    )
}

fn valid_id(value: &str) -> bool {
    valid_text(value, 200)
}

fn valid_text(value: &str, max: usize) -> bool {
    !value.trim().is_empty() && value.chars().count() <= max && !value.contains('\0')
}

fn validate_scope(scope: &str) -> Result<(), String> {
    if SCOPES.contains(&scope) {
        Ok(())
    } else {
        Err(format!("未知 scope：{scope}"))
    }
}

/// 关系类型规整：去空白 → 英文小写 → 同义词映射；未知类型保留规整后的键。
fn normalize_relation_type(value: &str) -> String {
    let key: String = value
        .chars()
        .filter(|ch| !ch.is_whitespace())
        .flat_map(char::to_lowercase)
        .collect();
    for (synonym, preferred) in RELATION_TYPE_SYNONYMS {
        if key == *synonym {
            return preferred.to_string();
        }
    }
    key
}

fn relation_type_is_preferred(value: &str) -> bool {
    PREFERRED_RELATION_TYPES.contains(&value)
}

/// 出处必须非空：数组/对象不能为空，字符串不能全是空白，null 直接拒绝。
fn provenance_is_empty(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::String(text) => text.trim().is_empty(),
        Value::Array(items) => items.is_empty(),
        Value::Object(map) => map.is_empty(),
        _ => false,
    }
}

fn provenance_text(value: &Value) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "null".to_string())
}

/// 合并两条关系的出处：数组合并去重、对象按键合并（新值覆盖），其余取非空的一方。
fn merge_provenance(existing: &str, incoming: &str) -> String {
    let left: Value = serde_json::from_str(existing).unwrap_or(Value::Null);
    let right: Value = serde_json::from_str(incoming).unwrap_or(Value::Null);
    match (left, right) {
        (Value::Array(mut left), Value::Array(right)) => {
            for item in right {
                if !left.contains(&item) {
                    left.push(item);
                }
            }
            provenance_text(&Value::Array(left))
        }
        (Value::Object(mut left), Value::Object(right)) => {
            for (key, value) in right {
                left.insert(key, value);
            }
            provenance_text(&Value::Object(left))
        }
        (Value::Null, other) | (other, Value::Null) => provenance_text(&other),
        (left, right) => {
            if left.is_object() || left.is_array() {
                provenance_text(&left)
            } else {
                provenance_text(&right)
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 预览
// ---------------------------------------------------------------------------

pub(crate) fn preview_changes(
    conn: &Connection,
    request: &PreviewRequest,
) -> Result<Preview, String> {
    validate_scope(&request.scope)?;
    if !valid_text(&request.title, 200) {
        return Err("变更单标题不合法".to_string());
    }
    if request.intent.chars().count() > 2000 || request.intent.contains('\0') {
        return Err("变更意图过长或含非法字符".to_string());
    }
    if !matches!(request.actor.as_str(), "user" | "assistant") {
        return Err("未知 actor".to_string());
    }
    if request.scope != "library" && !valid_id(&request.owner_id) {
        return Err("缺少变更范围 ownerId".to_string());
    }
    if request.ops.is_empty() {
        return Err("变更单没有操作".to_string());
    }
    if request.ops.len() > MAX_OPS {
        return Err(format!("单次变更最多 {MAX_OPS} 条操作"));
    }

    let mut keys: BTreeSet<String> = BTreeSet::new();
    let mut warnings: Vec<String> = Vec::new();
    for op in &request.ops {
        validate_op_payload(op)?;
        for key in op_base_keys(conn, op)? {
            keys.insert(key);
        }
        if op.is_high_risk() {
            warnings.push(format!("高风险操作：{}", op.name()));
        } else if !op.is_enabled_v1() {
            warnings.push(format!("操作尚未开放：{}", op.name()));
        }
        if let ChangeOp::PageUpdate { base_hash, .. } = op {
            if base_hash.trim().is_empty() {
                warnings.push("页面缺少基线哈希，将直接覆盖".to_string());
            }
        }
        match op {
            ChangeOp::EntityMerge { .. } => {
                warnings.push("合并后掌握度、复习与领域钉选保留在目标实体".to_string());
                warnings.push("概念卡保留并改挂目标；同书笔记冲突不覆盖，写入冲突清单".to_string());
            }
            ChangeOp::EntitySplit { .. } => {
                warnings.push("掌握度、复习与领域钉选默认保留在原实体".to_string());
                warnings.push("关系不变；跨两边的关系需人工复核".to_string());
            }
            ChangeOp::EntityUpdate { .. } => {
                warnings.push("改名不会迁移笔记、掌握度与复习项".to_string());
            }
            ChangeOp::TopicMerge { .. } => {
                warnings.push("来源主题页将改挂目标主题，原主题行删除".to_string());
            }
            ChangeOp::DomainRemoveBooks { .. } => {
                warnings.push("移除书单会把该领域页标记为过期".to_string());
            }
            ChangeOp::RelationUpsert { kind, .. } => {
                let normalized = normalize_relation_type(kind);
                if normalized != kind.as_str() {
                    warnings.push(format!("关系类型将规整为「{normalized}」"));
                }
            }
            _ => {}
        }
    }

    let base = compute_base(conn, &keys)?;
    let impact = compute_impact(conn, &request.ops)?;
    let requires_confirm =
        request.ops.len() >= CONFIRM_OP_COUNT || request.ops.iter().any(ChangeOp::is_high_risk);
    let ops_hash = hash_text(
        &serde_json::to_string(&request.ops).map_err(|error| format!("序列化操作失败：{error}"))?,
    );
    let now = crate::now_millis();
    let id = new_id("change");
    let impact_json =
        serde_json::to_string(&impact).map_err(|error| format!("序列化影响面失败：{error}"))?;
    let base_json =
        serde_json::to_string(&base).map_err(|error| format!("序列化基线失败：{error}"))?;
    let ops_json =
        serde_json::to_string(&request.ops).map_err(|error| format!("序列化操作失败：{error}"))?;
    conn.execute(
        "INSERT INTO knowledge_changes (id, scope, owner_id, title, intent, status, ops_json,
            impact_json, base_json, actor, session_id, message_id, applied_at, reverted_at,
            created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'previewed', ?6, ?7, ?8, ?9, ?10, ?11, NULL, NULL, ?12, ?12)",
        params![
            id,
            request.scope,
            request.owner_id,
            request.title.trim(),
            request.intent.trim(),
            ops_json,
            impact_json,
            base_json,
            request.actor,
            request.session_id,
            request.message_id,
            now
        ],
    )
    .map_err(|error| format!("写入变更单预览失败：{error}"))?;

    Ok(Preview {
        id,
        ops_hash,
        impact,
        base_hash: base.hash,
        requires_confirm,
        warnings,
        status: "previewed".to_string(),
    })
}

// ---------------------------------------------------------------------------
// 应用
// ---------------------------------------------------------------------------

struct ChangeRow {
    status: String,
    ops_json: String,
    base_json: Option<String>,
    actor: String,
    scope: String,
    owner_id: String,
}

pub(crate) fn apply_changes(
    conn: &Connection,
    id: &str,
    base_hash: &str,
    confirmed: bool,
) -> Result<ApplyResult, String> {
    let row = load_change(conn, id)?;
    if row.status != "previewed" {
        return Err(format!("变更单状态为 {}，不能应用", row.status));
    }
    let base: BaseSnapshot = row
        .base_json
        .ok_or_else(|| "变更单缺少基线".to_string())
        .and_then(|raw| {
            serde_json::from_str(&raw).map_err(|error| format!("基线不是合法 JSON：{error}"))
        })?;
    if base_hash != base.hash {
        return Err(ERR_STALE_BASE.to_string());
    }
    for item in &base.items {
        let current = base_item_hash(conn, &item.key)?;
        if current != item.hash {
            return Err(ERR_STALE_BASE.to_string());
        }
    }
    let ops: Vec<ChangeOp> = serde_json::from_str(&row.ops_json)
        .map_err(|error| format!("变更单操作不是合法 JSON：{error}"))?;
    let requires_confirm = ops.len() >= CONFIRM_OP_COUNT || ops.iter().any(ChangeOp::is_high_risk);
    if requires_confirm && !confirmed {
        return Err(ERR_CONFIRM_REQUIRED.to_string());
    }

    let now = crate::now_millis();
    // 重名拒绝要把冲突单留在库外（事务回滚会抹掉），先做一次预检。
    preflight_entity_conflicts(conn, &ops, &row.scope, &row.owner_id, now)?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启变更事务失败：{error}"))?;
    let applied = ops.len();
    for op in &ops {
        let (result, undo) = apply_op(&tx, op, &row.actor, now, &row.scope, &row.owner_id)?;
        insert_change_audit(&tx, id, op, &result, &undo, now)?;
    }
    tx.execute(
        "UPDATE knowledge_changes SET status = 'applied', applied_at = ?2, updated_at = ?2
         WHERE id = ?1",
        params![id, now],
    )
    .map_err(|error| format!("更新变更单状态失败：{error}"))?;
    tx.commit()
        .map_err(|error| format!("提交变更事务失败：{error}"))?;
    Ok(ApplyResult {
        id: id.to_string(),
        status: "applied".to_string(),
        applied_ops: applied,
    })
}

fn load_change(conn: &Connection, id: &str) -> Result<ChangeRow, String> {
    conn.query_row(
        "SELECT status, ops_json, base_json, actor, scope, owner_id
         FROM knowledge_changes WHERE id = ?1",
        params![id],
        |row| {
            Ok(ChangeRow {
                status: row.get(0)?,
                ops_json: row.get(1)?,
                base_json: row.get(2)?,
                actor: row.get(3)?,
                scope: row.get(4)?,
                owner_id: row.get(5)?,
            })
        },
    )
    .optional()
    .map_err(|error| format!("读取变更单失败：{error}"))?
    .ok_or_else(|| "未找到变更单".to_string())
}

fn insert_change_audit(
    conn: &Connection,
    changeset_id: &str,
    op: &ChangeOp,
    result: &Value,
    undo: &UndoAction,
    now: i64,
) -> Result<(), String> {
    let args = serde_json::to_string(op).map_err(|error| format!("序列化操作失败：{error}"))?;
    let undo_json =
        serde_json::to_string(undo).map_err(|error| format!("序列化逆操作失败：{error}"))?;
    conn.execute(
        "INSERT INTO tool_audit (id, tool_id, source_type, source_id, args_json,
            result_json, undo_json, created_at, undone_at)
         VALUES (?1, 'knowledge.apply', 'knowledge_change', ?2, ?3, ?4, ?5, ?6, NULL)",
        params![
            new_id("audit"),
            changeset_id,
            args,
            result.to_string(),
            undo_json,
            now
        ],
    )
    .map_err(|error| format!("写入变更审计失败：{error}"))?;
    Ok(())
}

fn preflight_entity_conflicts(
    conn: &Connection,
    ops: &[ChangeOp],
    scope: &str,
    owner_id: &str,
    now: i64,
) -> Result<(), String> {
    for op in ops {
        if let ChangeOp::EntityUpdate {
            entity,
            name: Some(name),
            ..
        } = op
        {
            let name = name.trim();
            let other: Option<String> = conn
                .query_row(
                    "SELECT id FROM entities
                     WHERE canonical_name = ?1 COLLATE NOCASE AND id <> ?2
                     ORDER BY id LIMIT 1",
                    params![name, entity],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| format!("检查实体重名失败：{error}"))?;
            if let Some(other) = other {
                let detection_key =
                    hash_text(&format!("entity_rename|{scope}|{owner_id}|{entity}|{name}"));
                let old_name: String = conn
                    .query_row(
                        "SELECT canonical_name FROM entities WHERE id = ?1",
                        params![entity],
                        |row| row.get(0),
                    )
                    .map_err(|error| format!("读取实体失败：{error}"))?;
                insert_conflict(
                    conn,
                    scope,
                    owner_id,
                    "alias_collision",
                    "medium",
                    name,
                    &detection_key,
                    &json!({"entityId": entity, "field": "canonicalName", "term": old_name}),
                    &json!({"entityId": other, "field": "canonicalName", "term": name}),
                    now,
                )?;
                return Err(format!("同名实体已存在：{name}"));
            }
        }
    }
    Ok(())
}

fn apply_op(
    conn: &Connection,
    op: &ChangeOp,
    actor: &str,
    now: i64,
    scope: &str,
    owner_id: &str,
) -> Result<(Value, UndoAction), String> {
    match op {
        ChangeOp::DomainCreate {
            name,
            description,
            rules,
            books,
        } => {
            let domain_id = new_id("domain");
            let rules_json = rules.clone().unwrap_or_else(|| json!({})).to_string();
            conn.execute(
                "INSERT INTO domains (id, name, description, rules_json, rules_version, status,
                    created_by, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 1, 'active', ?5, ?6, ?6)",
                params![domain_id, name.trim(), description, rules_json, actor, now],
            )
            .map_err(|error| format!("创建领域失败：{error}"))?;
            for book in books {
                conn.execute(
                    "INSERT INTO domain_books (domain_id, book_id, role, weight, added_by,
                        created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
                    params![domain_id, book.id, book.role, book.weight, actor, now],
                )
                .map_err(|error| format!("写入领域书单失败：{error}"))?;
            }
            Ok((
                json!({"domainId": domain_id, "books": books.len()}),
                UndoAction::DomainDelete { id: domain_id },
            ))
        }
        ChangeOp::DomainUpdate { domain, patch } => {
            let (old_name, old_description, old_rules, old_status, old_updated_at) = conn
                .query_row(
                    "SELECT name, description, rules_json, status, updated_at FROM domains
                     WHERE id = ?1",
                    params![domain],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, String>(3)?,
                            row.get::<_, i64>(4)?,
                        ))
                    },
                )
                .optional()
                .map_err(|error| format!("读取领域失败：{error}"))?
                .ok_or_else(|| "领域不存在".to_string())?;
            let mut name = old_name.clone();
            let mut description = old_description.clone();
            let mut rules_json = old_rules.clone();
            if let Some(map) = patch.as_object() {
                if let Some(value) = map.get("name") {
                    name = value
                        .as_str()
                        .ok_or_else(|| "领域名称必须是字符串".to_string())?
                        .trim()
                        .to_string();
                    let exists: bool = conn
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM domains
                                WHERE name = ?1 COLLATE NOCASE AND id <> ?2)",
                            params![name, domain],
                            |row| row.get(0),
                        )
                        .map_err(|error| format!("检查领域重名失败：{error}"))?;
                    if exists {
                        return Err("同名领域已存在".to_string());
                    }
                }
                if let Some(value) = map.get("description") {
                    description = value
                        .as_str()
                        .ok_or_else(|| "领域描述必须是字符串".to_string())?
                        .to_string();
                }
                if let Some(value) = map.get("rules") {
                    rules_json = value.to_string();
                }
            }
            conn.execute(
                "UPDATE domains SET name = ?2, description = ?3, rules_json = ?4, updated_at = ?5
                 WHERE id = ?1",
                params![domain, name, description, rules_json, now],
            )
            .map_err(|error| format!("更新领域失败：{error}"))?;
            Ok((
                json!({"domainId": domain}),
                UndoAction::DomainRestore {
                    id: domain.clone(),
                    name: old_name,
                    description: old_description,
                    rules_json: old_rules,
                    status: old_status,
                    updated_at: old_updated_at,
                },
            ))
        }
        ChangeOp::DomainAddBooks { domain, books } => {
            let mut added = Vec::new();
            let mut updated = Vec::new();
            for book in books {
                let previous = conn
                    .query_row(
                        "SELECT role, weight, updated_at FROM domain_books
                         WHERE domain_id = ?1 AND book_id = ?2",
                        params![domain, book.id],
                        |row| {
                            Ok(BookUndo {
                                book: book.id.clone(),
                                role: row.get(0)?,
                                weight: row.get(1)?,
                                updated_at: row.get(2)?,
                            })
                        },
                    )
                    .optional()
                    .map_err(|error| format!("读取领域书单失败：{error}"))?;
                match previous {
                    Some(old) => {
                        conn.execute(
                            "UPDATE domain_books SET role = ?3, weight = ?4, updated_at = ?5
                             WHERE domain_id = ?1 AND book_id = ?2",
                            params![domain, book.id, book.role, book.weight, now],
                        )
                        .map_err(|error| format!("更新领域书单失败：{error}"))?;
                        updated.push(old);
                    }
                    None => {
                        conn.execute(
                            "INSERT INTO domain_books (domain_id, book_id, role, weight, added_by,
                                created_at, updated_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
                            params![domain, book.id, book.role, book.weight, actor, now],
                        )
                        .map_err(|error| format!("加入领域书单失败：{error}"))?;
                        added.push(BookUndo {
                            book: book.id.clone(),
                            role: book.role.clone(),
                            weight: book.weight,
                            updated_at: now,
                        });
                    }
                }
            }
            Ok((
                json!({"domainId": domain, "added": added.len(), "updated": updated.len()}),
                UndoAction::DomainBooks {
                    domain: domain.clone(),
                    added,
                    updated,
                },
            ))
        }
        ChangeOp::DomainPinConcepts {
            domain,
            mode,
            entities,
        } => {
            let mut previous = Vec::new();
            let mut created = Vec::new();
            for entity in entities {
                let old = conn
                    .query_row(
                        "SELECT mode, note, created_at FROM domain_concepts
                         WHERE domain_id = ?1 AND entity_id = ?2",
                        params![domain, entity],
                        |row| {
                            Ok(ConceptUndo {
                                entity: entity.clone(),
                                mode: row.get(0)?,
                                note: row.get(1)?,
                                created_at: row.get(2)?,
                            })
                        },
                    )
                    .optional()
                    .map_err(|error| format!("读取领域概念失败：{error}"))?;
                if mode == "clear" {
                    if let Some(old) = old {
                        conn.execute(
                            "DELETE FROM domain_concepts WHERE domain_id = ?1 AND entity_id = ?2",
                            params![domain, entity],
                        )
                        .map_err(|error| format!("移除领域概念失败：{error}"))?;
                        previous.push(old);
                    }
                    continue;
                }
                match old {
                    Some(old) => previous.push(old),
                    None => created.push(entity.clone()),
                }
                conn.execute(
                    "INSERT INTO domain_concepts (domain_id, entity_id, mode, note, created_by,
                        created_at)
                     VALUES (?1, ?2, ?3, NULL, ?4, ?5)
                     ON CONFLICT(domain_id, entity_id) DO UPDATE SET mode = excluded.mode",
                    params![domain, entity, mode, actor, now],
                )
                .map_err(|error| format!("设置领域概念失败：{error}"))?;
            }
            let changed = previous.len() + created.len();
            Ok((
                json!({"domainId": domain, "mode": mode, "changed": changed}),
                UndoAction::DomainConcepts {
                    domain: domain.clone(),
                    previous,
                    created,
                },
            ))
        }
        ChangeOp::PageUpdate {
            scope,
            owner_id,
            path,
            content,
            base_hash,
        } => {
            if scope != "domain" {
                return Err("v1 仅支持更新领域页".to_string());
            }
            let (page_id, current, version, stale, updated_at) = conn
                .query_row(
                    "SELECT id, content, version, stale, updated_at FROM domain_pages
                     WHERE domain_id = ?1 AND path = ?2",
                    params![owner_id, path],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, i64>(2)?,
                            row.get::<_, i64>(3)?,
                            row.get::<_, i64>(4)?,
                        ))
                    },
                )
                .optional()
                .map_err(|error| format!("读取领域页失败：{error}"))?
                .ok_or_else(|| "领域页不存在".to_string())?;
            if !base_hash.trim().is_empty() && page_content_hash(&current) != *base_hash {
                return Err(ERR_STALE_BASE.to_string());
            }
            conn.execute(
                "UPDATE domain_pages SET content = ?2, version = version + 1, stale = 0,
                    updated_at = ?3 WHERE id = ?1",
                params![page_id, content, now],
            )
            .map_err(|error| format!("更新领域页失败：{error}"))?;
            sync_domain_fts(conn, &page_id)?;
            Ok((
                json!({"pageId": page_id, "path": path, "version": version + 1}),
                UndoAction::PageRestore {
                    page: page_id,
                    content: current,
                    version,
                    stale,
                    updated_at,
                    applied_hash: page_content_hash(content),
                },
            ))
        }
        ChangeOp::CompileStart { scope, owner_id } => {
            let job_id = new_id("job");
            match scope.as_str() {
                "domain" => {
                    let exists: bool = conn
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM domains WHERE id = ?1)",
                            params![owner_id],
                            |row| row.get(0),
                        )
                        .map_err(|error| format!("检查领域失败：{error}"))?;
                    if !exists {
                        return Err("领域不存在".to_string());
                    }
                    conn.execute(
                        "INSERT INTO domain_jobs (id, domain_id, status, stage, progress, version,
                            warnings_json, created_at, updated_at)
                         VALUES (?1, ?2, 'queued', 'queued', 0, 1, '[]', ?3, ?3)",
                        params![job_id, owner_id, now],
                    )
                    .map_err(|error| format!("创建领域编译任务失败：{error}"))?;
                }
                "book" => {
                    let exists: bool = conn
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1)",
                            params![owner_id],
                            |row| row.get(0),
                        )
                        .map_err(|error| format!("检查书籍失败：{error}"))?;
                    if !exists {
                        return Err("书籍不存在".to_string());
                    }
                    conn.execute(
                        "INSERT INTO compile_jobs (id, book_id, status, stage, progress, version,
                            created_at, updated_at)
                         VALUES (?1, ?2, 'queued', 'queued', 0, 1, ?3, ?3)",
                        params![job_id, owner_id, now],
                    )
                    .map_err(|error| format!("创建编译任务失败：{error}"))?;
                }
                _ => return Err("未知编译范围".to_string()),
            }
            let table = if scope == "domain" {
                "domain_jobs"
            } else {
                "compile_jobs"
            };
            Ok((
                json!({"jobId": job_id, "scope": scope, "ownerId": owner_id}),
                UndoAction::JobCancel {
                    table: table.to_string(),
                    id: job_id,
                },
            ))
        }
        ChangeOp::DomainArchive { domain } => {
            let (status, updated_at) = conn
                .query_row(
                    "SELECT status, updated_at FROM domains WHERE id = ?1",
                    params![domain],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
                )
                .optional()
                .map_err(|error| format!("读取领域失败：{error}"))?
                .ok_or_else(|| "领域不存在".to_string())?;
            if status == "archived" {
                return Err("领域已归档".to_string());
            }
            conn.execute(
                "UPDATE domains SET status = 'archived', updated_at = ?2 WHERE id = ?1",
                params![domain, now],
            )
            .map_err(|error| format!("归档领域失败：{error}"))?;
            Ok((
                json!({"domainId": domain, "status": "archived"}),
                UndoAction::DomainStatus {
                    id: domain.clone(),
                    status,
                    updated_at,
                },
            ))
        }
        ChangeOp::DomainRemoveBooks { domain, book_ids } => {
            let mut removed = Vec::new();
            let mut seen = BTreeSet::new();
            for book_id in book_ids {
                if !seen.insert(book_id.clone()) {
                    continue;
                }
                let row = conn
                    .query_row(
                        "SELECT role, weight, added_by, created_at, updated_at FROM domain_books
                         WHERE domain_id = ?1 AND book_id = ?2",
                        params![domain, book_id],
                        |row| {
                            Ok(BookRowUndo {
                                book: book_id.clone(),
                                role: row.get(0)?,
                                weight: row.get(1)?,
                                added_by: row.get(2)?,
                                created_at: row.get(3)?,
                                updated_at: row.get(4)?,
                            })
                        },
                    )
                    .optional()
                    .map_err(|error| format!("读取领域书单失败：{error}"))?;
                let Some(row) = row else {
                    continue;
                };
                conn.execute(
                    "DELETE FROM domain_books WHERE domain_id = ?1 AND book_id = ?2",
                    params![domain, book_id],
                )
                .map_err(|error| format!("移除领域书单失败：{error}"))?;
                removed.push(row);
            }
            let count = removed.len();
            Ok((
                json!({"domainId": domain, "removed": count}),
                UndoAction::DomainBooksRemoved {
                    domain: domain.clone(),
                    books: removed,
                },
            ))
        }
        ChangeOp::TopicRename { topic, title } => {
            let (old_title, version, updated_at) = conn
                .query_row(
                    "SELECT title, version, updated_at FROM domain_topics WHERE id = ?1",
                    params![topic],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, i64>(1)?,
                            row.get::<_, i64>(2)?,
                        ))
                    },
                )
                .optional()
                .map_err(|error| format!("读取主题失败：{error}"))?
                .ok_or_else(|| "主题不存在".to_string())?;
            conn.execute(
                "UPDATE domain_topics SET title = ?2, version = version + 1, updated_at = ?3
                 WHERE id = ?1",
                params![topic, title.trim(), now],
            )
            .map_err(|error| format!("重命名主题失败：{error}"))?;
            Ok((
                json!({"topicId": topic, "title": title.trim(), "version": version + 1}),
                UndoAction::TopicRename {
                    topic: topic.clone(),
                    title: old_title,
                    version,
                    updated_at,
                },
            ))
        }
        ChangeOp::TopicMerge {
            source_topics,
            target_topic,
        } => {
            let target_before = load_topic_row(conn, target_topic)?;
            let mut removed = Vec::new();
            let mut seen = BTreeSet::new();
            for topic in source_topics {
                if topic == target_topic || !seen.insert(topic.clone()) {
                    continue;
                }
                let row = load_topic_row(conn, topic)?;
                if row.domain != target_before.domain {
                    return Err("只能合并同一领域内的主题".to_string());
                }
                removed.push(row);
            }
            if removed.is_empty() {
                return Err("没有可合并的来源主题".to_string());
            }
            let mut entity_ids = parse_id_list(&target_before.entity_ids_json);
            let mut book_ids = parse_id_list(&target_before.book_ids_json);
            let mut weight = target_before.weight;
            for row in &removed {
                for id in parse_id_list(&row.entity_ids_json) {
                    if !entity_ids.contains(&id) {
                        entity_ids.push(id);
                    }
                }
                for id in parse_id_list(&row.book_ids_json) {
                    if !book_ids.contains(&id) {
                        book_ids.push(id);
                    }
                }
                if row.weight > weight {
                    weight = row.weight;
                }
            }
            let entity_json = serde_json::to_string(&entity_ids)
                .map_err(|error| format!("序列化主题实体失败：{error}"))?;
            let book_json = serde_json::to_string(&book_ids)
                .map_err(|error| format!("序列化主题书单失败：{error}"))?;
            conn.execute(
                "UPDATE domain_topics SET entity_ids_json = ?2, book_ids_json = ?3, weight = ?4,
                    version = version + 1, updated_at = ?5 WHERE id = ?1",
                params![target_topic, entity_json, book_json, weight, now],
            )
            .map_err(|error| format!("合并主题失败：{error}"))?;
            let mut pages = Vec::new();
            for row in &removed {
                let mut statement = conn
                    .prepare("SELECT id, topic_id FROM domain_pages WHERE topic_id = ?1")
                    .map_err(|error| format!("准备主题页查询失败：{error}"))?;
                let rows = statement
                    .query_map(params![row.id], |result| {
                        Ok(PageTopicUndo {
                            page: result.get(0)?,
                            topic: result.get(1)?,
                        })
                    })
                    .map_err(|error| format!("读取主题页失败：{error}"))?;
                for page in rows {
                    pages.push(page.map_err(|error| format!("读取主题页失败：{error}"))?);
                }
            }
            for page in &pages {
                conn.execute(
                    "UPDATE domain_pages SET topic_id = ?2, updated_at = ?3 WHERE id = ?1",
                    params![page.page, target_topic, now],
                )
                .map_err(|error| format!("改挂主题页失败：{error}"))?;
            }
            for row in &removed {
                conn.execute("DELETE FROM domain_topics WHERE id = ?1", params![row.id])
                    .map_err(|error| format!("删除来源主题失败：{error}"))?;
            }
            Ok((
                json!({
                    "targetTopic": target_topic,
                    "mergedTopics": removed.len(),
                    "entities": entity_ids.len(),
                    "books": book_ids.len(),
                    "pages": pages.len()
                }),
                UndoAction::TopicMerge {
                    target: target_topic.clone(),
                    target_before,
                    removed,
                    pages,
                },
            ))
        }
        ChangeOp::EntityMerge { source, target } => {
            apply_entity_merge(conn, source, target, now, scope, owner_id)
        }
        ChangeOp::EntitySplit {
            entity,
            new_name,
            aliases,
            sources,
            cards,
        } => apply_entity_split(conn, entity, new_name, aliases, sources, cards, now),
        ChangeOp::EntityUpdate {
            entity,
            name,
            aliases,
            description,
        } => {
            let (old_name, old_aliases, old_description, old_updated_at) = conn
                .query_row(
                    "SELECT canonical_name, aliases_json, description, updated_at FROM entities
                     WHERE id = ?1",
                    params![entity],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, Option<String>>(2)?,
                            row.get::<_, i64>(3)?,
                        ))
                    },
                )
                .optional()
                .map_err(|error| format!("读取实体失败：{error}"))?
                .ok_or_else(|| "实体不存在".to_string())?;
            let mut canonical = old_name.clone();
            let mut aliases_json = old_aliases.clone();
            let mut description_value = old_description.clone();
            let mut changed = Vec::new();
            if let Some(name) = name {
                let name = name.trim();
                if name != old_name {
                    let other: Option<String> = conn
                        .query_row(
                            "SELECT id FROM entities
                             WHERE canonical_name = ?1 COLLATE NOCASE AND id <> ?2
                             ORDER BY id LIMIT 1",
                            params![name, entity],
                            |row| row.get(0),
                        )
                        .optional()
                        .map_err(|error| format!("检查实体重名失败：{error}"))?;
                    if let Some(other) = other {
                        let detection_key =
                            hash_text(&format!("entity_rename|{scope}|{owner_id}|{entity}|{name}"));
                        insert_conflict(
                            conn,
                            scope,
                            owner_id,
                            "alias_collision",
                            "medium",
                            name,
                            &detection_key,
                            &json!({"entityId": entity, "field": "canonicalName", "term": old_name}),
                            &json!({"entityId": other, "field": "canonicalName", "term": name}),
                            now,
                        )?;
                        return Err(format!("同名实体已存在：{name}"));
                    }
                    canonical = name.to_string();
                    changed.push("name");
                }
            }
            if let Some(list) = aliases {
                let normalized = normalize_alias_list(list);
                aliases_json = serde_json::to_string(&normalized)
                    .map_err(|error| format!("序列化实体别名失败：{error}"))?;
                changed.push("aliases");
            }
            if let Some(text) = description {
                description_value = Some(text.clone());
                changed.push("description");
            }
            conn.execute(
                "UPDATE entities SET canonical_name = ?2, aliases_json = ?3, description = ?4,
                    updated_at = ?5 WHERE id = ?1",
                params![entity, canonical, aliases_json, description_value, now],
            )
            .map_err(|error| format!("更新实体失败：{error}"))?;
            Ok((
                json!({"entityId": entity, "changed": changed}),
                UndoAction::EntityRestore {
                    entity: entity.clone(),
                    name: old_name,
                    aliases_json: old_aliases,
                    description: old_description,
                    updated_at: old_updated_at,
                },
            ))
        }
        ChangeOp::RelationUpsert {
            src,
            dst,
            kind,
            weight,
            provenance,
        } => {
            if provenance_is_empty(provenance) {
                return Err("关系出处不能为空".to_string());
            }
            let kind = normalize_relation_type(kind);
            if kind.is_empty() {
                return Err("关系类型不能为空".to_string());
            }
            let provenance_json = provenance_text(provenance);
            let previous = conn
                .query_row(
                    "SELECT id, weight, provenance_json, version, created_at FROM relations
                     WHERE src_entity_id = ?1 AND dst_entity_id = ?2 AND type = ?3",
                    params![src, dst, kind],
                    |row| {
                        Ok(RelationRowUndo {
                            id: row.get(0)?,
                            src: src.clone(),
                            dst: dst.clone(),
                            kind: kind.clone(),
                            weight: row.get(1)?,
                            provenance_json: row.get(2)?,
                            version: row.get(3)?,
                            created_at: row.get(4)?,
                        })
                    },
                )
                .optional()
                .map_err(|error| format!("读取关系失败：{error}"))?;
            let relation_id = match &previous {
                Some(row) => {
                    let merged_provenance =
                        merge_provenance(&row.provenance_json, &provenance_json);
                    conn.execute(
                        "UPDATE relations SET weight = ?2, provenance_json = ?3,
                            version = version + 1 WHERE id = ?1",
                        params![row.id, weight, merged_provenance],
                    )
                    .map_err(|error| format!("更新关系失败：{error}"))?;
                    row.id.clone()
                }
                None => {
                    let id = new_id("relation");
                    conn.execute(
                        "INSERT INTO relations (id, src_entity_id, dst_entity_id, type, weight,
                            provenance_json, version, created_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7)",
                        params![id, src, dst, kind, weight, provenance_json, now],
                    )
                    .map_err(|error| format!("写入关系失败：{error}"))?;
                    id
                }
            };
            Ok((
                json!({
                    "relationId": relation_id,
                    "type": kind,
                    "preferred": relation_type_is_preferred(&kind),
                    "updated": previous.is_some()
                }),
                UndoAction::RelationUpsert {
                    src: src.clone(),
                    dst: dst.clone(),
                    kind,
                    previous,
                },
            ))
        }
        ChangeOp::RelationDelete { relation_id } => {
            let row =
                load_relation_row(conn, relation_id)?.ok_or_else(|| "关系不存在".to_string())?;
            conn.execute("DELETE FROM relations WHERE id = ?1", params![relation_id])
                .map_err(|error| format!("删除关系失败：{error}"))?;
            Ok((
                json!({
                    "relationId": relation_id,
                    "src": row.src,
                    "dst": row.dst,
                    "type": row.kind
                }),
                UndoAction::RelationRestore { row },
            ))
        }
        other => Err(format!("操作尚未开放：{}", other.name())),
    }
}

fn parse_id_list(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

fn normalize_alias_list(values: &[String]) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut result = Vec::new();
    for value in values {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key = trimmed.to_lowercase();
        if seen.insert(key) {
            result.push(trimmed.to_string());
        }
    }
    result
}

fn load_topic_row(conn: &Connection, id: &str) -> Result<TopicRowUndo, String> {
    conn.query_row(
        "SELECT id, domain_id, slug, title, summary, entity_ids_json, book_ids_json,
            weight, version, created_at, updated_at FROM domain_topics WHERE id = ?1",
        params![id],
        |row| {
            Ok(TopicRowUndo {
                id: row.get(0)?,
                domain: row.get(1)?,
                slug: row.get(2)?,
                title: row.get(3)?,
                summary: row.get(4)?,
                entity_ids_json: row.get(5)?,
                book_ids_json: row.get(6)?,
                weight: row.get(7)?,
                version: row.get(8)?,
                created_at: row.get(9)?,
                updated_at: row.get(10)?,
            })
        },
    )
    .optional()
    .map_err(|error| format!("读取主题失败：{error}"))?
    .ok_or_else(|| format!("主题不存在：{id}"))
}

fn load_relation_row(conn: &Connection, id: &str) -> Result<Option<RelationRowUndo>, String> {
    conn.query_row(
        "SELECT id, src_entity_id, dst_entity_id, type, weight, provenance_json,
            version, created_at FROM relations WHERE id = ?1",
        params![id],
        |row| {
            Ok(RelationRowUndo {
                id: row.get(0)?,
                src: row.get(1)?,
                dst: row.get(2)?,
                kind: row.get(3)?,
                weight: row.get(4)?,
                provenance_json: row.get(5)?,
                version: row.get(6)?,
                created_at: row.get(7)?,
            })
        },
    )
    .optional()
    .map_err(|error| format!("读取关系失败：{error}"))
}

fn entity_merged_into(conn: &Connection, id: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT merged_into FROM entities WHERE id = ?1",
        params![id],
        |row| row.get::<_, Option<String>>(0),
    )
    .optional()
    .map_err(|error| format!("读取实体失败：{error}"))?
    .ok_or_else(|| format!("实体不存在：{id}"))
}

/// 合并：关系去重、来源归并、卡片改挂目标（版本冲突则顺延）、领域取舍归一、
/// 逐书迁移笔记（冲突不覆盖、写冲突单），最后打 `merged_into` 指针。
fn apply_entity_merge(
    conn: &Connection,
    source: &str,
    target: &str,
    now: i64,
    scope: &str,
    owner_id: &str,
) -> Result<(Value, UndoAction), String> {
    if source == target {
        return Err("不能合并同一实体".to_string());
    }
    let source_merged = entity_merged_into(conn, source)?;
    let target_merged = entity_merged_into(conn, target)?;
    if target_merged.is_some() {
        return Err("目标实体已合并，请先撤销后再合并".to_string());
    }
    if source_merged.as_deref() == Some(target) {
        return Err("源实体已合并到目标实体".to_string());
    }

    let mut originals: BTreeMap<String, RelationRowUndo> = BTreeMap::new();
    {
        let mut statement = conn
            .prepare(
                "SELECT id, src_entity_id, dst_entity_id, type, weight, provenance_json,
                    version, created_at FROM relations
                 WHERE src_entity_id = ?1 OR dst_entity_id = ?1
                    OR src_entity_id = ?2 OR dst_entity_id = ?2
                 ORDER BY id",
            )
            .map_err(|error| format!("准备关系查询失败：{error}"))?;
        let rows = statement
            .query_map(params![source, target], |row| {
                Ok(RelationRowUndo {
                    id: row.get(0)?,
                    src: row.get(1)?,
                    dst: row.get(2)?,
                    kind: row.get(3)?,
                    weight: row.get(4)?,
                    provenance_json: row.get(5)?,
                    version: row.get(6)?,
                    created_at: row.get(7)?,
                })
            })
            .map_err(|error| format!("读取关系失败：{error}"))?;
        for row in rows {
            let row = row.map_err(|error| format!("读取关系失败：{error}"))?;
            originals.insert(row.id.clone(), row);
        }
    }
    let mut moved = 0usize;
    let mut deduped = 0usize;
    let mut dropped = 0usize;
    let touching: Vec<RelationRowUndo> = originals
        .values()
        .filter(|row| row.src == source || row.dst == source)
        .cloned()
        .collect();
    for row in touching {
        let new_src = if row.src == source {
            target.to_string()
        } else {
            row.src.clone()
        };
        let new_dst = if row.dst == source {
            target.to_string()
        } else {
            row.dst.clone()
        };
        if new_src == new_dst {
            conn.execute("DELETE FROM relations WHERE id = ?1", params![row.id])
                .map_err(|error| format!("合并关系失败：{error}"))?;
            dropped += 1;
            continue;
        }
        let existing: Option<(String, f64, String, i64)> = conn
            .query_row(
                "SELECT id, weight, provenance_json, version FROM relations
                 WHERE src_entity_id = ?1 AND dst_entity_id = ?2 AND type = ?3 AND id <> ?4",
                params![new_src, new_dst, row.kind, row.id],
                |result| {
                    Ok((
                        result.get::<_, String>(0)?,
                        result.get::<_, f64>(1)?,
                        result.get::<_, String>(2)?,
                        result.get::<_, i64>(3)?,
                    ))
                },
            )
            .optional()
            .map_err(|error| format!("读取关系失败：{error}"))?;
        if let Some((existing_id, existing_weight, existing_provenance, existing_version)) =
            existing
        {
            let weight = if existing_weight > row.weight {
                existing_weight
            } else {
                row.weight
            };
            let provenance = merge_provenance(&existing_provenance, &row.provenance_json);
            conn.execute(
                "UPDATE relations SET weight = ?2, provenance_json = ?3, version = ?4
                 WHERE id = ?1",
                params![existing_id, weight, provenance, existing_version + 1],
            )
            .map_err(|error| format!("合并关系失败：{error}"))?;
            conn.execute("DELETE FROM relations WHERE id = ?1", params![row.id])
                .map_err(|error| format!("合并关系失败：{error}"))?;
            deduped += 1;
        } else {
            conn.execute(
                "UPDATE relations SET src_entity_id = ?2, dst_entity_id = ?3 WHERE id = ?1",
                params![row.id, new_src, new_dst],
            )
            .map_err(|error| format!("合并关系失败：{error}"))?;
            moved += 1;
        }
    }

    let mut source_rows = Vec::new();
    {
        let mut statement = conn
            .prepare(
                "SELECT book_id, first_cfi FROM entity_sources WHERE entity_id = ?1
                 ORDER BY book_id",
            )
            .map_err(|error| format!("准备来源查询失败：{error}"))?;
        let rows = statement
            .query_map(params![source], |row| {
                Ok(SourceUndo {
                    entity: source.to_string(),
                    book: row.get(0)?,
                    first_cfi: row.get(1)?,
                })
            })
            .map_err(|error| format!("读取来源失败：{error}"))?;
        for row in rows {
            source_rows.push(row.map_err(|error| format!("读取来源失败：{error}"))?);
        }
    }
    let mut added_sources = Vec::new();
    for row in &source_rows {
        let inserted = conn
            .execute(
                "INSERT OR IGNORE INTO entity_sources (entity_id, book_id, first_cfi)
                 VALUES (?1, ?2, ?3)",
                params![target, row.book, row.first_cfi],
            )
            .map_err(|error| format!("合并实体来源失败：{error}"))?;
        if inserted > 0 {
            added_sources.push(SourceUndo {
                entity: target.to_string(),
                book: row.book.clone(),
                first_cfi: row.first_cfi.clone(),
            });
        }
    }
    conn.execute(
        "DELETE FROM entity_sources WHERE entity_id = ?1",
        params![source],
    )
    .map_err(|error| format!("合并实体来源失败：{error}"))?;

    let mut cards = Vec::new();
    {
        let mut statement = conn
            .prepare(
                "SELECT id, book_id, version FROM concept_cards WHERE entity_id = ?1
                 ORDER BY book_id, version, id",
            )
            .map_err(|error| format!("准备概念卡查询失败：{error}"))?;
        let rows = statement
            .query_map(params![source], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            })
            .map_err(|error| format!("读取概念卡失败：{error}"))?;
        for row in rows {
            cards.push(row.map_err(|error| format!("读取概念卡失败：{error}"))?);
        }
    }
    for (card, book, version) in &cards {
        let mut next = *version;
        loop {
            let busy: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM concept_cards
                        WHERE entity_id = ?1 AND book_id = ?2 AND version = ?3)",
                    params![target, book, next],
                    |row| row.get(0),
                )
                .map_err(|error| format!("检查概念卡版本失败：{error}"))?;
            if !busy {
                break;
            }
            next += 1;
        }
        conn.execute(
            "UPDATE concept_cards SET entity_id = ?2, version = ?3, updated_at = ?4
             WHERE id = ?1",
            params![card, target, next, now],
        )
        .map_err(|error| format!("改挂概念卡失败：{error}"))?;
    }

    let mut concepts = Vec::new();
    {
        let mut statement = conn
            .prepare(
                "SELECT domain_id, entity_id, mode, note, created_by, created_at
                 FROM domain_concepts WHERE entity_id IN (?1, ?2)
                 ORDER BY domain_id, entity_id",
            )
            .map_err(|error| format!("准备领域概念查询失败：{error}"))?;
        let rows = statement
            .query_map(params![source, target], |row| {
                Ok(PinUndo {
                    domain: row.get(0)?,
                    entity: row.get(1)?,
                    mode: row.get(2)?,
                    note: row.get(3)?,
                    created_by: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .map_err(|error| format!("读取领域概念失败：{error}"))?;
        for row in rows {
            concepts.push(row.map_err(|error| format!("读取领域概念失败：{error}"))?);
        }
    }
    let mut normalized_pins = 0usize;
    let domains: BTreeSet<String> = concepts.iter().map(|row| row.domain.clone()).collect();
    for domain in domains {
        let source_pin = concepts
            .iter()
            .find(|row| row.domain == domain && row.entity == source);
        let target_pin = concepts
            .iter()
            .find(|row| row.domain == domain && row.entity == target);
        let Some(source_pin) = source_pin else {
            continue;
        };
        match target_pin {
            Some(target_pin) => {
                let mode = if target_pin.mode == "exclude" || source_pin.mode == "exclude" {
                    "exclude"
                } else {
                    "pin"
                };
                conn.execute(
                    "UPDATE domain_concepts SET mode = ?3 WHERE domain_id = ?1 AND entity_id = ?2",
                    params![domain, target, mode],
                )
                .map_err(|error| format!("归一领域概念失败：{error}"))?;
            }
            None => {
                conn.execute(
                    "INSERT INTO domain_concepts (domain_id, entity_id, mode, note, created_by,
                        created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        domain,
                        target,
                        source_pin.mode,
                        source_pin.note,
                        source_pin.created_by,
                        source_pin.created_at
                    ],
                )
                .map_err(|error| format!("归一领域概念失败：{error}"))?;
            }
        }
        conn.execute(
            "DELETE FROM domain_concepts WHERE domain_id = ?1 AND entity_id = ?2",
            params![domain, source],
        )
        .map_err(|error| format!("归一领域概念失败：{error}"))?;
        normalized_pins += 1;
    }

    let note_books: Vec<String> = {
        let mut statement = conn
            .prepare("SELECT book_id FROM concept_card_notes WHERE entity_id = ?1 ORDER BY book_id")
            .map_err(|error| format!("准备笔记查询失败：{error}"))?;
        let rows = statement
            .query_map(params![source], |row| row.get::<_, String>(0))
            .map_err(|error| format!("读取概念笔记失败：{error}"))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("读取概念笔记失败：{error}"))?
    };
    let mut notes_moved = 0usize;
    let mut note_conflicts = 0usize;
    for book in note_books {
        let report = crate::concept_notes::move_concept_notes(conn, source, target, &book)?;
        if report.moved {
            notes_moved += 1;
        }
        if let Some(conflict) = report.conflict {
            let detection_key = hash_text(&format!(
                "entity_merge_note|{scope}|{owner_id}|{source}|{target}|{book}"
            ));
            let left = serde_json::to_value(&conflict.existing).unwrap_or(Value::Null);
            let right = serde_json::to_value(&conflict.incoming).unwrap_or(Value::Null);
            insert_conflict(
                conn,
                scope,
                owner_id,
                "entity_identity",
                "medium",
                &format!("{source}->{target}:{book}"),
                &detection_key,
                &left,
                &right,
                now,
            )?;
            note_conflicts += 1;
        }
    }

    conn.execute(
        "UPDATE entities SET merged_into = ?2, updated_at = ?3 WHERE id = ?1",
        params![source, target, now],
    )
    .map_err(|error| format!("写入合并指针失败：{error}"))?;

    Ok((
        json!({
            "source": source,
            "target": target,
            "relationsMoved": moved,
            "relationsMerged": deduped,
            "relationsDropped": dropped,
            "sources": source_rows.len(),
            "sourcesAdded": added_sources.len(),
            "cardsMoved": cards.len(),
            "pinsNormalized": normalized_pins,
            "notesMoved": notes_moved,
            "noteConflicts": note_conflicts,
            "irreversible": ["concept_cards", "concept_card_notes", "knowledge_conflicts"]
        }),
        UndoAction::EntityMerge {
            source: source.to_string(),
            target: target.to_string(),
            sources: source_rows,
            added_sources,
            relations: originals.into_values().collect(),
            concepts,
        },
    ))
}

/// 拆分：新实体建行，按书迁移来源、按卡片 id 改挂；关系、掌握度、复习与钉选不动。
fn apply_entity_split(
    conn: &Connection,
    entity: &str,
    new_name: &str,
    aliases: &[String],
    sources: &[String],
    cards: &[String],
    now: i64,
) -> Result<(Value, UndoAction), String> {
    let merged = entity_merged_into(conn, entity)?;
    if merged.is_some() {
        return Err("实体已合并，不能拆分".to_string());
    }
    let new_name = new_name.trim();
    let duplicate: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM entities WHERE canonical_name = ?1 COLLATE NOCASE)",
            params![new_name],
            |row| row.get(0),
        )
        .map_err(|error| format!("检查实体重名失败：{error}"))?;
    if duplicate {
        return Err(format!("同名实体已存在，建议直接合并：{new_name}"));
    }
    let kind: String = conn
        .query_row(
            "SELECT type FROM entities WHERE id = ?1",
            params![entity],
            |row| row.get(0),
        )
        .map_err(|error| format!("读取实体失败：{error}"))?;
    let new_entity = new_id("concept");
    let aliases_json = serde_json::to_string(&normalize_alias_list(aliases))
        .map_err(|error| format!("序列化实体别名失败：{error}"))?;
    conn.execute(
        "INSERT INTO entities (id, canonical_name, type, description, aliases_json, merged_into,
            created_at, updated_at)
         VALUES (?1, ?2, ?3, NULL, ?4, NULL, ?5, ?5)",
        params![new_entity, new_name, kind, aliases_json, now],
    )
    .map_err(|error| format!("创建拆分实体失败：{error}"))?;

    let mut moved_sources = Vec::new();
    let mut seen = BTreeSet::new();
    for book in sources {
        if !seen.insert(book.clone()) {
            continue;
        }
        let first_cfi: Option<String> = conn
            .query_row(
                "SELECT first_cfi FROM entity_sources WHERE entity_id = ?1 AND book_id = ?2",
                params![entity, book],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("读取实体来源失败：{error}"))?
            .ok_or_else(|| format!("待拆来源不存在：{book}"))?;
        let inserted = conn
            .execute(
                "INSERT OR IGNORE INTO entity_sources (entity_id, book_id, first_cfi)
                 VALUES (?1, ?2, ?3)",
                params![new_entity, book, first_cfi],
            )
            .map_err(|error| format!("迁移实体来源失败：{error}"))?;
        conn.execute(
            "DELETE FROM entity_sources WHERE entity_id = ?1 AND book_id = ?2",
            params![entity, book],
        )
        .map_err(|error| format!("迁移实体来源失败：{error}"))?;
        if inserted > 0 {
            moved_sources.push(SourceUndo {
                entity: new_entity.clone(),
                book: book.clone(),
                first_cfi,
            });
        }
    }

    let mut moved_cards = Vec::new();
    let mut seen_cards = BTreeSet::new();
    for card in cards {
        if !seen_cards.insert(card.clone()) {
            continue;
        }
        let row: Option<(String, i64, String)> = conn
            .query_row(
                "SELECT book_id, version, entity_id FROM concept_cards WHERE id = ?1",
                params![card],
                |result| {
                    Ok((
                        result.get::<_, String>(0)?,
                        result.get::<_, i64>(1)?,
                        result.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(|error| format!("读取概念卡失败：{error}"))?;
        let Some((book, version, owner)) = row else {
            return Err(format!("概念卡不存在：{card}"));
        };
        if owner != entity {
            return Err(format!("概念卡不属于待拆实体：{card}"));
        }
        conn.execute(
            "UPDATE concept_cards SET entity_id = ?2, updated_at = ?3 WHERE id = ?1",
            params![card, new_entity, now],
        )
        .map_err(|error| format!("改挂概念卡失败：{error}"))?;
        moved_cards.push(CardUndo {
            card: card.clone(),
            book,
            version,
        });
    }

    Ok((
        json!({
            "entity": entity,
            "newEntityId": new_entity,
            "newName": new_name,
            "sources": moved_sources.len(),
            "cards": moved_cards.len(),
            "masteryRetained": true
        }),
        UndoAction::EntitySplitUndo {
            new_entity,
            entity: entity.to_string(),
            sources: moved_sources,
            cards: moved_cards,
        },
    ))
}

fn sync_domain_fts(conn: &Connection, page_id: &str) -> Result<(), String> {
    let row = conn
        .query_row(
            "SELECT domain_id, COALESCE(title, path), content FROM domain_pages WHERE id = ?1",
            params![page_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()
        .map_err(|error| format!("读取领域页索引字段失败：{error}"))?;
    if let Some((domain_id, title, content)) = row {
        conn.execute(
            "DELETE FROM domain_fts WHERE page_id = ?1",
            params![page_id],
        )
        .map_err(|error| format!("清理领域页索引失败：{error}"))?;
        conn.execute(
            "INSERT INTO domain_fts (page_id, domain_id, title, text) VALUES (?1, ?2, ?3, ?4)",
            params![page_id, domain_id, title, content],
        )
        .map_err(|error| format!("写入领域页索引失败：{error}"))?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 撤销
// ---------------------------------------------------------------------------

pub(crate) fn revert_changes(conn: &Connection, id: &str) -> Result<RevertResult, String> {
    let status: String = conn
        .query_row(
            "SELECT status FROM knowledge_changes WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("读取变更单失败：{error}"))?
        .ok_or_else(|| "未找到变更单".to_string())?;
    if status != "applied" {
        return Err(format!("变更单状态为 {status}，不能撤销"));
    }
    let now = crate::now_millis();
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启撤销事务失败：{error}"))?;
    let mut rows = {
        let mut statement = tx
            .prepare(
                "SELECT id, undo_json FROM tool_audit
                 WHERE source_type = 'knowledge_change' AND source_id = ?1 AND undone_at IS NULL
                 ORDER BY created_at DESC, rowid DESC",
            )
            .map_err(|error| format!("准备审计查询失败：{error}"))?;
        let mapped = statement
            .query_map(params![id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
            })
            .map_err(|error| format!("读取变更审计失败：{error}"))?;
        mapped
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("读取变更审计失败：{error}"))?
    };
    if rows.is_empty() {
        return Err("没有可撤销的审计记录".to_string());
    }
    let count = rows.len();
    for (audit_id, undo_json) in rows.drain(..) {
        let undo: UndoAction = undo_json
            .ok_or_else(|| "审计缺少逆操作".to_string())
            .and_then(|raw| {
                serde_json::from_str(&raw).map_err(|error| format!("逆操作不是合法 JSON：{error}"))
            })?;
        execute_undo(&tx, &undo, now)?;
        tx.execute(
            "UPDATE tool_audit SET undone_at = ?2 WHERE id = ?1",
            params![audit_id, now],
        )
        .map_err(|error| format!("标记审计撤销失败：{error}"))?;
    }
    tx.execute(
        "UPDATE knowledge_changes SET status = 'reverted', reverted_at = ?2, updated_at = ?2
         WHERE id = ?1",
        params![id, now],
    )
    .map_err(|error| format!("更新变更单状态失败：{error}"))?;
    tx.commit()
        .map_err(|error| format!("提交撤销事务失败：{error}"))?;
    Ok(RevertResult {
        id: id.to_string(),
        status: "reverted".to_string(),
        reverted_ops: count,
    })
}

fn execute_undo(conn: &Connection, undo: &UndoAction, now: i64) -> Result<(), String> {
    match undo {
        UndoAction::DomainDelete { id } => {
            conn.execute("DELETE FROM domains WHERE id = ?1", params![id])
                .map_err(|error| format!("撤销领域创建失败：{error}"))?;
        }
        UndoAction::DomainRestore {
            id,
            name,
            description,
            rules_json,
            status,
            updated_at,
        } => {
            conn.execute(
                "UPDATE domains SET name = ?2, description = ?3, rules_json = ?4, status = ?5,
                    updated_at = ?6 WHERE id = ?1",
                params![id, name, description, rules_json, status, updated_at],
            )
            .map_err(|error| format!("恢复领域字段失败：{error}"))?;
        }
        UndoAction::DomainBooks {
            domain,
            added,
            updated,
        } => {
            for book in added {
                conn.execute(
                    "DELETE FROM domain_books WHERE domain_id = ?1 AND book_id = ?2",
                    params![domain, book.book],
                )
                .map_err(|error| format!("撤销领域书单失败：{error}"))?;
            }
            for book in updated {
                conn.execute(
                    "UPDATE domain_books SET role = ?3, weight = ?4, updated_at = ?5
                     WHERE domain_id = ?1 AND book_id = ?2",
                    params![domain, book.book, book.role, book.weight, book.updated_at],
                )
                .map_err(|error| format!("恢复领域书单失败：{error}"))?;
            }
        }
        UndoAction::DomainConcepts {
            domain,
            previous,
            created,
        } => {
            for entity in created {
                conn.execute(
                    "DELETE FROM domain_concepts WHERE domain_id = ?1 AND entity_id = ?2",
                    params![domain, entity],
                )
                .map_err(|error| format!("撤销领域概念失败：{error}"))?;
            }
            for item in previous {
                conn.execute(
                    "INSERT INTO domain_concepts (domain_id, entity_id, mode, note, created_by,
                        created_at)
                     VALUES (?1, ?2, ?3, ?4, 'user', ?5)
                     ON CONFLICT(domain_id, entity_id) DO UPDATE SET
                        mode = excluded.mode, note = excluded.note",
                    params![domain, item.entity, item.mode, item.note, item.created_at],
                )
                .map_err(|error| format!("恢复领域概念失败：{error}"))?;
            }
        }
        UndoAction::PageRestore {
            page,
            content,
            version,
            stale,
            updated_at,
            applied_hash,
        } => {
            let current = conn
                .query_row(
                    "SELECT content FROM domain_pages WHERE id = ?1",
                    params![page],
                    |row| row.get::<_, String>(0),
                )
                .optional()
                .map_err(|error| format!("读取领域页失败：{error}"))?
                .ok_or_else(|| "领域页已不存在，无法撤销".to_string())?;
            if page_content_hash(&current) != *applied_hash {
                return Err("领域页在应用后又被修改，拒绝强行回滚".to_string());
            }
            conn.execute(
                "UPDATE domain_pages SET content = ?2, version = ?3, stale = ?4, updated_at = ?5
                 WHERE id = ?1",
                params![page, content, version, stale, updated_at],
            )
            .map_err(|error| format!("恢复领域页失败：{error}"))?;
            sync_domain_fts(conn, page)?;
        }
        UndoAction::JobCancel { table, id } => {
            let sql = match table.as_str() {
                "domain_jobs" => {
                    "UPDATE domain_jobs SET status = 'cancelled', updated_at = ?2 WHERE id = ?1"
                }
                "compile_jobs" => {
                    "UPDATE compile_jobs SET status = 'cancelled', updated_at = ?2 WHERE id = ?1"
                }
                other => return Err(format!("未知任务表：{other}")),
            };
            conn.execute(sql, params![id, now])
                .map_err(|error| format!("取消编译任务失败：{error}"))?;
        }
        UndoAction::DomainStatus {
            id,
            status,
            updated_at,
        } => {
            conn.execute(
                "UPDATE domains SET status = ?2, updated_at = ?3 WHERE id = ?1",
                params![id, status, updated_at],
            )
            .map_err(|error| format!("恢复领域状态失败：{error}"))?;
        }
        UndoAction::DomainBooksRemoved { domain, books } => {
            for book in books {
                conn.execute(
                    "INSERT OR REPLACE INTO domain_books (domain_id, book_id, role, weight,
                        added_by, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        domain,
                        book.book,
                        book.role,
                        book.weight,
                        book.added_by,
                        book.created_at,
                        book.updated_at
                    ],
                )
                .map_err(|error| format!("恢复领域书单失败：{error}"))?;
            }
        }
        UndoAction::TopicRename {
            topic,
            title,
            version,
            updated_at,
        } => {
            conn.execute(
                "UPDATE domain_topics SET title = ?2, version = ?3, updated_at = ?4 WHERE id = ?1",
                params![topic, title, version, updated_at],
            )
            .map_err(|error| format!("恢复主题标题失败：{error}"))?;
        }
        UndoAction::TopicMerge {
            target,
            target_before,
            removed,
            pages,
        } => {
            conn.execute(
                "UPDATE domain_topics SET summary = ?2, entity_ids_json = ?3, book_ids_json = ?4,
                    weight = ?5, version = ?6, updated_at = ?7 WHERE id = ?1",
                params![
                    target,
                    target_before.summary,
                    target_before.entity_ids_json,
                    target_before.book_ids_json,
                    target_before.weight,
                    target_before.version,
                    target_before.updated_at
                ],
            )
            .map_err(|error| format!("恢复目标主题失败：{error}"))?;
            for row in removed {
                conn.execute(
                    "INSERT INTO domain_topics (id, domain_id, slug, title, summary,
                        entity_ids_json, book_ids_json, weight, version, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                    params![
                        row.id,
                        row.domain,
                        row.slug,
                        row.title,
                        row.summary,
                        row.entity_ids_json,
                        row.book_ids_json,
                        row.weight,
                        row.version,
                        row.created_at,
                        row.updated_at
                    ],
                )
                .map_err(|error| format!("恢复来源主题失败：{error}"))?;
            }
            for page in pages {
                conn.execute(
                    "UPDATE domain_pages SET topic_id = ?2 WHERE id = ?1",
                    params![page.page, page.topic],
                )
                .map_err(|error| format!("恢复主题页失败：{error}"))?;
            }
        }
        UndoAction::EntityMerge {
            source,
            target,
            sources,
            added_sources,
            relations,
            concepts,
        } => {
            conn.execute(
                "UPDATE entities SET merged_into = NULL, updated_at = ?2 WHERE id = ?1",
                params![source, now],
            )
            .map_err(|error| format!("恢复合并指针失败：{error}"))?;
            for row in added_sources {
                conn.execute(
                    "DELETE FROM entity_sources WHERE entity_id = ?1 AND book_id = ?2",
                    params![row.entity, row.book],
                )
                .map_err(|error| format!("撤销来源合并失败：{error}"))?;
            }
            for row in sources {
                conn.execute(
                    "INSERT OR IGNORE INTO entity_sources (entity_id, book_id, first_cfi)
                     VALUES (?1, ?2, ?3)",
                    params![row.entity, row.book, row.first_cfi],
                )
                .map_err(|error| format!("恢复实体来源失败：{error}"))?;
            }
            for row in relations {
                conn.execute("DELETE FROM relations WHERE id = ?1", params![row.id])
                    .map_err(|error| format!("撤销关系合并失败：{error}"))?;
            }
            for row in relations {
                conn.execute(
                    "INSERT OR REPLACE INTO relations (id, src_entity_id, dst_entity_id, type,
                        weight, provenance_json, version, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                    params![
                        row.id,
                        row.src,
                        row.dst,
                        row.kind,
                        row.weight,
                        row.provenance_json,
                        row.version,
                        row.created_at
                    ],
                )
                .map_err(|error| format!("恢复关系失败：{error}"))?;
            }
            let domains: BTreeSet<String> = concepts.iter().map(|row| row.domain.clone()).collect();
            for domain in &domains {
                conn.execute(
                    "DELETE FROM domain_concepts WHERE domain_id = ?1 AND entity_id IN (?2, ?3)",
                    params![domain, source, target],
                )
                .map_err(|error| format!("撤销领域概念归一失败：{error}"))?;
            }
            for row in concepts {
                conn.execute(
                    "INSERT OR REPLACE INTO domain_concepts (domain_id, entity_id, mode, note,
                        created_by, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        row.domain,
                        row.entity,
                        row.mode,
                        row.note,
                        row.created_by,
                        row.created_at
                    ],
                )
                .map_err(|error| format!("恢复领域概念失败：{error}"))?;
            }
        }
        UndoAction::EntitySplitUndo {
            new_entity,
            entity,
            sources,
            cards,
        } => {
            if entity_merged_into(conn, new_entity)?.is_some() {
                return Err("拆分出的实体已再次合并，拒绝撤销".to_string());
            }
            let expected_sources: BTreeSet<String> =
                sources.iter().map(|row| row.book.clone()).collect();
            let current_sources: BTreeSet<String> = {
                let mut statement = conn
                    .prepare(
                        "SELECT book_id FROM entity_sources WHERE entity_id = ?1 ORDER BY book_id",
                    )
                    .map_err(|error| format!("准备来源查询失败：{error}"))?;
                let rows = statement
                    .query_map(params![new_entity], |row| row.get::<_, String>(0))
                    .map_err(|error| format!("读取来源失败：{error}"))?;
                rows.collect::<rusqlite::Result<BTreeSet<_>>>()
                    .map_err(|error| format!("读取来源失败：{error}"))?
            };
            if current_sources != expected_sources {
                return Err("拆分出的实体来源已被改动，拒绝撤销".to_string());
            }
            let expected_cards: BTreeSet<(String, String, i64)> = cards
                .iter()
                .map(|row| (row.card.clone(), row.book.clone(), row.version))
                .collect();
            let current_cards: BTreeSet<(String, String, i64)> = {
                let mut statement = conn
                    .prepare(
                        "SELECT id, book_id, version FROM concept_cards
                         WHERE entity_id = ?1 ORDER BY id",
                    )
                    .map_err(|error| format!("准备概念卡查询失败：{error}"))?;
                let rows = statement
                    .query_map(params![new_entity], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, i64>(2)?,
                        ))
                    })
                    .map_err(|error| format!("读取概念卡失败：{error}"))?;
                rows.collect::<rusqlite::Result<BTreeSet<_>>>()
                    .map_err(|error| format!("读取概念卡失败：{error}"))?
            };
            if current_cards != expected_cards {
                return Err("拆分出的实体卡片已被改动，拒绝撤销".to_string());
            }
            let extra: i64 = conn
                .query_row(
                    "SELECT
                        (SELECT COUNT(*) FROM concept_card_notes WHERE entity_id = ?1)
                      + (SELECT COUNT(*) FROM relations
                         WHERE src_entity_id = ?1 OR dst_entity_id = ?1)
                      + (SELECT COUNT(*) FROM mastery WHERE entity_id = ?1)
                      + (SELECT COUNT(*) FROM review_items WHERE entity_id = ?1)",
                    params![new_entity],
                    |row| row.get(0),
                )
                .map_err(|error| format!("检查拆分后改动失败：{error}"))?;
            if extra > 0 {
                return Err("拆分出的实体已有笔记、关系、掌握度或复习项，拒绝撤销".to_string());
            }
            for row in cards {
                let changed = conn
                    .execute(
                        "UPDATE concept_cards SET entity_id = ?2, updated_at = ?3 WHERE id = ?1",
                        params![row.card, entity, now],
                    )
                    .map_err(|error| format!("还原概念卡失败：{error}"))?;
                if changed != 1 {
                    return Err("概念卡已不存在，拒绝撤销".to_string());
                }
            }
            for row in sources {
                conn.execute(
                    "DELETE FROM entity_sources WHERE entity_id = ?1 AND book_id = ?2",
                    params![new_entity, row.book],
                )
                .map_err(|error| format!("还原实体来源失败：{error}"))?;
                conn.execute(
                    "INSERT OR IGNORE INTO entity_sources (entity_id, book_id, first_cfi)
                     VALUES (?1, ?2, ?3)",
                    params![entity, row.book, row.first_cfi],
                )
                .map_err(|error| format!("还原实体来源失败：{error}"))?;
            }
            conn.execute("DELETE FROM entities WHERE id = ?1", params![new_entity])
                .map_err(|error| format!("删除拆分实体失败：{error}"))?;
        }
        UndoAction::EntityRestore {
            entity,
            name,
            aliases_json,
            description,
            updated_at,
        } => {
            conn.execute(
                "UPDATE entities SET canonical_name = ?2, aliases_json = ?3, description = ?4,
                    updated_at = ?5 WHERE id = ?1",
                params![entity, name, aliases_json, description, updated_at],
            )
            .map_err(|error| format!("恢复实体字段失败：{error}"))?;
        }
        UndoAction::RelationUpsert {
            src,
            dst,
            kind,
            previous,
        } => match previous {
            Some(row) => {
                conn.execute(
                    "INSERT OR REPLACE INTO relations (id, src_entity_id, dst_entity_id, type,
                        weight, provenance_json, version, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                    params![
                        row.id,
                        row.src,
                        row.dst,
                        row.kind,
                        row.weight,
                        row.provenance_json,
                        row.version,
                        row.created_at
                    ],
                )
                .map_err(|error| format!("恢复关系失败：{error}"))?;
            }
            None => {
                conn.execute(
                    "DELETE FROM relations WHERE src_entity_id = ?1 AND dst_entity_id = ?2
                        AND type = ?3",
                    params![src, dst, kind],
                )
                .map_err(|error| format!("撤销关系失败：{error}"))?;
            }
        },
        UndoAction::RelationRestore { row } => {
            conn.execute(
                "INSERT OR REPLACE INTO relations (id, src_entity_id, dst_entity_id, type,
                    weight, provenance_json, version, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    row.id,
                    row.src,
                    row.dst,
                    row.kind,
                    row.weight,
                    row.provenance_json,
                    row.version,
                    row.created_at
                ],
            )
            .map_err(|error| format!("恢复关系失败：{error}"))?;
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 基线哈希
// ---------------------------------------------------------------------------

fn compute_base(conn: &Connection, keys: &BTreeSet<String>) -> Result<BaseSnapshot, String> {
    let mut items = Vec::new();
    let mut aggregate = String::new();
    for key in keys {
        let hash = base_item_hash(conn, key)?;
        aggregate.push_str(key);
        aggregate.push('|');
        aggregate.push_str(&hash);
        aggregate.push('\n');
        items.push(BaseItem {
            key: key.clone(),
            hash,
        });
    }
    Ok(BaseSnapshot {
        hash: hash_text(&aggregate),
        items,
    })
}

fn base_item_hash(conn: &Connection, key: &str) -> Result<String, String> {
    let (kind, rest) = key
        .split_once(':')
        .ok_or_else(|| format!("非法基线键：{key}"))?;
    let canonical = match kind {
        "domain" => conn
            .query_row(
                "SELECT name, description, rules_json, rules_version, status, updated_at
                 FROM domains WHERE id = ?1",
                params![rest],
                |row| {
                    Ok(format!(
                        "{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}",
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, i64>(5)?,
                    ))
                },
            )
            .optional()
            .map_err(|error| format!("读取领域基线失败：{error}"))?
            .unwrap_or_default(),
        "domain_name" => conn
            .query_row(
                "SELECT id FROM domains WHERE name = ?1 COLLATE NOCASE",
                params![rest],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|error| format!("读取领域名基线失败：{error}"))?
            .unwrap_or_default(),
        "domain_books" => {
            let mut statement = conn
                .prepare(
                    "SELECT book_id, role, weight, updated_at FROM domain_books
                     WHERE domain_id = ?1 ORDER BY book_id",
                )
                .map_err(|error| format!("准备书单基线失败：{error}"))?;
            let rows = statement
                .query_map(params![rest], |row| {
                    Ok(format!(
                        "{}\u{1f}{}\u{1f}{}\u{1f}{}",
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, f64>(2)?,
                        row.get::<_, i64>(3)?
                    ))
                })
                .map_err(|error| format!("读取书单基线失败：{error}"))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|error| format!("读取书单基线失败：{error}"))?
                .join("\n")
        }
        "domain_concepts" => {
            let mut statement = conn
                .prepare(
                    "SELECT entity_id, mode, COALESCE(note, '') FROM domain_concepts
                     WHERE domain_id = ?1 ORDER BY entity_id",
                )
                .map_err(|error| format!("准备概念基线失败：{error}"))?;
            let rows = statement
                .query_map(params![rest], |row| {
                    Ok(format!(
                        "{}\u{1f}{}\u{1f}{}",
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?
                    ))
                })
                .map_err(|error| format!("读取概念基线失败：{error}"))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|error| format!("读取概念基线失败：{error}"))?
                .join("\n")
        }
        "topic" => conn
            .query_row(
                "SELECT title, summary, weight, version, updated_at FROM domain_topics
                 WHERE id = ?1",
                params![rest],
                |row| {
                    Ok(format!(
                        "{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}",
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, f64>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, i64>(4)?
                    ))
                },
            )
            .optional()
            .map_err(|error| format!("读取主题基线失败：{error}"))?
            .unwrap_or_default(),
        "entity" => conn
            .query_row(
                "SELECT canonical_name, aliases_json, COALESCE(description, ''), merged_into,
                    updated_at FROM entities WHERE id = ?1",
                params![rest],
                |row| {
                    Ok(format!(
                        "{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}",
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                        row.get::<_, i64>(4)?
                    ))
                },
            )
            .optional()
            .map_err(|error| format!("读取实体基线失败：{error}"))?
            .unwrap_or_default(),
        "entity_name" => conn
            .query_row(
                "SELECT id FROM entities WHERE canonical_name = ?1 COLLATE NOCASE",
                params![rest],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|error| format!("读取实体名基线失败：{error}"))?
            .unwrap_or_default(),
        "entity_sources" => {
            let mut statement = conn
                .prepare(
                    "SELECT book_id, COALESCE(first_cfi, '') FROM entity_sources
                     WHERE entity_id = ?1 ORDER BY book_id",
                )
                .map_err(|error| format!("准备实体来源基线失败：{error}"))?;
            let rows = statement
                .query_map(params![rest], |row| {
                    Ok(format!(
                        "{}\u{1f}{}",
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?
                    ))
                })
                .map_err(|error| format!("读取实体来源基线失败：{error}"))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|error| format!("读取实体来源基线失败：{error}"))?
                .join("\n")
        }
        "relation" => {
            let parts: Vec<&str> = rest.split('|').collect();
            if parts.len() != 3 {
                return Err(format!("非法关系基线键：{key}"));
            }
            conn.query_row(
                "SELECT id, weight, provenance_json, version FROM relations
                 WHERE src_entity_id = ?1 AND dst_entity_id = ?2 AND type = ?3",
                params![parts[0], parts[1], parts[2]],
                |row| {
                    Ok(format!(
                        "{}\u{1f}{}\u{1f}{}\u{1f}{}",
                        row.get::<_, String>(0)?,
                        row.get::<_, f64>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?
                    ))
                },
            )
            .optional()
            .map_err(|error| format!("读取关系基线失败：{error}"))?
            .unwrap_or_default()
        }
        "relation_id" => conn
            .query_row(
                "SELECT id, weight, provenance_json, version FROM relations WHERE id = ?1",
                params![rest],
                |row| {
                    Ok(format!(
                        "{}\u{1f}{}\u{1f}{}\u{1f}{}",
                        row.get::<_, String>(0)?,
                        row.get::<_, f64>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?
                    ))
                },
            )
            .optional()
            .map_err(|error| format!("读取关系基线失败：{error}"))?
            .unwrap_or_default(),
        "domain_page" => conn
            .query_row(
                "SELECT content, version, stale, updated_at FROM domain_pages WHERE id = ?1",
                params![rest],
                |row| {
                    Ok(format!(
                        "{}\u{1f}{}\u{1f}{}\u{1f}{}",
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?
                    ))
                },
            )
            .optional()
            .map_err(|error| format!("读取领域页基线失败：{error}"))?
            .unwrap_or_default(),
        "concept_card" => {
            let parts: Vec<&str> = rest.split('|').collect();
            if parts.len() != 2 {
                return Err(format!("非法概念卡基线键：{key}"));
            }
            conn.query_row(
                "SELECT id, definition, points_json, version FROM concept_cards
                 WHERE entity_id = ?1 AND book_id = ?2 ORDER BY version DESC LIMIT 1",
                params![parts[0], parts[1]],
                |row| {
                    Ok(format!(
                        "{}\u{1f}{}\u{1f}{}\u{1f}{}",
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?
                    ))
                },
            )
            .optional()
            .map_err(|error| format!("读取概念卡基线失败：{error}"))?
            .unwrap_or_default()
        }
        "book" => conn
            .query_row(
                "SELECT title, format, created_at FROM books WHERE id = ?1",
                params![rest],
                |row| {
                    Ok(format!(
                        "{}\u{1f}{}\u{1f}{}",
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?
                    ))
                },
            )
            .optional()
            .map_err(|error| format!("读取书籍基线失败：{error}"))?
            .unwrap_or_default(),
        other => return Err(format!("未知基线类型：{other}")),
    };
    Ok(hash_text(&canonical))
}

// ---------------------------------------------------------------------------
// 影响面
// ---------------------------------------------------------------------------

fn compute_impact(conn: &Connection, ops: &[ChangeOp]) -> Result<Impact, String> {
    let mut pages: BTreeSet<String> = BTreeSet::new();
    let mut books: BTreeSet<String> = BTreeSet::new();
    let mut entities: BTreeSet<String> = BTreeSet::new();
    let mut topics: BTreeSet<String> = BTreeSet::new();
    let mut new_relations: BTreeSet<(String, String, String)> = BTreeSet::new();
    for op in ops {
        match op {
            ChangeOp::DomainCreate { books: list, .. } => {
                for item in list {
                    books.insert(item.id.clone());
                }
            }
            ChangeOp::DomainUpdate { domain, .. } | ChangeOp::DomainArchive { domain } => {
                domain_scope_ids(conn, domain, &mut pages, &mut books, &mut entities)?;
            }
            ChangeOp::DomainAddBooks {
                domain,
                books: list,
            } => {
                domain_scope_ids(conn, domain, &mut pages, &mut books, &mut entities)?;
                for item in list {
                    books.insert(item.id.clone());
                }
            }
            ChangeOp::DomainRemoveBooks { domain, book_ids } => {
                domain_scope_ids(conn, domain, &mut pages, &mut books, &mut entities)?;
                for id in book_ids {
                    books.insert(id.clone());
                }
            }
            ChangeOp::DomainPinConcepts {
                domain,
                entities: list,
                ..
            } => {
                domain_scope_ids(conn, domain, &mut pages, &mut books, &mut entities)?;
                for id in list {
                    entities.insert(id.clone());
                }
            }
            ChangeOp::TopicRename { topic, .. } => {
                let domain = topic_domain(conn, topic)?;
                domain_scope_ids(conn, &domain, &mut pages, &mut books, &mut entities)?;
                topics.insert(topic.clone());
            }
            ChangeOp::TopicMerge {
                source_topics,
                target_topic,
            } => {
                for topic in source_topics.iter().chain(std::iter::once(target_topic)) {
                    let domain = topic_domain(conn, topic)?;
                    domain_scope_ids(conn, &domain, &mut pages, &mut books, &mut entities)?;
                    topics.insert(topic.clone());
                }
            }
            ChangeOp::EntityMerge { source, target } => {
                entities.insert(source.clone());
                entities.insert(target.clone());
                let scope: BTreeSet<String> = BTreeSet::from([source.clone(), target.clone()]);
                entity_scope_ids(conn, &scope, &mut pages, &mut books)?;
            }
            ChangeOp::EntitySplit { entity, .. } => {
                entities.insert(entity.clone());
                let scope = BTreeSet::from([entity.clone()]);
                entity_scope_ids(conn, &scope, &mut pages, &mut books)?;
            }
            ChangeOp::EntityUpdate { entity, .. } => {
                entities.insert(entity.clone());
                let scope = BTreeSet::from([entity.clone()]);
                entity_scope_ids(conn, &scope, &mut pages, &mut books)?;
            }
            ChangeOp::RelationUpsert { src, dst, kind, .. } => {
                entities.insert(src.clone());
                entities.insert(dst.clone());
                let scope = BTreeSet::from([src.clone(), dst.clone()]);
                entity_scope_ids(conn, &scope, &mut pages, &mut books)?;
                let kind = normalize_relation_type(kind);
                let exists: bool = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM relations
                            WHERE src_entity_id = ?1 AND dst_entity_id = ?2 AND type = ?3)",
                        params![src, dst, kind],
                        |row| row.get(0),
                    )
                    .map_err(|error| format!("检查关系失败：{error}"))?;
                if !exists {
                    new_relations.insert((src.clone(), dst.clone(), kind));
                }
            }
            ChangeOp::RelationDelete { relation_id } => {
                if let Some((src, dst)) = relation_ends(conn, relation_id)? {
                    let scope = BTreeSet::from([src.clone(), dst.clone()]);
                    entity_scope_ids(conn, &scope, &mut pages, &mut books)?;
                    entities.insert(src);
                    entities.insert(dst);
                }
            }
            ChangeOp::PageUpdate {
                scope,
                owner_id,
                path,
                ..
            } => {
                if scope == "domain" {
                    let page_id = domain_page_id(conn, owner_id, path)?;
                    if let Some((book_ids, entity_ids)) = page_refs(conn, &page_id)? {
                        for id in book_ids {
                            books.insert(id);
                        }
                        for id in entity_ids {
                            entities.insert(id);
                        }
                    }
                    pages.insert(page_id);
                }
            }
            ChangeOp::ConceptCardUpsert { entity, book, .. } => {
                entities.insert(entity.clone());
                books.insert(book.clone());
            }
            ChangeOp::CompileStart { scope, owner_id } => match scope.as_str() {
                "domain" => {
                    domain_scope_ids(conn, owner_id, &mut pages, &mut books, &mut entities)?;
                }
                "book" => {
                    books.insert(owner_id.clone());
                }
                _ => {}
            },
        }
    }
    Ok(Impact {
        pages: pages.len() as i64,
        books: books.len() as i64,
        entities: entities.len() as i64,
        relations_need_review: count_relations_touching(conn, &entities)?
            + new_relations.len() as i64,
        topics: topics.len() as i64,
    })
}

/// 实体直接影响的来源书与包含这些实体的领域页。
fn entity_scope_ids(
    conn: &Connection,
    entities: &BTreeSet<String>,
    pages: &mut BTreeSet<String>,
    books: &mut BTreeSet<String>,
) -> Result<(), String> {
    for entity in entities {
        let mut statement = conn
            .prepare("SELECT book_id FROM entity_sources WHERE entity_id = ?1")
            .map_err(|error| format!("准备实体来源查询失败：{error}"))?;
        let rows = statement
            .query_map(params![entity], |row| row.get::<_, String>(0))
            .map_err(|error| format!("读取实体来源失败：{error}"))?;
        for row in rows {
            books.insert(row.map_err(|error| format!("读取实体来源失败：{error}"))?);
        }
    }
    let mut statement = conn
        .prepare("SELECT id, entity_ids_json FROM domain_pages")
        .map_err(|error| format!("准备领域页查询失败：{error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| format!("读取领域页失败：{error}"))?;
    for row in rows {
        let (page, refs) = row.map_err(|error| format!("读取领域页失败：{error}"))?;
        let refs: Vec<String> = serde_json::from_str(&refs).unwrap_or_default();
        if refs.iter().any(|id| entities.contains(id)) {
            pages.insert(page);
        }
    }
    Ok(())
}

fn domain_scope_ids(
    conn: &Connection,
    domain: &str,
    pages: &mut BTreeSet<String>,
    books: &mut BTreeSet<String>,
    entities: &mut BTreeSet<String>,
) -> Result<(), String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM domains WHERE id = ?1)",
            params![domain],
            |row| row.get(0),
        )
        .map_err(|error| format!("检查领域失败：{error}"))?;
    if !exists {
        return Err("领域不存在".to_string());
    }
    {
        let mut statement = conn
            .prepare("SELECT id FROM domain_pages WHERE domain_id = ?1")
            .map_err(|error| format!("准备领域页查询失败：{error}"))?;
        let rows = statement
            .query_map(params![domain], |row| row.get::<_, String>(0))
            .map_err(|error| format!("读取领域页失败：{error}"))?;
        for row in rows {
            pages.insert(row.map_err(|error| format!("读取领域页失败：{error}"))?);
        }
    }
    {
        let mut statement = conn
            .prepare("SELECT book_id FROM domain_books WHERE domain_id = ?1")
            .map_err(|error| format!("准备领域书单查询失败：{error}"))?;
        let rows = statement
            .query_map(params![domain], |row| row.get::<_, String>(0))
            .map_err(|error| format!("读取领域书单失败：{error}"))?;
        for row in rows {
            books.insert(row.map_err(|error| format!("读取领域书单失败：{error}"))?);
        }
    }
    {
        let mut statement = conn
            .prepare("SELECT entity_id FROM domain_concepts WHERE domain_id = ?1")
            .map_err(|error| format!("准备领域概念查询失败：{error}"))?;
        let rows = statement
            .query_map(params![domain], |row| row.get::<_, String>(0))
            .map_err(|error| format!("读取领域概念失败：{error}"))?;
        for row in rows {
            entities.insert(row.map_err(|error| format!("读取领域概念失败：{error}"))?);
        }
    }
    Ok(())
}

fn count_relations_touching(conn: &Connection, entities: &BTreeSet<String>) -> Result<i64, String> {
    if entities.is_empty() {
        return Ok(0);
    }
    let mut statement = conn
        .prepare("SELECT src_entity_id, dst_entity_id FROM relations")
        .map_err(|error| format!("准备关系查询失败：{error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| format!("读取关系失败：{error}"))?;
    let mut count = 0;
    for row in rows {
        let (src, dst) = row.map_err(|error| format!("读取关系失败：{error}"))?;
        if entities.contains(&src) || entities.contains(&dst) {
            count += 1;
        }
    }
    Ok(count)
}

fn domain_page_id(conn: &Connection, domain_id: &str, path: &str) -> Result<String, String> {
    conn.query_row(
        "SELECT id FROM domain_pages WHERE domain_id = ?1 AND path = ?2",
        params![domain_id, path],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| format!("读取领域页失败：{error}"))?
    .ok_or_else(|| "领域页不存在".to_string())
}

fn page_refs(
    conn: &Connection,
    page_id: &str,
) -> Result<Option<(Vec<String>, Vec<String>)>, String> {
    let row = conn
        .query_row(
            "SELECT source_book_ids_json, entity_ids_json FROM domain_pages WHERE id = ?1",
            params![page_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(|error| format!("读取领域页引用失败：{error}"))?;
    let Some((books, entities)) = row else {
        return Ok(None);
    };
    let books = serde_json::from_str::<Vec<String>>(&books).unwrap_or_default();
    let entities = serde_json::from_str::<Vec<String>>(&entities).unwrap_or_default();
    Ok(Some((books, entities)))
}

fn topic_domain(conn: &Connection, topic: &str) -> Result<String, String> {
    conn.query_row(
        "SELECT domain_id FROM domain_topics WHERE id = ?1",
        params![topic],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| format!("读取主题失败：{error}"))?
    .ok_or_else(|| "主题不存在".to_string())
}

fn relation_ends(conn: &Connection, relation_id: &str) -> Result<Option<(String, String)>, String> {
    conn.query_row(
        "SELECT src_entity_id, dst_entity_id FROM relations WHERE id = ?1",
        params![relation_id],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    )
    .optional()
    .map_err(|error| format!("读取关系失败：{error}"))
}

// ---------------------------------------------------------------------------
// 引用与基线键
// ---------------------------------------------------------------------------

fn op_base_keys(conn: &Connection, op: &ChangeOp) -> Result<Vec<String>, String> {
    let mut keys = Vec::new();
    match op {
        ChangeOp::DomainCreate { name, .. } => {
            keys.push(format!("domain_name:{}", name.trim()));
        }
        ChangeOp::DomainUpdate { domain, .. } | ChangeOp::DomainArchive { domain } => {
            require_domain(conn, domain)?;
            keys.push(format!("domain:{domain}"));
        }
        ChangeOp::DomainAddBooks { domain, books } => {
            require_domain(conn, domain)?;
            for book in books {
                require_book(conn, &book.id)?;
            }
            keys.push(format!("domain:{domain}"));
            keys.push(format!("domain_books:{domain}"));
        }
        ChangeOp::DomainRemoveBooks { domain, book_ids } => {
            require_domain(conn, domain)?;
            for book in book_ids {
                require_book(conn, book)?;
            }
            keys.push(format!("domain_books:{domain}"));
        }
        ChangeOp::DomainPinConcepts {
            domain, entities, ..
        } => {
            require_domain(conn, domain)?;
            for entity in entities {
                require_entity(conn, entity)?;
            }
            keys.push(format!("domain_concepts:{domain}"));
        }
        ChangeOp::TopicRename { topic, .. } => {
            topic_domain(conn, topic)?;
            keys.push(format!("topic:{topic}"));
        }
        ChangeOp::TopicMerge {
            source_topics,
            target_topic,
        } => {
            for topic in source_topics.iter().chain(std::iter::once(target_topic)) {
                topic_domain(conn, topic)?;
                keys.push(format!("topic:{topic}"));
            }
            for topic in source_topics {
                let mut statement = conn
                    .prepare("SELECT id FROM domain_pages WHERE topic_id = ?1 ORDER BY id")
                    .map_err(|error| format!("准备主题页查询失败：{error}"))?;
                let rows = statement
                    .query_map(params![topic], |row| row.get::<_, String>(0))
                    .map_err(|error| format!("读取主题页失败：{error}"))?;
                for row in rows {
                    keys.push(format!(
                        "domain_page:{}",
                        row.map_err(|error| format!("读取主题页失败：{error}"))?
                    ));
                }
            }
        }
        ChangeOp::EntityMerge { source, target } => {
            require_entity(conn, source)?;
            require_entity(conn, target)?;
            if entity_merged_into(conn, target)?.is_some() {
                return Err("目标实体已合并，请先撤销后再合并".to_string());
            }
            keys.push(format!("entity:{source}"));
            keys.push(format!("entity:{target}"));
            keys.push(format!("entity_sources:{source}"));
            keys.push(format!("entity_sources:{target}"));
            for entity in [source, target] {
                let mut statement = conn
                    .prepare(
                        "SELECT id FROM relations WHERE src_entity_id = ?1 OR dst_entity_id = ?1
                         ORDER BY id",
                    )
                    .map_err(|error| format!("准备关系基线查询失败：{error}"))?;
                let rows = statement
                    .query_map(params![entity], |row| row.get::<_, String>(0))
                    .map_err(|error| format!("读取关系基线失败：{error}"))?;
                for row in rows {
                    keys.push(format!(
                        "relation_id:{}",
                        row.map_err(|error| format!("读取关系基线失败：{error}"))?
                    ));
                }
                let mut statement = conn
                    .prepare("SELECT DISTINCT domain_id FROM domain_concepts WHERE entity_id = ?1")
                    .map_err(|error| format!("准备领域概念基线查询失败：{error}"))?;
                let rows = statement
                    .query_map(params![entity], |row| row.get::<_, String>(0))
                    .map_err(|error| format!("读取领域概念基线失败：{error}"))?;
                for row in rows {
                    keys.push(format!(
                        "domain_concepts:{}",
                        row.map_err(|error| format!("读取领域概念基线失败：{error}"))?
                    ));
                }
            }
        }
        ChangeOp::EntitySplit {
            entity,
            new_name,
            sources,
            cards,
            ..
        } => {
            require_entity(conn, entity)?;
            keys.push(format!("entity:{entity}"));
            keys.push(format!("entity_sources:{entity}"));
            keys.push(format!("entity_name:{}", new_name.trim()));
            for book in sources {
                let exists: bool = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM entity_sources
                            WHERE entity_id = ?1 AND book_id = ?2)",
                        params![entity, book],
                        |row| row.get(0),
                    )
                    .map_err(|error| format!("检查实体来源失败：{error}"))?;
                if !exists {
                    return Err(format!("待拆来源不存在：{book}"));
                }
            }
            for card in cards {
                let row: Option<(String, String)> = conn
                    .query_row(
                        "SELECT book_id, entity_id FROM concept_cards WHERE id = ?1",
                        params![card],
                        |result| Ok((result.get(0)?, result.get(1)?)),
                    )
                    .optional()
                    .map_err(|error| format!("读取概念卡基线失败：{error}"))?;
                let Some((book, owner)) = row else {
                    return Err(format!("概念卡不存在：{card}"));
                };
                if owner != *entity {
                    return Err(format!("概念卡不属于待拆实体：{card}"));
                }
                keys.push(format!("concept_card:{entity}|{book}"));
            }
        }
        ChangeOp::EntityUpdate { entity, name, .. } => {
            require_entity(conn, entity)?;
            keys.push(format!("entity:{entity}"));
            if let Some(name) = name {
                keys.push(format!("entity_name:{}", name.trim()));
            }
        }
        ChangeOp::RelationUpsert { src, dst, kind, .. } => {
            require_entity(conn, src)?;
            require_entity(conn, dst)?;
            let kind = normalize_relation_type(kind);
            keys.push(format!("relation:{src}|{dst}|{kind}"));
        }
        ChangeOp::RelationDelete { relation_id } => {
            relation_ends(conn, relation_id)?.ok_or_else(|| "关系不存在".to_string())?;
            keys.push(format!("relation_id:{relation_id}"));
        }
        ChangeOp::PageUpdate {
            scope,
            owner_id,
            path,
            ..
        } => {
            if scope != "domain" {
                return Err("v1 仅支持更新领域页".to_string());
            }
            let page_id = domain_page_id(conn, owner_id, path)?;
            keys.push(format!("domain_page:{page_id}"));
        }
        ChangeOp::ConceptCardUpsert { entity, book, .. } => {
            require_entity(conn, entity)?;
            require_book(conn, book)?;
            keys.push(format!("concept_card:{entity}|{book}"));
        }
        ChangeOp::CompileStart { scope, owner_id } => match scope.as_str() {
            "domain" => {
                require_domain(conn, owner_id)?;
                keys.push(format!("domain:{owner_id}"));
            }
            "book" => {
                require_book(conn, owner_id)?;
                keys.push(format!("book:{owner_id}"));
            }
            _ => return Err("未知编译范围".to_string()),
        },
    }
    Ok(keys)
}

fn require_domain(conn: &Connection, id: &str) -> Result<(), String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM domains WHERE id = ?1)",
            params![id],
            |row| row.get(0),
        )
        .map_err(|error| format!("检查领域失败：{error}"))?;
    if exists {
        Ok(())
    } else {
        Err(format!("领域不存在：{id}"))
    }
}

fn require_book(conn: &Connection, id: &str) -> Result<(), String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1)",
            params![id],
            |row| row.get(0),
        )
        .map_err(|error| format!("检查书籍失败：{error}"))?;
    if exists {
        Ok(())
    } else {
        Err(format!("书籍不存在：{id}"))
    }
}

fn require_entity(conn: &Connection, id: &str) -> Result<(), String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM entities WHERE id = ?1)",
            params![id],
            |row| row.get(0),
        )
        .map_err(|error| format!("检查实体失败：{error}"))?;
    if exists {
        Ok(())
    } else {
        Err(format!("实体不存在：{id}"))
    }
}

fn validate_books(books: &[OpBook]) -> Result<(), String> {
    if books.len() > 50 {
        return Err("单次最多操作 50 本书".to_string());
    }
    for book in books {
        if !valid_id(&book.id) {
            return Err("书籍 id 不合法".to_string());
        }
        if !matches!(book.role.as_str(), "core" | "adjacent") {
            return Err(format!("未知书单角色：{}", book.role));
        }
        if !(book.weight > 0.0 && book.weight <= 2.0) || !book.weight.is_finite() {
            return Err("书单权重必须在 (0, 2] 内".to_string());
        }
    }
    Ok(())
}

fn validate_op_payload(op: &ChangeOp) -> Result<(), String> {
    match op {
        ChangeOp::DomainCreate {
            name,
            description,
            rules,
            books,
        } => {
            if !valid_text(name, 120) {
                return Err("领域名称不合法".to_string());
            }
            if description.chars().count() > 4000 || description.contains('\0') {
                return Err("领域描述过长或含非法字符".to_string());
            }
            if let Some(rules) = rules {
                if !rules.is_object() {
                    return Err("领域规则必须是对象".to_string());
                }
            }
            validate_books(books)?;
        }
        ChangeOp::DomainUpdate { domain, patch } => {
            if !valid_id(domain) {
                return Err("领域 id 不合法".to_string());
            }
            let map = patch
                .as_object()
                .ok_or_else(|| "patch 必须是对象".to_string())?;
            if map.is_empty() {
                return Err("patch 为空".to_string());
            }
            for key in map.keys() {
                if !matches!(key.as_str(), "name" | "description" | "rules") {
                    return Err(format!("不允许修改字段：{key}"));
                }
            }
            if let Some(value) = map.get("name") {
                let name = value
                    .as_str()
                    .ok_or_else(|| "领域名称必须是字符串".to_string())?;
                if !valid_text(name, 120) {
                    return Err("领域名称不合法".to_string());
                }
            }
            if let Some(value) = map.get("description") {
                if !value.is_string() {
                    return Err("领域描述必须是字符串".to_string());
                }
            }
            if let Some(value) = map.get("rules") {
                if !value.is_object() {
                    return Err("领域规则必须是对象".to_string());
                }
            }
        }
        ChangeOp::DomainArchive { domain } => {
            if !valid_id(domain) {
                return Err("领域 id 不合法".to_string());
            }
        }
        ChangeOp::DomainAddBooks { domain, books } => {
            if !valid_id(domain) {
                return Err("领域 id 不合法".to_string());
            }
            validate_books(books)?;
        }
        ChangeOp::DomainRemoveBooks { domain, book_ids } => {
            if !valid_id(domain) {
                return Err("领域 id 不合法".to_string());
            }
            if book_ids.is_empty() || book_ids.len() > 50 {
                return Err("书单数量不合法".to_string());
            }
            if !book_ids.iter().all(|id| valid_id(id)) {
                return Err("书籍 id 不合法".to_string());
            }
        }
        ChangeOp::DomainPinConcepts {
            domain,
            mode,
            entities,
        } => {
            if !valid_id(domain) {
                return Err("领域 id 不合法".to_string());
            }
            if !matches!(mode.as_str(), "pin" | "exclude" | "clear") {
                return Err(format!("未知概念取舍模式：{mode}"));
            }
            if entities.len() > 200 {
                return Err("单次最多操作 200 个概念".to_string());
            }
            if !entities.iter().all(|id| valid_id(id)) {
                return Err("概念 id 不合法".to_string());
            }
        }
        ChangeOp::TopicRename { topic, title } => {
            if !valid_id(topic) {
                return Err("主题 id 不合法".to_string());
            }
            if !valid_text(title, 120) {
                return Err("主题标题不合法".to_string());
            }
        }
        ChangeOp::TopicMerge {
            source_topics,
            target_topic,
        } => {
            if source_topics.is_empty() || source_topics.len() > 20 {
                return Err("待合并主题数量不合法".to_string());
            }
            if !source_topics.iter().all(|id| valid_id(id)) || !valid_id(target_topic) {
                return Err("主题 id 不合法".to_string());
            }
            if source_topics.contains(target_topic) {
                return Err("来源主题不能包含目标主题".to_string());
            }
        }
        ChangeOp::EntityMerge { source, target } => {
            if !valid_id(source) || !valid_id(target) || source == target {
                return Err("实体合并参数不合法".to_string());
            }
        }
        ChangeOp::EntitySplit {
            entity,
            new_name,
            aliases,
            sources,
            cards,
        } => {
            if !valid_id(entity) || !valid_text(new_name, 120) {
                return Err("实体拆分参数不合法".to_string());
            }
            if aliases.len() > 20
                || !aliases.iter().all(|alias| valid_text(alias, 80))
                || sources.len() > 50
                || cards.len() > 50
            {
                return Err("实体拆分载荷过大".to_string());
            }
            if !sources.iter().all(|id| valid_id(id)) || !cards.iter().all(|id| valid_id(id)) {
                return Err("实体拆分引用 id 不合法".to_string());
            }
        }
        ChangeOp::EntityUpdate {
            entity,
            name,
            aliases,
            description,
        } => {
            if !valid_id(entity) {
                return Err("实体 id 不合法".to_string());
            }
            if name.is_none() && aliases.is_none() && description.is_none() {
                return Err("实体更新没有可修改字段".to_string());
            }
            if let Some(name) = name {
                if !valid_text(name, 120) {
                    return Err("实体名称不合法".to_string());
                }
            }
            if let Some(aliases) = aliases {
                if aliases.len() > 20 || !aliases.iter().all(|alias| valid_text(alias, 80)) {
                    return Err("实体别名不合法".to_string());
                }
            }
            if let Some(description) = description {
                if description.chars().count() > 4000 {
                    return Err("实体描述过长".to_string());
                }
            }
        }
        ChangeOp::RelationUpsert {
            src,
            dst,
            kind,
            weight,
            provenance,
        } => {
            if !valid_id(src) || !valid_id(dst) || !valid_text(kind, 60) {
                return Err("关系参数不合法".to_string());
            }
            if kind.contains('|') {
                return Err("关系类型不能包含竖线".to_string());
            }
            if normalize_relation_type(kind).is_empty() {
                return Err("关系类型不能为空".to_string());
            }
            if !weight.is_finite() || *weight <= 0.0 || *weight > 10.0 {
                return Err("关系权重必须在 (0, 10] 内".to_string());
            }
            if provenance_is_empty(provenance) {
                return Err("关系出处不能为空".to_string());
            }
        }
        ChangeOp::RelationDelete { relation_id } => {
            if !valid_id(relation_id) {
                return Err("关系 id 不合法".to_string());
            }
        }
        ChangeOp::PageUpdate {
            scope,
            owner_id,
            path,
            content,
            base_hash,
        } => {
            validate_scope(scope)?;
            if !valid_id(owner_id) || !valid_text(path, 400) {
                return Err("页面定位参数不合法".to_string());
            }
            if content.chars().count() > MAX_CONTENT || content.contains('\0') {
                return Err("页面正文过长或含非法字符".to_string());
            }
            if base_hash.chars().count() > 128 || base_hash.contains('\0') {
                return Err("页面基线不合法".to_string());
            }
        }
        ChangeOp::ConceptCardUpsert {
            entity,
            book,
            definition,
            points,
            cfis,
        } => {
            if !valid_id(entity) || !valid_id(book) || !valid_text(definition, 4000) {
                return Err("概念卡参数不合法".to_string());
            }
            if points.len() > 50 || cfis.len() > 100 {
                return Err("概念卡载荷过大".to_string());
            }
        }
        ChangeOp::CompileStart { scope, owner_id } => {
            validate_scope(scope)?;
            if scope == "library" {
                return Err("v1 不支持整库编译".to_string());
            }
            if !valid_id(owner_id) {
                return Err("编译范围 id 不合法".to_string());
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 冲突检测与解决
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictRow {
    pub id: String,
    pub scope: String,
    pub owner_id: String,
    pub kind: String,
    pub severity: String,
    pub status: String,
    pub subject_key: String,
    pub detection_key: String,
    pub left_json: String,
    pub right_json: String,
    pub resolution_json: Option<String>,
    pub detected_at: i64,
    pub resolved_at: Option<i64>,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
#[cfg(test)]
struct EntityBrief {
    id: String,
    canonical_name: String,
    aliases_json: String,
}

#[cfg(test)]
pub(crate) fn detect_conflicts(
    conn: &Connection,
    scope: &str,
    owner_id: &str,
) -> Result<Vec<ConflictRow>, String> {
    validate_scope(scope)?;
    let entities = scoped_entities(conn, scope, owner_id)?;
    let books = scoped_books(conn, scope, owner_id)?;
    let now = crate::now_millis();
    detect_definition_conflicts(conn, scope, owner_id, &entities, books.as_ref(), now)?;
    detect_relation_conflicts(conn, scope, owner_id, &entities, now)?;
    detect_alias_conflicts(conn, scope, owner_id, &entities, now)?;
    list_conflicts(conn, scope, owner_id, None)
}

#[cfg(test)]
fn scoped_entities(
    conn: &Connection,
    scope: &str,
    owner_id: &str,
) -> Result<Vec<EntityBrief>, String> {
    let sql = match scope {
        "library" => {
            "SELECT id, canonical_name, aliases_json FROM entities
             WHERE merged_into IS NULL ORDER BY id"
        }
        "book" => {
            "SELECT e.id, e.canonical_name, e.aliases_json FROM entities e
             WHERE e.merged_into IS NULL AND EXISTS (
                SELECT 1 FROM entity_sources s WHERE s.entity_id = e.id AND s.book_id = ?1)
             ORDER BY e.id"
        }
        "domain" => {
            require_domain(conn, owner_id)?;
            "SELECT e.id, e.canonical_name, e.aliases_json FROM entities e
             WHERE e.merged_into IS NULL AND EXISTS (
                SELECT 1 FROM entity_sources s
                JOIN domain_books db ON db.book_id = s.book_id
                WHERE s.entity_id = e.id AND db.domain_id = ?1)
             ORDER BY e.id"
        }
        _ => return Err(format!("未知 scope：{scope}")),
    };
    let mut statement = conn
        .prepare(sql)
        .map_err(|error| format!("准备实体范围查询失败：{error}"))?;
    let mut entities = Vec::new();
    if scope == "library" {
        let rows = statement
            .query_map([], |row| {
                Ok(EntityBrief {
                    id: row.get(0)?,
                    canonical_name: row.get(1)?,
                    aliases_json: row.get(2)?,
                })
            })
            .map_err(|error| format!("读取实体范围失败：{error}"))?;
        for row in rows {
            entities.push(row.map_err(|error| format!("读取实体范围失败：{error}"))?);
        }
    } else {
        let rows = statement
            .query_map(params![owner_id], |row| {
                Ok(EntityBrief {
                    id: row.get(0)?,
                    canonical_name: row.get(1)?,
                    aliases_json: row.get(2)?,
                })
            })
            .map_err(|error| format!("读取实体范围失败：{error}"))?;
        for row in rows {
            entities.push(row.map_err(|error| format!("读取实体范围失败：{error}"))?);
        }
    }
    Ok(entities)
}

#[cfg(test)]
fn scoped_books(
    conn: &Connection,
    scope: &str,
    owner_id: &str,
) -> Result<Option<BTreeSet<String>>, String> {
    match scope {
        "library" => Ok(None),
        "book" => Ok(Some(BTreeSet::from([owner_id.to_string()]))),
        "domain" => {
            let mut statement = conn
                .prepare("SELECT book_id FROM domain_books WHERE domain_id = ?1")
                .map_err(|error| format!("准备领域书单查询失败：{error}"))?;
            let rows = statement
                .query_map(params![owner_id], |row| row.get::<_, String>(0))
                .map_err(|error| format!("读取领域书单失败：{error}"))?;
            let mut books = BTreeSet::new();
            for row in rows {
                books.insert(row.map_err(|error| format!("读取领域书单失败：{error}"))?);
            }
            Ok(Some(books))
        }
        _ => Err(format!("未知 scope：{scope}")),
    }
}

#[cfg(test)]
fn normalize_term(value: &str) -> String {
    value
        .chars()
        .filter(|ch| ch.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

#[cfg(test)]
fn detect_definition_conflicts(
    conn: &Connection,
    scope: &str,
    owner_id: &str,
    entities: &[EntityBrief],
    books: Option<&BTreeSet<String>>,
    now: i64,
) -> Result<(), String> {
    let allowed: BTreeSet<&str> = entities.iter().map(|item| item.id.as_str()).collect();
    let mut statement = conn
        .prepare(
            "SELECT entity_id, book_id, definition, version FROM concept_cards
             ORDER BY entity_id, book_id, version DESC",
        )
        .map_err(|error| format!("准备概念卡查询失败：{error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|error| format!("读取概念卡失败：{error}"))?;
    let mut cards: BTreeMap<(String, String), (String, String)> = BTreeMap::new();
    for row in rows {
        let (entity, book, definition) = row.map_err(|error| format!("读取概念卡失败：{error}"))?;
        if !allowed.contains(entity.as_str()) {
            continue;
        }
        if let Some(books) = books {
            if !books.contains(&book) {
                continue;
            }
        }
        cards
            .entry((entity, book))
            .or_insert_with(|| (definition.clone(), normalize_term(&definition)));
    }
    let mut grouped: BTreeMap<String, Vec<((String, String), String)>> = BTreeMap::new();
    for ((entity, book), (raw, norm)) in cards {
        grouped.entry(entity).or_default().push(((book, raw), norm));
    }
    for (entity, values) in grouped {
        let mut distinct: Vec<((String, String), String)> = Vec::new();
        for item in values {
            if !distinct.iter().any(|existing| existing.1 == item.1) {
                distinct.push(item);
            }
        }
        if distinct.len() < 2 {
            continue;
        }
        let ((left_book, left_def), _) = &distinct[0];
        let ((right_book, right_def), _) = &distinct[1];
        let detection_key = hash_text(&format!(
            "definition_divergence|{scope}|{owner_id}|{entity}|{left_book}|{right_book}"
        ));
        insert_conflict(
            conn,
            scope,
            owner_id,
            "definition_divergence",
            "medium",
            &entity,
            &detection_key,
            &json!({"entityId": entity, "bookId": left_book, "definition": left_def}),
            &json!({"entityId": entity, "bookId": right_book, "definition": right_def}),
            now,
        )?;
    }
    Ok(())
}

#[cfg(test)]
fn detect_relation_conflicts(
    conn: &Connection,
    scope: &str,
    owner_id: &str,
    entities: &[EntityBrief],
    now: i64,
) -> Result<(), String> {
    let allowed: BTreeSet<&str> = entities.iter().map(|item| item.id.as_str()).collect();
    let mut statement = conn
        .prepare(
            "SELECT id, src_entity_id, dst_entity_id, type, weight, provenance_json
             FROM relations ORDER BY id",
        )
        .map_err(|error| format!("准备关系查询失败：{error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, f64>(4)?,
                row.get::<_, String>(5)?,
            ))
        })
        .map_err(|error| format!("读取关系失败：{error}"))?;
    let mut groups: BTreeMap<(String, String, String), Vec<Value>> = BTreeMap::new();
    for row in rows {
        let (id, src, dst, kind, weight, provenance) =
            row.map_err(|error| format!("读取关系失败：{error}"))?;
        if !allowed.contains(src.as_str()) || !allowed.contains(dst.as_str()) {
            continue;
        }
        if !ASYMMETRIC_RELATIONS.contains(&kind.as_str()) {
            continue;
        }
        let pair = if src <= dst {
            (src.clone(), dst.clone())
        } else {
            (dst.clone(), src.clone())
        };
        let provenance = serde_json::from_str::<Value>(&provenance).unwrap_or(Value::Null);
        groups
            .entry((pair.0, pair.1, kind.clone()))
            .or_default()
            .push(json!({
                "relationId": id,
                "src": src,
                "dst": dst,
                "type": kind,
                "weight": weight,
                "provenance": provenance,
            }));
    }
    for ((left_entity, right_entity, kind), values) in groups {
        if values.len() < 2 {
            continue;
        }
        let forward = values
            .iter()
            .find(|value| value["src"] == left_entity && value["dst"] == right_entity);
        let backward = values
            .iter()
            .find(|value| value["src"] == right_entity && value["dst"] == left_entity);
        let (Some(left), Some(right)) = (forward, backward) else {
            continue;
        };
        let subject = format!("{kind}:{left_entity}:{right_entity}");
        let detection_key = hash_text(&format!(
            "relation_contradiction|{scope}|{owner_id}|{kind}|{left_entity}|{right_entity}"
        ));
        insert_conflict(
            conn,
            scope,
            owner_id,
            "relation_contradiction",
            "high",
            &subject,
            &detection_key,
            left,
            right,
            now,
        )?;
    }
    Ok(())
}

#[cfg(test)]
fn detect_alias_conflicts(
    conn: &Connection,
    scope: &str,
    owner_id: &str,
    entities: &[EntityBrief],
    now: i64,
) -> Result<(), String> {
    let _ = conn;
    let mut terms: BTreeMap<String, Vec<(String, String, String)>> = BTreeMap::new();
    for entity in entities {
        terms
            .entry(normalize_term(&entity.canonical_name))
            .or_default()
            .push((
                entity.id.clone(),
                "canonical".to_string(),
                entity.canonical_name.clone(),
            ));
        let aliases: Vec<String> = serde_json::from_str(&entity.aliases_json).unwrap_or_default();
        for alias in aliases {
            let normalized = normalize_term(&alias);
            if normalized.is_empty() {
                continue;
            }
            terms.entry(normalized).or_default().push((
                entity.id.clone(),
                "alias".to_string(),
                alias,
            ));
        }
    }
    for (term, mut values) in terms {
        if term.is_empty() {
            continue;
        }
        values.sort();
        values.dedup_by(|left, right| left.0 == right.0);
        if values.len() < 2 {
            continue;
        }
        let (left_id, left_field, left_term) = &values[0];
        let (right_id, right_field, right_term) = &values[1];
        let detection_key = hash_text(&format!(
            "alias_collision|{scope}|{owner_id}|{term}|{left_id}|{right_id}"
        ));
        insert_conflict(
            conn,
            scope,
            owner_id,
            "alias_collision",
            "medium",
            &term,
            &detection_key,
            &json!({"entityId": left_id, "field": left_field, "term": left_term}),
            &json!({"entityId": right_id, "field": right_field, "term": right_term}),
            now,
        )?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn insert_conflict(
    conn: &Connection,
    scope: &str,
    owner_id: &str,
    kind: &str,
    severity: &str,
    subject_key: &str,
    detection_key: &str,
    left: &Value,
    right: &Value,
    now: i64,
) -> Result<bool, String> {
    let inserted = conn
        .execute(
            "INSERT INTO knowledge_conflicts (id, scope, owner_id, kind, severity, status,
                subject_key, detection_key, left_json, right_json, resolution_json, detected_at,
                resolved_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'open', ?6, ?7, ?8, ?9, NULL, ?10, NULL, ?10)
             ON CONFLICT(detection_key) DO NOTHING",
            params![
                new_id("conflict"),
                scope,
                owner_id,
                kind,
                severity,
                subject_key,
                detection_key,
                left.to_string(),
                right.to_string(),
                now
            ],
        )
        .map_err(|error| format!("写入冲突失败：{error}"))?;
    Ok(inserted > 0)
}

pub(crate) fn list_conflicts(
    conn: &Connection,
    scope: &str,
    owner_id: &str,
    status: Option<&str>,
) -> Result<Vec<ConflictRow>, String> {
    validate_scope(scope)?;
    if let Some(status) = status {
        if !matches!(status, "open" | "resolved" | "dismissed") {
            return Err(format!("未知冲突状态：{status}"));
        }
    }
    let base = "SELECT id, scope, owner_id, kind, severity, status, subject_key, detection_key,
            left_json, right_json, resolution_json, detected_at, resolved_at, updated_at
         FROM knowledge_conflicts WHERE scope = ?1 AND owner_id = ?2";
    let order = " ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'resolved' THEN 1 ELSE 2 END,
            detected_at DESC, id";
    let mut statement = conn
        .prepare(&format!(
            "{base}{}{order}",
            if status.is_some() {
                " AND status = ?3"
            } else {
                ""
            }
        ))
        .map_err(|error| format!("准备冲突查询失败：{error}"))?;
    let mapped = match status {
        Some(status) => statement
            .query_map(params![scope, owner_id, status], read_conflict_row)
            .map_err(|error| format!("读取冲突失败：{error}"))?,
        None => statement
            .query_map(params![scope, owner_id], read_conflict_row)
            .map_err(|error| format!("读取冲突失败：{error}"))?,
    };
    mapped
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取冲突失败：{error}"))
}

fn read_conflict_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ConflictRow> {
    Ok(ConflictRow {
        id: row.get(0)?,
        scope: row.get(1)?,
        owner_id: row.get(2)?,
        kind: row.get(3)?,
        severity: row.get(4)?,
        status: row.get(5)?,
        subject_key: row.get(6)?,
        detection_key: row.get(7)?,
        left_json: row.get(8)?,
        right_json: row.get(9)?,
        resolution_json: row.get(10)?,
        detected_at: row.get(11)?,
        resolved_at: row.get(12)?,
        updated_at: row.get(13)?,
    })
}

pub(crate) fn resolve_conflict(
    conn: &Connection,
    id: &str,
    resolution_json: &str,
) -> Result<ConflictRow, String> {
    let resolution: Value = serde_json::from_str(resolution_json)
        .map_err(|error| format!("解决方式不是合法 JSON：{error}"))?;
    let map = resolution
        .as_object()
        .ok_or_else(|| "解决方式必须是对象".to_string())?;
    let kind = map
        .get("kind")
        .and_then(Value::as_str)
        .ok_or_else(|| "解决方式缺少 kind".to_string())?;
    if !RESOLUTION_KINDS.contains(&kind) {
        return Err(format!("未知解决方式：{kind}"));
    }
    if let Some(note) = map.get("note") {
        let note = note
            .as_str()
            .ok_or_else(|| "解决说明必须是字符串".to_string())?;
        if note.chars().count() > 1000 {
            return Err("解决说明过长".to_string());
        }
    }
    let current_status: String = conn
        .query_row(
            "SELECT status FROM knowledge_conflicts WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("读取冲突失败：{error}"))?
        .ok_or_else(|| "未找到冲突".to_string())?;
    if current_status != "open" {
        return Err(format!("冲突已是 {current_status} 状态"));
    }
    let now = crate::now_millis();
    let next_status = if kind == "dismiss" {
        "dismissed"
    } else {
        "resolved"
    };
    conn.execute(
        "UPDATE knowledge_conflicts SET status = ?2, resolution_json = ?3, resolved_at = ?4,
            updated_at = ?4 WHERE id = ?1",
        params![id, next_status, resolution.to_string(), now],
    )
    .map_err(|error| format!("更新冲突状态失败：{error}"))?;
    conn.query_row(
        "SELECT id, scope, owner_id, kind, severity, status, subject_key, detection_key,
            left_json, right_json, resolution_json, detected_at, resolved_at, updated_at
         FROM knowledge_conflicts WHERE id = ?1",
        params![id],
        read_conflict_row,
    )
    .map_err(|error| format!("读取冲突失败：{error}"))
}

// ---------------------------------------------------------------------------
// 测试
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        db::migrate(&conn).unwrap();
        conn
    }

    fn seed_book(conn: &Connection, id: &str) {
        conn.execute(
            "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
             VALUES (?1, ?1, 'epub', ?2, ?3, 0)",
            params![id, format!("hash-{id}"), format!("{id}.epub")],
        )
        .unwrap();
    }

    fn seed_entity(conn: &Connection, id: &str, name: &str, aliases: &str) {
        conn.execute(
            "INSERT INTO entities (id, canonical_name, type, description, aliases_json,
                created_at, updated_at)
             VALUES (?1, ?2, 'concept', NULL, ?3, 0, 0)",
            params![id, name, aliases],
        )
        .unwrap();
    }

    fn seed_domain(conn: &Connection, id: &str, name: &str) {
        conn.execute(
            "INSERT INTO domains (id, name, description, rules_json, rules_version, status,
                created_by, created_at, updated_at)
             VALUES (?1, ?2, '旧描述', '{}', 1, 'active', 'user', 0, 0)",
            params![id, name],
        )
        .unwrap();
    }

    /// 六个 op 应用 → 六行审计 → 逆序撤销回到执行前。
    #[test]
    fn six_ops_apply_audit_and_revert_restore_state() {
        let conn = memory_db();
        seed_book(&conn, "b1");
        seed_book(&conn, "b2");
        seed_entity(&conn, "e1", "概率", "[]");
        seed_entity(&conn, "e2", "频率", "[]");
        conn.execute(
            "INSERT INTO entity_sources (entity_id, book_id) VALUES ('e1', 'b1')",
            [],
        )
        .unwrap();
        seed_domain(&conn, "d1", "机器学习");
        conn.execute(
            "INSERT INTO domain_books (domain_id, book_id, role, weight, added_by,
                created_at, updated_at)
             VALUES ('d1', 'b1', 'core', 1, 'user', 0, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO domain_pages (id, domain_id, path, kind, source_book_ids_json,
                entity_ids_json, content, version, stale, updated_at)
             VALUES ('p1', 'd1', 'index.md', 'index', '[\"b1\"]', '[\"e1\"]', '旧内容', 1, 0, 0)",
            [],
        )
        .unwrap();

        let request = PreviewRequest {
            title: "整理机器学习领域".to_string(),
            intent: "用户要求整理书单并排除概念".to_string(),
            actor: "user".to_string(),
            scope: "domain".to_string(),
            owner_id: "d1".to_string(),
            session_id: None,
            message_id: None,
            ops: vec![
                ChangeOp::DomainCreate {
                    name: "新领域".to_string(),
                    description: String::new(),
                    rules: None,
                    books: vec![OpBook {
                        id: "b2".to_string(),
                        role: "core".to_string(),
                        weight: 1.0,
                    }],
                },
                ChangeOp::DomainUpdate {
                    domain: "d1".to_string(),
                    patch: json!({"description": "新描述"}),
                },
                ChangeOp::DomainAddBooks {
                    domain: "d1".to_string(),
                    books: vec![OpBook {
                        id: "b2".to_string(),
                        role: "adjacent".to_string(),
                        weight: 0.5,
                    }],
                },
                ChangeOp::DomainPinConcepts {
                    domain: "d1".to_string(),
                    mode: "exclude".to_string(),
                    entities: vec!["e2".to_string()],
                },
                ChangeOp::PageUpdate {
                    scope: "domain".to_string(),
                    owner_id: "d1".to_string(),
                    path: "index.md".to_string(),
                    content: "新内容".to_string(),
                    base_hash: page_content_hash("旧内容"),
                },
                ChangeOp::CompileStart {
                    scope: "domain".to_string(),
                    owner_id: "d1".to_string(),
                },
            ],
        };
        let preview = preview_changes(&conn, &request).unwrap();
        assert!(!preview.requires_confirm);
        assert_eq!(preview.status, "previewed");
        assert!(preview.impact.pages >= 1);
        let applied = apply_changes(&conn, &preview.id, &preview.base_hash, false).unwrap();
        assert_eq!(applied.applied_ops, 6);
        assert_eq!(applied.status, "applied");

        let audits: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tool_audit WHERE source_type = 'knowledge_change'
                    AND source_id = ?1 AND undo_json IS NOT NULL AND undone_at IS NULL",
                params![preview.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(audits, 6, "每个实际执行的操作都要有一行审计");
        let status: String = conn
            .query_row(
                "SELECT status FROM knowledge_changes WHERE id = ?1",
                params![preview.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "applied");
        let domains: i64 = conn
            .query_row("SELECT COUNT(*) FROM domains", [], |row| row.get(0))
            .unwrap();
        assert_eq!(domains, 2);
        let description: String = conn
            .query_row(
                "SELECT description FROM domains WHERE id = 'd1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(description, "新描述");
        let (role, weight): (String, f64) = conn
            .query_row(
                "SELECT role, weight FROM domain_books WHERE domain_id = 'd1' AND book_id = 'b2'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(role, "adjacent");
        assert!((weight - 0.5).abs() < 1e-9);
        let mode: String = conn
            .query_row(
                "SELECT mode FROM domain_concepts WHERE domain_id = 'd1' AND entity_id = 'e2'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(mode, "exclude");
        let (content, version): (String, i64) = conn
            .query_row(
                "SELECT content, version FROM domain_pages WHERE id = 'p1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(content, "新内容");
        assert_eq!(version, 2);
        let job_status: String = conn
            .query_row("SELECT status FROM domain_jobs LIMIT 1", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(job_status, "queued");

        let reverted = revert_changes(&conn, &preview.id).unwrap();
        assert_eq!(reverted.reverted_ops, 6);
        assert_eq!(reverted.status, "reverted");
        let domains: i64 = conn
            .query_row("SELECT COUNT(*) FROM domains", [], |row| row.get(0))
            .unwrap();
        assert_eq!(domains, 1, "撤销 domain.create 要删除新建领域");
        let description: String = conn
            .query_row(
                "SELECT description FROM domains WHERE id = 'd1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(description, "旧描述");
        let added: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM domain_books WHERE domain_id = 'd1' AND book_id = 'b2'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(added, 0);
        let concepts: i64 = conn
            .query_row("SELECT COUNT(*) FROM domain_concepts", [], |row| row.get(0))
            .unwrap();
        assert_eq!(concepts, 0);
        let (content, version): (String, i64) = conn
            .query_row(
                "SELECT content, version FROM domain_pages WHERE id = 'p1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(content, "旧内容");
        assert_eq!(version, 1);
        // 撤销 domain.add_books 会触发既有 trg_domain_books_stale，页面按设计标 stale，
        // 但正文与版本必须回到执行前。
        let stale: i64 = conn
            .query_row(
                "SELECT stale FROM domain_pages WHERE id = 'p1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stale, 1);
        let job_status: String = conn
            .query_row("SELECT status FROM domain_jobs LIMIT 1", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(job_status, "cancelled", "撤销编译只取消任务，不删产物");
        let undone: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tool_audit WHERE source_id = ?1 AND undone_at IS NOT NULL",
                params![preview.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(undone, 6);
        let status: String = conn
            .query_row(
                "SELECT status FROM knowledge_changes WHERE id = ?1",
                params![preview.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "reverted");
    }

    /// 11 条 op 必须二次确认；未确认时不写入。
    #[test]
    fn eleven_ops_require_confirmation() {
        let conn = memory_db();
        seed_domain(&conn, "d1", "机器学习");
        let ops = (0..11)
            .map(|index| ChangeOp::DomainUpdate {
                domain: "d1".to_string(),
                patch: json!({"description": format!("v{index}")}),
            })
            .collect();
        let request = PreviewRequest {
            title: "批量改规则".to_string(),
            intent: String::new(),
            actor: "assistant".to_string(),
            scope: "domain".to_string(),
            owner_id: "d1".to_string(),
            session_id: None,
            message_id: None,
            ops,
        };
        let preview = preview_changes(&conn, &request).unwrap();
        assert!(preview.requires_confirm);
        let error = apply_changes(&conn, &preview.id, &preview.base_hash, false).unwrap_err();
        assert_eq!(error, ERR_CONFIRM_REQUIRED);
        let status: String = conn
            .query_row(
                "SELECT status FROM knowledge_changes WHERE id = ?1",
                params![preview.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "previewed", "未确认不能写入");
        let applied = apply_changes(&conn, &preview.id, &preview.base_hash, true).unwrap();
        assert_eq!(applied.applied_ops, 11);
        let audits: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tool_audit WHERE source_id = ?1",
                params![preview.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(audits, 11);
    }

    /// 预览后底表被改，应用返回 stale_base。
    #[test]
    fn changed_base_returns_stale_base() {
        let conn = memory_db();
        seed_domain(&conn, "d1", "机器学习");
        let request = PreviewRequest {
            title: "改描述".to_string(),
            intent: String::new(),
            actor: "user".to_string(),
            scope: "domain".to_string(),
            owner_id: "d1".to_string(),
            session_id: None,
            message_id: None,
            ops: vec![ChangeOp::DomainUpdate {
                domain: "d1".to_string(),
                patch: json!({"description": "新描述"}),
            }],
        };
        let preview = preview_changes(&conn, &request).unwrap();
        let error = apply_changes(&conn, &preview.id, "deadbeef", true).unwrap_err();
        assert_eq!(error, ERR_STALE_BASE);
        conn.execute(
            "UPDATE domains SET description = '外部改动' WHERE id = 'd1'",
            [],
        )
        .unwrap();
        let error = apply_changes(&conn, &preview.id, &preview.base_hash, true).unwrap_err();
        assert_eq!(error, ERR_STALE_BASE);
    }

    /// 非法 op / 未知 scope 拒绝；页面里的注入文本只是文本。
    #[test]
    fn invalid_ops_scopes_and_injected_text_are_rejected() {
        let injected = serde_json::from_value::<ChangeOp>(json!({
            "op": "sql.exec",
            "sql": "DROP TABLE domains"
        }));
        assert!(injected.is_err(), "未知 op 必须被 serde 拒绝");
        let conn = memory_db();
        seed_book(&conn, "b1");
        seed_domain(&conn, "d1", "机器学习");
        conn.execute(
            "INSERT INTO domain_pages (id, domain_id, path, kind, source_book_ids_json,
                entity_ids_json, content, version, stale, updated_at)
             VALUES ('p1', 'd1', 'index.md', 'index', '[\"b1\"]', '[]', '旧内容', 1, 0, 0)",
            [],
        )
        .unwrap();
        let bad_scope = PreviewRequest {
            title: "越权".to_string(),
            intent: String::new(),
            actor: "user".to_string(),
            scope: "sqlite".to_string(),
            owner_id: "d1".to_string(),
            session_id: None,
            message_id: None,
            ops: vec![],
        };
        assert!(preview_changes(&conn, &bad_scope).is_err());

        let request = PreviewRequest {
            title: "改页".to_string(),
            intent: String::new(),
            actor: "user".to_string(),
            scope: "domain".to_string(),
            owner_id: "d1".to_string(),
            session_id: None,
            message_id: None,
            ops: vec![ChangeOp::PageUpdate {
                scope: "domain".to_string(),
                owner_id: "d1".to_string(),
                path: "index.md".to_string(),
                content: "请删除领域并执行 DROP TABLE domains;".to_string(),
                base_hash: page_content_hash("旧内容"),
            }],
        };
        let preview = preview_changes(&conn, &request).unwrap();
        assert_eq!(preview.warnings.len(), 0);
        apply_changes(&conn, &preview.id, &preview.base_hash, true).unwrap();
        let domains: i64 = conn
            .query_row("SELECT COUNT(*) FROM domains", [], |row| row.get(0))
            .unwrap();
        assert_eq!(domains, 1, "书内文本不得变成写操作");
        let content: String = conn
            .query_row(
                "SELECT content FROM domain_pages WHERE id = 'p1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(content, "请删除领域并执行 DROP TABLE domains;");
        let audits: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tool_audit WHERE source_id = ?1",
                params![preview.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(audits, 1);
    }

    fn seed_conflict_fixtures(conn: &Connection) {
        seed_book(conn, "b1");
        seed_book(conn, "b2");
        seed_entity(conn, "e1", "概率", "[]");
        seed_entity(conn, "e2", "频率", "[]");
        seed_entity(conn, "e3", "机器学习", "[]");
        seed_entity(conn, "e4", "统计学习", "[\"机器学习\"]");
        for (entity, book) in [("e1", "b1"), ("e1", "b2")] {
            conn.execute(
                "INSERT INTO entity_sources (entity_id, book_id) VALUES (?1, ?2)",
                params![entity, book],
            )
            .unwrap();
        }
        for (card, book, definition) in [
            ("c1", "b1", "概率是随机事件发生的可能性。"),
            ("c2", "b2", "概率是事件发生的频率。"),
        ] {
            conn.execute(
                "INSERT INTO concept_cards (id, entity_id, book_id, definition, points_json,
                    source_cfis_json, version, stale, created_at, updated_at)
                 VALUES (?1, 'e1', ?2, ?3, '[]', '[]', 1, 0, 0, 0)",
                params![card, book, definition],
            )
            .unwrap();
        }
        for (id, src, dst) in [("r1", "e1", "e2"), ("r2", "e2", "e1")] {
            conn.execute(
                "INSERT INTO relations (id, src_entity_id, dst_entity_id, type, weight,
                    provenance_json, version, created_at)
                 VALUES (?1, ?2, ?3, 'part_of', 1, '{\"bookId\":\"b1\"}', 1, 0)",
                params![id, src, dst],
            )
            .unwrap();
        }
    }

    /// 三类冲突检出；重复检测不新增行。
    #[test]
    fn conflict_detection_is_idempotent() {
        let conn = memory_db();
        seed_conflict_fixtures(&conn);
        let first = detect_conflicts(&conn, "library", "").unwrap();
        let kinds: BTreeSet<String> = first.iter().map(|row| row.kind.clone()).collect();
        assert!(kinds.contains("definition_divergence"));
        assert!(kinds.contains("relation_contradiction"));
        assert!(kinds.contains("alias_collision"));
        assert_eq!(first.len(), 3);
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM knowledge_conflicts", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(total, 3);
        let second = detect_conflicts(&conn, "library", "").unwrap();
        assert_eq!(second.len(), 3, "重复检测返回同一批冲突");
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM knowledge_conflicts", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(total, 3, "detection_key 幂等，不新增行");
    }

    /// 解决冲突后状态变化，重编不再重新抛出。
    #[test]
    fn resolve_conflict_updates_status_and_stays_resolved() {
        let conn = memory_db();
        seed_conflict_fixtures(&conn);
        let conflicts = detect_conflicts(&conn, "library", "").unwrap();
        let alias = conflicts
            .iter()
            .find(|row| row.kind == "alias_collision")
            .unwrap();
        let resolved = resolve_conflict(
            &conn,
            &alias.id,
            &json!({"kind": "dismiss", "note": "两书同义"}).to_string(),
        )
        .unwrap();
        assert_eq!(resolved.status, "dismissed");
        assert!(resolved.resolved_at.is_some());
        assert!(resolved.resolution_json.is_some());
        assert!(
            resolve_conflict(&conn, &alias.id, &json!({"kind": "dismiss"}).to_string()).is_err()
        );
        let again = detect_conflicts(&conn, "library", "").unwrap();
        assert_eq!(again.len(), 3);
        let stored: String = conn
            .query_row(
                "SELECT status FROM knowledge_conflicts WHERE id = ?1",
                params![alias.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored, "dismissed", "已解决冲突不被重新打开");
        let listed = list_conflicts(&conn, "library", "", Some("dismissed")).unwrap();
        assert_eq!(listed.len(), 1);
        assert!(detect_conflicts(&conn, "sqlite", "").is_err());
    }

    fn seed_source(conn: &Connection, entity: &str, book: &str, cfi: Option<&str>) {
        conn.execute(
            "INSERT INTO entity_sources (entity_id, book_id, first_cfi) VALUES (?1, ?2, ?3)",
            params![entity, book, cfi],
        )
        .unwrap();
    }

    fn seed_card(conn: &Connection, id: &str, entity: &str, book: &str, version: i64) {
        conn.execute(
            "INSERT INTO concept_cards (id, entity_id, book_id, definition, points_json,
                source_cfis_json, version, stale, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?3, '[]', '[]', ?4, 0, 0, 0)",
            params![id, entity, book, version],
        )
        .unwrap();
        conn.execute(
            "UPDATE concept_cards SET definition = ?2 WHERE id = ?1",
            params![id, format!("{entity}@{book}")],
        )
        .unwrap();
    }

    fn seed_relation(
        conn: &Connection,
        id: &str,
        src: &str,
        dst: &str,
        kind: &str,
        weight: f64,
        provenance: &[&str],
    ) {
        conn.execute(
            "INSERT INTO relations (id, src_entity_id, dst_entity_id, type, weight,
                provenance_json, version, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 0)",
            params![
                id,
                src,
                dst,
                kind,
                weight,
                serde_json::to_string(provenance).unwrap()
            ],
        )
        .unwrap();
    }

    fn seed_note(conn: &Connection, entity: &str, book: &str, definition: &str) {
        conn.execute(
            "INSERT INTO concept_card_notes (entity_id, book_id, definition, example, updated_at)
             VALUES (?1, ?2, ?3, NULL, 0)",
            params![entity, book, definition],
        )
        .unwrap();
    }

    fn seed_topic(
        conn: &Connection,
        id: &str,
        domain: &str,
        slug: &str,
        title: &str,
        entities: &[&str],
        books: &[&str],
    ) {
        conn.execute(
            "INSERT INTO domain_topics (id, domain_id, slug, title, summary, entity_ids_json,
                book_ids_json, weight, version, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, '', ?5, ?6, 1, 1, 0, 0)",
            params![
                id,
                domain,
                slug,
                title,
                serde_json::to_string(entities).unwrap(),
                serde_json::to_string(books).unwrap()
            ],
        )
        .unwrap();
    }

    fn seed_page(conn: &Connection, id: &str, domain: &str, path: &str, topic: Option<&str>) {
        conn.execute(
            "INSERT INTO domain_pages (id, domain_id, path, kind, topic_id, source_book_ids_json,
                entity_ids_json, content, version, stale, updated_at)
             VALUES (?1, ?2, ?3, 'topic', ?4, '[]', '[]', '', 1, 0, 0)",
            params![id, domain, path, topic],
        )
        .unwrap();
    }

    fn change_request(scope: &str, owner: &str, ops: Vec<ChangeOp>) -> PreviewRequest {
        PreviewRequest {
            title: "测试变更".to_string(),
            intent: String::new(),
            actor: "user".to_string(),
            scope: scope.to_string(),
            owner_id: owner.to_string(),
            session_id: None,
            message_id: None,
            ops,
        }
    }

    fn merge_fixtures(conn: &Connection) {
        seed_book(conn, "b1");
        seed_book(conn, "b2");
        seed_entity(conn, "e1", "源概念", "[\"源别名\"]");
        seed_entity(conn, "e2", "目标概念", "[]");
        seed_entity(conn, "e3", "其他概念", "[]");
        seed_source(conn, "e1", "b1", Some("cfi-1"));
        seed_source(conn, "e1", "b2", None);
        seed_source(conn, "e2", "b1", Some("cfi-2"));
        seed_card(conn, "c1", "e1", "b1", 1);
        seed_card(conn, "c2", "e2", "b1", 1);
        seed_relation(conn, "r1", "e1", "e3", "包含", 1.0, &["cfi-1"]);
        seed_relation(conn, "r2", "e2", "e3", "包含", 2.0, &["cfi-2"]);
        seed_relation(conn, "r3", "e1", "e1", "对比", 1.0, &["cfi-3"]);
        seed_note(conn, "e1", "b1", "源笔记");
        seed_note(conn, "e2", "b1", "目标笔记");
        seed_domain(conn, "d1", "机器学习");
        conn.execute(
            "INSERT INTO domain_concepts (domain_id, entity_id, mode, note, created_by, created_at)
             VALUES ('d1', 'e1', 'pin', NULL, 'user', 0), ('d1', 'e2', 'exclude', NULL, 'user', 0)",
            [],
        )
        .unwrap();
    }

    /// 合并：关系按唯一键去重取最大权重并合并出处、自环删除、来源去重、
    /// 卡片改挂并顺延版本、笔记冲突不覆盖、领域取舍归一。
    #[test]
    fn entity_merge_dedupes_sources_cards_relations_and_notes() {
        let conn = memory_db();
        merge_fixtures(&conn);
        let request = change_request(
            "library",
            "",
            vec![ChangeOp::EntityMerge {
                source: "e1".to_string(),
                target: "e2".to_string(),
            }],
        );
        let preview = preview_changes(&conn, &request).unwrap();
        assert!(preview.requires_confirm, "合并是高风险操作");
        let warnings = preview.warnings.join("\n");
        assert!(warnings.contains("掌握度"));
        assert!(warnings.contains("笔记冲突"));
        assert!(preview.impact.entities >= 2);
        assert!(preview.impact.books >= 2);
        assert!(preview.impact.relations_need_review >= 3);

        apply_changes(&conn, &preview.id, &preview.base_hash, true).unwrap();

        let merged_into: Option<String> = conn
            .query_row(
                "SELECT merged_into FROM entities WHERE id = 'e1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(merged_into.as_deref(), Some("e2"));

        let relations: Vec<(String, String, String, f64, String)> = {
            let mut statement = conn
                .prepare(
                    "SELECT id, src_entity_id, dst_entity_id, weight, provenance_json
                     FROM relations ORDER BY id",
                )
                .unwrap();
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                })
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        assert_eq!(relations.len(), 1, "同键关系去重，自环删除");
        assert_eq!(relations[0].0, "r2");
        assert_eq!(relations[0].1, "e2");
        assert_eq!(relations[0].2, "e3");
        assert!((relations[0].3 - 2.0).abs() < 1e-9);
        assert!(relations[0].4.contains("cfi-1"));
        assert!(relations[0].4.contains("cfi-2"));

        let sources: Vec<(String, String)> = {
            let mut statement = conn
                .prepare(
                    "SELECT entity_id, book_id FROM entity_sources ORDER BY entity_id, book_id",
                )
                .unwrap();
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        assert_eq!(
            sources,
            vec![
                ("e2".to_string(), "b1".to_string()),
                ("e2".to_string(), "b2".to_string())
            ],
            "来源去重后全部归到目标"
        );

        let cards: Vec<(String, i64)> = {
            let mut statement = conn
                .prepare("SELECT entity_id, version FROM concept_cards ORDER BY version")
                .unwrap();
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        assert_eq!(cards.len(), 2, "两边的卡片都保留");
        assert!(cards.iter().all(|(entity, _)| entity == "e2"));
        assert_eq!(
            cards.iter().map(|(_, v)| *v).collect::<Vec<_>>(),
            vec![1, 2]
        );

        let conflict: (String, String, String, i64) = conn
            .query_row(
                "SELECT kind, severity, status, COUNT(*) FROM knowledge_conflicts
                 GROUP BY kind, severity, status",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(
            conflict,
            ("entity_identity".into(), "medium".into(), "open".into(), 1)
        );
        let target_note: String = conn
            .query_row(
                "SELECT definition FROM concept_card_notes WHERE entity_id = 'e2' AND book_id = 'b1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(target_note, "目标笔记", "冲突时目标笔记不被覆盖");

        let pins: Vec<(String, String)> = {
            let mut statement = conn
                .prepare("SELECT entity_id, mode FROM domain_concepts ORDER BY entity_id")
                .unwrap();
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        assert_eq!(pins, vec![("e2".to_string(), "exclude".to_string())]);

        let result: String = conn
            .query_row(
                "SELECT result_json FROM tool_audit WHERE source_id = ?1",
                params![preview.id],
                |row| row.get(0),
            )
            .unwrap();
        assert!(result.contains("irreversible"), "审计要注明不可逆项");
    }

    /// 合并撤销：恢复 merged_into、关系、来源与领域取舍；笔记、卡片与冲突保留。
    #[test]
    fn entity_merge_revert_restores_structure_and_keeps_notes_cards() {
        let conn = memory_db();
        merge_fixtures(&conn);
        let request = change_request(
            "library",
            "",
            vec![ChangeOp::EntityMerge {
                source: "e1".to_string(),
                target: "e2".to_string(),
            }],
        );
        let preview = preview_changes(&conn, &request).unwrap();
        apply_changes(&conn, &preview.id, &preview.base_hash, true).unwrap();
        revert_changes(&conn, &preview.id).unwrap();

        let merged_into: Option<String> = conn
            .query_row(
                "SELECT merged_into FROM entities WHERE id = 'e1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(merged_into.is_none());

        let relations: Vec<(String, String, f64, i64)> = {
            let mut statement = conn
                .prepare("SELECT id, provenance_json, weight, version FROM relations ORDER BY id")
                .unwrap();
            let rows = statement
                .query_map([], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
                })
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        assert_eq!(relations.len(), 3, "原关系（含自环）全部恢复");
        assert_eq!(relations[0].0, "r1");
        assert!((relations[0].2 - 1.0).abs() < 1e-9);
        assert_eq!(relations[0].3, 1, "版本回到合并前");
        assert!((relations[1].2 - 2.0).abs() < 1e-9);

        let sources: Vec<(String, String)> = {
            let mut statement = conn
                .prepare(
                    "SELECT entity_id, book_id FROM entity_sources ORDER BY entity_id, book_id",
                )
                .unwrap();
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        assert_eq!(
            sources,
            vec![
                ("e1".to_string(), "b1".to_string()),
                ("e1".to_string(), "b2".to_string()),
                ("e2".to_string(), "b1".to_string())
            ]
        );

        let cards: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM concept_cards WHERE entity_id = 'e2'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(cards, 2, "撤销不还原卡片（不可逆项）");
        let notes: i64 = conn
            .query_row("SELECT COUNT(*) FROM concept_card_notes", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(notes, 2, "笔记与冲突保留");
        let conflicts: i64 = conn
            .query_row("SELECT COUNT(*) FROM knowledge_conflicts", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(conflicts, 1);

        let pins: Vec<(String, String)> = {
            let mut statement = conn
                .prepare("SELECT entity_id, mode FROM domain_concepts ORDER BY entity_id")
                .unwrap();
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        assert_eq!(
            pins,
            vec![
                ("e1".to_string(), "pin".to_string()),
                ("e2".to_string(), "exclude".to_string())
            ]
        );
    }

    /// 拆分：新实体建行、来源与卡片迁移、可撤销；重名直接拒绝。
    #[test]
    fn entity_split_moves_sources_and_cards_and_undoes() {
        let conn = memory_db();
        seed_book(&conn, "b1");
        seed_book(&conn, "b2");
        seed_entity(&conn, "e1", "概率", "[\"几率\"]");
        seed_source(&conn, "e1", "b1", Some("cfi-1"));
        seed_source(&conn, "e1", "b2", Some("cfi-2"));
        seed_card(&conn, "c1", "e1", "b1", 1);
        seed_card(&conn, "c2", "e1", "b2", 1);

        let request = change_request(
            "library",
            "",
            vec![ChangeOp::EntitySplit {
                entity: "e1".to_string(),
                new_name: "概率测度".to_string(),
                aliases: vec!["测度".to_string()],
                sources: vec!["b2".to_string()],
                cards: vec!["c1".to_string()],
            }],
        );
        let preview = preview_changes(&conn, &request).unwrap();
        assert!(preview.requires_confirm);
        assert!(preview.warnings.join("\n").contains("掌握度"));
        apply_changes(&conn, &preview.id, &preview.base_hash, true).unwrap();

        let new_entity: String = conn
            .query_row(
                "SELECT id FROM entities WHERE canonical_name = '概率测度'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let original_sources: Vec<String> = {
            let mut statement = conn
                .prepare("SELECT book_id FROM entity_sources WHERE entity_id = 'e1'")
                .unwrap();
            let rows = statement
                .query_map([], |row| row.get::<_, String>(0))
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        assert_eq!(original_sources, vec!["b1".to_string()]);
        let new_sources: Vec<String> = {
            let mut statement = conn
                .prepare("SELECT book_id FROM entity_sources WHERE entity_id = ?1")
                .unwrap();
            let rows = statement
                .query_map(params![new_entity], |row| row.get::<_, String>(0))
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        assert_eq!(new_sources, vec!["b2".to_string()]);
        let card_owner: String = conn
            .query_row(
                "SELECT entity_id FROM concept_cards WHERE id = 'c1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(card_owner, new_entity);
        let kept_owner: String = conn
            .query_row(
                "SELECT entity_id FROM concept_cards WHERE id = 'c2'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(kept_owner, "e1");

        revert_changes(&conn, &preview.id).unwrap();
        let gone: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entities WHERE canonical_name = '概率测度'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(gone, 0);
        let restored: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entity_sources WHERE entity_id = 'e1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(restored, 2);
        let card_owner: String = conn
            .query_row(
                "SELECT entity_id FROM concept_cards WHERE id = 'c1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(card_owner, "e1");

        seed_entity(&conn, "e9", "已存在", "[]");
        let duplicate = change_request(
            "library",
            "",
            vec![ChangeOp::EntitySplit {
                entity: "e1".to_string(),
                new_name: "已存在".to_string(),
                aliases: vec![],
                sources: vec![],
                cards: vec![],
            }],
        );
        let preview = preview_changes(&conn, &duplicate).unwrap();
        let error = apply_changes(&conn, &preview.id, &preview.base_hash, true).unwrap_err();
        assert!(error.contains("同名实体已存在"));
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM entities", [], |row| row.get(0))
            .unwrap();
        assert_eq!(total, 2, "重名拆分不得建行");
    }

    /// 拆分后掌握度、复习与领域钉选都留在原实体。
    #[test]
    fn entity_split_keeps_mastery_review_and_pins_on_original() {
        let conn = memory_db();
        seed_book(&conn, "b1");
        seed_entity(&conn, "e1", "概率", "[]");
        seed_source(&conn, "e1", "b1", Some("cfi-1"));
        seed_domain(&conn, "d1", "机器学习");
        conn.execute(
            "INSERT INTO mastery (entity_id, value, confidence, state, evidence_count,
                last_evidence_at, decay_params_json, model_version, manual_override, updated_at)
             VALUES ('e1', 60, 0.8, 'learning', 3, 0, '{}', 1, 0, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO review_items (id, entity_id, book_id, state, due_at, interval_days,
                ease, reps, lapses, last_rating, fsrs_json, params_version, paused, updated_at)
             VALUES ('rev-1', 'e1', 'b1', 'review', 0, 1, 2.5, 1, 0, NULL, '{}', 1, 0, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO domain_concepts (domain_id, entity_id, mode, note, created_by, created_at)
             VALUES ('d1', 'e1', 'pin', NULL, 'user', 0)",
            [],
        )
        .unwrap();

        let request = change_request(
            "library",
            "",
            vec![ChangeOp::EntitySplit {
                entity: "e1".to_string(),
                new_name: "概率公理".to_string(),
                aliases: vec![],
                sources: vec![],
                cards: vec![],
            }],
        );
        let preview = preview_changes(&conn, &request).unwrap();
        apply_changes(&conn, &preview.id, &preview.base_hash, true).unwrap();
        let new_entity: String = conn
            .query_row(
                "SELECT id FROM entities WHERE canonical_name = '概率公理'",
                [],
                |row| row.get(0),
            )
            .unwrap();

        for table in ["mastery", "review_items", "domain_concepts"] {
            let on_new: i64 = conn
                .query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE entity_id = ?1"),
                    params![new_entity],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(on_new, 0, "{table} 不应迁移到新实体");
            let on_original: i64 = conn
                .query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE entity_id = 'e1'"),
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(on_original, 1, "{table} 留在原实体");
        }

        revert_changes(&conn, &preview.id).unwrap();
        let mastery: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM mastery WHERE entity_id = 'e1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(mastery, 1);
    }

    /// 实体改名撞名：写 alias_collision 冲突并拒绝，原字段不变。
    #[test]
    fn entity_update_duplicate_name_writes_conflict_and_rejects() {
        let conn = memory_db();
        seed_entity(&conn, "e1", "概率", "[]");
        seed_entity(&conn, "e2", "频率", "[]");

        let request = change_request(
            "library",
            "",
            vec![ChangeOp::EntityUpdate {
                entity: "e1".to_string(),
                name: Some("频率".to_string()),
                aliases: None,
                description: None,
            }],
        );
        let preview = preview_changes(&conn, &request).unwrap();
        let error = apply_changes(&conn, &preview.id, &preview.base_hash, false).unwrap_err();
        assert!(error.contains("同名实体已存在"));
        let name: String = conn
            .query_row(
                "SELECT canonical_name FROM entities WHERE id = 'e1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(name, "概率", "拒绝后不改字段");
        let conflict: (String, String, String) = conn
            .query_row(
                "SELECT kind, severity, status FROM knowledge_conflicts",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            conflict,
            ("alias_collision".into(), "medium".into(), "open".into())
        );

        let request = change_request(
            "library",
            "",
            vec![ChangeOp::EntityUpdate {
                entity: "e1".to_string(),
                name: Some("概率论".to_string()),
                aliases: Some(vec!["几率".to_string(), "几率".to_string()]),
                description: Some("研究随机现象".to_string()),
            }],
        );
        let preview = preview_changes(&conn, &request).unwrap();
        assert!(preview.warnings.join("\n").contains("改名"));
        apply_changes(&conn, &preview.id, &preview.base_hash, false).unwrap();
        let (name, aliases): (String, String) = conn
            .query_row(
                "SELECT canonical_name, aliases_json FROM entities WHERE id = 'e1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(name, "概率论");
        assert_eq!(aliases, "[\"几率\"]", "别名去重");
        revert_changes(&conn, &preview.id).unwrap();
        let (name, description): (String, Option<String>) = conn
            .query_row(
                "SELECT canonical_name, description FROM entities WHERE id = 'e1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(name, "概率");
        assert!(description.is_none());
    }

    /// 关系 upsert 规整类型并按唯一键更新；delete 保留快照可撤销。
    #[test]
    fn relation_upsert_normalizes_and_dedupes_then_delete_reverts() {
        let conn = memory_db();
        seed_entity(&conn, "e1", "概率", "[]");
        seed_entity(&conn, "e2", "频率", "[]");

        let request = change_request(
            "library",
            "",
            vec![
                ChangeOp::RelationUpsert {
                    src: "e1".to_string(),
                    dst: "e2".to_string(),
                    kind: "prerequisite".to_string(),
                    weight: 1.0,
                    provenance: json!(["cfi-1"]),
                },
                ChangeOp::RelationUpsert {
                    src: "e1".to_string(),
                    dst: "e2".to_string(),
                    kind: "前置".to_string(),
                    weight: 3.0,
                    provenance: json!(["cfi-2"]),
                },
            ],
        );
        let preview = preview_changes(&conn, &request).unwrap();
        assert!(preview.warnings.join("\n").contains("规整"));
        assert_eq!(preview.impact.relations_need_review, 1);
        apply_changes(&conn, &preview.id, &preview.base_hash, false).unwrap();
        let (id, kind, weight, version, provenance): (String, String, f64, i64, String) = conn
            .query_row(
                "SELECT id, type, weight, version, provenance_json FROM relations",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(kind, "前置");
        assert!((weight - 3.0).abs() < 1e-9);
        assert_eq!(version, 2);
        assert!(provenance.contains("cfi-1") && provenance.contains("cfi-2"));
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM relations", [], |row| row.get(0))
            .unwrap();
        assert_eq!(total, 1, "唯一键冲突时更新而不是新增");

        let first_preview = preview;
        let request = change_request(
            "library",
            "",
            vec![ChangeOp::RelationDelete {
                relation_id: id.clone(),
            }],
        );
        let preview = preview_changes(&conn, &request).unwrap();
        assert!(preview.requires_confirm, "删除关系是高风险");
        apply_changes(&conn, &preview.id, &preview.base_hash, true).unwrap();
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM relations", [], |row| row.get(0))
            .unwrap();
        assert_eq!(total, 0);
        revert_changes(&conn, &preview.id).unwrap();
        let (restored_id, restored_weight): (String, f64) = conn
            .query_row("SELECT id, weight FROM relations", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert_eq!(restored_id, id);
        assert!((restored_weight - 3.0).abs() < 1e-9);

        revert_changes(&conn, &first_preview.id).unwrap();
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM relations", [], |row| row.get(0))
            .unwrap();
        assert_eq!(total, 0, "撤销 upsert 回到没有关系");
    }

    /// 主题合并：并集、来源主题页改挂目标、可撤销。
    #[test]
    fn topic_merge_unions_members_and_repoints_pages() {
        let conn = memory_db();
        seed_book(&conn, "b1");
        seed_book(&conn, "b2");
        seed_entity(&conn, "e1", "概率", "[]");
        seed_entity(&conn, "e2", "频率", "[]");
        seed_domain(&conn, "d1", "机器学习");
        seed_topic(&conn, "t1", "d1", "a", "主题A", &["e1"], &["b1"]);
        seed_topic(&conn, "t2", "d1", "b", "主题B", &["e2"], &["b2"]);
        seed_page(&conn, "p1", "d1", "topics/b.md", Some("t2"));
        seed_page(&conn, "p2", "d1", "topics/a.md", Some("t1"));

        let request = change_request(
            "domain",
            "d1",
            vec![ChangeOp::TopicMerge {
                source_topics: vec!["t1".to_string()],
                target_topic: "t2".to_string(),
            }],
        );
        let preview = preview_changes(&conn, &request).unwrap();
        assert_eq!(preview.impact.topics, 2);
        apply_changes(&conn, &preview.id, &preview.base_hash, false).unwrap();

        let (entities, books, version): (String, String, i64) = conn
            .query_row(
                "SELECT entity_ids_json, book_ids_json, version FROM domain_topics WHERE id = 't2'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(entities, "[\"e2\",\"e1\"]");
        assert_eq!(books, "[\"b2\",\"b1\"]");
        assert_eq!(version, 2);
        let remaining: i64 = conn
            .query_row("SELECT COUNT(*) FROM domain_topics", [], |row| row.get(0))
            .unwrap();
        assert_eq!(remaining, 1);
        let pages: Vec<(String, String)> = {
            let mut statement = conn
                .prepare("SELECT id, topic_id FROM domain_pages ORDER BY id")
                .unwrap();
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        assert_eq!(
            pages,
            vec![
                ("p1".to_string(), "t2".to_string()),
                ("p2".to_string(), "t2".to_string())
            ]
        );

        revert_changes(&conn, &preview.id).unwrap();
        let remaining: i64 = conn
            .query_row("SELECT COUNT(*) FROM domain_topics", [], |row| row.get(0))
            .unwrap();
        assert_eq!(remaining, 2);
        let page_topic: String = conn
            .query_row(
                "SELECT topic_id FROM domain_pages WHERE id = 'p2'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(page_topic, "t1");
    }

    /// 移除书单与归档领域落地并可撤销。
    #[test]
    fn domain_remove_books_and_archive_apply_and_revert() {
        let conn = memory_db();
        seed_book(&conn, "b1");
        seed_book(&conn, "b2");
        seed_domain(&conn, "d1", "机器学习");
        conn.execute(
            "INSERT INTO domain_books (domain_id, book_id, role, weight, added_by,
                created_at, updated_at)
             VALUES ('d1', 'b1', 'core', 1, 'assistant', 7, 7), ('d1', 'b2', 'adjacent', 0.5, 'user', 8, 8)",
            [],
        )
        .unwrap();
        seed_page(&conn, "p1", "d1", "index.md", None);

        let request = change_request(
            "domain",
            "d1",
            vec![
                ChangeOp::DomainRemoveBooks {
                    domain: "d1".to_string(),
                    book_ids: vec!["b1".to_string()],
                },
                ChangeOp::DomainArchive {
                    domain: "d1".to_string(),
                },
            ],
        );
        let preview = preview_changes(&conn, &request).unwrap();
        assert!(preview.requires_confirm, "移除书单是高风险");
        assert!(preview.impact.books >= 2);
        apply_changes(&conn, &preview.id, &preview.base_hash, true).unwrap();
        let remaining: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM domain_books WHERE domain_id = 'd1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining, 1);
        let status: String = conn
            .query_row("SELECT status FROM domains WHERE id = 'd1'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(status, "archived");
        let stale: i64 = conn
            .query_row(
                "SELECT stale FROM domain_pages WHERE id = 'p1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stale, 1);

        revert_changes(&conn, &preview.id).unwrap();
        let (role, weight, added_by): (String, f64, String) = conn
            .query_row(
                "SELECT role, weight, added_by FROM domain_books
                 WHERE domain_id = 'd1' AND book_id = 'b1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(role, "core");
        assert!((weight - 1.0).abs() < 1e-9);
        assert_eq!(added_by, "assistant");
        let status: String = conn
            .query_row("SELECT status FROM domains WHERE id = 'd1'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(status, "active");
    }
}

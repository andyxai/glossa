/**
 * 学习域单写入口：证据、掌握度、复习队列、题库、会话、章末与报告。
 *
 * 硬约束：
 * - 只有 mastery_evidence 能改变掌握度；命令层不接受直接写 mastery.value。
 * - 掌握度聚合在 Rust 侧按同一公式重算，TS 侧只镜像做展示与测试。
 * - 所有时间 UTC 毫秒；所有写入走事务，失败不半写。
 */
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

const DAY_MS: f64 = 86_400_000.0;
const LOW_CONFIDENCE: f64 = 0.4;
const DEFAULT_HALF_LIFE_DAYS: f64 = 45.0;
const CONFIDENCE_SCALE: f64 = 4.0;
const VALUE_SCALE: f64 = 3.0;
/** 读取时的惰性衰减节流：一分钟内的重复读取直接用已存值。 */
const MASTERY_REFRESH_MS: i64 = 60_000;

const SESSION_STATUSES: [&str; 4] = ["draft", "active", "paused", "completed"];
const SESSION_KINDS: [&str; 2] = ["feynman", "socratic"];
const QUESTION_TYPES: [&str; 3] = ["single_choice", "short_answer", "summary"];
const QUESTION_STATUSES: [&str; 3] = ["draft", "approved", "retired"];
const QUESTION_FORMS: [&str; 5] = [
    "definition",
    "mechanism",
    "application",
    "counterexample",
    "comparison",
];
const QUIZ_SET_KINDS: [&str; 4] = ["chapter", "selection", "concept", "review"];
const QUIZ_MODES: [&str; 3] = ["quiz", "chapter_check", "review"];
const REPORT_KINDS: [&str; 6] = [
    "understanding_map",
    "feynman",
    "comparison",
    "talk",
    "outline",
    "reading_group",
];
const CHECK_STATUSES: [&str; 4] = ["pending", "shown", "skipped", "completed"];
const REVIEW_RATINGS: [&str; 3] = ["forgot", "hazy", "remembered"];
/** 错因五类：旧文档写的 detail_forget 在落库前归一为 detail_forgotten。 */
const ATTRIBUTIONS: [&str; 5] = [
    "concept_confusion",
    "detail_forgotten",
    "misread",
    "guessed",
    "unclear",
];
const ATTRIBUTION_NOTE_MAX: usize = 200;
/** 复测：到期与答对/答错后都是 +2 天，连续两次答对关闭。 */
const RETEST_INTERVAL_MS: i64 = 2 * 86_400_000;
/** 到期后超过 7 天未作答降级为普通复习。 */
const RETEST_STALE_MS: i64 = 7 * 86_400_000;
const RETEST_CLOSE_STREAK: i64 = 2;
const RETEST_DAILY_CAP: i64 = 2;
/** 校准分桶：每桶至少 5 条才给正确率。 */
const CALIBRATION_MIN_SAMPLES: i64 = 5;
/** 复习自评证据只允许两种来源：普通复习与回忆判定。 */
const REVIEW_EVIDENCE_SOURCES: [&str; 2] = ["review", "recall_check"];
/** 判定 note 是短 JSON，不存用户回忆原文。 */
const REVIEW_EVIDENCE_NOTE_MAX: usize = 1024;
/** 题库缓存：每书最多保留 200 题或 30 天；已作答的题永不清理。 */
const QUIZ_CACHE_MAX: i64 = 200;
const QUIZ_CACHE_TTL_MS: i64 = 30 * 86_400_000;

fn valid_text(value: &str, max: usize) -> bool {
    !value.trim().is_empty() && value.chars().count() <= max && !value.contains('\0')
}

fn valid_enum(value: &str, allowed: &[&str]) -> bool {
    allowed.contains(&value)
}

/**
 * 复习证据来源：缺省保持 review。
 * 只允许白名单，避免任意入口借复习写入无法追溯的证据。
 */
fn review_evidence_source(value: Option<&str>) -> Result<String, String> {
    match value {
        None => Ok("review".to_string()),
        Some(value) if valid_enum(value, &REVIEW_EVIDENCE_SOURCES) => Ok(value.to_string()),
        Some(_) => Err("复习证据来源只能是 review 或 recall_check".to_string()),
    }
}

/** 判定摘要 JSON：空白视为无 note；超长或含 NUL 拒绝；原文不入库。 */
fn review_evidence_note(value: Option<&str>) -> Result<Option<String>, String> {
    match value {
        None => Ok(None),
        Some(value) => {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.chars().count() > REVIEW_EVIDENCE_NOTE_MAX || trimmed.contains('\0') {
                return Err("复习证据 note 非法".to_string());
            }
            Ok(Some(trimmed.to_string()))
        }
    }
}

/** 错因：空串、未知值与 NUL 一律拒绝；旧别名 detail_forget 归一。 */
fn normalize_attribution(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err("错因不能为空".to_string());
    }
    if trimmed.contains('\0') {
        return Err("错因含非法字符".to_string());
    }
    if trimmed == "detail_forget" {
        return Ok("detail_forgotten".to_string());
    }
    if valid_enum(trimmed, &ATTRIBUTIONS) {
        return Ok(trimmed.to_string());
    }
    Err(format!("未知错因：{trimmed}"))
}

/** 错因备注可空，最多 200 字；空白视为没有备注。 */
fn attribution_note(value: Option<&str>) -> Result<Option<String>, String> {
    match value {
        None => Ok(None),
        Some(value) => {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.chars().count() > ATTRIBUTION_NOTE_MAX || trimmed.contains('\0') {
                return Err(format!("错因备注最多 {ATTRIBUTION_NOTE_MAX} 字"));
            }
            Ok(Some(trimmed.to_string()))
        }
    }
}

fn validate_predicted_confidence(value: Option<f64>) -> Result<Option<f64>, String> {
    match value {
        None => Ok(None),
        Some(value) if value.is_finite() && (0.0..=1.0).contains(&value) => Ok(Some(value)),
        Some(_) => Err("预测把握度必须在 0–1".to_string()),
    }
}

/** 非满分或明确答错都算错题；选择题只看 correct。 */
fn answer_is_wrong(correct: Option<bool>, score: Option<f64>) -> bool {
    if correct == Some(false) {
        return true;
    }
    score.is_some_and(|value| value < 1.0)
}

fn evidence_weight(kind: &str) -> Option<f64> {
    Some(match kind {
        "choice_correct" | "choice_incorrect" => 1.0,
        "short_answer" => 1.5,
        "feynman" => 2.5,
        "socratic" => 0.8,
        "self_rating" => 0.5,
        "manual" => 2.0,
        _ => return None,
    })
}

fn derived_polarity(kind: &str) -> Option<i64> {
    match kind {
        "choice_correct" => Some(1),
        "choice_incorrect" => Some(-1),
        _ => None,
    }
}

fn clamp(value: f64, min: f64, max: f64) -> f64 {
    value.min(max).max(min)
}

fn mastery_state(value: f64) -> &'static str {
    if value < 40.0 {
        "weak"
    } else if value < 70.0 {
        "learning"
    } else if value < 85.0 {
        "solid"
    } else {
        "mastered"
    }
}

fn decay_factor(now: i64, created_at: i64, half_life_days: f64) -> f64 {
    if now <= created_at {
        return 1.0;
    }
    let elapsed_days = (now - created_at) as f64 / DAY_MS;
    0.5_f64.powf(elapsed_days / half_life_days)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MasteryRow {
    pub entity_id: String,
    pub value: Option<f64>,
    pub confidence: f64,
    pub state: String,
    pub evidence_count: i64,
    pub last_evidence_at: Option<i64>,
    pub model_version: i64,
    pub low_confidence: bool,
}

fn untested_mastery(entity_id: &str, model_version: i64) -> MasteryRow {
    MasteryRow {
        entity_id: entity_id.to_string(),
        value: None,
        confidence: 0.0,
        state: "untested".to_string(),
        evidence_count: 0,
        last_evidence_at: None,
        model_version,
        low_confidence: true,
    }
}

fn load_decay_params(conn: &Connection) -> (f64, i64) {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'learning.mastery' AND scope = 'global'",
            [],
            |row| row.get(0),
        )
        .optional()
        .unwrap_or(None);
    let mut half_life = DEFAULT_HALF_LIFE_DAYS;
    let mut model_version = 1;
    if let Some(text) = raw {
        if let Ok(value) = serde_json::from_str::<Value>(&text) {
            if let Some(days) = value.get("halfLifeDays").and_then(Value::as_f64) {
                if days.is_finite() && days > 0.0 {
                    half_life = days;
                }
            }
            if let Some(version) = value.get("modelVersion").and_then(Value::as_i64) {
                if version > 0 {
                    model_version = version;
                }
            }
        }
    }
    (half_life, model_version)
}

fn recompute_mastery(conn: &Connection, entity_id: &str, now: i64) -> Result<MasteryRow, String> {
    let (half_life, model_version) = load_decay_params(conn);
    let mut statement = conn
        .prepare(
            "SELECT kind, polarity, weight, confidence, created_at
             FROM mastery_evidence
             WHERE entity_id = ?1 AND deleted_at IS NULL AND created_at <= ?2",
        )
        .map_err(|error| format!("准备证据查询失败：{error}"))?;
    let rows = statement
        .query_map(params![entity_id, now], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, f64>(2)?,
                row.get::<_, f64>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })
        .map_err(|error| format!("查询证据失败：{error}"))?;

    let mut positive = 0.0;
    let mut negative = 0.0;
    let mut effective = 0.0;
    let mut last_evidence_at = 0i64;
    let mut count = 0i64;
    for row in rows {
        let (kind, polarity, weight, confidence, created_at) =
            row.map_err(|error| format!("读取证据失败：{error}"))?;
        let weight = evidence_weight(&kind).unwrap_or(weight);
        let factor = decay_factor(now, created_at, half_life);
        let strength = weight * clamp(confidence, 0.0, 1.0) * factor;
        effective += strength;
        if polarity > 0 {
            positive += strength;
        } else if polarity < 0 {
            negative += strength;
        }
        last_evidence_at = last_evidence_at.max(created_at);
        count += 1;
    }

    if count == 0 {
        conn.execute(
            "DELETE FROM mastery WHERE entity_id = ?1",
            params![entity_id],
        )
        .map_err(|error| format!("清理空掌握度失败：{error}"))?;
        // 证据被删光后，队列项也失去依据，软删除避免留下孤儿卡片。
        conn.execute(
            "UPDATE review_items SET deleted_at = ?2, updated_at = ?2
             WHERE entity_id = ?1 AND deleted_at IS NULL",
            params![entity_id, now],
        )
        .map_err(|error| format!("清理孤儿复习项失败：{error}"))?;
        return Ok(untested_mastery(entity_id, model_version));
    }

    let net = positive - negative;
    let value = clamp(50.0 + 50.0 * (net / VALUE_SCALE).tanh(), 0.0, 100.0);
    let confidence = clamp(1.0 - (-effective / CONFIDENCE_SCALE).exp(), 0.0, 1.0);
    let state = mastery_state(value);
    let decay_params = serde_json::json!({ "halfLifeDays": half_life }).to_string();
    conn.execute(
        "INSERT INTO mastery (entity_id, value, confidence, state, evidence_count,
            last_evidence_at, decay_params_json, model_version, manual_override, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9)
         ON CONFLICT(entity_id) DO UPDATE SET
            value = excluded.value,
            confidence = excluded.confidence,
            state = excluded.state,
            evidence_count = excluded.evidence_count,
            last_evidence_at = excluded.last_evidence_at,
            decay_params_json = excluded.decay_params_json,
            model_version = excluded.model_version,
            updated_at = excluded.updated_at",
        params![
            entity_id,
            value,
            confidence,
            state,
            count,
            last_evidence_at,
            decay_params,
            model_version,
            now
        ],
    )
    .map_err(|error| format!("写入掌握度失败：{error}"))?;

    Ok(MasteryRow {
        entity_id: entity_id.to_string(),
        value: Some(value),
        confidence,
        state: state.to_string(),
        evidence_count: count,
        last_evidence_at: Some(last_evidence_at),
        model_version,
        low_confidence: confidence < LOW_CONFIDENCE,
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceInput {
    #[serde(default)]
    pub id: Option<String>,
    pub entity_id: String,
    pub book_id: Option<String>,
    pub kind: String,
    pub polarity: Option<i64>,
    pub confidence: f64,
    pub source_type: String,
    pub source_id: String,
    pub source_cfi: Option<String>,
    #[serde(default)]
    pub idempotency_key: Option<String>,
    pub note: Option<String>,
    pub created_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceResult {
    pub id: String,
    pub duplicate: bool,
    pub mastery: MasteryRow,
}

fn normalize_polarity(input: &EvidenceInput) -> Result<i64, String> {
    let expected = derived_polarity(&input.kind);
    match expected {
        Some(value) => {
            if let Some(provided) = input.polarity {
                if provided != value {
                    return Err(format!("证据类型 {} 的极性由类型决定", input.kind));
                }
            }
            Ok(value)
        }
        None => match input.polarity {
            Some(value @ (-1..=1)) => Ok(value),
            Some(_) => Err("证据极性只能是 -1、0 或 1".to_string()),
            None => Err(format!("证据类型 {} 必须显式给出 polarity", input.kind)),
        },
    }
}

/// 有证据且置信度达标后自动进入复习队列：首次到期=次日。
/// 复习调度本身仍由 FSRS 决定，这里只保证「学到了」的实体不会漏排。
fn ensure_review_item(
    conn: &Connection,
    entity_id: &str,
    book_id: Option<&str>,
    now: i64,
) -> Result<(), String> {
    let existing: Option<(String, Option<i64>)> = conn
        .query_row(
            "SELECT id, deleted_at FROM review_items WHERE entity_id = ?1",
            params![entity_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| format!("读取复习项失败：{error}"))?;
    match existing {
        None => {
            conn.execute(
                "INSERT INTO review_items (id, entity_id, book_id, state, due_at,
                    interval_days, ease, reps, lapses, fsrs_json, params_version, paused,
                    updated_at, deleted_at)
                 VALUES (?1, ?2, ?3, 'new', ?4, 1, 0, 0, 0, '{}', 1, 0, ?5, NULL)",
                params![new_id(), entity_id, book_id, now + 86_400_000, now],
            )
            .map_err(|error| format!("创建复习项失败：{error}"))?;
            Ok(())
        }
        Some((id, Some(_))) => {
            // 证据被删光后重新积累：恢复原卡，保留历史不必从零开始。
            conn.execute(
                "UPDATE review_items SET deleted_at = NULL, updated_at = ?2 WHERE id = ?1",
                params![id, now],
            )
            .map_err(|error| format!("恢复复习项失败：{error}"))?;
            Ok(())
        }
        Some((_, None)) => Ok(()),
    }
}

fn insert_evidence_locked(
    conn: &Connection,
    input: &EvidenceInput,
    now: i64,
) -> Result<EvidenceResult, String> {
    let weight =
        evidence_weight(&input.kind).ok_or_else(|| format!("未知的证据类型：{}", input.kind))?;
    let polarity = normalize_polarity(input)?;
    if !input.confidence.is_finite() || !(0.0..=1.0).contains(&input.confidence) {
        return Err("证据置信度必须在 0–1".to_string());
    }
    if !valid_text(&input.entity_id, 128) {
        return Err("证据实体 id 非法".to_string());
    }
    if !valid_text(&input.source_type, 32) || !valid_text(&input.source_id, 128) {
        return Err("无来源的证据不得写入".to_string());
    }
    if let Some(cfi) = &input.source_cfi {
        if cfi.chars().count() > 2048 || cfi.contains('\0') {
            return Err("证据来源锚点非法".to_string());
        }
    }
    let created_at = input.created_at.unwrap_or(now);
    if created_at <= 0 || created_at > now + 60_000 {
        return Err("证据时间非法".to_string());
    }
    let entity_exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM entities WHERE id = ?1",
            params![input.entity_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("检查实体失败：{error}"))?;
    if entity_exists == 0 {
        return Err("证据指向的实体不存在".to_string());
    }
    if let Some(book_id) = &input.book_id {
        let book_exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM books WHERE id = ?1",
                params![book_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("检查书籍失败：{error}"))?;
        if book_exists == 0 {
            return Err("证据指向的书籍不存在".to_string());
        }
    }

    let id = input
        .id
        .clone()
        .filter(|value| valid_text(value, 128))
        .unwrap_or_else(new_id);
    let idempotency_key = input
        .idempotency_key
        .clone()
        .filter(|value| valid_text(value, 256))
        .unwrap_or_else(|| id.clone());

    let inserted = conn
        .execute(
            "INSERT OR IGNORE INTO mastery_evidence (id, entity_id, book_id, kind, polarity,
                weight, confidence, source_type, source_id, source_cfi, idempotency_key,
                note, created_at, deleted_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, NULL)",
            params![
                id,
                input.entity_id,
                input.book_id,
                input.kind,
                polarity,
                weight,
                input.confidence,
                input.source_type,
                input.source_id,
                input.source_cfi,
                idempotency_key,
                input.note,
                created_at
            ],
        )
        .map_err(|error| format!("写入证据失败：{error}"))?
        > 0;

    let mastery = recompute_mastery(conn, &input.entity_id, now)?;
    if inserted && mastery.value.is_some() && !mastery.low_confidence {
        ensure_review_item(conn, &input.entity_id, input.book_id.as_deref(), now)?;
    }
    Ok(EvidenceResult {
        id,
        duplicate: !inserted,
        mastery,
    })
}

#[tauri::command]
pub fn learning_evidence_record(
    state: State<'_, crate::AppState>,
    input: EvidenceInput,
) -> Result<EvidenceResult, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let now = crate::now_millis();
    insert_evidence_locked(&conn, &input, now)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceRow {
    pub id: String,
    pub entity_id: String,
    pub book_id: Option<String>,
    pub kind: String,
    pub polarity: i64,
    pub weight: f64,
    pub confidence: f64,
    pub source_type: String,
    pub source_id: String,
    pub source_cfi: Option<String>,
    pub note: Option<String>,
    pub created_at: i64,
    pub deleted_at: Option<i64>,
}

fn list_evidence_locked(
    conn: &Connection,
    entity_id: &str,
    limit: i64,
    include_deleted: bool,
) -> Result<Vec<EvidenceRow>, String> {
    let mut statement = conn
        .prepare(
            "SELECT id, entity_id, book_id, kind, polarity, weight, confidence,
                source_type, source_id, source_cfi, note, created_at, deleted_at
             FROM mastery_evidence
             WHERE entity_id = ?1 AND (?2 = 1 OR deleted_at IS NULL)
             ORDER BY created_at DESC, id DESC
             LIMIT ?3",
        )
        .map_err(|error| format!("准备证据查询失败：{error}"))?;
    let rows = statement
        .query_map(params![entity_id, include_deleted as i64, limit], |row| {
            Ok(EvidenceRow {
                id: row.get(0)?,
                entity_id: row.get(1)?,
                book_id: row.get(2)?,
                kind: row.get(3)?,
                polarity: row.get(4)?,
                weight: row.get(5)?,
                confidence: row.get(6)?,
                source_type: row.get(7)?,
                source_id: row.get(8)?,
                source_cfi: row.get(9)?,
                note: row.get(10)?,
                created_at: row.get(11)?,
                deleted_at: row.get(12)?,
            })
        })
        .map_err(|error| format!("查询证据失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取证据失败：{error}"))
}

/** 证据抽屉：按实体列出为什么变强/变弱；软删除的手动修正默认不展示。 */
#[tauri::command]
pub fn learning_evidence_list(
    state: State<'_, crate::AppState>,
    entity_id: String,
    limit: Option<i64>,
    include_deleted: Option<bool>,
) -> Result<Vec<EvidenceRow>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let limit = limit.unwrap_or(50).clamp(1, 200);
    list_evidence_locked(&conn, &entity_id, limit, include_deleted.unwrap_or(false))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MasteryManualInput {
    pub entity_id: String,
    pub book_id: Option<String>,
    pub polarity: i64,
    pub note: String,
    pub confidence: Option<f64>,
    #[serde(default)]
    pub idempotency_key: Option<String>,
}

#[tauri::command]
pub fn learning_mastery_override(
    state: State<'_, crate::AppState>,
    input: MasteryManualInput,
) -> Result<EvidenceResult, String> {
    if !valid_text(&input.note, 500) {
        return Err("手动修正必须写明原因".to_string());
    }
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let now = crate::now_millis();
    let evidence = EvidenceInput {
        id: None,
        entity_id: input.entity_id,
        book_id: input.book_id,
        kind: "manual".to_string(),
        polarity: Some(input.polarity),
        confidence: input.confidence.unwrap_or(1.0),
        source_type: "manual".to_string(),
        source_id: input.idempotency_key.clone().unwrap_or_else(new_id),
        source_cfi: None,
        idempotency_key: input.idempotency_key,
        note: Some(input.note),
        created_at: Some(now),
    };
    insert_evidence_locked(&conn, &evidence, now)
}

/** 恢复=软删除手动证据，再按剩余证据重算；原始作答证据不受影响。 */
#[tauri::command]
pub fn learning_mastery_reset(
    state: State<'_, crate::AppState>,
    entity_id: String,
) -> Result<MasteryRow, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let now = crate::now_millis();
    conn.execute(
        "UPDATE mastery_evidence SET deleted_at = ?2
         WHERE entity_id = ?1 AND kind = 'manual' AND deleted_at IS NULL",
        params![entity_id, now],
    )
    .map_err(|error| format!("清除手动修正失败：{error}"))?;
    recompute_mastery(&conn, &entity_id, now)
}

fn row_to_mastery(row: &rusqlite::Row<'_>) -> rusqlite::Result<MasteryRow> {
    let value: f64 = row.get(1)?;
    let confidence: f64 = row.get(2)?;
    Ok(MasteryRow {
        entity_id: row.get(0)?,
        value: Some(value),
        confidence,
        state: row.get(3)?,
        evidence_count: row.get(4)?,
        last_evidence_at: row.get(5)?,
        model_version: row.get(6)?,
        low_confidence: confidence < LOW_CONFIDENCE,
    })
}

const MASTERY_COLUMNS: &str = "entity_id, value, confidence, state, evidence_count,
    last_evidence_at, model_version";

/// 读取即衰减：距上次证据超过节流窗口时按当前时间重算，避免读到陈旧值。
fn read_mastery(conn: &Connection, entity_id: &str, now: i64) -> Result<MasteryRow, String> {
    let stored: Option<(i64, i64)> = conn
        .query_row(
            "SELECT COALESCE(last_evidence_at, updated_at), updated_at
             FROM mastery WHERE entity_id = ?1",
            params![entity_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| format!("读取掌握度时间戳失败：{error}"))?;
    let Some((last_evidence_at, updated_at)) = stored else {
        let (_, model_version) = load_decay_params(conn);
        return Ok(untested_mastery(entity_id, model_version));
    };
    if now - last_evidence_at.max(updated_at) > MASTERY_REFRESH_MS {
        return recompute_mastery(conn, entity_id, now);
    }
    conn.query_row(
        &format!("SELECT {MASTERY_COLUMNS} FROM mastery WHERE entity_id = ?1"),
        params![entity_id],
        row_to_mastery,
    )
    .map_err(|error| format!("读取掌握度失败：{error}"))
}

#[tauri::command]
pub fn learning_mastery_get(
    state: State<'_, crate::AppState>,
    entity_id: String,
) -> Result<MasteryRow, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    read_mastery(&conn, &entity_id, crate::now_millis())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MasteryListRow {
    pub entity_id: String,
    pub name: String,
    pub entity_type: String,
    pub book_id: Option<String>,
    pub value: Option<f64>,
    pub confidence: f64,
    pub state: String,
    pub evidence_count: i64,
    pub last_evidence_at: Option<i64>,
    pub low_confidence: bool,
}

#[tauri::command]
pub fn learning_mastery_list(
    state: State<'_, crate::AppState>,
    book_id: Option<String>,
    states: Option<Vec<String>>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<MasteryListRow>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let now = crate::now_millis();
    let limit = limit.unwrap_or(200).clamp(1, 1000);
    let offset = offset.unwrap_or(0).max(0);
    let state_filter: Vec<String> = states.unwrap_or_default();
    // 列表读到的也必须是衰减后的值：只重算过期的行，避免每次全表重算。
    let stale: Vec<String> = {
        let mut statement = conn
            .prepare(
                "SELECT m.entity_id FROM mastery m
                 WHERE COALESCE(m.last_evidence_at, m.updated_at) < ?1
                   AND (?2 IS NULL OR EXISTS (
                        SELECT 1 FROM entity_sources s
                         WHERE s.entity_id = m.entity_id AND s.book_id = ?2))
                 LIMIT 1000",
            )
            .map_err(|error| format!("准备衰减刷新失败：{error}"))?;
        let rows = statement
            .query_map(params![now - MASTERY_REFRESH_MS, book_id], |row| {
                row.get::<_, String>(0)
            })
            .map_err(|error| format!("查询过期掌握度失败：{error}"))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("读取过期掌握度失败：{error}"))?
    };
    for entity_id in stale {
        recompute_mastery(&conn, &entity_id, now)?;
    }
    let mut statement = conn
        .prepare(
            "SELECT e.id, e.canonical_name, e.type,
                COALESCE(m.value, NULL), COALESCE(m.confidence, 0),
                COALESCE(m.state, 'untested'), COALESCE(m.evidence_count, 0),
                m.last_evidence_at,
                (SELECT s.book_id FROM entity_sources s
                  WHERE s.entity_id = e.id ORDER BY s.book_id LIMIT 1)
             FROM entities e
             LEFT JOIN mastery m ON m.entity_id = e.id
             WHERE (?1 IS NULL OR EXISTS (
                    SELECT 1 FROM entity_sources s WHERE s.entity_id = e.id AND s.book_id = ?1))
               AND (?2 = 0 OR COALESCE(m.state, 'untested') IN (
                    SELECT value FROM json_each(?3)))
             ORDER BY COALESCE(m.value, -1) DESC, e.canonical_name ASC
             LIMIT ?4 OFFSET ?5",
        )
        .map_err(|error| format!("准备掌握度查询失败：{error}"))?;
    let states_json =
        serde_json::to_string(&state_filter).map_err(|error| format!("状态筛选失败：{error}"))?;
    let rows = statement
        .query_map(
            params![
                book_id,
                state_filter.len() as i64,
                states_json,
                limit,
                offset
            ],
            |row| {
                let confidence: f64 = row.get(4)?;
                let value: Option<f64> = row.get(3)?;
                Ok(MasteryListRow {
                    entity_id: row.get(0)?,
                    name: row.get(1)?,
                    entity_type: row.get(2)?,
                    book_id: row.get(8)?,
                    value,
                    confidence,
                    state: row.get(5)?,
                    evidence_count: row.get(6)?,
                    last_evidence_at: row.get(7)?,
                    low_confidence: value.is_none() || confidence < LOW_CONFIDENCE,
                })
            },
        )
        .map_err(|error| format!("查询掌握度失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取掌握度失败：{error}"))
}

#[tauri::command]
pub fn learning_mastery_recompute(
    state: State<'_, crate::AppState>,
    entity_id: String,
) -> Result<MasteryRow, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    recompute_mastery(&conn, &entity_id, crate::now_millis())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewItemRow {
    pub id: String,
    pub entity_id: String,
    pub name: String,
    pub book_id: Option<String>,
    pub state: String,
    pub due_at: i64,
    pub interval_days: f64,
    pub reps: i64,
    pub lapses: i64,
    pub paused: bool,
    pub fsrs_json: String,
    pub mastery: Option<f64>,
    pub mastery_state: String,
    pub confidence: f64,
}

fn review_list_locked(
    conn: &Connection,
    book_id: Option<&str>,
    include_future: bool,
    limit: i64,
    now: i64,
) -> Result<Vec<ReviewItemRow>, String> {
    let limit = limit.clamp(1, 500);
    let mut statement = conn
        .prepare(
            "SELECT r.id, r.entity_id, e.canonical_name, r.book_id, r.state, r.due_at,
                r.interval_days, r.reps, r.lapses, r.paused, r.fsrs_json, m.value,
                COALESCE(m.state, 'untested'), COALESCE(m.confidence, 0)
             FROM review_items r
             JOIN entities e ON e.id = r.entity_id
             LEFT JOIN mastery m ON m.entity_id = r.entity_id
             WHERE r.deleted_at IS NULL AND r.paused = 0
               AND (?1 IS NULL OR r.book_id = ?1)
               AND (?2 = 1 OR r.due_at <= ?3)
               AND (r.reps > 0 OR COALESCE(m.confidence, 0) >= ?5)
             ORDER BY
               CASE
                 WHEN m.state = 'weak' THEN 0
                 WHEN r.due_at <= ?3 THEN 1
                 ELSE 2
               END ASC,
               r.lapses DESC,
               r.due_at ASC
             LIMIT ?4",
        )
        .map_err(|error| format!("准备复习查询失败：{error}"))?;
    let rows = statement
        .query_map(
            params![book_id, include_future as i64, now, limit, LOW_CONFIDENCE],
            |row| {
                Ok(ReviewItemRow {
                    id: row.get(0)?,
                    entity_id: row.get(1)?,
                    name: row.get(2)?,
                    book_id: row.get(3)?,
                    state: row.get(4)?,
                    due_at: row.get(5)?,
                    interval_days: row.get(6)?,
                    reps: row.get(7)?,
                    lapses: row.get(8)?,
                    paused: row.get::<_, i64>(9)? != 0,
                    fsrs_json: row.get(10)?,
                    mastery: row.get(11)?,
                    mastery_state: row.get(12)?,
                    confidence: row.get(13)?,
                })
            },
        )
        .map_err(|error| format!("查询复习队列失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取复习队列失败：{error}"))
}

#[tauri::command]
pub fn learning_review_list(
    state: State<'_, crate::AppState>,
    book_id: Option<String>,
    include_future: Option<bool>,
    limit: Option<i64>,
) -> Result<Vec<ReviewItemRow>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    review_list_locked(
        &conn,
        book_id.as_deref(),
        include_future.unwrap_or(false),
        limit.unwrap_or(100),
        crate::now_millis(),
    )
}

fn review_pause_locked(
    conn: &Connection,
    item_id: Option<&str>,
    book_id: Option<&str>,
    paused: bool,
    now: i64,
) -> Result<usize, String> {
    if item_id.is_none() && book_id.is_none() {
        return Err("必须指定卡片或书籍".to_string());
    }
    let affected = if let Some(id) = item_id {
        conn.execute(
            "UPDATE review_items SET paused = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, paused as i64, now],
        )
    } else {
        conn.execute(
            "UPDATE review_items SET paused = ?2, updated_at = ?3 WHERE book_id = ?1",
            params![book_id, paused as i64, now],
        )
    }
    .map_err(|error| format!("更新复习暂停失败：{error}"))?;
    Ok(affected)
}

#[tauri::command]
pub fn learning_review_pause(
    state: State<'_, crate::AppState>,
    item_id: Option<String>,
    book_id: Option<String>,
    paused: bool,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    review_pause_locked(
        &conn,
        item_id.as_deref(),
        book_id.as_deref(),
        paused,
        crate::now_millis(),
    )
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewApplyInput {
    pub entity_id: String,
    pub book_id: Option<String>,
    pub state: String,
    pub due_at: i64,
    pub interval_days: f64,
    pub ease: f64,
    pub reps: i64,
    pub lapses: i64,
    pub fsrs_json: String,
    pub params_version: i64,
    pub rating: String,
    pub reviewed_at: i64,
    pub due_before: i64,
    pub elapsed_days: i64,
    pub scheduled_days: i64,
    pub stability: f64,
    pub difficulty: f64,
    #[serde(default)]
    pub log_id: Option<String>,
    /// 证据来源：缺省 review；回忆判定时 recall_check。
    #[serde(default)]
    pub source_type: Option<String>,
    /// 判定摘要 JSON；不落用户回忆原文。
    #[serde(default)]
    pub note: Option<String>,
    /// 自评证据置信度：缺省 0.7。
    #[serde(default)]
    pub confidence: Option<f64>,
    /// 概念卡来源锚点（首个 CFI），可空。
    #[serde(default)]
    pub source_cfi: Option<String>,
    /// 翻答案前预测把握度（0–1，可选）；不参与调度与掌握度。
    #[serde(default)]
    pub predicted_confidence: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewApplyResult {
    pub item_id: String,
    pub log_id: String,
    pub duplicate: bool,
    pub mastery: MasteryRow,
}

/// 低置信不调度：新卡片进入队列前，聚合置信度必须达到 0.4。
fn review_scheduling_allowed(conn: &Connection, entity_id: &str) -> Result<bool, String> {
    let confidence: f64 = conn
        .query_row(
            "SELECT confidence FROM mastery WHERE entity_id = ?1",
            params![entity_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("读取复习置信度失败：{error}"))?
        .unwrap_or(0.0);
    Ok(confidence >= LOW_CONFIDENCE)
}

/** FSRS 在 TS 纯函数里算；Rust 只校验并落库，并写入一条自评证据。 */
#[tauri::command]
pub fn learning_review_apply(
    state: State<'_, crate::AppState>,
    input: ReviewApplyInput,
) -> Result<ReviewApplyResult, String> {
    if !valid_enum(&input.state, &["new", "learning", "review", "relearning"]) {
        return Err("未知的复习状态".to_string());
    }
    if !valid_enum(&input.rating, &REVIEW_RATINGS) {
        return Err("未知的复习自评".to_string());
    }
    let evidence_source = review_evidence_source(input.source_type.as_deref())?;
    let evidence_note = review_evidence_note(input.note.as_deref())?;
    let predicted_confidence = validate_predicted_confidence(input.predicted_confidence)?;
    let evidence_confidence = input.confidence.unwrap_or(0.7);
    if !evidence_confidence.is_finite() || !(0.0..=1.0).contains(&evidence_confidence) {
        return Err("复习证据置信度必须在 0–1".to_string());
    }
    if !input.interval_days.is_finite()
        || !input.ease.is_finite()
        || !input.stability.is_finite()
        || !input.difficulty.is_finite()
    {
        return Err("复习参数必须是有限数".to_string());
    }
    if input.due_at <= 0 || input.reviewed_at <= 0 {
        return Err("复习时间非法".to_string());
    }
    if input.reps < 0 || input.lapses < 0 || input.params_version <= 0 {
        return Err("复习计数或参数版本非法".to_string());
    }
    let fsrs: Value =
        serde_json::from_str(&input.fsrs_json).map_err(|_| "FSRS 状态必须是 JSON".to_string())?;
    if !fsrs.is_object() {
        return Err("FSRS 状态必须是对象".to_string());
    }

    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let now = crate::now_millis();
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启复习事务失败：{error}"))?;

    let existing: Option<String> = tx
        .query_row(
            "SELECT id FROM review_items WHERE entity_id = ?1",
            params![input.entity_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("读取复习项失败：{error}"))?;
    if existing.is_none() && !review_scheduling_allowed(&tx, &input.entity_id)? {
        return Err("掌握度证据不足（置信度低于 0.4），暂不进入复习".to_string());
    }
    let item_id = existing.unwrap_or_else(new_id);
    tx.execute(
        "INSERT INTO review_items (id, entity_id, book_id, state, due_at, interval_days, ease,
            reps, lapses, last_rating, fsrs_json, params_version, paused, updated_at, deleted_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0, ?13, NULL)
         ON CONFLICT(entity_id) DO UPDATE SET
            book_id = excluded.book_id,
            state = excluded.state,
            due_at = excluded.due_at,
            interval_days = excluded.interval_days,
            ease = excluded.ease,
            reps = excluded.reps,
            lapses = excluded.lapses,
            last_rating = excluded.last_rating,
            fsrs_json = excluded.fsrs_json,
            params_version = excluded.params_version,
            updated_at = excluded.updated_at,
            deleted_at = NULL",
        params![
            item_id,
            input.entity_id,
            input.book_id,
            input.state,
            input.due_at,
            input.interval_days,
            input.ease,
            input.reps,
            input.lapses,
            input.rating,
            input.fsrs_json,
            input.params_version,
            now
        ],
    )
    .map_err(|error| format!("写入复习项失败：{error}"))?;

    let log_id = input
        .log_id
        .clone()
        .filter(|value| valid_text(value, 128))
        .unwrap_or_else(new_id);
    let inserted = tx
        .execute(
            "INSERT OR IGNORE INTO review_logs (id, item_id, rating, reviewed_at, due_before,
                due_after, elapsed_days, scheduled_days, stability, difficulty, params_version,
                predicted_confidence)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                log_id,
                item_id,
                input.rating,
                input.reviewed_at,
                input.due_before,
                input.due_at,
                input.elapsed_days,
                input.scheduled_days,
                input.stability,
                input.difficulty,
                input.params_version,
                predicted_confidence
            ],
        )
        .map_err(|error| format!("写入复习日志失败：{error}"))?
        > 0;

    if inserted {
        let polarity = match input.rating.as_str() {
            "remembered" => 1,
            "forgot" => -1,
            _ => 0,
        };
        let evidence = EvidenceInput {
            id: None,
            entity_id: input.entity_id.clone(),
            book_id: input.book_id.clone(),
            kind: "self_rating".to_string(),
            polarity: Some(polarity),
            confidence: evidence_confidence,
            source_type: evidence_source,
            source_id: log_id.clone(),
            source_cfi: input.source_cfi.clone(),
            idempotency_key: Some(format!("review:{log_id}")),
            note: evidence_note,
            created_at: Some(input.reviewed_at),
        };
        insert_evidence_locked(&tx, &evidence, now)?;
    }
    let mastery = recompute_mastery(&tx, &input.entity_id, now)?;
    tx.commit()
        .map_err(|error| format!("提交复习事务失败：{error}"))?;
    Ok(ReviewApplyResult {
        item_id,
        log_id,
        duplicate: !inserted,
        mastery,
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizSetInput {
    pub id: String,
    pub book_id: String,
    pub chapter_id: Option<String>,
    pub kind: String,
    pub status: Option<String>,
    pub model: String,
    pub prompt_version: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizQuestionInput {
    pub id: String,
    pub r#type: String,
    pub stem: String,
    pub options: Option<Vec<String>>,
    pub answer: Option<Value>,
    pub explanation: Option<String>,
    pub rubric: Option<Vec<String>>,
    pub source_cfis: Vec<String>,
    pub entity_id: Option<String>,
    pub wiki_page_id: Option<String>,
    pub wiki_version: Option<i64>,
    /// 骨架溯源：题目挂到哪条记录/关键点；旧题与无骨架章为空。
    #[serde(default)]
    pub record_id: Option<String>,
    #[serde(default)]
    pub record_version: Option<i64>,
    #[serde(default)]
    pub key_point_id: Option<String>,
    pub form: Option<String>,
    #[serde(alias = "variant_of")]
    pub variant_of: Option<String>,
    pub status: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizGenerationInput {
    pub mode: String,
    pub accepted: i64,
    pub discarded: i64,
    #[serde(default)]
    pub reasons: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizSaveResult {
    pub set_id: String,
    pub saved: usize,
    pub rejected: Vec<String>,
}

fn stem_hash(question_type: &str, stem: &str) -> String {
    let normalized = format!(
        "{}:{}",
        question_type,
        stem.split_whitespace().collect::<Vec<_>>().join(" ")
    );
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for unit in normalized.chars() {
        hash ^= unit as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn validate_question(question: &QuizQuestionInput) -> Result<(), String> {
    if !valid_enum(&question.r#type, &QUESTION_TYPES) {
        return Err(format!("未知题型：{}", question.r#type));
    }
    if !valid_text(&question.stem, 2000) {
        return Err("题干为空或过长".to_string());
    }
    if question.source_cfis.is_empty() || question.source_cfis.len() > 8 {
        return Err("题目必须挂 1–8 个来源锚点".to_string());
    }
    if question
        .source_cfis
        .iter()
        .any(|cfi| !valid_text(cfi, 2048))
    {
        return Err("题目来源锚点非法".to_string());
    }
    if let Some(status) = &question.status {
        if !valid_enum(status, &QUESTION_STATUSES) {
            return Err("未知题目状态".to_string());
        }
    }
    if question
        .form
        .as_deref()
        .is_some_and(|form| !valid_enum(form, &QUESTION_FORMS))
    {
        return Err("未知问法".to_string());
    }
    if let Some(original_id) = &question.variant_of {
        if !valid_text(original_id, 128) || question.form.is_none() || question.entity_id.is_none()
        {
            return Err("变式题必须包含原题、问法和实体".to_string());
        }
    }
    match question.r#type.as_str() {
        "single_choice" => {
            let options = question
                .options
                .as_ref()
                .ok_or_else(|| "选择题缺少选项".to_string())?;
            if options.len() != 4 {
                return Err("选择题必须有四个选项".to_string());
            }
            let mut unique = std::collections::HashSet::new();
            for option in options {
                if !valid_text(option, 500) {
                    return Err("选择题选项为空或过长".to_string());
                }
                if !unique.insert(option.trim()) {
                    return Err("选择题选项不得重复".to_string());
                }
            }
            let index = question
                .answer
                .as_ref()
                .and_then(|value| value.get("answerIndex"))
                .and_then(Value::as_i64)
                .ok_or_else(|| "选择题缺少正确答案".to_string())?;
            if !(0..=3).contains(&index) {
                return Err("选择题答案下标必须是 0–3".to_string());
            }
        }
        _ => {
            let rubric = question
                .rubric
                .as_ref()
                .ok_or_else(|| "简答题缺少评分要点".to_string())?;
            if !(2..=4).contains(&rubric.len()) {
                return Err("简答题评分要点必须是 2–4 条".to_string());
            }
            if rubric.iter().any(|item| !valid_text(item, 500)) {
                return Err("简答题评分要点非法".to_string());
            }
        }
    }
    Ok(())
}

/** 保存生成题：单题校验失败只丢弃该题，不整批回滚。 */
#[tauri::command]
pub fn learning_quiz_save(
    state: State<'_, crate::AppState>,
    set: QuizSetInput,
    questions: Vec<QuizQuestionInput>,
    quality: Option<QuizGenerationInput>,
) -> Result<QuizSaveResult, String> {
    if !valid_text(&set.id, 128) || !valid_text(&set.book_id, 128) {
        return Err("题目集 id 或书籍 id 非法".to_string());
    }
    if !valid_enum(&set.kind, &QUIZ_SET_KINDS) {
        return Err("未知的题目集类型".to_string());
    }
    if !valid_text(&set.model, 128) || set.prompt_version <= 0 {
        return Err("题目集模型或 prompt 版本非法".to_string());
    }
    if questions.len() > 50 {
        return Err("单次保存题目过多".to_string());
    }
    if let Some(report) = &quality {
        if !valid_enum(&report.mode, &QUIZ_MODES) {
            return Err("未知的出题模式".to_string());
        }
        if report.accepted < 0 || report.discarded < 0 {
            return Err("出题质量计数不能为负".to_string());
        }
        if report.reasons.len() > 20 || report.reasons.iter().any(|item| !valid_text(item, 200)) {
            return Err("出题丢弃原因过多或过长".to_string());
        }
    }

    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    save_quiz_locked(&conn, &set, &questions, quality, crate::now_millis())
}

fn save_quiz_locked(
    conn: &Connection,
    set: &QuizSetInput,
    questions: &[QuizQuestionInput],
    quality: Option<QuizGenerationInput>,
    now: i64,
) -> Result<QuizSaveResult, String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启题库事务失败：{error}"))?;
    tx.execute(
        "INSERT INTO quiz_sets (id, book_id, chapter_id, kind, status, model, prompt_version,
            created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(id) DO NOTHING",
        params![
            set.id,
            set.book_id,
            set.chapter_id,
            set.kind,
            set.status.clone().unwrap_or_else(|| "active".to_string()),
            set.model,
            set.prompt_version,
            now
        ],
    )
    .map_err(|error| format!("写入题目集失败：{error}"))?;

    let mut saved = 0usize;
    let mut rejected = Vec::new();
    for question in questions {
        if let Err(error) = validate_question(question) {
            rejected.push(format!("{}: {error}", question.id));
            continue;
        }
        if let Some(entity_id) = &question.entity_id {
            let exists: i64 = tx
                .query_row(
                    "SELECT COUNT(*) FROM entities WHERE id = ?1",
                    params![entity_id],
                    |row| row.get(0),
                )
                .map_err(|error| format!("检查题目实体失败：{error}"))?;
            if exists == 0 {
                rejected.push(format!("{}: 题目实体不存在", question.id));
                continue;
            }
        }
        if let Some(original_id) = &question.variant_of {
            let exists: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM quiz_questions WHERE id = ?1 AND book_id = ?2
                     AND entity_id = ?3 AND status = 'approved' AND variant_of IS NULL AND id <> ?4)",
                    params![original_id, set.book_id, question.entity_id, question.id],
                    |row| row.get(0),
                )
                .map_err(|error| format!("检查变式原题失败：{error}"))?;
            if !exists {
                rejected.push(format!("{}: 变式原题未获批或不属于同书实体", question.id));
                continue;
            }
        }
        let status = question
            .status
            .clone()
            .unwrap_or_else(|| "approved".to_string());
        let options = question
            .options
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|error| format!("序列化选项失败：{error}"))?;
        let answer = question
            .answer
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|error| format!("序列化答案失败：{error}"))?;
        let rubric = question
            .rubric
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|error| format!("序列化评分要点失败：{error}"))?;
        let sources = serde_json::to_string(&question.source_cfis)
            .map_err(|error| format!("序列化来源失败：{error}"))?;
        tx.execute(
            "INSERT OR IGNORE INTO quiz_questions (id, set_id, book_id, chapter_id, entity_id,
                type, stem, options_json, answer_json, explanation, rubric_json,
                source_cfis_json, wiki_page_id, wiki_version, model, prompt_version, status,
                stem_hash, created_at, record_id, record_version, key_point_id, form, variant_of)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16,
                ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)",
            params![
                question.id,
                set.id,
                set.book_id,
                set.chapter_id,
                question.entity_id,
                question.r#type,
                question.stem,
                options,
                answer,
                question.explanation,
                rubric,
                sources,
                question.wiki_page_id,
                question.wiki_version,
                set.model,
                set.prompt_version,
                status,
                stem_hash(&question.r#type, &question.stem),
                now,
                question.record_id,
                question.record_version,
                question.key_point_id,
                question.form,
                question.variant_of
            ],
        )
        .map_err(|error| format!("写入题目失败：{error}"))?;
        saved += 1;
    }
    if let Some(report) = quality {
        let reasons = serde_json::to_string(&report.reasons)
            .map_err(|error| format!("序列化丢弃原因失败：{error}"))?;
        tx.execute(
            "INSERT INTO quiz_generation_runs (id, book_id, chapter_id, mode, accepted,
                discarded, reasons_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                new_id(),
                set.book_id,
                set.chapter_id,
                report.mode,
                report.accepted,
                report.discarded,
                reasons,
                now
            ],
        )
        .map_err(|error| format!("记录出题质量失败：{error}"))?;
    }
    prune_quiz_cache_locked(&tx, &set.book_id, now)?;
    tx.commit()
        .map_err(|error| format!("提交题库事务失败：{error}"))?;
    Ok(QuizSaveResult {
        set_id: set.id.clone(),
        saved,
        rejected,
    })
}

/** 清缓存不删已作答的题；作答记录与证据永久保留。 */
fn prune_quiz_cache_locked(conn: &Connection, book_id: &str, now: i64) -> Result<usize, String> {
    conn.execute(
        "DELETE FROM quiz_questions
         WHERE book_id = ?1
           AND NOT EXISTS (SELECT 1 FROM quiz_answers a WHERE a.question_id = quiz_questions.id)
           AND (
             created_at < ?2
             OR id NOT IN (
               SELECT id FROM quiz_questions WHERE book_id = ?1
               ORDER BY created_at DESC, id DESC LIMIT ?3
             )
           )",
        params![book_id, now - QUIZ_CACHE_TTL_MS, QUIZ_CACHE_MAX],
    )
    .map_err(|error| format!("清理题库缓存失败：{error}"))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizQuestionRow {
    pub id: String,
    pub set_id: String,
    pub book_id: String,
    pub chapter_id: Option<String>,
    pub entity_id: Option<String>,
    pub r#type: String,
    pub stem: String,
    pub options: Option<Value>,
    pub answer: Option<Value>,
    pub explanation: Option<String>,
    pub rubric: Option<Value>,
    pub source_cfis: Vec<String>,
    pub wiki_page_id: Option<String>,
    pub wiki_version: Option<i64>,
    pub status: String,
    pub created_at: i64,
    pub record_id: Option<String>,
    pub record_version: Option<i64>,
    pub key_point_id: Option<String>,
    pub form: Option<String>,
    pub variant_of: Option<String>,
}

fn parse_json_column(value: Option<String>) -> Option<Value> {
    value.and_then(|text| serde_json::from_str(&text).ok())
}

#[tauri::command]
pub fn learning_quiz_list(
    state: State<'_, crate::AppState>,
    book_id: String,
    chapter_id: Option<String>,
    entity_id: Option<String>,
    status: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<QuizQuestionRow>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let limit = limit.unwrap_or(50).clamp(1, 200);
    let status = status.unwrap_or_else(|| "approved".to_string());
    list_quiz_locked(
        &conn,
        &book_id,
        chapter_id.as_deref(),
        entity_id.as_deref(),
        &status,
        limit,
    )
}

fn list_quiz_locked(
    conn: &Connection,
    book_id: &str,
    chapter_id: Option<&str>,
    entity_id: Option<&str>,
    status: &str,
    limit: i64,
) -> Result<Vec<QuizQuestionRow>, String> {
    // 实体历史用于变式出题，先挑仍有待办复测的原题。
    let mut statement = conn
        .prepare(
            "SELECT id, set_id, book_id, chapter_id, entity_id, type, stem, options_json,
                answer_json, explanation, rubric_json, source_cfis_json, wiki_page_id,
                wiki_version, status, created_at, record_id, record_version, key_point_id,
                form, variant_of
             FROM quiz_questions
             WHERE book_id = ?1 AND status = ?2
               AND (?3 IS NULL OR chapter_id = ?3)
               AND (?5 IS NULL OR entity_id = ?5)
             ORDER BY EXISTS (
                 SELECT 1 FROM retest_items r WHERE ?5 IS NOT NULL AND r.entity_id = ?5
                   AND r.book_id = ?1 AND r.status = 'open' AND r.stale = 0
                   AND r.source_question_id = quiz_questions.id
             ) DESC, created_at DESC, stem_hash ASC
             LIMIT ?4",
        )
        .map_err(|error| format!("准备题目查询失败：{error}"))?;
    let bindings = params![book_id, status, chapter_id, limit, entity_id];
    let rows = statement
        .query_map(bindings, |row| {
            Ok(QuizQuestionRow {
                id: row.get(0)?,
                set_id: row.get(1)?,
                book_id: row.get(2)?,
                chapter_id: row.get(3)?,
                entity_id: row.get(4)?,
                r#type: row.get(5)?,
                stem: row.get(6)?,
                options: parse_json_column(row.get(7)?),
                answer: parse_json_column(row.get(8)?),
                explanation: row.get(9)?,
                rubric: parse_json_column(row.get(10)?),
                source_cfis: parse_json_column(row.get(11)?)
                    .and_then(|value| {
                        value.as_array().map(|items| {
                            items
                                .iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect()
                        })
                    })
                    .unwrap_or_default(),
                wiki_page_id: row.get(12)?,
                wiki_version: row.get(13)?,
                status: row.get(14)?,
                created_at: row.get(15)?,
                record_id: row.get(16)?,
                record_version: row.get(17)?,
                key_point_id: row.get(18)?,
                form: row.get(19)?,
                variant_of: row.get(20)?,
            })
        })
        .map_err(|error| format!("查询题目失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取题目失败：{error}"))
}

#[tauri::command]
pub fn learning_quiz_retire(
    state: State<'_, crate::AppState>,
    question_id: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let affected = conn
        .execute(
            "UPDATE quiz_questions SET status = 'retired', retired_at = ?2 WHERE id = ?1",
            params![question_id, crate::now_millis()],
        )
        .map_err(|error| format!("下线题目失败：{error}"))?;
    if affected == 0 {
        return Err("题目不存在".to_string());
    }
    Ok(())
}

#[tauri::command]
pub fn learning_quiz_start(
    state: State<'_, crate::AppState>,
    set_id: String,
    mode: String,
) -> Result<String, String> {
    if !valid_enum(&mode, &QUIZ_MODES) {
        return Err("未知的检验模式".to_string());
    }
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let book_id: String = conn
        .query_row(
            "SELECT book_id FROM quiz_sets WHERE id = ?1",
            params![set_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("读取题目集失败：{error}"))?
        .ok_or_else(|| "题目集不存在".to_string())?;
    let id = new_id();
    conn.execute(
        "INSERT INTO quiz_attempts (id, set_id, book_id, mode, started_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, set_id, book_id, mode, crate::now_millis()],
    )
    .map_err(|error| format!("创建作答失败：{error}"))?;
    Ok(id)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnswerInput {
    pub attempt_id: String,
    pub question_id: String,
    pub response: Value,
    pub correct: Option<bool>,
    pub score: Option<f64>,
    pub confidence: Option<f64>,
    pub rubric: Option<Value>,
    /// 作答前预测把握度（0–1，可选）；不参与调度。
    #[serde(default)]
    pub predicted_confidence: Option<f64>,
    /// 错因（可选）；答对时只接受 guessed。
    #[serde(default)]
    pub attribution: Option<String>,
    /// 错因备注（可选，≤200 字）。
    #[serde(default)]
    pub attribution_note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnswerResult {
    pub answer_id: String,
    pub duplicate: bool,
    pub mastery: Option<MasteryRow>,
}

/** 作答即证据：同一 attempt+question 只生效一次，重试不会重复计分。 */
#[tauri::command]
pub fn learning_quiz_answer(
    state: State<'_, crate::AppState>,
    input: AnswerInput,
) -> Result<AnswerResult, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    apply_answer(&conn, &input, crate::now_millis())
}

fn apply_answer(conn: &Connection, input: &AnswerInput, now: i64) -> Result<AnswerResult, String> {
    let predicted_confidence = validate_predicted_confidence(input.predicted_confidence)?;
    let attribution = match input.attribution.as_deref() {
        None => None,
        Some(value) => Some(normalize_attribution(value)?),
    };
    let attribution_note = attribution_note(input.attribution_note.as_deref())?;
    let wrong = answer_is_wrong(input.correct, input.score);
    if let Some(value) = attribution.as_deref() {
        // 答对不归因：只有「猜的」例外，用于降低该次证据置信度。
        if !wrong && value != "guessed" {
            return Err("答对的题目不记错因；只有「猜的」可以标记".to_string());
        }
    }

    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启作答事务失败：{error}"))?;

    let question = tx
        .query_row(
            "SELECT q.type, q.set_id, q.entity_id, q.book_id, q.status, q.source_cfis_json
             FROM quiz_questions q WHERE q.id = ?1",
            params![input.question_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<String>>(5)?,
                ))
            },
        )
        .optional()
        .map_err(|error| format!("读取题目失败：{error}"))?
        .ok_or_else(|| "题目不存在".to_string())?;
    if question.4 != "approved" {
        return Err(if question.4 == "retired" {
            "题目已下线，不能作答".to_string()
        } else {
            "题目未通过质量门槛，不能作答".to_string()
        });
    }
    let source_cfi = parse_json_column(question.5.clone()).and_then(|value| {
        value.as_array().and_then(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str())
                .map(str::trim)
                .find(|cfi| !cfi.is_empty())
                .map(str::to_string)
        })
    });
    if source_cfi.is_none() {
        return Err("题目缺少可解析来源，不能作答".to_string());
    }
    let (set_id, book_id) = (question.1.clone(), question.3.clone());

    let attempt_set: String = tx
        .query_row(
            "SELECT set_id FROM quiz_attempts WHERE id = ?1 AND finished_at IS NULL",
            params![input.attempt_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("读取作答会话失败：{error}"))?
        .ok_or_else(|| "作答会话不存在或已结束".to_string())?;
    if attempt_set != set_id {
        return Err("题目不属于本次作答".to_string());
    }
    if let Some(score) = input.score {
        if !score.is_finite() || !(0.0..=1.0).contains(&score) {
            return Err("作答得分必须在 0–1".to_string());
        }
    }
    if let Some(confidence) = input.confidence {
        if !confidence.is_finite() || !(0.0..=1.0).contains(&confidence) {
            return Err("评分置信度必须在 0–1".to_string());
        }
    }
    let rubric = input
        .rubric
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|error| format!("序列化评分明细失败：{error}"))?;
    let response = serde_json::to_string(&input.response)
        .map_err(|error| format!("序列化作答失败：{error}"))?;
    let answer_id = format!("{}:{}", input.attempt_id, input.question_id);
    let inserted = tx
        .execute(
            "INSERT OR IGNORE INTO quiz_answers (id, attempt_id, question_id, response_json,
                correct, score, confidence, rubric_json, created_at, predicted_confidence,
                attribution, attribution_note)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                answer_id,
                input.attempt_id,
                input.question_id,
                response,
                input.correct.map(|value| value as i64),
                input.score,
                input.confidence,
                rubric,
                now,
                predicted_confidence,
                attribution,
                attribution_note
            ],
        )
        .map_err(|error| format!("写入作答失败：{error}"))?
        > 0;

    let mut mastery = None;
    if inserted {
        if let Some(entity_id) = question.2.clone() {
            let (kind, polarity, confidence) = match question.0.as_str() {
                "single_choice" => match input.correct {
                    // 「猜的」答对：证据置信度降为 0.5，不额外加负证据。
                    Some(true) => (
                        "choice_correct",
                        1,
                        if attribution.as_deref() == Some("guessed") {
                            0.5
                        } else {
                            1.0
                        },
                    ),
                    Some(false) => ("choice_incorrect", -1, 1.0),
                    None => ("choice_correct", 1, 0.0),
                },
                _ => {
                    let score = input.score.unwrap_or(0.0);
                    (
                        "short_answer",
                        if score >= 0.6 { 1 } else { -1 },
                        input.confidence.unwrap_or(0.0),
                    )
                }
            };
            // 低置信评分不更新掌握度；选择题是确定性的，不受此限。
            if question.0 == "single_choice" || confidence >= LOW_CONFIDENCE {
                if question.0 != "single_choice" || input.correct.is_some() {
                    let evidence = EvidenceInput {
                        id: None,
                        entity_id,
                        book_id: Some(book_id.clone()),
                        kind: kind.to_string(),
                        polarity: Some(polarity),
                        confidence,
                        source_type: "quiz_answer".to_string(),
                        source_id: answer_id.clone(),
                        source_cfi: source_cfi.clone(),
                        idempotency_key: Some(format!("answer:{answer_id}")),
                        note: None,
                        created_at: Some(now),
                    };
                    let recorded = insert_evidence_locked(&tx, &evidence, now)?;
                    mastery = Some(recorded.mastery);
                }
            }
        }
        // 错题自动进入复测队列：同实体同书未关闭项只重置，不重复建行。
        if wrong {
            if let Some(entity_id) = question.2.as_deref() {
                enqueue_retest_locked(
                    &tx,
                    entity_id,
                    Some(book_id.as_str()),
                    Some(input.question_id.as_str()),
                    Some(input.attempt_id.as_str()),
                    now,
                )?;
            }
        }
    }
    tx.commit()
        .map_err(|error| format!("提交作答事务失败：{error}"))?;
    Ok(AnswerResult {
        answer_id,
        duplicate: !inserted,
        mastery,
    })
}

#[tauri::command]
pub fn learning_quiz_finish(
    state: State<'_, crate::AppState>,
    attempt_id: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let affected = conn
        .execute(
            "UPDATE quiz_attempts SET finished_at = ?2 WHERE id = ?1 AND finished_at IS NULL",
            params![attempt_id, crate::now_millis()],
        )
        .map_err(|error| format!("结束作答失败：{error}"))?;
    if affected == 0 {
        return Err("作答会话不存在或已结束".to_string());
    }
    Ok(())
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionCreateInput {
    pub kind: String,
    pub book_id: Option<String>,
    pub entity_id: Option<String>,
    pub rubric_version: i64,
    pub prompt_version: i64,
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnRow {
    pub id: String,
    pub role: String,
    pub content: String,
    pub dimension: Option<String>,
    pub confidence: Option<f64>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRow {
    pub id: String,
    pub kind: String,
    pub book_id: Option<String>,
    pub entity_id: Option<String>,
    pub status: String,
    pub draft: String,
    pub rubric_version: i64,
    pub prompt_version: i64,
    pub model: Option<String>,
    pub output_path: Option<String>,
    pub coverage: Value,
    pub created_at: i64,
    pub updated_at: i64,
    pub completed_at: Option<i64>,
    pub turns: Vec<TurnRow>,
}

fn load_session(conn: &Connection, id: &str) -> Result<Option<SessionRow>, String> {
    let mut statement = conn
        .prepare(
            "SELECT id, kind, book_id, entity_id, status, draft, rubric_version,
                prompt_version, model, output_path, coverage_json, created_at, updated_at,
                completed_at
             FROM learning_sessions WHERE id = ?1",
        )
        .map_err(|error| format!("准备会话查询失败：{error}"))?;
    let found = statement
        .query_row(params![id], |row| {
            Ok(SessionRow {
                id: row.get(0)?,
                kind: row.get(1)?,
                book_id: row.get(2)?,
                entity_id: row.get(3)?,
                status: row.get(4)?,
                draft: row.get(5)?,
                rubric_version: row.get(6)?,
                prompt_version: row.get(7)?,
                model: row.get(8)?,
                output_path: row.get(9)?,
                coverage: parse_json_column(row.get::<_, Option<String>>(10)?)
                    .unwrap_or_else(|| serde_json::json!({})),
                created_at: row.get(11)?,
                updated_at: row.get(12)?,
                completed_at: row.get(13)?,
                turns: Vec::new(),
            })
        })
        .optional()
        .map_err(|error| format!("读取会话失败：{error}"))?;
    let Some(mut session) = found else {
        return Ok(None);
    };
    let mut statement = conn
        .prepare(
            "SELECT id, role, content, dimension, confidence, created_at
             FROM learning_turns WHERE session_id = ?1 ORDER BY created_at ASC, rowid ASC",
        )
        .map_err(|error| format!("准备会话消息查询失败：{error}"))?;
    let mut turns = statement
        .query_map(params![id], |row| {
            Ok(TurnRow {
                id: row.get(0)?,
                role: row.get(1)?,
                content: row.get(2)?,
                dimension: row.get(3)?,
                confidence: row.get(4)?,
                created_at: row.get(5)?,
            })
        })
        .map_err(|error| format!("查询会话消息失败：{error}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取会话消息失败：{error}"))?;
    session.turns.append(&mut turns);
    Ok(Some(session))
}

#[tauri::command]
pub fn learning_session_create(
    state: State<'_, crate::AppState>,
    input: SessionCreateInput,
) -> Result<SessionRow, String> {
    if !valid_enum(&input.kind, &SESSION_KINDS) {
        return Err("未知的学习会话类型".to_string());
    }
    if input.rubric_version <= 0 || input.prompt_version <= 0 {
        return Err("评分或 prompt 版本非法".to_string());
    }
    if let Some(model) = &input.model {
        if !valid_text(model, 128) {
            return Err("模型标识非法".to_string());
        }
    }
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    if let Some(book_id) = &input.book_id {
        let exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM books WHERE id = ?1",
                params![book_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("检查书籍失败：{error}"))?;
        if exists == 0 {
            return Err("会话指向的书籍不存在".to_string());
        }
    }
    let entity_id = match &input.entity_id {
        Some(entity_id) => {
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM entities WHERE id = ?1",
                    params![entity_id],
                    |row| row.get(0),
                )
                .map_err(|error| format!("检查实体失败：{error}"))?;
            if exists == 0 {
                return Err("会话指向的实体不存在".to_string());
            }
            Some(entity_id.clone())
        }
        None => None,
    };
    let id = new_id();
    let now = crate::now_millis();
    conn.execute(
        "INSERT INTO learning_sessions (id, kind, book_id, entity_id, status, draft,
            rubric_version, prompt_version, model, output_path, coverage_json, created_at,
            updated_at, completed_at)
         VALUES (?1, ?2, ?3, ?4, 'draft', '', ?5, ?6, ?7, NULL, '{}', ?8, ?8, NULL)",
        params![
            id,
            input.kind,
            input.book_id,
            entity_id,
            input.rubric_version,
            input.prompt_version,
            input.model,
            now
        ],
    )
    .map_err(|error| format!("创建学习会话失败：{error}"))?;
    load_session(&conn, &id)?.ok_or_else(|| "会话创建后读取失败".to_string())
}

#[tauri::command]
pub fn learning_session_get(
    state: State<'_, crate::AppState>,
    session_id: String,
) -> Result<Option<SessionRow>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    load_session(&conn, &session_id)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionUpdateInput {
    pub session_id: String,
    pub status: Option<String>,
    pub draft: Option<String>,
    pub model: Option<String>,
    pub output_path: Option<String>,
    pub coverage: Option<Value>,
}

#[tauri::command]
pub fn learning_session_update(
    state: State<'_, crate::AppState>,
    input: SessionUpdateInput,
) -> Result<SessionRow, String> {
    if let Some(status) = &input.status {
        if !valid_enum(status, &SESSION_STATUSES) {
            return Err("未知的会话状态".to_string());
        }
    }
    if let Some(draft) = &input.draft {
        if draft.chars().count() > 200_000 {
            return Err("讲述稿过长".to_string());
        }
    }
    if let Some(path) = &input.output_path {
        if path.chars().count() > 1024 || path.contains("..") {
            return Err("报告路径非法".to_string());
        }
    }
    let coverage = input
        .coverage
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|error| format!("序列化覆盖度失败：{error}"))?;

    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let current =
        load_session(&conn, &input.session_id)?.ok_or_else(|| "学习会话不存在".to_string())?;
    if current.status == "completed" && input.status.as_deref() != Some("completed") {
        return Err("已完成会话不可再编辑".to_string());
    }
    let next_status = input.status.clone().unwrap_or(current.status.clone());
    let next_draft = input.draft.clone().unwrap_or(current.draft.clone());
    if next_status == "completed" && next_draft.trim().is_empty() {
        return Err("讲述稿为空不能完成".to_string());
    }
    let now = crate::now_millis();
    let completed_at = if next_status == "completed" {
        current.completed_at.or(Some(now))
    } else {
        current.completed_at
    };
    conn.execute(
        "UPDATE learning_sessions SET
            status = ?2,
            draft = ?3,
            model = COALESCE(?4, model),
            output_path = COALESCE(?5, output_path),
            coverage_json = COALESCE(?6, coverage_json),
            updated_at = ?7,
            completed_at = ?8
         WHERE id = ?1",
        params![
            input.session_id,
            next_status,
            next_draft,
            input.model,
            input.output_path,
            coverage,
            now,
            completed_at
        ],
    )
    .map_err(|error| format!("更新学习会话失败：{error}"))?;
    load_session(&conn, &input.session_id)?.ok_or_else(|| "会话更新后读取失败".to_string())
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnInput {
    pub session_id: String,
    pub role: String,
    pub content: String,
    pub dimension: Option<String>,
    pub confidence: Option<f64>,
}

#[tauri::command]
pub fn learning_turn_append(
    state: State<'_, crate::AppState>,
    input: TurnInput,
) -> Result<TurnRow, String> {
    if !valid_enum(&input.role, &["user", "assistant"]) {
        return Err("未知的消息角色".to_string());
    }
    if !valid_text(&input.content, 200_000) {
        return Err("消息内容为空或过长".to_string());
    }
    if let Some(dimension) = &input.dimension {
        if !valid_enum(
            dimension,
            &[
                "definition",
                "mechanism",
                "boundary",
                "counterexample",
                "connection",
            ],
        ) {
            return Err("未知的讲述维度".to_string());
        }
    }
    if let Some(confidence) = input.confidence {
        if !confidence.is_finite() || !(0.0..=1.0).contains(&confidence) {
            return Err("评分置信度必须在 0–1".to_string());
        }
    }
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let now = crate::now_millis();
    let id = new_id();
    let affected = conn
        .execute(
            "INSERT INTO learning_turns (id, session_id, role, content, dimension, confidence,
                created_at)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
             WHERE EXISTS (SELECT 1 FROM learning_sessions WHERE id = ?2 AND status != 'completed')",
            params![
                id,
                input.session_id,
                input.role,
                input.content,
                input.dimension,
                input.confidence,
                now
            ],
        )
        .map_err(|error| format!("写入会话消息失败：{error}"))?;
    if affected == 0 {
        return Err("学习会话不存在或已完成".to_string());
    }
    conn.execute(
        "UPDATE learning_sessions SET updated_at = ?2 WHERE id = ?1",
        params![input.session_id, now],
    )
    .map_err(|error| format!("更新会话时间失败：{error}"))?;
    Ok(TurnRow {
        id,
        role: input.role,
        content: input.content,
        dimension: input.dimension,
        confidence: input.confidence,
        created_at: now,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterCheckRow {
    pub id: String,
    pub book_id: String,
    pub chapter_id: String,
    pub attempt_id: Option<String>,
    pub status: String,
    pub created_at: i64,
    pub shown_at: Option<i64>,
    pub skipped_at: Option<i64>,
    pub completed_at: Option<i64>,
}

#[tauri::command]
pub fn learning_chapter_check_get(
    state: State<'_, crate::AppState>,
    book_id: String,
    chapter_id: String,
) -> Result<Option<ChapterCheckRow>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    conn.query_row(
        "SELECT id, book_id, chapter_id, attempt_id, status, created_at, shown_at,
            skipped_at, completed_at
         FROM chapter_checks WHERE book_id = ?1 AND chapter_id = ?2",
        params![book_id, chapter_id],
        |row| {
            Ok(ChapterCheckRow {
                id: row.get(0)?,
                book_id: row.get(1)?,
                chapter_id: row.get(2)?,
                attempt_id: row.get(3)?,
                status: row.get(4)?,
                created_at: row.get(5)?,
                shown_at: row.get(6)?,
                skipped_at: row.get(7)?,
                completed_at: row.get(8)?,
            })
        },
    )
    .optional()
    .map_err(|error| format!("读取章末关卡失败：{error}"))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterCheckInput {
    pub book_id: String,
    pub chapter_id: String,
    pub attempt_id: Option<String>,
    pub status: String,
}

#[tauri::command]
pub fn learning_chapter_check_set(
    state: State<'_, crate::AppState>,
    input: ChapterCheckInput,
) -> Result<ChapterCheckRow, String> {
    if !valid_enum(&input.status, &CHECK_STATUSES) {
        return Err("未知的章末关卡状态".to_string());
    }
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let now = crate::now_millis();
    let id: String = match conn
        .query_row(
            "SELECT id FROM chapter_checks WHERE book_id = ?1 AND chapter_id = ?2",
            params![input.book_id, input.chapter_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("读取章末关卡失败：{error}"))?
    {
        Some(existing) => existing,
        None => {
            let chapter_exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM chapters WHERE id = ?1 AND book_id = ?2",
                    params![input.chapter_id, input.book_id],
                    |row| row.get(0),
                )
                .map_err(|error| format!("检查章节失败：{error}"))?;
            if chapter_exists == 0 {
                return Err("章末关卡指向的章节不存在".to_string());
            }
            let id = new_id();
            conn.execute(
                "INSERT INTO chapter_checks (id, book_id, chapter_id, status, created_at)
                 VALUES (?1, ?2, ?3, 'pending', ?4)",
                params![id, input.book_id, input.chapter_id, now],
            )
            .map_err(|error| format!("创建章末关卡失败：{error}"))?;
            id
        }
    };
    let shown_at = matches!(input.status.as_str(), "shown" | "completed").then_some(now);
    let skipped_at = (input.status == "skipped").then_some(now);
    let completed_at = (input.status == "completed").then_some(now);
    conn.execute(
        "UPDATE chapter_checks SET
            status = ?2,
            attempt_id = COALESCE(?3, attempt_id),
            shown_at = COALESCE(?4, shown_at),
            skipped_at = COALESCE(?5, skipped_at),
            completed_at = COALESCE(?6, completed_at)
         WHERE id = ?1",
        params![
            id,
            input.status,
            input.attempt_id,
            shown_at,
            skipped_at,
            completed_at
        ],
    )
    .map_err(|error| format!("更新章末关卡失败：{error}"))?;
    learning_chapter_check_get_inner(&conn, &id)
}

fn learning_chapter_check_get_inner(
    conn: &Connection,
    id: &str,
) -> Result<ChapterCheckRow, String> {
    conn.query_row(
        "SELECT id, book_id, chapter_id, attempt_id, status, created_at, shown_at,
            skipped_at, completed_at
         FROM chapter_checks WHERE id = ?1",
        params![id],
        |row| {
            Ok(ChapterCheckRow {
                id: row.get(0)?,
                book_id: row.get(1)?,
                chapter_id: row.get(2)?,
                attempt_id: row.get(3)?,
                status: row.get(4)?,
                created_at: row.get(5)?,
                shown_at: row.get(6)?,
                skipped_at: row.get(7)?,
                completed_at: row.get(8)?,
            })
        },
    )
    .map_err(|error| format!("读取章末关卡失败：{error}"))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportInput {
    pub book_id: String,
    pub kind: String,
    pub path: String,
    pub stats: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportRow {
    pub id: String,
    pub book_id: String,
    pub kind: String,
    pub path: String,
    pub version: i64,
    pub stats: Value,
    pub created_at: i64,
}

#[tauri::command]
pub fn learning_report_save(
    state: State<'_, crate::AppState>,
    input: ReportInput,
) -> Result<ReportRow, String> {
    if !valid_enum(&input.kind, &REPORT_KINDS) {
        return Err("未知的报告类型".to_string());
    }
    if !valid_text(&input.path, 1024) || input.path.contains("..") {
        return Err("报告路径非法".to_string());
    }
    if !input.stats.is_object() {
        return Err("报告统计必须是对象".to_string());
    }
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let book_exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM books WHERE id = ?1",
            params![input.book_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("检查书籍失败：{error}"))?;
    if book_exists == 0 {
        return Err("报告指向的书籍不存在".to_string());
    }
    // 同名报告不覆盖：版本号由数据库递增，写盘由调用方负责。
    let version: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) + 1 FROM learning_reports
             WHERE book_id = ?1 AND kind = ?2",
            params![input.book_id, input.kind],
            |row| row.get(0),
        )
        .map_err(|error| format!("读取报告版本失败：{error}"))?;
    let id = new_id();
    let now = crate::now_millis();
    let stats = serde_json::to_string(&input.stats)
        .map_err(|error| format!("序列化报告统计失败：{error}"))?;
    conn.execute(
        "INSERT INTO learning_reports (id, book_id, kind, path, version, stats_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            id,
            input.book_id,
            input.kind,
            input.path,
            version,
            stats,
            now
        ],
    )
    .map_err(|error| format!("写入学习报告失败：{error}"))?;
    Ok(ReportRow {
        id,
        book_id: input.book_id,
        kind: input.kind,
        path: input.path,
        version,
        stats: input.stats,
        created_at: now,
    })
}

fn write_output(
    root: &std::path::Path,
    relative_path: &str,
    content: &str,
) -> Result<String, String> {
    if content.len() > 2 * 1024 * 1024 {
        return Err("学习产物不能超过 2 MB".to_string());
    }
    let trimmed = relative_path.trim().replace('\\', "/");
    if trimmed.is_empty() || trimmed.starts_with('/') || trimmed.contains('\0') {
        return Err("产物路径非法".to_string());
    }
    let segments: Vec<&str> = trimmed.split('/').collect();
    if segments
        .iter()
        .any(|segment| segment.is_empty() || *segment == "." || *segment == "..")
    {
        return Err("产物路径非法".to_string());
    }
    if !matches!(segments.first(), Some(&"feynman") | Some(&"reports")) {
        return Err("产物只能写入 output/feynman 或 output/reports".to_string());
    }
    let mut target = root.join(&trimmed);
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|error| format!("创建产物目录失败：{error}"))?;
    }
    if target.exists() {
        let parent_rel = target
            .parent()
            .and_then(|parent| parent.strip_prefix(root).ok())
            .map(|dir| dir.to_path_buf())
            .unwrap_or_default();
        let stem = target
            .file_stem()
            .and_then(|value| value.to_str())
            .unwrap_or("report")
            .to_string();
        let extension = target
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or("md")
            .to_string();
        let mut found = false;
        for version in 2..1000 {
            let candidate = root.join(parent_rel.join(format!("{stem}-{version}.{extension}")));
            if !candidate.exists() {
                target = candidate;
                found = true;
                break;
            }
        }
        if !found {
            return Err("同名产物版本过多".to_string());
        }
    }
    std::fs::write(&target, content).map_err(|error| format!("写入学习产物失败：{error}"))?;
    let relative = target
        .strip_prefix(root)
        .map_err(|_| "产物路径越界".to_string())?
        .to_string_lossy()
        .replace('\\', "/");
    Ok(format!("output/{relative}"))
}

/**
 * 学习产物写盘：限定在数据目录 output/ 下，同名文件自动加版本后缀，不覆盖历史。
 * 返回实际相对路径，调用方把它写进 learning_reports。
 */
#[tauri::command]
pub fn learning_output_write(
    state: State<'_, crate::AppState>,
    relative_path: String,
    content: String,
) -> Result<String, String> {
    write_output(&state.data_dir.join("output"), &relative_path, &content)
}

#[tauri::command]
pub fn learning_report_list(
    state: State<'_, crate::AppState>,
    book_id: String,
) -> Result<Vec<ReportRow>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let mut statement = conn
        .prepare(
            "SELECT id, book_id, kind, path, version, stats_json, created_at
             FROM learning_reports WHERE book_id = ?1 ORDER BY created_at DESC, version DESC",
        )
        .map_err(|error| format!("准备报告查询失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], |row| {
            Ok(ReportRow {
                id: row.get(0)?,
                book_id: row.get(1)?,
                kind: row.get(2)?,
                path: row.get(3)?,
                version: row.get(4)?,
                stats: parse_json_column(row.get::<_, Option<String>>(5)?)
                    .unwrap_or_else(|| serde_json::json!({})),
                created_at: row.get(6)?,
            })
        })
        .map_err(|error| format!("查询学习报告失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取学习报告失败：{error}"))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphEntityRow {
    pub id: String,
    pub name: String,
    pub entity_type: String,
    pub book_id: Option<String>,
    pub mastery: Option<f64>,
    pub state: String,
    pub confidence: f64,
    pub source_cfi: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphRelationRow {
    pub id: String,
    pub from: String,
    pub to: String,
    pub kind: String,
    pub weight: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphBookRow {
    pub id: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphDataRow {
    pub books: Vec<GraphBookRow>,
    pub entities: Vec<GraphEntityRow>,
    pub relations: Vec<GraphRelationRow>,
    pub truncated: bool,
}

/** 图谱一次性取回实体、关系与掌握度；邻域与降级在 TS 纯函数里算。 */
/// 编译期关系与记录关系合并：记录边此前只存在记录 JSON 里，图谱读不到。
/// 记录侧只取每章最新版本、且记录可用的章。
fn graph_relation_rows(
    conn: &Connection,
    book_id: Option<&str>,
) -> Result<Vec<GraphRelationRow>, String> {
    let mut statement = conn
        .prepare(
            "SELECT r.id, r.src_entity_id, r.dst_entity_id, r.type, r.weight
             FROM relations r
             WHERE (?1 IS NULL OR (
                    EXISTS (SELECT 1 FROM entity_sources s
                             WHERE s.entity_id = r.src_entity_id AND s.book_id = ?1)
                AND EXISTS (SELECT 1 FROM entity_sources s2
                             WHERE s2.entity_id = r.dst_entity_id AND s2.book_id = ?1)))
             UNION ALL
             SELECT crr.record_id || ':rel:' || crr.src_entity_id || ':' || crr.type
                    || ':' || crr.dst_entity_id,
                    crr.src_entity_id, crr.dst_entity_id, crr.type, crr.weight
             FROM chapter_record_relations crr
             JOIN chapter_records rec ON rec.id = crr.record_id
             WHERE (?1 IS NULL OR crr.book_id = ?1)
               AND rec.status IN ('complete','partial')
               AND rec.record_version = (
                    SELECT MAX(rv.record_version) FROM chapter_records rv
                    WHERE rv.chapter_id = rec.chapter_id)
             ORDER BY weight DESC
             LIMIT 20000",
        )
        .map_err(|error| format!("准备图谱关系查询失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], |row| {
            Ok(GraphRelationRow {
                id: row.get(0)?,
                from: row.get(1)?,
                to: row.get(2)?,
                kind: row.get(3)?,
                weight: row.get(4)?,
            })
        })
        .map_err(|error| format!("查询图谱关系失败：{error}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取图谱关系失败：{error}"));
    rows
}

/// 同一 (src,dst,type) 编译期与记录边只留一条，权重取大；端点不可见的一律丢。
fn dedupe_graph_relations(
    rows: Vec<GraphRelationRow>,
    visible: &std::collections::HashSet<String>,
) -> Vec<GraphRelationRow> {
    let mut relations: Vec<GraphRelationRow> = Vec::new();
    let mut seen: std::collections::HashMap<(String, String, String), usize> =
        std::collections::HashMap::new();
    for relation in rows {
        if !visible.contains(&relation.from) || !visible.contains(&relation.to) {
            continue;
        }
        let key = (
            relation.from.clone(),
            relation.to.clone(),
            relation.kind.clone(),
        );
        match seen.get(&key) {
            Some(index) => {
                if relation.weight > relations[*index].weight {
                    relations[*index].weight = relation.weight;
                }
            }
            None => {
                seen.insert(key, relations.len());
                relations.push(relation);
            }
        }
    }
    relations
}

#[tauri::command]
pub fn learning_graph_data(
    state: State<'_, crate::AppState>,
    book_id: Option<String>,
    max_nodes: Option<i64>,
) -> Result<GraphDataRow, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let max_nodes = max_nodes.unwrap_or(500).clamp(1, 5000);

    let mut books = Vec::new();
    let mut book_statement = conn
        .prepare("SELECT id, title FROM books WHERE ?1 IS NULL OR id = ?1 ORDER BY title LIMIT 50")
        .map_err(|error| format!("准备书籍查询失败：{error}"))?;
    let book_rows = book_statement
        .query_map(params![book_id], |row| {
            Ok(GraphBookRow {
                id: row.get(0)?,
                title: row.get(1)?,
            })
        })
        .map_err(|error| format!("查询书籍失败：{error}"))?;
    for row in book_rows {
        books.push(row.map_err(|error| format!("读取书籍失败：{error}"))?);
    }

    let mut entity_statement = conn
        .prepare(
            "SELECT e.id, e.canonical_name, e.type,
                (SELECT s.book_id FROM entity_sources s
                  WHERE s.entity_id = e.id ORDER BY s.book_id LIMIT 1),
                m.value, COALESCE(m.state, 'untested'), COALESCE(m.confidence, 0),
                (SELECT s.first_cfi FROM entity_sources s
                  WHERE s.entity_id = e.id AND s.first_cfi IS NOT NULL
                    AND (?1 IS NULL OR s.book_id = ?1)
                  ORDER BY s.book_id LIMIT 1)
             FROM entities e
             LEFT JOIN mastery m ON m.entity_id = e.id
             WHERE ?1 IS NULL OR EXISTS (
                SELECT 1 FROM entity_sources s WHERE s.entity_id = e.id AND s.book_id = ?1)
             ORDER BY COALESCE(m.value, -1) DESC, e.canonical_name ASC
             LIMIT ?2",
        )
        .map_err(|error| format!("准备图谱实体查询失败：{error}"))?;
    let entity_rows = entity_statement
        .query_map(params![book_id, max_nodes + 1], |row| {
            Ok(GraphEntityRow {
                id: row.get(0)?,
                name: row.get(1)?,
                entity_type: row.get(2)?,
                book_id: row.get(3)?,
                mastery: row.get(4)?,
                state: row.get(5)?,
                confidence: row.get(6)?,
                source_cfi: row.get(7)?,
            })
        })
        .map_err(|error| format!("查询图谱实体失败：{error}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取图谱实体失败：{error}"))?;
    let truncated = entity_rows.len() as i64 > max_nodes;
    let entities: Vec<GraphEntityRow> = entity_rows.into_iter().take(max_nodes as usize).collect();

    let relation_rows = graph_relation_rows(&conn, book_id.as_deref())?;
    let visible: std::collections::HashSet<String> =
        entities.iter().map(|entity| entity.id.clone()).collect();
    let relations = dedupe_graph_relations(relation_rows, &visible);

    Ok(GraphDataRow {
        books,
        entities,
        relations,
        truncated,
    })
}

// ---------------------------------------------------------------------------
// 学习统计：只读聚合，口径固定为「掌握概念 / 30 天留存 / 变弱清单」
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeakConceptRow {
    pub entity_id: String,
    pub name: String,
    pub value: Option<f64>,
    pub state: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LearningStatsRow {
    pub book_id: String,
    pub total: i64,
    pub mastered: i64,
    pub learning: i64,
    pub weak: i64,
    pub untested: i64,
    pub due: i64,
    pub reviewed: i64,
    pub retention: Option<f64>,
    pub weak_items: Vec<WeakConceptRow>,
}

const RETENTION_WINDOW_MS: i64 = 30 * 86_400_000;

#[tauri::command]
pub fn learning_stats(
    state: State<'_, crate::AppState>,
    book_id: Option<String>,
) -> Result<LearningStatsRow, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    stats_locked(&conn, book_id.as_deref())
}

fn stats_locked(conn: &Connection, book_id: Option<&str>) -> Result<LearningStatsRow, String> {
    if let Some(id) = book_id {
        if !valid_text(id, 128) {
            return Err("书籍 id 非法".to_string());
        }
    }
    let mut statement = conn
        .prepare(
            "SELECT COALESCE(m.state, 'untested') AS state, COUNT(*)
             FROM entities e
             LEFT JOIN mastery m ON m.entity_id = e.id
             WHERE e.merged_into IS NULL
               AND (?1 IS NULL OR EXISTS (SELECT 1 FROM entity_sources s
                            WHERE s.entity_id = e.id AND s.book_id = ?1))
             GROUP BY state",
        )
        .map_err(|error| format!("准备学习统计失败：{error}"))?;
    let counts = statement
        .query_map(params![book_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(|error| format!("查询学习统计失败：{error}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取学习统计失败：{error}"))?;
    let mut total = 0;
    let (mut mastered, mut learning, mut weak, mut untested) = (0, 0, 0, 0);
    for (state, count) in counts {
        total += count;
        match state.as_str() {
            "mastered" | "solid" => mastered += count,
            "learning" => learning += count,
            "weak" => weak += count,
            _ => untested += count,
        }
    }

    let now = crate::now_millis();
    let due: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM review_items
             WHERE (?1 IS NULL OR book_id = ?1)
               AND deleted_at IS NULL AND paused = 0 AND due_at <= ?2",
            params![book_id, now],
            |row| row.get(0),
        )
        .map_err(|error| format!("查询到期复习失败：{error}"))?;

    let (reviewed, remembered): (i64, i64) = conn
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(CASE WHEN l.rating != 'forgot' THEN 1 ELSE 0 END), 0)
             FROM review_logs l
             JOIN review_items r ON r.id = l.item_id
             WHERE (?1 IS NULL OR r.book_id = ?1) AND l.reviewed_at >= ?2",
            params![book_id, now - RETENTION_WINDOW_MS],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| format!("查询复习留存失败：{error}"))?;

    let mut statement = conn
        .prepare(
            "SELECT e.id, e.canonical_name, m.value, m.state
             FROM mastery m
             JOIN entities e ON e.id = m.entity_id
             WHERE m.state = 'weak' AND e.merged_into IS NULL
               AND (?1 IS NULL OR EXISTS (SELECT 1 FROM entity_sources s
                            WHERE s.entity_id = e.id AND s.book_id = ?1))
             ORDER BY COALESCE(m.value, 0) ASC, e.canonical_name ASC
             LIMIT 10",
        )
        .map_err(|error| format!("准备变弱清单失败：{error}"))?;
    let weak_items = statement
        .query_map(params![book_id], |row| {
            Ok(WeakConceptRow {
                entity_id: row.get(0)?,
                name: row.get(1)?,
                value: row.get(2)?,
                state: row.get(3)?,
            })
        })
        .map_err(|error| format!("查询变弱清单失败：{error}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取变弱清单失败：{error}"))?;

    Ok(LearningStatsRow {
        book_id: book_id.unwrap_or_default().to_string(),
        total,
        mastered,
        learning,
        weak,
        untested,
        due,
        reviewed,
        retention: if reviewed > 0 {
            Some(remembered as f64 / reviewed as f64)
        } else {
            None
        },
        weak_items,
    })
}

// ---------------------------------------------------------------------------
// 待复习/待检验汇总、出题质量报告与学习数据导出
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookAttentionRow {
    pub book_id: String,
    pub title: String,
    pub due: i64,
    pub pending_checks: i64,
    pub first_pending_chapter_id: Option<String>,
}

/** 书库角标与学习页待检验入口共用一份聚合；口径与 learning_stats 一致。 */
#[tauri::command]
pub fn learning_attention_summary(
    state: State<'_, crate::AppState>,
    book_id: Option<String>,
) -> Result<Vec<BookAttentionRow>, String> {
    if let Some(id) = book_id.as_deref() {
        if !valid_text(id, 128) {
            return Err("书籍 id 非法".to_string());
        }
    }
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    attention_summary_locked(&conn, book_id.as_deref(), crate::now_millis())
}

fn attention_summary_locked(
    conn: &Connection,
    book_id: Option<&str>,
    now: i64,
) -> Result<Vec<BookAttentionRow>, String> {
    let mut statement = conn
        .prepare(
            "SELECT b.id, b.title,
                (SELECT COUNT(*) FROM review_items r
                 WHERE r.book_id = b.id AND r.deleted_at IS NULL AND r.paused = 0
                   AND r.due_at <= ?1) AS due,
                (SELECT COUNT(*) FROM chapter_checks c
                 WHERE c.book_id = b.id AND c.status = 'pending') AS pending_checks,
                (SELECT c.chapter_id FROM chapter_checks c
                 WHERE c.book_id = b.id AND c.status = 'pending'
                 ORDER BY c.created_at ASC LIMIT 1) AS first_pending_chapter_id
             FROM books b
             WHERE (?2 IS NULL OR b.id = ?2)
             ORDER BY COALESCE(b.last_opened_at, b.created_at) DESC",
        )
        .map_err(|error| format!("准备学习提醒汇总失败：{error}"))?;
    let rows = statement
        .query_map(params![now, book_id], |row| {
            Ok(BookAttentionRow {
                book_id: row.get(0)?,
                title: row.get(1)?,
                due: row.get(2)?,
                pending_checks: row.get(3)?,
                first_pending_chapter_id: row.get(4)?,
            })
        })
        .map_err(|error| format!("查询学习提醒汇总失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取学习提醒汇总失败：{error}"))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizQualityRow {
    pub total: i64,
    pub approved: i64,
    pub retired: i64,
    pub sourceless: i64,
    pub avg_sources: f64,
    pub accepted: i64,
    pub discarded: i64,
    pub discard_rate: Option<f64>,
    pub answered: i64,
    pub low_confidence: i64,
    pub low_confidence_rate: Option<f64>,
}

#[tauri::command]
pub fn learning_quiz_quality(
    state: State<'_, crate::AppState>,
    book_id: Option<String>,
) -> Result<QuizQualityRow, String> {
    if let Some(id) = book_id.as_deref() {
        if !valid_text(id, 128) {
            return Err("书籍 id 非法".to_string());
        }
    }
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    quiz_quality_locked(&conn, book_id.as_deref())
}

fn quiz_quality_locked(conn: &Connection, book_id: Option<&str>) -> Result<QuizQualityRow, String> {
    let (total, approved, retired, sourceless): (i64, i64, i64, i64) = conn
        .query_row(
            "SELECT COUNT(*),
                COALESCE(SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN status = 'retired' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN source_cfis_json IN ('', '[]') THEN 1 ELSE 0 END), 0)
             FROM quiz_questions
             WHERE (?1 IS NULL OR book_id = ?1)",
            params![book_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .map_err(|error| format!("查询题目质量失败：{error}"))?;

    let mut statement = conn
        .prepare(
            "SELECT source_cfis_json FROM quiz_questions
             WHERE (?1 IS NULL OR book_id = ?1)",
        )
        .map_err(|error| format!("准备来源统计失败：{error}"))?;
    let source_rows = statement
        .query_map(params![book_id], |row| row.get::<_, String>(0))
        .map_err(|error| format!("查询来源统计失败：{error}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取来源统计失败：{error}"))?;
    let total_sources: usize = source_rows
        .iter()
        .filter_map(|raw| serde_json::from_str::<Vec<String>>(raw).ok())
        .map(|items| items.len())
        .sum();
    let avg_sources = if source_rows.is_empty() {
        0.0
    } else {
        total_sources as f64 / source_rows.len() as f64
    };

    let (accepted, discarded): (i64, i64) = conn
        .query_row(
            "SELECT COALESCE(SUM(accepted), 0), COALESCE(SUM(discarded), 0)
             FROM quiz_generation_runs
             WHERE (?1 IS NULL OR book_id = ?1)",
            params![book_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| format!("查询出题质量失败：{error}"))?;

    let (answered, low_confidence): (i64, i64) = conn
        .query_row(
            "SELECT COUNT(*),
                COALESCE(SUM(CASE WHEN a.confidence IS NOT NULL AND a.confidence < ?2
                    THEN 1 ELSE 0 END), 0)
             FROM quiz_answers a
             JOIN quiz_questions q ON q.id = a.question_id
             WHERE (?1 IS NULL OR q.book_id = ?1)",
            params![book_id, LOW_CONFIDENCE],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| format!("查询评分置信度失败：{error}"))?;

    let generated = accepted + discarded;
    Ok(QuizQualityRow {
        total,
        approved,
        retired,
        sourceless,
        avg_sources,
        accepted,
        discarded,
        discard_rate: (generated > 0).then(|| discarded as f64 / generated as f64),
        answered,
        low_confidence,
        low_confidence_rate: (answered > 0).then(|| low_confidence as f64 / answered as f64),
    })
}

const LEARNING_EXPORT_TABLES: [&str; 14] = [
    "mastery",
    "mastery_evidence",
    "review_items",
    "review_logs",
    "quiz_sets",
    "quiz_questions",
    "quiz_attempts",
    "quiz_answers",
    "quiz_generation_runs",
    "learning_sessions",
    "learning_turns",
    "chapter_checks",
    "learning_reports",
    "tool_audit",
];

fn export_table(conn: &Connection, table: &str) -> Result<Value, String> {
    let mut info = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|error| format!("准备导出表结构失败：{error}"))?;
    let columns = info
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|error| format!("查询导出表结构失败：{error}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取导出表结构失败：{error}"))?;
    drop(info);
    let mut statement = conn
        .prepare(&format!("SELECT * FROM {table}"))
        .map_err(|error| format!("准备导出表失败：{error}"))?;
    let mut rows = statement
        .query([])
        .map_err(|error| format!("查询导出表失败：{error}"))?;
    let mut output = Vec::new();
    while let Some(row) = rows
        .next()
        .map_err(|error| format!("读取导出行失败：{error}"))?
    {
        let mut item = serde_json::Map::new();
        for (index, column) in columns.iter().enumerate() {
            let value = match row
                .get_ref(index)
                .map_err(|error| format!("读取导出列失败：{error}"))?
            {
                rusqlite::types::ValueRef::Null => Value::Null,
                rusqlite::types::ValueRef::Integer(value) => Value::from(value),
                rusqlite::types::ValueRef::Real(value) => Value::from(value),
                rusqlite::types::ValueRef::Text(value) => {
                    Value::from(String::from_utf8_lossy(value).to_string())
                }
                rusqlite::types::ValueRef::Blob(value) => Value::from(
                    value
                        .iter()
                        .map(|byte| format!("{byte:02x}"))
                        .collect::<String>(),
                ),
            };
            item.insert(column.clone(), value);
        }
        output.push(Value::Object(item));
    }
    Ok(Value::Array(output))
}

/** 学习数据导出接口：只读全量转 JSON，文件落盘与界面留给后续期。 */
#[tauri::command]
pub fn learning_export(state: State<'_, crate::AppState>) -> Result<Value, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    let mut tables = serde_json::Map::new();
    for table in LEARNING_EXPORT_TABLES {
        tables.insert(table.to_string(), export_table(&conn, table)?);
    }
    Ok(serde_json::json!({
        "schemaVersion": crate::db::SCHEMA_VERSION,
        "exportedAt": crate::now_millis(),
        "tables": Value::Object(tables),
    }))
}

// ---------------------------------------------------------------------------
// 助手写工具：入队/建卡与审计同事务落库，撤销按 undo_json 反演
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolAuditRow {
    pub id: String,
    pub tool_id: String,
    pub source_type: String,
    pub source_id: String,
    pub args_json: String,
    pub result_json: String,
    pub undo_json: Option<String>,
    pub created_at: i64,
    pub undone_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewEnqueueResult {
    pub item_id: String,
    pub entity_id: String,
    pub due_at: i64,
    pub already_active: bool,
    #[serde(default)]
    pub audit_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConceptCardCreateResult {
    pub card_id: String,
    pub entity_id: String,
    pub version: i64,
    #[serde(default)]
    pub audit_id: String,
}

fn entity_in_book(conn: &Connection, book_id: &str, entity_id: &str) -> Result<(), String> {
    if !valid_text(book_id, 128) || !valid_text(entity_id, 128) {
        return Err("书籍或概念 id 非法".to_string());
    }
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM entity_sources s
                JOIN entities e ON e.id = s.entity_id
                WHERE s.entity_id = ?1 AND s.book_id = ?2 AND e.merged_into IS NULL
             )",
            params![entity_id, book_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("读取概念归属失败：{error}"))?;
    if !exists {
        return Err("该概念不在当前书中".to_string());
    }
    Ok(())
}

fn audit_source(source_id: &str) -> &str {
    if valid_text(source_id, 128) {
        source_id
    } else {
        "assistant"
    }
}

/// 幂等键按来源作用域唯一；空 id 视为没有幂等要求。
fn call_id(tool_call_id: Option<&str>) -> Option<&str> {
    tool_call_id.map(str::trim).filter(|id| !id.is_empty())
}

/// 终态重放：done 返回上次结果；running/failed 返回可行动错误，不重放。
pub(crate) fn replay_done(
    conn: &Connection,
    source_id: &str,
    tool_call_id: Option<&str>,
    label: &str,
) -> Result<Option<(String, String)>, String> {
    let Some(id) = call_id(tool_call_id) else {
        return Ok(None);
    };
    let existing: Option<(String, String, String)> = conn
        .query_row(
            "SELECT id, status, result_json FROM tool_audit
             WHERE source_id = ?1 AND tool_call_id = ?2
             LIMIT 1",
            params![audit_source(source_id), id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|error| format!("读取工具审计失败：{error}"))?;
    let Some((audit_id, status, result_json)) = existing else {
        return Ok(None);
    };
    match status.as_str() {
        "done" => Ok(Some((audit_id, result_json))),
        "running" => Err(format!(
            "{label} 上一次执行未完成（应用可能中断），请在内容里确认结果后重试"
        )),
        _ => Err(format!(
            "{label} 上一次执行失败，未重复执行；请先确认当前状态再重试"
        )),
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn insert_audit_full(
    conn: &Connection,
    tool_id: &str,
    source_id: &str,
    tool_call_id: Option<&str>,
    args: &Value,
    result: Option<&Value>,
    undo: Option<&Value>,
    status: &str,
    now: i64,
) -> Result<String, String> {
    let id = new_id();
    conn.execute(
        "INSERT INTO tool_audit (id, tool_id, source_type, source_id, args_json,
            result_json, undo_json, created_at, undone_at, tool_call_id, status)
         VALUES (?1, ?2, 'assistant', ?3, ?4, ?5, ?6, ?7, NULL, ?8, ?9)",
        params![
            id,
            tool_id,
            audit_source(source_id),
            args.to_string(),
            result
                .map(Value::to_string)
                .unwrap_or_else(|| "{}".to_string()),
            undo.map(Value::to_string),
            now,
            call_id(tool_call_id),
            status
        ],
    )
    .map_err(|error| format!("写入工具审计失败：{error}"))?;
    Ok(id)
}

pub(crate) fn finish_audit(
    conn: &Connection,
    audit_id: &str,
    result: &Value,
    undo: &Value,
) -> Result<(), String> {
    conn.execute(
        "UPDATE tool_audit SET status = 'done', result_json = ?2, undo_json = ?3
         WHERE id = ?1",
        params![audit_id, result.to_string(), undo.to_string()],
    )
    .map_err(|error| format!("更新工具审计失败：{error}"))?;
    Ok(())
}

pub(crate) fn fail_audit(conn: &Connection, audit_id: &str, reason: &str) -> Result<(), String> {
    let result = serde_json::json!({ "error": reason });
    conn.execute(
        "UPDATE tool_audit SET status = 'failed', result_json = ?2 WHERE id = ?1",
        params![audit_id, result.to_string()],
    )
    .map_err(|error| format!("更新工具审计失败：{error}"))?;
    Ok(())
}

/// 启动时把上次退出遗留的 running 审计标成 failed；保留记录供解释。
pub(crate) fn fail_stale_running_audits(conn: &Connection, stale_ms: i64) -> Result<usize, String> {
    let cutoff = crate::now_millis() - stale_ms.max(0);
    let result = serde_json::json!({ "error": "应用退出时仍在执行，结果未知" });
    conn.execute(
        "UPDATE tool_audit SET status = 'failed', result_json = ?2
         WHERE status = 'running' AND created_at < ?1",
        params![cutoff, result.to_string()],
    )
    .map_err(|error| format!("清理未完成工具审计失败：{error}"))
}

/// 助手「加入复习」：显式入队，仍受低置信不调度约束；已有卡片提前到当前时刻。
#[tauri::command]
pub fn learning_review_enqueue(
    state: State<'_, crate::AppState>,
    book_id: String,
    entity_id: String,
    session_id: Option<String>,
    tool_call_id: Option<String>,
) -> Result<ReviewEnqueueResult, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    enqueue_review_locked(
        &conn,
        &book_id,
        &entity_id,
        session_id.as_deref(),
        tool_call_id.as_deref(),
    )
}

fn enqueue_review_locked(
    conn: &Connection,
    book_id: &str,
    entity_id: &str,
    session_id: Option<&str>,
    tool_call_id: Option<&str>,
) -> Result<ReviewEnqueueResult, String> {
    let source = session_id.unwrap_or("assistant");
    if let Some((audit_id, result_json)) = replay_done(conn, source, tool_call_id, "加入复习")?
    {
        let mut result: ReviewEnqueueResult = serde_json::from_str(&result_json)
            .map_err(|error| format!("解析上次入队结果失败：{error}"))?;
        result.audit_id = audit_id;
        return Ok(result);
    }
    let now = crate::now_millis();
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启入队事务失败：{error}"))?;
    entity_in_book(&tx, book_id, entity_id)?;
    if !review_scheduling_allowed(&tx, entity_id)? {
        return Err("掌握度证据不足（置信度低于 0.4），先做一次检验再加入复习".to_string());
    }

    let existing: Option<(String, i64, i64, Option<i64>)> = tx
        .query_row(
            "SELECT id, due_at, paused, deleted_at FROM review_items WHERE entity_id = ?1",
            params![entity_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| format!("读取复习项失败：{error}"))?;

    let (item_id, due_at, already_active, undo) = match existing {
        None => {
            let item_id = new_id();
            tx.execute(
                "INSERT INTO review_items (id, entity_id, book_id, state, due_at,
                    interval_days, ease, reps, lapses, fsrs_json, params_version, paused,
                    updated_at, deleted_at)
                 VALUES (?1, ?2, ?3, 'new', ?4, 1, 0, 0, 0, '{}', 1, 0, ?4, NULL)",
                params![item_id, entity_id, book_id, now],
            )
            .map_err(|error| format!("创建复习项失败：{error}"))?;
            (
                item_id.clone(),
                now,
                false,
                serde_json::json!({
                    "kind": "review_item",
                    "itemId": item_id,
                    "previousDueAt": Value::Null,
                    "previousPaused": false,
                    "previousDeletedAt": Value::Null,
                }),
            )
        }
        Some((item_id, previous_due, paused, deleted_at)) => {
            let due_at = previous_due.min(now);
            tx.execute(
                "UPDATE review_items SET due_at = ?2, paused = 0, deleted_at = NULL,
                    updated_at = ?3 WHERE id = ?1",
                params![item_id, due_at, now],
            )
            .map_err(|error| format!("更新复习项失败：{error}"))?;
            (
                item_id.clone(),
                due_at,
                deleted_at.is_none(),
                serde_json::json!({
                    "kind": "review_item",
                    "itemId": item_id,
                    "previousDueAt": previous_due,
                    "previousPaused": paused != 0,
                    "previousDeletedAt": deleted_at,
                }),
            )
        }
    };

    let args = serde_json::json!({ "bookId": book_id, "entityId": entity_id });
    let result = serde_json::json!({
        "itemId": item_id,
        "entityId": entity_id,
        "dueAt": due_at,
        "alreadyActive": already_active,
    });
    let audit_id = insert_audit_full(
        &tx,
        "add_to_review",
        source,
        tool_call_id,
        &args,
        Some(&result),
        Some(&undo),
        "done",
        now,
    )?;
    tx.commit()
        .map_err(|error| format!("提交入队事务失败：{error}"))?;

    Ok(ReviewEnqueueResult {
        item_id,
        entity_id: entity_id.to_string(),
        due_at,
        already_active,
        audit_id,
    })
}

/// 助手「建概念卡」：必须带可解析来源；新版本落库并记录撤销载荷。
#[tauri::command]
pub fn learning_concept_card_create(
    state: State<'_, crate::AppState>,
    book_id: String,
    entity_id: String,
    definition: String,
    points: Vec<String>,
    source_cfis: Vec<String>,
    session_id: Option<String>,
    tool_call_id: Option<String>,
) -> Result<ConceptCardCreateResult, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    create_concept_card_locked(
        &conn,
        &book_id,
        &entity_id,
        &definition,
        &points,
        &source_cfis,
        session_id.as_deref(),
        tool_call_id.as_deref(),
    )
}

#[allow(clippy::too_many_arguments)]
fn create_concept_card_locked(
    conn: &Connection,
    book_id: &str,
    entity_id: &str,
    definition: &str,
    points: &[String],
    source_cfis: &[String],
    session_id: Option<&str>,
    tool_call_id: Option<&str>,
) -> Result<ConceptCardCreateResult, String> {
    let source = session_id.unwrap_or("assistant");
    if let Some((audit_id, result_json)) = replay_done(conn, source, tool_call_id, "创建概念卡")?
    {
        let mut result: ConceptCardCreateResult = serde_json::from_str(&result_json)
            .map_err(|error| format!("解析上次建卡结果失败：{error}"))?;
        result.audit_id = audit_id;
        return Ok(result);
    }
    let definition = definition.trim();
    if !valid_text(definition, 4000) {
        return Err("概念定义不能为空且不超过 4000 字".to_string());
    }
    if points.len() > 12 || points.iter().any(|point| !valid_text(point, 300)) {
        return Err("概念要点最多 12 条，每条不超过 300 字".to_string());
    }
    let sources: Vec<&str> = source_cfis
        .iter()
        .map(|cfi| cfi.trim())
        .filter(|cfi| !cfi.is_empty())
        .collect();
    if sources.is_empty() || sources.len() > 20 || sources.iter().any(|cfi| !valid_text(cfi, 512)) {
        return Err("概念卡必须带 1–20 条原文来源".to_string());
    }

    let now = crate::now_millis();
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启概念卡事务失败：{error}"))?;
    entity_in_book(&tx, book_id, entity_id)?;

    let previous: Option<(String, i64, String, String)> = tx
        .query_row(
            "SELECT id, version, points_json, source_cfis_json FROM concept_cards
             WHERE entity_id = ?1 AND book_id = ?2
             ORDER BY version DESC LIMIT 1",
            params![entity_id, book_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| format!("读取概念卡失败：{error}"))?;
    let version = previous.as_ref().map(|row| row.1).unwrap_or(0) + 1;
    let card_id = new_id();
    let points_json =
        serde_json::to_string(&points).map_err(|error| format!("序列化概念要点失败：{error}"))?;
    let source_json =
        serde_json::to_string(&sources).map_err(|error| format!("序列化概念来源失败：{error}"))?;
    tx.execute(
        "INSERT INTO concept_cards (id, entity_id, book_id, definition, points_json,
            source_cfis_json, version, stale, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?8)",
        params![
            card_id,
            entity_id,
            book_id,
            definition,
            points_json,
            source_json,
            version,
            now
        ],
    )
    .map_err(|error| format!("写入概念卡失败：{error}"))?;

    let args = serde_json::json!({
        "bookId": book_id,
        "entityId": entity_id,
        "definition": definition,
        "sourceCfis": sources,
    });
    let result = serde_json::json!({
        "cardId": card_id,
        "entityId": entity_id,
        "version": version,
    });
    let undo = serde_json::json!({
        "kind": "concept_card",
        "cardId": card_id,
        "previousVersion": previous.as_ref().map(|row| row.1),
    });
    let audit_id = insert_audit_full(
        &tx,
        "create_concept_card",
        source,
        tool_call_id,
        &args,
        Some(&result),
        Some(&undo),
        "done",
        now,
    )?;
    tx.commit()
        .map_err(|error| format!("提交概念卡事务失败：{error}"))?;

    Ok(ConceptCardCreateResult {
        card_id,
        entity_id: entity_id.to_string(),
        version,
        audit_id,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiUpdateResult {
    pub path: String,
    pub bytes: usize,
    #[serde(default)]
    pub audit_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSaveResult {
    pub annotation_id: String,
    #[serde(default)]
    pub audit_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompileStartResult {
    pub job_id: String,
    pub version: i64,
    #[serde(default)]
    pub audit_id: String,
}

fn validate_wiki_path(path: &str) -> Result<(), String> {
    if !valid_text(path, 256)
        || path.starts_with('/')
        || path.contains("..")
        || path.contains('\\')
        || path.contains('\0')
    {
        return Err("wiki 路径非法".to_string());
    }
    Ok(())
}

/// 助手「改 wiki」：只允许改已存在的页；旧正文进撤销载荷，审计失败时回滚文件。
#[tauri::command]
pub fn learning_wiki_update(
    state: State<'_, crate::AppState>,
    book_id: String,
    path: String,
    content: String,
    session_id: Option<String>,
    tool_call_id: Option<String>,
) -> Result<WikiUpdateResult, String> {
    let root = crate::wiki_fs::book_root(&state.data_dir, &book_id)?;
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    update_wiki_locked(
        &conn,
        &root,
        &book_id,
        &path,
        &content,
        session_id.as_deref(),
        tool_call_id.as_deref(),
    )
}

#[allow(clippy::too_many_arguments)]
fn update_wiki_locked(
    conn: &Connection,
    root: &std::path::Path,
    book_id: &str,
    path: &str,
    content: &str,
    session_id: Option<&str>,
    tool_call_id: Option<&str>,
) -> Result<WikiUpdateResult, String> {
    let source = session_id.unwrap_or("assistant");
    if let Some((audit_id, result_json)) = replay_done(conn, source, tool_call_id, "修改知识页")?
    {
        let mut result: WikiUpdateResult = serde_json::from_str(&result_json)
            .map_err(|error| format!("解析上次改页结果失败：{error}"))?;
        result.audit_id = audit_id;
        return Ok(result);
    }
    validate_wiki_path(path)?;
    if content.chars().count() > 40_000 || content.contains('\0') {
        return Err("wiki 正文不能超过 40000 字".to_string());
    }
    let previous = crate::wiki_fs::read_page(root, path)?
        .ok_or_else(|| "该知识页不存在，不能修改".to_string())?;
    let now = crate::now_millis();
    let args = serde_json::json!({ "bookId": book_id, "path": path });
    // 文件写入有副作用：先落 running，崩溃后能解释残留，也不会被当成可重放。
    let audit_id = insert_audit_full(
        conn,
        "update_wiki",
        source,
        tool_call_id,
        &args,
        None,
        None,
        "running",
        now,
    )?;
    if let Err(error) = crate::wiki_fs::write_page(root, path, content, None, false) {
        let _ = fail_audit(conn, &audit_id, &error);
        return Err(error);
    }
    let result = serde_json::json!({ "path": path, "bytes": content.len() });
    let undo = serde_json::json!({
        "kind": "wiki_page",
        "bookId": book_id,
        "path": path,
        "previous": previous,
    });
    if let Err(error) = finish_audit(conn, &audit_id, &result, &undo) {
        // 审计没落定就把文件改回去，避免“写了但撤不回”。
        let _ = crate::wiki_fs::write_page(root, path, &previous, None, false);
        let _ = fail_audit(conn, &audit_id, &error);
        return Err(error);
    }
    Ok(WikiUpdateResult {
        path: path.to_string(),
        bytes: content.len(),
        audit_id,
    })
}

/// 助手「存笔记」：笔记挂在原文锚点上；撤销删除该条标注。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn learning_note_save(
    state: State<'_, crate::AppState>,
    book_id: String,
    cfi: String,
    quote: String,
    note: String,
    chapter: Option<String>,
    section: Option<i64>,
    fraction: Option<f64>,
    session_id: Option<String>,
    tool_call_id: Option<String>,
) -> Result<NoteSaveResult, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    save_note_locked(
        &conn,
        &book_id,
        &cfi,
        &quote,
        &note,
        chapter.as_deref(),
        section.unwrap_or(0),
        fraction.unwrap_or(0.0),
        session_id.as_deref(),
        tool_call_id.as_deref(),
    )
}

#[allow(clippy::too_many_arguments)]
fn save_note_locked(
    conn: &Connection,
    book_id: &str,
    cfi: &str,
    quote: &str,
    note: &str,
    chapter: Option<&str>,
    section: i64,
    fraction: f64,
    session_id: Option<&str>,
    tool_call_id: Option<&str>,
) -> Result<NoteSaveResult, String> {
    let source = session_id.unwrap_or("assistant");
    if let Some((audit_id, result_json)) = replay_done(conn, source, tool_call_id, "保存笔记")?
    {
        let mut result: NoteSaveResult = serde_json::from_str(&result_json)
            .map_err(|error| format!("解析上次存笔记结果失败：{error}"))?;
        result.audit_id = audit_id;
        return Ok(result);
    }
    if !valid_text(book_id, 128) || !valid_text(cfi, 512) {
        return Err("书籍或原文位置非法".to_string());
    }
    let quote = quote.trim();
    let note = note.trim();
    if !valid_text(quote, 500) {
        return Err("笔记必须带不超过 500 字的原文片段".to_string());
    }
    if !valid_text(note, 4000) {
        return Err("笔记内容不能为空且不超过 4000 字".to_string());
    }
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1)",
            params![book_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("读取书籍失败：{error}"))?;
    if !exists {
        return Err("书籍不存在".to_string());
    }
    let now = crate::now_millis();
    let id = new_id();
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启笔记事务失败：{error}"))?;
    tx.execute(
        "INSERT INTO annotations (id, book_id, cfi, section, fraction, chapter, quote,
            quote_prefix, quote_suffix, kind, style, color, note, anchor, anchor_kind,
            created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, NULL, 'highlight', 'highlight',
            'yellow', ?8, NULL, NULL, ?9, ?9)",
        params![
            id,
            book_id,
            cfi,
            section.max(0),
            fraction.clamp(0.0, 1.0),
            chapter,
            quote,
            note,
            now
        ],
    )
    .map_err(|error| format!("写入笔记失败：{error}"))?;
    let args = serde_json::json!({
        "bookId": book_id,
        "cfi": cfi,
        "quote": quote,
        "note": note,
    });
    let result = serde_json::json!({ "annotationId": id });
    let undo = serde_json::json!({ "kind": "annotation", "annotationId": id });
    let audit_id = insert_audit_full(
        &tx,
        "save_note",
        source,
        tool_call_id,
        &args,
        Some(&result),
        Some(&undo),
        "done",
        now,
    )?;
    tx.commit()
        .map_err(|error| format!("提交笔记事务失败：{error}"))?;
    Ok(NoteSaveResult {
        annotation_id: id,
        audit_id,
    })
}

/// 助手「发起编译」：落一条带审计的队列任务，执行由组合根随后驱动。
#[tauri::command]
pub fn learning_compile_start(
    state: State<'_, crate::AppState>,
    book_id: String,
    chapter_ids: Option<Vec<String>>,
    session_id: Option<String>,
    tool_call_id: Option<String>,
) -> Result<CompileStartResult, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    start_compile_locked(
        &conn,
        &book_id,
        chapter_ids.as_deref(),
        session_id.as_deref(),
        tool_call_id.as_deref(),
    )
}

fn start_compile_locked(
    conn: &Connection,
    book_id: &str,
    chapter_ids: Option<&[String]>,
    session_id: Option<&str>,
    tool_call_id: Option<&str>,
) -> Result<CompileStartResult, String> {
    let source = session_id.unwrap_or("assistant");
    if let Some((audit_id, result_json)) = replay_done(conn, source, tool_call_id, "发起编译")?
    {
        let mut result: CompileStartResult = serde_json::from_str(&result_json)
            .map_err(|error| format!("解析上次编译任务结果失败：{error}"))?;
        result.audit_id = audit_id;
        return Ok(result);
    }
    if !valid_text(book_id, 128) {
        return Err("书籍 id 非法".to_string());
    }
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1)",
            params![book_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("读取书籍失败：{error}"))?;
    if !exists {
        return Err("书籍不存在".to_string());
    }
    let mut scope: Vec<&str> = Vec::new();
    for id in chapter_ids.unwrap_or(&[]) {
        if !valid_text(id, 128) {
            return Err("章节 id 非法".to_string());
        }
        if !scope.contains(&id.as_str()) {
            scope.push(id.as_str());
        }
    }
    if scope.len() > 200 {
        return Err("一次最多编译 200 章".to_string());
    }
    for id in &scope {
        let owned: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM chapters
                 WHERE book_id = ?1 AND id = ?2 AND hidden_flow = 0)",
                params![book_id, id],
                |row| row.get(0),
            )
            .map_err(|error| format!("读取章节失败：{error}"))?;
        if !owned {
            return Err(format!("章节不属于该书或不可编译：{id}"));
        }
    }
    let active: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM compile_jobs
             WHERE book_id = ?1 AND status IN ('queued', 'running', 'paused')",
            params![book_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("读取编译任务失败：{error}"))?;
    if active > 0 {
        return Err("同一本书已有编译任务在运行".to_string());
    }
    let version: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) + 1 FROM compile_jobs WHERE book_id = ?1",
            params![book_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("读取编译版本失败：{error}"))?;
    // 先存章节范围，续编时才能按同一范围恢复。
    let checkpoint = if scope.is_empty() {
        None
    } else {
        Some(serde_json::json!({ "chapterIds": scope }).to_string())
    };
    let now = crate::now_millis();
    let job_id = new_id();
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启编译任务事务失败：{error}"))?;
    tx.execute(
        "INSERT INTO compile_jobs (id, book_id, status, stage, progress, cost_estimate,
            cost_actual, version, checkpoint_json, error, created_at, updated_at)
         VALUES (?1, ?2, 'queued', 'extract', 0, NULL, NULL, ?3, ?4, NULL, ?5, ?5)",
        params![job_id, book_id, version, checkpoint, now],
    )
    .map_err(|error| format!("创建编译任务失败：{error}"))?;
    let args = serde_json::json!({ "bookId": book_id, "chapterIds": scope });
    let result = serde_json::json!({ "jobId": job_id, "version": version });
    let undo = serde_json::json!({ "kind": "compile_job", "jobId": job_id });
    let audit_id = insert_audit_full(
        &tx,
        "start_compile",
        source,
        tool_call_id,
        &args,
        Some(&result),
        Some(&undo),
        "done",
        now,
    )?;
    tx.commit()
        .map_err(|error| format!("提交编译任务事务失败：{error}"))?;
    Ok(CompileStartResult {
        job_id,
        version,
        audit_id,
    })
}

#[tauri::command]
pub fn learning_tool_audit_list(
    state: State<'_, crate::AppState>,
    limit: Option<i64>,
) -> Result<Vec<ToolAuditRow>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    list_tool_audit_locked(&conn, limit)
}

fn list_tool_audit_locked(
    conn: &Connection,
    limit: Option<i64>,
) -> Result<Vec<ToolAuditRow>, String> {
    let limit = limit.unwrap_or(50).clamp(1, 200);
    let mut statement = conn
        .prepare(
            "SELECT id, tool_id, source_type, source_id, args_json, result_json,
                undo_json, created_at, undone_at
             FROM tool_audit ORDER BY created_at DESC LIMIT ?1",
        )
        .map_err(|error| format!("准备审计查询失败：{error}"))?;
    let rows = statement
        .query_map(params![limit], |row| {
            Ok(ToolAuditRow {
                id: row.get(0)?,
                tool_id: row.get(1)?,
                source_type: row.get(2)?,
                source_id: row.get(3)?,
                args_json: row.get(4)?,
                result_json: row.get(5)?,
                undo_json: row.get(6)?,
                created_at: row.get(7)?,
                undone_at: row.get(8)?,
            })
        })
        .map_err(|error| format!("查询审计失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取审计失败：{error}"))
}

/// 撤销一次写操作：按 undo_json 反演，已撤销的记录拒绝重复撤销。
#[tauri::command]
pub fn learning_tool_audit_undo(
    state: State<'_, crate::AppState>,
    audit_id: String,
) -> Result<ToolAuditRow, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    undo_tool_audit_locked(&conn, &state.data_dir, &audit_id)
}

fn undo_tool_audit_locked(
    conn: &Connection,
    data_dir: &std::path::Path,
    audit_id: &str,
) -> Result<ToolAuditRow, String> {
    let now = crate::now_millis();
    let existing = conn
        .query_row(
            "SELECT tool_id, undo_json, undone_at FROM tool_audit WHERE id = ?1",
            params![audit_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<i64>>(2)?,
                ))
            },
        )
        .optional()
        .map_err(|error| format!("读取审计失败：{error}"))?
        .ok_or_else(|| "未找到写操作记录".to_string())?;
    if existing.2.is_some() {
        return Err("该操作已撤销".to_string());
    }
    let undo: Value = existing
        .1
        .as_deref()
        .ok_or_else(|| "该操作没有撤销载荷".to_string())
        .and_then(|raw| serde_json::from_str(raw).map_err(|_| "撤销载荷不是 JSON".to_string()))?;

    // 文件夹导入要搬文件、逐本删书，跨多次事务，不能塞进同一个撤销事务。
    if existing.0 == "project_import_folder" {
        crate::reading_project::undo_project_import(conn, data_dir, &undo)?;
        conn.execute(
            "UPDATE tool_audit SET undone_at = ?2 WHERE id = ?1",
            params![audit_id, now],
        )
        .map_err(|error| format!("标记撤销失败：{error}"))?;
        return read_tool_audit_row(conn, audit_id);
    }

    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启撤销事务失败：{error}"))?;
    match existing.0.as_str() {
        "add_to_review" => {
            let item_id = undo["itemId"]
                .as_str()
                .ok_or_else(|| "撤销载荷缺少复习项".to_string())?;
            match undo["previousDueAt"].as_i64() {
                None => {
                    tx.execute("DELETE FROM review_items WHERE id = ?1", params![item_id])
                        .map_err(|error| format!("撤销复习项失败：{error}"))?;
                }
                Some(previous_due) => {
                    let paused = undo["previousPaused"].as_bool().unwrap_or(false) as i64;
                    let deleted_at = undo["previousDeletedAt"].as_i64();
                    tx.execute(
                        "UPDATE review_items SET due_at = ?2, paused = ?3, deleted_at = ?4,
                            updated_at = ?5 WHERE id = ?1",
                        params![item_id, previous_due, paused, deleted_at, now],
                    )
                    .map_err(|error| format!("撤销复习项失败：{error}"))?;
                }
            }
        }
        "create_concept_card" => {
            let card_id = undo["cardId"]
                .as_str()
                .ok_or_else(|| "撤销载荷缺少概念卡".to_string())?;
            tx.execute("DELETE FROM concept_cards WHERE id = ?1", params![card_id])
                .map_err(|error| format!("撤销概念卡失败：{error}"))?;
        }
        "update_wiki" => {
            let book_id = undo["bookId"]
                .as_str()
                .ok_or_else(|| "撤销载荷缺少书籍".to_string())?;
            let path = undo["path"]
                .as_str()
                .ok_or_else(|| "撤销载荷缺少 wiki 路径".to_string())?;
            let previous = undo["previous"]
                .as_str()
                .ok_or_else(|| "撤销载荷缺少 wiki 旧正文".to_string())?;
            let root = crate::wiki_fs::book_root(data_dir, book_id)?;
            crate::wiki_fs::write_page(&root, path, previous, None, false)?;
        }
        "save_note" => {
            let annotation_id = undo["annotationId"]
                .as_str()
                .ok_or_else(|| "撤销载荷缺少笔记".to_string())?;
            tx.execute(
                "DELETE FROM annotations WHERE id = ?1",
                params![annotation_id],
            )
            .map_err(|error| format!("撤销笔记失败：{error}"))?;
        }
        "start_compile" => {
            let job_id = undo["jobId"]
                .as_str()
                .ok_or_else(|| "撤销载荷缺少编译任务".to_string())?;
            let removed = tx
                .execute(
                    "DELETE FROM compile_jobs WHERE id = ?1 AND status = 'queued'",
                    params![job_id],
                )
                .map_err(|error| format!("撤销编译任务失败：{error}"))?;
            // 已开始执行的任务删行会留下孤儿产出；如实拒绝，不把审计标记成已撤销。
            if removed == 0 {
                return Err("编译已经开始，无法撤销".to_string());
            }
        }
        "project_create" => {
            crate::projects::undo_project_create(&tx, &undo)?;
        }
        "project_update" => {
            crate::projects::undo_project_update(&tx, &undo)?;
        }
        "project_books_set" => {
            crate::projects::undo_project_books(&tx, &undo)?;
        }
        other => return Err(format!("该操作不支持撤销：{other}")),
    }
    tx.execute(
        "UPDATE tool_audit SET undone_at = ?2 WHERE id = ?1",
        params![audit_id, now],
    )
    .map_err(|error| format!("标记撤销失败：{error}"))?;
    tx.commit()
        .map_err(|error| format!("提交撤销事务失败：{error}"))?;

    read_tool_audit_row(conn, audit_id)
}

fn read_tool_audit_row(conn: &Connection, audit_id: &str) -> Result<ToolAuditRow, String> {
    conn.query_row(
        "SELECT id, tool_id, source_type, source_id, args_json, result_json,
            undo_json, created_at, undone_at
         FROM tool_audit WHERE id = ?1",
        params![audit_id],
        |row| {
            Ok(ToolAuditRow {
                id: row.get(0)?,
                tool_id: row.get(1)?,
                source_type: row.get(2)?,
                source_id: row.get(3)?,
                args_json: row.get(4)?,
                result_json: row.get(5)?,
                undo_json: row.get(6)?,
                created_at: row.get(7)?,
                undone_at: row.get(8)?,
            })
        },
    )
    .map_err(|error| format!("读取审计失败：{error}"))
}

/**
 * 复测（LQ-7）：错题建/重置复测项，状态机与每日上限，stale 降级。
 * 复测只写自己的表与证据，从不改 review_items 的 due_at 与 FSRS 参数。
 */
fn enqueue_retest_locked(
    conn: &Connection,
    entity_id: &str,
    book_id: Option<&str>,
    question_id: Option<&str>,
    attempt_id: Option<&str>,
    now: i64,
) -> Result<String, String> {
    let due_at = now + RETEST_INTERVAL_MS;
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM retest_items
             WHERE entity_id = ?1 AND status = 'open'
               AND ((book_id IS NULL AND ?2 IS NULL) OR book_id = ?2)
             ORDER BY created_at DESC LIMIT 1",
            params![entity_id, book_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("读取复测项失败：{error}"))?;
    if let Some(id) = existing {
        // 幂等：同实体同书已有 open 项时只重置 streak/due，不新增行。
        conn.execute(
            "UPDATE retest_items SET streak = 0, due_at = ?2, stale = 0,
                source_question_id = COALESCE(?3, source_question_id),
                source_attempt_id = COALESCE(?4, source_attempt_id),
                updated_at = ?5
             WHERE id = ?1",
            params![id, due_at, question_id, attempt_id, now],
        )
        .map_err(|error| format!("重置复测项失败：{error}"))?;
        return Ok(id);
    }
    let id = new_id();
    conn.execute(
        "INSERT INTO retest_items (id, entity_id, book_id, source_question_id,
            source_attempt_id, due_at, streak, status, stale, last_answered_at,
            created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 'open', 0, NULL, ?7, ?7)",
        params![id, entity_id, book_id, question_id, attempt_id, due_at, now],
    )
    .map_err(|error| format!("创建复测项失败：{error}"))?;
    Ok(id)
}

/** 到期超过 7 天仍 open 的置 stale，退出复测队列；用户再作答会清除。 */
fn scan_stale_retests_locked(conn: &Connection, now: i64) -> Result<usize, String> {
    conn.execute(
        "UPDATE retest_items SET stale = 1, updated_at = ?1
         WHERE status = 'open' AND stale = 0 AND due_at <= ?2",
        params![now, now - RETEST_STALE_MS],
    )
    .map_err(|error| format!("扫描过期复测失败：{error}"))
}

/// 每日上限按「当天已作答的复测数」计，只展示的不算。
fn retest_answered_today_locked(conn: &Connection, now: i64) -> Result<i64, String> {
    let day_start = now.div_euclid(86_400_000) * 86_400_000;
    conn.query_row(
        "SELECT COUNT(*) FROM retest_items
         WHERE last_answered_at IS NOT NULL AND last_answered_at >= ?1",
        params![day_start],
        |row| row.get(0),
    )
    .map_err(|error| format!("统计今日复测失败：{error}"))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetestQuestionRow {
    pub id: String,
    pub r#type: String,
    pub stem: String,
    pub options: Option<Value>,
    pub answer_index: Option<i64>,
    pub explanation: Option<String>,
    pub source_cfis: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetestItemRow {
    pub id: String,
    pub entity_id: String,
    pub name: String,
    pub book_id: Option<String>,
    pub source_question_id: Option<String>,
    /// 优先给同考点变式题；没有变式时退回原题；都不可用时为 None。
    pub question: Option<RetestQuestionRow>,
    pub due_at: i64,
    pub streak: i64,
    pub status: String,
    pub stale: bool,
    pub last_answered_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetestListResult {
    pub items: Vec<RetestItemRow>,
    /// 被 stale 过滤掉的条数，用于界面标注而不是静默消失。
    pub stale_excluded: i64,
    pub answered_today: i64,
    pub daily_cap: i64,
}

fn map_retest_question(row: &rusqlite::Row<'_>) -> rusqlite::Result<RetestQuestionRow> {
    let options: Option<String> = row.get(3)?;
    let answer: Option<String> = row.get(4)?;
    let sources: Option<String> = row.get(6)?;
    Ok(RetestQuestionRow {
        id: row.get(0)?,
        r#type: row.get(1)?,
        stem: row.get(2)?,
        options: parse_json_column(options),
        answer_index: parse_json_column(answer)
            .and_then(|value| value.get("answerIndex").and_then(Value::as_i64)),
        explanation: row.get(5)?,
        source_cfis: parse_json_column(sources)
            .and_then(|value| {
                value.as_array().map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
            })
            .unwrap_or_default(),
    })
}

fn retest_question_locked(
    conn: &Connection,
    source_question_id: Option<&str>,
) -> Result<Option<RetestQuestionRow>, String> {
    let source_id = match source_question_id {
        Some(value) if valid_text(value, 128) => value,
        _ => return Ok(None),
    };
    let columns = "id, type, stem, options_json, answer_json, explanation, source_cfis_json";
    let variant: Option<RetestQuestionRow> = conn
        .query_row(
            &format!(
                "SELECT {columns} FROM quiz_questions
                 WHERE variant_of = ?1 AND status = 'approved'
                 ORDER BY created_at DESC, id DESC LIMIT 1"
            ),
            params![source_id],
            map_retest_question,
        )
        .optional()
        .map_err(|error| format!("读取变式题失败：{error}"))?;
    if variant.is_some() {
        return Ok(variant);
    }
    conn.query_row(
        &format!("SELECT {columns} FROM quiz_questions WHERE id = ?1 AND status = 'approved'"),
        params![source_id],
        map_retest_question,
    )
    .optional()
    .map_err(|error| format!("读取复测原题失败：{error}"))
}

fn retest_due_locked(
    conn: &Connection,
    book_id: Option<&str>,
    limit: i64,
    now: i64,
) -> Result<RetestListResult, String> {
    scan_stale_retests_locked(conn, now)?;
    let stale_excluded: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM retest_items
             WHERE status = 'open' AND stale = 1 AND (?1 IS NULL OR book_id = ?1)",
            params![book_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("统计过期复测失败：{error}"))?;
    let answered_today = retest_answered_today_locked(conn, now)?;
    let remaining = (RETEST_DAILY_CAP - answered_today).max(0);
    let take = limit.clamp(1, RETEST_DAILY_CAP).min(remaining);
    let mut rows: Vec<(
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        i64,
        i64,
        i64,
        Option<i64>,
    )> = Vec::new();
    if take > 0 {
        let mut statement = conn
            .prepare(
                "SELECT t.id, t.entity_id, e.canonical_name, t.book_id, t.source_question_id,
                    t.due_at, t.streak, t.stale, t.last_answered_at
                 FROM retest_items t
                 JOIN entities e ON e.id = t.entity_id
                 WHERE t.status = 'open' AND t.stale = 0 AND t.due_at <= ?3
                   AND (?1 IS NULL OR t.book_id = ?1)
                   AND NOT EXISTS (
                     SELECT 1 FROM review_items r
                     WHERE r.entity_id = t.entity_id AND r.paused = 1
                   )
                 ORDER BY t.due_at ASC, t.created_at ASC
                 LIMIT ?2",
            )
            .map_err(|error| format!("准备复测查询失败：{error}"))?;
        rows = statement
            .query_map(params![book_id, take, now], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                ))
            })
            .map_err(|error| format!("查询复测队列失败：{error}"))?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("读取复测队列失败：{error}"))?;
    }
    let mut items = Vec::with_capacity(rows.len());
    for row in rows.drain(..) {
        let question = retest_question_locked(conn, row.4.as_deref())?;
        items.push(RetestItemRow {
            id: row.0,
            entity_id: row.1,
            name: row.2,
            book_id: row.3,
            source_question_id: row.4,
            question,
            due_at: row.5,
            streak: row.6,
            status: "open".to_string(),
            stale: row.7 != 0,
            last_answered_at: row.8,
        });
    }
    Ok(RetestListResult {
        items,
        stale_excluded,
        answered_today,
        daily_cap: RETEST_DAILY_CAP,
    })
}

#[tauri::command]
pub fn learning_retest_due_list(
    state: State<'_, crate::AppState>,
    book_id: Option<String>,
    limit: Option<i64>,
) -> Result<RetestListResult, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    retest_due_locked(
        &conn,
        book_id.as_deref(),
        limit.unwrap_or(RETEST_DAILY_CAP),
        crate::now_millis(),
    )
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetestApplyInput {
    pub item_id: String,
    pub correct: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetestApplyResult {
    pub item_id: String,
    pub status: String,
    pub streak: i64,
    pub due_at: i64,
    pub closed: bool,
    pub mastery: Option<MasteryRow>,
}

fn retest_apply_locked(
    conn: &Connection,
    input: &RetestApplyInput,
    now: i64,
) -> Result<RetestApplyResult, String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启复测事务失败：{error}"))?;
    let row: Option<(
        String,
        Option<String>,
        String,
        i64,
        Option<String>,
        Option<String>,
    )> = tx
        .query_row(
            "SELECT entity_id, book_id, status, streak, source_question_id, source_attempt_id
             FROM retest_items WHERE id = ?1",
            params![input.item_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .optional()
        .map_err(|error| format!("读取复测项失败：{error}"))?;
    let (entity_id, book_id, status, streak, source_question_id, source_attempt_id) =
        row.ok_or_else(|| "复测项不存在".to_string())?;
    if status != "open" {
        return Err("这次复测已关闭".to_string());
    }
    let next_streak = if input.correct { streak + 1 } else { 0 };
    let closed = input.correct && next_streak >= RETEST_CLOSE_STREAK;
    let next_status = if closed { "closed" } else { "open" };
    let due_at = now + RETEST_INTERVAL_MS;
    tx.execute(
        "UPDATE retest_items SET streak = ?2, status = ?3, due_at = ?4, stale = 0,
            last_answered_at = ?5, updated_at = ?5
         WHERE id = ?1",
        params![input.item_id, next_streak, next_status, due_at, now],
    )
    .map_err(|error| format!("更新复测项失败：{error}"))?;

    // 复测作答照常写证据（source_type = variant_retest），只写证据不改 FSRS 卡。
    let source_cfi = retest_question_locked(&tx, source_question_id.as_deref())?
        .and_then(|question| question.source_cfis.first().cloned());
    let evidence = EvidenceInput {
        id: None,
        entity_id,
        book_id,
        kind: if input.correct {
            "choice_correct".to_string()
        } else {
            "choice_incorrect".to_string()
        },
        polarity: None,
        confidence: 1.0,
        source_type: "variant_retest".to_string(),
        source_id: format!("retest:{}:{}", input.item_id, now),
        source_cfi,
        idempotency_key: Some(format!("retest:{}:{}", input.item_id, now)),
        note: source_attempt_id,
        created_at: Some(now),
    };
    let mastery = insert_evidence_locked(&tx, &evidence, now)?.mastery;
    tx.commit()
        .map_err(|error| format!("提交复测事务失败：{error}"))?;
    Ok(RetestApplyResult {
        item_id: input.item_id.clone(),
        status: next_status.to_string(),
        streak: next_streak,
        due_at,
        closed,
        mastery: Some(mastery),
    })
}

#[tauri::command]
pub fn learning_retest_apply(
    state: State<'_, crate::AppState>,
    input: RetestApplyInput,
) -> Result<RetestApplyResult, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    retest_apply_locked(&conn, &input, crate::now_millis())
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttributionSetInput {
    pub answer_id: String,
    pub attribution: String,
    #[serde(default)]
    pub attribution_note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttributionSetResult {
    pub answer_id: String,
    pub attribution: String,
    pub retest_id: Option<String>,
}

fn set_attribution_locked(
    conn: &Connection,
    input: &AttributionSetInput,
    now: i64,
) -> Result<AttributionSetResult, String> {
    if !valid_text(&input.answer_id, 256) {
        return Err("作答 id 非法".to_string());
    }
    let attribution = normalize_attribution(&input.attribution)?;
    let note = attribution_note(input.attribution_note.as_deref())?;
    let row: Option<(Option<i64>, Option<f64>, Option<String>, String, String)> = conn
        .query_row(
            "SELECT a.correct, a.score, q.entity_id, q.book_id, q.id
             FROM quiz_answers a JOIN quiz_questions q ON q.id = a.question_id
             WHERE a.id = ?1",
            params![input.answer_id],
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
        .optional()
        .map_err(|error| format!("读取作答失败：{error}"))?;
    let (correct, score, entity_id, book_id, question_id) =
        row.ok_or_else(|| "作答记录不存在".to_string())?;
    let wrong = answer_is_wrong(correct.map(|value| value != 0), score);
    if !wrong && attribution != "guessed" {
        return Err("答对的题目不记错因；只有「猜的」可以标记".to_string());
    }
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启错因事务失败：{error}"))?;
    tx.execute(
        "UPDATE quiz_answers SET attribution = ?2, attribution_note = ?3 WHERE id = ?1",
        params![input.answer_id, attribution, note],
    )
    .map_err(|error| format!("写入错因失败：{error}"))?;
    let retest_id = if wrong {
        match entity_id.as_deref() {
            Some(entity_id) => Some(enqueue_retest_locked(
                &tx,
                entity_id,
                Some(book_id.as_str()),
                Some(question_id.as_str()),
                None,
                now,
            )?),
            None => None,
        }
    } else {
        None
    };
    tx.commit()
        .map_err(|error| format!("提交错因事务失败：{error}"))?;
    Ok(AttributionSetResult {
        answer_id: input.answer_id.clone(),
        attribution,
        retest_id,
    })
}

#[tauri::command]
pub fn learning_answer_attribution_set(
    state: State<'_, crate::AppState>,
    input: AttributionSetInput,
) -> Result<AttributionSetResult, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    set_attribution_locked(&conn, &input, crate::now_millis())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizWrongRow {
    pub answer_id: String,
    pub question_id: String,
    pub entity_id: Option<String>,
    pub book_id: String,
    pub stem: String,
    pub answered_at: i64,
    pub attribution: Option<String>,
    pub attribution_note: Option<String>,
    pub retest_id: Option<String>,
}

const WRONG_QUIZ_ANSWERS: &str = "FROM quiz_answers a JOIN quiz_questions q ON q.id = a.question_id
    WHERE (a.correct = 0 OR (a.correct IS NULL AND a.score IS NOT NULL AND a.score < 1))";

const MATCHING_OPEN_RETEST: &str = "FROM retest_items t
    WHERE t.status = 'open' AND t.entity_id = q.entity_id
      AND ((t.book_id IS NULL AND q.book_id IS NULL) OR t.book_id = q.book_id)";

fn quiz_wrong_list_locked(
    conn: &Connection,
    book_id: Option<&str>,
    limit: i64,
) -> Result<Vec<QuizWrongRow>, String> {
    let mut statement = conn
        .prepare(&format!(
            "SELECT a.id, a.question_id, q.entity_id, q.book_id, q.stem, a.created_at,
                a.attribution, a.attribution_note,
                (SELECT t.id {MATCHING_OPEN_RETEST} ORDER BY t.created_at DESC LIMIT 1)
             {WRONG_QUIZ_ANSWERS}
               AND (?1 IS NULL OR q.book_id = ?1)
             ORDER BY a.created_at DESC, a.id DESC
             LIMIT ?2"
        ))
        .map_err(|error| format!("准备错题查询失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id, limit.clamp(1, 50)], |row| {
            Ok(QuizWrongRow {
                answer_id: row.get(0)?,
                question_id: row.get(1)?,
                entity_id: row.get(2)?,
                book_id: row.get(3)?,
                stem: row.get(4)?,
                answered_at: row.get(5)?,
                attribution: row.get(6)?,
                attribution_note: row.get(7)?,
                retest_id: row.get(8)?,
            })
        })
        .map_err(|error| format!("查询错题失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取错题失败：{error}"))
}

#[tauri::command]
pub fn learning_quiz_wrong_list(
    state: State<'_, crate::AppState>,
    book_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<QuizWrongRow>, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    quiz_wrong_list_locked(&conn, book_id.as_deref(), limit.unwrap_or(10))
}

fn quiz_wrong_pending_count_locked(conn: &Connection) -> Result<i64, String> {
    conn.query_row(
        &format!(
            "SELECT COUNT(*) {WRONG_QUIZ_ANSWERS}
             AND NOT EXISTS (SELECT 1 {MATCHING_OPEN_RETEST})"
        ),
        [],
        |row| row.get(0),
    )
    .map_err(|error| format!("统计待处理错题失败：{error}"))
}

#[tauri::command]
pub fn learning_quiz_wrong_pending_count(state: State<'_, crate::AppState>) -> Result<i64, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    quiz_wrong_pending_count_locked(&conn)
}

/**
 * 校准（LQ-9）：预测值分三桶统计实际正确率。
 * 每桶少于 5 条只报 insufficient，不算正确率，也不下高估/低估结论。
 */
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalibrationBucketRow {
    pub bucket: String,
    pub predicted: f64,
    pub samples: i64,
    pub correct: i64,
    pub accuracy: Option<f64>,
    pub sufficient: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalibrationResult {
    pub buckets: Vec<CalibrationBucketRow>,
    pub samples: i64,
    pub insufficient: bool,
    pub overconfident: i64,
    pub underconfident: i64,
    pub accurate: i64,
}

fn confidence_bucket_index(value: f64) -> usize {
    if value >= 0.8 {
        0
    } else if value >= 0.45 {
        1
    } else {
        2
    }
}

fn calibration_verdict(predicted: f64, correct: bool) -> u8 {
    if predicted >= 0.8 && !correct {
        0 // 高估
    } else if predicted <= 0.35 && correct {
        1 // 低估
    } else {
        2 // 基本准
    }
}

fn calibration_locked(
    conn: &Connection,
    book_id: Option<&str>,
) -> Result<CalibrationResult, String> {
    let mut samples: Vec<(f64, bool)> = Vec::new();
    {
        let mut statement = conn
            .prepare(
                "SELECT a.predicted_confidence, a.correct, a.score
                 FROM quiz_answers a JOIN quiz_questions q ON q.id = a.question_id
                 WHERE a.predicted_confidence IS NOT NULL
                   AND (?1 IS NULL OR q.book_id = ?1)",
            )
            .map_err(|error| format!("准备校准查询失败：{error}"))?;
        let rows = statement
            .query_map(params![book_id], |row| {
                Ok((
                    row.get::<_, f64>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, Option<f64>>(2)?,
                ))
            })
            .map_err(|error| format!("查询校准样本失败：{error}"))?;
        for row in rows {
            let (predicted, correct, score) =
                row.map_err(|error| format!("读取校准样本失败：{error}"))?;
            let ok = match correct {
                Some(value) => value != 0,
                None => score.unwrap_or(0.0) >= 0.6,
            };
            samples.push((predicted, ok));
        }
    }
    {
        // 复习预测：hazy 既不算对也不算错，不参与正确率。
        let mut statement = conn
            .prepare(
                "SELECT l.predicted_confidence, l.rating
                 FROM review_logs l JOIN review_items r ON r.id = l.item_id
                 WHERE l.predicted_confidence IS NOT NULL AND l.rating != 'hazy'
                   AND (?1 IS NULL OR r.book_id = ?1)",
            )
            .map_err(|error| format!("准备复习校准查询失败：{error}"))?;
        let rows = statement
            .query_map(params![book_id], |row| {
                Ok((row.get::<_, f64>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| format!("查询复习校准样本失败：{error}"))?;
        for row in rows {
            let (predicted, rating) =
                row.map_err(|error| format!("读取复习校准样本失败：{error}"))?;
            samples.push((predicted, rating == "remembered"));
        }
    }

    let mut counts = [[0i64; 2]; 3];
    let mut bias = [0i64; 3];
    for (predicted, correct) in &samples {
        let index = confidence_bucket_index(*predicted);
        counts[index][1] += 1;
        if *correct {
            counts[index][0] += 1;
        }
        bias[calibration_verdict(*predicted, *correct) as usize] += 1;
    }
    let names = ["0.9", "0.6", "0.3"];
    let predicted_values = [0.9, 0.6, 0.3];
    let buckets = (0..3)
        .map(|index| {
            let total = counts[index][1];
            let correct = counts[index][0];
            CalibrationBucketRow {
                bucket: names[index].to_string(),
                predicted: predicted_values[index],
                samples: total,
                correct,
                accuracy: if total >= CALIBRATION_MIN_SAMPLES {
                    Some(correct as f64 / total as f64)
                } else {
                    None
                },
                sufficient: total >= CALIBRATION_MIN_SAMPLES,
            }
        })
        .collect::<Vec<_>>();
    let total: i64 = buckets.iter().map(|row| row.samples).sum();
    Ok(CalibrationResult {
        buckets,
        samples: total,
        insufficient: total < CALIBRATION_MIN_SAMPLES,
        overconfident: bias[0],
        underconfident: bias[1],
        accurate: bias[2],
    })
}

#[tauri::command]
pub fn learning_calibration_get(
    state: State<'_, crate::AppState>,
    book_id: Option<String>,
) -> Result<CalibrationResult, String> {
    let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
    calibration_locked(&conn, book_id.as_deref())
}

fn new_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let counter = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{}-{}-{}", crate::now_millis(), std::process::id(), counter)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        db::migrate(&conn).unwrap();
        conn
    }

    fn seed_book_entity(conn: &Connection) -> (&'static str, &'static str) {
        conn.execute(
            "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
             VALUES ('b1', '书', 'epub', 'h1', 'a.epub', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO entities (id, canonical_name, type, created_at, updated_at)
             VALUES ('e1', '概念', 'concept', 0, 0)",
            [],
        )
        .unwrap();
        ("b1", "e1")
    }

    fn evidence(
        kind: &str,
        polarity: Option<i64>,
        confidence: f64,
        created_at: i64,
    ) -> EvidenceInput {
        EvidenceInput {
            id: None,
            entity_id: "e1".into(),
            book_id: Some("b1".into()),
            kind: kind.into(),
            polarity,
            confidence,
            source_type: "test".into(),
            source_id: format!("src-{kind}-{created_at}"),
            source_cfi: Some("epubcfi(/6/2)".into()),
            idempotency_key: Some(format!("key-{kind}-{created_at}")),
            note: None,
            created_at: Some(created_at),
        }
    }

    fn seed_graph_fixture(conn: &Connection) {
        conn.execute(
            "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
             VALUES ('b1', '书', 'epub', 'h1', 'a.epub', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO chapters (id, book_id, idx, extract_version, created_at)
             VALUES ('c1', 'b1', 1, 1, 0), ('c2', 'b1', 2, 1, 0)",
            [],
        )
        .unwrap();
        for (id, name) in [("e1", "检索增强"), ("e2", "召回率"), ("e3", "倒排索引")] {
            conn.execute(
                "INSERT INTO entities (id, canonical_name, type, created_at, updated_at)
                 VALUES (?1, ?2, 'concept', 0, 0)",
                params![id, name],
            )
            .unwrap();
        }
    }

    fn seed_graph_record(
        conn: &Connection,
        chapter_id: &str,
        version: i64,
        status: &str,
        edges: &[(&str, &str, f64)],
    ) {
        let relations = edges
            .iter()
            .map(
                |(src, dst, weight)| crate::chapter_record::RecordRelationLink {
                    src_entity_id: (*src).into(),
                    dst_entity_id: (*dst).into(),
                    kind: "包含".into(),
                    weight: *weight,
                    origin: Some("authored".into()),
                    provenance_cfis: vec!["cfi-a".into()],
                },
            )
            .collect();
        crate::chapter_record::upsert_chapter_record(
            conn,
            &crate::chapter_record::NewChapterRecord {
                id: format!("{chapter_id}@{version}"),
                book_id: "b1".into(),
                chapter_id: chapter_id.into(),
                record_version: version,
                schema_version: crate::chapter_record::RECORD_SCHEMA_VERSION,
                status: status.into(),
                source_hash: "src".into(),
                extract_version: "l1".into(),
                prompt_version: "kp1/sr1/vr1".into(),
                model: None,
                thesis: Some("论点".into()),
                thesis_cfi: None,
                structure: serde_json::json!([]),
                key_points: serde_json::json!([]),
                concepts: serde_json::json!([]),
                layers: serde_json::json!({}),
                coverage: serde_json::json!({}),
                content_hash: "hash".into(),
                compiled_at: 0,
                entities: vec![],
                relations,
            },
        )
        .unwrap();
    }

    #[test]
    fn graph_reads_latest_record_relations_only() {
        let conn = memory_db();
        seed_graph_fixture(&conn);
        seed_graph_record(&conn, "c1", 1, "partial", &[("e1", "e2", 1.0)]);
        seed_graph_record(&conn, "c1", 2, "partial", &[("e2", "e3", 1.0)]);
        seed_graph_record(&conn, "c2", 1, "skipped", &[("e1", "e3", 1.0)]);

        let rows = graph_relation_rows(&conn, Some("b1")).unwrap();
        let pairs: Vec<(String, String)> = rows.into_iter().map(|row| (row.from, row.to)).collect();
        assert_eq!(pairs, vec![("e2".to_string(), "e3".to_string())]);

        assert!(graph_relation_rows(&conn, Some("b2")).unwrap().is_empty());
    }

    #[test]
    fn graph_dedupes_shared_edges_and_keeps_max_weight() {
        let conn = memory_db();
        seed_graph_fixture(&conn);
        let rows = vec![
            GraphRelationRow {
                id: "compiled".into(),
                from: "e1".into(),
                to: "e2".into(),
                kind: "包含".into(),
                weight: 0.5,
            },
            GraphRelationRow {
                id: "record".into(),
                from: "e1".into(),
                to: "e2".into(),
                kind: "包含".into(),
                weight: 0.9,
            },
            GraphRelationRow {
                id: "hidden".into(),
                from: "e1".into(),
                to: "e9".into(),
                kind: "包含".into(),
                weight: 1.0,
            },
        ];
        let visible: std::collections::HashSet<String> = ["e1", "e2", "e3"]
            .iter()
            .map(|id| (*id).to_string())
            .collect();
        let merged = dedupe_graph_relations(rows, &visible);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].id, "compiled", "先到的边保留，只抬权重");
        assert_eq!(merged[0].weight, 0.9);
    }

    #[test]
    fn mastery_is_untested_without_evidence() {
        let conn = memory_db();
        seed_book_entity(&conn);
        let row = recompute_mastery(&conn, "e1", 1_000).unwrap();
        assert_eq!(row.state, "untested");
        assert_eq!(row.value, None);
        assert!(row.low_confidence);
        let stored: i64 = conn
            .query_row("SELECT COUNT(*) FROM mastery", [], |row| row.get(0))
            .unwrap();
        assert_eq!(stored, 0);
    }

    #[test]
    fn mastery_formula_matches_ts_fixture() {
        // 与 packages/learning/src/mastery/model.test.ts 的固定序列对齐。
        let conn = memory_db();
        seed_book_entity(&conn);
        let now = 1_700_000_000_000i64;
        insert_evidence_locked(&conn, &evidence("choice_correct", None, 1.0, now), now).unwrap();
        let row = recompute_mastery(&conn, "e1", now).unwrap();
        assert_eq!(row.evidence_count, 1);
        // net=1, value=50+50*tanh(1/3)=66.08；confidence=1-exp(-1/4)=0.2212
        assert!((row.value.unwrap() - 66.08).abs() < 0.01, "{:?}", row.value);
        assert!((row.confidence - 0.2212).abs() < 0.001);
        assert_eq!(row.state, "learning");
        assert!(row.low_confidence);
    }

    #[test]
    fn evidence_is_idempotent_and_validates_source() {
        let conn = memory_db();
        seed_book_entity(&conn);
        let now = 1_700_000_000_000i64;
        let first = insert_evidence_locked(&conn, &evidence("choice_correct", None, 1.0, now), now)
            .unwrap();
        assert!(!first.duplicate);
        let second =
            insert_evidence_locked(&conn, &evidence("choice_correct", None, 1.0, now), now)
                .unwrap();
        assert!(second.duplicate);
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM mastery_evidence", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 1);

        let mut missing = evidence("feynman", Some(1), 0.9, now);
        missing.source_id = "  ".into();
        assert!(insert_evidence_locked(&conn, &missing, now).is_err());
        let mut future = evidence("feynman", Some(1), 0.9, now);
        future.created_at = Some(now + 120_000);
        assert!(insert_evidence_locked(&conn, &future, now).is_err());
    }

    #[test]
    fn decay_lowers_old_positive_evidence() {
        let conn = memory_db();
        seed_book_entity(&conn);
        let now = 1_700_000_000_000i64;
        let long_ago = now - 90 * 86_400_000;
        insert_evidence_locked(&conn, &evidence("feynman", Some(1), 1.0, long_ago), now).unwrap();
        let row = recompute_mastery(&conn, "e1", now).unwrap();
        // 90 天后强度衰减为 1/4，净值 0.625。
        assert!(row.value.unwrap() < 61.0, "{:?}", row.value);
        assert!(row.value.unwrap() > 55.0);
    }

    #[test]
    fn output_writer_stays_inside_output_and_versions_instead_of_overwriting() {
        let root = std::env::temp_dir().join(format!(
            "glossa-output-{}-{}",
            std::process::id(),
            crate::now_millis()
        ));
        std::fs::create_dir_all(&root).unwrap();

        let first = write_output(&root, "feynman/2026-11-06-概念.md", "第一版").unwrap();
        assert_eq!(first, "output/feynman/2026-11-06-概念.md");
        let second = write_output(&root, "feynman/2026-11-06-概念.md", "第二版").unwrap();
        assert_eq!(second, "output/feynman/2026-11-06-概念-2.md");
        assert_eq!(
            std::fs::read_to_string(root.join("feynman/2026-11-06-概念.md")).unwrap(),
            "第一版"
        );
        assert_eq!(
            std::fs::read_to_string(root.join("feynman/2026-11-06-概念-2.md")).unwrap(),
            "第二版"
        );

        for bad in [
            "../escape.md",
            "reports/../../x.md",
            "/abs.md",
            "other/x.md",
        ] {
            assert!(write_output(&root, bad, "x").is_err(), "{bad}");
        }
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn mastery_read_recomputes_stale_rows() {
        let conn = memory_db();
        seed_book_entity(&conn);
        let now = 1_700_000_000_000i64;
        let long_ago = now - 90 * 86_400_000;
        insert_evidence_locked(
            &conn,
            &evidence("feynman", Some(1), 1.0, long_ago),
            long_ago,
        )
        .unwrap();
        let stored: f64 = conn
            .query_row(
                "SELECT value FROM mastery WHERE entity_id = 'e1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(stored > 65.0);
        // 读取时按 last_evidence_at 惰性衰减，不能读到 90 天前的旧值。
        let row = read_mastery(&conn, "e1", now).unwrap();
        assert!(row.value.unwrap() < 61.0, "{:?}", row.value);
    }

    #[test]
    fn low_confidence_entity_is_not_schedulable() {
        let conn = memory_db();
        seed_book_entity(&conn);
        let now = 1_700_000_000_000i64;
        assert!(!review_scheduling_allowed(&conn, "e1").unwrap());
        insert_evidence_locked(&conn, &evidence("choice_correct", None, 1.0, now), now).unwrap();
        // 单次正确 confidence≈0.22，低于 0.4。
        assert!(!review_scheduling_allowed(&conn, "e1").unwrap());
        for index in 1..=2 {
            let mut extra = evidence("choice_correct", None, 1.0, now);
            extra.idempotency_key = Some(format!("extra-{index}"));
            extra.source_id = format!("extra-{index}");
            insert_evidence_locked(&conn, &extra, now).unwrap();
        }
        assert!(review_scheduling_allowed(&conn, "e1").unwrap());
    }

    #[test]
    fn confidence_crossing_threshold_enrolls_review_item_next_day() {
        let conn = memory_db();
        seed_book_entity(&conn);
        let now = 1_700_000_000_000i64;
        insert_evidence_locked(&conn, &evidence("choice_correct", None, 1.0, now), now).unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM review_items", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 0, "低置信不应提前排队");
        for index in 1..=2 {
            let mut extra = evidence("choice_correct", None, 1.0, now);
            extra.idempotency_key = Some(format!("enroll-{index}"));
            extra.source_id = format!("enroll-{index}");
            insert_evidence_locked(&conn, &extra, now).unwrap();
        }
        let (due, reps, state): (i64, i64, String) = conn
            .query_row(
                "SELECT due_at, reps, state FROM review_items WHERE entity_id = 'e1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(state, "new");
        assert_eq!(reps, 0);
        assert_eq!(due, now + 86_400_000);
    }

    #[test]
    fn clearing_all_evidence_soft_deletes_review_item() {
        let conn = memory_db();
        seed_book_entity(&conn);
        let now = 1_700_000_000_000i64;
        conn.execute(
            "INSERT INTO review_items (id, entity_id, book_id, state, due_at, interval_days,
                ease, reps, lapses, fsrs_json, params_version, paused, updated_at, deleted_at)
             VALUES ('r1', 'e1', 'b1', 'new', ?1, 0, 0, 0, 0, '{}', 1, 0, ?1, NULL)",
            params![now],
        )
        .unwrap();
        let row = recompute_mastery(&conn, "e1", now).unwrap();
        assert_eq!(row.state, "untested");
        let deleted: Option<i64> = conn
            .query_row(
                "SELECT deleted_at FROM review_items WHERE id = 'r1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(deleted, Some(now));
    }

    #[test]
    fn evidence_list_keeps_source_chain_and_hides_soft_deleted() {
        let conn = memory_db();
        seed_book_entity(&conn);
        let now = 1_700_000_000_000i64;
        insert_evidence_locked(&conn, &evidence("choice_incorrect", None, 1.0, now), now).unwrap();
        let mut feynman = evidence("feynman", Some(1), 0.9, now + 10);
        feynman.source_type = "feynman_report".into();
        feynman.source_id = "report-1".into();
        feynman.source_cfi = Some("epubcfi(/6/4)".into());
        insert_evidence_locked(&conn, &feynman, now + 10).unwrap();

        let rows = list_evidence_locked(&conn, "e1", 10, false).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].kind, "feynman");
        assert_eq!(rows[0].source_type, "feynman_report");
        assert_eq!(rows[0].source_cfi.as_deref(), Some("epubcfi(/6/4)"));
        assert_eq!(rows[1].kind, "choice_incorrect");
        assert_eq!(rows[1].polarity, -1);

        conn.execute(
            "UPDATE mastery_evidence SET deleted_at = ?1 WHERE kind = 'feynman'",
            params![now + 20],
        )
        .unwrap();
        assert_eq!(
            list_evidence_locked(&conn, "e1", 10, false).unwrap().len(),
            1
        );
        assert_eq!(
            list_evidence_locked(&conn, "e1", 10, true).unwrap().len(),
            2
        );
    }

    #[test]
    fn review_queue_respects_pause_and_resume() {
        let conn = memory_db();
        seed_book_entity(&conn);
        let now = 1_700_000_000_000i64;
        for index in 1..=3 {
            let mut item = evidence("choice_correct", None, 1.0, now);
            item.idempotency_key = Some(format!("queue-{index}"));
            item.source_id = format!("queue-{index}");
            insert_evidence_locked(&conn, &item, now).unwrap();
        }
        let due = review_list_locked(&conn, Some("b1"), true, 10, now).unwrap();
        assert_eq!(due.len(), 1);
        let item_id = due[0].id.clone();
        assert!(due[0].due_at > now);

        assert_eq!(
            review_pause_locked(&conn, Some(&item_id), None, true, now).unwrap(),
            1
        );
        assert!(review_list_locked(&conn, Some("b1"), true, 10, now)
            .unwrap()
            .is_empty());
        assert_eq!(
            review_pause_locked(&conn, Some(&item_id), None, false, now).unwrap(),
            1
        );
        assert_eq!(
            review_list_locked(&conn, Some("b1"), true, 10, now)
                .unwrap()
                .len(),
            1
        );

        // 一键暂停整本书的队列，恢复后原卡片仍在。
        assert_eq!(
            review_pause_locked(&conn, None, Some("b1"), true, now).unwrap(),
            1
        );
        assert!(review_list_locked(&conn, Some("b1"), true, 10, now)
            .unwrap()
            .is_empty());
        assert_eq!(
            review_pause_locked(&conn, None, Some("b1"), false, now).unwrap(),
            1
        );
        assert_eq!(
            review_list_locked(&conn, Some("b1"), true, 10, now)
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn closed_loop_from_chapter_quiz_to_next_day_review() {
        let conn = memory_db();
        seed_attempt(&conn);
        let now = 1_700_000_000_000i64;
        for index in 2..=3 {
            conn.execute(
                "INSERT INTO quiz_questions (id, set_id, book_id, chapter_id, entity_id, type,
                    stem, options_json, answer_json, source_cfis_json, model, prompt_version,
                    status, stem_hash, created_at)
                 VALUES (?1, 'qs1', 'b1', 'c1', 'e1', 'single_choice', ?2,
                    '[\"甲\",\"乙\",\"丙\",\"丁\"]', '{\"answerIndex\":1}',
                    '[\"epubcfi(/6/4)\"]', 'm', 1, 'approved', ?3, 0)",
                params![
                    format!("qq{index}"),
                    format!("第 {index} 题"),
                    format!("h{index}")
                ],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO quiz_attempts (id, set_id, book_id, mode, started_at)
                 VALUES (?1, 'qs1', 'b1', 'chapter_check', 0)",
                params![format!("qa{index}")],
            )
            .unwrap();
        }

        // 读毕章末关卡：三题都答错，每次作答都带可跳回的原文锚点。
        for index in 1..=3 {
            let input = AnswerInput {
                attempt_id: format!("qa{index}"),
                question_id: format!("qq{index}"),
                response: serde_json::json!({ "answerIndex": 0 }),
                correct: Some(false),
                score: None,
                confidence: None,
                rubric: None,
                predicted_confidence: None,
                attribution: None,
                attribution_note: None,
            };
            let result = apply_answer(&conn, &input, now).unwrap();
            let mastery = result.mastery.unwrap();
            assert_eq!(mastery.state, "weak");
            assert_eq!(mastery.evidence_count, index);
        }
        let anchors: Vec<Option<String>> = conn
            .prepare(
                "SELECT source_cfi FROM mastery_evidence WHERE kind = 'choice_incorrect'
                 ORDER BY created_at, id",
            )
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(anchors.len(), 3);
        assert!(anchors.iter().all(|anchor| anchor
            .as_deref()
            .is_some_and(|cfi| cfi.starts_with("epubcfi("))));

        // 错题回原文后进入费曼讲述：高权重证据把负净值拉回。
        let before = recompute_mastery(&conn, "e1", now).unwrap();
        let mut feynman = evidence("feynman", Some(1), 0.9, now + 1_000);
        feynman.source_type = "feynman_report".into();
        feynman.source_id = "feynman-1".into();
        feynman.note = Some("先讲机制，再补边界".into());
        let after = insert_evidence_locked(&conn, &feynman, now + 1_000)
            .unwrap()
            .mastery;
        assert!(after.value.unwrap() > before.value.unwrap());

        // 掌握度越过置信度门槛后自动生成复习项，次日到期。
        let (due_at, state, reps): (i64, String, i64) = conn
            .query_row(
                "SELECT due_at, state, reps FROM review_items WHERE entity_id = 'e1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(state, "new");
        assert_eq!(reps, 0);
        assert_eq!(due_at, now + 86_400_000);
        assert!(review_list_locked(&conn, Some("b1"), false, 10, now)
            .unwrap()
            .is_empty());
        let next_day = review_list_locked(&conn, Some("b1"), false, 10, now + 86_400_000).unwrap();
        assert_eq!(next_day.len(), 1);
        assert_eq!(next_day[0].entity_id, "e1");
    }

    #[test]
    fn manual_override_records_reason_and_reset_restores() {
        let conn = memory_db();
        seed_book_entity(&conn);
        let now = 1_700_000_000_000i64;
        insert_evidence_locked(&conn, &evidence("choice_correct", None, 1.0, now), now).unwrap();
        let mut manual = evidence("manual", Some(-1), 1.0, now);
        manual.note = Some("我把概念理解反了".into());
        let before = insert_evidence_locked(&conn, &manual, now).unwrap();
        assert!(before.mastery.value.unwrap() < 50.0);
        conn.execute(
            "UPDATE mastery_evidence SET deleted_at = ?1 WHERE kind = 'manual'",
            params![now],
        )
        .unwrap();
        let after = recompute_mastery(&conn, "e1", now).unwrap();
        assert!(after.value.unwrap() > 60.0);
    }

    fn quiz_question(id: &str, question_type: &str) -> QuizQuestionInput {
        QuizQuestionInput {
            id: id.into(),
            r#type: question_type.into(),
            stem: "这一章的核心论点是什么？".into(),
            options: Some(vec!["甲".into(), "乙".into(), "丙".into(), "丁".into()]),
            answer: Some(serde_json::json!({ "answerIndex": 1 })),
            explanation: Some("因为乙".into()),
            rubric: Some(vec!["命中一".into(), "命中二".into()]),
            source_cfis: vec!["epubcfi(/6/2)".into()],
            entity_id: Some("e1".into()),
            wiki_page_id: None,
            wiki_version: None,
            status: None,
            record_id: None,
            record_version: None,
            key_point_id: None,
            form: None,
            variant_of: None,
        }
    }

    #[test]
    fn quiz_questions_require_sources_and_consistent_options() {
        let question = quiz_question("q1", "single_choice");
        assert!(validate_question(&question).is_ok());

        let mut missing = question.clone();
        missing.source_cfis.clear();
        assert!(validate_question(&missing).is_err());

        let mut duplicated = question.clone();
        duplicated.options = Some(vec!["甲".into(), "甲".into(), "丙".into(), "丁".into()]);
        assert!(validate_question(&duplicated).is_err());

        let mut short = quiz_question("q2", "short_answer");
        short.options = None;
        short.answer = None;
        short.rubric = Some(vec!["只有一条".into()]);
        assert!(validate_question(&short).is_err());

        let mut good_short = quiz_question("q3", "short_answer");
        good_short.options = None;
        good_short.answer = None;
        assert!(validate_question(&good_short).is_ok());
    }

    #[test]
    fn quiz_question_provenance_roundtrips_through_save_and_list() {
        let conn = memory_db();
        let (book_id, entity_id) = seed_book_entity(&conn);
        let set = QuizSetInput {
            id: "set1".into(),
            book_id: book_id.into(),
            chapter_id: None,
            kind: "chapter".into(),
            status: None,
            model: "mock".into(),
            prompt_version: 1,
        };
        let mut question = quiz_question("q1", "single_choice");
        question.entity_id = Some(entity_id.into());
        question.record_id = Some("c1@1".into());
        question.record_version = Some(2);
        question.key_point_id = Some("kp:c1:1".into());

        let saved = save_quiz_locked(&conn, &set, &[question], None, 1_000).unwrap();
        assert_eq!(saved.saved, 1);
        assert!(saved.rejected.is_empty());

        let rows = list_quiz_locked(&conn, book_id, None, None, "approved", 10).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].record_id.as_deref(), Some("c1@1"));
        assert_eq!(rows[0].record_version, Some(2));
        assert_eq!(rows[0].key_point_id.as_deref(), Some("kp:c1:1"));
    }

    #[test]
    fn quiz_without_record_link_stays_legacy() {
        let conn = memory_db();
        let (book_id, entity_id) = seed_book_entity(&conn);
        let set = QuizSetInput {
            id: "set1".into(),
            book_id: book_id.into(),
            chapter_id: None,
            kind: "chapter".into(),
            status: None,
            model: "mock".into(),
            prompt_version: 1,
        };
        let question: QuizQuestionInput = serde_json::from_value(serde_json::json!({
            "id": "q1", "type": "single_choice", "stem": "最初的问题？",
            "options": ["甲", "乙", "丙", "丁"], "answer": { "answerIndex": 1 },
            "sourceCfis": ["epubcfi(/6/2)"], "entityId": entity_id
        }))
        .unwrap();

        let saved = save_quiz_locked(&conn, &set, &[question], None, 1_000).unwrap();
        assert_eq!(saved.saved, 1);

        let rows = list_quiz_locked(&conn, book_id, None, None, "approved", 10).unwrap();
        assert_eq!(rows.len(), 1);
        assert!(rows[0].record_id.is_none());
        assert!(rows[0].record_version.is_none());
        assert!(rows[0].key_point_id.is_none());
        assert!(rows[0].form.is_none());
        assert!(rows[0].variant_of.is_none());
    }

    #[test]
    fn quiz_variant_batch_roundtrips_and_feeds_retest() {
        let conn = memory_db();
        let (book_id, entity_id) = seed_book_entity(&conn);
        let mut set = QuizSetInput {
            id: "originals".into(),
            book_id: book_id.into(),
            chapter_id: None,
            kind: "selection".into(),
            status: None,
            model: "mock".into(),
            prompt_version: 1,
        };
        let original = quiz_question("q-original", "single_choice");
        save_quiz_locked(&conn, &set, &[original], None, 1_000).unwrap();
        enqueue_retest_locked(
            &conn,
            entity_id,
            Some(book_id),
            Some("q-original"),
            None,
            1_000,
        )
        .unwrap();
        set.id = "variants".into();
        let variant: QuizQuestionInput = serde_json::from_value(serde_json::json!({
            "id": "q-variant", "type": "single_choice", "stem": "这个机制怎样起作用？",
            "options": ["甲", "乙", "丙", "丁"], "answer": { "answerIndex": 1 },
            "sourceCfis": ["epubcfi(/6/2)"], "entityId": entity_id,
            "form": "mechanism", "variantOf": "q-original"
        }))
        .unwrap();
        let mut duplicate = variant.clone();
        duplicate.id = "q-duplicate".into();
        let mut missing = variant.clone();
        missing.id = "q-invalid".into();
        missing.variant_of = Some("q-missing".into());
        let saved = save_quiz_locked(
            &conn,
            &set,
            &[variant, duplicate, missing],
            Some(QuizGenerationInput {
                mode: "quiz".into(),
                accepted: 1,
                discarded: 1,
                reasons: vec!["题干重复".into()],
            }),
            2_000,
        )
        .unwrap();
        assert_eq!(saved.rejected.len(), 1);
        assert!(saved.rejected[0].starts_with("q-invalid: "));
        let rows = list_quiz_locked(&conn, book_id, None, Some(entity_id), "approved", 10).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, "q-original"); // 待复测的原题优先，即使变式更新。
        let row = serde_json::to_value(&rows[1]).unwrap();
        assert_eq!(row["id"], "q-variant");
        assert_eq!(row["form"], "mechanism");
        assert_eq!(row["variantOf"], "q-original");
        assert_eq!(
            retest_question_locked(&conn, Some("q-original"))
                .unwrap()
                .unwrap()
                .id,
            "q-variant"
        );
        let counts: (i64, i64) = conn
            .query_row(
                "SELECT accepted, discarded FROM quiz_generation_runs",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(counts, (1, 1));
    }

    #[test]
    fn stem_hash_is_stable_across_whitespace() {
        assert_eq!(
            stem_hash("single_choice", " 甲乙   丙 "),
            stem_hash("single_choice", "甲乙 丙")
        );
        assert_ne!(
            stem_hash("single_choice", "甲乙"),
            stem_hash("short_answer", "甲乙")
        );
    }

    fn seed_attempt(conn: &Connection) {
        seed_book_entity(conn);
        conn.execute(
            "INSERT INTO chapters (id, book_id, idx, label, extract_version, created_at)
             VALUES ('c1', 'b1', 0, '一', 1, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO quiz_sets (id, book_id, chapter_id, kind, status, model, prompt_version,
                created_at)
             VALUES ('qs1', 'b1', 'c1', 'chapter', 'active', 'm', 1, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO quiz_questions (id, set_id, book_id, chapter_id, entity_id, type, stem,
                options_json, answer_json, source_cfis_json, model, prompt_version, status,
                stem_hash, created_at)
             VALUES ('qq1', 'qs1', 'b1', 'c1', 'e1', 'single_choice', '题',
                '[\"甲\",\"乙\",\"丙\",\"丁\"]', '{\"answerIndex\":1}', '[\"epubcfi(/6/2)\"]',
                'm', 1, 'approved', 'h', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO quiz_attempts (id, set_id, book_id, mode, started_at)
             VALUES ('qa1', 'qs1', 'b1', 'quiz', 0)",
            [],
        )
        .unwrap();
    }

    #[test]
    fn unapproved_or_sourceless_questions_cannot_be_answered() {
        let conn = memory_db();
        seed_attempt(&conn);
        let now = 1_700_000_000_000i64;
        let input = AnswerInput {
            attempt_id: "qa1".into(),
            question_id: "qq1".into(),
            response: serde_json::json!({ "answerIndex": 1 }),
            correct: Some(true),
            score: None,
            confidence: None,
            rubric: None,
            predicted_confidence: None,
            attribution: None,
            attribution_note: None,
        };
        conn.execute(
            "UPDATE quiz_questions SET status = 'draft' WHERE id = 'qq1'",
            [],
        )
        .unwrap();
        let error = apply_answer(&conn, &input, now).unwrap_err();
        assert!(error.contains("质量门槛"), "{error}");

        conn.execute(
            "UPDATE quiz_questions SET status = 'approved', source_cfis_json = '[]'
             WHERE id = 'qq1'",
            [],
        )
        .unwrap();
        let error = apply_answer(&conn, &input, now).unwrap_err();
        assert!(error.contains("来源"), "{error}");
    }

    #[test]
    fn answering_writes_evidence_only_once() {
        let conn = memory_db();
        seed_attempt(&conn);
        let now = 1_700_000_000_000i64;
        let input = AnswerInput {
            attempt_id: "qa1".into(),
            question_id: "qq1".into(),
            response: serde_json::json!({ "answerIndex": 1 }),
            correct: Some(true),
            score: None,
            confidence: None,
            rubric: None,
            predicted_confidence: None,
            attribution: None,
            attribution_note: None,
        };
        let first = apply_answer(&conn, &input, now).unwrap();
        assert!(!first.duplicate);
        assert_eq!(first.mastery.as_ref().unwrap().state, "learning");
        let second = apply_answer(&conn, &input, now).unwrap();
        assert!(second.duplicate);
        let evidence_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM mastery_evidence", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(evidence_count, 1);
        let answers: i64 = conn
            .query_row("SELECT COUNT(*) FROM quiz_answers", [], |row| row.get(0))
            .unwrap();
        assert_eq!(answers, 1);
    }

    #[test]
    fn low_confidence_short_answer_does_not_update_mastery() {
        let conn = memory_db();
        seed_attempt(&conn);
        conn.execute(
            "UPDATE quiz_questions SET type = 'short_answer', options_json = NULL,
                answer_json = NULL, rubric_json = '[\"a\",\"b\"]' WHERE id = 'qq1'",
            [],
        )
        .unwrap();
        let input = AnswerInput {
            attempt_id: "qa1".into(),
            question_id: "qq1".into(),
            response: serde_json::json!({ "text": "我的回答" }),
            correct: None,
            score: Some(0.8),
            confidence: Some(0.2),
            rubric: None,
            predicted_confidence: None,
            attribution: None,
            attribution_note: None,
        };
        let result = apply_answer(&conn, &input, 1_700_000_000_000).unwrap();
        assert!(result.mastery.is_none());
        let evidence_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM mastery_evidence", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(evidence_count, 0);
    }

    fn seed_entity_source(conn: &Connection) {
        conn.execute(
            "INSERT INTO entity_sources (entity_id, book_id, first_cfi)
             VALUES ('e1', 'b1', 'epubcfi(/6/2)')",
            [],
        )
        .unwrap();
    }

    #[test]
    fn review_evidence_source_is_whitelisted() {
        assert_eq!(review_evidence_source(None).unwrap(), "review");
        assert_eq!(
            review_evidence_source(Some("recall_check")).unwrap(),
            "recall_check"
        );
        assert!(review_evidence_source(Some("quiz_answer")).is_err());
        assert!(review_evidence_source(Some("")).is_err());
    }

    #[test]
    fn review_evidence_note_accepts_json_and_rejects_garbage() {
        let note = r#"{"verdict":"partial","similarity":0.24,"self":"remembered","final":"hazy","chars":42}"#;
        assert_eq!(
            review_evidence_note(Some(note)).unwrap().as_deref(),
            Some(note)
        );
        assert_eq!(review_evidence_note(Some("  ")).unwrap(), None);
        assert_eq!(review_evidence_note(None).unwrap(), None);
        assert!(review_evidence_note(Some(&"x".repeat(REVIEW_EVIDENCE_NOTE_MAX + 1))).is_err());
        assert!(review_evidence_note(Some("a\0b")).is_err());
    }

    #[test]
    fn recall_check_evidence_keeps_verdict_note_and_confidence() {
        let conn = memory_db();
        seed_book_entity(&conn);
        let now = 1_700_000_000_000i64;
        let note =
            r#"{"verdict":"miss","similarity":0.05,"self":"remembered","final":"hazy","chars":42}"#;
        let mut input = evidence("self_rating", Some(0), 0.5, now);
        input.source_type = "recall_check".into();
        input.source_id = "log-1".into();
        input.note = Some(note.into());
        input.idempotency_key = Some("review:log-1".into());
        insert_evidence_locked(&conn, &input, now).unwrap();

        let row: (String, String, f64, Option<String>) = conn
            .query_row(
                "SELECT source_type, source_id, confidence, note FROM mastery_evidence",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(row.0, "recall_check");
        assert_eq!(row.1, "log-1");
        assert_eq!(row.2, 0.5);
        assert_eq!(row.3.as_deref(), Some(note));
    }

    #[test]
    fn assistant_review_enqueue_is_audited_and_undo_removes_item() {
        let conn = memory_db();
        seed_book_entity(&conn);
        seed_entity_source(&conn);
        let now = 1_700_000_000_000i64;
        assert!(enqueue_review_locked(&conn, "b1", "e1", Some("s1"), None).is_err());
        for index in 1..=4 {
            insert_evidence_locked(
                &conn,
                &evidence("choice_correct", None, 1.0, now - index),
                now,
            )
            .unwrap();
        }
        // 置信度过线后证据管道会自动入队；这里先清掉，验证「显式入队 + 撤销」路径。
        conn.execute("DELETE FROM review_items", []).unwrap();
        let result = enqueue_review_locked(&conn, "b1", "e1", Some("s1"), None).unwrap();
        assert!(!result.already_active);
        assert_eq!(result.entity_id, "e1");

        let audit = list_tool_audit_locked(&conn, Some(10)).unwrap();
        assert_eq!(audit.len(), 1);
        assert_eq!(audit[0].tool_id, "add_to_review");
        assert_eq!(audit[0].source_id, "s1");

        let undone =
            undo_tool_audit_locked(&conn, &std::env::temp_dir(), &result.audit_id).unwrap();
        assert!(undone.undone_at.is_some());
        let items: i64 = conn
            .query_row("SELECT COUNT(*) FROM review_items", [], |row| row.get(0))
            .unwrap();
        assert_eq!(items, 0);
        assert!(undo_tool_audit_locked(&conn, &std::env::temp_dir(), &result.audit_id).is_err());
    }

    #[test]
    fn assistant_concept_card_requires_sources_and_undo_drops_new_version() {
        let conn = memory_db();
        seed_book_entity(&conn);
        seed_entity_source(&conn);
        assert!(
            create_concept_card_locked(&conn, "b1", "e1", "定义", &[], &[], None, None).is_err()
        );

        let first = create_concept_card_locked(
            &conn,
            "b1",
            "e1",
            "第一版定义",
            &["要点".to_string()],
            &["epubcfi(/6/2)".to_string()],
            Some("s1"),
            None,
        )
        .unwrap();
        assert_eq!(first.version, 1);
        let second = create_concept_card_locked(
            &conn,
            "b1",
            "e1",
            "第二版定义",
            &[],
            &["epubcfi(/6/2)".to_string()],
            Some("s1"),
            None,
        )
        .unwrap();
        assert_eq!(second.version, 2);

        undo_tool_audit_locked(&conn, &std::env::temp_dir(), &second.audit_id).unwrap();
        let definitions: Vec<String> = conn
            .prepare("SELECT definition FROM concept_cards ORDER BY version")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(definitions, vec!["第一版定义".to_string()]);
        let audits = list_tool_audit_locked(&conn, Some(10)).unwrap();
        assert_eq!(audits.len(), 2);
    }

    #[test]
    fn learning_stats_counts_mastery_retention_and_weak_list() {
        let conn = memory_db();
        seed_book_entity(&conn);
        seed_entity_source(&conn);
        for (id, name) in [("e2", "漏洞概念"), ("e3", "未学概念"), ("e4", "别的书")] {
            conn.execute(
                "INSERT INTO entities (id, canonical_name, type, created_at, updated_at)
                 VALUES (?1, ?2, 'concept', 0, 0)",
                params![id, name],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
             VALUES ('b2', '另一本', 'epub', 'h2', 'b.epub', 0)",
            [],
        )
        .unwrap();
        for (entity, book) in [("e2", "b1"), ("e3", "b1"), ("e4", "b2")] {
            conn.execute(
                "INSERT INTO entity_sources (entity_id, book_id, first_cfi)
                 VALUES (?1, ?2, 'epubcfi(/6/2)')",
                params![entity, book],
            )
            .unwrap();
        }
        let now = crate::now_millis();
        for (entity, value, state) in [("e1", 90.0, "mastered"), ("e2", 30.0, "weak")] {
            conn.execute(
                "INSERT INTO mastery (entity_id, value, confidence, state, evidence_count,
                    last_evidence_at, decay_params_json, model_version, manual_override, updated_at)
                 VALUES (?1, ?2, 0.8, ?3, 5, ?4, '{}', 1, 0, ?4)",
                params![entity, value, state, now],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO review_items (id, entity_id, book_id, state, due_at, interval_days,
                ease, reps, lapses, fsrs_json, params_version, paused, updated_at, deleted_at)
             VALUES ('r1', 'e1', 'b1', 'review', ?1, 1, 0, 1, 0, '{}', 1, 0, ?1, NULL)",
            params![now - 1000],
        )
        .unwrap();
        for (index, rating, reviewed_at) in [
            ("l1", "remembered", now - 1000),
            ("l2", "hazy", now - 2000),
            ("l3", "forgot", now - 3000),
            ("l4", "forgot", now - RETENTION_WINDOW_MS - 5000),
        ] {
            conn.execute(
                "INSERT INTO review_logs (id, item_id, rating, reviewed_at, due_before, due_after,
                    elapsed_days, scheduled_days, stability, difficulty, params_version)
                 VALUES (?1, 'r1', ?2, ?3, 0, 0, 1, 1, 1, 1, 1)",
                params![index, rating, reviewed_at],
            )
            .unwrap();
        }

        let stats = stats_locked(&conn, Some("b1")).unwrap();
        assert_eq!(
            (stats.total, stats.mastered, stats.weak, stats.untested),
            (3, 1, 1, 1)
        );
        assert_eq!((stats.due, stats.reviewed), (1, 3));
        assert!((stats.retention.unwrap() - 2.0 / 3.0).abs() < 1e-9);
        assert_eq!(stats.weak_items.len(), 1);
        assert_eq!(stats.weak_items[0].entity_id, "e2");
        assert_eq!(stats_locked(&conn, None).unwrap().total, 4);
        assert!(stats_locked(&conn, Some("")).is_err());
    }

    #[test]
    fn assistant_wiki_update_is_audited_and_undo_restores_previous() {
        let conn = memory_db();
        let dir = std::env::temp_dir().join(format!("glossa-wiki-{}", new_id()));
        let root = crate::wiki_fs::book_root(&dir, "b1").unwrap();
        crate::wiki_fs::write_page(&root, "concepts/x.md", "旧正文", None, false).unwrap();

        let result = update_wiki_locked(
            &conn,
            &root,
            "b1",
            "concepts/x.md",
            "新正文",
            Some("s1"),
            None,
        )
        .unwrap();
        assert_eq!(result.bytes, "新正文".len());
        assert_eq!(
            crate::wiki_fs::read_page(&root, "concepts/x.md")
                .unwrap()
                .unwrap(),
            "新正文"
        );
        assert!(
            update_wiki_locked(&conn, &root, "b1", "concepts/missing.md", "x", None, None).is_err()
        );

        let audit = list_tool_audit_locked(&conn, Some(10)).unwrap();
        assert_eq!(audit[0].tool_id, "update_wiki");
        assert_eq!(audit[0].source_id, "s1");
        undo_tool_audit_locked(&conn, &dir, &result.audit_id).unwrap();
        assert_eq!(
            crate::wiki_fs::read_page(&root, "concepts/x.md")
                .unwrap()
                .unwrap(),
            "旧正文"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn assistant_note_save_is_audited_and_undo_deletes_annotation() {
        let conn = memory_db();
        seed_book_entity(&conn);
        let result = save_note_locked(
            &conn,
            "b1",
            "epubcfi(/6/2)",
            "原文片段",
            "我的笔记",
            Some("第一章"),
            1,
            0.2,
            Some("s1"),
            None,
        )
        .unwrap();
        let note: String = conn
            .query_row(
                "SELECT note FROM annotations WHERE id = ?1",
                params![result.annotation_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(note, "我的笔记");
        assert!(
            save_note_locked(&conn, "b1", "cfi", "原文", "  ", None, 0, 0.0, None, None).is_err()
        );

        let audit = list_tool_audit_locked(&conn, Some(10)).unwrap();
        assert_eq!(audit[0].tool_id, "save_note");
        undo_tool_audit_locked(&conn, &std::env::temp_dir(), &result.audit_id).unwrap();
        let remaining: i64 = conn
            .query_row("SELECT COUNT(*) FROM annotations", [], |row| row.get(0))
            .unwrap();
        assert_eq!(remaining, 0);
    }

    #[test]
    fn assistant_compile_start_queues_job_and_undo_removes_it() {
        let conn = memory_db();
        seed_book_entity(&conn);
        let result = start_compile_locked(&conn, "b1", None, Some("s1"), None).unwrap();
        let (status, stage, version): (String, String, i64) = conn
            .query_row(
                "SELECT status, stage, version FROM compile_jobs WHERE id = ?1",
                params![result.job_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            (status.as_str(), stage.as_str(), version),
            ("queued", "extract", 1)
        );
        assert!(start_compile_locked(&conn, "missing", None, None, None).is_err());

        let audit = list_tool_audit_locked(&conn, Some(10)).unwrap();
        assert_eq!(audit[0].tool_id, "start_compile");
        undo_tool_audit_locked(&conn, &std::env::temp_dir(), &result.audit_id).unwrap();
        let remaining: i64 = conn
            .query_row("SELECT COUNT(*) FROM compile_jobs", [], |row| row.get(0))
            .unwrap();
        assert_eq!(remaining, 0);
    }

    #[test]
    fn assistant_compile_start_scopes_chapters_and_blocks_second_job() {
        let conn = memory_db();
        seed_book_entity(&conn);
        seed_chapter(&conn);
        let scope = vec!["c1".to_string(), "c1".to_string()];
        let result = start_compile_locked(&conn, "b1", Some(&scope), Some("s1"), None).unwrap();
        let checkpoint: Option<String> = conn
            .query_row(
                "SELECT checkpoint_json FROM compile_jobs WHERE id = ?1",
                params![result.job_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(checkpoint.as_deref(), Some("{\"chapterIds\":[\"c1\"]}"));
        // 排队任务也算占用：第二次发起在落任务前就被挡住。
        assert!(start_compile_locked(&conn, "b1", None, None, None).is_err());
    }

    #[test]
    fn assistant_compile_start_rejects_foreign_chapter() {
        let conn = memory_db();
        seed_book_entity(&conn);
        seed_chapter(&conn);
        let foreign = vec!["c9".to_string()];
        assert!(start_compile_locked(&conn, "b1", Some(&foreign), None, None).is_err());
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM compile_jobs", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn assistant_write_replays_same_tool_call_without_writing_twice() {
        let conn = memory_db();
        seed_book_entity(&conn);
        seed_entity_source(&conn);
        let now = 1_700_000_000_000i64;
        for index in 1..=4 {
            insert_evidence_locked(
                &conn,
                &evidence("choice_correct", None, 1.0, now - index),
                now,
            )
            .unwrap();
        }
        conn.execute("DELETE FROM review_items", []).unwrap();

        let first = enqueue_review_locked(&conn, "b1", "e1", Some("s1"), Some("call-1")).unwrap();
        let second = enqueue_review_locked(&conn, "b1", "e1", Some("s1"), Some("call-1")).unwrap();
        assert_eq!(first.item_id, second.item_id);
        assert_eq!(first.audit_id, second.audit_id);
        assert_eq!(first.due_at, second.due_at);
        let items: i64 = conn
            .query_row("SELECT COUNT(*) FROM review_items", [], |row| row.get(0))
            .unwrap();
        assert_eq!(items, 1);
        let audits: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tool_audit WHERE tool_call_id = 'call-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(audits, 1);

        // 不同调用 id 是不同写入，审计各一条。
        let third = enqueue_review_locked(&conn, "b1", "e1", Some("s1"), Some("call-2")).unwrap();
        assert_ne!(first.audit_id, third.audit_id);
    }

    #[test]
    fn assistant_write_rejects_running_and_failed_tool_calls_without_side_effects() {
        let conn = memory_db();
        seed_book_entity(&conn);
        conn.execute(
            "INSERT INTO tool_audit (id, tool_id, source_type, source_id, args_json,
                result_json, created_at, tool_call_id, status)
             VALUES ('a-run', 'add_to_review', 'assistant', 's1', '{}', '{}', 0, 'call-run', 'running'),
                    ('a-fail', 'add_to_review', 'assistant', 's1', '{}', '{}', 0, 'call-fail', 'failed')",
            [],
        )
        .unwrap();

        let running =
            enqueue_review_locked(&conn, "b1", "e1", Some("s1"), Some("call-run")).unwrap_err();
        assert!(running.contains("未完成"), "{running}");
        let failed =
            enqueue_review_locked(&conn, "b1", "e1", Some("s1"), Some("call-fail")).unwrap_err();
        assert!(failed.contains("失败"), "{failed}");
        let items: i64 = conn
            .query_row("SELECT COUNT(*) FROM review_items", [], |row| row.get(0))
            .unwrap();
        assert_eq!(items, 0);
    }

    #[test]
    fn stale_running_audits_are_marked_failed_on_startup() {
        let conn = memory_db();
        let now = crate::now_millis();
        conn.execute(
            "INSERT INTO tool_audit (id, tool_id, source_type, source_id, args_json,
                result_json, created_at, tool_call_id, status)
             VALUES ('a-old', 'update_wiki', 'assistant', 's1', '{}', '{}', ?1, 'c-old', 'running'),
                    ('a-new', 'update_wiki', 'assistant', 's1', '{}', '{}', ?2, 'c-new', 'running')",
            params![now - 20 * 60 * 1000, now],
        )
        .unwrap();
        let changed = fail_stale_running_audits(&conn, 10 * 60 * 1000).unwrap();
        assert_eq!(changed, 1);
        let statuses: Vec<(String, String)> = conn
            .prepare("SELECT id, status FROM tool_audit ORDER BY id")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(
            statuses,
            vec![
                ("a-new".to_string(), "running".to_string()),
                ("a-old".to_string(), "failed".to_string()),
            ]
        );
    }

    fn seed_chapter(conn: &Connection) {
        conn.execute(
            "INSERT INTO chapters (id, book_id, idx, label, href, char_start, char_count,
                hidden_flow, extract_version, created_at)
             VALUES ('c1', 'b1', 0, '第一章', 'ch1.xhtml', 0, 100, 0, 1, 0)",
            [],
        )
        .unwrap();
    }

    #[test]
    fn attention_summary_counts_due_cards_and_pending_checks() {
        let conn = memory_db();
        seed_book_entity(&conn);
        seed_chapter(&conn);
        let now = 1_700_000_000_000i64;
        conn.execute(
            "INSERT INTO review_items (id, entity_id, book_id, state, due_at, interval_days,
                ease, reps, lapses, fsrs_json, params_version, paused, updated_at)
             VALUES ('r1', 'e1', 'b1', 'review', ?1, 1, 0, 1, 0, '{}', 1, 0, ?1)",
            params![now - 1000],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO chapter_checks (id, book_id, chapter_id, status, created_at)
             VALUES ('k1', 'b1', 'c1', 'pending', ?1)",
            params![now],
        )
        .unwrap();

        let rows = attention_summary_locked(&conn, None, now).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].book_id, "b1");
        assert_eq!(rows[0].due, 1);
        assert_eq!(rows[0].pending_checks, 1);
        assert_eq!(rows[0].first_pending_chapter_id.as_deref(), Some("c1"));
    }

    #[test]
    fn quiz_quality_reports_discard_and_low_confidence() {
        let conn = memory_db();
        seed_book_entity(&conn);
        seed_chapter(&conn);
        conn.execute(
            "INSERT INTO quiz_sets (id, book_id, chapter_id, kind, status, model, prompt_version,
                created_at)
             VALUES ('s1', 'b1', 'c1', 'chapter', 'active', 'm', 1, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO quiz_questions (id, set_id, book_id, chapter_id, entity_id, type, stem,
                options_json, answer_json, rubric_json, source_cfis_json, model, prompt_version,
                status, stem_hash, created_at)
             VALUES ('q1', 's1', 'b1', 'c1', 'e1', 'single_choice', '题干',
                '[\"a\",\"b\",\"c\",\"d\"]', '{\"answerIndex\":1}', NULL, '[\"cfi1\",\"cfi2\"]',
                'm', 1, 'approved', 'h1', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO quiz_attempts (id, set_id, book_id, mode, started_at)
             VALUES ('a1', 's1', 'b1', 'quiz', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO quiz_answers (id, attempt_id, question_id, response_json, correct,
                confidence, created_at)
             VALUES ('ans1', 'a1', 'q1', '{}', 0, 0.2, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO quiz_generation_runs (id, book_id, chapter_id, mode, accepted,
                discarded, reasons_json, created_at)
             VALUES ('g1', 'b1', 'c1', 'chapter_check', 1, 3, '[\"无来源\"]', 0)",
            [],
        )
        .unwrap();

        let quality = quiz_quality_locked(&conn, Some("b1")).unwrap();
        assert_eq!(quality.total, 1);
        assert_eq!(quality.approved, 1);
        assert_eq!(quality.sourceless, 0);
        assert!((quality.avg_sources - 2.0).abs() < 1e-9);
        assert_eq!((quality.accepted, quality.discarded), (1, 3));
        assert!((quality.discard_rate.unwrap() - 0.75).abs() < 1e-9);
        assert_eq!((quality.answered, quality.low_confidence), (1, 1));
    }

    #[test]
    fn quiz_cache_prune_keeps_answered_and_recent_questions() {
        let conn = memory_db();
        seed_book_entity(&conn);
        seed_chapter(&conn);
        let now = 1_700_000_000_000i64;
        conn.execute(
            "INSERT INTO quiz_sets (id, book_id, kind, status, model, prompt_version, created_at)
             VALUES ('s1', 'b1', 'selection', 'active', 'm', 1, 0)",
            [],
        )
        .unwrap();
        for (id, created) in [("old_free", 0i64), ("old_answered", 0), ("new", now)] {
            conn.execute(
                "INSERT INTO quiz_questions (id, set_id, book_id, type, stem, source_cfis_json,
                    model, prompt_version, status, stem_hash, created_at)
                 VALUES (?1, 's1', 'b1', 'summary', ?1, '[\"cfi\"]', 'm', 1, 'approved', ?1, ?2)",
                params![id, created],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO quiz_attempts (id, set_id, book_id, mode, started_at)
             VALUES ('a1', 's1', 'b1', 'quiz', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO quiz_answers (id, attempt_id, question_id, response_json, created_at)
             VALUES ('ans1', 'a1', 'old_answered', '{}', 0)",
            [],
        )
        .unwrap();

        prune_quiz_cache_locked(&conn, "b1", now).unwrap();
        let ids: Vec<String> = conn
            .prepare("SELECT id FROM quiz_questions ORDER BY id")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(ids, vec!["new".to_string(), "old_answered".to_string()]);
    }

    #[test]
    fn learning_export_includes_learning_tables() {
        let conn = memory_db();
        seed_book_entity(&conn);
        let now = 1_700_000_000_000i64;
        insert_evidence_locked(&conn, &evidence("choice_correct", None, 1.0, now), now).unwrap();
        let rows = export_table(&conn, "mastery_evidence").unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        let mastery = export_table(&conn, "mastery").unwrap();
        assert_eq!(mastery.as_array().unwrap().len(), 1);
        assert_eq!(LEARNING_EXPORT_TABLES.len(), 14);
    }

    fn choice_answer(attempt: &str, question: &str, correct: bool) -> AnswerInput {
        AnswerInput {
            attempt_id: attempt.into(),
            question_id: question.into(),
            response: serde_json::json!({ "answerIndex": if correct { 1 } else { 0 } }),
            correct: Some(correct),
            score: None,
            confidence: None,
            rubric: None,
            predicted_confidence: None,
            attribution: None,
            attribution_note: None,
        }
    }

    fn seed_extra_question(
        conn: &Connection,
        question_id: &str,
        attempt_id: &str,
        variant_of: Option<&str>,
    ) {
        conn.execute(
            "INSERT INTO quiz_questions (id, set_id, book_id, chapter_id, entity_id, type, stem,
                options_json, answer_json, source_cfis_json, model, prompt_version, status,
                stem_hash, created_at, form, variant_of)
             VALUES (?1, 'qs1', 'b1', 'c1', 'e1', 'single_choice', ?2,
                '[\"甲\",\"乙\",\"丙\",\"丁\"]', '{\"answerIndex\":1}', '[\"epubcfi(/6/4)\"]',
                'm', 1, 'approved', ?3, 0, 'application', ?4)",
            params![
                question_id,
                format!("题 {question_id}"),
                format!("h-{question_id}"),
                variant_of
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO quiz_attempts (id, set_id, book_id, mode, started_at)
             VALUES (?1, 'qs1', 'b1', 'quiz', 0)",
            params![attempt_id],
        )
        .unwrap();
    }

    fn retest_count(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM retest_items", [], |row| row.get(0))
            .unwrap()
    }

    fn retest_row(conn: &Connection, id: &str) -> (String, i64, i64, i64, i64) {
        conn.query_row(
            "SELECT status, streak, due_at, stale, last_answered_at IS NOT NULL
             FROM retest_items WHERE id = ?1",
            params![id],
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
        .unwrap()
    }

    #[test]
    fn pending_wrong_count_includes_older_rows_outside_the_recent_list() {
        let conn = memory_db();
        seed_attempt(&conn);
        let now = 1_700_000_000_000i64;
        conn.execute(
            "UPDATE quiz_questions SET entity_id = NULL WHERE id = 'qq1'",
            [],
        )
        .unwrap();
        apply_answer(&conn, &choice_answer("qa1", "qq1", false), now).unwrap();
        for index in 0..25 {
            let question = format!("qq-recent-{index}");
            let attempt = format!("qa-recent-{index}");
            seed_extra_question(&conn, &question, &attempt, None);
            apply_answer(
                &conn,
                &choice_answer(&attempt, &question, false),
                now + index + 1,
            )
            .unwrap();
        }
        let recent = quiz_wrong_list_locked(&conn, None, 20).unwrap();
        assert_eq!(recent.len(), 20);
        assert!(recent.iter().all(|row| row.retest_id.is_some()));
        assert_eq!(quiz_wrong_pending_count_locked(&conn).unwrap(), 1);
    }

    #[test]
    fn attribution_enum_and_note_are_validated() {
        assert_eq!(
            normalize_attribution("detail_forget").unwrap(),
            "detail_forgotten"
        );
        for value in ATTRIBUTIONS {
            assert_eq!(normalize_attribution(value).unwrap(), value);
        }
        assert!(normalize_attribution(" ").is_err());
        assert!(normalize_attribution("guessing").is_err());
        assert_eq!(attribution_note(Some("  ")).unwrap(), None);
        assert!(attribution_note(Some(&"x".repeat(ATTRIBUTION_NOTE_MAX + 1))).is_err());
        assert!(validate_predicted_confidence(Some(1.2)).is_err());
        assert!(validate_predicted_confidence(Some(f64::NAN)).is_err());
        assert_eq!(validate_predicted_confidence(None).unwrap(), None);
    }

    #[test]
    fn wrong_answer_stores_attribution_and_prediction() {
        let conn = memory_db();
        seed_attempt(&conn);
        let now = 1_700_000_000_000i64;
        let mut input = choice_answer("qa1", "qq1", false);
        input.attribution = Some("concept_confusion".into());
        input.attribution_note = Some("把两个定义混了".into());
        input.predicted_confidence = Some(0.9);
        let result = apply_answer(&conn, &input, now).unwrap();
        assert!(!result.duplicate);

        let (attribution, note, predicted): (Option<String>, Option<String>, Option<f64>) = conn
            .query_row(
                "SELECT attribution, attribution_note, predicted_confidence FROM quiz_answers",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(attribution.as_deref(), Some("concept_confusion"));
        assert_eq!(note.as_deref(), Some("把两个定义混了"));
        assert_eq!(predicted, Some(0.9));

        // 答对只允许「猜的」；其他错因与非法枚举都不落库。
        seed_extra_question(&conn, "qq2", "qa2", None);
        let mut illegal = choice_answer("qa2", "qq2", false);
        illegal.attribution = Some("lazy".into());
        assert!(apply_answer(&conn, &illegal, now).is_err());

        seed_extra_question(&conn, "qq3", "qa3", None);
        let mut wrong_attr = choice_answer("qa3", "qq3", true);
        wrong_attr.attribution = Some("misread".into());
        assert!(apply_answer(&conn, &wrong_attr, now).is_err());

        let answers: i64 = conn
            .query_row("SELECT COUNT(*) FROM quiz_answers", [], |row| row.get(0))
            .unwrap();
        assert_eq!(answers, 1);

        // 猜对：证据置信度降为 0.5，权重不变。
        let mut guess = choice_answer("qa3", "qq3", true);
        guess.attribution = Some("guessed".into());
        apply_answer(&conn, &guess, now).unwrap();
        let (confidence, weight): (f64, f64) = conn
            .query_row(
                "SELECT confidence, weight FROM mastery_evidence
                 WHERE source_type = 'quiz_answer'
                 ORDER BY created_at DESC, id DESC LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert!((confidence - 0.5).abs() < f64::EPSILON);
        assert!((weight - 1.0).abs() < f64::EPSILON);
    }

    #[test]
    fn attribution_set_backfills_and_is_idempotent() {
        let conn = memory_db();
        seed_attempt(&conn);
        let now = 1_700_000_000_000i64;
        let result = apply_answer(&conn, &choice_answer("qa1", "qq1", false), now).unwrap();

        let input = AttributionSetInput {
            answer_id: result.answer_id.clone(),
            attribution: "detail_forget".into(),
            attribution_note: Some("忘了限定条件".into()),
        };
        let stored = set_attribution_locked(&conn, &input, now).unwrap();
        assert_eq!(stored.attribution, "detail_forgotten");
        assert!(stored.retest_id.is_some());
        assert!(stored.retest_id.as_deref() != Some(result.answer_id.as_str()));
        assert_eq!(retest_count(&conn), 1);

        set_attribution_locked(&conn, &input, now).unwrap();
        assert_eq!(retest_count(&conn), 1);

        let wrong = AttributionSetInput {
            answer_id: result.answer_id.clone(),
            attribution: "nope".into(),
            attribution_note: None,
        };
        assert!(set_attribution_locked(&conn, &wrong, now).is_err());
    }

    #[test]
    fn wrong_answer_enqueues_single_retest_per_entity() {
        let conn = memory_db();
        seed_attempt(&conn);
        seed_extra_question(&conn, "qq2", "qa2", None);
        let now = 1_700_000_000_000i64;
        apply_answer(&conn, &choice_answer("qa1", "qq1", false), now).unwrap();
        assert_eq!(retest_count(&conn), 1);
        let id: String = conn
            .query_row("SELECT id FROM retest_items", [], |row| row.get(0))
            .unwrap();
        let (status, streak, due_at, stale, answered) = retest_row(&conn, &id);
        assert_eq!(status, "open");
        assert_eq!(streak, 0);
        assert_eq!(due_at, now + RETEST_INTERVAL_MS);
        assert_eq!(stale, 0);
        assert_eq!(answered, 0);
        let source: Option<String> = conn
            .query_row(
                "SELECT source_question_id FROM retest_items WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(source.as_deref(), Some("qq1"));

        // 同实体再答错：仍只有一行，streak 归零，due 重新 +2 天。
        let later = now + 3 * 86_400_000;
        apply_answer(&conn, &choice_answer("qa2", "qq2", false), later).unwrap();
        assert_eq!(retest_count(&conn), 1);
        let (status, streak, due_at, _, _) = retest_row(&conn, &id);
        assert_eq!(status, "open");
        assert_eq!(streak, 0);
        assert_eq!(due_at, later + RETEST_INTERVAL_MS);

        // 重复提交同一作答不重复建行。
        apply_answer(&conn, &choice_answer("qa1", "qq1", false), later).unwrap();
        assert_eq!(retest_count(&conn), 1);
    }

    #[test]
    fn retest_streak_closes_after_two_correct_answers() {
        let conn = memory_db();
        seed_attempt(&conn);
        seed_extra_question(&conn, "qq2", "qa2", Some("qq1"));
        let now = 1_700_000_000_000i64;
        apply_answer(&conn, &choice_answer("qa1", "qq1", false), now).unwrap();
        let id: String = conn
            .query_row("SELECT id FROM retest_items", [], |row| row.get(0))
            .unwrap();

        let first = retest_apply_locked(
            &conn,
            &RetestApplyInput {
                item_id: id.clone(),
                correct: true,
            },
            now + 2 * 86_400_000,
        )
        .unwrap();
        assert_eq!(first.streak, 1);
        assert_eq!(first.status, "open");
        assert!(!first.closed);
        assert_eq!(first.due_at, now + 4 * 86_400_000);

        let second = retest_apply_locked(
            &conn,
            &RetestApplyInput {
                item_id: id.clone(),
                correct: true,
            },
            now + 4 * 86_400_000,
        )
        .unwrap();
        assert_eq!(second.streak, 2);
        assert_eq!(second.status, "closed");
        assert!(second.closed);

        let (status, streak, _, _, answered) = retest_row(&conn, &id);
        assert_eq!(status, "closed");
        assert_eq!(streak, 2);
        assert_eq!(answered, 1);

        // 关闭后再作答被拒绝，不产生新证据。
        assert!(retest_apply_locked(
            &conn,
            &RetestApplyInput {
                item_id: id.clone(),
                correct: true
            },
            now + 5 * 86_400_000,
        )
        .is_err());
        let evidence: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM mastery_evidence WHERE source_type = 'variant_retest'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(evidence, 2);
    }

    #[test]
    fn retest_wrong_resets_streak_and_reopens() {
        let conn = memory_db();
        seed_attempt(&conn);
        let now = 1_700_000_000_000i64;
        apply_answer(&conn, &choice_answer("qa1", "qq1", false), now).unwrap();
        let id: String = conn
            .query_row("SELECT id FROM retest_items", [], |row| row.get(0))
            .unwrap();
        retest_apply_locked(
            &conn,
            &RetestApplyInput {
                item_id: id.clone(),
                correct: true,
            },
            now + 86_400_000,
        )
        .unwrap();
        let back = retest_apply_locked(
            &conn,
            &RetestApplyInput {
                item_id: id.clone(),
                correct: false,
            },
            now + 2 * 86_400_000,
        )
        .unwrap();
        assert_eq!(back.streak, 0);
        assert_eq!(back.status, "open");
        assert_eq!(back.due_at, now + 4 * 86_400_000);
    }

    #[test]
    fn retest_daily_cap_and_stale_filter() {
        let conn = memory_db();
        seed_book_entity(&conn);
        let now = 1_700_000_000_000i64;
        for index in 2..=6 {
            conn.execute(
                "INSERT INTO entities (id, canonical_name, type, created_at, updated_at)
                 VALUES (?1, ?2, 'concept', 0, 0)",
                params![format!("e{index}"), format!("概念 {index}")],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO retest_items (id, entity_id, book_id, due_at, streak, status, stale,
                    created_at, updated_at)
                 VALUES (?1, ?2, 'b1', ?3, 0, 'open', 0, 0, 0)",
                params![
                    format!("rt{index}"),
                    format!("e{index}"),
                    now - index * 60_000
                ],
            )
            .unwrap();
        }
        // 到期超过 7 天：扫描后置 stale 并退出队列。
        conn.execute(
            "INSERT INTO retest_items (id, entity_id, book_id, due_at, streak, status, stale,
                created_at, updated_at)
             VALUES ('rt_stale', 'e1', 'b1', ?1, 0, 'open', 0, 0, 0)",
            params![now - RETEST_STALE_MS - 86_400_000],
        )
        .unwrap();

        let list = retest_due_locked(&conn, None, 2, now).unwrap();
        assert_eq!(list.items.len(), 2);
        assert_eq!(list.daily_cap, 2);
        assert_eq!(list.answered_today, 0);
        assert_eq!(list.stale_excluded, 1);
        let (stale, _): (i64, i64) = conn
            .query_row(
                "SELECT stale, status = 'open' FROM retest_items WHERE id = 'rt_stale'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(stale, 1);

        // 当天答了两条后不再追加。
        for item in &list.items {
            retest_apply_locked(
                &conn,
                &RetestApplyInput {
                    item_id: item.id.clone(),
                    correct: true,
                },
                now,
            )
            .unwrap();
        }
        let after = retest_due_locked(&conn, None, 2, now).unwrap();
        assert!(after.items.is_empty());
        assert_eq!(after.answered_today, 2);

        // stale 项再答错：清除 stale，重新进入队列。
        let revived = retest_apply_locked(
            &conn,
            &RetestApplyInput {
                item_id: "rt_stale".into(),
                correct: false,
            },
            now + 1_000,
        )
        .unwrap();
        assert_eq!(revived.status, "open");
        let (stale, status): (i64, String) = conn
            .query_row(
                "SELECT stale, status FROM retest_items WHERE id = 'rt_stale'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(stale, 0);
        assert_eq!(status, "open");
    }

    #[test]
    fn retest_never_touches_review_items_due_at() {
        let conn = memory_db();
        seed_attempt(&conn);
        let now = 1_700_000_000_000i64;
        conn.execute(
            "INSERT INTO review_items (id, entity_id, book_id, state, due_at, interval_days,
                ease, reps, lapses, fsrs_json, params_version, paused, updated_at, deleted_at)
             VALUES ('r1', 'e1', 'b1', 'review', ?1, 5, 2.5, 3, 0, '{\"stability\":1}', 1, 0, 0, NULL)",
            params![now + 5 * 86_400_000],
        )
        .unwrap();
        apply_answer(&conn, &choice_answer("qa1", "qq1", false), now).unwrap();
        let id: String = conn
            .query_row("SELECT id FROM retest_items", [], |row| row.get(0))
            .unwrap();
        retest_apply_locked(
            &conn,
            &RetestApplyInput {
                item_id: id.clone(),
                correct: true,
            },
            now + 86_400_000,
        )
        .unwrap();
        retest_apply_locked(
            &conn,
            &RetestApplyInput {
                item_id: id,
                correct: false,
            },
            now + 2 * 86_400_000,
        )
        .unwrap();
        let (due_at, reps, fsrs): (i64, i64, String) = conn
            .query_row(
                "SELECT due_at, reps, fsrs_json FROM review_items WHERE id = 'r1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(due_at, now + 5 * 86_400_000);
        assert_eq!(reps, 3);
        assert_eq!(fsrs, "{\"stability\":1}");
    }

    #[test]
    fn calibration_buckets_need_five_samples() {
        let conn = memory_db();
        seed_attempt(&conn);
        let now = 1_700_000_000_000i64;
        for index in 0..5 {
            conn.execute(
                "INSERT INTO quiz_answers (id, attempt_id, question_id, response_json, correct,
                    predicted_confidence, created_at)
                 VALUES (?1, 'qa1', 'qq1', '{}', ?2, 0.9, ?3)",
                params![
                    format!("a{index}"),
                    if index < 4 { 1 } else { 0 },
                    now + index
                ],
            )
            .unwrap();
        }
        for index in 0..2 {
            conn.execute(
                "INSERT INTO quiz_answers (id, attempt_id, question_id, response_json, correct,
                    predicted_confidence, created_at)
                 VALUES (?1, 'qa1', 'qq1', '{}', 1, 0.3, ?2)",
                params![format!("low{index}"), now + 10 + index],
            )
            .unwrap();
        }

        let result = calibration_locked(&conn, None).unwrap();
        assert_eq!(result.samples, 7);
        assert!(!result.insufficient);
        let high = &result.buckets[0];
        assert_eq!(high.bucket, "0.9");
        assert_eq!(high.samples, 5);
        assert_eq!(high.correct, 4);
        assert!(high.sufficient);
        assert!((high.accuracy.unwrap() - 0.8).abs() < 1e-9);
        let low = &result.buckets[2];
        assert_eq!(low.samples, 2);
        assert!(!low.sufficient);
        assert_eq!(low.accuracy, None);
        assert_eq!(result.overconfident, 1);
        assert_eq!(result.underconfident, 2);

        // 数据不足：只报 insufficient，不给正确率。
        let empty = calibration_locked(&conn, Some("b-missing")).unwrap();
        assert!(empty.insufficient);
        assert_eq!(empty.samples, 0);
        assert!(empty.buckets.iter().all(|row| row.accuracy.is_none()));
    }
}

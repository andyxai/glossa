use super::time::now_millis;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiLedgerEntry {
    pub id: String,
    pub plugin_id: String,
    pub task: String,
    pub provider: String,
    pub model: String,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cost: f64,
    pub currency: String,
    pub run_id: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewAiLedgerEntry {
    pub id: String,
    pub plugin_id: String,
    pub task: String,
    pub provider: String,
    pub model: String,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cost: f64,
    #[serde(default)]
    pub run_id: Option<String>,
    #[serde(default)]
    pub created_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiUsageSummary {
    pub spent_today_cny: f64,
    pub spent_month_cny: f64,
    pub requests_today: i64,
    pub requests_month: i64,
}

pub(super) const AI_TASKS: [&str; 9] = [
    "qa",
    "compile",
    "translate",
    "embed",
    "quiz",
    "grade",
    "feynman",
    "socratic",
    "output",
];

fn valid_ledger_text(value: &str, field: &str) -> Result<(), String> {
    if value.trim().is_empty() || value.chars().count() > 128 || value.contains('\0') {
        return Err(format!("{field} 非法"));
    }
    Ok(())
}

/** 账本只记录白名单字段；同 id 重复写入视为同一计费事件，不重复累加。 */
pub fn record_ai_ledger(conn: &Connection, entry: &NewAiLedgerEntry) -> Result<bool, String> {
    let created_at = validate_ledger_entry(entry)?;
    insert_ledger_row(conn, entry, created_at, true)
}

fn validate_ledger_entry(entry: &NewAiLedgerEntry) -> Result<i64, String> {
    if !AI_TASKS.contains(&entry.task.as_str()) {
        return Err("账本任务类型非法".to_string());
    }
    valid_ledger_text(&entry.plugin_id, "pluginId")?;
    valid_ledger_text(&entry.provider, "provider")?;
    valid_ledger_text(&entry.model, "model")?;
    if entry.id.trim().is_empty() || entry.id.len() > 128 {
        return Err("账本 id 非法".to_string());
    }
    if entry.input_tokens < 0
        || entry.output_tokens < 0
        || !entry.cost.is_finite()
        || entry.cost < 0.0
    {
        return Err("账本数值非法".to_string());
    }
    Ok(entry.created_at.unwrap_or_else(now_millis))
}

fn insert_ledger_row(
    conn: &Connection,
    entry: &NewAiLedgerEntry,
    created_at: i64,
    usage_known: bool,
) -> Result<bool, String> {
    let changed = conn
        .execute(
            "INSERT OR IGNORE INTO ai_ledger
             (id, plugin_id, task, provider, model, input_tokens, output_tokens, cost, currency, run_id, created_at, usage_known)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'CNY', ?9, ?10, ?11)",
            params![
                entry.id,
                entry.plugin_id,
                entry.task,
                entry.provider,
                entry.model,
                entry.input_tokens.max(0),
                entry.output_tokens.max(0),
                entry.cost,
                entry.run_id,
                created_at,
                i64::from(usage_known),
            ],
        )
        .map_err(|error| format!("写入账本失败：{error}"))?;
    Ok(changed == 1)
}

fn default_budget_owner() -> String {
    "app".to_string()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetReserveInput {
    /// 调用 id；重试复用同一 id，不重复占用额度。
    pub id: String,
    #[serde(default = "default_budget_owner")]
    pub owner: String,
    pub task: String,
    pub provider: String,
    pub model: String,
    #[serde(default)]
    pub estimated_calls: Option<i64>,
    /// 0 表示不限；本地模型由调用方传 0。
    #[serde(default)]
    pub daily_limit: Option<i64>,
    #[serde(default)]
    pub ttl_ms: Option<i64>,
    #[serde(default)]
    pub now_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetReservation {
    pub id: String,
    pub owner: String,
    pub task: String,
    pub provider: String,
    pub model: String,
    pub status: String,
    pub estimated_calls: i64,
    pub requests_today: i64,
    pub daily_limit: i64,
    pub created_at: i64,
    pub expires_at: i64,
}

const BUDGET_DEFAULT_TTL_MS: i64 = 10 * 60 * 1000;
const BUDGET_MAX_TTL_MS: i64 = 60 * 60 * 1000;
const BUDGET_MAX_CALLS: i64 = 16;

/// 当日已占额度 = 已结算账本条数 + 在途/过期预留；结算过的预留只按账本计一次。
const BUDGET_USED_SQL: &str = "SELECT
        (SELECT COUNT(*) FROM ai_ledger
         WHERE date(created_at / 1000, 'unixepoch', 'localtime') =
               date(?2 / 1000, 'unixepoch', 'localtime'))
      + (SELECT COALESCE(SUM(estimated_calls), 0) FROM ai_budget_reservations
         WHERE owner = ?1 AND status IN ('reserved', 'expired')
           AND date(created_at / 1000, 'unixepoch', 'localtime') =
               date(?2 / 1000, 'unixepoch', 'localtime'))";

fn budget_used_today(conn: &Connection, owner: &str, now: i64) -> Result<i64, String> {
    conn.query_row(BUDGET_USED_SQL, params![owner, now], |row| row.get(0))
        .map_err(|error| format!("统计预算占用失败：{error}"))
}

/**
 * 原子预留：同一事务内清理过期预留、统计当日占用并落预留行。
 * 并发调用只有一个能越过日限额，插件多实例共享同一 owner。
 */
pub fn ai_budget_reserve(
    conn: &Connection,
    input: &BudgetReserveInput,
) -> Result<BudgetReservation, String> {
    if !AI_TASKS.contains(&input.task.as_str()) {
        return Err("预算预留任务类型非法".to_string());
    }
    valid_ledger_text(&input.id, "id")?;
    valid_ledger_text(&input.owner, "owner")?;
    valid_ledger_text(&input.provider, "provider")?;
    valid_ledger_text(&input.model, "model")?;
    let calls = input.estimated_calls.unwrap_or(1);
    if calls <= 0 || calls > BUDGET_MAX_CALLS {
        return Err(format!("预算预留次数非法（1-{BUDGET_MAX_CALLS}）"));
    }
    let daily_limit = input.daily_limit.unwrap_or(0);
    if daily_limit < 0 {
        return Err("预算上限非法".to_string());
    }
    let now = input
        .now_ms
        .filter(|value| *value > 0)
        .unwrap_or_else(now_millis);
    let ttl = input
        .ttl_ms
        .unwrap_or(BUDGET_DEFAULT_TTL_MS)
        .clamp(1_000, BUDGET_MAX_TTL_MS);

    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启预算事务失败：{error}"))?;
    tx.execute(
        "UPDATE ai_budget_reservations
         SET status = 'expired', usage_known = 0, settled_at = ?2
         WHERE owner = ?1 AND status = 'reserved' AND expires_at <= ?2",
        params![input.owner, now],
    )
    .map_err(|error| format!("清理过期预留失败：{error}"))?;

    if let Some(existing) = tx
        .query_row(
            "SELECT owner, status, estimated_calls, created_at, expires_at
             FROM ai_budget_reservations WHERE id = ?1",
            params![input.id],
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
        .map_err(|error| format!("读取预算预留失败：{error}"))?
    {
        if existing.0 != input.owner {
            return Err("IDEMPOTENCY_CONFLICT: 预留 id 已被其他预算归属占用".to_string());
        }
        let used = budget_used_today(&tx, &input.owner, now)?;
        tx.commit()
            .map_err(|error| format!("提交预算事务失败：{error}"))?;
        return Ok(BudgetReservation {
            id: input.id.clone(),
            owner: existing.0,
            task: input.task.clone(),
            provider: input.provider.clone(),
            model: input.model.clone(),
            status: existing.1,
            estimated_calls: existing.2,
            requests_today: used,
            daily_limit,
            created_at: existing.3,
            expires_at: existing.4,
        });
    }

    let used = budget_used_today(&tx, &input.owner, now)?;
    if daily_limit > 0 && used + calls > daily_limit {
        return Err(format!(
            "BUDGET_EXCEEDED: 今日模型调用次数不足（已用 {used}，上限 {daily_limit}）"
        ));
    }

    tx.execute(
        "INSERT INTO ai_budget_reservations
         (id, owner, task, provider, model, estimated_calls, status, usage_known, settlement_id, created_at, expires_at, settled_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'reserved', 1, NULL, ?7, ?8, NULL)",
        params![
            input.id,
            input.owner,
            input.task,
            input.provider,
            input.model,
            calls,
            now,
            now + ttl
        ],
    )
    .map_err(|error| format!("写入预算预留失败：{error}"))?;
    tx.commit()
        .map_err(|error| format!("提交预算事务失败：{error}"))?;

    Ok(BudgetReservation {
        id: input.id.clone(),
        owner: input.owner.clone(),
        task: input.task.clone(),
        provider: input.provider.clone(),
        model: input.model.clone(),
        status: "reserved".to_string(),
        estimated_calls: calls,
        requests_today: used + calls,
        daily_limit,
        created_at: now,
        expires_at: now + ttl,
    })
}

/**
 * 结算预留：写入实际用量账本并标记 settled。同一预留重复结算只记一次账；
 * 服务未返回 usage 时调用方传 `usage_known=false`，仍占一次请求但不虚构金额。
 */
pub fn ai_budget_settle(
    conn: &Connection,
    reservation_id: &str,
    entry: &NewAiLedgerEntry,
    usage_known: bool,
) -> Result<bool, String> {
    let created_at = validate_ledger_entry(entry)?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启结算事务失败：{error}"))?;
    let status: Option<String> = tx
        .query_row(
            "SELECT status FROM ai_budget_reservations WHERE id = ?1",
            params![reservation_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("读取预算预留失败：{error}"))?;
    match status.as_deref() {
        None => return Err("预算预留不存在".to_string()),
        Some("settled") => {
            tx.commit()
                .map_err(|error| format!("提交结算事务失败：{error}"))?;
            return Ok(false);
        }
        Some("released") => return Err("预算预留已释放，不能结算".to_string()),
        Some(_) => {}
    }
    let inserted = insert_ledger_row(&tx, entry, created_at, usage_known)?;
    tx.execute(
        "UPDATE ai_budget_reservations
         SET status = 'settled', usage_known = ?2, settlement_id = ?3, settled_at = ?4
         WHERE id = ?1",
        params![reservation_id, i64::from(usage_known), entry.id, created_at],
    )
    .map_err(|error| format!("结算预算预留失败：{error}"))?;
    tx.commit()
        .map_err(|error| format!("提交结算事务失败：{error}"))?;
    Ok(inserted)
}

/// 执行前取消才释放额度；已结算或已过期的预留不因释放而回滚。
pub fn ai_budget_release(conn: &Connection, reservation_id: &str) -> Result<bool, String> {
    let changed = conn
        .execute(
            "UPDATE ai_budget_reservations
             SET status = 'released', usage_known = 1, settled_at = ?2
             WHERE id = ?1 AND status = 'reserved'",
            params![reservation_id, now_millis()],
        )
        .map_err(|error| format!("释放预算预留失败：{error}"))?;
    Ok(changed == 1)
}

pub fn ai_ledger_usage(conn: &Connection, now_ms: i64) -> Result<AiUsageSummary, String> {
    let now_ms = if now_ms > 0 { now_ms } else { 0 };
    let mut summary = conn
        .query_row(
            "SELECT
                COALESCE(SUM(CASE WHEN date(created_at / 1000, 'unixepoch', 'localtime') =
                    date(?1 / 1000, 'unixepoch', 'localtime') THEN cost END), 0),
                COALESCE(SUM(CASE WHEN strftime('%Y-%m', created_at / 1000, 'unixepoch', 'localtime') =
                    strftime('%Y-%m', ?1 / 1000, 'unixepoch', 'localtime') THEN cost END), 0),
                COALESCE(SUM(CASE WHEN date(created_at / 1000, 'unixepoch', 'localtime') =
                    date(?1 / 1000, 'unixepoch', 'localtime') THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN strftime('%Y-%m', created_at / 1000, 'unixepoch', 'localtime') =
                    strftime('%Y-%m', ?1 / 1000, 'unixepoch', 'localtime') THEN 1 ELSE 0 END), 0)
             FROM ai_ledger",
            params![now_ms],
            |row| {
                Ok(AiUsageSummary {
                    spent_today_cny: row.get(0)?,
                    spent_month_cny: row.get(1)?,
                    requests_today: row.get(2)?,
                    requests_month: row.get(3)?,
                })
            },
        )
        .map_err(|error| format!("汇总账本失败：{error}"))?;
    // 在途与过期预留尚未落账，但额度已被占用；过期按 unknown 计一次请求，不虚构金额。
    let (pending_today, pending_month): (i64, i64) = conn
        .query_row(
            "SELECT
                COALESCE(SUM(CASE WHEN date(created_at / 1000, 'unixepoch', 'localtime') =
                    date(?1 / 1000, 'unixepoch', 'localtime') THEN estimated_calls ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN strftime('%Y-%m', created_at / 1000, 'unixepoch', 'localtime') =
                    strftime('%Y-%m', ?1 / 1000, 'unixepoch', 'localtime') THEN estimated_calls ELSE 0 END), 0)
             FROM ai_budget_reservations
             WHERE status IN ('reserved', 'expired')",
            params![now_ms],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| format!("汇总预算预留失败：{error}"))?;
    summary.requests_today += pending_today;
    summary.requests_month += pending_month;
    Ok(summary)
}

pub fn list_ai_ledger(conn: &Connection, limit: usize) -> Result<Vec<AiLedgerEntry>, String> {
    let limit = limit.clamp(1, 200) as i64;
    let mut statement = conn
        .prepare(
            "SELECT id, plugin_id, task, provider, model, input_tokens, output_tokens,
                    cost, currency, run_id, created_at
             FROM ai_ledger ORDER BY created_at DESC LIMIT ?1",
        )
        .map_err(|error| format!("准备账本查询失败：{error}"))?;
    let rows = statement
        .query_map(params![limit], |row| {
            Ok(AiLedgerEntry {
                id: row.get(0)?,
                plugin_id: row.get(1)?,
                task: row.get(2)?,
                provider: row.get(3)?,
                model: row.get(4)?,
                input_tokens: row.get(5)?,
                output_tokens: row.get(6)?,
                cost: row.get(7)?,
                currency: row.get(8)?,
                run_id: row.get(9)?,
                created_at: row.get(10)?,
            })
        })
        .map_err(|error| format!("查询账本失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取账本失败：{error}"))
}

#[cfg(test)]
#[path = "tests/budget.rs"]
mod tests;

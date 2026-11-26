use super::time::now_millis;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const MAX_ASSISTANT_CONTENT: usize = 256 * 1024;
const MAX_ASSISTANT_UI: usize = 64 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantSession {
    pub id: String,
    pub scope: String,
    pub book_id: Option<String>,
    pub title: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantMessage {
    pub id: String,
    pub session_id: String,
    pub parent_id: Option<String>,
    pub role: String,
    pub content_json: String,
    pub ui_json: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewAssistantMessage {
    pub id: String,
    pub session_id: String,
    pub parent_id: Option<String>,
    pub role: String,
    pub content_json: String,
    pub ui_json: Option<String>,
}

/// 会话摘要（episodic）。一个会话只保留最近一次覆盖范围，旧范围由新摘要取代。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantEpisode {
    pub session_id: String,
    pub covered_until: String,
    pub covered_count: i64,
    pub source_hash: String,
    pub summary: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertAssistantEpisode {
    pub session_id: String,
    pub covered_until: String,
    pub covered_count: i64,
    pub source_hash: String,
    pub summary: String,
    pub updated_at: i64,
}

/// 跨会话事实/偏好（semantic）。source_message_id 便于回溯与删除。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantMemory {
    pub id: String,
    pub scope: String,
    pub book_id: Option<String>,
    pub kind: String,
    pub content: String,
    pub source_session_id: Option<String>,
    pub source_message_id: Option<String>,
    pub confidence: f64,
    pub status: String,
    pub created_at: i64,
    pub last_used_at: Option<i64>,
    pub use_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertAssistantMemory {
    pub id: String,
    pub scope: String,
    pub book_id: Option<String>,
    pub kind: String,
    pub content: String,
    pub source_session_id: Option<String>,
    pub source_message_id: Option<String>,
    pub confidence: f64,
    pub created_at: i64,
}

fn row_to_assistant_session(row: &rusqlite::Row<'_>) -> rusqlite::Result<AssistantSession> {
    Ok(AssistantSession {
        id: row.get(0)?,
        scope: row.get(1)?,
        book_id: row.get(2)?,
        title: row.get(3)?,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
    })
}

pub fn ensure_assistant_session(
    conn: &Connection,
    id: &str,
    scope: &str,
    book_id: Option<&str>,
    title: Option<&str>,
) -> Result<AssistantSession, String> {
    if id.is_empty() || id.len() > 128 {
        return Err("会话 id 非法".to_string());
    }
    let scope = if scope == "library" {
        "library"
    } else {
        "book"
    };
    let book_id = if scope == "library" { None } else { book_id };
    if scope == "book" && book_id.is_none() {
        return Err("书内会话必须关联书籍".to_string());
    }
    if let Some(book_id) = book_id {
        let exists: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM active_books WHERE id = ?1",
                params![book_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("校验书籍失败：{error}"))?;
        if exists.is_none() {
            return Err("书籍不存在".to_string());
        }
    }
    let now = now_millis();
    conn.execute(
        "INSERT INTO assistant_sessions (id, scope, book_id, title, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5)
         ON CONFLICT(id) DO UPDATE SET
           title = COALESCE(excluded.title, assistant_sessions.title),
           updated_at = excluded.updated_at",
        params![id, scope, book_id, title, now],
    )
    .map_err(|error| format!("写入会话失败：{error}"))?;
    conn.query_row(
        "SELECT id, scope, book_id, title, created_at, updated_at
         FROM assistant_sessions WHERE id = ?1",
        params![id],
        row_to_assistant_session,
    )
    .map_err(|error| format!("读取会话失败：{error}"))
}

pub fn append_assistant_message(
    conn: &Connection,
    input: &NewAssistantMessage,
) -> Result<AssistantMessage, String> {
    if !matches!(
        input.role.as_str(),
        "user" | "assistant" | "tool" | "summary"
    ) {
        return Err("消息角色非法".to_string());
    }
    if input.id.is_empty() || input.id.len() > 128 {
        return Err("消息 id 非法".to_string());
    }
    if input.content_json.len() > MAX_ASSISTANT_CONTENT {
        return Err("消息内容过长".to_string());
    }
    if input
        .ui_json
        .as_ref()
        .is_some_and(|ui| ui.len() > MAX_ASSISTANT_UI)
    {
        return Err("消息界面数据过长".to_string());
    }
    let session: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM assistant_sessions WHERE id = ?1",
            params![input.session_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("校验会话失败：{error}"))?;
    if session.is_none() {
        return Err("会话不存在".to_string());
    }
    if let Some(parent_id) = &input.parent_id {
        let parent: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM assistant_messages WHERE id = ?1 AND session_id = ?2",
                params![parent_id, input.session_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("校验父消息失败：{error}"))?;
        if parent.is_none() {
            return Err("父消息不存在".to_string());
        }
    }
    let now = now_millis();
    conn.execute(
        "INSERT INTO assistant_messages
         (id, session_id, parent_id, role, content_json, ui_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            input.id,
            input.session_id,
            input.parent_id,
            input.role,
            input.content_json,
            input.ui_json,
            now
        ],
    )
    .map_err(|error| format!("写入消息失败：{error}"))?;
    conn.execute(
        "UPDATE assistant_sessions SET updated_at = ?2 WHERE id = ?1",
        params![input.session_id, now],
    )
    .map_err(|error| format!("更新会话时间失败：{error}"))?;
    Ok(AssistantMessage {
        id: input.id.clone(),
        session_id: input.session_id.clone(),
        parent_id: input.parent_id.clone(),
        role: input.role.clone(),
        content_json: input.content_json.clone(),
        ui_json: input.ui_json.clone(),
        created_at: now,
    })
}

pub fn list_assistant_messages(
    conn: &Connection,
    session_id: &str,
    limit: usize,
) -> Result<Vec<AssistantMessage>, String> {
    let limit = limit.clamp(1, 2000) as i64;
    // 取最近 limit 条再翻回正序：长会话下按升序截断会把最新的消息丢掉，
    // 记忆巩固的空闲判定与历史恢复都会拿到过期数据。
    // created_at 同毫秒时用 rowid 定序，避免 id 字典序把助手消息排到用户消息前。
    let mut statement = conn
        .prepare(
            "SELECT id, session_id, parent_id, role, content_json, ui_json, created_at
             FROM assistant_messages
             WHERE session_id = ?1
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?2",
        )
        .map_err(|error| format!("准备读取消息失败：{error}"))?;
    let rows = statement
        .query_map(params![session_id, limit], |row| {
            Ok(AssistantMessage {
                id: row.get(0)?,
                session_id: row.get(1)?,
                parent_id: row.get(2)?,
                role: row.get(3)?,
                content_json: row.get(4)?,
                ui_json: row.get(5)?,
                created_at: row.get(6)?,
            })
        })
        .map_err(|error| format!("读取消息失败：{error}"))?;
    let mut messages = rows
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取消息失败：{error}"))?;
    messages.reverse();
    Ok(messages)
}

const MAX_MODE_STATE: usize = 16 * 1024;

fn row_to_assistant_memory(row: &rusqlite::Row<'_>) -> rusqlite::Result<AssistantMemory> {
    Ok(AssistantMemory {
        id: row.get(0)?,
        scope: row.get(1)?,
        book_id: row.get(2)?,
        kind: row.get(3)?,
        content: row.get(4)?,
        source_session_id: row.get(5)?,
        source_message_id: row.get(6)?,
        confidence: row.get(7)?,
        status: row.get(8)?,
        created_at: row.get(9)?,
        last_used_at: row.get(10)?,
        use_count: row.get(11)?,
    })
}

pub fn get_assistant_episode(
    conn: &Connection,
    session_id: &str,
) -> Result<Option<AssistantEpisode>, String> {
    conn.query_row(
        "SELECT session_id, covered_until, covered_count, source_hash, summary, updated_at
         FROM assistant_episodes WHERE session_id = ?1",
        params![session_id],
        |row| {
            Ok(AssistantEpisode {
                session_id: row.get(0)?,
                covered_until: row.get(1)?,
                covered_count: row.get(2)?,
                source_hash: row.get(3)?,
                summary: row.get(4)?,
                updated_at: row.get(5)?,
            })
        },
    )
    .optional()
    .map_err(|error| format!("读取会话摘要失败：{error}"))
}

pub fn upsert_assistant_episode(
    conn: &Connection,
    episode: &UpsertAssistantEpisode,
) -> Result<AssistantEpisode, String> {
    conn.execute(
        "INSERT INTO assistant_episodes
            (session_id, covered_until, covered_count, source_hash, summary, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(session_id) DO UPDATE SET
            covered_until = excluded.covered_until,
            covered_count = excluded.covered_count,
            source_hash = excluded.source_hash,
            summary = excluded.summary,
            updated_at = excluded.updated_at",
        params![
            episode.session_id,
            episode.covered_until,
            episode.covered_count,
            episode.source_hash,
            episode.summary,
            episode.updated_at,
        ],
    )
    .map_err(|error| format!("写入会话摘要失败：{error}"))?;
    Ok(AssistantEpisode {
        session_id: episode.session_id.clone(),
        covered_until: episode.covered_until.clone(),
        covered_count: episode.covered_count,
        source_hash: episode.source_hash.clone(),
        summary: episode.summary.clone(),
        updated_at: episode.updated_at,
    })
}

pub fn list_assistant_memories(
    conn: &Connection,
    scope: &str,
    book_id: Option<&str>,
    limit: usize,
) -> Result<Vec<AssistantMemory>, String> {
    let limit = limit.clamp(1, 50) as i64;
    let mut statement = conn
        .prepare(
            "SELECT id, scope, book_id, kind, content, source_session_id, source_message_id,
                    confidence, status, created_at, last_used_at, use_count
             FROM assistant_memories
             WHERE scope = ?1 AND status = 'active'
               AND ((?1 = 'library' AND book_id IS NULL) OR (?1 = 'book' AND book_id = ?2))
             ORDER BY COALESCE(last_used_at, created_at) DESC, id
             LIMIT ?3",
        )
        .map_err(|error| format!("准备读取助手记忆失败：{error}"))?;
    let rows = statement
        .query_map(params![scope, book_id, limit], row_to_assistant_memory)
        .map_err(|error| format!("读取助手记忆失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取助手记忆失败：{error}"))
}

/// 已删除的记忆正文：巩固时用于阻止同一内容被重新抽取。
pub fn list_deleted_assistant_memories(
    conn: &Connection,
    scope: &str,
    book_id: Option<&str>,
    limit: usize,
) -> Result<Vec<AssistantMemory>, String> {
    let limit = limit.clamp(1, 50) as i64;
    let mut statement = conn
        .prepare(
            "SELECT id, scope, book_id, kind, content, source_session_id, source_message_id,
                    confidence, status, created_at, last_used_at, use_count
             FROM assistant_memories
             WHERE scope = ?1 AND status = 'deleted'
               AND ((?1 = 'library' AND book_id IS NULL) OR (?1 = 'book' AND book_id = ?2))
             ORDER BY created_at DESC, id
             LIMIT ?3",
        )
        .map_err(|error| format!("准备读取已删除助手记忆失败：{error}"))?;
    let rows = statement
        .query_map(params![scope, book_id, limit], row_to_assistant_memory)
        .map_err(|error| format!("读取已删除助手记忆失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取已删除助手记忆失败：{error}"))
}

pub fn upsert_assistant_memory(
    conn: &Connection,
    memory: &UpsertAssistantMemory,
) -> Result<AssistantMemory, String> {
    if memory.scope == "book" && memory.book_id.as_deref().unwrap_or("").is_empty() {
        return Err("书内记忆必须带 bookId".to_string());
    }
    if memory.scope != "book" && memory.scope != "library" {
        return Err("记忆作用域只能是 book 或 library".to_string());
    }
    conn.execute(
        "INSERT INTO assistant_memories
            (id, scope, book_id, kind, content, source_session_id, source_message_id,
             confidence, status, created_at, last_used_at, use_count)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'active', ?9, NULL, 0)
         ON CONFLICT(id) DO UPDATE SET
            content = excluded.content,
            confidence = excluded.confidence,
            source_session_id = excluded.source_session_id,
            source_message_id = excluded.source_message_id,
            status = 'active'",
        params![
            memory.id,
            memory.scope,
            memory.book_id,
            memory.kind,
            memory.content,
            memory.source_session_id,
            memory.source_message_id,
            memory.confidence,
            memory.created_at,
        ],
    )
    .map_err(|error| format!("写入助手记忆失败：{error}"))?;
    conn.query_row(
        "SELECT id, scope, book_id, kind, content, source_session_id, source_message_id,
                confidence, status, created_at, last_used_at, use_count
         FROM assistant_memories WHERE id = ?1",
        params![memory.id],
        row_to_assistant_memory,
    )
    .map_err(|error| format!("读回助手记忆失败：{error}"))
}

pub fn delete_assistant_memory(conn: &Connection, id: &str) -> Result<(), String> {
    // 软删除：保留正文用于抑制重新抽取；注入与列表只认 active。
    let source_session: Option<String> = conn
        .query_row(
            "SELECT source_session_id FROM assistant_memories WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("读取助手记忆来源失败：{error}"))?;
    conn.execute(
        "UPDATE assistant_memories SET status = 'deleted' WHERE id = ?1",
        params![id],
    )
    .map_err(|error| format!("删除助手记忆失败：{error}"))?;
    if let Some(session_id) = source_session {
        // 旧摘要可能仍含这条偏好；清掉后由下一轮按删除内容重新生成。
        conn.execute(
            "DELETE FROM assistant_episodes WHERE session_id = ?1",
            params![session_id],
        )
        .map_err(|error| format!("清理助手会话摘要失败：{error}"))?;
    }
    Ok(())
}

pub fn touch_assistant_memories(
    conn: &Connection,
    ids: &[String],
    now: i64,
) -> Result<usize, String> {
    let mut updated = 0;
    let mut statement = conn
        .prepare(
            "UPDATE assistant_memories
             SET last_used_at = ?2, use_count = use_count + 1
             WHERE id = ?1 AND status = 'active'",
        )
        .map_err(|error| format!("准备更新记忆使用记录失败：{error}"))?;
    for id in ids {
        updated += statement
            .execute(params![id, now])
            .map_err(|error| format!("更新记忆使用记录失败：{error}"))?;
    }
    Ok(updated)
}

pub fn archive_stale_assistant_memories(
    conn: &Connection,
    before: i64,
    max_use: i64,
) -> Result<usize, String> {
    conn.execute(
        "UPDATE assistant_memories
         SET status = 'archived'
         WHERE status = 'active'
           AND use_count <= ?2
           AND COALESCE(last_used_at, created_at) < ?1",
        params![before, max_use],
    )
    .map_err(|error| format!("归档过期助手记忆失败：{error}"))
}

/// 苏格拉底轮次 / 费曼维度存在会话上，跨进程按会话读回。
pub fn get_assistant_session_mode_state(
    conn: &Connection,
    session_id: &str,
) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT mode_state_json FROM assistant_sessions WHERE id = ?1",
        params![session_id],
        |row| row.get::<_, Option<String>>(0),
    )
    .optional()
    .map_err(|error| format!("读取模式状态失败：{error}"))?
    .ok_or_else(|| "会话不存在".to_string())
}

pub fn set_assistant_session_mode_state(
    conn: &Connection,
    session_id: &str,
    state_json: Option<&str>,
) -> Result<(), String> {
    if let Some(json) = state_json {
        if json.len() > MAX_MODE_STATE {
            return Err("模式状态过长".to_string());
        }
        serde_json::from_str::<Value>(json).map_err(|_| "模式状态不是合法 JSON".to_string())?;
    }
    let changed = conn
        .execute(
            "UPDATE assistant_sessions SET mode_state_json = ?2, updated_at = ?3 WHERE id = ?1",
            params![session_id, state_json, now_millis()],
        )
        .map_err(|error| format!("写入模式状态失败：{error}"))?;
    if changed == 0 {
        return Err("会话不存在".to_string());
    }
    Ok(())
}

#[cfg(test)]
#[path = "tests/assistant.rs"]
mod tests;

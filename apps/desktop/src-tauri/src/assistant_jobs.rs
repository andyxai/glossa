use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

/// 自动重试上限；达到后保留一行 failed，不再被到期查询捞出。
pub const MAX_CONSOLIDATION_ATTEMPTS: i64 = 3;

/// 记忆补算任务：每会话至多一行，成功后直接删除。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsolidationJob {
    pub session_id: String,
    pub book_id: Option<String>,
    pub scope: String,
    pub due_at: i64,
    pub attempts: i64,
    pub last_error: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsolidationStats {
    /// 还会自动重试的会话数。
    pub pending: i64,
    /// 已达到重试上限的会话数。
    pub failed: i64,
    pub last_error: Option<String>,
}

/// 同一会话再次入队时覆盖旧任务并清零重试：新内容值得重新补算一次。
pub fn enqueue(
    conn: &Connection,
    session_id: &str,
    book_id: Option<&str>,
    scope: &str,
    due_at: i64,
    now: i64,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO assistant_consolidation_jobs
             (session_id, book_id, scope, due_at, attempts, last_error, updated_at)
         VALUES (?1, ?2, ?3, ?4, 0, NULL, ?5)
         ON CONFLICT(session_id) DO UPDATE SET
             book_id = excluded.book_id,
             scope = excluded.scope,
             due_at = excluded.due_at,
             attempts = 0,
             last_error = NULL,
             updated_at = excluded.updated_at",
        params![session_id, book_id, scope, due_at, now],
    )
    .map_err(|error| format!("写入记忆补算任务失败：{error}"))?;
    Ok(())
}

pub fn list_due(
    conn: &Connection,
    now: i64,
    limit: usize,
    max_attempts: i64,
) -> Result<Vec<ConsolidationJob>, String> {
    let mut statement = conn
        .prepare(
            "SELECT session_id, book_id, scope, due_at, attempts, last_error, updated_at
             FROM assistant_consolidation_jobs
             WHERE due_at <= ?1 AND attempts < ?2
             ORDER BY due_at ASC, session_id ASC
             LIMIT ?3",
        )
        .map_err(|error| format!("读取记忆补算任务失败：{error}"))?;
    let rows = statement
        .query_map(params![now, max_attempts, limit as i64], |row| {
            Ok(ConsolidationJob {
                session_id: row.get(0)?,
                book_id: row.get(1)?,
                scope: row.get(2)?,
                due_at: row.get(3)?,
                attempts: row.get(4)?,
                last_error: row.get(5)?,
                updated_at: row.get(6)?,
            })
        })
        .map_err(|error| format!("查询记忆补算任务失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取记忆补算任务失败：{error}"))
}

pub fn finish(conn: &Connection, session_id: &str) -> Result<(), String> {
    conn.execute(
        "DELETE FROM assistant_consolidation_jobs WHERE session_id = ?1",
        params![session_id],
    )
    .map_err(|error| format!("删除记忆补算任务失败：{error}"))?;
    Ok(())
}

/// 记一次失败并推迟下次尝试；attempts 达到上限后保留行供诊断查看。
pub fn retry(
    conn: &Connection,
    session_id: &str,
    error: &str,
    retry_at: i64,
    now: i64,
) -> Result<(), String> {
    conn.execute(
        "UPDATE assistant_consolidation_jobs
         SET attempts = attempts + 1, last_error = ?2, due_at = ?3, updated_at = ?4
         WHERE session_id = ?1",
        params![session_id, error, retry_at, now],
    )
    .map_err(|format_error| format!("更新记忆补算任务失败：{format_error}"))?;
    Ok(())
}

pub fn stats(conn: &Connection, max_attempts: i64) -> Result<ConsolidationStats, String> {
    let pending: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM assistant_consolidation_jobs WHERE attempts < ?1",
            params![max_attempts],
            |row| row.get(0),
        )
        .map_err(|error| format!("统计记忆补算任务失败：{error}"))?;
    let failed: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM assistant_consolidation_jobs WHERE attempts >= ?1",
            params![max_attempts],
            |row| row.get(0),
        )
        .map_err(|error| format!("统计记忆补算任务失败：{error}"))?;
    let last_error: Option<String> = conn
        .query_row(
            "SELECT last_error FROM assistant_consolidation_jobs
             WHERE attempts >= ?1 AND last_error IS NOT NULL
             ORDER BY updated_at DESC LIMIT 1",
            params![max_attempts],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("读取记忆补算失败原因失败：{error}"))?;
    Ok(ConsolidationStats {
        pending,
        failed,
        last_error,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&conn).unwrap();
        conn
    }

    #[test]
    fn enqueue_keeps_one_row_per_session_and_resets_retries() {
        let conn = db();
        enqueue(&conn, "s1", Some("b1"), "book", 10, 1).unwrap();
        enqueue(&conn, "s1", None, "library", 20, 2).unwrap();
        retry(&conn, "s1", "模型失败", 100, 3).unwrap();
        enqueue(&conn, "s1", Some("b2"), "book", 30, 4).unwrap();

        let jobs = list_due(&conn, 1_000, 10, MAX_CONSOLIDATION_ATTEMPTS).unwrap();
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].session_id, "s1");
        assert_eq!(jobs[0].book_id.as_deref(), Some("b2"));
        assert_eq!(jobs[0].scope, "book");
        assert_eq!(jobs[0].due_at, 30);
        assert_eq!(jobs[0].attempts, 0);
        assert_eq!(jobs[0].last_error, None);
    }

    #[test]
    fn due_query_orders_by_time_and_skips_exhausted_jobs() {
        let conn = db();
        enqueue(&conn, "late", None, "library", 50, 1).unwrap();
        enqueue(&conn, "early", Some("b1"), "book", 20, 1).unwrap();
        enqueue(&conn, "future", None, "library", 5_000, 1).unwrap();

        let due = list_due(&conn, 100, 10, MAX_CONSOLIDATION_ATTEMPTS).unwrap();
        assert_eq!(
            due.iter()
                .map(|job| job.session_id.as_str())
                .collect::<Vec<_>>(),
            vec!["early", "late"]
        );

        for attempt in 1..=MAX_CONSOLIDATION_ATTEMPTS {
            retry(&conn, "early", "失败", 200, attempt).unwrap();
        }
        let due = list_due(&conn, 1_000, 10, MAX_CONSOLIDATION_ATTEMPTS).unwrap();
        assert_eq!(
            due.iter()
                .map(|job| job.session_id.as_str())
                .collect::<Vec<_>>(),
            vec!["late"]
        );
        let stats = stats(&conn, MAX_CONSOLIDATION_ATTEMPTS).unwrap();
        // late 与尚未到期的 future 都还算待补算；early 已达上限。
        assert_eq!(stats.pending, 2);
        assert_eq!(stats.failed, 1);
        assert_eq!(stats.last_error.as_deref(), Some("失败"));
    }

    #[test]
    fn finish_removes_the_job() {
        let conn = db();
        enqueue(&conn, "s1", None, "library", 10, 1).unwrap();
        finish(&conn, "s1").unwrap();
        assert!(list_due(&conn, 1_000, 10, MAX_CONSOLIDATION_ATTEMPTS)
            .unwrap()
            .is_empty());
        let stats = stats(&conn, MAX_CONSOLIDATION_ATTEMPTS).unwrap();
        assert_eq!(stats.pending, 0);
        assert_eq!(stats.failed, 0);
    }
}

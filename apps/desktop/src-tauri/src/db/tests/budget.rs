use super::*;
use crate::db::tests::*;

#[test]
fn ai_ledger_is_idempotent_and_aggregates() {
    let conn = memory_db();
    let now = 1_760_000_000_000i64;
    let entry = NewAiLedgerEntry {
        id: "run-1-step-1".to_string(),
        plugin_id: "builtin".to_string(),
        task: "compile".to_string(),
        provider: "mock".to_string(),
        model: "mock-1".to_string(),
        input_tokens: 1200,
        output_tokens: 300,
        cost: 0.25,
        run_id: Some("run-1".to_string()),
        created_at: Some(now),
    };
    assert!(record_ai_ledger(&conn, &entry).unwrap());
    assert!(!record_ai_ledger(&conn, &entry).unwrap());
    assert!(record_ai_ledger(
        &conn,
        &NewAiLedgerEntry {
            id: "bad-task".to_string(),
            task: "chat".to_string(),
            ..entry.clone()
        }
    )
    .is_err());
    assert!(record_ai_ledger(
        &conn,
        &NewAiLedgerEntry {
            input_tokens: -5,
            cost: -1.0,
            ..entry.clone()
        }
    )
    .is_err());
    assert!(record_ai_ledger(
        &conn,
        &NewAiLedgerEntry {
            id: "run-1-step-2".to_string(),
            cost: -1.0,
            ..entry.clone()
        }
    )
    .is_err());

    let usage = ai_ledger_usage(&conn, now).unwrap();
    assert_eq!(usage.requests_today, 1);
    assert_eq!(usage.requests_month, 1);
    assert!((usage.spent_today_cny - 0.25).abs() < 1e-9);

    let previous_month = now - 31 * 24 * 60 * 60 * 1000;
    let old_usage = ai_ledger_usage(&conn, previous_month).unwrap();
    assert_eq!(old_usage.requests_month, 0);
    assert_eq!(list_ai_ledger(&conn, 10).unwrap().len(), 1);
}

#[test]
fn budget_reservations_share_daily_limit() {
    let conn = memory_db();
    let now = 1_760_000_000_000i64;
    let first = ai_budget_reserve(&conn, &budget_input("call-1", 2, 600_000, now)).unwrap();
    assert_eq!(first.requests_today, 1);
    // 同 id 重试不重复占额度。
    let retry = ai_budget_reserve(&conn, &budget_input("call-1", 2, 600_000, now)).unwrap();
    assert_eq!(retry.requests_today, 1);
    assert_eq!(retry.status, "reserved");
    let second = ai_budget_reserve(&conn, &budget_input("call-2", 2, 600_000, now)).unwrap();
    assert_eq!(second.requests_today, 2);
    let blocked = ai_budget_reserve(&conn, &budget_input("call-3", 2, 600_000, now));
    assert!(blocked.unwrap_err().contains("BUDGET_EXCEEDED"));

    // 执行前取消释放额度；重复释放不再生效。
    assert!(ai_budget_release(&conn, "call-2").unwrap());
    assert!(!ai_budget_release(&conn, "call-2").unwrap());
    let third = ai_budget_reserve(&conn, &budget_input("call-3", 2, 600_000, now)).unwrap();
    assert_eq!(third.requests_today, 2);

    let entry = NewAiLedgerEntry {
        id: "ledger-1".to_string(),
        plugin_id: "builtin.assistant".to_string(),
        task: "qa".to_string(),
        provider: "mock".to_string(),
        model: "mock-1".to_string(),
        input_tokens: 10,
        output_tokens: 5,
        cost: 0.1,
        run_id: Some("run-1".to_string()),
        created_at: Some(now),
    };
    assert!(ai_budget_settle(&conn, "call-1", &entry, true).unwrap());
    // 重放结算不重复记账。
    assert!(!ai_budget_settle(&conn, "call-1", &entry, true).unwrap());
    assert!(ai_budget_settle(&conn, "call-2", &entry, true).is_err());
    let usage = ai_ledger_usage(&conn, now).unwrap();
    assert_eq!(usage.requests_today, 2);
    assert!((usage.spent_today_cny - 0.1).abs() < 1e-9);
    assert_eq!(list_ai_ledger(&conn, 10).unwrap().len(), 1);
}

#[test]
fn expired_budget_reservation_counts_as_unknown_usage() {
    let conn = memory_db();
    let now = 1_760_000_000_000i64;
    ai_budget_reserve(&conn, &budget_input("call-x", 5, 1_000, now)).unwrap();
    let later = now + 5_000;
    let next = ai_budget_reserve(&conn, &budget_input("call-y", 5, 600_000, later)).unwrap();
    assert_eq!(next.requests_today, 2);
    let usage = ai_ledger_usage(&conn, later).unwrap();
    assert_eq!(usage.requests_today, 2);
    assert_eq!(usage.spent_today_cny, 0.0);
}

#[test]
fn budget_settle_without_usage_marks_unknown() {
    let conn = memory_db();
    let now = 1_760_000_000_000i64;
    ai_budget_reserve(&conn, &budget_input("call-u", 5, 600_000, now)).unwrap();
    let entry = NewAiLedgerEntry {
        id: "ledger-u".to_string(),
        plugin_id: "builtin.assistant".to_string(),
        task: "qa".to_string(),
        provider: "mock".to_string(),
        model: "mock-1".to_string(),
        input_tokens: 0,
        output_tokens: 0,
        cost: 0.0,
        run_id: None,
        created_at: Some(now),
    };
    assert!(ai_budget_settle(&conn, "call-u", &entry, false).unwrap());
    let known: i64 = conn
        .query_row(
            "SELECT usage_known FROM ai_ledger WHERE id = 'ledger-u'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(known, 0);
    let usage = ai_ledger_usage(&conn, now).unwrap();
    assert_eq!(usage.requests_today, 1);
}

#[test]
fn budget_reserve_rejects_bad_input() {
    let conn = memory_db();
    let now = 1_760_000_000_000i64;
    assert!(ai_budget_reserve(&conn, &budget_input("", 5, 600_000, now)).is_err());
    assert!(ai_budget_reserve(&conn, &budget_input("x", -1, 600_000, now)).is_err());
    let mut wrong_task = budget_input("call-t", 5, 600_000, now);
    wrong_task.task = "chat".to_string();
    assert!(ai_budget_reserve(&conn, &wrong_task).is_err());
}

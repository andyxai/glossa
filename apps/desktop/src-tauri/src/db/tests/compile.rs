use super::*;
use crate::db::tests::*;
use crate::db::{compile_publish, compile_unit_clear, compile_unit_read, compile_unit_write};
use serde_json::json;

#[test]
fn compile_units_resume_only_with_matching_hash() {
    let conn = memory_db();
    insert_test_book(&conn, "b1");
    compile_unit_write(&conn, "run-1", "ch-1", "b1", "h1", "{\"ok\":1}").unwrap();
    assert_eq!(
        compile_unit_read(&conn, "run-1", "ch-1", "h1").unwrap(),
        Some("{\"ok\":1}".to_string())
    );
    // 正文变了：旧产物不能再复用。
    assert_eq!(
        compile_unit_read(&conn, "run-1", "ch-1", "h2").unwrap(),
        None
    );
    compile_unit_write(&conn, "run-1", "ch-1", "b1", "h1", "{\"ok\":2}").unwrap();
    let attempts: i64 = conn
        .query_row(
            "SELECT attempts FROM compile_units WHERE run_id = 'run-1' AND unit_id = 'ch-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(attempts, 2);
    assert_eq!(compile_unit_clear(&conn, "run-1").unwrap(), 1);
    assert_eq!(
        compile_unit_read(&conn, "run-1", "ch-1", "h1").unwrap(),
        None
    );
}

#[test]
fn compile_publish_commits_together_or_rolls_back() {
    let conn = memory_db();
    insert_test_book(&conn, "b1");
    let page_ids =
        compile_publish(&conn, &compile_publish_input("b1", 1, "concepts/a.md")).unwrap();
    assert_eq!(page_ids, vec!["w1".to_string()]);
    let active: i64 = conn
        .query_row(
            "SELECT active_compile_version FROM books WHERE id = 'b1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(active, 1);
    let status: String = conn
        .query_row(
            "SELECT status FROM compile_versions WHERE book_id = 'b1' AND version = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(status, "published");

    // 非法 wiki 路径让整个事务回滚：实体、版本行与书籍指针都不能前进。
    let mut bad = compile_publish_input("b1", 2, "../escape.md");
    bad.entities[0].canonical_name = "第二个概念".to_string();
    assert!(compile_publish(&conn, &bad).is_err());
    let active: i64 = conn
        .query_row(
            "SELECT active_compile_version FROM books WHERE id = 'b1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(active, 1);
    let versions: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM compile_versions WHERE book_id = 'b1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(versions, 1);
    let name: String = conn
        .query_row(
            "SELECT canonical_name FROM entities WHERE id = 'e1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(name, "概念");
}

#[test]
fn compile_job_lifecycle_and_serial_per_book() {
    let conn = memory_db();
    insert_test_book(&conn, "b1");
    let created = create_compile_job(
        &conn,
        &NewCompileJob {
            id: "j1".to_string(),
            book_id: "b1".to_string(),
            status: "estimated".to_string(),
            stage: "extract".to_string(),
            cost_estimate: Some(1.2),
            version: 1,
        },
    )
    .unwrap();
    assert_eq!(created.status, "estimated");

    let running = update_compile_job(
        &conn,
        "j1",
        &CompileJobUpdate {
            status: "running".to_string(),
            stage: "chunk".to_string(),
            progress: 0.2,
            cost_actual: Some(0.3),
            checkpoint: Some(json!({ "completed": ["extract"] })),
            error: None,
        },
    )
    .unwrap();
    assert_eq!(running.progress, 0.2);
    assert_eq!(running.cost_actual, Some(0.3));
    assert_eq!(running.checkpoint.unwrap()["completed"][0], "extract");

    // 阶段时间线：创建一条 + 阶段/状态变化各一条，纯进度刷新不刷事件。
    update_compile_job(
        &conn,
        "j1",
        &CompileJobUpdate {
            status: "running".to_string(),
            stage: "chunk".to_string(),
            progress: 0.4,
            cost_actual: None,
            checkpoint: None,
            error: None,
        },
    )
    .unwrap();
    let events = compile_events(&conn, "j1").unwrap();
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].stage, "extract");
    assert_eq!(events[0].status, "estimated");
    assert_eq!(events[1].stage, "chunk");
    assert_eq!(events[1].status, "running");

    let conflict = create_compile_job(
        &conn,
        &NewCompileJob {
            id: "j2".to_string(),
            book_id: "b1".to_string(),
            status: "queued".to_string(),
            stage: "extract".to_string(),
            cost_estimate: None,
            version: 1,
        },
    )
    .unwrap_err();
    assert!(conflict.contains("已有编译任务"));

    assert!(update_compile_job(
        &conn,
        "j1",
        &CompileJobUpdate {
            status: "bogus".to_string(),
            stage: "chunk".to_string(),
            progress: 0.2,
            cost_actual: None,
            checkpoint: None,
            error: None,
        }
    )
    .is_err());
    assert_eq!(list_compile_jobs(&conn, "b1").unwrap().len(), 1);
}

#[test]
fn startup_pauses_jobs_left_running_by_kill() {
    let conn = memory_db();
    insert_test_book(&conn, "b1");
    create_compile_job(
        &conn,
        &NewCompileJob {
            id: "j1".to_string(),
            book_id: "b1".to_string(),
            status: "queued".to_string(),
            stage: "extract".to_string(),
            cost_estimate: None,
            version: 1,
        },
    )
    .unwrap();
    update_compile_job(
        &conn,
        "j1",
        &CompileJobUpdate {
            status: "running".to_string(),
            stage: "concepts".to_string(),
            progress: 0.4,
            cost_actual: None,
            checkpoint: Some(json!({ "chapterIds": ["ch-1"] })),
            error: None,
        },
    )
    .unwrap();
    // create_compile_job 会挡住同书的活动任务，这里直接写一条排队行模拟进程被杀。
    conn.execute(
        "INSERT INTO compile_jobs (id, book_id, status, stage, progress, cost_estimate,
            cost_actual, version, checkpoint_json, error, created_at, updated_at)
         VALUES ('j2', 'b1', 'queued', 'extract', 0, NULL, NULL, 2, NULL, NULL, 0, 0)",
        [],
    )
    .unwrap();
    assert_eq!(pause_interrupted_compile_jobs(&conn).unwrap(), 2);
    let job = compile_job(&conn, "j1").unwrap().unwrap();
    assert_eq!(job.status, "paused");
    // 检查点与进度保留，续编只跑没完成的章节。
    assert_eq!(job.progress, 0.4);
    assert_eq!(job.checkpoint.unwrap()["chapterIds"][0], "ch-1");
    assert!(job.error.unwrap().contains("可续编"));
    // 没开跑的排队任务没有检查点可续，启动时直接置失败。
    let queued = compile_job(&conn, "j2").unwrap().unwrap();
    assert_eq!(queued.status, "failed");
    assert!(queued.error.unwrap().contains("未开始"));
    // 已暂停的任务不会被再次改写。
    assert_eq!(pause_interrupted_compile_jobs(&conn).unwrap(), 0);
}

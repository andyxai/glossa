use super::*;
use crate::db::tests::*;

#[test]
fn checkpoints_roundtrip_latest_list_and_delete() {
    let conn = memory_db();
    checkpoint_put(&conn, &checkpoint("ck-1", None, 1, "{\"a\":1}")).unwrap();
    checkpoint_put(&conn, &checkpoint("ck-2", Some("ck-1"), 2, "{\"a\":2}")).unwrap();
    checkpoint_put(&conn, &checkpoint("ck-3", Some("ck-2"), 3, "{\"a\":3}")).unwrap();

    let latest = checkpoint_latest(&conn, "thread-1", "").unwrap().unwrap();
    assert_eq!(latest.checkpoint_id, "ck-3");
    assert_eq!(latest.parent_id.as_deref(), Some("ck-2"));
    assert_eq!(latest.step, 3);

    let by_id = checkpoint_get(&conn, "thread-1", "", "ck-2")
        .unwrap()
        .unwrap();
    assert_eq!(by_id.state, "{\"a\":2}");

    let page = checkpoint_list(&conn, "thread-1", "", None, 2).unwrap();
    assert_eq!(
        page.iter()
            .map(|row| row.checkpoint_id.as_str())
            .collect::<Vec<_>>(),
        vec!["ck-3", "ck-2"]
    );
    let older = checkpoint_list(&conn, "thread-1", "", Some("ck-3"), 10).unwrap();
    assert_eq!(
        older
            .iter()
            .map(|row| row.checkpoint_id.as_str())
            .collect::<Vec<_>>(),
        vec!["ck-2", "ck-1"]
    );

    // 同一 id 重放覆盖而不是报错；parent / step 随之更新。
    checkpoint_put(&conn, &checkpoint("ck-3", Some("ck-1"), 4, "{\"a\":4}")).unwrap();
    let overwritten = checkpoint_get(&conn, "thread-1", "", "ck-3")
        .unwrap()
        .unwrap();
    assert_eq!(overwritten.step, 4);
    assert_eq!(overwritten.parent_id.as_deref(), Some("ck-1"));

    checkpoint_delete_thread(&conn, "thread-1").unwrap();
    assert!(checkpoint_get(&conn, "thread-1", "", "ck-1")
        .unwrap()
        .is_none());
}

#[test]
fn checkpoint_writes_keep_first_copy_and_sort_by_task() {
    let conn = memory_db();
    checkpoint_put(&conn, &checkpoint("ck-1", None, 1, "{}")).unwrap();
    let write = |task: &str, path: &str, idx: i64, value: &str| NewCheckpointWrite {
        thread_id: "thread-1".to_string(),
        checkpoint_ns: String::new(),
        checkpoint_id: "ck-1".to_string(),
        task_id: task.to_string(),
        task_path: path.to_string(),
        idx,
        channel: "messages".to_string(),
        value_type: "json".to_string(),
        value: value.to_string(),
    };
    checkpoint_put_write(&conn, &write("task-b", "", 0, "\"b\"")).unwrap();
    checkpoint_put_write(&conn, &write("task-a", "sub", 0, "\"a\"")).unwrap();
    checkpoint_put_write(&conn, &write("task-c", "", 1, "\"c\"")).unwrap();
    // 同 (task, idx) 的重复写入被忽略，保留首份。
    checkpoint_put_write(&conn, &write("task-c", "", 1, "\"ignored\"")).unwrap();

    let writes = checkpoint_list_writes(&conn, "thread-1", "", "ck-1").unwrap();
    let ordered: Vec<(&str, i64, &str)> = writes
        .iter()
        .map(|row| (row.task_id.as_str(), row.idx, row.value.as_str()))
        .collect();
    assert_eq!(
        ordered,
        vec![
            ("task-b", 0, "\"b\""),
            ("task-c", 1, "\"c\""),
            ("task-a", 0, "\"a\"")
        ]
    );

    checkpoint_delete_thread(&conn, "thread-1").unwrap();
    assert!(checkpoint_list_writes(&conn, "thread-1", "", "ck-1")
        .unwrap()
        .is_empty());
}

#[test]
fn checkpoint_rejects_oversize_and_empty_keys() {
    let conn = memory_db();
    let big = "x".repeat(CHECKPOINT_BYTES_LIMIT + 1);
    assert!(checkpoint_put(&conn, &checkpoint("ck-big", None, 1, &big)).is_err());
    let empty = checkpoint("", None, 1, "{}");
    assert!(checkpoint_put(&conn, &empty).is_err());
}

use super::*;
use crate::db::tests::*;

#[test]
fn wiki_pages_upsert_by_path_and_clear_stale() {
    let conn = memory_db();
    insert_test_book(&conn, "b1");

    let first = upsert_wiki_page(&conn, &wiki_page_input("w1", "b1", "concepts/a.md", 1)).unwrap();
    assert!(!first.stale);
    assert_eq!(first.file_synced_at, Some(1));

    // 保留用户版本时不能推进同步时间，否则下次会覆盖用户内容。
    assert_eq!(
        mark_wiki_stale(&conn, "b1", "concepts/a.md", None).unwrap(),
        1
    );
    assert!(
        wiki_page(&conn, "b1", "concepts/a.md")
            .unwrap()
            .unwrap()
            .stale
    );
    assert_eq!(
        wiki_page(&conn, "b1", "concepts/a.md")
            .unwrap()
            .unwrap()
            .file_synced_at,
        Some(1)
    );
    // 应用本次写了文件时才推进同步时间。
    assert_eq!(
        mark_wiki_stale(&conn, "b1", "concepts/a.md", Some(5)).unwrap(),
        1
    );
    assert_eq!(
        wiki_page(&conn, "b1", "concepts/a.md")
            .unwrap()
            .unwrap()
            .file_synced_at,
        Some(5)
    );

    let second = upsert_wiki_page(&conn, &wiki_page_input("w2", "b1", "concepts/a.md", 2)).unwrap();
    assert_eq!(second.version, 2);
    assert!(!second.stale);
    assert_eq!(second.id, "w1");
    assert_eq!(list_wiki_pages(&conn, "b1").unwrap().len(), 1);
}

#[test]
fn rejects_unsafe_wiki_paths_and_missing_book() {
    let conn = memory_db();
    insert_test_book(&conn, "b1");
    for path in ["../a.md", "/a.md", "a\\b.md", "a/../b.md", "a.txt", ""] {
        assert!(
            upsert_wiki_page(&conn, &wiki_page_input("w", "b1", path, 1)).is_err(),
            "不应接受路径 {path}"
        );
    }
    assert!(
        upsert_wiki_page(&conn, &wiki_page_input("w", "missing", "a.md", 1))
            .unwrap_err()
            .contains("书籍不存在")
    );
}

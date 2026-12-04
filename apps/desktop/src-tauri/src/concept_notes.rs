//! 概念卡用户笔记：我的定义 / 我的例子，独立于编译产物。
//!
//! 存储契约见 `docs/iterations/learning-quality/DESIGN.md` §7：数据落在 `concept_card_notes`，
//! 以 `(entity_id, book_id)` 为主键，编译（`concept_cards` 新版本插入）永不写这张表。
//!
//! 取值语义：
//! - `definition` / `example` 为 `None` 或空白字符串都表示「该字段为空」；
//! - 两个字段都为空时整行删除，不留空行；
//! - 用户笔记不参与掌握度，也不作为证据。

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

/// 一条概念卡用户笔记。字段为空表示用户没有写。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConceptNote {
    pub entity_id: String,
    pub book_id: String,
    pub definition: Option<String>,
    pub example: Option<String>,
    pub updated_at: i64,
}

/// 实体合并时同书两边都有笔记：不覆盖目标，交给用户选择。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConceptNoteConflict {
    /// 合并目标实体（保留方）。
    pub entity_id: String,
    pub book_id: String,
    /// 目标实体上已存在的笔记。
    pub existing: ConceptNote,
    /// 源实体上待迁移的笔记，冲突解决前仍留在源实体上。
    pub incoming: ConceptNote,
}

/// `move_concept_notes` 的结果：成功迁移或给出冲突信息。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MoveConceptNotesReport {
    /// 是否真的把笔记挪到了目标实体。源实体没有笔记时也为 `false`。
    pub moved: bool,
    /// 目标实体已有笔记时不覆盖，返回两边的内容。
    pub conflict: Option<ConceptNoteConflict>,
}

/// 读取一条笔记。没有笔记（或读取失败）返回 `None`。
pub(crate) fn get_concept_note(
    conn: &Connection,
    entity_id: &str,
    book_id: &str,
) -> Option<ConceptNote> {
    conn.query_row(
        "SELECT entity_id, book_id, definition, example, updated_at
         FROM concept_card_notes
         WHERE entity_id = ?1 AND book_id = ?2",
        params![entity_id, book_id],
        note_from_row,
    )
    .optional()
    .ok()
    .flatten()
}

/// 写入 / 更新一条笔记（按 `(entity_id, book_id)` upsert）。
///
/// - 空字符串（含纯空白）视为清空该字段；
/// - 两个字段都为空时删除整行，返回一条空笔记（`updated_at` 为本次时间）；
/// - 实体或书不存在时返回明确错误，不写任何东西。
pub(crate) fn set_concept_note(
    conn: &Connection,
    entity_id: &str,
    book_id: &str,
    definition: Option<&str>,
    example: Option<&str>,
) -> Result<ConceptNote, String> {
    ensure_entity_exists(conn, entity_id)?;
    ensure_book_exists(conn, book_id)?;

    let definition = normalize_text(definition);
    let example = normalize_text(example);
    let now = crate::now_millis();

    if definition.is_none() && example.is_none() {
        delete_concept_note(conn, entity_id, book_id)?;
        return Ok(ConceptNote {
            entity_id: entity_id.to_string(),
            book_id: book_id.to_string(),
            definition: None,
            example: None,
            updated_at: now,
        });
    }

    conn.execute(
        "INSERT INTO concept_card_notes (entity_id, book_id, definition, example, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(entity_id, book_id) DO UPDATE SET
            definition = excluded.definition,
            example = excluded.example,
            updated_at = excluded.updated_at",
        params![entity_id, book_id, definition, example, now],
    )
    .map_err(|error| format!("保存概念笔记失败：{error}"))?;

    Ok(ConceptNote {
        entity_id: entity_id.to_string(),
        book_id: book_id.to_string(),
        definition: definition.map(str::to_string),
        example: example.map(str::to_string),
        updated_at: now,
    })
}

/// 删除一条笔记。幂等：本来就没有也返回成功。
pub(crate) fn delete_concept_note(
    conn: &Connection,
    entity_id: &str,
    book_id: &str,
) -> Result<(), String> {
    conn.execute(
        "DELETE FROM concept_card_notes WHERE entity_id = ?1 AND book_id = ?2",
        params![entity_id, book_id],
    )
    .map_err(|error| format!("删除概念笔记失败：{error}"))?;
    Ok(())
}

/// 按书列出全部有内容的笔记。读取失败时返回空列表（读路径不阻断界面）。
pub(crate) fn list_concept_notes(conn: &Connection, book_id: &str) -> Vec<ConceptNote> {
    let mut statement = match conn.prepare(
        "SELECT entity_id, book_id, definition, example, updated_at
         FROM concept_card_notes
         WHERE book_id = ?1
           AND (TRIM(COALESCE(definition, '')) <> ''
                OR TRIM(COALESCE(example, '')) <> '')
         ORDER BY entity_id",
    ) {
        Ok(statement) => statement,
        Err(_) => return Vec::new(),
    };
    let rows = match statement.query_map(params![book_id], note_from_row) {
        Ok(rows) => rows,
        Err(_) => return Vec::new(),
    };
    rows.filter_map(Result::ok).collect()
}

/// 实体合并时把笔记从 `from_entity` 挪到 `to_entity`（同一本书内）。
///
/// - 目标实体同书已有笔记：不覆盖，原样返回两边内容，源实体的笔记保持不动；
/// - 源实体没有笔记：什么也不做，`moved = false`；
/// - 源实体与目标实体相同、或实体/书不存在：返回明确错误。
///
/// 只做迁移，不接实体合并命令，也不碰 `concept_cards`。拆分不复制笔记，
/// 因此这里刻意不提供复制函数。
pub(crate) fn move_concept_notes(
    conn: &Connection,
    from_entity: &str,
    to_entity: &str,
    book_id: &str,
) -> Result<MoveConceptNotesReport, String> {
    if from_entity == to_entity {
        return Err("源实体与目标实体相同，无需迁移笔记".to_string());
    }
    ensure_entity_exists(conn, from_entity)?;
    ensure_entity_exists(conn, to_entity)?;
    ensure_book_exists(conn, book_id)?;

    let Some(incoming) = get_concept_note(conn, from_entity, book_id) else {
        return Ok(MoveConceptNotesReport {
            moved: false,
            conflict: None,
        });
    };

    if let Some(existing) = get_concept_note(conn, to_entity, book_id) {
        return Ok(MoveConceptNotesReport {
            moved: false,
            conflict: Some(ConceptNoteConflict {
                entity_id: to_entity.to_string(),
                book_id: book_id.to_string(),
                existing,
                incoming,
            }),
        });
    }

    let changed = conn
        .execute(
            "UPDATE concept_card_notes SET entity_id = ?1
             WHERE entity_id = ?2 AND book_id = ?3",
            params![to_entity, from_entity, book_id],
        )
        .map_err(|error| format!("迁移概念笔记失败：{error}"))?;
    if changed != 1 {
        return Err("迁移概念笔记失败：未找到待迁移的行".to_string());
    }
    Ok(MoveConceptNotesReport {
        moved: true,
        conflict: None,
    })
}

fn note_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ConceptNote> {
    let definition: Option<String> = row.get(2)?;
    let example: Option<String> = row.get(3)?;
    Ok(ConceptNote {
        entity_id: row.get(0)?,
        book_id: row.get(1)?,
        definition: definition.filter(|text| !text.trim().is_empty()),
        example: example.filter(|text| !text.trim().is_empty()),
        updated_at: row.get(4)?,
    })
}

/// `None`、空串与纯空白统一视为「没有内容」。
fn normalize_text(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|text| !text.is_empty())
}

fn ensure_entity_exists(conn: &Connection, entity_id: &str) -> Result<(), String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM entities WHERE id = ?1)",
            params![entity_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("检查概念实体失败：{error}"))?;
    if !exists {
        return Err(format!("概念实体不存在：{entity_id}"));
    }
    Ok(())
}

fn ensure_book_exists(conn: &Connection, book_id: &str) -> Result<(), String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1)",
            params![book_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("检查书籍失败：{error}"))?;
    if !exists {
        return Err(format!("书籍不存在：{book_id}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{migrate, upsert_concept_cards, NewConceptCard};

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        migrate(&conn).unwrap();
        conn
    }

    fn seed_book(conn: &Connection, book_id: &str) {
        conn.execute(
            "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
             VALUES (?1, ?2, 'epub', ?3, ?4, 0)",
            params![
                book_id,
                book_id,
                format!("hash-{book_id}"),
                format!("{book_id}.epub")
            ],
        )
        .unwrap();
    }

    fn seed_entity(conn: &Connection, entity_id: &str) {
        conn.execute(
            "INSERT INTO entities (id, canonical_name, type, created_at, updated_at)
             VALUES (?1, ?1, 'concept', 0, 0)",
            params![entity_id],
        )
        .unwrap();
    }

    fn seed(conn: &Connection) {
        seed_book(conn, "book-a");
        seed_book(conn, "book-b");
        seed_entity(conn, "e1");
        seed_entity(conn, "e2");
        seed_entity(conn, "e3");
    }

    fn count_rows(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM concept_card_notes", [], |row| {
            row.get(0)
        })
        .unwrap()
    }

    fn insert_card(conn: &Connection, entity_id: &str, book_id: &str, version: i64) {
        upsert_concept_cards(
            conn,
            &[NewConceptCard {
                id: format!("{entity_id}@{version}"),
                entity_id: entity_id.to_string(),
                book_id: book_id.to_string(),
                definition: format!("AI 定义 v{version}"),
                points: vec![format!("要点 v{version}")],
                source_cfis: vec!["epubcfi(/6/4!/4/2)".to_string()],
                version,
            }],
        )
        .unwrap();
    }

    #[test]
    fn saves_and_reads_back_note() {
        let conn = memory_db();
        seed(&conn);
        let note =
            set_concept_note(&conn, "e1", "book-a", Some("我的定义"), Some("我的例子")).unwrap();
        assert_eq!(note.entity_id, "e1");
        assert_eq!(note.book_id, "book-a");
        assert_eq!(note.definition.as_deref(), Some("我的定义"));
        assert_eq!(note.example.as_deref(), Some("我的例子"));

        let read = get_concept_note(&conn, "e1", "book-a").unwrap();
        assert_eq!(read.definition.as_deref(), Some("我的定义"));
        assert_eq!(read.example.as_deref(), Some("我的例子"));
        assert_eq!(read.updated_at, note.updated_at);

        // 再次保存走 upsert，不产生第二行。
        let updated = set_concept_note(&conn, "e1", "book-a", Some("新定义"), None).unwrap();
        assert_eq!(updated.definition.as_deref(), Some("新定义"));
        assert_eq!(updated.example, None);
        assert_eq!(count_rows(&conn), 1);
    }

    #[test]
    fn empty_strings_clear_fields_and_empty_row_is_deleted() {
        let conn = memory_db();
        seed(&conn);
        set_concept_note(&conn, "e1", "book-a", Some("定义"), Some("例子")).unwrap();

        // 只清空例子。
        let note = set_concept_note(&conn, "e1", "book-a", Some("定义"), Some("")).unwrap();
        assert_eq!(note.definition.as_deref(), Some("定义"));
        assert_eq!(note.example, None);
        assert_eq!(
            get_concept_note(&conn, "e1", "book-a").unwrap().example,
            None
        );

        // 纯空白同样视为清空；两个字段都空时整行删除。
        let cleared = set_concept_note(&conn, "e1", "book-a", Some("   "), Some("")).unwrap();
        assert_eq!(cleared.definition, None);
        assert_eq!(cleared.example, None);
        assert!(get_concept_note(&conn, "e1", "book-a").is_none());
        assert_eq!(count_rows(&conn), 0);
    }

    #[test]
    fn rejects_unknown_entity_or_book() {
        let conn = memory_db();
        seed(&conn);
        let missing_entity =
            set_concept_note(&conn, "missing", "book-a", Some("定义"), None).unwrap_err();
        assert!(
            missing_entity.contains("概念实体不存在"),
            "{missing_entity}"
        );

        let missing_book =
            set_concept_note(&conn, "e1", "missing", Some("定义"), None).unwrap_err();
        assert!(missing_book.contains("书籍不存在"), "{missing_book}");
        assert_eq!(count_rows(&conn), 0);

        let move_error = move_concept_notes(&conn, "e1", "missing", "book-a").unwrap_err();
        assert!(move_error.contains("概念实体不存在"), "{move_error}");
        let same_entity = move_concept_notes(&conn, "e1", "e1", "book-a").unwrap_err();
        assert!(same_entity.contains("相同"), "{same_entity}");
    }

    #[test]
    fn notes_are_isolated_between_books() {
        let conn = memory_db();
        seed(&conn);
        set_concept_note(&conn, "e1", "book-a", Some("A 定义"), None).unwrap();
        set_concept_note(&conn, "e1", "book-b", Some("B 定义"), None).unwrap();

        assert_eq!(
            get_concept_note(&conn, "e1", "book-a")
                .unwrap()
                .definition
                .as_deref(),
            Some("A 定义")
        );
        assert_eq!(
            get_concept_note(&conn, "e1", "book-b")
                .unwrap()
                .definition
                .as_deref(),
            Some("B 定义")
        );
        assert_eq!(count_rows(&conn), 2);

        delete_concept_note(&conn, "e1", "book-a").unwrap();
        assert!(get_concept_note(&conn, "e1", "book-a").is_none());
        assert!(get_concept_note(&conn, "e1", "book-b").is_some());
        // 幂等删除。
        delete_concept_note(&conn, "e1", "book-a").unwrap();
    }

    #[test]
    fn move_transfers_note_to_target_entity() {
        let conn = memory_db();
        seed(&conn);
        let original = set_concept_note(&conn, "e1", "book-a", Some("定义"), Some("例子")).unwrap();

        let report = move_concept_notes(&conn, "e1", "e2", "book-a").unwrap();
        assert!(report.moved);
        assert!(report.conflict.is_none());
        assert!(get_concept_note(&conn, "e1", "book-a").is_none());
        let moved = get_concept_note(&conn, "e2", "book-a").unwrap();
        assert_eq!(moved.definition.as_deref(), Some("定义"));
        assert_eq!(moved.example.as_deref(), Some("例子"));
        assert_eq!(moved.updated_at, original.updated_at);
        assert_eq!(count_rows(&conn), 1);

        // 源实体没有笔记时是空操作。
        let empty = move_concept_notes(&conn, "e3", "e2", "book-a").unwrap();
        assert!(!empty.moved);
        assert!(empty.conflict.is_none());
    }

    #[test]
    fn move_does_not_overwrite_conflicting_target_note() {
        let conn = memory_db();
        seed(&conn);
        set_concept_note(&conn, "e1", "book-a", Some("源定义"), Some("源例子")).unwrap();
        set_concept_note(&conn, "e2", "book-a", Some("目标定义"), Some("目标例子")).unwrap();

        let report = move_concept_notes(&conn, "e1", "e2", "book-a").unwrap();
        assert!(!report.moved);
        let conflict = report.conflict.expect("应返回冲突信息");
        assert_eq!(conflict.entity_id, "e2");
        assert_eq!(conflict.book_id, "book-a");
        assert_eq!(conflict.existing.definition.as_deref(), Some("目标定义"));
        assert_eq!(conflict.incoming.definition.as_deref(), Some("源定义"));

        // 目标内容未被覆盖，源内容仍留在源实体上等用户选择。
        assert_eq!(
            get_concept_note(&conn, "e2", "book-a")
                .unwrap()
                .definition
                .as_deref(),
            Some("目标定义")
        );
        assert_eq!(
            get_concept_note(&conn, "e1", "book-a")
                .unwrap()
                .definition
                .as_deref(),
            Some("源定义")
        );
        assert_eq!(count_rows(&conn), 2);
    }

    #[test]
    fn notes_survive_two_new_card_versions() {
        let conn = memory_db();
        seed(&conn);
        insert_card(&conn, "e1", "book-a", 1);
        let saved =
            set_concept_note(&conn, "e1", "book-a", Some("我的定义"), Some("我的例子")).unwrap();

        // 模拟两次重编译：concept_cards 插入 v2、v3，笔记表不应被触碰。
        insert_card(&conn, "e1", "book-a", 2);
        insert_card(&conn, "e1", "book-a", 3);

        let cards: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM concept_cards WHERE entity_id = 'e1' AND book_id = 'book-a'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(cards, 3);

        let read = get_concept_note(&conn, "e1", "book-a").unwrap();
        assert_eq!(read.definition.as_deref(), Some("我的定义"));
        assert_eq!(read.example.as_deref(), Some("我的例子"));
        assert_eq!(read.updated_at, saved.updated_at);
    }

    #[test]
    fn list_filters_by_book() {
        let conn = memory_db();
        seed(&conn);
        set_concept_note(&conn, "e2", "book-a", Some("二"), None).unwrap();
        set_concept_note(&conn, "e1", "book-a", None, Some("一")).unwrap();
        set_concept_note(&conn, "e1", "book-b", Some("别处"), None).unwrap();

        let notes = list_concept_notes(&conn, "book-a");
        assert_eq!(
            notes
                .iter()
                .map(|note| note.entity_id.as_str())
                .collect::<Vec<_>>(),
            vec!["e1", "e2"]
        );
        assert!(notes.iter().all(|note| note.book_id == "book-a"));

        let other = list_concept_notes(&conn, "book-b");
        assert_eq!(other.len(), 1);
        assert_eq!(other[0].entity_id, "e1");
        assert!(list_concept_notes(&conn, "book-missing").is_empty());
    }

    #[test]
    fn split_does_not_copy_notes() {
        let conn = memory_db();
        seed(&conn);
        set_concept_note(&conn, "e1", "book-a", Some("原定义"), Some("原例子")).unwrap();

        // 拆分出的新实体只拿到新概念卡，没有笔记；原实体笔记必须仍在。
        insert_card(&conn, "e1", "book-a", 1);
        insert_card(&conn, "e3", "book-a", 1);

        assert!(get_concept_note(&conn, "e3", "book-a").is_none());
        let original = get_concept_note(&conn, "e1", "book-a").unwrap();
        assert_eq!(original.definition.as_deref(), Some("原定义"));
        assert_eq!(original.example.as_deref(), Some("原例子"));
        assert_eq!(count_rows(&conn), 1);
    }
}

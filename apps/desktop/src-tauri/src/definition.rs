use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection};
use serde::Serialize;

use crate::db;

/// 与 `dict::lookup` 一致的候选词上限，避免异常长选区进入 SQL。
const MAX_TERM_CHARS: usize = 64;
const EXACT_LIMIT: usize = 3;
const OTHER_EXACT_PER_BOOK: usize = 2;
const CONTAINS_LIMIT: usize = 8;
const WIKI_LIMIT: usize = 5;
const DEFAULT_LIMIT: u32 = 12;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeEntry {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entity_id: Option<String>,
    pub canonical_name: String,
    #[serde(rename = "type")]
    pub entry_type: String,
    pub aliases: Vec<String>,
    pub definition: String,
    pub points: Vec<String>,
    pub book_id: String,
    pub book_title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub card_version: Option<i64>,
    pub source_cfis: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wiki_path: Option<String>,
    pub stale: bool,
    #[serde(rename = "match")]
    pub match_kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeLookupResponse {
    pub term: String,
    pub entries: Vec<KnowledgeEntry>,
    /// 当前书是否已有实体或 wiki 知识；前端据此区分「尚未编译」与「本词无命中」。
    pub current_book_compiled: bool,
}

#[derive(Debug, Clone)]
struct EntityRow {
    id: String,
    canonical_name: String,
    entry_type: String,
    aliases: Vec<String>,
    description: Option<String>,
}

pub fn lookup(
    conn: &Connection,
    candidates: &[String],
    book_id: Option<&str>,
    limit: Option<u32>,
) -> Result<KnowledgeLookupResponse, String> {
    let terms = normalize_candidates(candidates);
    let term = terms.first().cloned().unwrap_or_default();
    let limit = limit.unwrap_or(DEFAULT_LIMIT).clamp(1, 50) as usize;
    let current_book_compiled = match book_id {
        Some(id) => has_knowledge(conn, id)?,
        None => false,
    };

    if terms.is_empty() {
        return Ok(KnowledgeLookupResponse {
            term,
            entries: Vec::new(),
            current_book_compiled,
        });
    }

    let mut entries = Vec::new();
    let mut seen_entities = HashSet::new();

    if let Some(book) = book_id {
        // 1. 本书实体名精确
        for candidate in &terms {
            for entity in find_exact(conn, candidate, false, Some(book), EXACT_LIMIT)? {
                if !seen_entities.insert(entity.id.clone()) {
                    continue;
                }
                entries.extend(materialize(conn, &entity, false, book, "exact")?);
                if entries.len() >= EXACT_LIMIT {
                    break;
                }
            }
            if entries.len() >= EXACT_LIMIT {
                break;
            }
        }
        entries.truncate(EXACT_LIMIT);

        // 2. 本书别名精确
        let alias_start = entries.len();
        for candidate in &terms {
            for entity in find_exact(conn, candidate, true, Some(book), EXACT_LIMIT)? {
                if !seen_entities.insert(entity.id.clone()) {
                    continue;
                }
                entries.extend(materialize(conn, &entity, false, book, "alias")?);
                if entries.len() - alias_start >= EXACT_LIMIT {
                    break;
                }
            }
            if entries.len() - alias_start >= EXACT_LIMIT {
                break;
            }
        }
        entries.truncate(alias_start + EXACT_LIMIT);
    }

    // 3. 其他书的实体名/别名精确，每书最多 2 条。
    let mut other_counts: HashMap<String, usize> = HashMap::new();
    for candidate in &terms {
        for (alias, kind) in [(false, "exact"), (true, "alias")] {
            for entity in find_exact(conn, candidate, alias, None, EXACT_LIMIT * 4)? {
                if let Some(book) = book_id {
                    if entity_belongs_to(conn, &entity.id, book)? {
                        continue;
                    }
                }
                if !seen_entities.insert(entity.id.clone()) {
                    continue;
                }
                for entry in materialize(conn, &entity, true, book_id.unwrap_or(""), kind)? {
                    let count = other_counts.entry(entry.book_id.clone()).or_default();
                    if *count >= OTHER_EXACT_PER_BOOK {
                        continue;
                    }
                    *count += 1;
                    entries.push(entry);
                }
            }
        }
        if entries.len() >= limit {
            break;
        }
    }

    // 4. 前缀/包含，本书优先，合计最多 8 条。
    let contains_start = entries.len();
    for candidate in &terms {
        for entity in find_contains(conn, candidate, book_id, CONTAINS_LIMIT)? {
            if !seen_entities.insert(entity.id.clone()) {
                continue;
            }
            for entry in materialize(conn, &entity, false, book_id.unwrap_or(""), "contains")? {
                if entries.len() - contains_start >= CONTAINS_LIMIT {
                    break;
                }
                entries.push(entry);
            }
            if entries.len() - contains_start >= CONTAINS_LIMIT {
                break;
            }
        }
        if entries.len() - contains_start >= CONTAINS_LIMIT || entries.len() >= limit {
            break;
        }
    }

    // 5. wiki 标题/路径/正文；实体已有命中时跳过正文 LIKE，仅用标题与路径回退。
    let wiki_limit = WIKI_LIMIT.min(limit.saturating_sub(entries.len()));
    if wiki_limit > 0 {
        let matched = !entries.is_empty();
        // 多候选会重复命中同一页（LIKE 对 ASCII 不区分大小写），按书与路径去重。
        let mut seen_wiki = HashSet::new();
        for candidate in &terms {
            for entry in find_wiki(conn, candidate, matched, wiki_limit)? {
                let key = (
                    entry.book_id.clone(),
                    entry.wiki_path.clone().unwrap_or_default(),
                );
                if !seen_wiki.insert(key) {
                    continue;
                }
                entries.push(entry);
                if entries.len() >= limit {
                    break;
                }
            }
            if entries.len() >= limit {
                break;
            }
        }
    }

    entries.truncate(limit);
    if !entries.is_empty() {
        db::record_lookup(conn, &term, book_id, Some("lookup.knowledge"))?;
    }

    Ok(KnowledgeLookupResponse {
        term,
        entries,
        current_book_compiled,
    })
}

fn normalize_candidates(candidates: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut terms = Vec::new();
    for candidate in candidates {
        let term: String = candidate.trim().chars().take(MAX_TERM_CHARS).collect();
        if term.is_empty() || !seen.insert(term.clone()) {
            continue;
        }
        terms.push(term);
    }
    terms
}

fn parse_aliases(raw: &str) -> Vec<String> {
    let mut aliases: Vec<String> = serde_json::from_str(raw).unwrap_or_default();
    aliases.retain(|alias| !alias.trim().is_empty());
    aliases
}

fn parse_json_list(raw: &str) -> Vec<String> {
    serde_json::from_str(raw).unwrap_or_default()
}

fn has_knowledge(conn: &Connection, book_id: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM entity_sources WHERE book_id = ?1)
             OR EXISTS(SELECT 1 FROM concept_cards WHERE book_id = ?1)
             OR EXISTS(SELECT 1 FROM wiki_pages WHERE book_id = ?1)",
        params![book_id],
        |row| row.get(0),
    )
    .map_err(|error| format!("检查知识库编译状态失败：{error}"))
}

fn entity_belongs_to(conn: &Connection, entity_id: &str, book_id: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM entity_sources WHERE entity_id = ?1 AND book_id = ?2)",
        params![entity_id, book_id],
        |row| row.get(0),
    )
    .map_err(|error| format!("检查实体来源失败：{error}"))
}

fn entity_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<EntityRow> {
    let aliases: String = row.get(3)?;
    Ok(EntityRow {
        id: row.get(0)?,
        canonical_name: row.get(1)?,
        entry_type: row.get(2)?,
        aliases: parse_aliases(&aliases),
        description: row.get(4)?,
    })
}

fn find_exact(
    conn: &Connection,
    term: &str,
    alias: bool,
    book_id: Option<&str>,
    limit: usize,
) -> Result<Vec<EntityRow>, String> {
    let sql = if alias {
        "SELECT DISTINCT e.id, e.canonical_name, e.type, e.aliases_json, e.description
         FROM entities e
         JOIN json_each(CASE WHEN json_valid(e.aliases_json) THEN e.aliases_json ELSE '[]' END) a
         WHERE e.merged_into IS NULL
           AND a.value COLLATE NOCASE = ?1
           AND (?2 IS NULL OR EXISTS (
               SELECT 1 FROM entity_sources s WHERE s.entity_id = e.id AND s.book_id = ?2))
         ORDER BY e.canonical_name, e.id
         LIMIT ?3"
    } else {
        "SELECT e.id, e.canonical_name, e.type, e.aliases_json, e.description
         FROM entities e
         WHERE e.merged_into IS NULL
           AND e.canonical_name COLLATE NOCASE = ?1
           AND (?2 IS NULL OR EXISTS (
               SELECT 1 FROM entity_sources s WHERE s.entity_id = e.id AND s.book_id = ?2))
         ORDER BY e.canonical_name, e.id
         LIMIT ?3"
    };
    let mut statement = conn
        .prepare(sql)
        .map_err(|error| format!("准备知识库精确查询失败：{error}"))?;
    let rows = statement
        .query_map(params![term, book_id, limit as i64], entity_from_row)
        .map_err(|error| format!("执行知识库精确查询失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取知识库精确结果失败：{error}"))
}

fn escape_like(term: &str) -> String {
    term.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

fn find_contains(
    conn: &Connection,
    term: &str,
    book_id: Option<&str>,
    limit: usize,
) -> Result<Vec<EntityRow>, String> {
    let escaped = escape_like(term);
    let contains = format!("%{escaped}%");
    let prefix = format!("{escaped}%");
    let mut statement = conn
        .prepare(
            "SELECT e.id, e.canonical_name, e.type, e.aliases_json, e.description
             FROM entities e
             WHERE e.merged_into IS NULL
               AND (e.canonical_name LIKE ?1 ESCAPE '\\'
                    OR EXISTS (
                        SELECT 1 FROM json_each(
                            CASE WHEN json_valid(e.aliases_json) THEN e.aliases_json ELSE '[]' END) a
                        WHERE a.value LIKE ?1 ESCAPE '\\'))
             ORDER BY
               CASE WHEN ?3 IS NOT NULL AND EXISTS (
                   SELECT 1 FROM entity_sources s WHERE s.entity_id = e.id AND s.book_id = ?3
               ) THEN 0 ELSE 1 END,
               CASE WHEN e.canonical_name LIKE ?2 ESCAPE '\\' THEN 0 ELSE 1 END,
               length(e.canonical_name), e.canonical_name
             LIMIT ?4",
        )
        .map_err(|error| format!("准备知识库包含查询失败：{error}"))?;
    let rows = statement
        .query_map(
            params![contains, prefix, book_id, limit as i64],
            entity_from_row,
        )
        .map_err(|error| format!("执行知识库包含查询失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取知识库包含结果失败：{error}"))
}

fn materialize(
    conn: &Connection,
    entity: &EntityRow,
    exclude_current: bool,
    current_book: &str,
    match_kind: &str,
) -> Result<Vec<KnowledgeEntry>, String> {
    let mut statement = conn
        .prepare(
            "SELECT s.book_id, b.title, c.definition, c.points_json, c.source_cfis_json,
                    c.version, c.stale, s.first_cfi
             FROM entity_sources s
             JOIN active_books b ON b.id = s.book_id
             LEFT JOIN concept_cards c ON c.id = (
                 SELECT c2.id FROM concept_cards c2
                 WHERE c2.entity_id = s.entity_id AND c2.book_id = s.book_id
                 ORDER BY c2.version DESC LIMIT 1)
             WHERE s.entity_id = ?1
               AND (?2 = 0 OR s.book_id <> ?3)
             ORDER BY CASE WHEN s.book_id = ?3 THEN 0 ELSE 1 END, b.title",
        )
        .map_err(|error| format!("准备知识库释义查询失败：{error}"))?;
    let rows = statement
        .query_map(
            params![entity.id, exclude_current as i64, current_book],
            |row| {
                let definition: Option<String> = row.get(2)?;
                let points: Option<String> = row.get(3)?;
                let cfis: Option<String> = row.get(4)?;
                let version: Option<i64> = row.get(5)?;
                let stale: Option<i64> = row.get(6)?;
                let first_cfi: Option<String> = row.get(7)?;
                let body = definition
                    .filter(|value| !value.trim().is_empty())
                    .or_else(|| entity.description.clone())
                    .unwrap_or_default();
                let mut source_cfis = cfis.as_deref().map(parse_json_list).unwrap_or_default();
                if source_cfis.is_empty() {
                    if let Some(cfi) = first_cfi.filter(|value| !value.trim().is_empty()) {
                        source_cfis.push(cfi);
                    }
                }
                Ok(KnowledgeEntry {
                    entity_id: Some(entity.id.clone()),
                    canonical_name: entity.canonical_name.clone(),
                    entry_type: entity.entry_type.clone(),
                    aliases: entity.aliases.clone(),
                    definition: body,
                    points: points.as_deref().map(parse_json_list).unwrap_or_default(),
                    book_id: row.get(0)?,
                    book_title: row.get(1)?,
                    card_version: version,
                    source_cfis,
                    wiki_path: None,
                    stale: stale.unwrap_or(0) != 0,
                    match_kind: match_kind.to_string(),
                })
            },
        )
        .map_err(|error| format!("执行知识库释义查询失败：{error}"))?;
    let entries = rows
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取知识库释义失败：{error}"))?;
    Ok(entries
        .into_iter()
        .filter(|entry| !entry.definition.trim().is_empty())
        .collect())
}

fn find_wiki(
    conn: &Connection,
    term: &str,
    skip_content: bool,
    limit: usize,
) -> Result<Vec<KnowledgeEntry>, String> {
    let escaped = escape_like(term);
    let contains = format!("%{escaped}%");
    let prefix = format!("{escaped}%");
    let sql = if skip_content {
        "SELECT w.book_id, b.title, COALESCE(NULLIF(w.title, ''), w.path), w.path,
                w.content, w.source_cfis_json, w.stale
         FROM wiki_pages w JOIN active_books b ON b.id = w.book_id
         WHERE w.title LIKE ?1 ESCAPE '\\' OR w.path LIKE ?1 ESCAPE '\\'
         ORDER BY w.stale ASC,
                  CASE WHEN w.title LIKE ?2 ESCAPE '\\' THEN 0 ELSE 1 END,
                  w.updated_at DESC
         LIMIT ?3"
    } else {
        "SELECT w.book_id, b.title, COALESCE(NULLIF(w.title, ''), w.path), w.path,
                w.content, w.source_cfis_json, w.stale
         FROM wiki_pages w JOIN active_books b ON b.id = w.book_id
         WHERE w.title LIKE ?1 ESCAPE '\\' OR w.path LIKE ?1 ESCAPE '\\'
               OR w.content LIKE ?1 ESCAPE '\\'
         ORDER BY w.stale ASC,
                  CASE WHEN w.title LIKE ?2 ESCAPE '\\' THEN 0 ELSE 1 END,
                  w.updated_at DESC
         LIMIT ?3"
    };
    let mut statement = conn
        .prepare(sql)
        .map_err(|error| format!("准备 wiki 释义查询失败：{error}"))?;
    let rows = statement
        .query_map(params![contains, prefix, limit as i64], |row| {
            let content: String = row.get(4)?;
            let cfis: String = row.get(5)?;
            let definition = snippet(&content, 120);
            Ok(KnowledgeEntry {
                entity_id: None,
                canonical_name: row.get(2)?,
                entry_type: "wiki".to_string(),
                aliases: Vec::new(),
                definition,
                points: Vec::new(),
                book_id: row.get(0)?,
                book_title: row.get(1)?,
                card_version: None,
                source_cfis: parse_json_list(&cfis),
                wiki_path: Some(row.get(3)?),
                stale: row.get::<_, i64>(6)? != 0,
                match_kind: "wiki".to_string(),
            })
        })
        .map_err(|error| format!("执行 wiki 释义查询失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取 wiki 释义失败：{error}"))
}

fn snippet(content: &str, limit: usize) -> String {
    let text = content.split_whitespace().collect::<Vec<_>>().join(" ");
    text.chars().take(limit).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{insert_book, NewBook};

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        db::migrate(&conn).unwrap();
        conn
    }

    fn add_book(conn: &Connection, id: &str, title: &str) {
        insert_book(
            conn,
            &NewBook {
                id,
                title,
                author: None,
                language: None,
                format: "epub",
                file_hash: id,
                file_name: &format!("{id}.epub"),
                cover_name: None,
                created_at: 1,
            },
        )
        .unwrap();
    }

    fn add_entity(
        conn: &Connection,
        id: &str,
        name: &str,
        entry_type: &str,
        aliases: &[&str],
        description: Option<&str>,
        merged_into: Option<&str>,
    ) {
        conn.execute(
            "INSERT INTO entities (id, canonical_name, type, description, aliases_json,
                                   merged_into, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 1)",
            params![
                id,
                name,
                entry_type,
                description,
                serde_json::to_string(aliases).unwrap(),
                merged_into
            ],
        )
        .unwrap();
    }

    fn add_source(conn: &Connection, entity_id: &str, book_id: &str, cfi: &str) {
        conn.execute(
            "INSERT INTO entity_sources (entity_id, book_id, first_cfi) VALUES (?1, ?2, ?3)",
            params![entity_id, book_id, cfi],
        )
        .unwrap();
    }

    fn add_card(
        conn: &Connection,
        id: &str,
        entity_id: &str,
        book_id: &str,
        definition: &str,
        points: &[&str],
        cfis: &[&str],
        version: i64,
        stale: bool,
    ) {
        conn.execute(
            "INSERT INTO concept_cards (id, entity_id, book_id, definition, points_json,
                                        source_cfis_json, version, stale, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, 1)",
            params![
                id,
                entity_id,
                book_id,
                definition,
                serde_json::to_string(points).unwrap(),
                serde_json::to_string(cfis).unwrap(),
                version,
                i64::from(stale)
            ],
        )
        .unwrap();
    }

    fn add_wiki(
        conn: &Connection,
        id: &str,
        book_id: &str,
        path: &str,
        title: &str,
        content: &str,
        stale: bool,
    ) {
        conn.execute(
            "INSERT INTO wiki_pages (id, book_id, path, title, source_cfis_json, version,
                                     stale, updated_at, content)
             VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, 1, ?7)",
            params![
                id,
                book_id,
                path,
                title,
                serde_json::to_string(&[format!("cfi-{id}")]).unwrap(),
                i64::from(stale),
                content
            ],
        )
        .unwrap();
    }

    fn terms(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn current_book_exact_uses_latest_card_and_comes_first() {
        let conn = memory_db();
        add_book(&conn, "b1", "本书");
        add_book(&conn, "b2", "他书");
        add_entity(&conn, "e1", "Agent", "concept", &["智能体"], None, None);
        add_source(&conn, "e1", "b1", "cfi-b1");
        add_source(&conn, "e1", "b2", "cfi-b2");
        add_card(
            &conn,
            "c1",
            "e1",
            "b1",
            "旧定义",
            &[],
            &["cfi-old"],
            1,
            false,
        );
        add_card(
            &conn,
            "c2",
            "e1",
            "b1",
            "本书定义",
            &["要点一"],
            &["cfi-new"],
            2,
            false,
        );
        add_card(
            &conn,
            "c3",
            "e1",
            "b2",
            "他书定义",
            &[],
            &["cfi-b2"],
            1,
            true,
        );

        let response = lookup(&conn, &terms(&["agent"]), Some("b1"), None).unwrap();
        assert_eq!(response.entries.len(), 2);
        assert_eq!(response.entries[0].book_id, "b1");
        assert_eq!(response.entries[0].definition, "本书定义");
        assert_eq!(response.entries[0].card_version, Some(2));
        assert_eq!(response.entries[0].points, vec!["要点一"]);
        assert_eq!(response.entries[0].match_kind, "exact");
        assert!(!response.entries[0].stale);
        assert_eq!(response.entries[1].book_id, "b2");
        assert!(response.entries[1].stale);
    }

    #[test]
    fn alias_matches_across_books_and_can_exclude_merged_entities() {
        let conn = memory_db();
        add_book(&conn, "b1", "本书");
        add_book(&conn, "b2", "他书");
        add_entity(
            &conn,
            "e1",
            "Agent",
            "concept",
            &["智能体"],
            Some("说明"),
            None,
        );
        add_source(&conn, "e1", "b2", "cfi-b2");
        add_entity(&conn, "e2", "Agent", "concept", &["代理"], None, Some("e1"));
        add_source(&conn, "e2", "b2", "cfi-b2-2");

        let response = lookup(&conn, &terms(&["智能体"]), Some("b1"), None).unwrap();
        assert_eq!(response.entries.len(), 1);
        assert_eq!(response.entries[0].entity_id.as_deref(), Some("e1"));
        assert_eq!(response.entries[0].match_kind, "alias");
        assert_eq!(response.entries[0].definition, "说明");

        let merged = lookup(&conn, &terms(&["代理"]), Some("b1"), None).unwrap();
        assert!(merged.entries.is_empty());
    }

    #[test]
    fn other_book_exact_is_capped_per_book() {
        let conn = memory_db();
        add_book(&conn, "b1", "本书");
        add_book(&conn, "b2", "他书");
        add_entity(
            &conn,
            "e1",
            "Practice",
            "concept",
            &[],
            Some("定义一"),
            None,
        );
        add_entity(
            &conn,
            "e2",
            "Practice",
            "concept",
            &[],
            Some("定义二"),
            None,
        );
        add_entity(
            &conn,
            "e3",
            "Practice",
            "concept",
            &[],
            Some("定义三"),
            None,
        );
        for id in ["e1", "e2", "e3"] {
            add_source(&conn, id, "b2", "cfi");
        }

        let response = lookup(&conn, &terms(&["practice"]), Some("b1"), None).unwrap();
        assert_eq!(response.entries.len(), OTHER_EXACT_PER_BOOK);
        assert!(response.entries.iter().all(|entry| entry.book_id == "b2"));
    }

    #[test]
    fn contains_matches_are_capped_and_keep_current_book_first() {
        let conn = memory_db();
        add_book(&conn, "b1", "本书");
        add_book(&conn, "b2", "他书");
        add_entity(
            &conn,
            "e1",
            "Reinforcement Learning",
            "concept",
            &[],
            Some("本书"),
            None,
        );
        add_source(&conn, "e1", "b1", "cfi");
        for index in 0..10 {
            let id = format!("o{index}");
            add_entity(
                &conn,
                &id,
                &format!("Learning Theory {index}"),
                "concept",
                &[],
                Some("他书"),
                None,
            );
            add_source(&conn, &id, "b2", "cfi");
        }

        let response = lookup(&conn, &terms(&["learning"]), Some("b1"), None).unwrap();
        assert_eq!(response.entries.len(), CONTAINS_LIMIT);
        assert_eq!(response.entries[0].book_id, "b1");
        assert_eq!(response.entries[0].match_kind, "contains");
    }

    #[test]
    fn wiki_fallback_returns_stale_snippet_with_path() {
        let conn = memory_db();
        add_book(&conn, "b1", "本书");
        add_book(&conn, "b2", "他书");
        add_entity(
            &conn,
            "e0",
            "Other",
            "concept",
            &[],
            Some("本书已有知识"),
            None,
        );
        add_source(&conn, "e0", "b1", "cfi-own");
        let long = "涌现是复杂系统中的整体行为。".repeat(20);
        add_wiki(
            &conn,
            "w1",
            "b2",
            "concepts/emergence.md",
            "涌现",
            &long,
            true,
        );

        let response = lookup(&conn, &terms(&["涌现"]), Some("b1"), None).unwrap();
        assert!(response.current_book_compiled);
        assert_eq!(response.entries.len(), 1);
        let entry = &response.entries[0];
        assert_eq!(entry.match_kind, "wiki");
        assert_eq!(entry.entry_type, "wiki");
        assert_eq!(entry.canonical_name, "涌现");
        assert_eq!(entry.wiki_path.as_deref(), Some("concepts/emergence.md"));
        assert!(entry.stale);
        assert_eq!(entry.definition.chars().count(), 120);
        assert_eq!(entry.entity_id, None);
        assert_eq!(entry.card_version, None);
    }

    #[test]
    fn wiki_results_are_deduped_across_candidates() {
        let conn = memory_db();
        add_book(&conn, "b1", "本书");
        add_book(&conn, "b2", "他书");
        add_wiki(
            &conn,
            "w1",
            "b2",
            "entities/agent.md",
            "Agent",
            "自主行动主体。",
            false,
        );

        let response = lookup(&conn, &terms(&["Agent", "agent"]), Some("b1"), None).unwrap();
        assert_eq!(response.entries.len(), 1);
        assert_eq!(
            response.entries[0].wiki_path.as_deref(),
            Some("entities/agent.md")
        );
    }

    #[test]
    fn empty_result_reports_uncompiled_book_and_records_history_once() {
        let conn = memory_db();
        add_book(&conn, "b1", "本书");

        let response = lookup(&conn, &terms(&["nothing"]), Some("b1"), None).unwrap();
        assert!(response.entries.is_empty());
        assert!(!response.current_book_compiled);

        add_entity(&conn, "e1", "Agent", "concept", &[], Some("定义"), None);
        add_source(&conn, "e1", "b1", "cfi");
        lookup(&conn, &terms(&["Agent"]), Some("b1"), None).unwrap();
        lookup(&conn, &terms(&["Agent"]), Some("b1"), None).unwrap();
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM lookup_history WHERE term = 'Agent' AND book_id = 'b1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn overall_limit_is_respected() {
        let conn = memory_db();
        add_book(&conn, "b1", "本书");
        for index in 0..20 {
            let id = format!("e{index}");
            add_entity(
                &conn,
                &id,
                &format!("Term {index}"),
                "concept",
                &[],
                Some("定义"),
                None,
            );
            add_source(&conn, &id, "b1", "cfi");
        }
        let response = lookup(&conn, &terms(&["Term"]), Some("b1"), Some(4)).unwrap();
        assert_eq!(response.entries.len(), 4);
    }
}

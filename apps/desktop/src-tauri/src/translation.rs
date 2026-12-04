use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::Digest;
use std::time::{SystemTime, UNIX_EPOCH};

/**
 * 译文缓存属于派生资产：键由语言对、provider/model、prompt 版本与术语表版本
 * 共同决定；任一项变化都视为不同条目，避免旧译文被新术语表复用。
 */
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationCacheQuery {
    #[serde(default)]
    pub book_id: Option<String>,
    pub section_index: i64,
    pub paragraph_id: String,
    pub source_hash: String,
    pub source_lang: String,
    pub target_lang: String,
    pub provider: String,
    #[serde(default)]
    pub model: Option<String>,
    pub prompt_version: i64,
    pub glossary_version: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationCacheEntry {
    #[serde(flatten)]
    pub query: TranslationCacheQuery,
    #[serde(default)]
    pub source_text: Option<String>,
    pub translated_text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedTranslation {
    pub translated_text: String,
    pub provider: String,
    pub model: Option<String>,
    pub created_at: i64,
}

fn cache_key(query: &TranslationCacheQuery) -> String {
    let raw = [
        query.book_id.clone().unwrap_or_default(),
        query.section_index.to_string(),
        query.paragraph_id.clone(),
        query.source_hash.clone(),
        query.source_lang.clone(),
        query.target_lang.clone(),
        query.provider.clone(),
        query.model.clone().unwrap_or_default(),
        query.prompt_version.to_string(),
        query.glossary_version.to_string(),
    ]
    .join("\u{1f}");
    hex::encode(sha2::Sha256::digest(raw.as_bytes()))
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis() as i64)
        .unwrap_or(0)
}

pub fn lookup(
    conn: &Connection,
    query: &TranslationCacheQuery,
) -> Result<Option<CachedTranslation>, String> {
    let key = cache_key(query);
    let row = conn
        .query_row(
            "SELECT translated_text, provider, model, created_at
             FROM translation_cache WHERE cache_key = ?1",
            params![key],
            |row| {
                Ok(CachedTranslation {
                    translated_text: row.get(0)?,
                    provider: row.get(1)?,
                    model: row.get(2)?,
                    created_at: row.get(3)?,
                })
            },
        )
        .optional()
        .map_err(|error| format!("读取翻译缓存失败：{error}"))?;

    if row.is_some() {
        conn.execute(
            "UPDATE translation_cache SET last_used_at = ?2 WHERE cache_key = ?1",
            params![key, now_millis()],
        )
        .map_err(|error| format!("更新翻译缓存失败：{error}"))?;
    }
    Ok(row)
}

pub fn store(conn: &Connection, entry: &TranslationCacheEntry) -> Result<(), String> {
    if entry.translated_text.trim().is_empty() {
        return Err("译文为空，未写入缓存".to_string());
    }
    let key = cache_key(&entry.query);
    let now = now_millis();
    conn.execute(
        "INSERT INTO translation_cache (
            cache_key, book_id, section_index, paragraph_id, source_hash, source_text,
            source_lang, target_lang, provider, model, prompt_version, glossary_version,
            translated_text, created_at, last_used_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)
         ON CONFLICT(cache_key) DO UPDATE SET
            translated_text = excluded.translated_text,
            source_text = excluded.source_text,
            last_used_at = excluded.last_used_at",
        params![
            key,
            entry.query.book_id,
            entry.query.section_index,
            entry.query.paragraph_id,
            entry.query.source_hash,
            entry.source_text,
            entry.query.source_lang,
            entry.query.target_lang,
            entry.query.provider,
            entry.query.model,
            entry.query.prompt_version,
            entry.query.glossary_version,
            entry.translated_text,
            now,
        ],
    )
    .map_err(|error| format!("写入翻译缓存失败：{error}"))?;
    Ok(())
}

pub fn clear(conn: &Connection, book_id: Option<&str>) -> Result<usize, String> {
    let removed = match book_id {
        Some(id) => conn.execute(
            "DELETE FROM translation_cache WHERE book_id = ?1",
            params![id],
        ),
        None => conn.execute("DELETE FROM translation_cache", []),
    }
    .map_err(|error| format!("清理翻译缓存失败：{error}"))?;
    match book_id {
        Some(id) => conn.execute(
            "DELETE FROM translation_chapters WHERE book_id = ?1",
            params![id],
        ),
        None => conn.execute("DELETE FROM translation_chapters", []),
    }
    .map_err(|error| format!("清理章节翻译状态失败：{error}"))?;
    Ok(removed)
}

/** 按节取缓存，供整章/全书翻译一次性载入已在库的段落译文。 */
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SectionCacheQuery {
    #[serde(default)]
    pub book_id: Option<String>,
    pub section_index: i64,
    pub target_lang: String,
    pub provider: String,
    #[serde(default)]
    pub model: Option<String>,
    pub prompt_version: i64,
    pub glossary_version: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SectionCacheEntry {
    pub paragraph_id: String,
    pub source_hash: String,
    pub translated_text: String,
}

pub fn section_entries(
    conn: &Connection,
    query: &SectionCacheQuery,
) -> Result<Vec<SectionCacheEntry>, String> {
    let mut statement = conn
        .prepare(
            "SELECT paragraph_id, source_hash, translated_text
             FROM translation_cache
             WHERE book_id IS ?1
               AND section_index = ?2
               AND target_lang = ?3
               AND provider = ?4
               AND COALESCE(model, '') = ?5
               AND prompt_version = ?6
               AND glossary_version = ?7",
        )
        .map_err(|error| format!("读取章节译文缓存失败：{error}"))?;
    let rows = statement
        .query_map(
            params![
                query.book_id,
                query.section_index,
                query.target_lang,
                query.provider,
                query.model.clone().unwrap_or_default(),
                query.prompt_version,
                query.glossary_version,
            ],
            |row| {
                Ok(SectionCacheEntry {
                    paragraph_id: row.get(0)?,
                    source_hash: row.get(1)?,
                    translated_text: row.get(2)?,
                })
            },
        )
        .map_err(|error| format!("读取章节译文缓存失败：{error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("读取章节译文缓存失败：{error}"))
}

/**
 * 章节级状态只用于判断「这一节是否做过整章翻译」，决定重新打开时是否回放缓存。
 * 段落是否命中仍由缓存键（模型、prompt、术语表版本）判定，状态过期不会带出旧译文。
 */
pub fn chapter_status(
    conn: &Connection,
    book_id: &str,
    section_index: i64,
    target_lang: &str,
    provider: &str,
) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT status FROM translation_chapters
         WHERE book_id = ?1 AND section_index = ?2 AND target_lang = ?3 AND provider = ?4",
        params![book_id, section_index, target_lang, provider],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| format!("读取章节翻译状态失败：{error}"))
}

pub fn set_chapter_status(
    conn: &Connection,
    book_id: &str,
    section_index: i64,
    target_lang: &str,
    provider: &str,
    status: &str,
) -> Result<(), String> {
    if status != "partial" && status != "complete" {
        return Err("未知的章节翻译状态".to_string());
    }
    conn.execute(
        "INSERT INTO translation_chapters (
            book_id, section_index, target_lang, provider, status, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(book_id, section_index, target_lang) DO UPDATE SET
            provider = excluded.provider,
            status = excluded.status,
            updated_at = excluded.updated_at",
        params![
            book_id,
            section_index,
            target_lang,
            provider,
            status,
            now_millis(),
        ],
    )
    .map_err(|error| format!("写入章节翻译状态失败：{error}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&conn).unwrap();
        conn.execute(
            "INSERT INTO books (id, title, format, file_hash, file_name, created_at)
             VALUES ('book-1', '测试书', 'epub', 'hash', 'book.epub', 1)",
            [],
        )
        .unwrap();
        conn
    }

    fn query(book_id: Option<&str>) -> TranslationCacheQuery {
        TranslationCacheQuery {
            book_id: book_id.map(|value| value.to_string()),
            section_index: 2,
            paragraph_id: "p-3".to_string(),
            source_hash: "abc".to_string(),
            source_lang: "en".to_string(),
            target_lang: "zh".to_string(),
            provider: "llm".to_string(),
            model: Some("gpt-x".to_string()),
            prompt_version: 1,
            glossary_version: 1,
        }
    }

    fn entry(book_id: Option<&str>, text: &str) -> TranslationCacheEntry {
        TranslationCacheEntry {
            query: query(book_id),
            source_text: Some("source".to_string()),
            translated_text: text.to_string(),
        }
    }

    #[test]
    fn stores_and_hits_the_same_key() {
        let conn = memory_db();
        store(&conn, &entry(Some("book-1"), "译文")).unwrap();
        let hit = lookup(&conn, &query(Some("book-1"))).unwrap().unwrap();
        assert_eq!(hit.translated_text, "译文");
        assert_eq!(hit.provider, "llm");
        assert_eq!(hit.model.as_deref(), Some("gpt-x"));
    }

    #[test]
    fn isolates_by_language_provider_and_glossary_version() {
        let conn = memory_db();
        store(&conn, &entry(Some("book-1"), "译文")).unwrap();

        let mut other_lang = query(Some("book-1"));
        other_lang.target_lang = "ja".to_string();
        assert!(lookup(&conn, &other_lang).unwrap().is_none());

        let mut other_provider = query(Some("book-1"));
        other_provider.provider = "llm:other".to_string();
        other_provider.model = None;
        assert!(lookup(&conn, &other_provider).unwrap().is_none());

        let mut other_glossary = query(Some("book-1"));
        other_glossary.glossary_version = 2;
        assert!(lookup(&conn, &other_glossary).unwrap().is_none());
    }

    #[test]
    fn upsert_replaces_and_clear_can_scope_to_book() {
        let conn = memory_db();
        store(&conn, &entry(Some("book-1"), "旧译文")).unwrap();
        store(&conn, &entry(Some("book-1"), "新译文")).unwrap();
        let hit = lookup(&conn, &query(Some("book-1"))).unwrap().unwrap();
        assert_eq!(hit.translated_text, "新译文");

        let mut anonymous = entry(None, "无书译文");
        anonymous.query.paragraph_id = "p-9".to_string();
        store(&conn, &anonymous).unwrap();

        assert_eq!(clear(&conn, Some("book-1")).unwrap(), 1);
        assert!(lookup(&conn, &query(Some("book-1"))).unwrap().is_none());
        let mut anonymous_query = query(None);
        anonymous_query.paragraph_id = "p-9".to_string();
        assert!(lookup(&conn, &anonymous_query).unwrap().is_some());
        assert_eq!(clear(&conn, None).unwrap(), 1);
    }

    #[test]
    fn section_entries_only_return_matching_version() {
        let conn = memory_db();
        store(&conn, &entry(Some("book-1"), "译文")).unwrap();
        let mut other = entry(Some("book-1"), "别的段落");
        other.query.paragraph_id = "p-4".to_string();
        other.query.section_index = 3;
        store(&conn, &other).unwrap();

        let query = SectionCacheQuery {
            book_id: Some("book-1".to_string()),
            section_index: 2,
            target_lang: "zh".to_string(),
            provider: "llm".to_string(),
            model: Some("gpt-x".to_string()),
            prompt_version: 1,
            glossary_version: 1,
        };
        let rows = section_entries(&conn, &query).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].paragraph_id, "p-3");
        assert_eq!(rows[0].translated_text, "译文");

        let mut changed = query.clone();
        changed.glossary_version = 2;
        assert!(section_entries(&conn, &changed).unwrap().is_empty());
    }

    #[test]
    fn chapter_status_is_scoped_and_cleared_with_cache() {
        let conn = memory_db();
        assert!(chapter_status(&conn, "book-1", 2, "zh", "llm:main")
            .unwrap()
            .is_none());
        set_chapter_status(&conn, "book-1", 2, "zh", "llm:main", "partial").unwrap();
        assert_eq!(
            chapter_status(&conn, "book-1", 2, "zh", "llm:main")
                .unwrap()
                .as_deref(),
            Some("partial")
        );
        assert!(chapter_status(&conn, "book-1", 2, "ja", "llm:main")
            .unwrap()
            .is_none());
        assert!(set_chapter_status(&conn, "book-1", 2, "zh", "llm:main", "hidden").is_err());

        set_chapter_status(&conn, "book-1", 2, "zh", "llm:main", "complete").unwrap();
        assert_eq!(
            chapter_status(&conn, "book-1", 2, "zh", "llm:main")
                .unwrap()
                .as_deref(),
            Some("complete")
        );

        clear(&conn, Some("book-1")).unwrap();
        assert!(chapter_status(&conn, "book-1", 2, "zh", "llm:main")
            .unwrap()
            .is_none());
    }
}

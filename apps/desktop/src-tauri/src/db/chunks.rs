use super::schema::with_transaction;
use super::time::now_millis;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::Digest;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chapter {
    pub id: String,
    pub book_id: String,
    pub idx: i64,
    pub label: String,
    pub href: String,
    pub char_start: i64,
    pub char_count: i64,
    pub hidden_flow: bool,
    pub extract_version: i64,
    /** 章节正文 sha256，用于增量编译判定正文是否变化。 */
    pub text_hash: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewChapter {
    pub idx: i64,
    pub label: String,
    pub href: String,
    pub text: String,
    pub hidden_flow: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterSearchHit {
    pub chapter_id: String,
    pub idx: i64,
    pub label: String,
    pub char_start: i64,
    pub snippet: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewChunk {
    pub chapter_id: String,
    pub ordinal: i64,
    pub cfi: Option<String>,
    pub text: String,
    pub char_start: i64,
    pub char_end: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkVectorInput {
    pub chunk_id: String,
    pub vector: Vec<f32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkHit {
    pub chunk_id: String,
    pub chapter_id: Option<String>,
    pub chapter_index: Option<i64>,
    pub char_start: i64,
    pub char_end: i64,
    pub cfi: Option<String>,
    pub score: f64,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkRecord {
    pub chunk_id: String,
    pub book_id: String,
    pub chapter_id: Option<String>,
    pub chapter_index: Option<i64>,
    pub char_start: i64,
    pub char_end: i64,
    pub cfi: Option<String>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkContext {
    pub chunk_id: Option<String>,
    pub chapter_id: Option<String>,
    pub chapter_index: Option<i64>,
    pub cfi: String,
    pub char_start: i64,
    pub char_end: i64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkAnchor {
    pub chapter_id: Option<String>,
    pub cfi: String,
    pub char_start: i64,
    pub char_end: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkIndexStatus {
    pub chunk_count: i64,
    pub indexed_count: i64,
    pub split_version: i64,
    pub model_version: String,
}

fn row_to_chapter(row: &rusqlite::Row<'_>) -> rusqlite::Result<Chapter> {
    Ok(Chapter {
        id: row.get(0)?,
        book_id: row.get(1)?,
        idx: row.get(2)?,
        label: row.get(3)?,
        href: row.get(4)?,
        char_start: row.get(5)?,
        char_count: row.get(6)?,
        hidden_flow: row.get::<_, i64>(7)? != 0,
        extract_version: row.get(8)?,
        text_hash: row.get(9)?,
    })
}

pub fn list_chapters(conn: &Connection, book_id: &str) -> Result<Vec<Chapter>, String> {
    let mut statement = conn
        .prepare(
            "SELECT id, book_id, idx, label, href, char_start, char_count, hidden_flow,
                    extract_version, text_hash
             FROM chapters WHERE book_id = ?1 ORDER BY idx",
        )
        .map_err(|error| format!("读取章节失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], row_to_chapter)
        .map_err(|error| format!("读取章节失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取章节失败：{error}"))
}

pub fn get_chapter_text(conn: &Connection, chapter_id: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT text FROM chapter_text WHERE chapter_id = ?1",
        params![chapter_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| format!("读取章节正文失败：{error}"))
}

/** 没有空格分词的文字：CJK、谚文、泰文，索引时逐字拆 token。 */
fn is_unsegmented(ch: char) -> bool {
    matches!(
        ch as u32,
        0x0E00..=0x0E7F   // 泰文
        | 0x3040..=0x30FF // 日文假名
        | 0x3400..=0x4DBF // 扩展 A
        | 0x4E00..=0x9FFF // 基本汉字
        | 0xAC00..=0xD7AF // 谚文
        | 0xF900..=0xFAFF // 兼容汉字
    )
}

/**
 * unicode61 会把连续汉字当成一个整词，导致「全新」搜不到「全新内容」。
 * 索引时在汉字两侧补空格，让每个汉字成为独立 token；原文另存 chapter_text。
 * 泰文同理：整句会被当成一个 token。
 */
pub(crate) fn index_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + text.len() / 2);
    for ch in text.chars() {
        if is_unsegmented(ch) {
            out.push(' ');
            out.push(ch);
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    out
}

pub(super) fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/** 查询按与索引一致的方式切分，整体包成短语；引号按 FTS5 规则转义。 */
pub(crate) fn index_query(query: &str) -> String {
    let spaced = index_text(&collapse_whitespace(query));
    format!("\"{}\"", spaced.replace('"', "\"\""))
}

pub(super) fn make_snippet(text: &str, needle: &str, radius: usize) -> String {
    let collapsed = collapse_whitespace(text);
    let lowered = collapsed.to_lowercase();
    let target = collapse_whitespace(needle).to_lowercase();
    let Some(byte_index) = lowered.find(&target) else {
        return collapsed.chars().take(radius * 2).collect();
    };
    // 少数语言小写化会改变字节长度；边界不合法时退回摘要开头
    if !collapsed.is_char_boundary(byte_index) {
        return collapsed.chars().take(radius * 2).collect();
    }
    let start = collapsed[..byte_index]
        .char_indices()
        .rev()
        .nth(radius)
        .map(|(index, _)| index)
        .unwrap_or(0);
    let end = collapsed[byte_index..]
        .char_indices()
        .nth(radius + target.chars().count())
        .map(|(index, _)| byte_index + index)
        .unwrap_or(collapsed.len());
    let mut snippet = String::new();
    if start > 0 {
        snippet.push('…');
    }
    snippet.push_str(&collapsed[start..end]);
    if end < collapsed.len() {
        snippet.push('…');
    }
    snippet
}

/** 疑问骨架与元信息词：留着会把目录、标题顶到检索结果最前。 */
const QUERY_STOPWORDS: &[&str] = &[
    "请结合本书内容",
    "请结合本书",
    "是什么意思",
    "为什么",
    "是什么",
    "有哪些",
    "怎么样",
    "怎么",
    "如何",
    "什么",
    "哪些",
    "是否",
    "请给出",
    "请引用",
    "对于",
    "关于",
    "以及",
    "或者",
    "还是",
    "可以",
    "需要",
    "本书",
    "书里",
    "书中",
    "作者",
    "章节",
    "后面",
    "说明",
    "依据",
    "原文",
    "内容",
];

const MAX_QUERY_TERMS: usize = 24;
/** 出现在超过这个比例切分块里的词多半是全书通用词，兜底检索时剔除。 */
const COMMON_TERM_RATIO: f64 = 0.25;

fn push_term(terms: &mut Vec<String>, term: String) {
    if !term.is_empty() && !terms.iter().any(|existing| existing == &term) {
        terms.push(term);
    }
}

fn push_run(terms: &mut Vec<String>, run: &mut String, cjk: bool) {
    if run.is_empty() {
        return;
    }
    let text = std::mem::take(run);
    if !cjk {
        if (2..=40).contains(&text.chars().count()) {
            push_term(terms, text.to_lowercase());
        }
        return;
    }
    let chars: Vec<char> = text.chars().collect();
    // 短词整体保留意图；长句只取相邻二元组，避免整句永远匹配不上。
    if (2..=6).contains(&chars.len()) {
        push_term(terms, text.clone());
    }
    if chars.len() >= 3 {
        for pair in chars.windows(2) {
            push_term(terms, pair.iter().collect());
        }
    }
}

/**
 * 自然语言问句 → 检索词。
 *
 * 逐字索引下整句包成短语几乎必然 0 命中，所以先去掉疑问骨架，
 * 再按「小写词 / CJK 词组 + 相邻二元组」拆成可 OR 的词。
 */
fn query_terms(query: &str) -> Vec<String> {
    let mut text = query.to_lowercase();
    for word in QUERY_STOPWORDS {
        text = text.replace(word, " ");
    }
    let mut terms = Vec::new();
    for segment in text.split(|ch: char| !ch.is_alphanumeric() && !is_unsegmented(ch)) {
        let mut run = String::new();
        let mut kind: Option<bool> = None;
        for ch in segment.chars() {
            let cjk = is_unsegmented(ch);
            if kind != Some(cjk) {
                push_run(&mut terms, &mut run, kind.unwrap_or(false));
                kind = Some(cjk);
            }
            run.push(ch);
        }
        push_run(&mut terms, &mut run, kind.unwrap_or(false));
    }
    terms
}

fn term_doc_freq(conn: &Connection, book_id: &str, term: &str) -> Result<i64, String> {
    conn.query_row(
        "SELECT count(*) FROM chunk_fts
         JOIN chunks k ON k.id = chunk_fts.chunk_id
         WHERE chunk_fts MATCH ?1 AND k.book_id = ?2",
        params![index_query(term), book_id],
        |row| row.get(0),
    )
    .map_err(|error| format!("统计检索词失败：{error}"))
}

/** 稀有词优先：全书通用词只会把目录和标题顶上来。 */
fn select_query_terms(
    conn: &Connection,
    book_id: &str,
    query: &str,
) -> Result<Vec<String>, String> {
    let terms = query_terms(query);
    if terms.is_empty() {
        return Ok(Vec::new());
    }
    let total: i64 = conn
        .query_row(
            "SELECT count(*) FROM chunks WHERE book_id = ?1",
            params![book_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("统计切分块失败：{error}"))?;
    if total <= 0 {
        return Ok(Vec::new());
    }
    let mut stats = Vec::new();
    for term in terms {
        let df = term_doc_freq(conn, book_id, &term)?;
        if df > 0 {
            stats.push((term, df));
        }
    }
    if stats.is_empty() {
        return Ok(Vec::new());
    }
    let common = ((total as f64) * COMMON_TERM_RATIO).floor().max(1.0) as i64;
    let mut rare: Vec<(String, i64)> = stats
        .iter()
        .filter(|(_, df)| *df <= common)
        .cloned()
        .collect();
    if rare.is_empty() {
        rare = stats;
    }
    rare.sort_by(|left, right| left.1.cmp(&right.1));
    rare.truncate(MAX_QUERY_TERMS);
    Ok(rare.into_iter().map(|(term, _)| term).collect())
}

fn make_snippet_for(text: &str, needles: &[String], radius: usize) -> String {
    let collapsed = collapse_whitespace(text);
    let lowered = collapsed.to_lowercase();
    let needle = needles.iter().find(|needle| {
        let lowered_needle = collapse_whitespace(needle).to_lowercase();
        !lowered_needle.is_empty() && lowered.contains(&lowered_needle)
    });
    match needle {
        Some(needle) => make_snippet(text, needle, radius),
        None => collapsed.chars().take(radius * 2).collect(),
    }
}

fn match_chunks(
    conn: &Connection,
    book_id: &str,
    matcher: &str,
    limit: usize,
    needles: &[String],
) -> Result<Vec<ChunkHit>, String> {
    let limit = limit.clamp(1, 200) as i64;
    let mut statement = conn
        .prepare(
            "SELECT k.id, k.chapter_id, c.idx, k.char_start, k.char_end, k.cfi,
                    k.text, -bm25(chunk_fts)
             FROM chunk_fts
             JOIN chunks k ON k.id = chunk_fts.chunk_id
             JOIN active_books b ON b.id = k.book_id
             LEFT JOIN chapters c ON c.id = k.chapter_id
             WHERE chunk_fts MATCH ?2 AND k.book_id = ?1
             ORDER BY bm25(chunk_fts)
             LIMIT ?3",
        )
        .map_err(|error| format!("检索切分失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id, matcher, limit], |row| {
            let text: String = row.get(6)?;
            Ok(ChunkHit {
                chunk_id: row.get(0)?,
                chapter_id: row.get(1)?,
                chapter_index: row.get(2)?,
                char_start: row.get(3)?,
                char_end: row.get(4)?,
                cfi: row.get(5)?,
                score: row.get(7)?,
                snippet: make_snippet_for(&text, needles, 60),
            })
        })
        .map_err(|error| format!("检索切分失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("检索切分失败：{error}"))
}

/**
 * 用本次抽取结果整体替换某本书的章节。
 * 章节 id 由 book_id + idx 决定，重复上报幂等；char_start 按字符累计。
 */
pub fn replace_chapters(
    conn: &Connection,
    book_id: &str,
    extract_version: i64,
    chapters: &[NewChapter],
) -> Result<usize, String> {
    with_transaction(conn, |conn| {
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

        conn.execute(
            "DELETE FROM chapter_fts WHERE chapter_id IN
             (SELECT id FROM chapters WHERE book_id = ?1)",
            params![book_id],
        )
        .map_err(|error| format!("清理章节索引失败：{error}"))?;
        conn.execute("DELETE FROM chapters WHERE book_id = ?1", params![book_id])
            .map_err(|error| format!("清理旧章节失败：{error}"))?;

        let now = now_millis();
        let mut char_start = 0_i64;
        for chapter in chapters {
            let id = format!("{book_id}:{}", chapter.idx);
            let char_count = chapter.text.chars().count() as i64;
            let text_hash = hex::encode(sha2::Sha256::digest(chapter.text.as_bytes()));
            conn.execute(
                "INSERT INTO chapters
                 (id, book_id, idx, label, href, char_start, char_count,
                  hidden_flow, extract_version, created_at, text_hash)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    id,
                    book_id,
                    chapter.idx,
                    chapter.label,
                    chapter.href,
                    char_start,
                    char_count,
                    i64::from(chapter.hidden_flow),
                    extract_version,
                    now,
                    text_hash
                ],
            )
            .map_err(|error| format!("写入章节失败：{error}"))?;
            conn.execute(
                "INSERT INTO chapter_text (chapter_id, text) VALUES (?1, ?2)",
                params![id, chapter.text],
            )
            .map_err(|error| format!("写入章节正文失败：{error}"))?;
            conn.execute(
                "INSERT INTO chapter_fts (chapter_id, text) VALUES (?1, ?2)",
                params![id, index_text(&chapter.text)],
            )
            .map_err(|error| format!("写入章节索引失败：{error}"))?;
            // 稳定页码只累计可见流；隐藏流的 char_start 与相邻章一致，不推进页码。
            if !chapter.hidden_flow {
                char_start += char_count;
            }
        }
        Ok(chapters.len())
    })
}

pub fn search_chapters(
    conn: &Connection,
    book_id: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<ChapterSearchHit>, String> {
    let phrase = query.trim();
    if phrase.is_empty() {
        return Ok(Vec::new());
    }
    let matcher = index_query(phrase);
    let limit = limit.clamp(1, 200) as i64;
    let mut statement = conn
        .prepare(
            "SELECT c.id, c.idx, c.label, c.char_start, t.text
             FROM chapter_fts
             JOIN chapters c ON c.id = chapter_fts.chapter_id
             JOIN active_books b ON b.id = c.book_id
             JOIN chapter_text t ON t.chapter_id = c.id
             WHERE chapter_fts MATCH ?2 AND c.book_id = ?1
             ORDER BY bm25(chapter_fts)
             LIMIT ?3",
        )
        .map_err(|error| format!("检索章节失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id, matcher, limit], |row| {
            let text: String = row.get(4)?;
            Ok(ChapterSearchHit {
                chapter_id: row.get(0)?,
                idx: row.get(1)?,
                label: row.get(2)?,
                char_start: row.get(3)?,
                snippet: make_snippet(&text, phrase, 40),
            })
        })
        .map_err(|error| format!("检索章节失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("检索章节失败：{error}"))
}

/**
 * 整体替换某本书的切分结果。块 id = chapter_id#ordinal，重复索引幂等；
 * 旧块删除时 chunk_vectors 由外键级联清理，向量需随后重新写入。
 */
pub fn replace_chunks(
    conn: &Connection,
    book_id: &str,
    split_version: i64,
    model_version: &str,
    chunks: &[NewChunk],
) -> Result<usize, String> {
    if split_version <= 0 {
        return Err("切分版本必须为正整数".to_string());
    }
    if model_version.len() > 128 {
        return Err("模型版本过长".to_string());
    }
    with_transaction(conn, |conn| {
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

        conn.execute(
            "DELETE FROM chunk_fts WHERE chunk_id IN
             (SELECT id FROM chunks WHERE book_id = ?1)",
            params![book_id],
        )
        .map_err(|error| format!("清理切分索引失败：{error}"))?;
        // 不依赖 PRAGMA foreign_keys 的级联，显式清向量
        conn.execute(
            "DELETE FROM chunk_vectors WHERE chunk_id IN
             (SELECT id FROM chunks WHERE book_id = ?1)",
            params![book_id],
        )
        .map_err(|error| format!("清理旧向量失败：{error}"))?;
        conn.execute("DELETE FROM chunks WHERE book_id = ?1", params![book_id])
            .map_err(|error| format!("清理旧切分失败：{error}"))?;

        let mut inserted = 0;
        for chunk in chunks {
            let owned: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM chapters WHERE id = ?1 AND book_id = ?2",
                    params![chunk.chapter_id, book_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| format!("校验章节失败：{error}"))?;
            if owned.is_none() {
                return Err(format!("章节不属于本书：{}", chunk.chapter_id));
            }
            if chunk.char_end < chunk.char_start || chunk.char_start < 0 {
                return Err("切分偏移无效".to_string());
            }
            let id = format!("{}#{}", chunk.chapter_id, chunk.ordinal);
            conn.execute(
                "INSERT INTO chunks
                 (id, book_id, chapter_id, cfi, text, char_start, char_end,
                  split_version, model_version)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    id,
                    book_id,
                    chunk.chapter_id,
                    chunk.cfi,
                    chunk.text,
                    chunk.char_start,
                    chunk.char_end,
                    split_version,
                    model_version
                ],
            )
            .map_err(|error| format!("写入切分块失败：{error}"))?;
            conn.execute(
                "INSERT INTO chunk_fts (chunk_id, text) VALUES (?1, ?2)",
                params![id, index_text(&chunk.text)],
            )
            .map_err(|error| format!("写入切分索引失败：{error}"))?;
            inserted += 1;
        }
        Ok(inserted)
    })
}

/**
 * 章节内容签名：id + 正文哈希的有序列表。
 * 替换前后签名一致说明正文未变，调用方可据此避免把产物误判为过期。
 */
pub fn chapter_signature(conn: &Connection, book_id: &str) -> Result<Vec<String>, String> {
    let mut statement = conn
        .prepare(
            "SELECT id || ':' || COALESCE(text_hash, '')
             FROM chapters WHERE book_id = ?1 ORDER BY id",
        )
        .map_err(|error| format!("准备章节签名查询失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], |row| row.get::<_, String>(0))
        .map_err(|error| format!("查询章节签名失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取章节签名失败：{error}"))
}

/// 切分签名：块 id、切分版本、模型版本与偏移/长度的有序列表；
/// 重切、换模型或块边界变化后不同。
pub fn chunk_signature(conn: &Connection, book_id: &str) -> Result<Vec<String>, String> {
    let mut statement = conn
        .prepare(
            "SELECT id || ':' || split_version || ':' || model_version
                    || ':' || char_start || ':' || char_end || ':' || length(text)
             FROM chunks WHERE book_id = ?1 ORDER BY id",
        )
        .map_err(|error| format!("准备切分签名查询失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], |row| row.get::<_, String>(0))
        .map_err(|error| format!("查询切分签名失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取切分签名失败：{error}"))
}

pub fn upsert_chunk_vectors(
    conn: &Connection,
    model_version: &str,
    vectors: &[ChunkVectorInput],
) -> Result<usize, String> {
    if model_version.trim().is_empty() {
        return Err("模型版本不能为空".to_string());
    }
    if model_version.len() > 128 {
        return Err("模型版本过长".to_string());
    }
    with_transaction(conn, |conn| {
        let mut written = 0;
        for item in vectors {
            if item.vector.is_empty() {
                return Err("向量不能为空".to_string());
            }
            if item.vector.iter().any(|value| !value.is_finite()) {
                return Err("向量包含非法数值".to_string());
            }
            let exists: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM chunks WHERE id = ?1",
                    params![item.chunk_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| format!("校验切分块失败：{error}"))?;
            if exists.is_none() {
                return Err(format!("切分块不存在：{}", item.chunk_id));
            }
            let norm = item
                .vector
                .iter()
                .map(|value| (*value as f64) * (*value as f64))
                .sum::<f64>()
                .sqrt();
            let mut blob = Vec::with_capacity(item.vector.len() * 4);
            for value in &item.vector {
                blob.extend_from_slice(&value.to_le_bytes());
            }
            conn.execute(
                "INSERT INTO chunk_vectors (chunk_id, vector, dim, norm)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(chunk_id) DO UPDATE SET
                   vector = excluded.vector, dim = excluded.dim, norm = excluded.norm",
                params![item.chunk_id, blob, item.vector.len() as i64, norm],
            )
            .map_err(|error| format!("写入向量失败：{error}"))?;
            conn.execute(
                "UPDATE chunks SET model_version = ?2 WHERE id = ?1",
                params![item.chunk_id, model_version],
            )
            .map_err(|error| format!("更新切分模型版本失败：{error}"))?;
            written += 1;
        }
        Ok(written)
    })
}

pub fn search_chunks_fts(
    conn: &Connection,
    book_id: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<ChunkHit>, String> {
    let phrase = query.trim();
    if phrase.is_empty() {
        return Ok(Vec::new());
    }
    let limit = limit.clamp(1, 200);
    // 精确短语优先，保持短词/原句检索的原有排序。
    let mut hits = match_chunks(
        conn,
        book_id,
        &index_query(phrase),
        limit,
        &[phrase.to_string()],
    )?;
    if hits.len() >= limit {
        return Ok(hits);
    }
    // 短语不足时按检索词 OR 兜底：整句问句在逐字索引里几乎不可能整段命中。
    let terms = select_query_terms(conn, book_id, phrase)?;
    if terms.is_empty() {
        return Ok(hits);
    }
    let matcher = terms
        .iter()
        .map(|term| index_query(term))
        .collect::<Vec<_>>()
        .join(" OR ");
    let extra = match_chunks(conn, book_id, &matcher, 200, &terms)?;
    let mut seen: std::collections::HashSet<String> =
        hits.iter().map(|hit| hit.chunk_id.clone()).collect();
    for hit in extra {
        if hits.len() >= limit {
            break;
        }
        if seen.insert(hit.chunk_id.clone()) {
            hits.push(hit);
        }
    }
    Ok(hits)
}

pub fn search_chunks_vector(
    conn: &Connection,
    book_id: &str,
    query: &[f32],
    limit: usize,
) -> Result<Vec<ChunkHit>, String> {
    if query.is_empty() {
        return Err("查询向量不能为空".to_string());
    }
    if query.iter().any(|value| !value.is_finite()) {
        return Err("查询向量包含非法数值".to_string());
    }
    let query_norm = query
        .iter()
        .map(|value| (*value as f64) * (*value as f64))
        .sum::<f64>()
        .sqrt();
    if query_norm <= f64::EPSILON {
        return Ok(Vec::new());
    }

    let mut statement = conn
        .prepare(
            "SELECT k.id, k.chapter_id, c.idx, k.char_start, k.char_end, k.cfi,
                    k.text, v.vector, v.dim, v.norm
             FROM chunks k
             JOIN chunk_vectors v ON v.chunk_id = k.id
             JOIN active_books b ON b.id = k.book_id
             LEFT JOIN chapters c ON c.id = k.chapter_id
             WHERE k.book_id = ?1",
        )
        .map_err(|error| format!("读取向量失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<i64>>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, Vec<u8>>(7)?,
                row.get::<_, i64>(8)?,
                row.get::<_, f64>(9)?,
            ))
        })
        .map_err(|error| format!("读取向量失败：{error}"))?;

    let mut scored: Vec<ChunkHit> = Vec::new();
    for row in rows {
        let (chunk_id, chapter_id, chapter_index, char_start, char_end, cfi, text, blob, dim, norm) =
            row.map_err(|error| format!("读取向量失败：{error}"))?;
        if dim as usize != query.len() || blob.len() != query.len() * 4 {
            continue;
        }
        if norm <= f64::EPSILON {
            continue;
        }
        let mut dot = 0_f64;
        for (index, value) in query.iter().enumerate() {
            let offset = index * 4;
            let stored = f32::from_le_bytes([
                blob[offset],
                blob[offset + 1],
                blob[offset + 2],
                blob[offset + 3],
            ]);
            dot += (*value as f64) * (stored as f64);
        }
        let score = dot / (query_norm * norm);
        scored.push(ChunkHit {
            chunk_id,
            chapter_id,
            chapter_index,
            char_start,
            char_end,
            cfi,
            score,
            snippet: text.chars().take(120).collect(),
        });
    }

    scored.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.chunk_id.cmp(&b.chunk_id))
    });
    scored.truncate(limit.clamp(1, 200));
    Ok(scored)
}

/// 编译可用的章节锚点：来源是阅读器上报的 chunk CFI，不在此处重新生成。
pub fn list_chunk_anchors(conn: &Connection, book_id: &str) -> Result<Vec<ChunkAnchor>, String> {
    let mut statement = conn
        .prepare(
            "SELECT chapter_id, cfi, char_start, char_end FROM chunks
             WHERE book_id = ?1 AND cfi IS NOT NULL AND cfi <> ''
             ORDER BY chapter_id, char_start",
        )
        .map_err(|error| format!("准备读取章节锚点失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id], |row| {
            Ok(ChunkAnchor {
                chapter_id: row.get(0)?,
                cfi: row.get(1)?,
                char_start: row.get(2)?,
                char_end: row.get(3)?,
            })
        })
        .map_err(|error| format!("读取章节锚点失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取章节锚点失败：{error}"))
}

/** 解析本应用生成的定位锚点：TXT 为章节序号+万分比，PDF 为页序号。 */
fn chapter_anchor_position(anchor: &str) -> Option<(i64, Option<f64>)> {
    let trimmed = anchor.trim();
    if let Some(rest) = trimmed.strip_prefix("txt::") {
        let mut parts = rest.split("::");
        let index = parts.next()?.parse::<i64>().ok()?;
        let fraction = parts.next().and_then(|value| value.parse::<f64>().ok());
        return Some((index, fraction));
    }
    if let Some(rest) = trimmed.strip_prefix("pdf::") {
        let index = rest.parse::<i64>().ok()?;
        return Some((index, Some(0.0)));
    }
    None
}

/**
 * 按锚点返回命中块及其前后文。优先精确匹配块 CFI；
 * 否则按 txt/pdf 锚点定位到章节内最近的块，用于「跳到阅读位置」类引用。
 */
pub fn chunk_context(
    conn: &Connection,
    book_id: &str,
    cfi: &str,
    before: usize,
    after: usize,
) -> Result<Option<ChunkContext>, String> {
    let anchor = cfi.trim();
    if anchor.is_empty() {
        return Ok(None);
    }
    let exact = conn
        .query_row(
            "SELECT k.id, k.chapter_id, c.idx, k.cfi, k.char_start, k.char_end, t.text
             FROM chunks k
             JOIN chapters c ON c.id = k.chapter_id
             JOIN active_books b ON b.id = k.book_id
             JOIN chapter_text t ON t.chapter_id = c.id
             WHERE k.book_id = ?1 AND k.cfi = ?2
             ORDER BY k.char_start
             LIMIT 1",
            params![book_id, anchor],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<i64>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, String>(6)?,
                ))
            },
        )
        .optional()
        .map_err(|error| format!("读取段落上下文失败：{error}"))?;

    let (chunk_id, chapter_id, chapter_index, resolved_anchor, char_start, char_end, chapter_text) =
        match exact {
            Some(value) => value,
            None => {
                let Some((index, fraction)) = chapter_anchor_position(anchor) else {
                    return Ok(None);
                };
                let chapter = conn
                    .query_row(
                        "SELECT c.id, c.char_count, t.text
                         FROM chapters c
                         JOIN chapter_text t ON t.chapter_id = c.id
                         WHERE c.book_id = ?1 AND c.idx = ?2",
                        params![book_id, index],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                row.get::<_, i64>(1)?,
                                row.get::<_, String>(2)?,
                            ))
                        },
                    )
                    .optional()
                    .map_err(|error| format!("读取章节上下文失败：{error}"))?;
                let Some((chapter_id, char_count, text)) = chapter else {
                    return Ok(None);
                };
                let offset = fraction
                    .map(|value| ((value * char_count as f64).round() as i64).clamp(0, char_count))
                    .unwrap_or(0);
                let nearest = conn
                    .query_row(
                        "SELECT k.id, k.char_start, k.char_end, k.cfi
                         FROM chunks k
                         WHERE k.chapter_id = ?1 AND k.char_start <= ?2
                         ORDER BY k.char_start DESC
                         LIMIT 1",
                        params![chapter_id, offset],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                row.get::<_, i64>(1)?,
                                row.get::<_, i64>(2)?,
                                row.get::<_, Option<String>>(3)?,
                            ))
                        },
                    )
                    .optional()
                    .map_err(|error| format!("定位最近段落失败：{error}"))?;
                match nearest {
                    Some((chunk_id, start, end, chunk_cfi)) => (
                        Some(chunk_id),
                        Some(chapter_id),
                        Some(index),
                        Some(chunk_cfi.unwrap_or_else(|| anchor.to_string())),
                        start,
                        end,
                        text,
                    ),
                    None => (
                        None,
                        Some(chapter_id),
                        Some(index),
                        Some(anchor.to_string()),
                        offset,
                        offset,
                        text,
                    ),
                }
            }
        };

    let chars: Vec<char> = chapter_text.chars().collect();
    let total = chars.len() as i64;
    let start = (char_start - before as i64).max(0).min(total);
    let end = (char_end + after as i64).max(start).min(total);
    let text: String = chars[start as usize..end as usize].iter().collect();
    Ok(Some(ChunkContext {
        chunk_id,
        chapter_id,
        chapter_index,
        cfi: resolved_anchor.unwrap_or_else(|| anchor.to_string()),
        char_start,
        char_end,
        text,
    }))
}

/**
 * 按 chunk id 回读宿主记录，供插件候选的来源核验。
 * 只返回真实存在的块；未知 id、重复 id 和超出上限的请求不补造。
 */
pub fn chunks_by_ids(conn: &Connection, chunk_ids: &[String]) -> Result<Vec<ChunkRecord>, String> {
    let mut statement = conn
        .prepare(
            "SELECT k.id, k.book_id, k.chapter_id, c.idx, k.char_start, k.char_end, k.cfi, k.text
             FROM chunks k
             JOIN active_books b ON b.id = k.book_id
             LEFT JOIN chapters c ON c.id = k.chapter_id
             WHERE k.id = ?1",
        )
        .map_err(|error| format!("读取切分记录失败：{error}"))?;
    let mut seen = std::collections::HashSet::new();
    let mut records = Vec::new();
    for chunk_id in chunk_ids.iter().take(200) {
        if !seen.insert(chunk_id) {
            continue;
        }
        let record = statement
            .query_row(params![chunk_id], |row| {
                Ok(ChunkRecord {
                    chunk_id: row.get(0)?,
                    book_id: row.get(1)?,
                    chapter_id: row.get(2)?,
                    chapter_index: row.get(3)?,
                    char_start: row.get(4)?,
                    char_end: row.get(5)?,
                    cfi: row.get(6)?,
                    text: row.get(7)?,
                })
            })
            .optional()
            .map_err(|error| format!("读取切分记录失败：{error}"))?;
        if let Some(record) = record {
            records.push(record);
        }
    }
    Ok(records)
}

pub fn chunk_index_status(conn: &Connection, book_id: &str) -> Result<ChunkIndexStatus, String> {
    let (chunk_count, split_version, model_version) = conn
        .query_row(
            "SELECT COUNT(*), COALESCE(MAX(split_version), 0),
                    COALESCE(MAX(model_version), '')
             FROM chunks WHERE book_id = ?1",
            params![book_id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .map_err(|error| format!("读取切分状态失败：{error}"))?;
    let indexed_count = conn
        .query_row(
            "SELECT COUNT(*) FROM chunk_vectors v
             JOIN chunks k ON k.id = v.chunk_id
             WHERE k.book_id = ?1",
            params![book_id],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|error| format!("读取向量状态失败：{error}"))?;
    Ok(ChunkIndexStatus {
        chunk_count,
        indexed_count,
        split_version,
        model_version,
    })
}

#[cfg(feature = "local-infer")]
#[derive(Debug, Clone)]
pub struct ChunkEmbeddingInput {
    pub chunk_id: String,
    pub text: String,
}

/**
 * 待向量化的切分块：没有向量，或向量来自旧模型版本。
 * book_id 为空表示整个书库；limit 限制单批，避免一次把大书全读进内存。
 */
#[cfg(feature = "local-infer")]
pub fn list_chunk_embedding_queue(
    conn: &Connection,
    book_id: Option<&str>,
    model_version: &str,
    limit: usize,
) -> Result<Vec<ChunkEmbeddingInput>, String> {
    let limit = limit.clamp(1, 64) as i64;
    let mut statement = conn
        .prepare(
            "SELECT k.id, k.text FROM chunks k
             JOIN active_books b ON b.id = k.book_id
             LEFT JOIN chunk_vectors v ON v.chunk_id = k.id
             WHERE (?1 IS NULL OR k.book_id = ?1)
               AND (v.chunk_id IS NULL OR k.model_version <> ?2)
             ORDER BY k.book_id, k.chapter_id, k.char_start
             LIMIT ?3",
        )
        .map_err(|error| format!("准备读取待向量化切分失败：{error}"))?;
    let rows = statement
        .query_map(params![book_id, model_version, limit], |row| {
            Ok(ChunkEmbeddingInput {
                chunk_id: row.get(0)?,
                text: row.get(1)?,
            })
        })
        .map_err(|error| format!("读取待向量化切分失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取待向量化切分失败：{error}"))
}

#[cfg(feature = "local-infer")]
pub fn count_chunk_embedding_queue(
    conn: &Connection,
    book_id: Option<&str>,
    model_version: &str,
) -> Result<usize, String> {
    conn.query_row(
        "SELECT COUNT(*) FROM chunks k
         JOIN active_books b ON b.id = k.book_id
             LEFT JOIN chunk_vectors v ON v.chunk_id = k.id
         WHERE (?1 IS NULL OR k.book_id = ?1)
           AND (v.chunk_id IS NULL OR k.model_version <> ?2)",
        params![book_id, model_version],
        |row| row.get::<_, i64>(0),
    )
    .map(|count| count.max(0) as usize)
    .map_err(|error| format!("统计待向量化切分失败：{error}"))
}

/** 删除模型时一并作废向量，避免留下维度或模型不匹配的检索结果。 */
#[cfg(feature = "local-infer")]
pub fn clear_chunk_vectors(conn: &Connection) -> Result<usize, String> {
    with_transaction(conn, |conn| {
        let removed = conn
            .execute("DELETE FROM chunk_vectors", [])
            .map_err(|error| format!("清理向量失败：{error}"))?;
        conn.execute(
            "UPDATE chunks SET model_version = 'none' WHERE model_version <> 'none'",
            [],
        )
        .map_err(|error| format!("重置切分模型版本失败：{error}"))?;
        Ok(removed)
    })
}

#[cfg(test)]
#[path = "tests/chunks.rs"]
mod tests;

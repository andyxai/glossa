use crate::db;
use flate2::read::GzDecoder;
use rusqlite::{params, Connection, OpenFlags};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

pub struct BuiltinSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub source: &'static str,
    pub lang: &'static str,
    pub file: &'static str,
}

pub const BUILTINS: [BuiltinSpec; 2] = [
    BuiltinSpec {
        id: "builtin.wordnet",
        name: "WordNet 3.0",
        source: "Princeton WordNet 3.0（WordNet License）",
        lang: "en",
        file: "wordnet.sqlite3",
    },
    BuiltinSpec {
        id: "builtin.cedict",
        name: "CC-CEDICT",
        source: "CC-CEDICT（CC BY-SA 4.0）",
        lang: "zh",
        file: "cedict.sqlite3",
    },
];

#[cfg(target_os = "android")]
pub fn prepare_android_builtins(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    use tauri_plugin_reader_platform::ReaderPlatform;

    #[derive(serde::Deserialize)]
    struct PreparedDictionaries {
        path: PathBuf,
    }

    app.state::<ReaderPlatform<tauri::Wry>>()
        .0
        .run_mobile_plugin::<PreparedDictionaries>("prepareBundledDictionaries", ())
        .map(|prepared| prepared.path)
        .map_err(|error| error.to_string())
}

pub fn builtin_dir(resource_dir: &Path) -> Option<PathBuf> {
    let bundled = [
        resource_dir.join("resources").join("dicts"),
        resource_dir.join("dicts"),
    ]
    .into_iter()
    .find(|path| path.is_dir());
    #[cfg(debug_assertions)]
    let bundled = bundled.or_else(|| {
        let source = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("dicts");
        source.is_dir().then_some(source)
    });
    bundled
}

fn count_entries(path: &Path) -> Result<i64, String> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| format!("打开词典失败：{error}"))?;
    conn.query_row("SELECT COUNT(*) FROM entries", [], |row| row.get(0))
        .map_err(|error| format!("读取词典条目数失败：{error}"))
}

pub fn seed_builtins(conn: &Connection, resource_dir: &Path) -> Result<(), String> {
    let Some(dir) = builtin_dir(resource_dir) else {
        return db::remove_missing_builtins(conn, &[]);
    };
    let mut present: Vec<String> = Vec::new();
    for spec in BUILTINS {
        let path = dir.join(spec.file);
        if !path.is_file() {
            continue;
        }
        let Ok(entry_count) = count_entries(&path) else {
            continue;
        };
        db::upsert_builtin_dictionary(
            conn,
            spec.id,
            spec.name,
            spec.source,
            spec.lang,
            entry_count,
            spec.file,
        )?;
        present.push(spec.id.to_string());
    }
    db::remove_missing_builtins(conn, &present)
}

fn safe_name(name: &str) -> bool {
    !name.is_empty() && Path::new(name).file_name().and_then(|value| value.to_str()) == Some(name)
}

fn dictionary_path(
    dictionary: &db::Dictionary,
    data_dir: &Path,
    builtin: Option<&Path>,
) -> Option<PathBuf> {
    if !safe_name(&dictionary.path) {
        return None;
    }
    let path = if dictionary.builtin {
        builtin?.join(&dictionary.path)
    } else {
        data_dir.join("dicts").join(&dictionary.path)
    };
    path.is_file().then_some(path)
}

fn escape_like(term: &str) -> String {
    let mut escaped = String::with_capacity(term.len());
    for ch in term.chars() {
        match ch {
            '\\' | '%' | '_' => {
                escaped.push('\\');
                escaped.push(ch);
            }
            _ => escaped.push(ch),
        }
    }
    escaped
}

fn lookup_entries(path: &Path, term: &str, prefix: bool) -> Result<Vec<(String, String)>, String> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| format!("打开词典失败：{error}"))?;
    let (sql, parameter) = if prefix {
        (
            "SELECT headword, body FROM entries WHERE headword LIKE ?1 ESCAPE '\\' LIMIT 20",
            format!("{}%", escape_like(term)),
        )
    } else {
        (
            "SELECT headword, body FROM entries WHERE headword = ?1 COLLATE NOCASE LIMIT 6",
            term.to_string(),
        )
    };
    let mut statement = conn
        .prepare(sql)
        .map_err(|error| format!("准备查词失败：{error}"))?;
    let rows = statement
        .query_map(params![parameter], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| format!("查询词条失败：{error}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| format!("读取词条失败：{error}"))
}

pub fn lookup(
    conn: &Connection,
    data_dir: &Path,
    resource_dir: &Path,
    candidates: &[String],
    lang: Option<&str>,
    prefix: bool,
    book_id: Option<&str>,
) -> Result<db::LookupResponse, String> {
    let terms: Vec<String> = candidates
        .iter()
        .map(|term| term.trim().chars().take(64).collect::<String>())
        .filter(|term| !term.is_empty())
        .collect();
    let term = terms.first().cloned().unwrap_or_default();
    if terms.is_empty() {
        return Ok(db::LookupResponse {
            term,
            results: Vec::new(),
            missing: true,
        });
    }

    let dictionaries = db::list_dictionaries(conn)?;
    let builtin = builtin_dir(resource_dir);
    let mut results = Vec::new();

    let mut matched = false;
    'terms: for candidate in &terms {
        for dictionary in &dictionaries {
            if let Some(lang) = lang.filter(|value| !value.is_empty()) {
                if dictionary.lang != lang && dictionary.lang != "und" {
                    continue;
                }
            }
            let Some(path) = dictionary_path(dictionary, data_dir, builtin.as_deref()) else {
                continue;
            };
            let entries = lookup_entries(&path, candidate, prefix).unwrap_or_default();
            if entries.is_empty() {
                continue;
            }
            matched = true;
            for (headword, body) in entries {
                results.push(db::LookupResult {
                    headword,
                    body,
                    source: dictionary.source.clone(),
                    dict_id: dictionary.id.clone(),
                    dict_name: dictionary.name.clone(),
                });
            }
        }
        // 命中一个候选写法后不再尝试其它候选，但保留所有词典的结果供按来源切换。
        if matched {
            break 'terms;
        }
    }

    let missing = results.is_empty();
    if !missing {
        let dict_id = results.first().map(|result| result.dict_id.as_str());
        db::record_lookup(conn, &term, book_id, dict_id)?;
    }
    Ok(db::LookupResponse {
        term,
        results,
        missing,
    })
}

fn read_maybe_gz(path: &Path) -> Result<Vec<u8>, String> {
    let bytes = fs::read(path).map_err(|error| format!("读取文件失败：{error}"))?;
    if bytes.starts_with(&[0x1f, 0x8b]) {
        let mut decoder = GzDecoder::new(&bytes[..]);
        let mut out = Vec::new();
        decoder
            .read_to_end(&mut out)
            .map_err(|error| format!("解压词典文件失败：{error}"))?;
        Ok(out)
    } else {
        Ok(bytes)
    }
}

fn parse_ifo(text: &str) -> HashMap<String, String> {
    text.lines()
        .filter_map(|line| {
            let (key, value) = line.split_once('=')?;
            Some((key.trim().to_ascii_lowercase(), value.trim().to_string()))
        })
        .collect()
}

fn find_sidecar(source: &Path, extension: &str) -> Option<PathBuf> {
    let base = source.with_extension("");
    for candidate in [
        base.with_extension(extension),
        base.with_extension(format!("{extension}.gz")),
        base.with_extension(format!("{extension}.dz")),
    ] {
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn parse_idx(bytes: &[u8], offset_bits: u8) -> Result<Vec<(String, u64, usize)>, String> {
    let offset_size = if offset_bits == 64 { 8 } else { 4 };
    let mut entries = Vec::new();
    let mut cursor = 0usize;
    while cursor < bytes.len() {
        let end = bytes[cursor..]
            .iter()
            .position(|byte| *byte == 0)
            .map(|position| cursor + position)
            .ok_or_else(|| "索引条目缺少结尾符".to_string())?;
        let word = String::from_utf8_lossy(&bytes[cursor..end])
            .trim()
            .to_string();
        cursor = end + 1;
        if cursor + offset_size + 4 > bytes.len() {
            return Err("索引条目被截断".to_string());
        }
        let offset = if offset_size == 8 {
            u64::from_be_bytes(bytes[cursor..cursor + 8].try_into().unwrap())
        } else {
            u32::from_be_bytes(bytes[cursor..cursor + 4].try_into().unwrap()) as u64
        };
        cursor += offset_size;
        let size = u32::from_be_bytes(bytes[cursor..cursor + 4].try_into().unwrap()) as usize;
        cursor += 4;
        if !word.is_empty() {
            entries.push((word, offset, size));
        }
    }
    Ok(entries)
}

fn parse_syn(bytes: &[u8]) -> Vec<(String, usize)> {
    let mut entries = Vec::new();
    let mut cursor = 0usize;
    while cursor < bytes.len() {
        let Some(position) = bytes[cursor..].iter().position(|byte| *byte == 0) else {
            break;
        };
        let end = cursor + position;
        let word = String::from_utf8_lossy(&bytes[cursor..end])
            .trim()
            .to_string();
        cursor = end + 1;
        if cursor + 4 > bytes.len() {
            break;
        }
        let index = u32::from_be_bytes(bytes[cursor..cursor + 4].try_into().unwrap()) as usize;
        cursor += 4;
        if !word.is_empty() {
            entries.push((word, index));
        }
    }
    entries
}

fn stardict_text(raw: &str) -> String {
    let replaced = raw
        .replace("<br />", "\n")
        .replace("<br/>", "\n")
        .replace("<br>", "\n");
    let mut out = String::with_capacity(replaced.len());
    let mut in_tag = false;
    for ch in replaced.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .trim()
        .to_string()
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|error| format!("无法打开词典文件：{error}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 256 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("读取词典文件失败：{error}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

pub fn import_stardict_with_progress<F>(
    conn: &Connection,
    source: &Path,
    dicts_dir: &Path,
    mut progress: F,
) -> Result<db::Dictionary, String>
where
    F: FnMut(usize),
{
    if source.extension().and_then(|value| value.to_str()) != Some("ifo") {
        return Err("请选择 StarDict 的 .ifo 文件".to_string());
    }
    let ifo_text =
        fs::read_to_string(source).map_err(|error| format!("读取 .ifo 失败：{error}"))?;
    let ifo = parse_ifo(&ifo_text);
    let offset_bits = ifo
        .get("idxoffsetbits")
        .and_then(|value| value.parse::<u8>().ok())
        .unwrap_or(32);
    if offset_bits != 32 && offset_bits != 64 {
        return Err("不支持的索引位宽".to_string());
    }

    let idx_path = find_sidecar(source, "idx").ok_or_else(|| "缺少 .idx 索引文件".to_string())?;
    let dict_path =
        find_sidecar(source, "dict").ok_or_else(|| "缺少 .dict 词典文件".to_string())?;

    let idx_bytes = read_maybe_gz(&idx_path)?;
    let dict_bytes = read_maybe_gz(&dict_path)?;
    let entries = parse_idx(&idx_bytes, offset_bits)?;
    if entries.is_empty() {
        return Err("词典没有可用词条".to_string());
    }

    fs::create_dir_all(dicts_dir).map_err(|error| format!("创建词典目录失败：{error}"))?;
    let temp = dicts_dir.join(format!(".import-{}.sqlite3", std::process::id()));
    let _ = fs::remove_file(&temp);

    let build = (|| -> Result<i64, String> {
        let dict_conn =
            Connection::open(&temp).map_err(|error| format!("创建词典数据库失败：{error}"))?;
        dict_conn
            .pragma_update(None, "journal_mode", "MEMORY")
            .map_err(|error| format!("设置词典日志模式失败：{error}"))?;
        dict_conn
            .execute_batch(
                "CREATE TABLE entries (
                    headword TEXT PRIMARY KEY COLLATE NOCASE,
                    body TEXT NOT NULL
                 ) WITHOUT ROWID;",
            )
            .map_err(|error| format!("创建词条表失败：{error}"))?;

        let transaction = dict_conn
            .unchecked_transaction()
            .map_err(|error| format!("开启词典事务失败：{error}"))?;
        {
            let mut statement = transaction
                .prepare("INSERT OR REPLACE INTO entries (headword, body) VALUES (?1, ?2)")
                .map_err(|error| format!("准备词条写入失败：{error}"))?;
            for (index, (word, offset, size)) in entries.iter().enumerate() {
                let start = *offset as usize;
                let end = start.saturating_add(*size).min(dict_bytes.len());
                if start >= end {
                    continue;
                }
                let body = stardict_text(&String::from_utf8_lossy(&dict_bytes[start..end]));
                if body.is_empty() {
                    continue;
                }
                statement
                    .execute(params![word, body])
                    .map_err(|error| format!("写入词条失败：{error}"))?;
                if index % 2000 == 0 {
                    progress(index);
                }
            }

            if let Some(syn_path) = find_sidecar(source, "syn") {
                let syn_bytes = read_maybe_gz(&syn_path)?;
                for (word, index) in parse_syn(&syn_bytes) {
                    let Some((_, offset, size)) = entries.get(index) else {
                        continue;
                    };
                    let start = *offset as usize;
                    let end = start.saturating_add(*size).min(dict_bytes.len());
                    if start >= end {
                        continue;
                    }
                    let body = stardict_text(&String::from_utf8_lossy(&dict_bytes[start..end]));
                    if body.is_empty() {
                        continue;
                    }
                    statement
                        .execute(params![word, body])
                        .map_err(|error| format!("写入同义词失败：{error}"))?;
                }
            }
        }
        transaction
            .commit()
            .map_err(|error| format!("提交词典事务失败：{error}"))?;
        progress(entries.len());
        dict_conn
            .query_row("SELECT COUNT(*) FROM entries", [], |row| row.get(0))
            .map_err(|error| format!("统计词条失败：{error}"))
    })();

    let entry_count = match build {
        Ok(count) => count,
        Err(error) => {
            let _ = fs::remove_file(&temp);
            return Err(error);
        }
    };

    let hash = match sha256_file(&temp) {
        Ok(hash) => hash,
        Err(error) => {
            let _ = fs::remove_file(&temp);
            return Err(error);
        }
    };
    let file_name = format!("{hash}.sqlite3");
    let target = dicts_dir.join(&file_name);
    if target.exists() {
        let _ = fs::remove_file(&temp);
        if let Some(existing) = db::get_dictionary(conn, &hash)? {
            return Ok(existing);
        }
    } else if let Err(error) = fs::rename(&temp, &target) {
        let _ = fs::remove_file(&temp);
        return Err(format!("保存词典文件失败：{error}"));
    }

    let name = ifo
        .get("bookname")
        .filter(|value| !value.trim().is_empty())
        .cloned()
        .unwrap_or_else(|| {
            source
                .file_stem()
                .and_then(|value| value.to_str())
                .unwrap_or("未命名词典")
                .to_string()
        });
    let name: String = name.chars().take(120).collect();
    let lang = ifo
        .get("lang")
        .filter(|value| !value.trim().is_empty())
        .cloned()
        .unwrap_or_else(|| "und".to_string());
    let source = ifo
        .get("description")
        .map(|value| value.lines().next().unwrap_or(value.as_str()).trim())
        .filter(|value| !value.is_empty())
        .map(|value| format!("导入：{}", value.chars().take(200).collect::<String>()))
        .unwrap_or_else(|| "StarDict 导入".to_string());

    match db::insert_user_dictionary(conn, &hash, &name, &source, &lang, entry_count, &file_name) {
        Ok(dictionary) => Ok(dictionary),
        Err(error) => {
            let _ = fs::remove_file(&target);
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_idx_entries() {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"hello\0");
        bytes.extend_from_slice(&7u32.to_be_bytes());
        bytes.extend_from_slice(&3u32.to_be_bytes());
        bytes.extend_from_slice(b"world\0");
        bytes.extend_from_slice(&10u32.to_be_bytes());
        bytes.extend_from_slice(&5u32.to_be_bytes());
        let entries = parse_idx(&bytes, 32).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].0, "hello");
        assert_eq!(entries[0].1, 7);
        assert_eq!(entries[0].2, 3);
    }

    #[test]
    fn escapes_like_wildcards() {
        assert_eq!(escape_like("50%_off"), "50\\%\\_off");
        assert_eq!(escape_like("a\\b"), "a\\\\b");
    }

    #[test]
    fn converts_stardict_markup() {
        assert_eq!(
            stardict_text("<b>hello</b><br/>world &amp; friends"),
            "hello\nworld & friends"
        );
    }

    #[test]
    fn lookup_returns_hits_from_multiple_dictionaries() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!(
            "glossa-dict-multi-{}-{}",
            std::process::id(),
            stamp
        ));
        let dicts = root.join("dicts");
        fs::create_dir_all(&dicts).unwrap();
        for (file, body) in [
            ("first.sqlite3", "first body"),
            ("second.sqlite3", "second body"),
        ] {
            let conn = Connection::open(dicts.join(file)).unwrap();
            conn.execute_batch(
                "CREATE TABLE entries (headword TEXT NOT NULL, body TEXT NOT NULL);",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO entries (headword, body) VALUES ('hello', ?1)",
                params![body],
            )
            .unwrap();
        }

        let conn = db::open(&root.join("glossa.sqlite3")).unwrap();
        db::insert_user_dictionary(
            &conn,
            "first",
            "First",
            "Source A",
            "en",
            1,
            "first.sqlite3",
        )
        .unwrap();
        db::insert_user_dictionary(
            &conn,
            "second",
            "Second",
            "Source B",
            "en",
            1,
            "second.sqlite3",
        )
        .unwrap();

        let response = lookup(
            &conn,
            &root,
            &root,
            &["hello".to_string()],
            Some("en"),
            false,
            None,
        )
        .unwrap();
        assert!(!response.missing);
        let mut hits: Vec<_> = response
            .results
            .iter()
            .map(|result| (result.dict_name.as_str(), result.body.as_str()))
            .collect();
        hits.sort_unstable();
        assert_eq!(hits, [("First", "first body"), ("Second", "second body")]);

        drop(conn);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_missing_sidecars() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let dir =
            std::env::temp_dir().join(format!("glossa-dict-{}-{}", std::process::id(), stamp));
        let _ = fs::create_dir_all(&dir);
        let ifo = dir.join("test.ifo");
        fs::write(&ifo, "StarDict's dict ifo file\nbookname=Test\n").unwrap();
        let conn = Connection::open_in_memory().unwrap();
        let error = import_stardict_with_progress(&conn, &ifo, &dir, |_| {}).unwrap_err();
        assert!(error.contains(".idx"));
        let _ = fs::remove_dir_all(&dir);
    }
}

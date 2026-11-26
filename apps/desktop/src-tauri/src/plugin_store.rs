use crate::plugins;
use rusqlite::hooks::{AuthAction, Authorization};
use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{params_from_iter, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const DB_FILE: &str = "data.sqlite3";
const STORAGE_FILE: &str = "storage.json";
const DEFAULT_QUOTA_MB: u64 = 32;
const MAX_QUOTA_MB: u64 = 512;
const MAX_SQL_CHARS: usize = 64 * 1024;
const MAX_PARAMS: usize = 256;
const MAX_DEFAULT_ROWS: usize = 200;
const MAX_ROWS: usize = 1000;
const MAX_BATCH: usize = 100;
const STATEMENT_TIMEOUT: Duration = Duration::from_secs(5);
const PROGRESS_OPS: i32 = 10_000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreInfo {
    pub plugin_id: String,
    /// 相对数据目录的标准路径，便于界面展示与用户自查。
    pub path: String,
    pub schema_version: i64,
    pub expected_schema_version: Option<i64>,
    pub quota_bytes: u64,
    pub size_bytes: u64,
    pub tables: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecResult {
    pub changes: u64,
    pub last_insert_rowid: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
pub struct Statement {
    pub sql: String,
    #[serde(default)]
    pub params: Vec<Value>,
}

fn store_dir(data_dir: &Path, id: &str) -> Result<PathBuf, String> {
    if !plugins::safe_plugin_id(id) {
        return Err("插件 id 不合法".to_string());
    }
    Ok(data_dir.join("plugin-data").join(id))
}

fn store_path(data_dir: &Path, id: &str) -> Result<PathBuf, String> {
    Ok(store_dir(data_dir, id)?.join(DB_FILE))
}

/// 存储声明缺失或损坏时按默认配额处理；与前端 manifest 校验互补，不信任锁文件。
fn quota_bytes(manifest: &Value) -> u64 {
    manifest
        .get("storage")
        .and_then(|storage| storage.get("sqlite"))
        .and_then(|sqlite| sqlite.get("quotaMb"))
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_QUOTA_MB)
        .clamp(1, MAX_QUOTA_MB)
        * 1024
        * 1024
}

fn expected_schema(manifest: &Value) -> Option<i64> {
    manifest
        .get("storage")
        .and_then(|storage| storage.get("sqlite"))
        .and_then(|sqlite| sqlite.get("schemaVersion"))
        .and_then(Value::as_i64)
        .filter(|version| *version >= 1)
}

fn backup_enabled(manifest: &Value) -> bool {
    manifest
        .get("storage")
        .and_then(|storage| storage.get("sqlite"))
        .and_then(|sqlite| sqlite.get("backup"))
        .and_then(Value::as_bool)
        .unwrap_or(true)
}

fn has_sql_permission(manifest: &Value) -> bool {
    ["required", "optional"].iter().any(|key| {
        manifest
            .get("permissions")
            .and_then(|permissions| permissions.get(key))
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .any(|value| value.as_str() == Some("storage:sql"))
            })
            .unwrap_or(false)
    })
}

fn check_sql(sql: &str) -> Result<(), String> {
    if sql.trim().is_empty() {
        return Err("SQL 不能为空".to_string());
    }
    if sql.len() > MAX_SQL_CHARS {
        return Err(format!("单条 SQL 超过 {}KB 上限", MAX_SQL_CHARS / 1024));
    }
    Ok(())
}

fn check_params(params: &[Value]) -> Result<Vec<SqlValue>, String> {
    if params.len() > MAX_PARAMS {
        return Err(format!("参数超过 {MAX_PARAMS} 个上限"));
    }
    params.iter().map(to_sql).collect()
}

fn to_sql(value: &Value) -> Result<SqlValue, String> {
    match value {
        Value::Null => Ok(SqlValue::Null),
        Value::Bool(flag) => Ok(SqlValue::Integer(if *flag { 1 } else { 0 })),
        Value::Number(number) => {
            if let Some(value) = number.as_i64() {
                return Ok(SqlValue::Integer(value));
            }
            if let Some(value) = number.as_u64() {
                return i64::try_from(value)
                    .map(SqlValue::Integer)
                    .map_err(|_| "参数超出 64 位整数范围".to_string());
            }
            number
                .as_f64()
                .map(SqlValue::Real)
                .ok_or_else(|| "无法转换的参数".to_string())
        }
        Value::String(text) => Ok(SqlValue::Text(text.clone())),
        _ => Err("参数只支持 null / boolean / number / string".to_string()),
    }
}

fn from_sql(value: ValueRef<'_>) -> Result<Value, String> {
    match value {
        ValueRef::Null => Ok(Value::Null),
        ValueRef::Integer(value) => Ok(Value::from(value)),
        ValueRef::Real(value) => serde_json::Number::from_f64(value)
            .map(Value::Number)
            .ok_or_else(|| "REAL 值无法表示为 JSON".to_string()),
        ValueRef::Text(bytes) => Ok(Value::String(String::from_utf8_lossy(bytes).into_owned())),
        ValueRef::Blob(_) => Err("暂不支持 BLOB 列，请存为文本或十六进制字符串".to_string()),
    }
}

fn sql_error(error: rusqlite::Error) -> String {
    if let rusqlite::Error::SqliteFailure(code, _) = &error {
        if code.code == rusqlite::ErrorCode::OperationInterrupted {
            return format!("SQL 执行超过 {} 秒已中止", STATEMENT_TIMEOUT.as_secs());
        }
        if code.code == rusqlite::ErrorCode::DiskFull {
            return "插件数据库超过配额，请先清理数据".to_string();
        }
    }
    match error {
        rusqlite::Error::SqliteFailure(_, Some(message)) => format!("SQL 执行失败：{message}"),
        other => format!("SQL 执行失败：{other}"),
    }
}

fn authorizer(context: rusqlite::hooks::AuthContext<'_>) -> Authorization {
    match context.action {
        AuthAction::Attach { .. } | AuthAction::Detach { .. } => Authorization::Deny,
        AuthAction::Pragma {
            pragma_name,
            pragma_value,
        } => {
            let name = pragma_name.to_ascii_lowercase();
            let readable = matches!(
                name.as_str(),
                "user_version"
                    | "table_info"
                    | "table_xinfo"
                    | "index_list"
                    | "index_info"
                    | "foreign_key_list"
            );
            if !readable {
                return Authorization::Deny;
            }
            if pragma_value.is_some() && name != "user_version" {
                return Authorization::Deny;
            }
            Authorization::Allow
        }
        AuthAction::Function { function_name }
            if function_name.eq_ignore_ascii_case("load_extension") =>
        {
            Authorization::Deny
        }
        _ => Authorization::Allow,
    }
}

fn arm_timeout(conn: &Connection) {
    let deadline = Instant::now() + STATEMENT_TIMEOUT;
    conn.progress_handler(PROGRESS_OPS, Some(move || Instant::now() >= deadline));
}

fn open(data_dir: &Path, id: &str) -> Result<(Connection, Value), String> {
    let manifest = plugins::read_manifest(data_dir, id)?;
    if !has_sql_permission(&manifest) {
        return Err("插件未声明 storage:sql 权限".to_string());
    }
    let path = store_path(data_dir, id)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建插件数据目录失败：{error}"))?;
    }
    let conn = Connection::open(&path).map_err(|error| format!("打开插件数据库失败：{error}"))?;
    conn.busy_timeout(Duration::from_secs(2))
        .map_err(|error| format!("设置数据库等待超时失败：{error}"))?;
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|error| format!("设置数据库日志模式失败：{error}"))?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .map_err(|error| format!("设置外键约束失败：{error}"))?;
    let page_size: i64 = conn
        .pragma_query_value(None, "page_size", |row| row.get(0))
        .map_err(|error| format!("读取数据库页大小失败：{error}"))?;
    let quota_pages = (quota_bytes(&manifest) / page_size.max(1) as u64).max(1);
    conn.pragma_update(None, "max_page_count", quota_pages as i64)
        .map_err(|error| format!("设置存储配额失败：{error}"))?;

    arm_timeout(&conn);
    conn.authorizer(Some(authorizer));
    Ok((conn, manifest))
}

pub fn exec(data_dir: &Path, id: &str, sql: &str, params: &[Value]) -> Result<ExecResult, String> {
    check_sql(sql)?;
    let values = check_params(params)?;
    let (conn, _) = open(data_dir, id)?;
    let changes = conn
        .execute(sql, params_from_iter(values.iter()))
        .map_err(sql_error)?;
    Ok(ExecResult {
        changes: changes as u64,
        last_insert_rowid: conn.last_insert_rowid(),
    })
}

pub fn query(
    data_dir: &Path,
    id: &str,
    sql: &str,
    params: &[Value],
    limit: Option<usize>,
) -> Result<QueryResult, String> {
    check_sql(sql)?;
    let values = check_params(params)?;
    let limit = limit.unwrap_or(MAX_DEFAULT_ROWS).clamp(1, MAX_ROWS);
    let (conn, _) = open(data_dir, id)?;
    let mut statement = conn.prepare(sql).map_err(sql_error)?;
    let columns: Vec<String> = statement
        .column_names()
        .iter()
        .map(|name| (*name).to_string())
        .collect();
    let mut rows = statement
        .query(params_from_iter(values.iter()))
        .map_err(sql_error)?;
    let mut output = Vec::new();
    let mut truncated = false;
    while let Some(row) = rows.next().map_err(sql_error)? {
        if output.len() >= limit {
            truncated = true;
            break;
        }
        let mut values = Vec::with_capacity(columns.len());
        for index in 0..columns.len() {
            values.push(from_sql(row.get_ref(index).map_err(sql_error)?)?);
        }
        output.push(values);
    }
    Ok(QueryResult {
        columns,
        rows: output,
        truncated,
    })
}

pub fn batch(
    data_dir: &Path,
    id: &str,
    statements: &[Statement],
) -> Result<Vec<ExecResult>, String> {
    if statements.is_empty() {
        return Err("batch 至少需要一条语句".to_string());
    }
    if statements.len() > MAX_BATCH {
        return Err(format!("batch 超过 {MAX_BATCH} 条语句上限"));
    }
    let (conn, _) = open(data_dir, id)?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("开启事务失败：{error}"))?;
    let mut results = Vec::with_capacity(statements.len());
    for statement in statements {
        check_sql(&statement.sql)?;
        let values = check_params(&statement.params)?;
        arm_timeout(&tx);
        let changes = tx
            .execute(&statement.sql, params_from_iter(values.iter()))
            .map_err(sql_error)?;
        results.push(ExecResult {
            changes: changes as u64,
            last_insert_rowid: tx.last_insert_rowid(),
        });
    }
    tx.commit()
        .map_err(|error| format!("提交事务失败：{error}"))?;
    Ok(results)
}

pub fn info(data_dir: &Path, id: &str) -> Result<StoreInfo, String> {
    let (conn, manifest) = open(data_dir, id)?;
    let path = store_path(data_dir, id)?;
    let schema_version: i64 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|error| format!("读取数据库版本失败：{error}"))?;
    let size_bytes = file_len(&path).saturating_add(file_len(&path.with_extension("sqlite3-wal")));
    let mut statement = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .map_err(sql_error)?;
    let tables = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(sql_error)?
        .filter_map(Result::ok)
        .collect();
    Ok(StoreInfo {
        plugin_id: id.to_string(),
        path: format!("plugin-data/{id}/{DB_FILE}"),
        schema_version,
        expected_schema_version: expected_schema(&manifest),
        quota_bytes: quota_bytes(&manifest),
        size_bytes,
        tables,
    })
}

fn file_len(path: &Path) -> u64 {
    fs::metadata(path).map(|meta| meta.len()).unwrap_or(0)
}

/// 用 `VACUUM INTO` 生成一致快照；不经过插件权限检查，孤儿目录也能备份。
fn snapshot_file(source: &Path, destination: &Path) -> Result<(), String> {
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建快照目录失败：{error}"))?;
    }
    let _ = fs::remove_file(destination);
    let conn = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|error| format!("打开插件数据库失败：{error}"))?;
    conn.busy_timeout(Duration::from_secs(2))
        .map_err(|error| format!("设置数据库等待超时失败：{error}"))?;
    conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
        .map_err(|error| format!("整理插件数据库失败：{error}"))?;
    conn.execute(
        "VACUUM INTO ?1",
        [destination.to_string_lossy().to_string()],
    )
    .map_err(|error| format!("导出插件数据库快照失败：{error}"))?;
    Ok(())
}

fn copy_file(source: &Path, destination: &Path) -> Result<(), String> {
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建快照目录失败：{error}"))?;
    }
    fs::copy(source, destination).map_err(|error| format!("复制插件数据失败：{error}"))?;
    Ok(())
}

/// 收集插件数据快照：`storage.json` 原样复制，SQLite 先做一致快照。
pub fn backup_entries(data_dir: &Path, staging: &Path) -> Result<Vec<(String, PathBuf)>, String> {
    let root = data_dir.join("plugin-data");
    let mut entries = Vec::new();
    if !root.is_dir() {
        return Ok(entries);
    }
    let mut ids: Vec<String> = fs::read_dir(&root)
        .map_err(|error| format!("读取插件数据目录失败：{error}"))?
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.path().is_dir())
        .filter_map(|entry| entry.file_name().to_str().map(str::to_string))
        .filter(|id| plugins::safe_plugin_id(id))
        .collect();
    ids.sort();
    for id in ids {
        let dir = root.join(&id);
        let manifest = read_optional_manifest(data_dir, &id);
        let storage = dir.join(STORAGE_FILE);
        if storage.is_file() {
            let name = format!("plugin-data/{id}/{STORAGE_FILE}");
            let target = staging.join(&name);
            copy_file(&storage, &target)?;
            entries.push((name, target));
        }
        let database = dir.join(DB_FILE);
        if database.is_file() && manifest.as_ref().map(backup_enabled).unwrap_or(true) {
            let name = format!("plugin-data/{id}/{DB_FILE}");
            let target = staging.join(&name);
            snapshot_file(&database, &target)?;
            entries.push((name, target));
        }
    }
    Ok(entries)
}

fn read_optional_manifest(data_dir: &Path, id: &str) -> Option<Value> {
    let plugins = plugins::read_lock(data_dir).ok()?;
    let version = plugins.get(id)?.get("activeVersion")?.as_str()?.to_string();
    plugins::manifest_of(data_dir, id, &version).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "glossa-plugin-store-{tag}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn install_fixture(data_dir: &Path, id: &str, storage: Value) {
        let version = "1.0.0";
        let root = data_dir.join("plugins").join(id).join(version);
        fs::create_dir_all(&root).unwrap();
        fs::write(
            root.join("manifest.json"),
            serde_json::to_vec(&json!({
                "id": id,
                "name": "示例",
                "version": version,
                "permissions": { "required": ["storage:sql"] },
                "storage": { "sqlite": storage },
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(
            data_dir.join("plugins.lock.json"),
            serde_json::to_vec(&json!({
                "version": 1,
                "plugins": { id: { "activeVersion": version } }
            }))
            .unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn creates_schema_and_roundtrips_values() {
        let root = temp_dir("roundtrip");
        install_fixture(&root, "com.example.notes", json!({ "quotaMb": 8 }));
        exec(
            &root,
            "com.example.notes",
            "CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT, score REAL)",
            &[],
        )
        .unwrap();
        let inserted = exec(
            &root,
            "com.example.notes",
            "INSERT INTO notes (title, score) VALUES (?1, ?2)",
            &[json!("第一课"), json!(1.5)],
        )
        .unwrap();
        assert_eq!(inserted.changes, 1);
        let result = query(
            &root,
            "com.example.notes",
            "SELECT title, score FROM notes",
            &[],
            None,
        )
        .unwrap();
        assert_eq!(result.columns, vec!["title", "score"]);
        assert_eq!(result.rows, vec![vec![json!("第一课"), json!(1.5)]]);
        let info = info(&root, "com.example.notes").unwrap();
        assert_eq!(info.tables, vec!["notes"]);
        assert!(info.size_bytes > 0);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_attach_and_unknown_pragmas() {
        let root = temp_dir("authorizer");
        install_fixture(&root, "com.example.notes", json!({}));
        let attach = exec(
            &root,
            "com.example.notes",
            "ATTACH DATABASE 'other.db' AS other",
            &[],
        );
        assert!(attach.is_err());
        let pragma = query(&root, "com.example.notes", "PRAGMA journal_mode", &[], None);
        assert!(pragma.is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn requires_storage_permission() {
        let root = temp_dir("permission");
        let version = "1.0.0";
        let plugin = root.join("plugins").join("com.example.plain").join(version);
        fs::create_dir_all(&plugin).unwrap();
        fs::write(
            plugin.join("manifest.json"),
            serde_json::to_vec(&json!({
                "id": "com.example.plain",
                "version": version,
                "permissions": { "required": [] }
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(
            root.join("plugins.lock.json"),
            serde_json::to_vec(&json!({
                "version": 1,
                "plugins": { "com.example.plain": { "activeVersion": version } }
            }))
            .unwrap(),
        )
        .unwrap();
        assert!(exec(&root, "com.example.plain", "SELECT 1", &[]).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn batch_is_atomic() {
        let root = temp_dir("batch");
        install_fixture(&root, "com.example.notes", json!({}));
        exec(
            &root,
            "com.example.notes",
            "CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT)",
            &[],
        )
        .unwrap();
        let failed = batch(
            &root,
            "com.example.notes",
            &[
                Statement {
                    sql: "INSERT INTO notes (title) VALUES (?1)".to_string(),
                    params: vec![json!("保留失败")],
                },
                Statement {
                    sql: "INSERT INTO missing (title) VALUES (?1)".to_string(),
                    params: vec![json!("失败")],
                },
            ],
        );
        assert!(failed.is_err());
        let result = query(
            &root,
            "com.example.notes",
            "SELECT COUNT(*) FROM notes",
            &[],
            None,
        )
        .unwrap();
        assert_eq!(result.rows, vec![vec![json!(0)]]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn snapshot_includes_committed_rows() {
        let root = temp_dir("snapshot");
        install_fixture(&root, "com.example.notes", json!({}));
        exec(
            &root,
            "com.example.notes",
            "CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT)",
            &[],
        )
        .unwrap();
        exec(
            &root,
            "com.example.notes",
            "INSERT INTO notes (title) VALUES ('快照')",
            &[],
        )
        .unwrap();
        let staging = root.join(".snapshot-staging");
        let entries = backup_entries(&root, &staging).unwrap();
        assert!(entries
            .iter()
            .any(|(name, _)| name == "plugin-data/com.example.notes/data.sqlite3"));
        let snapshot = staging.join("plugin-data/com.example.notes/data.sqlite3");
        let conn = Connection::open(&snapshot).unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM notes", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
        let _ = fs::remove_dir_all(&root);
    }
}

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::Path;

/// 转换得到的书在 `books/{id}.origin.json` 记录来源；
/// 原生 epub/pdf/txt 不写 sidecar，读取端按 format 回退。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OriginManifest {
    pub version: u32,
    pub origin: String,
    pub created_at: i64,
    pub detail: Value,
}

pub fn file_name(id: &str) -> String {
    format!("{id}.origin.json")
}

/// 兼容 3.5 期首版图片书使用过的 sidecar 名。
pub fn legacy_image_file_name(id: &str) -> String {
    format!("{id}.imgbook.json")
}

pub fn write(path: &Path, origin: &str, created_at: i64, detail: Value) -> Result<(), String> {
    let manifest = OriginManifest {
        version: 1,
        origin: origin.to_string(),
        created_at,
        detail,
    };
    let bytes = serde_json::to_vec_pretty(&manifest)
        .map_err(|error| format!("写入来源信息失败：{error}"))?;
    fs::write(path, bytes).map_err(|error| format!("写入来源信息失败：{error}"))
}

pub fn read(path: &Path) -> Result<Option<OriginManifest>, String> {
    if !path.is_file() {
        return Ok(None);
    }
    let bytes = fs::read(path).map_err(|error| format!("读取来源信息失败：{error}"))?;
    Ok(serde_json::from_slice(&bytes).ok())
}

/// 书库徽标只需要 id → origin；一次扫目录，避免每本书发一次 IPC。
pub fn scan(books_dir: &Path) -> HashMap<String, String> {
    let mut origins = HashMap::new();
    let Ok(entries) = fs::read_dir(books_dir) else {
        return origins;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if let Some(id) = name.strip_suffix(".origin.json") {
            if let Ok(Some(manifest)) = read(&path) {
                origins.insert(id.to_string(), manifest.origin);
            }
        } else if let Some(id) = name.strip_suffix(".imgbook.json") {
            origins.insert(id.to_string(), "image-book".to_string());
        }
    }
    origins
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir() -> std::path::PathBuf {
        // 时钟精度可能让并行测试拿到同样的纳秒值，再拼进程内序号避免共享目录。
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "glossa-origin-{}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|value| value.as_nanos())
                .unwrap_or(0),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn scan_reads_current_and_legacy_sidecars() {
        let dir = temp_dir();
        write(
            &dir.join(file_name("a")),
            "markdown",
            1,
            serde_json::json!({ "source_name": "a.md" }),
        )
        .unwrap();
        fs::write(dir.join(legacy_image_file_name("b")), "{\"version\":1}").unwrap();
        fs::write(dir.join("c.epub"), b"x").unwrap();

        let origins = scan(&dir);
        assert_eq!(origins.get("a").map(String::as_str), Some("markdown"));
        assert_eq!(origins.get("b").map(String::as_str), Some("image-book"));
        assert_eq!(origins.len(), 2);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_returns_none_for_missing_or_broken_file() {
        let dir = temp_dir();
        assert!(read(&dir.join(file_name("missing"))).unwrap().is_none());
        fs::write(dir.join(file_name("broken")), b"{").unwrap();
        assert!(read(&dir.join(file_name("broken"))).unwrap().is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}

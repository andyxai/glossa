use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Book {
    pub id: String,
    pub title: String,
    pub author: Option<String>,
    pub language: Option<String>,
    pub format: String,
    pub has_cover: bool,
    pub created_at: i64,
    pub last_opened_at: Option<i64>,
    pub fraction: f64,
    pub cfi: Option<String>,
    pub project_id: Option<String>,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub read_later: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashedBook {
    #[serde(flatten)]
    pub book: Book,
    pub trashed_at: i64,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BookShelfFlag {
    Favorite,
    ReadLater,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub title: String,
    pub created_at: i64,
    pub kind: String,
    pub source_path: Option<String>,
    pub book_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectNode {
    pub id: String,
    pub project_id: String,
    pub parent_id: Option<String>,
    pub kind: String,
    pub name: String,
    pub relative_path: String,
    pub book_id: Option<String>,
    pub position: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub fraction: f64,
    pub cfi: Option<String>,
    pub stable_page: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    pub id: String,
    pub book_id: String,
    pub cfi: String,
    pub fraction: f64,
    pub chapter: Option<String>,
    pub label: String,
    pub created_at: i64,
}

pub struct NewBookmark<'a> {
    pub book_id: &'a str,
    pub cfi: &'a str,
    pub fraction: f64,
    pub chapter: Option<&'a str>,
    pub label: &'a str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    pub id: String,
    pub book_id: String,
    pub cfi: String,
    pub section: i64,
    pub fraction: f64,
    pub chapter: Option<String>,
    pub quote: String,
    pub quote_prefix: Option<String>,
    pub quote_suffix: Option<String>,
    pub kind: String,
    pub style: String,
    pub color: String,
    pub note: Option<String>,
    pub anchor: Option<String>,
    pub anchor_kind: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

pub struct NewAnnotation<'a> {
    pub book_id: &'a str,
    pub cfi: &'a str,
    pub section: i64,
    pub fraction: f64,
    pub chapter: Option<&'a str>,
    pub quote: &'a str,
    pub quote_prefix: Option<&'a str>,
    pub quote_suffix: Option<&'a str>,
    pub kind: &'a str,
    pub style: &'a str,
    pub color: &'a str,
    pub note: Option<&'a str>,
    pub anchor: Option<&'a str>,
    pub anchor_kind: Option<&'a str>,
}

pub struct ImportedAnnotation {
    pub id: String,
    pub book_id: String,
    pub cfi: String,
    pub section: i64,
    pub fraction: f64,
    pub chapter: Option<String>,
    pub quote: String,
    pub quote_prefix: Option<String>,
    pub quote_suffix: Option<String>,
    pub kind: String,
    pub style: String,
    pub color: String,
    pub note: Option<String>,
    pub anchor: Option<String>,
    pub anchor_kind: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

pub struct NewBook<'a> {
    pub id: &'a str,
    pub title: &'a str,
    pub author: Option<&'a str>,
    pub language: Option<&'a str>,
    pub format: &'a str,
    pub file_hash: &'a str,
    pub file_name: &'a str,
    pub cover_name: Option<&'a str>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPayload {
    pub global: Map<String, Value>,
    pub book: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dictionary {
    pub id: String,
    pub name: String,
    pub source: String,
    pub lang: String,
    pub entry_count: i64,
    pub priority: i64,
    pub builtin: bool,
    pub path: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LookupHistoryEntry {
    pub id: i64,
    pub term: String,
    pub book_id: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LookupResult {
    pub headword: String,
    pub body: String,
    pub source: String,
    pub dict_id: String,
    pub dict_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LookupResponse {
    pub term: String,
    pub results: Vec<LookupResult>,
    pub missing: bool,
}

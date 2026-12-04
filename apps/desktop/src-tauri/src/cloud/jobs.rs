//! 导入任务：后台线程里解析 → 下载 → 入库，前台只订阅进度事件。

use crate::cloud::download::{self, Allowlist, DownloadError, DownloadRequest};
use crate::cloud::{baidu, gdrive, sanitize_url, share, MAX_BOOK_BYTES};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub const EVENT: &str = "cloud-import-progress";

const STAGE_RESOLVING: &str = "resolving";
const STAGE_DOWNLOADING: &str = "downloading";
const STAGE_INGESTING: &str = "ingesting";
const STAGE_DONE: &str = "done";
const STAGE_ERROR: &str = "error";
const STAGE_CANCELLED: &str = "cancelled";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudJob {
    pub id: String,
    pub provider: String,
    pub stage: String,
    pub message: String,
    pub file_name: Option<String>,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub book_id: Option<String>,
    pub book_title: Option<String>,
    pub error: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ImportRequest {
    Direct {
        link: String,
    },
    Gdrive {
        link: String,
    },
    Baidu {
        #[serde(rename = "fsId")]
        fs_id: u64,
        name: String,
        #[serde(default)]
        size: u64,
        #[serde(default, rename = "shareUrl")]
        share_url: Option<String>,
    },
}

impl ImportRequest {
    fn provider(&self) -> &'static str {
        match self {
            ImportRequest::Direct { .. } => "direct",
            ImportRequest::Gdrive { .. } => "gdrive",
            ImportRequest::Baidu { .. } => "baidu",
        }
    }
}

pub struct JobHandle {
    state: Mutex<CloudJob>,
    cancel: Arc<AtomicBool>,
}

impl JobHandle {
    fn update(&self, update: impl FnOnce(&mut CloudJob)) -> CloudJob {
        let mut job = self
            .state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        update(&mut job);
        job.clone()
    }

    fn snapshot(&self) -> CloudJob {
        self.state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .clone()
    }
}

#[derive(Default)]
pub struct CloudJobs {
    jobs: Mutex<HashMap<String, Arc<JobHandle>>>,
}

impl CloudJobs {
    fn insert(&self, job: CloudJob) -> Arc<JobHandle> {
        let handle = Arc::new(JobHandle {
            state: Mutex::new(job),
            cancel: Arc::new(AtomicBool::new(false)),
        });
        self.jobs
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .insert(handle.snapshot().id.clone(), Arc::clone(&handle));
        handle
    }

    pub fn snapshot(&self, id: &str) -> Option<CloudJob> {
        self.jobs
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .get(id)
            .map(|handle| handle.snapshot())
    }

    pub fn cancel(&self, id: &str) -> bool {
        let jobs = self
            .jobs
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        match jobs.get(id) {
            Some(handle) => {
                handle.cancel.store(true, Ordering::SeqCst);
                true
            }
            None => false,
        }
    }
}

#[derive(Clone)]
pub struct JobContext {
    pub data_dir: PathBuf,
    pub books_dir: PathBuf,
    pub covers_dir: PathBuf,
    pub db_path: PathBuf,
}

pub fn start(
    app: AppHandle,
    jobs: &CloudJobs,
    context: JobContext,
    request: ImportRequest,
) -> Result<CloudJob, String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let id = format!(
        "cloud-{}-{}",
        crate::now_millis(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    );
    let job = CloudJob {
        id,
        provider: request.provider().to_string(),
        stage: STAGE_RESOLVING.to_string(),
        message: "正在解析链接…".to_string(),
        file_name: None,
        downloaded: 0,
        total: None,
        book_id: None,
        book_title: None,
        error: None,
    };
    let snapshot = job.clone();
    let handle = jobs.insert(job);
    std::thread::spawn(move || run(app, handle, context, request));
    Ok(snapshot)
}

fn run(app: AppHandle, handle: Arc<JobHandle>, context: JobContext, request: ImportRequest) {
    let result = import(&app, &handle, &context, &request);
    let job = match result {
        Ok(finished) => handle.update(|job| {
            job.stage = STAGE_DONE.to_string();
            job.message = "已加入书库".to_string();
            job.downloaded = finished.bytes;
            job.total = Some(finished.bytes);
            job.book_id = Some(finished.book_id);
            job.book_title = Some(finished.book_title);
            job.error = None;
        }),
        Err(Failure::Cancelled) => {
            handle.update(|job| {
                job.stage = STAGE_CANCELLED.to_string();
                job.message = "已取消".to_string();
            });
            cleanup_staging(&context, &handle.snapshot().id);
            emit(&app, &handle.snapshot());
            return;
        }
        Err(Failure::Fatal(message) | Failure::Retryable(message)) => handle.update(|job| {
            job.stage = STAGE_ERROR.to_string();
            job.message = "导入失败".to_string();
            job.error = Some(message);
        }),
    };
    // 成功后暂存文件已被入库流程搬走；失败时清掉半截文件，避免占空间。
    if job.stage != STAGE_DONE {
        cleanup_staging(&context, &job.id);
    }
    emit(&app, &job);
}

struct Finished {
    book_id: String,
    book_title: String,
    bytes: u64,
}

enum Failure {
    Cancelled,
    Retryable(String),
    Fatal(String),
}

fn import(
    app: &AppHandle,
    handle: &Arc<JobHandle>,
    context: &JobContext,
    request: &ImportRequest,
) -> Result<Finished, Failure> {
    // 网络抖动重试一次；续传由下载器按本地已有字节自动接上。
    for attempt in 0..2 {
        match attempt_import(app, handle, context, request) {
            Ok(finished) => return Ok(finished),
            Err(Failure::Retryable(message)) if attempt == 0 => {
                if handle.cancel.load(Ordering::SeqCst) {
                    return Err(Failure::Cancelled);
                }
                let job = handle.update(|job| {
                    job.stage = STAGE_RESOLVING.to_string();
                    job.message = format!("{message}，正在重试…");
                });
                emit(app, &job);
                std::thread::sleep(Duration::from_millis(800));
            }
            Err(other) => return Err(other),
        }
    }
    Err(Failure::Fatal("导入失败".to_string()))
}

fn attempt_import(
    app: &AppHandle,
    handle: &Arc<JobHandle>,
    context: &JobContext,
    request: &ImportRequest,
) -> Result<Finished, Failure> {
    let source = prepare(handle, request)?;
    let job_id = handle.snapshot().id;

    let job = handle.update(|job| {
        job.stage = STAGE_RESOLVING.to_string();
        job.message = "准备下载…".to_string();
        job.file_name = Some(source.file_name.clone());
        job.total = source.size;
    });
    emit(app, &job);

    let staging_dir = context.data_dir.join("cloud-staging");
    fs::create_dir_all(&staging_dir)
        .map_err(|error| Failure::Fatal(format!("创建暂存目录失败：{error}")))?;
    let dest = staging_dir.join(format!("{job_id}.download"));

    let download_request = DownloadRequest {
        url: source.url.clone(),
        headers: source.headers.clone(),
        allow: source.allow.clone(),
        dest: dest.clone(),
        max_bytes: MAX_BOOK_BYTES,
        cancel: Arc::clone(&handle.cancel),
    };
    let progress_handle = Arc::clone(handle);
    let progress_app = app.clone();
    let outcome = download::download(&download_request, &mut |progress| {
        let job = progress_handle.update(|job| {
            job.stage = STAGE_DOWNLOADING.to_string();
            job.message = "正在下载…".to_string();
            job.downloaded = progress.downloaded;
            job.total = progress.total.or(job.total);
        });
        let _ = progress_app.emit(EVENT, job);
    })
    .map_err(|error| match error {
        DownloadError::Cancelled => Failure::Cancelled,
        DownloadError::Network(message) => Failure::Retryable(message),
        other => Failure::Fatal(other.to_string()),
    })?;
    if handle.cancel.load(Ordering::SeqCst) {
        return Err(Failure::Cancelled);
    }

    let extension = resolve_extension(&source, &outcome);
    let extension = extension.ok_or_else(|| {
        Failure::Fatal(format!(
            "无法识别下载文件的格式（{}）",
            outcome.file_name.as_deref().unwrap_or("无文件名")
        ))
    })?;

    let job = handle.update(|job| {
        job.stage = STAGE_INGESTING.to_string();
        job.message = "正在写入书库…".to_string();
        job.downloaded = outcome.bytes;
        job.total = Some(outcome.bytes);
    });
    emit(app, &job);

    let staged = staging_dir.join(format!("{job_id}.{extension}"));
    if staged.exists() {
        let _ = fs::remove_file(&staged);
    }
    fs::rename(&dest, &staged)
        .or_else(|_| {
            fs::copy(&dest, &staged)
                .map(|_| ())
                .and_then(|_| fs::remove_file(&dest))
        })
        .map_err(|error| Failure::Fatal(format!("整理下载文件失败：{error}")))?;

    let fallback_title = file_stem(&source.file_name).unwrap_or("未命名");
    let conn = crate::db::open(&context.db_path)
        .map_err(|error| Failure::Fatal(format!("打开书库失败：{error}")))?;
    let book = crate::ingest_staged(
        &conn,
        &context.books_dir,
        &context.covers_dir,
        &staged,
        &extension,
        &outcome.sha256,
        fallback_title,
    )
    .map_err(Failure::Fatal)?;

    let source_url = sanitize_url(&source.share_url);
    crate::db::upsert_cloud_source(
        &conn,
        &crate::db::CloudBookSource {
            book_id: book.id.clone(),
            provider: source.provider.to_string(),
            remote_id: source.remote_id.clone(),
            remote_name: source.file_name.clone(),
            // 现在还没有稳定的账号标识（百度 oob、Google 回环都不返回邮箱），留空由前端按 provider 显示。
            account: None,
            source_url: if source_url.is_empty() {
                None
            } else {
                Some(source_url)
            },
            imported_at: crate::now_millis(),
        },
    )
    .map_err(Failure::Fatal)?;

    Ok(Finished {
        book_id: book.id,
        book_title: book.title,
        bytes: outcome.bytes,
    })
}

struct Source {
    provider: &'static str,
    url: String,
    headers: Vec<(String, String)>,
    allow: Allowlist,
    file_name: String,
    expected_format: Option<String>,
    remote_id: Option<String>,
    share_url: String,
    size: Option<u64>,
}

fn prepare(handle: &Arc<JobHandle>, request: &ImportRequest) -> Result<Source, Failure> {
    if handle.cancel.load(Ordering::SeqCst) {
        return Err(Failure::Cancelled);
    }
    match request {
        ImportRequest::Direct { link } => {
            let parsed = share::analyze(link).map_err(Failure::Fatal)?;
            if parsed.provider != share::Provider::Direct {
                return Err(Failure::Fatal(
                    "这段链接不是直链，请选择对应的网盘导入方式".to_string(),
                ));
            }
            Ok(Source {
                provider: "direct",
                url: parsed.open_url.clone(),
                headers: Vec::new(),
                allow: Allowlist::public(),
                file_name: parsed.file_name.unwrap_or_else(|| "未命名".to_string()),
                expected_format: parsed.format,
                remote_id: parsed.remote_id,
                share_url: parsed.share_url,
                size: None,
            })
        }
        ImportRequest::Gdrive { link } => {
            let parsed = share::analyze(link).map_err(Failure::Fatal)?;
            if parsed.provider != share::Provider::Google {
                return Err(Failure::Fatal("这不是 Google Drive 分享链接".to_string()));
            }
            if !parsed.direct_fetch {
                return Err(Failure::Fatal(parsed.note.unwrap_or_else(|| {
                    "这条 Google Drive 链接不能直接导入".to_string()
                })));
            }
            let file_id = parsed
                .remote_id
                .clone()
                .ok_or_else(|| Failure::Fatal("链接里没有文件编号".to_string()))?;
            let credentials = gdrive::load_credentials()
                .map_err(Failure::Fatal)?
                .ok_or_else(|| {
                    Failure::Fatal("请先在导入窗口里填写 Google OAuth 客户端并完成授权".to_string())
                })?;
            let token = gdrive::ensure_token(&credentials).map_err(Failure::Fatal)?;
            let meta = gdrive::file_meta(&token, &file_id).map_err(Failure::Fatal)?;
            Ok(Source {
                provider: "gdrive",
                url: gdrive::download_url(&meta.id),
                headers: gdrive::download_headers(&token),
                allow: gdrive::allowlist(),
                file_name: meta.name,
                expected_format: None,
                remote_id: Some(meta.id),
                share_url: parsed.share_url,
                size: meta.size,
            })
        }
        ImportRequest::Baidu {
            fs_id,
            name,
            size,
            share_url,
        } => {
            let credentials = baidu::load_credentials()
                .map_err(Failure::Fatal)?
                .ok_or_else(|| {
                    Failure::Fatal("请先填写百度网盘 AppKey / SecretKey 并完成授权".to_string())
                })?;
            let token = baidu::ensure_token(&credentials).map_err(Failure::Fatal)?;
            let link = baidu::download_link(&token, *fs_id).map_err(Failure::Fatal)?;
            Ok(Source {
                provider: "baidu",
                url: link.url,
                headers: baidu::download_headers(),
                allow: baidu::allowlist(),
                file_name: if link.file_name.is_empty() || link.file_name == "未命名" {
                    name.clone()
                } else {
                    link.file_name
                },
                expected_format: None,
                remote_id: Some(fs_id.to_string()),
                share_url: share_url.clone().unwrap_or_default(),
                size: Some(link.size)
                    .filter(|value| *value > 0)
                    .or(Some(*size).filter(|v| *v > 0)),
            })
        }
    }
}

fn resolve_extension(source: &Source, outcome: &download::Downloaded) -> Option<String> {
    let from_name = |name: &str| {
        name.rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .filter(|ext| share::SUPPORTED_EXTENSIONS.contains(&ext.as_str()))
    };
    outcome
        .file_name
        .as_deref()
        .and_then(from_name)
        .or_else(|| source.expected_format.clone())
        .or_else(|| from_name(&source.file_name))
        .or_else(|| {
            outcome
                .content_type
                .as_deref()
                .and_then(extension_from_mime)
        })
}

fn extension_from_mime(mime: &str) -> Option<String> {
    let mime = mime
        .split(';')
        .next()
        .unwrap_or(mime)
        .trim()
        .to_ascii_lowercase();
    let extension = match mime.as_str() {
        "application/epub+zip" => "epub",
        "application/pdf" => "pdf",
        "text/plain" => "txt",
        "application/x-mobipocket-ebook" => "mobi",
        "application/vnd.amazon.ebook" => "azw3",
        "application/x-fictionbook+xml" | "application/fb2" => "fb2",
        "application/vnd.comicbook+zip" | "application/x-cbz" => "cbz",
        _ => return None,
    };
    Some(extension.to_string())
}

fn file_stem(name: &str) -> Option<&str> {
    let stem = name.rsplit('/').next()?.rsplit_once('.')?.0;
    if stem.is_empty() {
        None
    } else {
        Some(stem)
    }
}

fn cleanup_staging(context: &JobContext, job_id: &str) {
    let dir = context.data_dir.join("cloud-staging");
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with(&format!("{job_id}.")) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn emit(app: &AppHandle, job: &CloudJob) {
    let _ = app.emit(EVENT, job.clone());
}

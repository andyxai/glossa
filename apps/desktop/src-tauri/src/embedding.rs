use crate::db;
use crate::AppState;
use ort::session::Session;
use ort::value::Tensor;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokenizers::tokenizer::{PaddingParams, Tokenizer, TruncationParams};

/**
 * 本地语义检索。默认来源是进程内 ONNX 小模型，离线可用；
 * 也可以在设置页改用本机 Ollama 里已安装的 embedding 模型。
 * 两条来源共用同一张 chunk_vectors 表，模型版本写进 chunks.model_version，
 * 切换来源或模型时会整体作废旧向量。
 */
pub const ONNX_MODEL_ID: &str = "multilingual-e5-small";
pub const ONNX_MODEL_SPEC_VERSION: &str = "1.0.0";
/** 写入 chunks.model_version；前缀或池化方式变化时必须递增。 */
pub const ONNX_MODEL_VERSION: &str = "multilingual-e5-small@1.0.0";
pub const ONNX_MODEL_DIM: usize = 384;
pub const CONSENT_VERSION: u32 = 1;

/** Ollama 侧默认候选；其它带 embedding 能力的已安装模型同样可选。 */
pub const OLLAMA_DEFAULT_MODEL: &str = "embeddinggemma-2:270m-nvfp4-text";
/// 与前端 ollama.ts 的 OLLAMA_BASE_URL 保持一致。
pub const OLLAMA_BASE_URL: &str = "http://127.0.0.1:11434";

const MAX_TOKENS: usize = 512;
const PAD_TOKEN_ID: u32 = 1;
const BATCH_SIZE: usize = 8;
const OLLAMA_PROBE_TIMEOUT: Duration = Duration::from_millis(1500);
const OLLAMA_EMBED_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Provider {
    Onnx,
    Ollama,
}

impl Provider {
    fn parse(value: &str) -> Option<Self> {
        match value.trim() {
            "onnx" => Some(Self::Onnx),
            "ollama" => Some(Self::Ollama),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Onnx => "onnx",
            Self::Ollama => "ollama",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TextKind {
    Query,
    Passage,
}

struct ModelFile {
    name: &'static str,
    url: &'static str,
    /// 官方源不可达时的镜像；内容 hash 相同，仍走 sha256 校验。
    mirror: &'static str,
    sha256: &'static str,
    bytes: u64,
}

// 文件名/地址/hash/大小与 packages/infer 的 MULTILINGUAL_E5_SMALL 同步；mirror 仅运行时兜底。
const MODEL_FILES: [ModelFile; 2] = [
    ModelFile {
        name: "model_quantized.onnx",
        url: "https://huggingface.co/Xenova/multilingual-e5-small/resolve/main/onnx/model_quantized.onnx",
        mirror: "https://hf-mirror.com/Xenova/multilingual-e5-small/resolve/main/onnx/model_quantized.onnx",
        sha256: "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193",
        bytes: 118_308_185,
    },
    ModelFile {
        name: "tokenizer.json",
        url: "https://huggingface.co/Xenova/multilingual-e5-small/resolve/main/tokenizer.json",
        mirror: "https://hf-mirror.com/Xenova/multilingual-e5-small/resolve/main/tokenizer.json",
        sha256: "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
        bytes: 17_082_730,
    },
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OllamaEmbeddingModel {
    pub name: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddingStatus {
    pub provider: String,
    pub enabled: bool,
    pub consent: u32,
    pub consent_version: u32,
    pub model_id: String,
    pub version: String,
    pub dim: usize,
    pub model_version: String,
    pub installed: bool,
    pub installed_bytes: u64,
    pub total_bytes: u64,
    pub downloading: bool,
    pub indexing: bool,
    pub ollama_running: bool,
    pub ollama_models: Vec<OllamaEmbeddingModel>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct EmbeddingProgress {
    phase: String,
    model_id: String,
    file: Option<String>,
    done_bytes: u64,
    total_bytes: u64,
    done_chunks: usize,
    total_chunks: usize,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct EmbeddingSetting {
    enabled: bool,
    consent: u32,
    provider: Option<String>,
    model_id: Option<String>,
}

impl EmbeddingSetting {
    fn provider(&self) -> Provider {
        self.provider
            .as_deref()
            .and_then(Provider::parse)
            .unwrap_or(Provider::Onnx)
    }

    fn model_id(&self) -> String {
        match self.provider() {
            Provider::Onnx => ONNX_MODEL_ID.to_string(),
            Provider::Ollama => self
                .model_id
                .clone()
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| OLLAMA_DEFAULT_MODEL.to_string()),
        }
    }

    /// 任一来源或模型变化都必须让旧向量失效，因此把来源与模型名都编进版本。
    fn model_version(&self) -> String {
        match self.provider() {
            Provider::Onnx => ONNX_MODEL_VERSION.to_string(),
            Provider::Ollama => format!("ollama:{}@1", self.model_id()),
        }
    }
}

struct Embedder {
    tokenizer: Tokenizer,
    session: Session,
}

/// ONNX Runtime 每进程只允许一个环境；下载与索引可能并发调用，统一在这里惰性创建。
static ENVIRONMENT: OnceLock<ort::environment::Environment> = OnceLock::new();

/// 重排等其它 ONNX 模块复用同一环境，不能各自再 init 一次。
pub(crate) fn environment() -> Result<&'static ort::environment::Environment, String> {
    if let Some(env) = ENVIRONMENT.get() {
        return Ok(env);
    }
    match ort::init().build() {
        Ok(env) => Ok(ENVIRONMENT.get_or_init(|| env)),
        Err(error) => ENVIRONMENT
            .get()
            .ok_or_else(|| format!("初始化 ONNX Runtime 环境失败：{error}")),
    }
}

pub struct EmbeddingState {
    embedder: Mutex<Option<Embedder>>,
    http: reqwest::blocking::Client,
    downloading: AtomicBool,
    indexing: AtomicBool,
    cancel: AtomicBool,
}

impl Default for EmbeddingState {
    fn default() -> Self {
        Self::new()
    }
}

impl EmbeddingState {
    pub fn new() -> Self {
        let http = reqwest::blocking::Client::builder()
            .connect_timeout(Duration::from_millis(800))
            .timeout(OLLAMA_EMBED_TIMEOUT)
            .user_agent(concat!("Glossa/", env!("CARGO_PKG_VERSION")))
            .build();
        Self {
            embedder: Mutex::new(None),
            http: http.unwrap_or_else(|_| reqwest::blocking::Client::new()),
            downloading: AtomicBool::new(false),
            indexing: AtomicBool::new(false),
            cancel: AtomicBool::new(false),
        }
    }

    fn take_embedder(&self) {
        if let Ok(mut guard) = self.embedder.lock() {
            *guard = None;
        }
    }
}

/// 长任务互斥；退出时统一复位，避免异常路径把状态卡在 busy。
struct BusyGuard<'a> {
    busy: &'a AtomicBool,
    cancel: &'a AtomicBool,
}

impl<'a> BusyGuard<'a> {
    fn start(busy: &'a AtomicBool, cancel: &'a AtomicBool, label: &str) -> Result<Self, String> {
        if busy.swap(true, Ordering::SeqCst) {
            return Err(format!("{label}正在进行中"));
        }
        cancel.store(false, Ordering::SeqCst);
        Ok(Self { busy, cancel })
    }
}

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        self.cancel.store(false, Ordering::SeqCst);
        self.busy.store(false, Ordering::SeqCst);
    }
}

fn total_bytes() -> u64 {
    MODEL_FILES.iter().map(|file| file.bytes).sum()
}

fn model_dir(data_dir: &Path) -> PathBuf {
    data_dir
        .join("models")
        .join(ONNX_MODEL_ID)
        .join(ONNX_MODEL_SPEC_VERSION)
}

fn installed_bytes(dir: &Path) -> u64 {
    MODEL_FILES
        .iter()
        .filter_map(|file| fs::metadata(dir.join(file.name)).ok())
        .map(|metadata| metadata.len())
        .sum()
}

fn files_present(dir: &Path) -> bool {
    MODEL_FILES.iter().all(|file| {
        fs::metadata(dir.join(file.name))
            .map(|metadata| metadata.is_file() && metadata.len() == file.bytes)
            .unwrap_or(false)
    })
}

fn read_setting(conn: &rusqlite::Connection) -> EmbeddingSetting {
    let Ok(payload) = db::get_settings(conn, None) else {
        return EmbeddingSetting::default();
    };
    let Some(value) = payload.global.get("ai.embedding") else {
        return EmbeddingSetting::default();
    };
    serde_json::from_value(value.clone()).unwrap_or_default()
}

fn write_setting(
    conn: &rusqlite::Connection,
    provider: Provider,
    enabled: bool,
    consent: u32,
    model_id: &str,
) -> Result<(), String> {
    let value = serde_json::json!({
        "enabled": enabled,
        "consent": consent,
        "provider": provider.as_str(),
        "modelId": model_id,
    });
    db::set_setting(conn, "ai.embedding", "global", &value)
}

#[derive(Deserialize)]
struct OllamaTag {
    #[serde(default)]
    name: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    capabilities: Vec<String>,
}

#[derive(Deserialize)]
struct OllamaTags {
    #[serde(default)]
    models: Vec<OllamaTag>,
}

#[derive(Serialize)]
struct OllamaEmbedRequest<'a> {
    model: &'a str,
    input: &'a [String],
}

#[derive(Deserialize)]
struct OllamaEmbedResponse {
    #[serde(default)]
    embeddings: Vec<Vec<f32>>,
}

/// 新版 Ollama 在 /api/tags 里给模型标 capabilities；旧版本没有这个字段，
/// 只能按名字兜底识别常见的 embedding 模型。
fn is_embedding_model(tag: &OllamaTag) -> bool {
    if !tag.capabilities.is_empty() {
        return tag
            .capabilities
            .iter()
            .any(|capability| capability == "embedding");
    }
    let name = tag.name.to_ascii_lowercase();
    [
        "embedding",
        "e5",
        "bge",
        "minilm",
        "granite-embed",
        "mxbai-embed",
    ]
    .iter()
    .any(|needle| name.contains(needle))
}

fn probe_ollama(state: &EmbeddingState) -> Result<Vec<OllamaEmbeddingModel>, String> {
    let response = state
        .http
        .get(format!("{OLLAMA_BASE_URL}/api/tags"))
        .timeout(OLLAMA_PROBE_TIMEOUT)
        .send()
        .and_then(|response| response.error_for_status())
        .map_err(|error| format!("未检测到本机 Ollama：{error}"))?;
    let payload: OllamaTags = response
        .json()
        .map_err(|error| format!("读取 Ollama 模型列表失败：{error}"))?;
    Ok(payload
        .models
        .into_iter()
        .filter(is_embedding_model)
        .map(|tag| OllamaEmbeddingModel {
            name: tag.name,
            size: tag.size,
        })
        .collect())
}

fn ollama_embed(
    state: &EmbeddingState,
    model: &str,
    texts: &[String],
) -> Result<Vec<Vec<f32>>, String> {
    let response = state
        .http
        .post(format!("{OLLAMA_BASE_URL}/api/embed"))
        .timeout(OLLAMA_EMBED_TIMEOUT)
        .json(&OllamaEmbedRequest {
            model,
            input: texts,
        })
        .send()
        .map_err(|error| format!("调用本机 Ollama 失败：{error}"))?;
    if !response.status().is_success() {
        let status = response.status();
        let detail = response.text().unwrap_or_default();
        let detail = detail.chars().take(300).collect::<String>();
        return Err(format!("Ollama 返回 {status}：{detail}"));
    }
    let payload: OllamaEmbedResponse = response
        .json()
        .map_err(|error| format!("读取 Ollama 向量失败：{error}"))?;
    if payload.embeddings.len() != texts.len() {
        return Err(format!(
            "Ollama 返回的向量数量不符：期望 {}，实际 {}",
            texts.len(),
            payload.embeddings.len()
        ));
    }
    let dim = payload.embeddings.first().map(Vec::len).unwrap_or(0);
    if dim == 0 || payload.embeddings.iter().any(|vector| vector.len() != dim) {
        return Err("Ollama 返回的向量维度不一致".to_string());
    }
    Ok(payload.embeddings)
}

/// e5 系列必须带任务前缀；其它模型（含 embeddinggemma）交给 Ollama 自己的模板。
fn is_e5_model(model: &str) -> bool {
    let name = model.to_ascii_lowercase();
    name.contains("multilingual-e5")
        || name
            .split(|value: char| value == ':' || value == '/')
            .any(|part| part.starts_with("e5"))
}

fn prefix_for(model: &str, kind: TextKind, text: &str) -> String {
    if !is_e5_model(model) {
        return text.to_string();
    }
    match kind {
        TextKind::Query => format!("query: {text}"),
        TextKind::Passage => format!("passage: {text}"),
    }
}

fn normalize(mut vector: Vec<f32>) -> Vec<f32> {
    let norm = vector
        .iter()
        .map(|value| (*value as f64) * (*value as f64))
        .sum::<f64>()
        .sqrt();
    if norm > f64::EPSILON {
        for value in vector.iter_mut() {
            *value = ((*value as f64) / norm) as f32;
        }
    }
    vector
}

fn build_status(
    setting: &EmbeddingSetting,
    state: &EmbeddingState,
    data_dir: &Path,
) -> EmbeddingStatus {
    let provider = setting.provider();
    let model_id = setting.model_id();
    let dir = model_dir(data_dir);
    let (installed, installed_bytes, total_bytes, ollama_running, ollama_models) = match provider {
        Provider::Onnx => (
            files_present(&dir),
            installed_bytes(&dir),
            total_bytes(),
            false,
            Vec::new(),
        ),
        Provider::Ollama => match probe_ollama(state) {
            Ok(models) => {
                let model = models.iter().find(|item| item.name == model_id);
                (
                    model.is_some(),
                    model.map(|item| item.size).unwrap_or(0),
                    model.map(|item| item.size).unwrap_or(0),
                    true,
                    models,
                )
            }
            Err(_) => (false, 0, 0, false, Vec::new()),
        },
    };
    EmbeddingStatus {
        provider: provider.as_str().to_string(),
        enabled: setting.enabled,
        consent: setting.consent,
        consent_version: CONSENT_VERSION,
        model_id,
        version: match provider {
            Provider::Onnx => ONNX_MODEL_SPEC_VERSION.to_string(),
            Provider::Ollama => String::new(),
        },
        dim: match provider {
            Provider::Onnx => ONNX_MODEL_DIM,
            Provider::Ollama => 0,
        },
        model_version: setting.model_version(),
        installed,
        installed_bytes,
        total_bytes,
        downloading: state.downloading.load(Ordering::SeqCst),
        indexing: state.indexing.load(Ordering::SeqCst),
        ollama_running,
        ollama_models,
    }
}

fn progress(
    app: &AppHandle,
    model: &str,
    phase: &str,
    file: Option<&str>,
    done_bytes: u64,
    done_chunks: usize,
    total_chunks: usize,
) {
    let _ = app.emit(
        "embedding-progress",
        EmbeddingProgress {
            phase: phase.to_string(),
            model_id: model.to_string(),
            file: file.map(str::to_string),
            done_bytes,
            total_bytes: total_bytes(),
            done_chunks,
            total_chunks,
        },
    );
}

fn verify_sha256(path: &Path, expected: &str) -> Result<(), String> {
    let mut file = File::open(path).map_err(|error| format!("读取模型文件失败：{error}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("读取模型文件失败：{error}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    let actual = hex::encode(hasher.finalize());
    if actual != expected {
        return Err(format!(
            "模型文件校验失败：{}（期望 {expected}，实际 {actual}）",
            path.display()
        ));
    }
    Ok(())
}

fn download_file(
    app: &AppHandle,
    client: &reqwest::blocking::Client,
    dir: &Path,
    file: &ModelFile,
    completed: u64,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let mut errors = Vec::new();
    for url in [file.url, file.mirror] {
        if cancel.load(Ordering::SeqCst) {
            return Err("已取消模型下载".to_string());
        }
        match download_from(app, client, dir, file, url, completed, cancel) {
            Ok(()) => return Ok(()),
            Err(error) => {
                let _ = fs::remove_file(dir.join(format!("{}.part", file.name)));
                if cancel.load(Ordering::SeqCst) {
                    return Err("已取消模型下载".to_string());
                }
                errors.push(error);
            }
        }
    }
    Err(errors.join("；"))
}

fn download_from(
    app: &AppHandle,
    client: &reqwest::blocking::Client,
    dir: &Path,
    file: &ModelFile,
    url: &str,
    completed: u64,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let target = dir.join(file.name);
    let staging = dir.join(format!("{}.part", file.name));
    let _ = fs::remove_file(&staging);

    let mut response = client
        .get(url)
        .send()
        .and_then(|response| response.error_for_status())
        .map_err(|error| format!("下载 {} 失败：{error}", file.name))?;
    let mut output =
        File::create(&staging).map_err(|error| format!("创建临时文件失败：{error}"))?;
    let mut hasher = Sha256::new();
    let mut written = 0_u64;
    let mut buffer = [0_u8; 64 * 1024];
    let mut last_emit = 0_u64;

    loop {
        if cancel.load(Ordering::SeqCst) {
            drop(output);
            let _ = fs::remove_file(&staging);
            return Err("已取消模型下载".to_string());
        }
        let read = response
            .read(&mut buffer)
            .map_err(|error| format!("下载 {} 失败：{error}", file.name))?;
        if read == 0 {
            break;
        }
        output
            .write_all(&buffer[..read])
            .map_err(|error| format!("写入模型文件失败：{error}"))?;
        hasher.update(&buffer[..read]);
        written += read as u64;
        if written - last_emit >= 1024 * 1024 {
            last_emit = written;
            progress(
                app,
                ONNX_MODEL_ID,
                "download",
                Some(file.name),
                completed + written,
                0,
                0,
            );
        }
    }

    output
        .sync_all()
        .map_err(|error| format!("写入模型文件失败：{error}"))?;
    drop(output);

    if written != file.bytes {
        let _ = fs::remove_file(&staging);
        return Err(format!(
            "模型文件大小不符：{}（期望 {}，实际 {written}）",
            file.name, file.bytes
        ));
    }
    let actual = hex::encode(hasher.finalize());
    if actual != file.sha256 {
        let _ = fs::remove_file(&staging);
        return Err(format!("模型文件校验失败：{}", file.name));
    }
    fs::rename(&staging, &target).map_err(|error| format!("保存模型文件失败：{error}"))?;
    progress(
        app,
        ONNX_MODEL_ID,
        "download",
        Some(file.name),
        completed + written,
        0,
        0,
    );
    Ok(())
}

fn download_model(app: &AppHandle, dir: &Path, cancel: &AtomicBool) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|error| format!("创建模型目录失败：{error}"))?;
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(30 * 60))
        .user_agent(concat!("Glossa/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|error| format!("初始化下载客户端失败：{error}"))?;

    let mut completed = 0_u64;
    for file in &MODEL_FILES {
        let path = dir.join(file.name);
        if path.is_file()
            && fs::metadata(&path)
                .map(|metadata| metadata.len() == file.bytes)
                .unwrap_or(false)
        {
            verify_sha256(&path, file.sha256)?;
            completed += file.bytes;
            continue;
        }
        download_file(app, &client, dir, file, completed, cancel)?;
        completed += file.bytes;
    }
    progress(app, ONNX_MODEL_ID, "download-done", None, completed, 0, 0);
    Ok(())
}

impl Embedder {
    fn load(dir: &Path) -> Result<Self, String> {
        let tokenizer_path = dir.join("tokenizer.json");
        let mut tokenizer = Tokenizer::from_file(&tokenizer_path)
            .map_err(|error| format!("加载分词器失败：{error}"))?;
        tokenizer
            .with_truncation(Some(TruncationParams {
                max_length: MAX_TOKENS,
                ..Default::default()
            }))
            .map_err(|error| format!("配置分词器截断失败：{error}"))?;
        tokenizer.with_padding(Some(PaddingParams {
            pad_id: PAD_TOKEN_ID,
            pad_token: "<pad>".to_string(),
            ..Default::default()
        }));

        let threads = std::thread::available_parallelism()
            .map(|value| value.get())
            .unwrap_or(2)
            .clamp(1, 4);
        let session = Session::builder(environment()?)
            .map_err(|error| format!("初始化 ONNX Runtime 失败：{error}"))?
            .with_intra_threads(threads)
            .map_err(|error| format!("配置推理线程失败：{error}"))?
            .commit_from_file(dir.join("model_quantized.onnx"))
            .map_err(|error| format!("加载 embedding 模型失败：{error}"))?;

        Ok(Self { tokenizer, session })
    }

    /// e5 系列要求句向量取 attention mask 内的均值并做 L2 归一化。
    fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        if texts.is_empty() {
            return Ok(Vec::new());
        }
        let encodings = self
            .tokenizer
            .encode_batch(texts.to_vec(), true)
            .map_err(|error| format!("文本分词失败：{error}"))?;
        let batch = encodings.len();
        let seq_len = encodings
            .iter()
            .map(|encoding| encoding.get_ids().len())
            .max()
            .unwrap_or(0);
        if seq_len == 0 {
            return Ok(vec![vec![0.0; ONNX_MODEL_DIM]; batch]);
        }

        let mut ids = vec![0_i64; batch * seq_len];
        let mut masks = vec![0_i64; batch * seq_len];
        let mut types = vec![0_i64; batch * seq_len];
        for (row, encoding) in encodings.iter().enumerate() {
            let ids_row = encoding.get_ids();
            let mask_row = encoding.get_attention_mask();
            let type_row = encoding.get_type_ids();
            for token in 0..seq_len {
                let at = row * seq_len + token;
                ids[at] = ids_row.get(token).copied().unwrap_or(0) as i64;
                masks[at] = mask_row.get(token).copied().unwrap_or(0) as i64;
                types[at] = type_row.get(token).copied().unwrap_or(0) as i64;
            }
        }

        let shape = vec![batch as i64, seq_len as i64];
        let input_ids = Tensor::from_array((shape.clone(), ids))
            .map_err(|error| format!("构造输入张量失败：{error}"))?;
        let attention_mask = Tensor::from_array((shape.clone(), masks.clone()))
            .map_err(|error| format!("构造输入张量失败：{error}"))?;
        let token_type_ids = Tensor::from_array((shape, types))
            .map_err(|error| format!("构造输入张量失败：{error}"))?;
        let outputs = self
            .session
            .run(ort::inputs![
                "input_ids" => input_ids,
                "attention_mask" => attention_mask,
                "token_type_ids" => token_type_ids,
            ])
            .map_err(|error| format!("embedding 推理失败：{error}"))?;

        let (dims, data) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|error| format!("读取推理结果失败：{error}"))?;
        let hidden = *dims.last().unwrap_or(&(ONNX_MODEL_DIM as i64)) as usize;
        if hidden != ONNX_MODEL_DIM || dims.len() != 3 {
            return Err(format!("模型输出维度异常：{dims:?}"));
        }

        let mut vectors = Vec::with_capacity(batch);
        for row in 0..batch {
            let mut sum = vec![0_f64; hidden];
            let mut count = 0_f64;
            for token in 0..seq_len {
                if masks[row * seq_len + token] == 0 {
                    continue;
                }
                count += 1.0;
                let base = (row * seq_len + token) * hidden;
                for (dim, value) in sum.iter_mut().enumerate() {
                    *value += data[base + dim] as f64;
                }
            }
            let vector = if count > 0.0 {
                sum.into_iter()
                    .map(|value| (value / count) as f32)
                    .collect::<Vec<f32>>()
            } else {
                vec![0.0; hidden]
            };
            vectors.push(normalize(vector));
        }
        Ok(vectors)
    }
}

fn embed_onnx(
    state: &EmbeddingState,
    dir: &Path,
    texts: &[String],
) -> Result<Vec<Vec<f32>>, String> {
    let mut guard = state
        .embedder
        .lock()
        .map_err(|_| "embedding 模型忙".to_string())?;
    if guard.is_none() {
        *guard = Some(Embedder::load(dir)?);
    }
    guard
        .as_mut()
        .ok_or_else(|| "embedding 模型未就绪".to_string())?
        .embed(texts)
}

fn embed_texts(
    state: &EmbeddingState,
    dir: &Path,
    setting: &EmbeddingSetting,
    kind: TextKind,
    texts: &[String],
) -> Result<Vec<Vec<f32>>, String> {
    if texts.is_empty() {
        return Ok(Vec::new());
    }
    let model = setting.model_id();
    let inputs = texts
        .iter()
        .map(|text| prefix_for(&model, kind, text))
        .collect::<Vec<String>>();
    match setting.provider() {
        Provider::Onnx => embed_onnx(state, dir, &inputs),
        Provider::Ollama => {
            let vectors = ollama_embed(state, &model, &inputs)?;
            Ok(vectors.into_iter().map(normalize).collect())
        }
    }
}

#[tauri::command]
pub async fn embedding_status(
    app_state: tauri::State<'_, AppState>,
    state: tauri::State<'_, Arc<EmbeddingState>>,
) -> Result<EmbeddingStatus, String> {
    let db_path = app_state.db_path.clone();
    let data_dir = app_state.data_dir.clone();
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db::open(&db_path)?;
        let setting = read_setting(&conn);
        Ok(build_status(&setting, &state, &data_dir))
    })
    .await
    .map_err(|error| format!("读取语义检索状态失败：{error}"))?
}

#[tauri::command]
pub async fn embedding_set_provider(
    app_state: tauri::State<'_, AppState>,
    state: tauri::State<'_, Arc<EmbeddingState>>,
    provider: String,
    model: Option<String>,
) -> Result<EmbeddingStatus, String> {
    let provider = Provider::parse(&provider).ok_or_else(|| "未知的语义检索来源".to_string())?;
    let model_id = match provider {
        Provider::Onnx => ONNX_MODEL_ID.to_string(),
        Provider::Ollama => model
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| OLLAMA_DEFAULT_MODEL.to_string()),
    };
    let db_path = app_state.db_path.clone();
    let data_dir = app_state.data_dir.clone();
    let state = state.inner().clone();
    // 切换后 build_status 会探测 Ollama，放到阻塞线程避免卡住界面。
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db::open(&db_path)?;
        let existing = read_setting(&conn);
        if existing.provider() != provider || existing.model_id() != model_id {
            // 旧向量来自别的模型，维度与语义都不可比，先作废再落新选择。
            db::clear_chunk_vectors(&conn)?;
        }
        // 目标模型不可用时不能保持「已启用」，否则设置页会显示已开启但检索始终缺席。
        let ready = match provider {
            Provider::Onnx => files_present(&model_dir(&data_dir)),
            Provider::Ollama => probe_ollama(&state)
                .map(|models| models.iter().any(|item| item.name == model_id))
                .unwrap_or(false),
        };
        write_setting(
            &conn,
            provider,
            existing.enabled && ready,
            existing.consent,
            &model_id,
        )?;
        state.take_embedder();
        let setting = read_setting(&conn);
        Ok(build_status(&setting, &state, &data_dir))
    })
    .await
    .map_err(|error| format!("切换语义检索来源失败：{error}"))?
}

#[tauri::command]
pub async fn embedding_download(
    app: AppHandle,
    app_state: tauri::State<'_, AppState>,
    state: tauri::State<'_, Arc<EmbeddingState>>,
    consent: u32,
) -> Result<EmbeddingStatus, String> {
    if consent < CONSENT_VERSION {
        return Err("请先阅读并同意模型下载说明".to_string());
    }
    let data_dir = app_state.data_dir.clone();
    let db_path = app_state.db_path.clone();
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = BusyGuard::start(&state.downloading, &state.cancel, "模型下载")?;
        {
            let conn = db::open(&db_path)?;
            let existing = read_setting(&conn);
            if existing.provider() != Provider::Onnx {
                return Err("当前向量来源是本机 Ollama，模型由 Ollama 管理".to_string());
            }
        }
        download_model(&app, &model_dir(&data_dir), &state.cancel)?;
        let conn = db::open(&db_path)?;
        let existing = read_setting(&conn);
        write_setting(
            &conn,
            Provider::Onnx,
            existing.enabled,
            existing.consent.max(consent),
            ONNX_MODEL_ID,
        )?;
        let setting = read_setting(&conn);
        Ok(build_status(&setting, &state, &data_dir))
    })
    .await
    .map_err(|error| format!("下载任务失败：{error}"))?
}

#[tauri::command]
pub fn embedding_cancel(state: tauri::State<'_, Arc<EmbeddingState>>) -> bool {
    if state.downloading.load(Ordering::SeqCst) || state.indexing.load(Ordering::SeqCst) {
        state.cancel.store(true, Ordering::SeqCst);
        return true;
    }
    false
}

#[tauri::command]
pub async fn embedding_set_enabled(
    app_state: tauri::State<'_, AppState>,
    state: tauri::State<'_, Arc<EmbeddingState>>,
    enabled: bool,
    consent: u32,
) -> Result<EmbeddingStatus, String> {
    let db_path = app_state.db_path.clone();
    let data_dir = app_state.data_dir.clone();
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = model_dir(&data_dir);
        let conn = db::open(&db_path)?;
        let existing = read_setting(&conn);
        if enabled {
            match existing.provider() {
                Provider::Onnx => {
                    if consent < CONSENT_VERSION {
                        return Err("启用语义检索前必须先同意下载模型".to_string());
                    }
                    if !files_present(&dir) {
                        return Err("请先下载语义检索模型".to_string());
                    }
                }
                Provider::Ollama => {
                    let model = existing.model_id();
                    let models = probe_ollama(&state)
                        .map_err(|_| "未检测到本机 Ollama，请先安装并启动".to_string())?;
                    if !models.iter().any(|item| item.name == model) {
                        return Err(format!("请先在 Ollama 中下载模型 {model}"));
                    }
                }
            }
        }
        write_setting(
            &conn,
            existing.provider(),
            enabled,
            existing.consent.max(consent),
            &existing.model_id(),
        )?;
        if !enabled {
            state.take_embedder();
        }
        let setting = read_setting(&conn);
        Ok(build_status(&setting, &state, &data_dir))
    })
    .await
    .map_err(|error| format!("保存语义检索设置失败：{error}"))?
}

#[tauri::command]
pub async fn embedding_delete(
    app_state: tauri::State<'_, AppState>,
    state: tauri::State<'_, Arc<EmbeddingState>>,
) -> Result<EmbeddingStatus, String> {
    if state.downloading.load(Ordering::SeqCst) || state.indexing.load(Ordering::SeqCst) {
        return Err("请先取消正在进行的任务".to_string());
    }
    let data_dir = app_state.data_dir.clone();
    let db_path = app_state.db_path.clone();
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db::open(&db_path)?;
        let current = read_setting(&conn);
        // 用 Ollama 时只清向量，保留已下载的 ONNX 模型，切回离线方案无需重下。
        if current.provider() == Provider::Onnx {
            let dir = model_dir(&data_dir);
            if dir.exists() {
                fs::remove_dir_all(&dir).map_err(|error| format!("删除模型文件失败：{error}"))?;
            }
        }
        state.take_embedder();
        db::clear_chunk_vectors(&conn)?;
        write_setting(&conn, current.provider(), false, 0, &current.model_id())?;
        let setting = read_setting(&conn);
        Ok(build_status(&setting, &state, &data_dir))
    })
    .await
    .map_err(|error| format!("删除任务失败：{error}"))?
}

#[tauri::command]
pub async fn embedding_index_book(
    app: AppHandle,
    app_state: tauri::State<'_, AppState>,
    state: tauri::State<'_, Arc<EmbeddingState>>,
    book_id: Option<String>,
) -> Result<usize, String> {
    let data_dir = app_state.data_dir.clone();
    let setting = {
        let conn = app_state.db.lock().map_err(|_| "数据库忙".to_string())?;
        let setting = read_setting(&conn);
        if !setting.enabled {
            return Err("语义检索未启用".to_string());
        }
        setting
    };
    let db_path = app_state.db_path.clone();
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // reqwest 阻塞客户端只在阻塞线程里用，避免在异步运行时上下文里丢连接。
        let dir = model_dir(&data_dir);
        match setting.provider() {
            Provider::Onnx => {
                if !files_present(&dir) {
                    return Err("语义检索模型未安装".to_string());
                }
            }
            Provider::Ollama => {
                let model = setting.model_id();
                let models = probe_ollama(&state)?;
                if !models.iter().any(|item| item.name == model) {
                    return Err(format!("请先在 Ollama 中下载模型 {model}"));
                }
            }
        }
        let _guard = BusyGuard::start(&state.indexing, &state.cancel, "语义索引")?;
        let conn = db::open(&db_path)?;
        let target = book_id.as_deref();
        let model_version = setting.model_version();
        let model = setting.model_id();
        let total = db::count_chunk_embedding_queue(&conn, target, &model_version)?;
        let mut done = 0_usize;
        while done < total {
            if state.cancel.load(Ordering::SeqCst) {
                progress(&app, &model, "index-cancelled", None, 0, done, total);
                return Ok(done);
            }
            let batch = db::list_chunk_embedding_queue(&conn, target, &model_version, BATCH_SIZE)?;
            if batch.is_empty() {
                break;
            }
            let texts = batch
                .iter()
                .map(|item| item.text.clone())
                .collect::<Vec<String>>();
            let vectors = embed_texts(&state, &dir, &setting, TextKind::Passage, &texts)?;
            let inputs = batch
                .iter()
                .zip(vectors)
                .map(|(item, vector)| db::ChunkVectorInput {
                    chunk_id: item.chunk_id.clone(),
                    vector,
                })
                .collect::<Vec<_>>();
            db::upsert_chunk_vectors(&conn, &model_version, &inputs)?;
            done += inputs.len();
            progress(&app, &model, "index", None, 0, done.min(total), total);
        }
        progress(&app, &model, "index-done", None, 0, done, total);
        Ok(done)
    })
    .await
    .map_err(|error| format!("语义索引任务失败：{error}"))?
}

/**
 * 助手检索前取查询向量。任何一步未就绪都返回 None，
 * 调用方回退到纯关键词检索，不会因此报错或偷偷下载模型。
 */
#[tauri::command]
pub async fn embedding_query_vector(
    app_state: tauri::State<'_, AppState>,
    state: tauri::State<'_, Arc<EmbeddingState>>,
    text: String,
) -> Result<Option<Vec<f32>>, String> {
    let dir = model_dir(&app_state.data_dir);
    let setting = {
        let conn = app_state.db.lock().map_err(|_| "数据库忙".to_string())?;
        let setting = read_setting(&conn);
        if !setting.enabled {
            return Ok(None);
        }
        if setting.provider() == Provider::Onnx && !files_present(&dir) {
            return Ok(None);
        }
        setting
    };
    let query = text.trim();
    if query.is_empty() {
        return Ok(None);
    }
    let state = state.inner().clone();
    let input = query.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        // Ollama 掉线、模型被移除或推理失败都按「未就绪」处理，检索回退关键词。
        Ok(
            embed_texts(&state, &dir, &setting, TextKind::Query, &[input])
                .ok()
                .and_then(|mut vectors| vectors.pop()),
        )
    })
    .await
    .map_err(|error| format!("查询向量失败：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_file_sizes_match_total() {
        assert_eq!(total_bytes(), 118_308_185 + 17_082_730);
        assert_eq!(ONNX_MODEL_DIM, 384);
    }

    #[test]
    fn defaults_to_onnx_when_setting_is_empty() {
        let setting = EmbeddingSetting::default();
        assert_eq!(setting.provider(), Provider::Onnx);
        assert_eq!(setting.model_id(), ONNX_MODEL_ID);
        assert_eq!(setting.model_version(), ONNX_MODEL_VERSION);
    }

    #[test]
    fn ollama_model_version_tracks_selected_model() {
        let setting = EmbeddingSetting {
            provider: Some("ollama".into()),
            model_id: Some(OLLAMA_DEFAULT_MODEL.into()),
            ..Default::default()
        };
        assert_eq!(setting.provider(), Provider::Ollama);
        assert_eq!(
            setting.model_version(),
            format!("ollama:{OLLAMA_DEFAULT_MODEL}@1")
        );
        let other = EmbeddingSetting {
            provider: Some("ollama".into()),
            model_id: None,
            ..Default::default()
        };
        assert_eq!(other.model_id(), OLLAMA_DEFAULT_MODEL);
    }

    #[test]
    fn e5_models_get_task_prefixes_only() {
        assert_eq!(
            prefix_for("multilingual-e5-small", TextKind::Query, "注意力"),
            "query: 注意力"
        );
        assert_eq!(
            prefix_for("multilingual-e5-small", TextKind::Passage, "注意力"),
            "passage: 注意力"
        );
        assert_eq!(
            prefix_for(OLLAMA_DEFAULT_MODEL, TextKind::Query, "注意力"),
            "注意力"
        );
        assert_eq!(
            prefix_for("nomic-embed-text:v1.5", TextKind::Query, "x"),
            "x"
        );
        assert_eq!(prefix_for("e5-base", TextKind::Passage, "x"), "passage: x");
    }

    #[test]
    fn normalize_produces_unit_vectors() {
        let vector = normalize(vec![3.0, 4.0]);
        assert!((vector[0] - 0.6).abs() < 1e-6);
        assert!((vector[1] - 0.8).abs() < 1e-6);
        assert_eq!(normalize(vec![0.0, 0.0]), vec![0.0, 0.0]);
    }
}

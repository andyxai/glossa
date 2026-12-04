use crate::AppState;
use ort::session::Session;
use ort::value::Tensor;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokenizers::tokenizer::{PaddingParams, Tokenizer, TruncationParams};

/**
 * 本地检索重排：cross-encoder 逐条给「问题 × 片段」打相关性分。
 *
 * 模型只在用户显式同意后下载；文件齐全即视为启用，缺失或推理失败时
 * 调用方退回 RRF 顺序，不阻塞检索。模型与向量模型放在不同目录，互不干扰。
 */
pub const RERANK_MODEL_ID: &str = "bge-reranker-base";
pub const RERANK_CONSENT_VERSION: u32 = 1;

const MAX_TOKENS: usize = 512;
const PAD_TOKEN_ID: u32 = 1;
const MAX_DOCUMENTS: usize = 64;
const BATCH_SIZE: usize = 8;

struct ModelFile {
    name: &'static str,
    url: &'static str,
    /// 官方源不可达时的镜像；内容 hash 相同，仍走 sha256 校验。
    mirror: &'static str,
    sha256: &'static str,
    bytes: u64,
}

// 文件名/地址/hash/大小取自 Hugging Face Xenova/bge-reranker-base 的 LFS 元数据。
const MODEL_FILES: [ModelFile; 2] = [
    ModelFile {
        name: "model_quantized.onnx",
        url:
            "https://huggingface.co/Xenova/bge-reranker-base/resolve/main/onnx/model_quantized.onnx",
        mirror:
            "https://hf-mirror.com/Xenova/bge-reranker-base/resolve/main/onnx/model_quantized.onnx",
        sha256: "dd98f3e67837d23210a6b7550c08cced4f61845b940ac45be3565840a10f3244",
        bytes: 279_301_077,
    },
    ModelFile {
        name: "tokenizer.json",
        url: "https://huggingface.co/Xenova/bge-reranker-base/resolve/main/tokenizer.json",
        mirror: "https://hf-mirror.com/Xenova/bge-reranker-base/resolve/main/tokenizer.json",
        sha256: "48564c5c7d3fa64d85d95e65414a542385f88b0f128fd8d4163fd7a57f2be05c",
        bytes: 17_098_079,
    },
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RerankStatus {
    pub model_id: String,
    pub installed: bool,
    pub installed_bytes: u64,
    pub total_bytes: u64,
    pub downloading: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RerankProgress {
    phase: String,
    model_id: String,
    file: Option<String>,
    done_bytes: u64,
    total_bytes: u64,
}

pub struct RerankState {
    reranker: Mutex<Option<Reranker>>,
    downloading: AtomicBool,
    cancel: AtomicBool,
}

impl Default for RerankState {
    fn default() -> Self {
        Self::new()
    }
}

impl RerankState {
    pub fn new() -> Self {
        Self {
            reranker: Mutex::new(None),
            downloading: AtomicBool::new(false),
            cancel: AtomicBool::new(false),
        }
    }

    fn take_reranker(&self) {
        if let Ok(mut guard) = self.reranker.lock() {
            *guard = None;
        }
    }
}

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
    data_dir.join("rerank-bge-base")
}

fn installed_bytes(dir: &Path) -> u64 {
    MODEL_FILES
        .iter()
        .filter_map(|file| fs::metadata(dir.join(file.name)).ok())
        .filter(|metadata| metadata.is_file())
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

fn progress(app: &AppHandle, phase: &str, file: Option<&str>, done_bytes: u64) {
    let _ = app.emit(
        "rerank-progress",
        RerankProgress {
            phase: phase.to_string(),
            model_id: RERANK_MODEL_ID.to_string(),
            file: file.map(str::to_string),
            done_bytes,
            total_bytes: total_bytes(),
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
            progress(app, "download", Some(file.name), completed + written);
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
    progress(app, "download", Some(file.name), completed + written);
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
    progress(app, "download-done", None, completed);
    Ok(())
}

/// 单条 logits → 相关性概率：单输出模型取 sigmoid，双类模型取正类 softmax。
fn score_from_logits(row: &[f32]) -> f32 {
    match row.len() {
        0 => 0.0,
        1 => 1.0 / (1.0 + (-row[0]).exp()),
        _ => {
            let max = row.iter().copied().fold(f32::NEG_INFINITY, f32::max);
            let exp0 = (row[0] - max).exp();
            let exp1 = (row[1] - max).exp();
            if exp0 + exp1 == 0.0 {
                0.0
            } else {
                exp1 / (exp0 + exp1)
            }
        }
    }
}

struct Reranker {
    tokenizer: Tokenizer,
    session: Session,
    has_type_ids: bool,
}

impl Reranker {
    fn load(dir: &Path) -> Result<Self, String> {
        let mut tokenizer = Tokenizer::from_file(dir.join("tokenizer.json"))
            .map_err(|error| format!("加载重排分词器失败：{error}"))?;
        tokenizer
            .with_truncation(Some(TruncationParams {
                max_length: MAX_TOKENS,
                ..Default::default()
            }))
            .map_err(|error| format!("配置重排分词器截断失败：{error}"))?;
        tokenizer.with_padding(Some(PaddingParams {
            pad_id: PAD_TOKEN_ID,
            pad_token: "<pad>".to_string(),
            ..Default::default()
        }));

        let threads = std::thread::available_parallelism()
            .map(|value| value.get())
            .unwrap_or(2)
            .clamp(1, 4);
        let session = Session::builder(crate::embedding::environment()?)
            .map_err(|error| format!("初始化 ONNX Runtime 失败：{error}"))?
            .with_intra_threads(threads)
            .map_err(|error| format!("配置推理线程失败：{error}"))?
            .commit_from_file(dir.join("model_quantized.onnx"))
            .map_err(|error| format!("加载重排模型失败：{error}"))?;
        let has_type_ids = session
            .inputs()
            .iter()
            .any(|input| input.name() == "token_type_ids");

        Ok(Self {
            tokenizer,
            session,
            has_type_ids,
        })
    }

    fn score(&mut self, query: &str, documents: &[String]) -> Result<Vec<f32>, String> {
        let mut scores = Vec::with_capacity(documents.len());
        for chunk in documents.chunks(BATCH_SIZE) {
            scores.extend(self.score_batch(query, chunk)?);
        }
        Ok(scores)
    }

    fn score_batch(&mut self, query: &str, documents: &[String]) -> Result<Vec<f32>, String> {
        if documents.is_empty() {
            return Ok(Vec::new());
        }
        let pairs = documents
            .iter()
            .map(|document| (query, document.as_str()))
            .collect::<Vec<(&str, &str)>>();
        let encodings = self
            .tokenizer
            .encode_batch(pairs, true)
            .map_err(|error| format!("重排文本分词失败：{error}"))?;
        let batch = encodings.len();
        let seq_len = encodings
            .iter()
            .map(|encoding| encoding.get_ids().len())
            .max()
            .unwrap_or(0);
        if seq_len == 0 {
            return Ok(vec![0.0; batch]);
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
        let outputs = if self.has_type_ids {
            let token_type_ids = Tensor::from_array((shape, types))
                .map_err(|error| format!("构造输入张量失败：{error}"))?;
            self.session
                .run(ort::inputs![
                    "input_ids" => input_ids,
                    "attention_mask" => attention_mask,
                    "token_type_ids" => token_type_ids,
                ])
                .map_err(|error| format!("重排推理失败：{error}"))?
        } else {
            self.session
                .run(ort::inputs![
                    "input_ids" => input_ids,
                    "attention_mask" => attention_mask,
                ])
                .map_err(|error| format!("重排推理失败：{error}"))?
        };

        let (dims, data) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|error| format!("读取重排结果失败：{error}"))?;
        if dims.len() != 2 {
            return Err(format!("重排输出维度异常：{dims:?}"));
        }
        let width = *dims.last().unwrap_or(&1) as usize;
        if width == 0 || data.len() < batch * width {
            return Err(format!("重排输出维度异常：{dims:?}"));
        }
        Ok((0..batch)
            .map(|row| score_from_logits(&data[row * width..(row + 1) * width]))
            .collect())
    }
}

fn build_status(state: &RerankState, data_dir: &Path) -> RerankStatus {
    let dir = model_dir(data_dir);
    RerankStatus {
        model_id: RERANK_MODEL_ID.to_string(),
        installed: files_present(&dir),
        installed_bytes: installed_bytes(&dir),
        total_bytes: total_bytes(),
        downloading: state.downloading.load(Ordering::SeqCst),
    }
}

#[tauri::command]
pub async fn rerank_status(
    app_state: tauri::State<'_, AppState>,
    state: tauri::State<'_, Arc<RerankState>>,
) -> Result<RerankStatus, String> {
    let data_dir = app_state.data_dir.clone();
    let state = state.inner().clone();
    Ok(build_status(&state, &data_dir))
}

#[tauri::command]
pub async fn rerank_download(
    app: AppHandle,
    app_state: tauri::State<'_, AppState>,
    state: tauri::State<'_, Arc<RerankState>>,
    consent: u32,
) -> Result<RerankStatus, String> {
    if consent < RERANK_CONSENT_VERSION {
        return Err("请先阅读并同意模型下载说明".to_string());
    }
    let data_dir = app_state.data_dir.clone();
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = BusyGuard::start(&state.downloading, &state.cancel, "重排模型下载")?;
        download_model(&app, &model_dir(&data_dir), &state.cancel)?;
        state.take_reranker();
        Ok(build_status(&state, &data_dir))
    })
    .await
    .map_err(|error| format!("下载任务失败：{error}"))?
}

#[tauri::command]
pub fn rerank_cancel(state: tauri::State<'_, Arc<RerankState>>) -> bool {
    if state.downloading.load(Ordering::SeqCst) {
        state.cancel.store(true, Ordering::SeqCst);
        return true;
    }
    false
}

#[tauri::command]
pub async fn rerank_delete(
    app_state: tauri::State<'_, AppState>,
    state: tauri::State<'_, Arc<RerankState>>,
) -> Result<RerankStatus, String> {
    if state.downloading.load(Ordering::SeqCst) {
        return Err("请先取消正在进行的下载".to_string());
    }
    let data_dir = app_state.data_dir.clone();
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = model_dir(&data_dir);
        if dir.exists() {
            fs::remove_dir_all(&dir).map_err(|error| format!("删除模型文件失败：{error}"))?;
        }
        state.take_reranker();
        Ok(build_status(&state, &data_dir))
    })
    .await
    .map_err(|error| format!("删除任务失败：{error}"))?
}

/**
 * 给候选片段打相关性分。模型未安装、加载失败或推理异常都返回 None，
 * 调用方据此退回 RRF 顺序；重排永远不是检索成功的前提。
 */
#[tauri::command]
pub async fn rerank_scores(
    app_state: tauri::State<'_, AppState>,
    state: tauri::State<'_, Arc<RerankState>>,
    text: String,
    documents: Vec<String>,
) -> Result<Option<Vec<f32>>, String> {
    let query = text.trim().to_string();
    if query.is_empty() || documents.is_empty() {
        return Ok(Some(Vec::new()));
    }
    let dir = model_dir(&app_state.data_dir);
    if !files_present(&dir) {
        return Ok(None);
    }
    let documents = documents
        .into_iter()
        .take(MAX_DOCUMENTS)
        .collect::<Vec<_>>();
    let state = state.inner().clone();
    let expected = documents.len();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = match state.reranker.lock() {
            Ok(guard) => guard,
            Err(_) => return Ok(None),
        };
        if guard.is_none() {
            *guard = Reranker::load(&dir).ok();
        }
        let Some(reranker) = guard.as_mut() else {
            return Ok(None);
        };
        match reranker.score(&query, &documents) {
            Ok(scores) if scores.len() == expected => Ok(Some(scores)),
            _ => Ok(None),
        }
    })
    .await
    .map_err(|error| format!("重排任务失败：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_file_sizes_match_total() {
        assert_eq!(total_bytes(), 279_301_077 + 17_098_079);
    }

    #[test]
    fn single_logit_uses_sigmoid() {
        assert!((score_from_logits(&[0.0]) - 0.5).abs() < 1e-6);
        assert!(score_from_logits(&[4.0]) > 0.98);
        assert!(score_from_logits(&[-4.0]) < 0.02);
    }

    #[test]
    fn two_class_logits_use_relevance_class() {
        assert!((score_from_logits(&[0.0, 0.0]) - 0.5).abs() < 1e-6);
        assert!(score_from_logits(&[-2.0, 2.0]) > 0.98);
        assert!(score_from_logits(&[2.0, -2.0]) < 0.02);
    }

    #[test]
    fn empty_logits_score_zero() {
        assert_eq!(score_from_logits(&[]), 0.0);
    }

    /**
     * 真实权重冒烟：GLOSSA_RERANK_MODEL_DIR 指向含 model_quantized.onnx 与
     * tokenizer.json 的目录。默认忽略，因为模型不随仓分发。
     */
    #[test]
    #[ignore = "需要真实模型文件：GLOSSA_RERANK_MODEL_DIR 指向模型目录"]
    fn real_model_ranks_relevant_document_first() {
        let Ok(dir) = std::env::var("GLOSSA_RERANK_MODEL_DIR") else {
            return;
        };
        let mut reranker = Reranker::load(std::path::Path::new(&dir)).expect("加载重排模型失败");
        let documents = vec![
            "The weather is nice today.".to_string(),
            "LangGraph persists checkpoints in SQLite, so a chat can resume after a restart."
                .to_string(),
            "Curry rice is a popular Japanese dish.".to_string(),
        ];
        let scores = reranker
            .score(
                "How does LangGraph resume a chat after a restart?",
                &documents,
            )
            .expect("推理失败");
        assert_eq!(scores.len(), 3);
        assert!(
            scores[1] > scores[0] && scores[1] > scores[2],
            "相关片段应得分最高：{scores:?}"
        );

        // 交互路径最多 60 个候选，顺便量一次真实批量耗时。
        let batch = vec!["用于测量重排耗时的段落内容。".to_string(); 60];
        let started = std::time::Instant::now();
        let _ = reranker.score("测量重排延迟", &batch).expect("推理失败");
        println!("60 条候选重排耗时 {:?}", started.elapsed());
    }
}

use serde::Serialize;

/**
 * 本地推理的 Rust 侧入口。模型安装与 ONNX 运行时在 S1 落地；
 * 当前只暴露状态命令，默认构建不包含本模块。
 */
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InferStatus {
    pub backend: String,
    pub ready: bool,
}

#[tauri::command]
pub fn infer_status() -> InferStatus {
    InferStatus {
        backend: "unavailable".to_string(),
        ready: false,
    }
}

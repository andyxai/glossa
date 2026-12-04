import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { isDesktopShell } from './api.ts'

/**
 * 语义检索有两个来源：
 * - onnx：进程内 ONNX Runtime 跑 multilingual-e5-small，离线可用，首次需下载模型；
 * - ollama：复用本机 Ollama 已安装的 embedding 模型，能力档位由用户自己拉取。
 * 常量需与 packages/infer、Rust embedding.rs 保持一致。
 */
export type EmbeddingProvider = 'onnx' | 'ollama'

export const ONNX_EMBEDDING_MODEL_ID = 'multilingual-e5-small'
export const ONNX_EMBEDDING_MODEL_VERSION = 'multilingual-e5-small@1.0.0'
export const OLLAMA_EMBEDDING_MODEL = 'embeddinggemma-2:270m-nvfp4-text'
export const EMBEDDING_CONSENT_VERSION = 1

export interface OllamaEmbeddingModel {
  name: string
  size: number
}

export interface EmbeddingStatus {
  provider: EmbeddingProvider
  enabled: boolean
  consent: number
  consentVersion: number
  modelId: string
  version: string
  dim: number
  modelVersion: string
  installed: boolean
  installedBytes: number
  totalBytes: number
  downloading: boolean
  indexing: boolean
  ollamaRunning: boolean
  ollamaModels: OllamaEmbeddingModel[]
}

export type EmbeddingPhase =
  'download' | 'download-done' | 'index' | 'index-done' | 'index-cancelled'

export interface EmbeddingProgress {
  phase: EmbeddingPhase
  modelId: string
  file?: string | null
  doneBytes: number
  totalBytes: number
  doneChunks: number
  totalChunks: number
}

export const loadEmbeddingStatus = async (): Promise<EmbeddingStatus | null> => {
  if (!isDesktopShell()) return null
  try {
    return await invoke<EmbeddingStatus>('embedding_status')
  } catch {
    return null
  }
}

/** 切换来源或模型会作废旧向量，调用方应提示用户重新索引。 */
export const setEmbeddingProvider = async (
  provider: EmbeddingProvider,
  model?: string,
): Promise<EmbeddingStatus> =>
  invoke<EmbeddingStatus>('embedding_set_provider', { provider, model: model ?? null })

export const downloadEmbeddingModel = async (
  consent = EMBEDDING_CONSENT_VERSION,
): Promise<EmbeddingStatus> => invoke<EmbeddingStatus>('embedding_download', { consent })

export const cancelEmbeddingJob = async (): Promise<boolean> => {
  if (!isDesktopShell()) return false
  return invoke<boolean>('embedding_cancel')
}

export const setEmbeddingEnabled = async (
  enabled: boolean,
  consent = EMBEDDING_CONSENT_VERSION,
): Promise<EmbeddingStatus> =>
  invoke<EmbeddingStatus>('embedding_set_enabled', { enabled, consent })

/** 只删除 ONNX 模型文件并清空向量；Ollama 模型归 Ollama 管理，这里不碰。 */
export const deleteEmbeddingModel = async (): Promise<EmbeddingStatus> =>
  invoke<EmbeddingStatus>('embedding_delete')

/** bookId 为空表示整个书库。 */
export const indexEmbeddingBook = async (bookId?: string | null): Promise<number> => {
  if (!isDesktopShell()) return 0
  return invoke<number>('embedding_index_book', { bookId: bookId ?? null })
}

/**
 * 查询向量是可选增强：未启用、未安装或推理失败时一律返回 undefined，
 * 检索链路继续走关键词，不向用户抛错。
 */
export const embeddingQueryVector = async (text: string): Promise<number[] | undefined> => {
  if (!isDesktopShell()) return undefined
  const query = text.trim()
  if (!query) return undefined
  try {
    const vector = await invoke<number[] | null>('embedding_query_vector', { text: query })
    return Array.isArray(vector) && vector.length > 0 ? vector : undefined
  } catch {
    return undefined
  }
}

export const onEmbeddingProgress = async (
  handler: (progress: EmbeddingProgress) => void,
): Promise<UnlistenFn> => {
  if (!isDesktopShell()) return () => {}
  return listen<EmbeddingProgress>('embedding-progress', (event) => handler(event.payload))
}

export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  const mb = bytes / (1024 * 1024)
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`
}

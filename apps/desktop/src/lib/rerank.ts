import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { isDesktopShell } from './api.ts'

/**
 * 本地重排：cross-encoder 给「问题 × 片段」逐条打分，把 RRF 候选再精排。
 * 模型只在用户显式同意后下载；缺失或推理失败时检索自动退回 RRF 顺序。
 */
export const RERANK_MODEL_ID = 'bge-reranker-base'
export const RERANK_CONSENT_VERSION = 1

export interface RerankStatus {
  modelId: string
  installed: boolean
  installedBytes: number
  totalBytes: number
  downloading: boolean
}

export type RerankPhase = 'download' | 'download-done'

export interface RerankProgress {
  phase: RerankPhase
  modelId: string
  file?: string | null
  doneBytes: number
  totalBytes: number
}

export const loadRerankStatus = async (): Promise<RerankStatus | null> => {
  if (!isDesktopShell()) return null
  try {
    return await invoke<RerankStatus>('rerank_status')
  } catch {
    return null
  }
}

export const downloadRerankModel = async (
  consent = RERANK_CONSENT_VERSION,
): Promise<RerankStatus> => invoke<RerankStatus>('rerank_download', { consent })

export const cancelRerankDownload = async (): Promise<boolean> => {
  if (!isDesktopShell()) return false
  return invoke<boolean>('rerank_cancel')
}

export const deleteRerankModel = async (): Promise<RerankStatus> =>
  invoke<RerankStatus>('rerank_delete')

/**
 * 重排分数是可选增强：未下载、模型加载失败或推理异常一律返回 undefined，
 * 检索链路继续用 RRF 顺序，不向用户抛错。
 */
export const rerankScores = async (
  text: string,
  documents: string[],
): Promise<number[] | undefined> => {
  if (!isDesktopShell()) return undefined
  const query = text.trim()
  if (!query || documents.length === 0) return undefined
  try {
    const scores = await invoke<number[] | null>('rerank_scores', { text: query, documents })
    return Array.isArray(scores) && scores.length === documents.length ? scores : undefined
  } catch {
    return undefined
  }
}

export const onRerankProgress = async (
  handler: (progress: RerankProgress) => void,
): Promise<UnlistenFn> => {
  if (!isDesktopShell()) return () => {}
  return listen<RerankProgress>('rerank-progress', (event) => handler(event.payload))
}

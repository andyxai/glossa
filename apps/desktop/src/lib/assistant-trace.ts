import { invoke } from '@tauri-apps/api/core'
import { isDesktopShell } from './api.ts'

// 助手过程数据客户端：命令由 src-tauri assistant_trace.rs 提供、lib.rs 注册。
// 只读白名单元数据，不含正文；导出 JSONL 供 tools/evolve 做效果分析。

export interface AssistantRun {
  id: string
  traceId: string
  sessionId?: string | null
  scope?: string | null
  mode?: string | null
  provider?: string | null
  model?: string | null
  promptVersion: string
  appVersion: string
  status: 'running' | 'completed' | 'aborted' | 'failed' | 'interrupted'
  finishReason?: string | null
  stepCount: number
  modelCalls: number
  toolCalls: number
  inputTokens: number
  outputTokens: number
  costCny: number
  contextChars: number
  needsRecall: number
  recallAttempts: number
  recallFinalPassages: number
  recallFinalWindow?: string | null
  citationCount: number
  recallMs: number
  recallChars: number
  durationMs?: number | null
  errorMessage?: string | null
  startedAt: number
  endedAt?: number | null
  lastEventAt: number
}

export interface AssistantRunEvent {
  runId: string
  seq: number
  ts: number
  eventType: string
  spanId?: string | null
  parentSpanId?: string | null
  payloadJson: string
  payloadBytes: number
}

export interface AssistantFeedback {
  id: string
  runId: string
  messageId?: string | null
  rating: 'up' | 'down'
  reason?: string | null
  note?: string | null
  createdAt: number
}

export interface AssistantRunDetail {
  run: AssistantRun
  events: AssistantRunEvent[]
  feedback: AssistantFeedback[]
}

export const listAssistantRuns = async (
  status?: AssistantRun['status'],
  limit = 100,
  cursor?: number,
): Promise<AssistantRun[]> => {
  if (!isDesktopShell()) return []
  return invoke<AssistantRun[]>('assistant_trace_list', {
    status: status ?? null,
    limit,
    cursor: cursor ?? null,
  })
}

export const getAssistantRun = async (runId: string): Promise<AssistantRunDetail | null> => {
  if (!isDesktopShell()) return null
  return invoke<AssistantRunDetail | null>('assistant_trace_get', { runId })
}

export const addAssistantFeedback = async (
  feedback: Omit<AssistantFeedback, 'createdAt'> & { createdAt?: number },
): Promise<void> => {
  if (!isDesktopShell()) return
  await invoke('assistant_trace_feedback', {
    feedback: { ...feedback, createdAt: feedback.createdAt ?? Date.now() },
  })
}

export const exportAssistantTrace = async (
  status?: AssistantRun['status'],
  limit = 1000,
): Promise<string> => {
  if (!isDesktopShell()) return ''
  return invoke<string>('assistant_trace_export', { status: status ?? null, limit })
}

export const clearAssistantTrace = async (beforeMs: number): Promise<number> => {
  if (!isDesktopShell()) return 0
  return invoke<number>('assistant_trace_clear', { beforeMs })
}

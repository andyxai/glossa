import { invoke } from '@tauri-apps/api/core'
import { isDesktopShell } from './api.ts'

export interface RuntimeTrace {
  id: string
  kind: 'ai' | 'plugin' | 'retrieval' | 'eval'
  runId?: string | null
  pluginId?: string | null
  providerId?: string | null
  slot?: string | null
  method?: string | null
  task?: string | null
  model?: string | null
  status: 'ok' | 'error'
  durationMs?: number | null
  inputTokens?: number | null
  outputTokens?: number | null
  error?: string | null
  createdAt: number
  /** 账本 id 与观测归属：编译调用带章、阶段、段号，插件与检索为空。 */
  usageId?: string | null
  chapterId?: string | null
  stage?: string | null
  segment?: number | null
}

export interface EvalRun {
  id: string
  suite: string
  caseId: string
  query: string
  metricsJson: string
  createdAt: number
}

export const recordRuntimeTrace = async (
  entry: Omit<RuntimeTrace, 'createdAt'> & { createdAt?: number },
): Promise<void> => {
  if (!isDesktopShell()) return
  await invoke('runtime_trace_record', {
    entry: { ...entry, createdAt: entry.createdAt ?? Date.now() },
  })
}

export const listRuntimeTraces = async (
  kind?: RuntimeTrace['kind'],
  limit = 100,
): Promise<RuntimeTrace[]> => {
  if (!isDesktopShell()) return []
  return invoke<RuntimeTrace[]>('runtime_trace_list', { kind: kind ?? null, limit })
}

export const clearRuntimeTraces = async (kind?: RuntimeTrace['kind']): Promise<number> => {
  if (!isDesktopShell()) return 0
  return invoke<number>('runtime_trace_clear', { kind: kind ?? null })
}

export const recordEvalRun = async (
  run: Omit<EvalRun, 'createdAt'> & { createdAt?: number },
): Promise<void> => {
  if (!isDesktopShell()) return
  await invoke('eval_run_record', { run: { ...run, createdAt: run.createdAt ?? Date.now() } })
}

export const listEvalRuns = async (suite?: string, limit = 100): Promise<EvalRun[]> => {
  if (!isDesktopShell()) return []
  return invoke<EvalRun[]>('eval_run_list', { suite: suite ?? null, limit })
}

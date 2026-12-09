import {
  type AiProviderConfig,
  type AiProviderKind,
  type AiPreset,
  type AiPresetId,
  type BudgetLimits,
  type LedgerTask,
  AI_PRESETS,
  AI_PRESET_IDS,
  evaluateBudget,
} from '@glossa/assistant'
import { type CompileDepth } from '@glossa/knowledge'
import { isLocalAiBaseUrl } from '../../lib/ai-policy'
import { platformProfile } from '../../lib/platform-profile.ts'
import { isRecord } from '../shared/value.ts'
import { loadGlobalSetting, saveSetting } from '../../lib/settings'
import { isDesktop } from '../../lib/api'
import { invoke } from '@tauri-apps/api/core'
import { translate } from '../../lib/i18n/catalog.ts'
import cliNames from '../../../ai-cli-providers.json' with { type: 'json' }

// ---------------------------------------------------------------------------
// AI 设置与门面
// ---------------------------------------------------------------------------

export type {
  AiProviderConfig,
  AiProviderKind,
  AiPreset,
  AiPresetId,
  BudgetLimits,
  CompileDepth,
  LedgerTask,
}

export { AI_PRESETS, AI_PRESET_IDS }

export interface AiProviderEntry extends AiProviderConfig {
  modelFast?: string
  modelStrong?: string
}

export type AiProvidersSetting = Record<string, AiProviderEntry>

export const AI_SOURCE_TASKS = ['qa', 'translate', 'summary'] as const
export const AI_SOURCES_CHANGED = 'glossa:ai-sources-changed'
export type AiSourceTask = (typeof AI_SOURCE_TASKS)[number]
export const CLI_NAMES = cliNames
export const AI_CLIS = Object.keys(CLI_NAMES) as (keyof typeof CLI_NAMES)[]
export type AiCli = keyof typeof CLI_NAMES
export type AiSourceId = `provider:${string}` | `cli:${AiCli}`

export interface AiAssistantSetting {
  /** 缺省时取 providers 中按 id 排序的第一个。 */
  providerId?: string
  model?: string
  maxSteps: number
  sources?: Partial<Record<AiSourceTask, AiSourceId>>
  cliPaths?: Partial<Record<AiCli, string>>
  localOnly?: boolean
}

export type AiBudgetSetting = BudgetLimits

export interface AiSettings {
  providers: AiProvidersSetting
  assistant: AiAssistantSetting
  budget: AiBudgetSetting
}

export const AI_PROVIDER_KINDS: AiProviderKind[] = ['openai', 'anthropic', 'gemini']
export const AI_PROVIDER_LIMIT = 16

export const AI_BUDGET_DEFAULT: AiBudgetSetting = { dailyCalls: 1000 }

export const AI_ASSISTANT_DEFAULT: AiAssistantSetting = { maxSteps: 8 }

export const COMPILE_DEPTH_DEFAULT: CompileDepth = 'standard'

const numberIn = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback

const PROVIDER_ID = /^[A-Za-z0-9._-]{1,64}$/

export function normalizeAiSource(raw: unknown): AiSourceId | undefined {
  if (typeof raw === 'string' && raw.startsWith('cli:') && Object.hasOwn(CLI_NAMES, raw.slice(4))) {
    return raw as AiSourceId
  }
  if (typeof raw === 'string' && raw.startsWith('provider:') && PROVIDER_ID.test(raw.slice(9))) {
    return raw as AiSourceId
  }
}

export const providerAllowedOnPlatform = (provider: AiProviderEntry): boolean =>
  platformProfile().aiSources.includes(isLocalAiBaseUrl(provider.baseUrl) ? 'local' : 'online')

export function sourceAllowedOnPlatform(
  source: AiSourceId | null | undefined,
  settings: AiSettings,
): boolean {
  if (!source) return true
  if (source.startsWith('cli:')) return platformProfile().aiSources.includes('cli')
  const provider = settings.providers[source.slice(9)]
  return !provider || providerAllowedOnPlatform(provider)
}

export function normalizeAiProviders(raw: unknown): AiProvidersSetting {
  if (!isRecord(raw)) return {}
  const result: AiProvidersSetting = {}
  for (const [id, value] of Object.entries(raw).slice(0, AI_PROVIDER_LIMIT)) {
    if (!PROVIDER_ID.test(id) || !isRecord(value)) continue
    // 预设决定传输类型；未选预设时才用显式 kind。
    const preset = AI_PRESET_IDS.includes(value.preset as AiPresetId)
      ? (value.preset as AiPresetId)
      : undefined
    const kind = preset ? AI_PRESETS[preset].kind : value.kind
    if (!AI_PROVIDER_KINDS.includes(kind as AiProviderKind)) continue
    const model = typeof value.model === 'string' ? value.model.trim() : ''
    if (!model || model.length > 128) continue
    const configuredUrl = typeof value.baseUrl === 'string' ? value.baseUrl.trim() : ''
    const baseUrl =
      configuredUrl || (preset && AI_PRESETS[preset].local ? AI_PRESETS[preset].baseUrl : '')
    if (baseUrl && !/^https:\/\//.test(baseUrl) && !isLocalAiBaseUrl(baseUrl)) {
      continue
    }
    const text = (value: unknown): string | undefined => {
      const trimmed = typeof value === 'string' ? value.trim() : ''
      return trimmed && trimmed.length <= 128 ? trimmed : undefined
    }
    result[id] = {
      id,
      kind: kind as AiProviderKind,
      ...(preset ? { preset } : {}),
      model,
      baseUrl: baseUrl || undefined,
      noKey: value.noKey === true,
      modelFast: text(value.modelFast),
      modelStrong: text(value.modelStrong),
      maxOutputTokens:
        typeof value.maxOutputTokens === 'number'
          ? Math.floor(numberIn(value.maxOutputTokens, 16, 32000, 2048))
          : undefined,
      temperature:
        typeof value.temperature === 'number' ? numberIn(value.temperature, 0, 2, 0.3) : undefined,
    }
  }
  return result
}

export function normalizeAiBudget(raw: unknown): AiBudgetSetting {
  const record = isRecord(raw) ? raw : {}
  return {
    dailyCalls: Math.floor(numberIn(record.dailyCalls, 0, 100_000, AI_BUDGET_DEFAULT.dailyCalls)),
  }
}

export function normalizeAiAssistant(raw: unknown): AiAssistantSetting {
  const record = isRecord(raw) ? raw : {}
  const providerId =
    typeof record.providerId === 'string' && PROVIDER_ID.test(record.providerId.trim())
      ? record.providerId.trim()
      : undefined
  const model =
    typeof record.model === 'string' &&
    record.model.trim() !== '' &&
    record.model.trim().length <= 128
      ? record.model.trim()
      : undefined
  const sources: NonNullable<AiAssistantSetting['sources']> = {}
  if (isRecord(record.sources)) {
    for (const task of AI_SOURCE_TASKS) {
      const source = normalizeAiSource(record.sources[task])
      if (source) sources[task] = source
    }
  }
  const cliPaths: NonNullable<AiAssistantSetting['cliPaths']> = {}
  if (isRecord(record.cliPaths)) {
    for (const cli of AI_CLIS) {
      const path = record.cliPaths[cli]
      if (typeof path === 'string' && path.length > 0 && path.length <= 4096) cliPaths[cli] = path
    }
  }
  return {
    providerId,
    model,
    maxSteps: Math.floor(numberIn(record.maxSteps, 1, 32, AI_ASSISTANT_DEFAULT.maxSteps)),
    ...(Object.keys(sources).length ? { sources } : {}),
    ...(Object.keys(cliPaths).length ? { cliPaths } : {}),
    ...(record.localOnly === true ? { localOnly: true } : {}),
  }
}

export function normalizeCompileDepth(raw: unknown): CompileDepth {
  return raw === 'quick' || raw === 'deep' ? raw : COMPILE_DEPTH_DEFAULT
}

export async function loadAiSettings(): Promise<AiSettings> {
  const [providers, budget, assistant] = await Promise.all([
    loadGlobalSetting('ai.providers'),
    loadGlobalSetting('ai.budget'),
    loadGlobalSetting('ai.assistant'),
  ])
  return {
    providers: normalizeAiProviders(providers),
    budget: normalizeAiBudget(budget),
    assistant: normalizeAiAssistant(assistant),
  }
}

export async function saveAiProviders(providers: AiProvidersSetting): Promise<void> {
  await saveSetting('ai.providers', 'global', providers)
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AI_SOURCES_CHANGED))
}

export async function saveAiBudget(budget: AiBudgetSetting): Promise<void> {
  await saveSetting('ai.budget', 'global', budget)
}

export async function saveAiAssistant(assistant: AiAssistantSetting): Promise<void> {
  await saveSetting('ai.assistant', 'global', assistant)
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AI_SOURCES_CHANGED))
}

export async function loadCompileDepth(): Promise<CompileDepth> {
  return normalizeCompileDepth(await loadGlobalSetting('compile.depth'))
}

export async function saveCompileDepth(depth: CompileDepth): Promise<void> {
  await saveSetting('compile.depth', 'global', depth)
}

/** 编译运行时开关：M2 出口前默认旧流水线，可切到 LangGraph 编译图。 */
export async function loadCompileRuntime(): Promise<'legacy' | 'graph'> {
  return (await loadGlobalSetting('compile.runtime')) === 'graph' ? 'graph' : 'legacy'
}

export async function saveCompileRuntime(runtime: 'legacy' | 'graph'): Promise<void> {
  await saveSetting('compile.runtime', 'global', runtime)
}

export interface AiStatus {
  enabled: boolean
  providers: string[]
  offline: boolean
}

export const getAiStatus = async (): Promise<AiStatus> => {
  if (!isDesktop()) return { enabled: false, providers: [], offline: true }
  return invoke<AiStatus>('ai_status')
}

export const setAiKey = async (providerId: string, key: string): Promise<void> => {
  await invoke('ai_key_set', { provider: providerId, key })
}

export const deleteAiKey = async (providerId: string): Promise<boolean> =>
  invoke<boolean>('ai_key_delete', { provider: providerId })

export const hasAiKey = async (providerId: string): Promise<boolean> => {
  if (!isDesktop()) return false
  try {
    return await invoke<boolean>('ai_key_has', { provider: providerId })
  } catch {
    return false
  }
}

export type AiGateCode =
  'not_desktop' | 'offline' | 'not_configured' | 'missing_key' | 'daily_limit' | 'local_only'

export interface AiGateResult {
  allowed: boolean
  code?: AiGateCode
  message?: string
  warning?: boolean
  providerId?: string
  provider?: AiProviderEntry
}

export const GATE_MESSAGES: Record<AiGateCode, string> = {
  not_desktop: 'AI 能力需要在桌面应用中使用',
  offline: '当前处于离线状态，联网后再试',
  not_configured: '尚未配置 AI 服务',
  missing_key: '未设置 API Key；本地模型可在服务商里勾选「无需 Key」',
  daily_limit: '今日模型调用次数已达上限，可在设置 → AI 服务中调高或设为不限',
  local_only: '当前只允许本地模型，请在「AI 与模型」中选择本地来源',
}

/** 闸门提示最终显示给用户，取值时按当前界面语言翻译。 */
export const gateMessage = (code: AiGateCode): string =>
  translate(
    code === 'missing_key' && !platformProfile().aiSources.includes('local')
      ? '未设置 API Key'
      : GATE_MESSAGES[code],
  )

interface LedgerUsage {
  spentTodayCny: number
  spentMonthCny: number
  requestsToday: number
  requestsMonth: number
}

const NO_USAGE: LedgerUsage = {
  spentTodayCny: 0,
  spentMonthCny: 0,
  requestsToday: 0,
  requestsMonth: 0,
}

export async function loadAiUsage(): Promise<LedgerUsage> {
  if (!isDesktop()) return NO_USAGE
  try {
    return await invoke<LedgerUsage>('ai_ledger_usage', { nowMs: Date.now() })
  } catch {
    return NO_USAGE
  }
}

export function pickAiProvider(
  settings: AiSettings,
): { id: string; provider: AiProviderEntry } | null {
  const preferred = settings.assistant.providerId
  const allowed = (id: string) =>
    settings.providers[id] &&
    providerAllowedOnPlatform(settings.providers[id]) &&
    (!settings.assistant.localOnly || isLocalAiBaseUrl(settings.providers[id].baseUrl))
  if (preferred && allowed(preferred)) {
    return { id: preferred, provider: settings.providers[preferred] }
  }
  const id = Object.keys(settings.providers).sort().find(allowed)
  return id ? { id, provider: settings.providers[id] } : null
}

/**
 * 调用前的统一闸门：离线、未配置、缺 Key、当日调用次数任一不过就不发请求。
 * 断网只返回原因，不排队、不重放。
 */
export async function checkAiGate(
  settings?: AiSettings,
  providerId?: string,
): Promise<AiGateResult> {
  if (!isDesktop()) {
    return { allowed: false, code: 'not_desktop', message: gateMessage('not_desktop') }
  }
  const resolvedSettings = settings ?? (await loadAiSettings())
  const explicit = providerId ? resolvedSettings.providers[providerId] : undefined
  const resolved = providerId
    ? explicit && { id: providerId, provider: explicit }
    : pickAiProvider(resolvedSettings)
  if (!resolved || !providerAllowedOnPlatform(resolved.provider)) {
    return {
      allowed: false,
      code: 'not_configured',
      message: gateMessage('not_configured'),
    }
  }
  if (resolvedSettings.assistant.localOnly && !isLocalAiBaseUrl(resolved.provider.baseUrl)) {
    return { allowed: false, code: 'local_only', message: gateMessage('local_only') }
  }
  // 本地模型走 localhost，系统断网时仍然可用
  if (
    typeof navigator !== 'undefined' &&
    navigator.onLine === false &&
    !isLocalAiBaseUrl(resolved.provider.baseUrl)
  ) {
    return {
      allowed: false,
      code: 'offline',
      message: gateMessage('offline'),
    }
  }
  if (!resolved.provider.noKey && !(await hasAiKey(resolved.id))) {
    return {
      allowed: false,
      code: 'missing_key',
      message: gateMessage('missing_key'),
      providerId: resolved.id,
      provider: resolved.provider,
    }
  }
  // 本地模型不占云端调用配额。
  const budget = isLocalAiBaseUrl(resolved.provider.baseUrl)
    ? { dailyCalls: 0 }
    : resolvedSettings.budget
  const usage = await loadAiUsage()
  const decision = evaluateBudget({ callsToday: usage.requestsToday }, budget)
  if (!decision.allowed) {
    const code = (decision.code ?? 'daily_limit') as AiGateCode
    return {
      allowed: false,
      code,
      message: gateMessage(code),
      providerId: resolved.id,
      provider: resolved.provider,
    }
  }
  return {
    allowed: true,
    warning: decision.warning,
    providerId: resolved.id,
    provider: resolved.provider,
  }
}

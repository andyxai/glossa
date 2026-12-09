import { invoke } from '@tauri-apps/api/core'
import { isDesktopShell } from '../../lib/api'
import { translate } from '../../lib/i18n/catalog.ts'
import { loadGlobalSetting, saveSetting } from '../../lib/settings'
import { loadAiSettings, normalizeAiProviders } from './settings.ts'

export const OLLAMA_BASE_URL = 'http://127.0.0.1:11434'
export const OLLAMA_PROVIDER_ID = 'ollama-local'

export interface SystemResources {
  platform: string
  arch: string
  totalMemoryBytes: number
  freeDiskBytes: number
  homeDir: string
}

export interface OllamaInstallInfo {
  platform: string
  command: string
  requiresAdmin: boolean
}

export interface InstalledModel {
  name: string
  size: number
  parameterSize?: string
  family?: string
  capabilities: string[]
}

export interface OllamaStatus {
  running: boolean
  version?: string
  models: InstalledModel[]
}

export interface PullProgress {
  status: string
  completed?: number
  total?: number
}

export async function loadSystemResources(): Promise<SystemResources | null> {
  if (!isDesktopShell()) return null
  return invoke<SystemResources>('system_resources')
}

export async function loadOllamaInstallInfo(): Promise<OllamaInstallInfo | null> {
  if (!isDesktopShell()) return null
  return invoke<OllamaInstallInfo>('ollama_install_info')
}

export async function installOllama(): Promise<string> {
  if (!isDesktopShell()) throw new Error(translate('只能在桌面端安装 Ollama'))
  return invoke<string>('ollama_install')
}

export async function startOllama(): Promise<void> {
  if (!isDesktopShell()) throw new Error(translate('只能在桌面端启动 Ollama'))
  await invoke('ollama_start')
}

/** 安装脚本返回后，服务可能还在启动；给一段时间轮询，避免让用户手动重试。 */
export async function waitForOllama(timeoutMs = 20_000): Promise<OllamaStatus> {
  const started = Date.now()
  let status = await detectOllama()
  while (!status.running && Date.now() - started < timeoutMs) {
    await new Promise((resolve) => window.setTimeout(resolve, 1_000))
    status = await detectOllama()
  }
  return status
}

const withTimeout = (external: AbortSignal | undefined, timeoutMs: number) => {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  external?.addEventListener('abort', onAbort, { once: true })
  return {
    signal: controller.signal,
    done: () => {
      window.clearTimeout(timer)
      external?.removeEventListener('abort', onAbort)
    },
  }
}

export async function detectOllama(signal?: AbortSignal): Promise<OllamaStatus> {
  // 移动端没有本机 Ollama，也不允许把 AI 请求发到 127.0.0.1。
  if (!isDesktopShell()) return { running: false, models: [] }
  const versionRequest = withTimeout(signal, 2_000)
  try {
    const response = await fetch(`${OLLAMA_BASE_URL}/api/version`, {
      signal: versionRequest.signal,
    })
    if (!response.ok) return { running: false, models: [] }
    const version = (await response.json()) as { version?: unknown }
    const tagsRequest = withTimeout(signal, 5_000)
    try {
      const tags = await fetch(`${OLLAMA_BASE_URL}/api/tags`, { signal: tagsRequest.signal })
      if (!tags.ok) return { running: true, version: String(version.version ?? ''), models: [] }
      const payload = (await tags.json()) as { models?: unknown }
      const models = Array.isArray(payload.models)
        ? payload.models.flatMap((item): InstalledModel[] => {
            if (!item || typeof item !== 'object') return []
            const record = item as Record<string, unknown>
            if (typeof record.name !== 'string' || !record.name) return []
            const details =
              record.details && typeof record.details === 'object'
                ? (record.details as Record<string, unknown>)
                : {}
            return [
              {
                name: record.name,
                size: typeof record.size === 'number' ? record.size : 0,
                parameterSize:
                  typeof details.parameter_size === 'string' ? details.parameter_size : undefined,
                family: typeof details.family === 'string' ? details.family : undefined,
                capabilities: Array.isArray(record.capabilities)
                  ? record.capabilities.filter((item): item is string => typeof item === 'string')
                  : [],
              },
            ]
          })
        : []
      return {
        running: true,
        version: typeof version.version === 'string' ? version.version : undefined,
        models,
      }
    } finally {
      tagsRequest.done()
    }
  } catch {
    return { running: false, models: [] }
  } finally {
    versionRequest.done()
  }
}

/** 订阅 /api/pull 的 NDJSON 进度；只有显式取消才会中止，下载不设总时限。 */
export async function pullOllamaModel(
  model: string,
  options: { signal?: AbortSignal; onProgress?: (progress: PullProgress) => void } = {},
): Promise<void> {
  const response = await fetch(`${OLLAMA_BASE_URL}/api/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, stream: true }),
    signal: options.signal,
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(
      detail.slice(0, 300) || translate('下载失败（HTTP {status}）', { status: response.status }),
    )
  }
  if (!response.body) throw new Error(translate('下载接口没有返回进度流'))

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let lastStatus = ''

  const handleLine = (line: string) => {
    const text = line.trim()
    if (!text) return
    let payload: Record<string, unknown>
    try {
      payload = JSON.parse(text) as Record<string, unknown>
    } catch {
      return
    }
    if (typeof payload.error === 'string' && payload.error) {
      throw new Error(payload.error)
    }
    const status = typeof payload.status === 'string' ? payload.status : lastStatus
    lastStatus = status
    options.onProgress?.({
      status,
      completed: typeof payload.completed === 'number' ? payload.completed : undefined,
      total: typeof payload.total === 'number' ? payload.total : undefined,
    })
  }

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) handleLine(line)
  }
  buffer += decoder.decode()
  if (buffer.trim()) handleLine(buffer)
}

/** 应用启动时的静默检查：本地服务没起来就按用户偏好拉起，失败不打扰。 */
export async function ensureOllamaRunning(): Promise<OllamaStatus> {
  const status = await detectOllama()
  if (status.running) return status
  try {
    await startOllama()
  } catch {
    return status
  }
  return waitForOllama(15_000)
}

/** 把本地 Ollama 写成默认 provider；多个模型时调用方传入要作为默认的那个。 */
export async function saveOllamaProvider(model: string): Promise<void> {
  const [rawProviders, settings, local] = await Promise.all([
    loadGlobalSetting('ai.providers'),
    loadAiSettings(),
    loadLocalAiSettings(),
  ])
  const providers = normalizeAiProviders(rawProviders)
  providers[OLLAMA_PROVIDER_ID] = {
    id: OLLAMA_PROVIDER_ID,
    kind: 'openai',
    model,
    baseUrl: `${OLLAMA_BASE_URL}/v1`,
    noKey: true,
  }
  await saveSetting('ai.providers', 'global', providers)
  await saveSetting('ai.assistant', 'global', {
    ...settings.assistant,
    providerId: OLLAMA_PROVIDER_ID,
    model,
  })
  await saveSetting('ai.local', 'global', { ...local, model })
}

export interface LocalAiSettings {
  autoStart: boolean
  model?: string
}

/** 没写过偏好时默认随应用自动拉起，已手动关闭的保持关闭。 */
export async function loadLocalAiSettings(): Promise<LocalAiSettings> {
  const raw = await loadGlobalSetting('ai.local')
  if (!raw || typeof raw !== 'object') return { autoStart: true }
  const record = raw as Record<string, unknown>
  return {
    autoStart: typeof record.autoStart === 'boolean' ? record.autoStart : true,
    model: typeof record.model === 'string' && record.model ? record.model : undefined,
  }
}

export async function saveLocalAiSettings(settings: LocalAiSettings): Promise<void> {
  await saveSetting('ai.local', 'global', {
    autoStart: settings.autoStart,
    ...(settings.model ? { model: settings.model } : {}),
  })
}

export type OllamaSetupStage = 'checking' | 'starting' | 'installing' | 'downloading' | 'enabling'

export interface OllamaSetupOptions {
  model: string
  signal?: AbortSignal
  onStage?: (stage: OllamaSetupStage) => void
  onProgress?: (progress: PullProgress) => void
}

export interface OllamaSetupResult {
  version?: string
  installed: boolean
  downloaded: boolean
}

export async function prepareOllamaRuntime(
  signal?: AbortSignal,
  onStage?: (stage: OllamaSetupStage) => void,
): Promise<{ status: OllamaStatus; installed: boolean }> {
  onStage?.('checking')
  let status = await detectOllama(signal)
  signal?.throwIfAborted()
  if (status.running) return { status, installed: false }

  onStage?.('starting')
  try {
    await startOllama()
    status = await waitForOllama(20_000)
  } catch {
    status = { running: false, models: [] }
  }
  signal?.throwIfAborted()
  if (status.running) return { status, installed: false }

  onStage?.('installing')
  await installOllama()
  signal?.throwIfAborted()
  onStage?.('starting')
  await startOllama()
  status = await waitForOllama(30_000)
  if (!status.running) {
    throw new Error(translate('Ollama 已安装但服务没有启动，请重试或重启应用。'))
  }
  return { status, installed: true }
}

/**
 * 一键把本机模型跑起来：检测 → 缺服务就先拉起、拉不起来再装 → 拉模型 → 写成默认 provider。
 * 每一步都幂等，重复点击不会重复安装或下载。
 */
export async function runOllamaSetup(options: OllamaSetupOptions): Promise<OllamaSetupResult> {
  const { model, signal } = options
  const stage = (next: OllamaSetupStage) => options.onStage?.(next)
  const ensureAlive = () => {
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError')
  }

  const { status, installed } = await prepareOllamaRuntime(signal, stage)

  let downloaded = false
  if (!status.models.some((item) => item.name === model)) {
    stage('downloading')
    await pullOllamaModel(model, { signal, onProgress: options.onProgress })
    downloaded = true
  }
  ensureAlive()

  stage('enabling')
  await saveOllamaProvider(model)
  return { version: status.version, installed, downloaded }
}

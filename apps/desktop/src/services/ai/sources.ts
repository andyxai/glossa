import { invoke } from '@tauri-apps/api/core'
import { isDesktopShell } from '../../lib/api'
import { isLocalAiBaseUrl } from '../../lib/ai-policy'
import { platformProfile } from '../../lib/platform-profile.ts'
import { translate } from '../../lib/i18n/catalog.ts'
import { createAiGateway } from './gateway.ts'
import {
  CLI_NAMES,
  checkAiGate,
  gateMessage,
  loadAiSettings,
  providerAllowedOnPlatform,
  sourceAllowedOnPlatform,
  type AiCli,
  type AiSettings,
  type AiSourceId,
  type AiSourceTask,
} from './settings.ts'

export interface CliInstallation {
  cli: AiCli
  path: string
  version: string | null
}

export interface AiSourceOption {
  id: AiSourceId
  kind: 'local' | 'online' | 'cli'
  label: string
  disabled?: boolean
}

let discovery: { expires: number; result: Promise<CliInstallation[]> } | undefined

export function detectAiCli(refresh = false): Promise<CliInstallation[]> {
  if (!isDesktopShell() || !platformProfile().aiSources.includes('cli')) return Promise.resolve([])
  if (!refresh && discovery && discovery.expires > Date.now()) return discovery.result
  const result = invoke<CliInstallation[]>('ai_cli_detect').catch((error: unknown) => {
    if (discovery?.result === result) discovery = undefined
    throw error
  })
  discovery = { expires: Date.now() + 30_000, result }
  return result
}

export function sourceOptions(settings: AiSettings, cli: CliInstallation[]): AiSourceOption[] {
  const providers = Object.values(settings.providers)
    .filter(providerAllowedOnPlatform)
    .map((provider): AiSourceOption => {
      const local = isLocalAiBaseUrl(provider.baseUrl)
      return {
        id: `provider:${provider.id}`,
        kind: local ? 'local' : 'online',
        label: `${provider.id} · ${provider.model}`,
        disabled: !local && settings.assistant.localOnly,
      }
    })
  return [
    ...providers,
    ...cli
      .filter((item) => sourceAllowedOnPlatform(`cli:${item.cli}`, settings))
      .map((installation): AiSourceOption => ({
        id: `cli:${installation.cli}`,
        kind: 'cli',
        label: CLI_NAMES[installation.cli],
        disabled: !installation.version || settings.assistant.localOnly,
      })),
  ]
}

export function sourceDestination(source: AiSourceId): string {
  return source.startsWith('cli:') ? CLI_NAMES[source.slice(4) as AiCli] : source.slice(9)
}

export function sourceIsLocal(source: AiSourceId, settings: AiSettings): boolean {
  return (
    source.startsWith('provider:') && isLocalAiBaseUrl(settings.providers[source.slice(9)]?.baseUrl)
  )
}

export function sourceIdentity(source: AiSourceId, settings: AiSettings): string {
  return source.startsWith('cli:')
    ? JSON.stringify([source, settings.assistant.cliPaths?.[source.slice(4) as AiCli]])
    : JSON.stringify(settings.providers[source.slice(9)] ?? null)
}

const cliErrors: Record<string, string> = {
  CLI_NOT_FOUND: '未检测到所选 CLI，请在「AI 与模型」中重新检测。',
  CLI_BUSY: 'CLI 正在处理其他请求，请稍后重试。',
  CLI_TIMEOUT: 'CLI 请求超时，请检查网络和命令行登录状态。',
  CLI_RUN_FAILED: 'CLI 请求失败，请在终端确认已登录且版本支持非交互调用。',
  CLI_OUTPUT_LIMIT: 'CLI 返回的内容过长，请缩小资料范围。',
  CLI_LOCAL_ONLY: '当前只允许本地模型，请在「AI 与模型」中选择本地来源',
}

async function runCli(
  cli: AiCli,
  instruction: string,
  material: string,
  signal: AbortSignal,
): Promise<string> {
  const runId = crypto.randomUUID()
  signal.throwIfAborted()
  const cancel = () => void invoke('ai_cli_cancel', { runId }).catch(() => undefined)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const result = await invoke<string>('ai_cli_run', { runId, cli, instruction, material })
    signal.throwIfAborted()
    return result
  } catch (error) {
    signal.throwIfAborted()
    const code = error instanceof Error ? error.message : String(error)
    throw new Error(translate(cliErrors[code] ?? 'CLI 未返回可用结果，请检查命令行配置。'))
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export async function generateWithSource(input: {
  source: AiSourceId
  task: AiSourceTask
  instruction: string
  material: string
  signal: AbortSignal
  authorizedIdentity?: string
  onDelta?(text: string): void
}): Promise<string> {
  const { source, instruction, material, signal, onDelta } = input
  const settings = await loadAiSettings()
  signal.throwIfAborted()
  if (
    !platformProfile().aiTasks.includes(input.task) ||
    !sourceAllowedOnPlatform(source, settings)
  ) {
    throw new Error(gateMessage('not_configured'))
  }
  if (
    input.authorizedIdentity !== undefined &&
    input.authorizedIdentity !== sourceIdentity(source, settings)
  ) {
    throw new Error(translate('来源配置已变化，请重新预览发送'))
  }
  if (source.startsWith('cli:')) {
    if (settings.assistant.localOnly) throw new Error(gateMessage('local_only'))
    if (typeof navigator !== 'undefined' && navigator.onLine === false)
      throw new Error(gateMessage('offline'))
    const result = await runCli(source.slice(4) as AiCli, instruction, material, signal)
    onDelta?.(result)
    return result
  }
  const providerId = source.slice(9)
  const gate = await checkAiGate(settings, providerId)
  if (!gate.allowed || !gate.provider)
    throw new Error(gate.message ?? gateMessage('not_configured'))
  const task = input.task === 'translate' ? 'translate' : 'qa'
  const runId = crypto.randomUUID()
  const gateway = createAiGateway(providerId, gate.provider, { task, runId })
  let result = ''
  for await (const chunk of gateway.stream({
    messages: [
      { role: 'system', content: instruction },
      { role: 'user', content: material },
    ],
    tools: [],
    task,
    runId,
    signal,
  })) {
    if (chunk.type !== 'text') continue
    result += chunk.text
    onDelta?.(chunk.text)
  }
  if (!result.trim()) throw new Error(translate('模型未返回可用结果'))
  return result.trim()
}

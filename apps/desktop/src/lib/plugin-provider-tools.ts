import { registry, type SlotId } from '@glossa/core'
import type { LookupResponse } from './types'
import type { LookupProvider } from './lookup-results'
import type { PluginProviderTools, ProviderToolCall } from './plugin-tool-executors'

/**
 * 宿主侧执行插件 `provider` 声明能力的适配层。
 *
 * 能力实现已经在槽位注册表里（内置或第三方桥接代理），这里只负责：
 * 取出启用中的提供方、把助手入参收敛成槽位方法入参、把结果压缩后再回给模型。
 */

const SUPPORTED_SLOTS: ReadonlySet<SlotId> = new Set(['action.lookup'])
const MAX_RESULTS = 8
const MAX_BODY = 600

const abortError = (): Error => Object.assign(new Error('已取消'), { name: 'AbortError' })

const withDeadline = async <T>(
  run: () => Promise<T>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<T> => {
  if (signal.aborted) throw abortError()
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('查词超时')), Math.max(1000, timeoutMs))
        onAbort = () => reject(abortError())
        signal.addEventListener('abort', onAbort, { once: true })
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

const termOf = (input: Record<string, unknown>): string => {
  const term = typeof input.term === 'string' ? input.term.trim() : ''
  if (!term) throw new Error('查词工具需要 term 参数')
  return term.slice(0, 200)
}

/** 回给模型的结果只留词条要点：完整结果留给界面槽位，避免撑爆上下文。 */
const compactLookup = (response: LookupResponse): unknown => ({
  term: response.term,
  missing: response.missing,
  results: response.results.slice(0, MAX_RESULTS).map((result) => ({
    headword: result.headword,
    body: result.body.slice(0, MAX_BODY),
    source: result.source,
    dictName: result.dictName,
  })),
})

export const supportsProviderTool = (slot: SlotId): boolean => SUPPORTED_SLOTS.has(slot)

export const callRegisteredProviderTool = async (call: ProviderToolCall): Promise<unknown> => {
  if (!supportsProviderTool(call.slot)) {
    throw new Error(`槽位 ${call.slot} 尚未接入助手执行入口`)
  }
  const provider = registry
    .listEnabled<LookupProvider>(call.slot)
    .find((entry) => entry.id === call.providerId)?.value
  if (!provider) throw new Error('对应插件功能已关闭')
  const response = await withDeadline(
    () => provider.lookup(termOf(call.input)),
    call.timeoutMs,
    call.signal,
  )
  return compactLookup(response)
}

export const registeredProviderTools: PluginProviderTools = {
  supports: supportsProviderTool,
  available: (slot, providerId) =>
    registry.listEnabled(slot).some((entry) => entry.id === providerId),
  call: callRegisteredProviderTool,
}

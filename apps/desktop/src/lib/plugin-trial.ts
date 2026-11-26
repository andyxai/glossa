import type { CatalogPlugin, SlotId } from '@glossa/core'
import type { ManifestTool } from '@glossa/plugin-api'
import { userPluginCatalog } from './plugin-catalog.ts'
import { pluginToolTimeoutOf } from './plugin-tool-executors.ts'
import { providerMethodsFor } from './plugin-provider-adapters.ts'

/**
 * 能力试运行：把一次调用真正送到插件，路由与助手执行器保持一致。
 *
 * 路由查询只读取已加载的目录，执行宿主在真正试运行时再加载。
 * buildTrialInput 可以在 node:test 里独立运行。
 */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 用 Schema 声明的类型生成一个能直接编辑的入参骨架。 */
const skeletonOf = (schema: unknown): unknown => {
  const type = isRecord(schema) ? schema.type : undefined
  switch (type) {
    case 'string':
      return ''
    case 'number':
    case 'integer':
      return 0
    case 'boolean':
      return false
    case 'array':
      return []
    case 'object':
      return {}
    default:
      return null
  }
}

/**
 * 只按 `required` 放键，避免试运行默认带上可选参数；
 * 类型无法识别时给 `null`，让用户自己填。
 */
export const buildTrialInput = (schema: unknown): Record<string, unknown> => {
  if (!isRecord(schema) || !isRecord(schema.properties)) return {}
  const required = Array.isArray(schema.required)
    ? schema.required.filter((key): key is string => typeof key === 'string')
    : []
  const input: Record<string, unknown> = {}
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(schema.properties, key)) continue
    input[key] = skeletonOf(schema.properties[key])
  }
  return input
}

export type PluginTrialRoute =
  | { kind: 'provider'; slot: SlotId; providerId: string; method: string }
  | { kind: 'tool'; toolId: string }

const manifestToolOf = (
  plugin: CatalogPlugin | undefined,
  toolId: string,
): ManifestTool | undefined => {
  const tools = plugin?.manifest.contributes?.tools
  if (!Array.isArray(tools)) return undefined
  return tools.find((tool) => isRecord(tool) && tool.id === toolId) as ManifestTool | undefined
}

const trialToolOf = (pluginId: string, toolId: string): ManifestTool | undefined =>
  manifestToolOf(
    userPluginCatalog().find((plugin) => plugin.id === pluginId),
    toolId,
  )

/** provider 声明的能力按槽位方法执行；没有适配方法时视为不可试运行。 */
export const trialRouteOf = (pluginId: string, toolId: string): PluginTrialRoute | null => {
  const tool = trialToolOf(pluginId, toolId)
  if (!tool) return null
  if (!tool.provider) return { kind: 'tool', toolId: tool.id }
  const method = providerMethodsFor(tool.provider.slot)?.[0]
  if (!method) return null
  return {
    kind: 'provider',
    slot: tool.provider.slot,
    providerId: tool.provider.id,
    method,
  }
}

export interface PluginTrialCall {
  pluginId: string
  toolId: string
  input: Record<string, unknown>
}

export type PluginTrialResult =
  { ok: true; data: unknown; ms: number } | { ok: false; error: string; ms: number }

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * 试运行不写审计、不弹审批：它等同用户手动触发一次能力。
 * 失败保留入参由界面负责，这里只把异常收敛成可展示的文案。
 */
export const runPluginTrial = async ({
  pluginId,
  toolId,
  input,
}: PluginTrialCall): Promise<PluginTrialResult> => {
  const started = Date.now()
  const tool = trialToolOf(pluginId, toolId)
  const route = trialRouteOf(pluginId, toolId)
  if (!tool || !route) {
    return {
      ok: false,
      error: '该能力没有可用的执行入口',
      ms: Date.now() - started,
    }
  }
  const timeoutMs = pluginToolTimeoutOf(tool)
  try {
    const host = await import('./plugin-tool-host')
    const data =
      route.kind === 'provider'
        ? await host.callPluginProvider({
            pluginId,
            slot: route.slot,
            providerId: route.providerId,
            method: route.method,
            input,
            timeoutMs,
          })
        : await host.callPluginTool({
            pluginId,
            toolId: route.toolId,
            input,
            timeoutMs,
            signal: new AbortController().signal,
          })
    return { ok: true, data, ms: Date.now() - started }
  } catch (error) {
    return { ok: false, error: messageOf(error), ms: Date.now() - started }
  }
}

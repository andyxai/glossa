import type { ToolExecutor } from '@glossa/assistant'
import type { CatalogPlugin } from '@glossa/core'
import type { CapabilityCost, ManifestTool, SlotId } from '@glossa/plugin-api'
import { pluginToolModelName, pluginToolNameSuffix } from './plugin-tool-names.ts'

export { pluginToolModelName } from './plugin-tool-names.ts'

/**
 * 把插件声明的能力变成助手的工具执行器。
 *
 * 只有「已启用 + iframe 执行面 + exposure=assistant」的工具会被注册：
 * 普通能力经 iframe 执行桥调用插件；`provider` 声明的能力由宿主
 * 通过已注册的提供方执行（同一份能力既供界面槽位，也供助手调用）。
 */

export interface PluginToolCall {
  pluginId: string
  toolId: string
  input: Record<string, unknown>
  timeoutMs: number
  signal: AbortSignal
}

export type PluginToolCaller = (call: PluginToolCall) => Promise<unknown>

/** 宿主侧执行 `provider` 声明能力所需的上下文。 */
export interface ProviderToolCall {
  slot: SlotId
  providerId: string
  input: Record<string, unknown>
  timeoutMs: number
  signal: AbortSignal
}

export interface PluginProviderTools {
  /** 宿主是否已为这个槽位接好助手执行入口。 */
  supports(slot: SlotId): boolean
  /** 提供方当前是否启用；缺省视为可用。 */
  available?(slot: SlotId, providerId: string): boolean
  call(call: ProviderToolCall): Promise<unknown>
}

export interface PluginToolSet {
  executors: ToolExecutor[]
  /** 已注册执行器的声明 id（点分隔），与 executors 一一对应。 */
  declaredIds: string[]
}

export interface BuildPluginToolOptions {
  plugins: CatalogPlugin[]
  call: PluginToolCaller
  /** 没有审批入口时只注册只读能力。缺省 true。 */
  allowWrite?: boolean
  /** 已占用的模型函数名，避免与内置工具重名。 */
  reservedNames?: Iterable<string>
  /** 不传时 `provider` 声明的能力保持「宿主尚未接入执行入口」。 */
  providerTools?: PluginProviderTools
}

const COST_TIMEOUT_MS: Record<CapabilityCost, number> = {
  instant: 10_000,
  fast: 30_000,
  slow: 120_000,
}
const MODEL_NAME_LIMIT = 64

const permissionOf = (tool: ManifestTool): 'read' | 'write' =>
  tool.sideEffects && tool.sideEffects !== 'none' ? 'write' : 'read'

const timeoutOf = (tool: ManifestTool): number => COST_TIMEOUT_MS[tool.cost ?? 'fast']

/** 试运行与助手走同一份耗时档位；缺省按 fast。 */
export const pluginToolTimeoutOf = (tool: ManifestTool): number => timeoutOf(tool)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const buildPluginToolExecutors = (options: BuildPluginToolOptions): PluginToolSet => {
  const allowWrite = options.allowWrite ?? true
  const used = new Set(options.reservedNames ?? [])
  const seenToolIds = new Set<string>()
  const executors: ToolExecutor[] = []
  const declaredIds: string[] = []
  const plugins = [...options.plugins].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  )

  const uniqueName = (toolId: string): string => {
    const base = pluginToolModelName(toolId)
    if (!used.has(base)) return base
    for (let index = 2; index < 100; index += 1) {
      const candidate = `${base.slice(0, MODEL_NAME_LIMIT - 4)}_${index}`
      if (!used.has(candidate)) return candidate
    }
    return `${base.slice(0, MODEL_NAME_LIMIT - 8)}_${pluginToolNameSuffix(`${toolId}#`)}`
  }

  for (const plugin of plugins) {
    if (!plugin.active || plugin.manifest.execution !== 'iframe') continue
    const tools = plugin.manifest.contributes?.tools
    if (!Array.isArray(tools)) continue
    for (const tool of tools) {
      if (!isRecord(tool) || typeof tool.id !== 'string') continue
      const declared = tool as unknown as ManifestTool
      if (seenToolIds.has(declared.id)) continue
      if (declared.exposure !== 'assistant') continue
      const providerTools = declared.provider === undefined ? undefined : options.providerTools
      if (
        declared.provider !== undefined &&
        (!providerTools?.supports(declared.provider.slot) ||
          providerTools.available?.(declared.provider.slot, declared.provider.id) === false)
      ) {
        continue
      }
      const permission = permissionOf(declared)
      if (permission === 'write' && !allowWrite) continue
      seenToolIds.add(declared.id)
      const name = uniqueName(declared.id)
      used.add(name)
      const timeoutMs = timeoutOf(declared)
      executors.push({
        name,
        description: `${declared.displayName}：${declared.description}`,
        permission,
        timeoutMs,
        ...(isRecord(declared.inputSchema) ? { parameters: declared.inputSchema } : {}),
        execute: async (args, { signal }) => {
          if (signal.aborted) {
            throw Object.assign(new Error('已取消'), { name: 'AbortError' })
          }
          if (declared.provider !== undefined) {
            return providerTools!.call({
              slot: declared.provider.slot,
              providerId: declared.provider.id,
              input: args,
              timeoutMs,
              signal,
            })
          }
          return options.call({
            pluginId: plugin.id,
            toolId: declared.id,
            input: args,
            timeoutMs,
            signal,
          })
        },
      })
      declaredIds.push(declared.id)
    }
  }

  return { executors, declaredIds }
}

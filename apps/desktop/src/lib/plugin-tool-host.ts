import type { CatalogPlugin, SlotId } from '@glossa/core'
import type { ManifestUiContribution } from '@glossa/plugin-api'
import { createFrameHost, type FrameHost } from './plugin-frame'
import { pluginAssetUrl } from './plugin-install'
import type { PluginToolCall } from './plugin-tool-executors'
import { userPluginCatalog } from './plugin-catalog'

/**
 * 无界面宿主：为没有打开面板的插件按需创建一个隐藏 iframe，
 * 复用同一套 `glossa.frame/v1` 握手、存储、工具与 provider 派发。
 *
 * 执行期间界面不可见，所以这里不做 resize 与主题跟随；
 * 失败后丢弃宿主，下一次调用重建。
 */

const READY_TIMEOUT_MS = 15_000

interface HostSlot {
  version: string
  frame: HTMLIFrameElement
  host: FrameHost
  ready: Promise<void>
}

const slots = new Map<string, HostSlot>()

const disposeSlot = (pluginId: string): void => {
  const slot = slots.get(pluginId)
  if (!slot) return
  slots.delete(pluginId)
  slot.host.dispose()
  slot.frame.remove()
}

/** 单个插件被重新加载时只释放它自己的隐藏宿主。 */
export const disposePluginToolHost = (pluginId: string): void => {
  disposeSlot(pluginId)
}

/** 插件被卸载或重新加载时释放隐藏宿主。 */
export const disposePluginToolHosts = (): void => {
  for (const pluginId of [...slots.keys()]) disposeSlot(pluginId)
}

const createSlot = (plugin: CatalogPlugin): HostSlot => {
  const frame = document.createElement('iframe')
  frame.title = `${plugin.name} 能力宿主`
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.setAttribute('aria-hidden', 'true')
  frame.tabIndex = -1
  frame.style.position = 'fixed'
  frame.style.width = '1px'
  frame.style.height = '1px'
  frame.style.border = '0'
  frame.style.opacity = '0'
  frame.style.pointerEvents = 'none'
  frame.src = pluginAssetUrl(plugin.id, plugin.version, plugin.manifest.ui?.entry ?? '')

  let settle: { resolve(): void; reject(error: Error): void } | null = null
  const ready = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject }
  })
  let timer: number | null = null
  const finish = (error?: Error): void => {
    if (!settle) return
    if (timer !== null) {
      window.clearTimeout(timer)
      timer = null
    }
    const current = settle
    settle = null
    if (error) current.reject(error)
    else current.resolve()
  }

  const host = createFrameHost({
    frame,
    pluginId: plugin.id,
    manifest: plugin.manifest,
    onResize: () => undefined,
    onFatal: (message) => {
      finish(new Error(message))
      if (frame.isConnected) disposeSlot(plugin.id)
    },
    onLog: (level, message) => {
      if (level === 'error') console.error('[plugin]', message)
      else if (level === 'warn') console.warn('[plugin]', message)
    },
    onReady: () => finish(),
  })

  document.body.appendChild(frame)
  timer = window.setTimeout(() => {
    finish(new Error(`${plugin.name} 未能启动`))
    disposeSlot(plugin.id)
  }, READY_TIMEOUT_MS)

  return { version: plugin.version, frame, host, ready }
}

/** 界面入口优先取 `ui.entry`，缺省回落到第一个 frame 贡献的入口。 */
const frameEntryOf = (plugin: CatalogPlugin): string | undefined => {
  const direct = plugin.manifest.ui?.entry
  if (direct) return direct
  const contributions = plugin.manifest.contributes?.ui
  if (!Array.isArray(contributions)) return undefined
  for (const item of contributions as ManifestUiContribution[]) {
    if (item?.mount === 'frame' && item.entry) return item.entry
  }
  return undefined
}

const ensureHost = async (plugin: CatalogPlugin): Promise<FrameHost> => {
  if (typeof document === 'undefined') throw new Error('插件能力只支持桌面端运行')
  const entry = frameEntryOf(plugin)
  if (!entry) throw new Error(`${plugin.name} 没有可加载的界面入口`)
  let slot = slots.get(plugin.id)
  if (slot && slot.version !== plugin.version) {
    disposeSlot(plugin.id)
    slot = undefined
  }
  if (!slot) {
    slot = createSlot(plugin)
    slots.set(plugin.id, slot)
  }
  try {
    await slot.ready
  } catch (error) {
    disposeSlot(plugin.id)
    throw error
  }
  return slot.host
}

export const callPluginTool = async (call: PluginToolCall): Promise<unknown> => {
  const plugin = userPluginCatalog().find((entry) => entry.id === call.pluginId)
  if (!plugin) throw new Error(`插件未加载：${call.pluginId}`)
  if (!plugin.active) throw new Error(`插件未启用：${plugin.name}`)
  const host = await ensureHost(plugin)
  const result = await host.callTool(call.toolId, call.input, call.timeoutMs)
  if (!result.ok) throw new Error(result.error?.message ?? '插件能力执行失败')
  return result.data
}

export interface PluginProviderCall {
  pluginId: string
  slot: SlotId
  providerId: string
  method: string
  input: unknown
  timeoutMs: number
}

export const callPluginProvider = async (call: PluginProviderCall): Promise<unknown> => {
  const plugin = userPluginCatalog().find((entry) => entry.id === call.pluginId)
  if (!plugin) throw new Error(`插件未加载：${call.pluginId}`)
  if (!plugin.active) throw new Error(`插件未启用：${plugin.name}`)
  const host = await ensureHost(plugin)
  const result = await host.callProvider(
    call.slot,
    call.providerId,
    call.method,
    call.input,
    call.timeoutMs,
  )
  if (!result.ok) throw new Error(result.error?.message ?? '插件能力执行失败')
  return result.data
}

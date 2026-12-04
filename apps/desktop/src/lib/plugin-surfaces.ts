import type { SurfaceAdapter } from '@glossa/core'
import type { PluginManifest } from '@glossa/plugin-api'
import { pluginUiName, pluginUiText } from './plugin-localization.ts'
import { buildBridgedProvider } from './plugin-provider-bridge.ts'

/** `mount: frame` 的 UI 贡献；由 PluginFrame 在槽位渲染时创建 iframe。 */
export interface FrameUiContribution {
  kind: 'frame'
  pluginId: string
  version: string
  entry: string
  title: string
  titleMessageId?: string
  manifest: PluginManifest
}

/**
 * iframe 执行面：provider 值经桥接表代理，UI 值只登记入口，
 * 真正的帧在挂载或调用时按需创建。
 */
export const frameUiTitle = (frame: FrameUiContribution): string =>
  pluginUiText(frame.manifest, frame.titleMessageId ?? 'plugin.name', frame.title)

export const IFRAME_SURFACE: SurfaceAdapter = {
  provider({ plugin, provide, call }) {
    return buildBridgedProvider({
      pluginId: plugin.id,
      get pluginName() {
        return pluginUiName(plugin.manifest, plugin.manifest.name)
      },
      manifest: plugin.manifest,
      provide,
      call,
    })
  },
  ui({ plugin, contribution, entry }) {
    const isModule = plugin.manifest.contributes?.modules?.some(
      (module) =>
        module.id === contribution.id &&
        (module.uiSlot ?? 'learning.workbench') === contribution.slot,
    )
    const value: FrameUiContribution = {
      kind: 'frame',
      pluginId: plugin.id,
      version: plugin.version,
      entry,
      title: contribution.title ?? plugin.manifest.name,
      titleMessageId:
        contribution.title === undefined
          ? undefined
          : `${isModule ? 'modules' : 'ui'}.${contribution.id}.title`,
      manifest: plugin.manifest,
    }
    return value
  },
}

/** data 执行面不执行代码，只登记非 UI 贡献项。 */
export const DATA_SURFACE: SurfaceAdapter = {}

/** worker 执行面：provider 经同一桥接表代理，调用下沉到 worker 宿主；不开放 UI。 */
export const WORKER_SURFACE: SurfaceAdapter = {
  provider({ plugin, provide, call }) {
    return buildBridgedProvider({
      pluginId: plugin.id,
      get pluginName() {
        return pluginUiName(plugin.manifest, plugin.manifest.name)
      },
      manifest: plugin.manifest,
      provide,
      call,
    })
  },
}

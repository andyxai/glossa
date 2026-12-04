import type { ManifestProvide, PluginManifest } from '@glossa/plugin-api'
import { pluginUiText } from './plugin-localization.ts'
import { providerAdapterFor, type BridgedCall } from './plugin-provider-adapters.ts'
import { recordRuntimeTrace } from './runtime-trace.ts'

/**
 * 把 iframe 插件声明的能力代理成宿主侧 provider 值。
 *
 * 跨帧只能传 JSON，所以只有登记在适配器表里的槽位可桥接；
 * 插件返回值穿过信任边界，由各槽位适配器按字段白名单收敛后再交给内核。
 */

export interface BridgedProviderOptions {
  pluginId: string
  pluginName: string
  manifest?: PluginManifest
  provide: ManifestProvide
  call(call: BridgedCall): Promise<unknown>
}

/** 未在适配器表登记的槽位返回 undefined，由调用方跳过注册。 */
export const buildBridgedProvider = (options: BridgedProviderOptions): unknown | undefined => {
  const adapter = providerAdapterFor(options.provide.slot)
  if (!adapter) return undefined
  const call = async (bridged: BridgedCall): Promise<unknown> => {
    const startedAt = Date.now()
    try {
      const result = await options.call(bridged)
      void recordRuntimeTrace({
        id: `${options.pluginId}:${options.provide.id}:${bridged.method}:${startedAt}:${crypto.randomUUID()}`,
        kind: 'plugin',
        pluginId: options.pluginId,
        providerId: options.provide.id,
        slot: options.provide.slot,
        method: bridged.method,
        status: 'ok',
        durationMs: Date.now() - startedAt,
      }).catch(() => undefined)
      return result
    } catch (error) {
      void recordRuntimeTrace({
        id: `${options.pluginId}:${options.provide.id}:${bridged.method}:${startedAt}:${crypto.randomUUID()}`,
        kind: 'plugin',
        pluginId: options.pluginId,
        providerId: options.provide.id,
        slot: options.provide.slot,
        method: bridged.method,
        status: 'error',
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
      }).catch(() => undefined)
      throw error
    }
  }
  return adapter.create({
    pluginId: options.pluginId,
    get pluginName() {
      return options.pluginName
    },
    providerId: options.provide.id,
    languages: options.provide.languages,
    get exportLabel() {
      const label = options.provide.exportTarget?.label
      return label === undefined
        ? undefined
        : pluginUiText(options.manifest, `export.${options.provide.id}.label`, label)
    },
    exportTarget: options.provide.exportTarget,
    call,
  })
}

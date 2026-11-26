import { planPlugins, type PluginSkipReason, type TrustTier } from '@glossa/core'
import type { Platform, PluginManifest } from '@glossa/plugin-api'

export interface LoadPlanEntry {
  id: string
  version: string
  root: string
  manifest: PluginManifest
  trustTier: TrustTier
}

export interface LoadPlanSkip {
  id: string
  reason: PluginSkipReason
  message: string
}

export interface LoadPlan {
  order: LoadPlanEntry[]
  skipped: LoadPlanSkip[]
}

/** 内置插件清单分散注册、没有统一版本表；依赖宿主内置包时交给宿主判定。 */
const stripHostDependencies = (
  manifest: PluginManifest,
  hostPluginIds: ReadonlySet<string>,
): PluginManifest => {
  const declared = manifest.dependencies?.plugins
  if (!declared) return manifest
  const remaining = Object.fromEntries(
    Object.entries(declared).filter(([id]) => !hostPluginIds.has(id)),
  )
  if (Object.keys(remaining).length === Object.keys(declared).length) return manifest
  return {
    ...manifest,
    dependencies: { ...manifest.dependencies, plugins: remaining },
  }
}

/**
 * 用户插件的装载规划：平台/执行面过滤、依赖闭包、环检测、拓扑排序。
 * manifest 已在调用前通过校验；依赖宿主内置插件的条目由宿主满足。
 */
export const buildUserPluginLoadPlan = (
  entries: readonly LoadPlanEntry[],
  options: {
    platform: Platform
    hostPluginIds: readonly string[]
    hostCapabilities: readonly string[]
  },
): LoadPlan => {
  const hostIds = new Set(options.hostPluginIds)
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  const discovered = entries.map((entry) => ({
    id: entry.id,
    version: entry.version,
    root: entry.root,
    manifest: stripHostDependencies(entry.manifest, hostIds),
    origin: 'user' as const,
    trustTier: entry.trustTier,
  }))
  const plan = planPlugins(discovered, {
    platform: options.platform,
    builtinCapabilities: [...options.hostCapabilities],
  })
  return {
    order: plan.order.flatMap((plugin) => {
      const entry = byId.get(plugin.id)
      return entry ? [entry] : []
    }),
    skipped: plan.skipped,
  }
}

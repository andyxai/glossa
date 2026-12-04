import {
  PluginSlotConflictError,
  activatePlugin,
  registry,
  type CatalogPlugin,
  type Disposable,
  type SlotId,
  type TrustTier,
} from '@glossa/core'
import {
  HOST_VERSION,
  SLOTS,
  validateManifest,
  type ExecutionSurface,
  type Platform,
} from '@glossa/plugin-api'
import { isDesktop } from './api'
import { translate } from './i18n/catalog.ts'
import {
  callPluginProvider,
  disposePluginToolHost,
  disposePluginToolHosts,
} from './plugin-tool-host'
import { DATA_SURFACE, IFRAME_SURFACE, WORKER_SURFACE } from './plugin-surfaces.ts'
import { callPluginWorkerProvider, disposePluginWorkerHosts } from './plugin-worker-host.ts'
import { listInstalledPlugins, readPluginManifest } from './plugin-install'
import {
  userPluginCatalog,
  replaceUserPluginCatalog,
  appendUserPluginCatalog,
  removeUserPluginCatalog,
} from './plugin-catalog'
export { userPluginCatalog } from './plugin-catalog'
import { registerPluginDatasets } from './learning-records'
import {
  buildUserPluginLoadPlan,
  type LoadPlanEntry,
  type LoadPlanSkip,
} from './plugin-load-plan.ts'
import type { InstalledPlugin } from './plugin-install'

export interface UserPluginStatus {
  id: string
  name: string
  version: string
  execution: ExecutionSurface | 'unknown'
  state: 'active' | 'skipped' | 'failed'
  reason?: string
}

const disposables = new Map<string, Disposable[]>()
let statuses: UserPluginStatus[] = []
let loadError: string | null = null

export const userPluginStatuses = (): UserPluginStatus[] => [...statuses]
export const userPluginLoadError = (): string | null => loadError

/** 已读取并通过 manifest 校验的用户插件；未启用/失败项也在内，供目录展示原因。 */

const currentPlatform = (): Platform => {
  const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent
  if (/Mac/i.test(agent)) return 'macos'
  if (/Win/i.test(agent)) return 'windows'
  if (/iPhone|iPad|iPod/i.test(agent)) return 'ios'
  if (/Android/i.test(agent)) return 'android'
  return 'linux'
}

const trustTierOf = (value: string): TrustTier =>
  value === 'verified' || value === 'tofu' || value === 'dev' ? value : 'tofu'

/** 宿主已注册的提供方：用户插件在卸载/重启前不参与宿主能力判定。 */
const hostInventory = (userIds: ReadonlySet<string>) => {
  const pluginIds = new Set<string>()
  const capabilities = new Set<string>()
  for (const slot of Object.keys(SLOTS) as SlotId[]) {
    for (const entry of registry.listOrdered(slot)) {
      if (entry.pluginId && !userIds.has(entry.pluginId)) {
        pluginIds.add(entry.pluginId)
      }
      capabilities.add(`${slot}@${entry.contract}`)
    }
  }
  return { pluginIds: [...pluginIds], capabilities: [...capabilities] }
}

const skipReason = (skipped: LoadPlanSkip, status: UserPluginStatus): string => {
  switch (skipped.reason) {
    case 'platform':
      return translate('未声明支持当前平台 {platform}', { platform: currentPlatform() })
    case 'execution':
      return translate('不支持的执行面：{execution}', { execution: status.execution })
    default:
      return skipped.message
  }
}

const initialStatus = (plugin: InstalledPlugin): UserPluginStatus => ({
  id: plugin.id,
  name: plugin.name,
  version: plugin.version,
  execution: plugin.execution,
  state: 'skipped',
})

/** 单个插件的清单读取与执行面检查；失败项保留状态用于目录展示原因。 */
const preparePlugin = async (
  plugin: InstalledPlugin,
): Promise<{ status: UserPluginStatus; entry: LoadPlanEntry | null }> => {
  const status = initialStatus(plugin)
  if (plugin.error) {
    status.state = 'failed'
    status.reason = plugin.error
    return { status, entry: null }
  }
  if (
    plugin.execution !== 'iframe' &&
    plugin.execution !== 'data' &&
    plugin.execution !== 'worker'
  ) {
    status.reason = translate('不支持的执行面：{execution}', {
      execution: plugin.execution,
    })
    return { status, entry: null }
  }
  try {
    const manifest = await readPluginManifest(plugin.id)
    const result = validateManifest(manifest, HOST_VERSION, { requireExecution: true })
    if (!result.ok) {
      status.state = 'failed'
      status.reason = result.errors.join('；')
      return { status, entry: null }
    }
    const valid = result.manifest
    status.name = valid.name
    return {
      status,
      entry: {
        id: plugin.id,
        version: plugin.version,
        root: plugin.root,
        manifest: valid,
        trustTier: trustTierOf(plugin.trustTier),
      },
    }
  } catch (error) {
    status.state = 'failed'
    status.reason = error instanceof Error ? error.message : String(error)
    return { status, entry: null }
  }
}

const activateCandidate = async (
  candidate: LoadPlanEntry,
  plugin: InstalledPlugin,
  status: UserPluginStatus,
): Promise<void> => {
  try {
    const activation = await activatePlugin(
      {
        id: candidate.id,
        version: candidate.version,
        root: candidate.root,
        manifest: candidate.manifest,
        origin: 'user',
        trustTier: candidate.trustTier,
      },
      {
        surfaces: { iframe: IFRAME_SURFACE, data: DATA_SURFACE, worker: WORKER_SURFACE },
        callProvider: (call) =>
          call.plugin.manifest.execution === 'worker'
            ? callPluginWorkerProvider({
                pluginId: call.plugin.id,
                slot: call.slot,
                providerId: call.providerId,
                method: call.method,
                input: call.input,
                timeoutMs: call.timeoutMs,
              })
            : callPluginProvider({
                pluginId: call.plugin.id,
                slot: call.slot,
                providerId: call.providerId,
                method: call.method,
                input: call.input,
                timeoutMs: call.timeoutMs,
              }),
      },
    )
    disposables.set(candidate.id, activation.disposables)
    if (candidate.manifest.datasets?.length) {
      await registerPluginDatasets(candidate.id, candidate.manifest.datasets)
    }
    if (plugin.execution === 'data' && activation.contributions === 0) {
      status.state = 'skipped'
      status.reason = translate('数据型插件没有声明可登记的资源')
    } else {
      status.state = 'active'
    }
    const catalogEntry = userPluginCatalog().find((entry) => entry.id === candidate.id)
    if (catalogEntry) catalogEntry.active = status.state === 'active'
  } catch (error) {
    // 激活后置步骤（数据集登记）失败时撤回已登记的槽位与贡献，
    // 不留半激活插件；数据集整批登记由宿主事务保证全部或全无。
    const registered = disposables.get(candidate.id)
    if (registered) {
      for (const disposable of registered.splice(0).reverse()) disposable.dispose()
      disposables.delete(candidate.id)
    }
    status.state = 'failed'
    status.reason =
      error instanceof PluginSlotConflictError
        ? translate(error.kind === 'ui' ? '界面槽位 {slot} 已被占用' : '能力槽位 {slot} 已被占用', {
            slot: `${error.slot}:${error.id}`,
          })
        : error instanceof Error
          ? error.message
          : String(error)
  }
}

const catalogEntryOf = (candidate: LoadPlanEntry): CatalogPlugin => ({
  id: candidate.id,
  name: candidate.manifest.name,
  version: candidate.version,
  origin: 'user',
  active: false,
  manifest: candidate.manifest,
})

/**
 * 启动时装载用户安装的插件。执行面差异全部落在适配器：
 * iframe 的 provider 经桥接表代理、UI 登记入口；data 只登记贡献项；
 * worker 只开放 provider 调用，不开放 UI 与宿主能力。
 * 依赖闭包、环检测与平台过滤交给 planPlugins，按拓扑序激活。
 */
export const loadUserPlugins = async (): Promise<void> => {
  if (!isDesktop()) return
  const installed = await listInstalledPlugins().catch((cause: unknown) => {
    loadError =
      cause instanceof Error
        ? cause.message
        : typeof cause === 'string'
          ? cause
          : translate('插件操作失败')
    throw cause
  })
  const all = [...disposables.values()].flat()
  for (const disposable of all.reverse()) disposable.dispose()
  disposables.clear()
  disposePluginToolHosts()
  disposePluginWorkerHosts()
  statuses = []
  replaceUserPluginCatalog([])

  const statusById = new Map<string, UserPluginStatus>()
  const entryById = new Map<string, InstalledPlugin>()
  const candidates: LoadPlanEntry[] = []

  for (const plugin of installed) {
    const { status, entry } = await preparePlugin(plugin)
    statuses.push(status)
    statusById.set(plugin.id, status)
    if (!entry) continue
    entryById.set(plugin.id, plugin)
    candidates.push(entry)
  }

  const userIds = new Set(installed.map((plugin) => plugin.id))
  const host = hostInventory(userIds)
  const plan = buildUserPluginLoadPlan(candidates, {
    platform: currentPlatform(),
    hostPluginIds: host.pluginIds,
    hostCapabilities: host.capabilities,
  })

  const hidden = new Set<string>()
  for (const skipped of plan.skipped) {
    const status = statusById.get(skipped.id)
    if (!status) continue
    status.state = 'skipped'
    status.reason = skipReason(skipped, status)
    if (skipped.reason === 'platform' || skipped.reason === 'execution') {
      hidden.add(skipped.id)
    }
  }

  for (const candidate of candidates) {
    if (hidden.has(candidate.id)) continue
    appendUserPluginCatalog(catalogEntryOf(candidate))
  }

  for (const candidate of plan.order) {
    const status = statusById.get(candidate.id)
    const plugin = entryById.get(candidate.id)
    if (!status || !plugin) continue
    await activateCandidate(candidate, plugin, status)
  }
  loadError = null
}

/**
 * 只重载一个用户插件：注销它的注册与隐藏宿主，重新读取清单并激活。
 * 不重算依赖拓扑——依赖变化应由安装/卸载路径走整包重载。
 */
export const reloadSingleUserPlugin = async (
  pluginId: string,
): Promise<UserPluginStatus | null> => {
  if (!isDesktop()) return null
  const existing = disposables.get(pluginId)
  if (existing) {
    for (const disposable of [...existing].reverse()) disposable.dispose()
    disposables.delete(pluginId)
  }
  disposePluginToolHost(pluginId)

  const installed = await listInstalledPlugins()
  const plugin = installed.find((entry) => entry.id === pluginId)
  const index = statuses.findIndex((entry) => entry.id === pluginId)
  removeUserPluginCatalog(pluginId)
  if (!plugin) {
    statuses = statuses.filter((entry) => entry.id !== pluginId)
    return null
  }

  const { status, entry } = await preparePlugin(plugin)
  if (index >= 0) statuses[index] = status
  else statuses.push(status)
  if (!entry) return status
  appendUserPluginCatalog(catalogEntryOf(entry))
  await activateCandidate(entry, plugin, status)
  return status
}

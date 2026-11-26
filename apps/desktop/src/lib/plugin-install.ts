import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import type { ExecutionSurface, PluginManifest } from '@glossa/plugin-api'
import { isDesktopShell } from './api'
import { translate } from './i18n/catalog.ts'
import type {
  GitRepoInspection,
  InspectedPluginPackage,
  InstalledPlugin,
  LocalRepoInspection,
  PluginOrphanData,
} from './plugin-install-types.ts'

export {
  inspectGitCandidate,
  inspectInstallCandidate,
  inspectLocalCandidate,
} from './plugin-install-candidate.ts'
export type { InstallCandidateOptions } from './plugin-install-candidate.ts'
export type {
  GitPluginCandidate,
  GitRepoInspection,
  InspectedPluginPackage,
  InstalledPlugin,
  InstallCandidate,
  LocalPluginCandidate,
  LocalRepoInspection,
  PluginChangeKind,
  PluginOrphanData,
  PluginPublisher,
  SkippedGitCandidate,
} from './plugin-install-types.ts'

export const manualPluginInstallAllowed = async (): Promise<boolean> => {
  if (!isDesktopShell()) return false
  try {
    return await invoke<boolean>('plugin_manual_install_allowed')
  } catch {
    return false
  }
}

export const pickPluginPackage = async (): Promise<string | null> => {
  if (!isDesktopShell()) throw new Error(translate('安装插件包需要在桌面应用中进行'))
  const selected = await open({
    multiple: false,
    directory: false,
    filters: [{ name: translate('插件包'), extensions: ['zip'] }],
  })
  if (!selected || Array.isArray(selected)) return null
  return selected
}

export const inspectPluginPackage = async (path: string): Promise<InspectedPluginPackage> =>
  invoke<InspectedPluginPackage>('plugin_inspect_zip', { path })

export const commitPluginPackage = async (
  inspected: InspectedPluginPackage,
): Promise<InstalledPlugin> =>
  invoke<InstalledPlugin>('plugin_commit_zip', {
    requestId: inspected.requestId,
    manifestSha256: inspected.manifestSha256,
  })

export const inspectGitPluginRepo = async (
  url: string,
  gitRef: string,
): Promise<GitRepoInspection> => {
  if (!isDesktopShell()) throw new Error(translate('读取 Git 仓库需要在桌面应用中进行'))
  return invoke<GitRepoInspection>('plugin_git_inspect', { url, gitRef })
}

export const commitGitPlugin = async (
  requestId: string,
  subdir: string,
): Promise<InstalledPlugin> => invoke<InstalledPlugin>('plugin_git_commit', { requestId, subdir })

/** 开发构建的本地目录来源：只选目录，不打包、不复制。 */
export const pickPluginDirectory = async (): Promise<string | null> => {
  if (!isDesktopShell()) throw new Error(translate('选择本地插件目录需要在桌面应用中进行'))
  const selected = await open({ multiple: false, directory: true })
  if (!selected || Array.isArray(selected)) return null
  return selected
}

export const inspectLocalPluginDirectory = async (path: string): Promise<LocalRepoInspection> => {
  if (!isDesktopShell()) throw new Error(translate('选择本地插件目录需要在桌面应用中进行'))
  return invoke<LocalRepoInspection>('plugin_local_inspect', { path })
}

export const commitLocalPlugin = async (
  path: string,
  subdir: string,
  manifestSha256: string,
  contentDigest: string,
): Promise<InstalledPlugin> =>
  invoke<InstalledPlugin>('plugin_local_commit', {
    path,
    subdir,
    manifestSha256,
    contentDigest,
  })

export const cancelPluginStaging = async (requestId: string): Promise<void> =>
  invoke('plugin_cancel_staging', { requestId })

export const listInstalledPlugins = async (): Promise<InstalledPlugin[]> => {
  if (!isDesktopShell()) return []
  return invoke<InstalledPlugin[]>('plugin_list_installed')
}

export const uninstallPlugin = async (id: string): Promise<void> =>
  invoke('plugin_uninstall', { id, deleteData: false })

export const listPluginOrphanData = async (): Promise<PluginOrphanData[]> => {
  if (!isDesktopShell()) return []
  return invoke<PluginOrphanData[]>('plugin_orphan_data')
}

export const deletePluginOrphanData = async (id: string): Promise<void> =>
  invoke('plugin_delete_orphan_data', { id })

export const rollbackPlugin = async (id: string): Promise<InstalledPlugin> =>
  invoke<InstalledPlugin>('plugin_rollback', { id })

export const readPluginManifest = async (id: string): Promise<PluginManifest> =>
  invoke<PluginManifest>('plugin_read_manifest', { id })

export const pluginStorageGet = async (pluginId: string, key: string): Promise<unknown> => {
  const value = await invoke<unknown>('plugin_storage_get', { pluginId, key })
  return value ?? undefined
}

export const pluginStorageSet = async (
  pluginId: string,
  key: string,
  value: unknown,
): Promise<void> => {
  await invoke('plugin_storage_set', { pluginId, key, value })
}

export const pluginStorageRemove = async (pluginId: string, key: string): Promise<boolean> =>
  invoke<boolean>('plugin_storage_remove', { pluginId, key })

export interface PluginStoreInfo {
  pluginId: string
  path: string
  schemaVersion: number
  expectedSchemaVersion: number | null
  quotaBytes: number
  sizeBytes: number
  tables: string[]
}

export interface PluginStoreExecResult {
  changes: number
  lastInsertRowid: number
}

export interface PluginStoreQueryResult {
  columns: string[]
  rows: unknown[][]
  truncated: boolean
}

export interface PluginStoreStatement {
  sql: string
  params?: unknown[]
}

export const pluginStoreInfo = async (pluginId: string): Promise<PluginStoreInfo> =>
  invoke<PluginStoreInfo>('plugin_store_info', { pluginId })

export const pluginStoreExec = async (
  pluginId: string,
  sql: string,
  params: unknown[] = [],
): Promise<PluginStoreExecResult> =>
  invoke<PluginStoreExecResult>('plugin_store_exec', { pluginId, sql, params })

export const pluginStoreQuery = async (
  pluginId: string,
  sql: string,
  params: unknown[] = [],
  limit?: number,
): Promise<PluginStoreQueryResult> =>
  invoke<PluginStoreQueryResult>('plugin_store_query', { pluginId, sql, params, limit })

export const pluginStoreBatch = async (
  pluginId: string,
  statements: PluginStoreStatement[],
): Promise<PluginStoreExecResult[]> =>
  invoke<PluginStoreExecResult[]>('plugin_store_batch', { pluginId, statements })

/**
 * 本地协议地址：macOS/Linux 为 `glossa-plugin://localhost/…`，Windows 由 WebView2
 * 以 `http://glossa-plugin.localhost/…` 暴露同名处理函数。
 */
export const pluginAssetUrl = (pluginId: string, version: string, entry: string): string => {
  const base =
    typeof navigator !== 'undefined' && /Win/i.test(navigator.userAgent)
      ? 'http://glossa-plugin.localhost'
      : 'glossa-plugin://localhost'
  return `${base}/${pluginId}/${version}/${entry.replace(/^\/+/, '')}`
}

export const executionLabel = (execution: ExecutionSurface): string => {
  switch (execution) {
    case 'builtin':
      return translate('内置')
    case 'iframe':
      return translate('界面插件（沙箱）')
    case 'worker':
      return translate('后台插件（沙箱）')
    case 'data':
      return translate('数据型（不执行代码）')
    default:
      return execution
  }
}

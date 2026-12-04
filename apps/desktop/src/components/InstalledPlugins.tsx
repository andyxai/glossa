import { pluginUiName, pluginUiText } from '../lib/plugin-localization.ts'
import { Fragment, useEffect, useRef, useState } from 'react'
import { isDesktop } from '../lib/api'
import {
  cancelPluginStaging,
  commitGitPlugin,
  commitLocalPlugin,
  commitPluginPackage,
  deletePluginOrphanData,
  executionLabel,
  inspectGitCandidate,
  inspectGitPluginRepo,
  inspectInstallCandidate,
  inspectLocalCandidate,
  inspectLocalPluginDirectory,
  inspectPluginPackage,
  listInstalledPlugins,
  listPluginOrphanData,
  manualPluginInstallAllowed,
  pickPluginDirectory,
  pickPluginPackage,
  rollbackPlugin,
  uninstallPlugin,
  type GitPluginCandidate,
  type GitRepoInspection,
  type InstallCandidate,
  type InstalledPlugin,
  type LocalPluginCandidate,
  type LocalRepoInspection,
  type PluginChangeKind,
  type PluginOrphanData,
} from '../lib/plugin-install'
import {
  groupInstalledGitPlugins,
  summarizeRepoUpdates,
  type GitRepoUpdateItem,
  type GitUpdateGroup,
  type GitUpdateState,
} from '../lib/plugin-git-updates'
import { reloadUserPlugin, reloadUserPlugins } from '../services/plugins/reload'
import { translate, uiListSeparator, useI18n } from '../lib/i18n'
import { userPluginCatalog, userPluginLoadError, userPluginStatuses } from '../lib/user-plugins'
import type { UserPluginStatus } from '../lib/user-plugins'
import { PluginDiagnosticsPanel } from './PluginDiagnosticsPanel'

const messageOf = (error: unknown): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return translate('插件操作失败')
}

const sizeText = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

const statusLabel = (state: 'active' | 'skipped' | 'failed'): string => {
  if (state === 'active') return translate('已启用')
  if (state === 'skipped') return translate('已跳过')
  return translate('失败')
}

const PluginStatusLine = ({ status }: { status: UserPluginStatus | undefined }) => {
  if (!status) return null
  return (
    <small className={status.state === 'failed' ? 'settings-plugin-broken' : undefined}>
      {translate('状态')}：{statusLabel(status.state)}
      {status.reason ? ` · ${status.reason}` : ''}
    </small>
  )
}

const permissionsText = (plugin: InstalledPlugin): string => {
  const all = [...plugin.permissions.required, ...(plugin.permissions.optional ?? [])]
  return all.length > 0 ? all.join(uiListSeparator()) : translate('无需权限')
}

/** 信任字段按技术原文展示：tofu/verified · 发布者名(keyId) · 指纹。 */
const trustText = (tier: string, publisher: InstalledPlugin['publisher']): string => {
  if (!publisher) return tier
  const name = publisher.name ?? publisher.keyId
  return `${tier} · ${name} (${publisher.fingerprint})`
}

/** 清单来自磁盘或安装包，字段可能缺失；只取可读的能力名。 */
const capabilityNamesOf = (manifest: ReturnType<typeof installedManifest>): string[] => {
  const tools = manifest?.contributes?.tools
  return Array.isArray(tools)
    ? tools
        .filter((tool) => typeof tool?.id === 'string' && typeof tool?.displayName === 'string')
        .map((tool) => pluginUiText(manifest, `tools.${tool.id}.displayname`, tool.displayName))
        .filter((name) => name.length > 0)
    : []
}

/** 未通过校验或未加载的插件没有清单缓存，返回空。 */
const capabilityNames = (pluginId: string): string[] =>
  capabilityNamesOf(installedManifest(pluginId))

/** 已安装版本的清单：更新比对与能力差集都以它为准；加载失败时为 undefined。 */
const installedManifest = (pluginId: string) =>
  userPluginCatalog().find((entry) => entry.id === pluginId)?.manifest

/** 仓库级检查结果：一次 clone 覆盖同仓库同 ref 的全部插件。 */
interface RepoUpdateEntry {
  group: GitUpdateGroup
  repo: GitRepoInspection
  items: GitRepoUpdateItem[]
}

type UpdateTally = Record<GitUpdateState, number>

const countStates = (items: GitRepoUpdateItem[]): UpdateTally => {
  const tally: UpdateTally = { update: 0, current: 0, missing: 0 }
  for (const item of items) tally[item.state] += 1
  return tally
}

const updateStateText = (state: GitUpdateState): string => {
  if (state === 'update') return translate('可更新')
  if (state === 'current') return translate('已是最新')
  return translate('仓库中已移除')
}

/** 差集展示按候选版本或已安装版本的目录取名称。 */
const catalogNamesOf = (
  manifest: ReturnType<typeof installedManifest>,
  kind: 'tools' | 'skills',
  refs: Array<{ id: string; name: string }>,
): string =>
  refs
    .map(({ id, name }) => pluginUiText(manifest, `${kind}.${id}.displayname`, name))
    .join(uiListSeparator())

const changeText = (candidate: InstallCandidate): string => {
  const to = candidate.inspected.manifest.version
  if (!candidate.previous) return translate('全新安装 {version}', { version: to })
  const from = candidate.previous.version
  if (candidate.change === 'refresh' && candidate.local) {
    return translate('同步本地内容：{from} → {to}', {
      from: candidate.previous.contentDigest?.slice(0, 8) ?? '—',
      to: candidate.local.contentDigest.slice(0, 8),
    })
  }
  if (candidate.change === 'refresh') {
    return translate('同步提交：{from} → {to}', {
      from: candidate.previous.commit?.slice(0, 7) ?? '—',
      to: candidate.git?.commit.slice(0, 7) ?? '—',
    })
  }
  if (candidate.change === 'downgrade') {
    return translate('降级：{from} → {to}', { from, to })
  }
  if (candidate.change === 'reinstall') {
    return translate('同版本重装：{version}', { version: to })
  }
  return translate('升级：{from} → {to}', { from, to })
}

const localPathText = (path: string, subdir?: string): string =>
  subdir ? `${path}/${subdir}` : path

const sourceText = (plugin: InstalledPlugin): string | null => {
  if (plugin.source?.type === 'git') {
    return `Git · ${plugin.source.url ?? ''} @ ${(plugin.source.commit ?? '').slice(0, 7)}`
  }
  if (plugin.source?.type === 'local' && plugin.source.path) {
    return translate('本地目录 · {path}', {
      path: localPathText(plugin.source.path, plugin.source.subdir),
    })
  }
  return null
}

export const InstalledPlugins = () => {
  const { t } = useI18n()
  const [plugins, setPlugins] = useState<InstalledPlugin[]>([])
  const [statuses, setStatuses] = useState(userPluginStatuses())
  const [startupError, setStartupError] = useState(userPluginLoadError())
  const [orphans, setOrphans] = useState<PluginOrphanData[]>([])
  const [candidate, setCandidate] = useState<InstallCandidate | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [installAllowed, setInstallAllowed] = useState(false)
  const [gitOpen, setGitOpen] = useState(false)
  const [gitUrl, setGitUrl] = useState('')
  const [gitRef, setGitRef] = useState('')
  const [gitRepo, setGitRepo] = useState<GitRepoInspection | null>(null)
  const [localOpen, setLocalOpen] = useState(false)
  const [localPath, setLocalPath] = useState('')
  const [localRepo, setLocalRepo] = useState<LocalRepoInspection | null>(null)
  const [repoUpdates, setRepoUpdates] = useState<RepoUpdateEntry[]>([])
  const [diagnosticsFor, setDiagnosticsFor] = useState<string | null>(null)

  /** 仓库检查缓存的镜像：异步回调里读最新值，避免闭包里的旧数组。 */
  const repoUpdatesRef = useRef<RepoUpdateEntry[]>([])
  const candidateRef = useRef<InstallCandidate | null>(null)

  useEffect(() => {
    candidateRef.current = candidate
  }, [candidate])

  const refresh = async () => {
    if (!isDesktop()) return
    try {
      setPlugins(await listInstalledPlugins())
      setStatuses(userPluginStatuses())
      setStartupError(userPluginLoadError())
      setOrphans(await listPluginOrphanData())
    } catch (cause) {
      setError(messageOf(cause))
    }
  }

  useEffect(() => {
    void refresh()
    void manualPluginInstallAllowed().then(setInstallAllowed)
  }, [])

  /** 暂存区失败不影响界面；下次启动也会被清理。本地来源没有暂存，直接跳过。 */
  const releaseStaging = async (requestId: string) => {
    if (!requestId) return
    try {
      await cancelPluginStaging(requestId)
    } catch {
      // 同上
    }
  }

  const cacheRepoUpdates = (next: RepoUpdateEntry[]) => {
    repoUpdatesRef.current = next
    setRepoUpdates(next)
  }

  /** 换一批缓存时释放不再被引用的暂存，但保留仍打开确认面板的那份。 */
  const replaceRepoUpdates = (next: RepoUpdateEntry[]) => {
    const kept = new Set(next.map((entry) => entry.repo.requestId))
    const openRequestId = candidateRef.current?.inspected.requestId ?? null
    const stale = repoUpdatesRef.current.filter(
      (entry) => !kept.has(entry.repo.requestId) && entry.repo.requestId !== openRequestId,
    )
    cacheRepoUpdates(next)
    for (const entry of stale) void releaseStaging(entry.repo.requestId)
  }

  /** 安装、回滚、卸载、重载后已装列表变化，缓存随之失效。 */
  const dropRepoUpdates = () => {
    const stale = repoUpdatesRef.current
    if (stale.length === 0) return
    const openRequestId = candidateRef.current?.inspected.requestId ?? null
    cacheRepoUpdates([])
    for (const entry of stale) {
      if (entry.repo.requestId === openRequestId) continue
      void releaseStaging(entry.repo.requestId)
    }
  }

  const mergeRepoUpdate = (entry: RepoUpdateEntry) => {
    replaceRepoUpdates([
      ...repoUpdatesRef.current.filter((item) => item.group.key !== entry.group.key),
      entry,
    ])
  }

  /** 把一条检查结果落到确认面板或提示行。 */
  const announceUpdate = (item: GitRepoUpdateItem | undefined) => {
    if (!item) return
    if (item.state === 'update' && item.candidate) {
      setCandidate(item.candidate)
      return
    }
    if (item.state === 'current') {
      setNotice(
        t('{name} 已是最新版本。', {
          name: pluginUiName(installedManifest(item.plugin.id), item.plugin.name),
        }),
      )
      return
    }
    setNotice(t('仓库中没有找到 {id}，可能已被移除。', { id: item.plugin.id }))
  }

  /** 提交后原地重载；升级加载失败时自动退回上一版本。 */
  const activateAfterInstall = async (
    plugin: InstalledPlugin,
    change: PluginChangeKind,
  ): Promise<string> => {
    const rollbackToPrevious = async (): Promise<string> => {
      const rolled = await rollbackPlugin(plugin.id)
      await reloadUserPlugins()
      return t('{name} {version} 加载失败，已自动回滚到 {previous}。', {
        name: pluginUiName(installedManifest(plugin.id), plugin.name),
        version: plugin.version,
        previous: rolled.version,
      })
    }
    try {
      await reloadUserPlugins()
    } catch (cause) {
      if (!plugin.previousVersion) throw cause
      return rollbackToPrevious()
    }
    const status = userPluginStatuses().find((item) => item.id === plugin.id)
    if (status?.state === 'failed') {
      if (plugin.previousVersion) return rollbackToPrevious()
      return t('已安装 {name} {version}，但未能启用：{reason}', {
        name: pluginUiName(installedManifest(plugin.id), plugin.name),
        version: plugin.version,
        reason: status.reason ?? statusLabel(status.state),
      })
    }
    if (change === 'upgrade') {
      return t('已升级 {name} 到 {version}，已立即启用。', {
        name: pluginUiName(installedManifest(plugin.id), plugin.name),
        version: plugin.version,
      })
    }
    if (change === 'downgrade') {
      return t('已降级 {name} 到 {version}，已立即启用。', {
        name: pluginUiName(installedManifest(plugin.id), plugin.name),
        version: plugin.version,
      })
    }
    if (change === 'refresh') {
      return t('已同步 {name} 到提交 {commit}，已立即启用。', {
        name: pluginUiName(installedManifest(plugin.id), plugin.name),
        commit: plugin.source?.commit?.slice(0, 7) ?? '',
      })
    }
    return t('已安装 {name} {version}，已立即启用。', {
      name: pluginUiName(installedManifest(plugin.id), plugin.name),
      version: plugin.version,
    })
  }

  const reload = async () => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await reloadUserPlugins()
      dropRepoUpdates()
      await refresh()
      setNotice(t('已重新加载插件。'))
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  /** 单插件重载：failed 的插件也可用它尝试恢复。 */
  const reloadOne = async (plugin: InstalledPlugin) => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await reloadUserPlugin(plugin.id)
      dropRepoUpdates()
      await refresh()
      const status = userPluginStatuses().find((item) => item.id === plugin.id)
      if (status?.state === 'failed') {
        setNotice(
          t('已重载 {name}，但仍未启用：{reason}', {
            name: pluginUiName(installedManifest(plugin.id), plugin.name),
            reason: status.reason ?? statusLabel(status.state),
          }),
        )
        return
      }
      setNotice(
        t('已重载 {name}。', { name: pluginUiName(installedManifest(plugin.id), plugin.name) }),
      )
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const pick = async () => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const path = await pickPluginPackage()
      if (!path) return
      const inspected = await inspectPluginPackage(path)
      setCandidate(
        inspectInstallCandidate(inspected, plugins, {
          previousManifest: installedManifest(inspected.manifest.id),
        }),
      )
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const readGitRepo = async () => {
    if (!gitUrl.trim()) {
      setError(t('请填写 Git 仓库地址'))
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      setGitRepo(await inspectGitPluginRepo(gitUrl.trim(), gitRef.trim()))
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const chooseGitCandidate = (item: GitPluginCandidate) => {
    if (!gitRepo) return
    setError(null)
    setNotice(null)
    setCandidate(inspectGitCandidate(gitRepo, item, plugins, installedManifest(item.manifest.id)))
  }

  /** 选目录后立即扫描；不复制、不暂存，候选摘要每次读取都会重算。 */
  const pickLocalDirectory = async () => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const path = await pickPluginDirectory()
      if (!path) return
      const inspected = await inspectLocalPluginDirectory(path)
      setLocalPath(inspected.path)
      setLocalRepo(inspected)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const readLocalDirectory = async () => {
    if (!localPath.trim()) {
      setError(t('请先选择本地插件目录'))
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const inspected = await inspectLocalPluginDirectory(localPath.trim())
      setLocalPath(inspected.path)
      setLocalRepo(inspected)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const chooseLocalCandidate = (item: LocalPluginCandidate) => {
    if (!localRepo) return
    setError(null)
    setNotice(null)
    setCandidate(
      inspectLocalCandidate(localRepo, item, plugins, installedManifest(item.manifest.id)),
    )
  }

  const closeLocal = () => {
    setLocalRepo(null)
    setLocalOpen(false)
    setLocalPath('')
    setCandidate(null)
  }

  /** 仓库检查缓存已算好候选，直接交给确认面板。 */
  const openCachedCandidate = (item: GitRepoUpdateItem) => {
    if (!item.candidate) return
    setError(null)
    setNotice(null)
    setCandidate(item.candidate)
  }

  const closeGit = async () => {
    const requestId = gitRepo?.requestId
    setGitRepo(null)
    setGitOpen(false)
    setCandidate(null)
    setGitUrl('')
    setGitRef('')
    if (requestId) await releaseStaging(requestId)
  }

  const discardCandidate = async () => {
    if (!candidate) return
    const { requestId } = candidate.inspected
    // Git 安装面板仍打开、或候选来自仓库检查缓存时保留暂存，
    // 方便继续安装同仓库的其他插件。
    const keepStaging =
      (candidate.origin === 'git' && gitRepo !== null) ||
      repoUpdatesRef.current.some((entry) => entry.repo.requestId === requestId)
    setCandidate(null)
    if (keepStaging) return
    await releaseStaging(requestId)
  }

  /** 每个 Git 分组只 clone 一次，检查完给出汇总计数。 */
  const checkAllUpdates = async () => {
    const groups = groupInstalledGitPlugins(plugins)
    if (groups.length === 0) return
    setBusy(true)
    setError(null)
    setNotice(null)
    const next: RepoUpdateEntry[] = []
    const failures: string[] = []
    try {
      for (const group of groups) {
        try {
          const repo = await inspectGitPluginRepo(group.url, group.ref === 'HEAD' ? '' : group.ref)
          next.push({
            group,
            repo,
            items: summarizeRepoUpdates(repo, group, installedManifest),
          })
        } catch (cause) {
          failures.push(messageOf(cause))
        }
      }
      replaceRepoUpdates(next)
      const tally = countStates(next.flatMap((entry) => entry.items))
      setNotice(
        t('有 {update} 个可更新 · {current} 个已是最新 · {missing} 个仓库中已移除', {
          update: tally.update,
          current: tally.current,
          missing: tally.missing,
        }),
      )
      if (failures.length > 0) {
        setError(
          t('{count} 个仓库检查失败：{reason}', {
            count: failures.length,
            reason: failures[0],
          }),
        )
      }
    } finally {
      setBusy(false)
    }
  }

  /** 单插件检查：同仓库同 ref 已有缓存时直接复用，否则只 clone 所属分组。 */
  const checkGitUpdate = async (plugin: InstalledPlugin) => {
    const group = groupInstalledGitPlugins(plugins).find((entry) =>
      entry.plugins.some((item) => item.id === plugin.id),
    )
    if (!group) return
    setError(null)
    setNotice(null)
    const cached = repoUpdatesRef.current.find((entry) => entry.group.key === group.key)
    const cachedItem = cached?.items.find((item) => item.plugin.id === plugin.id)
    if (cachedItem) {
      announceUpdate(cachedItem)
      return
    }
    setBusy(true)
    try {
      const repo = await inspectGitPluginRepo(group.url, group.ref === 'HEAD' ? '' : group.ref)
      const entry: RepoUpdateEntry = {
        group,
        repo,
        items: summarizeRepoUpdates(repo, group, installedManifest),
      }
      mergeRepoUpdate(entry)
      announceUpdate(entry.items.find((item) => item.plugin.id === plugin.id))
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const confirmInstall = async () => {
    if (!candidate || candidate.errors.length > 0) return
    setBusy(true)
    setError(null)
    setNotice(null)
    let installed: InstalledPlugin | null = null
    try {
      const change = candidate.change
      installed =
        candidate.origin === 'local' && candidate.local
          ? await commitLocalPlugin(
              candidate.local.path,
              candidate.local.subdir,
              candidate.local.manifestSha256,
              candidate.local.contentDigest,
            )
          : candidate.origin === 'git' && candidate.git
            ? await commitGitPlugin(candidate.inspected.requestId, candidate.git.subdir)
            : await commitPluginPackage(candidate.inspected)
      setCandidate(null)
      dropRepoUpdates()
      setNotice(await activateAfterInstall(installed, change))
    } catch (cause) {
      if (installed) {
        setNotice(
          t('已安装 {name} {version}，但重新加载失败；重启应用后生效。', {
            name: installed.name,
            version: installed.version,
          }),
        )
      }
      setError(messageOf(cause))
    } finally {
      await refresh()
      setBusy(false)
    }
  }

  const rollback = async (plugin: InstalledPlugin) => {
    setBusy(true)
    setError(null)
    setNotice(null)
    let rolled: InstalledPlugin | null = null
    try {
      rolled = await rollbackPlugin(plugin.id)
      dropRepoUpdates()
      setNotice(t('{name} 已回滚到 {version}。', { name: rolled.name, version: rolled.version }))
      await reloadUserPlugins()
    } catch (cause) {
      setError(
        rolled
          ? t('已回滚到 {version}，但重新加载失败；重启应用后生效。', {
              version: rolled.version,
            })
          : messageOf(cause),
      )
    } finally {
      await refresh()
      setBusy(false)
    }
  }

  const removeOrphan = async (id: string) => {
    if (!window.confirm(t('删除 {id} 的全部插件数据？此操作不可撤销。', { id }))) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await deletePluginOrphanData(id)
      setNotice(t('已删除 {id} 的插件数据。', { id }))
      await refresh()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const uninstall = async (plugin: InstalledPlugin) => {
    const isLocal = plugin.source?.type === 'local'
    if (
      !window.confirm(
        isLocal
          ? t('卸载 {name}？只移除安装记录，不会删除本地源码目录。', {
              name: pluginUiName(installedManifest(plugin.id), plugin.name),
            })
          : t('卸载 {name}？插件数据会保留，可手动清理。', {
              name: pluginUiName(installedManifest(plugin.id), plugin.name),
            }),
      )
    )
      return
    setBusy(true)
    setError(null)
    setNotice(null)
    let removed = false
    try {
      await uninstallPlugin(plugin.id)
      removed = true
      dropRepoUpdates()
      if (diagnosticsFor === plugin.id) setDiagnosticsFor(null)
      setNotice(
        isLocal
          ? t('已卸载 {name}，本地源码目录未删除。', {
              name: pluginUiName(installedManifest(plugin.id), plugin.name),
            })
          : t('已卸载 {name}。', { name: pluginUiName(installedManifest(plugin.id), plugin.name) }),
      )
      await reloadUserPlugins()
    } catch (cause) {
      setError(removed ? t('已卸载，但重新加载失败；重启应用后生效。') : messageOf(cause))
    } finally {
      await refresh()
      setBusy(false)
    }
  }

  const gitGroups = groupInstalledGitPlugins(plugins)
  const capabilityDiff = candidate?.previous ? candidate.capabilityDiff : null

  return (
    <div className="settings-plugin-block">
      <div className="settings-plugin-head">
        <h4>{t('第三方插件')}</h4>
        {isDesktop() && (
          <button
            type="button"
            className="dialog-button"
            disabled={busy}
            onClick={() => void reload()}
          >
            {t('重新加载插件')}
          </button>
        )}
        {isDesktop() && gitGroups.length > 0 && (
          <button
            type="button"
            className="dialog-button"
            disabled={busy}
            onClick={() => void checkAllUpdates()}
          >
            {t('检查全部更新')}
          </button>
        )}
        {installAllowed && (
          <>
            <button
              type="button"
              className="dialog-button"
              disabled={busy}
              onClick={() => void pick()}
            >
              {busy ? t('处理中…') : t('安装插件包…')}
            </button>
            <button
              type="button"
              className="dialog-button"
              disabled={busy}
              onClick={() => setGitOpen((open) => !open)}
            >
              {t(gitOpen ? '收起 Git 安装' : '从 Git 仓库安装…')}
            </button>
            <button
              type="button"
              className="dialog-button"
              disabled={busy}
              onClick={() => setLocalOpen((open) => !open)}
            >
              {t(localOpen ? '收起本地目录安装' : '从本地目录安装…')}
            </button>
          </>
        )}
      </div>
      {plugins.length === 0 && (
        <p className="settings-capabilities-note">
          {!isDesktop()
            ? t('当前构建不开放插件安装。')
            : installAllowed
              ? t('尚未安装第三方插件，可从 zip、Git 仓库或本地目录安装。')
              : t('尚未安装第三方插件；正式构建不开放手动安装。')}
        </p>
      )}

      {gitOpen && installAllowed && (
        <div className="settings-plugin-consent">
          <h4>{t('从 Git 仓库安装')}</h4>
          <p className="settings-capabilities-note">
            {t('克隆仓库后从根目录或两层子目录读取插件；源码按提交保存快照，更新需手动检查。')}
          </p>
          <div className="settings-plugin-git-form">
            <label>
              {t('仓库地址')}
              <input
                type="text"
                value={gitUrl}
                placeholder={t('https://git.example.com/me/plugins.git')}
                onChange={(event) => setGitUrl(event.target.value)}
              />
            </label>
            <label>
              {t('分支或标签')}
              <input
                type="text"
                value={gitRef}
                placeholder={t('留空使用默认分支')}
                onChange={(event) => setGitRef(event.target.value)}
              />
            </label>
          </div>
          <div className="settings-plugin-actions">
            {gitRepo && (
              <button
                type="button"
                className="dialog-button"
                disabled={busy}
                onClick={() => void closeGit()}
              >
                {t('关闭并清理暂存')}
              </button>
            )}
            <button
              type="button"
              className="dialog-button primary"
              disabled={busy || gitUrl.trim().length === 0}
              onClick={() => void readGitRepo()}
            >
              {busy ? t('读取中…') : t('读取仓库')}
            </button>
          </div>
          {gitRepo && (
            <>
              <p className="settings-capabilities-note">
                {t('{ref} @ {commit} · {count} 个候选插件', {
                  ref: gitRepo.gitRef,
                  commit: gitRepo.commit.slice(0, 7),
                  count: gitRepo.candidates.length,
                })}
              </p>
              {gitRepo.candidates.map((item) => (
                <div key={item.subdir} className="settings-plugin-row">
                  <div className="settings-plugin-meta">
                    <strong>
                      {pluginUiName(item.manifest, item.manifest.name)} {item.manifest.version}
                    </strong>
                    <small>
                      {item.manifest.id} · {t(executionLabel(item.manifest.execution ?? 'builtin'))}{' '}
                      · {item.subdir || t('仓库根目录')}
                    </small>
                  </div>
                  <div className="settings-plugin-actions">
                    <button
                      type="button"
                      className="dialog-button primary"
                      disabled={busy}
                      onClick={() => chooseGitCandidate(item)}
                    >
                      {plugins.some((plugin) => plugin.id === item.manifest.id)
                        ? t('查看更新')
                        : t('安装')}
                    </button>
                  </div>
                </div>
              ))}
              {gitRepo.skipped.map((item) => (
                <p key={item.subdir} className="settings-plugin-broken">
                  {t('跳过 {dir}：{reason}', {
                    dir: item.subdir || t('仓库根目录'),
                    reason: t(item.reason),
                  })}
                </p>
              ))}
            </>
          )}
        </div>
      )}
      {localOpen && installAllowed && (
        <div className="settings-plugin-consent">
          <h4>{t('从本地目录安装')}</h4>
          <p className="settings-capabilities-note">
            {t('扫描所选目录的根与两层子目录；开发构建直接绑定源码，不复制快照，重载后生效。')}
          </p>
          <div className="settings-plugin-actions">
            {localRepo && (
              <button type="button" className="dialog-button" disabled={busy} onClick={closeLocal}>
                {t('关闭并清空')}
              </button>
            )}
            <button
              type="button"
              className="dialog-button primary"
              disabled={busy}
              onClick={() => void pickLocalDirectory()}
            >
              {busy ? t('读取中…') : t('选择目录…')}
            </button>
            <button
              type="button"
              className="dialog-button"
              disabled={busy || localPath.trim().length === 0}
              onClick={() => void readLocalDirectory()}
            >
              {t('重新读取目录')}
            </button>
          </div>
          {localPath && <p className="settings-plugin-path">{localPath}</p>}
          {localRepo && (
            <>
              <p className="settings-capabilities-note">
                {t('共 {count} 个候选插件', { count: localRepo.candidates.length })}
              </p>
              {localRepo.candidates.map((item) => (
                <div key={item.subdir} className="settings-plugin-row">
                  <div className="settings-plugin-meta">
                    <strong>
                      {pluginUiName(item.manifest, item.manifest.name)} {item.manifest.version}
                    </strong>
                    <small>
                      {item.manifest.id} · {t(executionLabel(item.manifest.execution ?? 'builtin'))}{' '}
                      · {localPathText(localRepo.path, item.subdir || undefined) || t('所选目录')}
                    </small>
                    <small>
                      {t('摘要：manifest {manifest} · 内容 {content}', {
                        manifest: item.manifestSha256.slice(0, 8),
                        content: item.contentDigest.slice(0, 8),
                      })}
                    </small>
                  </div>
                  <div className="settings-plugin-actions">
                    <button
                      type="button"
                      className="dialog-button primary"
                      disabled={busy}
                      onClick={() => chooseLocalCandidate(item)}
                    >
                      {plugins.some((plugin) => plugin.id === item.manifest.id)
                        ? t('查看更新')
                        : t('安装')}
                    </button>
                  </div>
                </div>
              ))}
              {localRepo.skipped.map((item) => (
                <p key={item.subdir} className="settings-plugin-broken">
                  {t('跳过 {dir}：{reason}', {
                    dir: item.subdir || t('所选目录'),
                    reason: t(item.reason),
                  })}
                </p>
              ))}
            </>
          )}
        </div>
      )}
      {repoUpdates.length > 0 && (
        <div>
          {repoUpdates.map(({ group, items }) => {
            const tally = countStates(items)
            const installable = items.filter((item) => item.state === 'update' && item.candidate)
            return (
              <div key={group.key} className="settings-plugin-row">
                <div className="settings-plugin-meta">
                  <strong>
                    {group.url} @ {group.ref}
                  </strong>
                  <small>
                    {t('{update} 个可更新 · {current} 个已是最新 · {missing} 个仓库中已移除', {
                      update: tally.update,
                      current: tally.current,
                      missing: tally.missing,
                    })}
                  </small>
                  {items.map((item) => (
                    <small
                      key={item.plugin.id}
                      className={item.state === 'missing' ? 'settings-plugin-broken' : undefined}
                    >
                      {pluginUiName(installedManifest(item.plugin.id), item.plugin.name)}{' '}
                      {item.plugin.version} · {updateStateText(item.state)}
                    </small>
                  ))}
                </div>
                <div className="settings-plugin-actions">
                  {installable.map((item) => (
                    <button
                      key={item.plugin.id}
                      type="button"
                      className="dialog-button primary"
                      disabled={busy}
                      onClick={() => openCachedCandidate(item)}
                    >
                      {t('查看更新 {name}', {
                        name: pluginUiName(installedManifest(item.plugin.id), item.plugin.name),
                      })}
                    </button>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {plugins.map((plugin) => (
        <Fragment key={plugin.id}>
          <div className="settings-plugin-row">
            <div className="settings-plugin-meta">
              <strong>
                {pluginUiName(installedManifest(plugin.id), plugin.name)}
                {plugin.version ? ` ${plugin.version}` : ''}
              </strong>
              <small>
                {plugin.id} · {t(executionLabel(plugin.execution))} ·{' '}
                {plugin.platforms.length > 0 ? plugin.platforms.join('/') : t('全平台')}
              </small>
              <small>{t('权限：{list}', { list: permissionsText(plugin) })}</small>
              {capabilityNames(plugin.id).length > 0 && (
                <small>
                  {t('能力：{list}', {
                    list: capabilityNames(plugin.id).join(uiListSeparator()),
                  })}
                </small>
              )}
              <small>{trustText(plugin.trustTier, plugin.publisher)}</small>
              {sourceText(plugin) && <small>{sourceText(plugin)}</small>}
              <PluginStatusLine status={statuses.find((status) => status.id === plugin.id)} />
              {plugin.previousVersion && (
                <small>
                  {t('保留上一版本 {version}，可回滚', { version: plugin.previousVersion })}
                </small>
              )}
              {plugin.error && (
                <small className="settings-plugin-broken">
                  {t('无法读取：{error}', { error: plugin.error })}
                </small>
              )}
            </div>
            <div
              className="settings-plugin-actions"
              style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}
            >
              {plugin.source?.type === 'git' && !plugin.error && (
                <button
                  type="button"
                  className="dialog-button"
                  disabled={busy}
                  onClick={() => void checkGitUpdate(plugin)}
                >
                  {t('检查更新')}
                </button>
              )}
              <button
                type="button"
                className="dialog-button"
                disabled={busy}
                onClick={() => void reloadOne(plugin)}
              >
                {t('重载')}
              </button>
              <button
                type="button"
                className="dialog-button"
                disabled={busy}
                onClick={() =>
                  setDiagnosticsFor((current) => (current === plugin.id ? null : plugin.id))
                }
              >
                {t(diagnosticsFor === plugin.id ? '收起运行记录' : '运行记录')}
              </button>
              {plugin.previousVersion && !plugin.error && (
                <button
                  type="button"
                  className="dialog-button"
                  disabled={busy}
                  onClick={() => void rollback(plugin)}
                >
                  {t('回滚')}
                </button>
              )}
              <button
                type="button"
                className="dialog-button danger"
                disabled={busy}
                onClick={() => void uninstall(plugin)}
              >
                {t('卸载')}
              </button>
            </div>
          </div>
          {diagnosticsFor === plugin.id && <PluginDiagnosticsPanel pluginId={plugin.id} />}
        </Fragment>
      ))}

      {orphans.length > 0 && (
        <div className="settings-plugin-orphans">
          <div className="settings-plugin-head">
            <h4>{t('已卸载插件的数据')}</h4>
          </div>
          <p className="settings-capabilities-note">
            {t('这些数据默认保留，确认不再需要后可删除。')}
          </p>
          {orphans.map((item) => (
            <div key={item.id} className="settings-plugin-row">
              <div className="settings-plugin-meta">
                <strong>{item.id}</strong>
                <small>{t('占用 {size}', { size: sizeText(item.bytes) })}</small>
              </div>
              <div className="settings-plugin-actions">
                <button
                  type="button"
                  className="dialog-button danger"
                  disabled={busy}
                  onClick={() => void removeOrphan(item.id)}
                >
                  {t('删除数据')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {candidate && (
        <div className="settings-plugin-consent">
          <h4>{t(candidate.change === 'refresh' ? '确认同步' : '确认安装')}</h4>
          <p>
            {pluginUiName(candidate.inspected.manifest, candidate.inspected.manifest.name)}{' '}
            {candidate.inspected.manifest.version}
            {' · '}
            {t(executionLabel(candidate.inspected.manifest.execution ?? 'builtin'))}
          </p>
          <p className="settings-capabilities-note">{changeText(candidate)}</p>
          {candidate.git && (
            <p className="settings-capabilities-note">
              {t('Git · {url} @ {commit} · {subdir}', {
                url: candidate.git.url,
                commit: candidate.git.commit.slice(0, 7),
                subdir: candidate.git.subdir || t('仓库根目录'),
              })}
            </p>
          )}
          {candidate.local && (
            <p className="settings-capabilities-note settings-plugin-path">
              {t('本地目录 · {path}', {
                path: localPathText(candidate.local.path, candidate.local.subdir),
              })}
            </p>
          )}
          <p className="settings-capabilities-note">
            {t(
              candidate.origin === 'zip'
                ? '{id} · 包大小 {size}KB · {count} 个文件'
                : candidate.origin === 'local'
                  ? '{id} · 本地源码 · {count} 个文件'
                  : '{id} · 源码 {size}KB · {count} 个文件',
              {
                id: candidate.inspected.manifest.id,
                size: (candidate.inspected.packageBytes / 1024).toFixed(0),
                count: candidate.inspected.fileCount,
              },
            )}
          </p>
          {candidate.local && (
            <p className="settings-capabilities-note">
              {t('摘要：manifest {manifest} · 内容 {content}', {
                manifest: candidate.local.manifestSha256.slice(0, 8),
                content: candidate.local.contentDigest.slice(0, 8),
              })}
            </p>
          )}
          <p className="settings-capabilities-note">
            {trustText(candidate.inspected.trustTier, candidate.inspected.publisher)}
          </p>
          {candidate.previous && candidate.previous.trustTier !== candidate.inspected.trustTier && (
            <p className="settings-plugin-attention">
              {t('信任等级：{from} → {to}', {
                from: candidate.previous.trustTier,
                to: candidate.inspected.trustTier,
              })}
            </p>
          )}
          <p className="settings-capabilities-note">
            {t('权限：{list}', {
              list:
                [
                  ...candidate.inspected.manifest.permissions.required,
                  ...(candidate.inspected.manifest.permissions.optional ?? []),
                ].join('、') || t('无'),
            })}
          </p>
          {capabilityNamesOf(candidate.inspected.manifest).length > 0 && (
            <p className="settings-capabilities-note">
              {t('提供的能力：{list}', {
                list: capabilityNamesOf(candidate.inspected.manifest).join('、'),
              })}
            </p>
          )}
          {candidate.addedPermissions.length > 0 && (
            <p className="settings-plugin-attention">
              {t('新增权限：{list}', { list: candidate.addedPermissions.join('、') })}
            </p>
          )}
          {capabilityDiff && (
            <>
              {capabilityDiff.addedTools.length > 0 && (
                <p className="settings-capabilities-note">
                  {t('新增能力：{list}', {
                    list: catalogNamesOf(
                      candidate.inspected.manifest,
                      'tools',
                      capabilityDiff.addedTools,
                    ),
                  })}
                </p>
              )}
              {capabilityDiff.removedTools.length > 0 && (
                <p className="settings-capabilities-note">
                  {t('移除能力：{list}', {
                    list: catalogNamesOf(
                      installedManifest(candidate.inspected.manifest.id),
                      'tools',
                      capabilityDiff.removedTools,
                    ),
                  })}
                </p>
              )}
              {capabilityDiff.assistantTools.length > 0 && (
                <p className="settings-plugin-attention">
                  {t('新增开放给助手：{list}', {
                    list: catalogNamesOf(
                      candidate.inspected.manifest,
                      'tools',
                      capabilityDiff.assistantTools,
                    ),
                  })}
                </p>
              )}
              {capabilityDiff.writeTools.length > 0 && (
                <p className="settings-plugin-attention">
                  {t('由只读变为写入：{list}', {
                    list: catalogNamesOf(
                      candidate.inspected.manifest,
                      'tools',
                      capabilityDiff.writeTools,
                    ),
                  })}
                </p>
              )}
              {capabilityDiff.addedSkills.length > 0 && (
                <p className="settings-capabilities-note">
                  {t('新增技能：{list}', {
                    list: catalogNamesOf(
                      candidate.inspected.manifest,
                      'skills',
                      capabilityDiff.addedSkills,
                    ),
                  })}
                </p>
              )}
              {capabilityDiff.removedSkills.length > 0 && (
                <p className="settings-capabilities-note">
                  {t('移除技能：{list}', {
                    list: catalogNamesOf(
                      installedManifest(candidate.inspected.manifest.id),
                      'skills',
                      capabilityDiff.removedSkills,
                    ),
                  })}
                </p>
              )}
            </>
          )}
          {candidate.dependencyChanges.length > 0 && (
            <p className="settings-capabilities-note">
              {t('依赖变化：{list}', {
                list: candidate.dependencyChanges
                  .map((item) => `${item.id} ${item.from ?? '—'} → ${item.to ?? '—'}`)
                  .join('、'),
              })}
            </p>
          )}
          {candidate.warnings.map((item) => (
            <p key={item} className="settings-plugin-attention">
              {t(item)}
            </p>
          ))}
          {candidate.errors.map((item) => (
            <p key={item} className="settings-plugin-broken">
              {t(item)}
            </p>
          ))}
          <div className="settings-plugin-actions">
            <button
              type="button"
              className="dialog-button"
              disabled={busy}
              onClick={() => void discardCandidate()}
            >
              {t('取消')}
            </button>
            <button
              type="button"
              className="dialog-button primary"
              disabled={busy || candidate.errors.length > 0}
              onClick={() => void confirmInstall()}
            >
              {candidate.change === 'upgrade'
                ? t('确认升级')
                : candidate.change === 'downgrade'
                  ? t('确认降级')
                  : candidate.change === 'refresh'
                    ? t('确认同步')
                    : t('确认安装')}
            </button>
          </div>
        </div>
      )}

      {startupError && (
        <div className="dialog-error" role="alert">
          {t('启动时插件加载失败：{error}', { error: startupError })}
          <button
            type="button"
            className="dialog-button"
            disabled={busy}
            onClick={() => void reload()}
          >
            {t('重试')}
          </button>
        </div>
      )}
      {error && (
        <div className="dialog-error" role="alert">
          {error}
        </div>
      )}
      {notice && <p className="settings-capabilities-note">{notice}</p>}
    </div>
  )
}

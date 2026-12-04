import type { PluginManifest } from '@glossa/plugin-api'
import { inspectGitCandidate } from './plugin-install-candidate.ts'
import type {
  GitPluginCandidate,
  GitRepoInspection,
  InstallCandidate,
  InstalledPlugin,
} from './plugin-install-types.ts'

/** 同一 Git 仓库 + ref 下安装的插件；一次 clone 即可检查全部更新。 */
export interface GitUpdateGroup {
  key: string
  url: string
  ref: string
  plugins: InstalledPlugin[]
}

/**
 * 按来源 url 与 ref 归并 Git 来源插件，保持已安装顺序。
 * ref 与界面展示一致：未记录时视为 HEAD。
 */
export const groupInstalledGitPlugins = (plugins: InstalledPlugin[]): GitUpdateGroup[] => {
  const groups = new Map<string, GitUpdateGroup>()
  for (const plugin of plugins) {
    const source = plugin.source
    if (source?.type !== 'git') continue
    if (typeof source.url !== 'string' || source.url.trim() === '') continue
    const url = source.url
    const ref = source.ref ?? 'HEAD'
    const key = `${url}||${ref}`
    const group = groups.get(key)
    if (group) {
      group.plugins.push(plugin)
    } else {
      groups.set(key, { key, url, ref, plugins: [plugin] })
    }
  }
  return [...groups.values()]
}

export type GitUpdateState = 'update' | 'current' | 'missing'

export interface GitRepoUpdateItem {
  plugin: InstalledPlugin
  match: GitPluginCandidate | null
  candidate: InstallCandidate | null
  state: GitUpdateState
}

/**
 * 把一次仓库检查结果落到组内每个插件：
 * 仓库里找不到同 id 候选记为 missing；提交或版本有变化记为 update。
 * 同提交同时带「无需重复安装」错误时仍属于 current，由 UI 决定是否可刷新。
 */
export const summarizeRepoUpdates = (
  repo: GitRepoInspection,
  group: GitUpdateGroup,
  manifestOf: (pluginId: string) => PluginManifest | undefined,
): GitRepoUpdateItem[] =>
  group.plugins.map((plugin) => {
    const match = repo.candidates.find((item) => item.manifest.id === plugin.id) ?? null
    if (!match) {
      return { plugin, match: null, candidate: null, state: 'missing' }
    }
    const candidate = inspectGitCandidate(repo, match, group.plugins, manifestOf(plugin.id))
    const changed =
      repo.commit !== plugin.source?.commit || match.manifest.version !== plugin.version
    return { plugin, match, candidate, state: changed ? 'update' : 'current' }
  })

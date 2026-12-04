import {
  HOST_VERSION,
  compareVersions,
  executionOf,
  satisfiesRange,
  supportsPlatform,
  validateManifest,
  type ExecutionSurface,
  type Platform,
  type PluginManifest,
} from '@glossa/plugin-api'
import { translate } from './i18n/catalog.ts'
import type {
  CapabilityDiff,
  CatalogEntryRef,
  GitPluginCandidate,
  GitRepoInspection,
  InspectedPluginPackage,
  InstallCandidate,
  InstalledPlugin,
  LocalPluginCandidate,
  LocalRepoInspection,
  PluginChangeKind,
  PluginPublisher,
} from './plugin-install-types.ts'

/** 桌面安装界面只在三桌面端出现；移动端的 zip 导入入口尚未开放。 */
const currentPlatform = (): Platform => {
  const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent
  if (/Mac/i.test(agent)) return 'macos'
  if (/Win/i.test(agent)) return 'windows'
  return 'linux'
}

const permissionListOf = (permissions: { required: string[]; optional?: string[] }): string[] => [
  ...permissions.required,
  ...(permissions.optional ?? []),
]

const permissionList = (manifest: PluginManifest): string[] =>
  permissionListOf(manifest.permissions)

const executionAllowed = (execution: ExecutionSurface): boolean => {
  if (execution === 'builtin') return false
  if (execution === 'data') return true
  return currentPlatform() !== 'ios' && currentPlatform() !== 'android'
}

const dependencyErrors = (manifest: PluginManifest, installed: InstalledPlugin[]): string[] => {
  const errors: string[] = []
  for (const [id, range] of Object.entries(manifest.dependencies?.plugins ?? {})) {
    if (id === manifest.id) continue
    const existing = installed.find((plugin) => plugin.id === id)
    if (!existing) {
      errors.push(`缺少依赖 ${id} ${range}`)
    } else if (!satisfiesRange(range, existing.version)) {
      errors.push(`依赖 ${id} ${existing.version} 不满足 ${range}`)
    }
  }
  return errors
}

/** 已装插件对候选 id 的依赖：新版本不满足时禁止安装，避免装载计划断链。 */
const reverseDependencyErrors = (
  manifest: PluginManifest,
  installed: InstalledPlugin[],
): string[] => {
  const errors: string[] = []
  for (const other of installed) {
    if (other.id === manifest.id) continue
    const range = other.dependencies?.plugins?.[manifest.id]
    if (!range || satisfiesRange(range, manifest.version)) continue
    errors.push(
      `已安装插件 ${other.id} 依赖 ${manifest.id} ${range}，候选版本 ${manifest.version} 不满足`,
    )
  }
  return errors
}

const publisherLabel = (publisher: PluginPublisher): string =>
  `${publisher.name ?? publisher.keyId} (${publisher.fingerprint})`

const samePublisher = (left: PluginPublisher, right: PluginPublisher): boolean =>
  left.keyId === right.keyId && left.fingerprint === right.fingerprint

/** TOFU 记录的公钥变化意味着换了发布者，必须先人工确认再安装。 */
const publisherErrors = (
  inspected: InspectedPluginPackage,
  existing: InstalledPlugin | undefined,
): string[] => {
  if (!existing?.publisher || !inspected.publisher) return []
  if (samePublisher(existing.publisher, inspected.publisher)) return []
  return [
    `发布者公钥已变更（${publisherLabel(existing.publisher)} → ${publisherLabel(inspected.publisher)}）；确认来源后先卸载旧版本再安装`,
  ]
}

const TRUST_RANK: Record<string, number> = { verified: 3, tofu: 2, dev: 1 }

const trustRank = (tier: string): number => TRUST_RANK[tier] ?? TRUST_RANK.tofu

const classifyChange = (
  manifest: PluginManifest,
  existing: InstalledPlugin | undefined,
  commit: string | undefined,
  local: InstallCandidateOptions['local'],
): { change: PluginChangeKind; errors: string[] } => {
  if (!existing) return { change: 'install', errors: [] }
  const order = compareVersions(manifest.version, existing.version)
  if (order === null) {
    return {
      change: 'upgrade',
      errors: [`已安装版本 ${existing.version} 无法与 ${manifest.version} 比较`],
    }
  }
  if (order === 0) {
    if (local) {
      const source = existing.source
      // 本地目录没有版本号可涨，同版本换路径或改内容按「同步」处理；其余来源仍要求先卸载。
      if (source?.type !== 'git' && source?.type !== 'local') {
        return {
          change: 'reinstall',
          errors: [`同版本 ${manifest.version} 已安装；如需重装请先卸载`],
        }
      }
      const sameDir =
        source?.type === 'local' &&
        source.path === local.path &&
        (source.subdir ?? '') === local.subdir
      if (sameDir && existing.contentDigest && existing.contentDigest === local.contentDigest) {
        return {
          change: 'refresh',
          errors: ['已是该本地目录的当前内容，无需重新安装'],
        }
      }
      return { change: 'refresh', errors: [] }
    }
    const existingCommit = existing.source?.type === 'git' ? existing.source.commit : undefined
    if (commit && existingCommit) {
      if (commit === existingCommit) {
        return {
          change: 'refresh',
          errors: [`已安装提交 ${commit.slice(0, 7)}，无需重复安装`],
        }
      }
      return { change: 'refresh', errors: [] }
    }
    return {
      change: 'reinstall',
      errors: [`同版本 ${manifest.version} 已安装；如需重装请先卸载`],
    }
  }
  return { change: order > 0 ? 'upgrade' : 'downgrade', errors: [] }
}

const dependencyChangesOf = (
  manifest: PluginManifest,
  previous: Record<string, string>,
): Array<{ id: string; from: string | null; to: string | null }> => {
  const next = manifest.dependencies?.plugins ?? {}
  const changes: Array<{ id: string; from: string | null; to: string | null }> = []
  for (const [id, range] of Object.entries(next)) {
    if (previous[id] !== range) changes.push({ id, from: previous[id] ?? null, to: range })
  }
  for (const [id, range] of Object.entries(previous)) {
    if (!(id in next)) changes.push({ id, from: range, to: null })
  }
  return changes
}

const emptyCapabilityDiff = (): CapabilityDiff => ({
  addedTools: [],
  removedTools: [],
  assistantTools: [],
  writeTools: [],
  addedSkills: [],
  removedSkills: [],
})

interface CatalogEntryMeta {
  ref: CatalogEntryRef
  exposure: unknown
  sideEffects: unknown
}

/** 清单由外部提供，contributes 里的条目可能是任意 JSON；只认字符串 id。 */
const catalogEntries = (value: unknown): CatalogEntryMeta[] => {
  if (!Array.isArray(value)) return []
  const entries: CatalogEntryMeta[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const id = record.id
    if (typeof id !== 'string') continue
    const displayName = record.displayName
    entries.push({
      ref: {
        id,
        name: typeof displayName === 'string' && displayName.trim() !== '' ? displayName : id,
      },
      exposure: record.exposure,
      sideEffects: record.sideEffects,
    })
  }
  return entries
}

const byId = (entries: CatalogEntryMeta[]): Map<string, CatalogEntryMeta> => {
  const map = new Map<string, CatalogEntryMeta>()
  for (const entry of entries) {
    if (!map.has(entry.ref.id)) map.set(entry.ref.id, entry)
  }
  return map
}

const catalogRefs = (value: unknown, keep: (id: string) => boolean): CatalogEntryRef[] =>
  catalogEntries(value)
    .filter((entry) => keep(entry.ref.id))
    .map((entry) => entry.ref)

/**
 * 同一权限下的能力面变化：新增/移除的工具与技能、新开放给助手的工具、
 * 从只读变为写入的工具。首次安装没有什么可比，返回全空。
 */
const capabilityDiffOf = (
  manifest: PluginManifest,
  previous: PluginManifest | undefined,
): CapabilityDiff => {
  if (!previous) return emptyCapabilityDiff()
  const previousTools = byId(catalogEntries(previous.contributes?.tools))
  const nextToolEntries = catalogEntries(manifest.contributes?.tools)
  const nextTools = byId(nextToolEntries)
  const previousSkills = byId(catalogEntries(previous.contributes?.skills))
  const nextSkills = byId(catalogEntries(manifest.contributes?.skills))
  const diff: CapabilityDiff = {
    ...emptyCapabilityDiff(),
    addedTools: nextToolEntries
      .filter((entry) => !previousTools.has(entry.ref.id))
      .map((entry) => entry.ref),
    removedTools: [...previousTools.values()]
      .filter((entry) => !nextTools.has(entry.ref.id))
      .map((entry) => entry.ref),
    assistantTools: nextToolEntries
      .filter((entry) => {
        const before = previousTools.get(entry.ref.id)
        return (
          before !== undefined && before.exposure !== 'assistant' && entry.exposure === 'assistant'
        )
      })
      .map((entry) => entry.ref),
    writeTools: nextToolEntries
      .filter((entry) => {
        const before = previousTools.get(entry.ref.id)
        if (before === undefined) return false
        const wasReadOnly = before.sideEffects === undefined || before.sideEffects === 'none'
        const writes = entry.sideEffects !== undefined && entry.sideEffects !== 'none'
        return wasReadOnly && writes
      })
      .map((entry) => entry.ref),
  }
  diff.addedSkills = catalogRefs(manifest.contributes?.skills, (id) => !previousSkills.has(id))
  diff.removedSkills = catalogRefs(previous.contributes?.skills, (id) => !nextSkills.has(id))
  return diff
}

/** 不阻止安装但必须在确认面板出现的变化。 */
const changeWarnings = (
  inspected: InspectedPluginPackage,
  existing: InstalledPlugin | undefined,
  origin: 'zip' | 'git' | 'local',
): string[] => {
  if (!existing) return []
  const warnings: string[] = []
  const execution = executionOf(inspected.manifest)
  if (execution !== existing.execution) {
    warnings.push(`执行面从 ${existing.execution} 变为 ${execution}`)
  }
  if (trustRank(inspected.trustTier) < trustRank(existing.trustTier)) {
    warnings.push(`信任等级从 ${existing.trustTier} 降为 ${inspected.trustTier}`)
  }
  // Git 与本地来源天然未签名，发布者变化不是有效信号。
  if (origin === 'zip') {
    if (!existing.publisher && inspected.publisher) {
      warnings.push(`新版本带有发布者签名：${publisherLabel(inspected.publisher)}`)
    }
    if (existing.publisher && !inspected.publisher) {
      warnings.push('新版本未签名，不再绑定原发布者')
    }
  }
  const existingOrigin =
    existing.source?.type === 'git' ? 'git' : existing.source?.type === 'local' ? 'local' : 'zip'
  if (existingOrigin !== origin) {
    warnings.push(`安装来源从 ${existingOrigin} 变为 ${origin}`)
  }
  if (compareVersions(inspected.manifest.version, existing.version) === -1) {
    warnings.push(`将降级到较早版本 ${inspected.manifest.version}`)
  }
  return warnings
}

export interface InstallCandidateOptions {
  origin?: 'zip' | 'git' | 'local'
  git?: { url: string; ref: string; commit: string; subdir: string }
  local?: {
    path: string
    subdir: string
    manifestSha256: string
    contentDigest: string
  }
  /** 已安装版本的清单；用于比较工具与技能差异。 */
  previousManifest?: PluginManifest
}

export const inspectInstallCandidate = (
  inspected: InspectedPluginPackage,
  installed: InstalledPlugin[],
  options: InstallCandidateOptions = {},
): InstallCandidate => {
  const origin = options.origin ?? 'zip'
  const errors: string[] = []
  const manifest = inspected.manifest
  const existing = installed.find((plugin) => plugin.id === manifest.id)
  const { change, errors: changeErrors } = classifyChange(
    manifest,
    existing,
    options.git?.commit,
    options.local,
  )
  errors.push(...changeErrors)

  const result = validateManifest(manifest, HOST_VERSION, {
    requireExecution: true,
  })
  if (!result.ok) errors.push(...result.errors)

  if (result.ok) {
    const execution = executionOf(manifest)
    if (!executionAllowed(execution)) {
      errors.push(translate('当前平台不允许运行该执行面'))
    }
    if (!supportsPlatform(manifest, currentPlatform())) {
      errors.push(translate('插件未声明支持当前平台 {platform}', { platform: currentPlatform() }))
    }
    if (execution === 'iframe' && !manifest.ui?.entry) {
      errors.push(translate('iframe 插件缺少 ui.entry'))
    }
    errors.push(...dependencyErrors(manifest, installed))
    errors.push(...reverseDependencyErrors(manifest, installed))
  }
  if (origin === 'zip') {
    errors.push(...publisherErrors(inspected, existing))
  }

  const granted = new Set(existing ? permissionListOf(existing.permissions) : [])
  const addedPermissions = permissionList(manifest).filter((permission) => !granted.has(permission))
  return {
    inspected,
    origin,
    git: options.git ?? null,
    local: options.local
      ? {
          path: options.local.path,
          subdir: options.local.subdir,
          manifestSha256: options.local.manifestSha256,
          contentDigest: options.local.contentDigest,
        }
      : null,
    change,
    previous: existing
      ? {
          version: existing.version,
          execution: existing.execution,
          trustTier: existing.trustTier,
          publisher: existing.publisher,
          dependencies: existing.dependencies?.plugins ?? {},
          commit: existing.source?.type === 'git' ? (existing.source.commit ?? null) : null,
          contentDigest: existing.contentDigest ?? null,
        }
      : null,
    addedPermissions,
    capabilityDiff: capabilityDiffOf(manifest, options.previousManifest),
    dependencyChanges: dependencyChangesOf(manifest, existing?.dependencies?.plugins ?? {}),
    warnings: changeWarnings(inspected, existing, origin),
    errors,
  }
}

/** Git 候选没有 zip 包摘要，用仓库提交与目录内容摘要代替完整性凭据。 */
export const inspectGitCandidate = (
  repo: GitRepoInspection,
  candidate: GitPluginCandidate,
  installed: InstalledPlugin[],
  previousManifest?: PluginManifest,
): InstallCandidate => {
  const inspected: InspectedPluginPackage = {
    requestId: repo.requestId,
    manifest: candidate.manifest,
    manifestSha256: candidate.manifestSha256,
    packageSha256: repo.commit,
    packageBytes: candidate.totalBytes,
    totalBytes: candidate.totalBytes,
    fileCount: candidate.fileCount,
    createdAt: repo.createdAt,
    trustTier: 'dev',
    publisher: null,
  }
  return inspectInstallCandidate(inspected, installed, {
    origin: 'git',
    git: {
      url: repo.url,
      ref: repo.gitRef,
      commit: repo.commit,
      subdir: candidate.subdir,
    },
    previousManifest,
  })
}

/** 本地候选没有暂存区与提交号；内容摘要同时充当完整性凭据与刷新依据。 */
export const inspectLocalCandidate = (
  repo: LocalRepoInspection,
  candidate: LocalPluginCandidate,
  installed: InstalledPlugin[],
  previousManifest?: PluginManifest,
): InstallCandidate => {
  const inspected: InspectedPluginPackage = {
    requestId: '',
    manifest: candidate.manifest,
    manifestSha256: candidate.manifestSha256,
    packageSha256: candidate.contentDigest,
    packageBytes: candidate.totalBytes,
    totalBytes: candidate.totalBytes,
    fileCount: candidate.fileCount,
    createdAt: Date.now(),
    trustTier: 'dev',
    publisher: null,
  }
  return inspectInstallCandidate(inspected, installed, {
    origin: 'local',
    local: {
      path: repo.path,
      subdir: candidate.subdir,
      manifestSha256: candidate.manifestSha256,
      contentDigest: candidate.contentDigest,
    },
    previousManifest,
  })
}

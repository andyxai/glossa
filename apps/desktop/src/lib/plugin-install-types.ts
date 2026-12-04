import type { ExecutionSurface, Platform, PluginManifest } from '@glossa/plugin-api'

export interface InspectedPluginPackage {
  requestId: string
  manifest: PluginManifest
  manifestSha256: string
  packageSha256: string
  packageBytes: number
  totalBytes: number
  fileCount: number
  createdAt: number
  trustTier: string
  publisher: PluginPublisher | null
}

export interface PluginPublisher {
  keyId: string
  name: string | null
  fingerprint: string
}

export interface InstalledPlugin {
  id: string
  version: string
  previousVersion: string | null
  name: string
  packageName: string | null
  execution: ExecutionSurface
  platforms: Platform[]
  entry: string | null
  permissions: { required: string[]; optional: string[] }
  resources: Array<{ id: string; kind?: string; defaultEnabled?: boolean }>
  /** 清单声明的插件间依赖；旧锁文件缺省为空。 */
  dependencies: { plugins?: Record<string, string>; capabilities?: string[] }
  root: string
  source: {
    type?: string
    path?: string
    url?: string
    ref?: string
    commit?: string
    subdir?: string
  } | null
  /** 本地来源的内容摘要；用于判断同版本是否真的发生了变化。 */
  contentDigest?: string | null
  installedAt: string | null
  trustTier: string
  publisher: PluginPublisher | null
  error: string | null
}

/** 同一 id 再次安装时相对已装版本的变化；refresh 指同版本同步到新提交。 */
export type PluginChangeKind = 'install' | 'upgrade' | 'downgrade' | 'reinstall' | 'refresh'

export interface GitPluginCandidate {
  /** 相对仓库根的目录；空串表示仓库根。 */
  subdir: string
  manifest: PluginManifest
  manifestSha256: string
  totalBytes: number
  fileCount: number
}

export interface SkippedGitCandidate {
  subdir: string
  reason: string
}

export interface GitRepoInspection {
  requestId: string
  url: string
  gitRef: string
  commit: string
  createdAt: number
  candidates: GitPluginCandidate[]
  skipped: SkippedGitCandidate[]
}

/** 本地目录候选：没有暂存区与提交号，只有可复核的 manifest 与内容摘要。 */
export interface LocalPluginCandidate {
  /** 相对所选目录的子目录；空串表示所选目录本身。 */
  subdir: string
  manifest: PluginManifest
  manifestSha256: string
  contentDigest: string
  totalBytes: number
  fileCount: number
}

export interface LocalRepoInspection {
  /** Rust 侧 canonicalize 后的绝对路径。 */
  path: string
  candidates: LocalPluginCandidate[]
  skipped: SkippedGitCandidate[]
}

/** 安装确认面板展示能力/技能时只需 id 与显示名。 */
export interface CatalogEntryRef {
  id: string
  name: string
}

/** 同一权限下仍需提示用户的能力面变化；首次安装全部为空。 */
export interface CapabilityDiff {
  addedTools: CatalogEntryRef[]
  removedTools: CatalogEntryRef[]
  /** 已存在、本次新声明 exposure: "assistant" 的工具。 */
  assistantTools: CatalogEntryRef[]
  /** 已存在、从只读变为写入（sideEffects 由 none 变为非 none）的工具。 */
  writeTools: CatalogEntryRef[]
  addedSkills: CatalogEntryRef[]
  removedSkills: CatalogEntryRef[]
}

export interface InstallCandidate {
  inspected: InspectedPluginPackage
  /** 安装来源；Git 来源按提交刷新，本地来源按目录内容刷新，都不参与发布者签名校验。 */
  origin: 'zip' | 'git' | 'local'
  git: { url: string; ref: string; commit: string; subdir: string } | null
  /** 本地目录来源；界面显示路径并用于提交时复核。 */
  local: {
    path: string
    subdir: string
    manifestSha256: string
    contentDigest: string
  } | null
  change: PluginChangeKind
  /** 已安装版本的对照信息；首次安装为 null。 */
  previous: {
    version: string
    execution: ExecutionSurface
    trustTier: string
    publisher: PluginPublisher | null
    dependencies: Record<string, string>
    /** 已安装版本来自 Git 时的提交号。 */
    commit: string | null
    /** 已安装版本来自本地目录时的内容摘要。 */
    contentDigest: string | null
  } | null
  /** 与已安装版本相比新增的权限；空数组表示无提权。 */
  addedPermissions: string[]
  /** 与已安装版本相比工具与技能的变化；首次安装全空。 */
  capabilityDiff: CapabilityDiff
  /** 新增、调整或移除的依赖，安装前展示。 */
  dependencyChanges: Array<{ id: string; from: string | null; to: string | null }>
  /** 不阻止安装但需要用户知晓的变化：信任降级、执行面变化等。 */
  warnings: string[]
  /** 可安装的校验结论；非空时禁止提交。 */
  errors: string[]
}

/** 已卸载插件留下的数据目录；卸载默认保留用户资产，由用户决定何时清理。 */
export interface PluginOrphanData {
  id: string
  bytes: number
}

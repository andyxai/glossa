import { invoke } from '@tauri-apps/api/core'
import { isDesktopShell } from './api.ts'
import { artifactExportExtension, renderArtifactExport } from './artifact-export.ts'
import { translate } from './i18n/catalog.ts'

/** 产物草稿的归属；book/project 由宿主校验存在性，plugin 只能是当前插件。 */
export interface ArtifactOwner {
  kind: 'book' | 'project' | 'library' | 'plugin'
  id?: string | null
}

export interface ArtifactProposalInput {
  pluginId: string
  pluginVersion: string
  kind: string
  title: string
  owner: ArtifactOwner
  content: unknown
  contentSchema: { id: string; version: number }
  fallbackMediaType: 'text/markdown' | 'text/plain'
  fallback: string
  evidenceRefs?: string[]
  skillRef?: string | null
  runId?: string | null
}

export interface ArtifactProposal {
  id: string
  pluginId: string
  pluginVersion: string
  kind: string
  title: string
  ownerKind: ArtifactOwner['kind']
  ownerId?: string | null
  contentSchemaId: string
  contentSchemaVersion: number
  content: unknown
  fallbackMediaType: 'text/markdown' | 'text/plain'
  fallback: string
  evidenceRefs: string[]
  skillRef?: string | null
  runId?: string | null
  /** 宿主按草稿内容计算的哈希；用户确认与插件回读都以它绑定同一份内容。 */
  inputHash: string
  revision: string
  status: 'draft' | 'commit_requested' | 'committed' | 'discarded'
  artifactId?: string | null
  createdAt: number
  updatedAt: number
}

export interface Artifact {
  id: string
  kind: string
  title: string
  ownerKind: ArtifactOwner['kind']
  ownerId?: string | null
  revision: string
  contentSchemaId: string
  contentSchemaVersion: number
  content: unknown
  fallbackMediaType: 'text/markdown' | 'text/plain'
  fallback: string
  provenance: unknown
  publication: 'draft' | 'published' | 'archived'
  freshness: 'current' | 'stale' | 'unknown'
  pluginId: string
  proposalId?: string | null
  createdAt: number
  updatedAt: number
}

export const proposeArtifact = async (input: ArtifactProposalInput): Promise<ArtifactProposal> =>
  invoke<ArtifactProposal>('artifact_proposal_propose', { input })

export const getArtifactProposal = async (
  pluginId: string,
  id: string,
): Promise<ArtifactProposal | null> => {
  if (!isDesktopShell()) return null
  return invoke<ArtifactProposal | null>('artifact_proposal_get', { pluginId, id })
}

export const listArtifactProposals = async (
  input: {
    pluginId?: string
    statuses?: ArtifactProposal['status'][]
    limit?: number
  } = {},
): Promise<ArtifactProposal[]> => {
  if (!isDesktopShell()) return []
  return invoke<ArtifactProposal[]>('artifact_proposal_list', {
    pluginId: input.pluginId ?? null,
    statuses: input.statuses ?? [],
    limit: input.limit ?? 100,
  })
}

export const requestArtifactCommit = async (
  pluginId: string,
  id: string,
  expectedRevision: string,
): Promise<ArtifactProposal> =>
  invoke<ArtifactProposal>('artifact_proposal_request_commit', {
    pluginId,
    id,
    expectedRevision,
  })

/** 仅限宿主确认入口调用：用户点击保存后以草稿的 revision + inputHash 提交。 */
export const commitArtifactProposal = async (
  proposal: Pick<ArtifactProposal, 'id' | 'pluginId' | 'revision' | 'inputHash'>,
): Promise<ArtifactProposal> =>
  invoke<ArtifactProposal>('artifact_proposal_commit', {
    pluginId: proposal.pluginId,
    id: proposal.id,
    expectedRevision: proposal.revision,
    inputHash: proposal.inputHash,
  })

export const discardArtifactProposal = async (pluginId: string, id: string): Promise<boolean> =>
  invoke<boolean>('artifact_proposal_discard', { pluginId, id })

export const listArtifacts = async (limit = 100): Promise<Artifact[]> => {
  if (!isDesktopShell()) return []
  return invoke<Artifact[]>('artifact_list', { limit })
}

/** 人工编辑已发布产物：旧版本归档，本次内容成为新 revision。 */
export const reviseArtifact = async (
  artifact: Pick<Artifact, 'id' | 'revision'>,
  fallback: string,
): Promise<Artifact> =>
  invoke<Artifact>('artifact_revise', {
    id: artifact.id,
    expectedRevision: artifact.revision,
    fallback,
  })

export interface ArtifactEvent {
  seq: number
  artifactId?: string | null
  proposalId?: string | null
  event: 'committed' | 'discarded' | 'marked_stale' | 'revised'
  reason?: string | null
  at: number
}

/** 发布、丢弃与过期标记的审计记录；按 seq 倒序返回。 */
export const listArtifactEvents = async (
  input: { artifactId?: string; limit?: number } = {},
): Promise<ArtifactEvent[]> => {
  if (!isDesktopShell()) return []
  return invoke<ArtifactEvent[]>('artifact_events', {
    artifactId: input.artifactId ?? null,
    limit: input.limit ?? 50,
  })
}

const fileStem = (value: string): string =>
  value.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'artifact'

/**
 * 已发布产物是宿主资产：用户可把它导出为文本，
 * 不依赖插件仍启用，也不经过插件的任何代码。
 */
export const exportArtifact = async (artifact: Artifact): Promise<string | null> => {
  if (!isDesktopShell()) return null
  const { save } = await import('@tauri-apps/plugin-dialog')
  const extension = artifactExportExtension(artifact.fallbackMediaType)
  const path = await save({
    defaultPath: `${fileStem(artifact.title)}.${extension}`,
    filters: [{ name: translate('插件产物'), extensions: [extension] }],
  })
  if (!path) return null
  await invoke('write_text_file', { path, content: renderArtifactExport(artifact) })
  return path
}

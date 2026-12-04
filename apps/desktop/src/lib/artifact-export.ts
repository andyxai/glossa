import type { Artifact } from './artifacts.ts'
import { translate } from './i18n/catalog.ts'

/** 导出扩展名跟随产物自身的 fallback 媒体类型，不读 content schema。 */
export const artifactExportExtension = (mediaType: Artifact['fallbackMediaType']): 'md' | 'txt' =>
  mediaType === 'text/markdown' ? 'md' : 'txt'

/**
 * 导出文本保留类型、插件、版本、归属与过期状态：
 * 文件离开宿主后仍能说明自己从哪来，而不只是正文。
 */
export const renderArtifactExport = (artifact: Artifact): string => {
  const owner = artifact.ownerId
    ? `${artifact.ownerKind} · ${artifact.ownerId}`
    : artifact.ownerKind
  const lines = [
    `# ${artifact.title}`,
    '',
    `> ${[artifact.kind, artifact.pluginId, `v${artifact.revision}`].join(' · ')}`,
    `> ${owner} · ${new Date(artifact.createdAt).toISOString()}`,
  ]
  if (artifact.freshness === 'stale') {
    lines.push(`> ${translate('来源已更新，内容可能过期')}`)
  }
  lines.push('', '---', '', artifact.fallback)
  return lines.join('\n')
}

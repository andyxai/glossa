/**
 * 领域面板共用的小工具：文案表、规则解析、时间与文件下载。
 * 只做展示层转换，不写数据库、不伪造默认值。
 */
import { currentFormattingLocale } from '../../lib/language'
import { translate } from '../../lib/i18n'
import type { DomainPageRow } from '../../lib/knowledge-api'

export type BookRole = 'core' | 'adjacent'
export type ConceptMode = 'pin' | 'exclude'
export type MasteryState = 'untested' | 'weak' | 'learning' | 'solid' | 'mastered'

/** 与 Rust `knowledge_domain.rs` 的 RELATION_TYPES 保持一致。 */
export const RELATION_TYPES = [
  '前置',
  '包含',
  '对比',
  '因果',
  '应用',
  '协作',
  '风险',
  '扩展',
] as const

export const ROLE_LABEL: Record<BookRole, string> = {
  core: '核心',
  adjacent: '邻近',
}

export const CONCEPT_MODE_LABEL: Record<ConceptMode, string> = {
  pin: '钉选',
  exclude: '排除',
}

export const PAGE_KIND_LABEL: Record<DomainPageRow['kind'], string> = {
  index: '概览',
  topic: '主题',
  comparison: '对照',
  open_questions: '待解问题',
}

export const MASTERY_LABEL: Record<MasteryState, string> = {
  untested: '未检验',
  weak: '薄弱',
  learning: '学习中',
  solid: '稳固',
  mastered: '已掌握',
}

export const MASTERY_ORDER: MasteryState[] = ['untested', 'weak', 'learning', 'solid', 'mastered']

export const messageOf = (error: unknown): string =>
  error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : translate('发生了未知错误')

export const formatDate = (millis: number): string =>
  new Date(millis).toLocaleDateString(currentFormattingLocale())

export const formatDateTime = (millis: number): string =>
  new Date(millis).toLocaleString(currentFormattingLocale(), { hour12: false })

/** 编译进度的展示层形状；与 knowledge 包的 DomainCompileProgress 同构。 */
export interface DomainCompileProgressView {
  stage: 'overview' | 'topics' | 'done'
  done: number
  total: number
}

/** 编译结果只取界面要展示的字段；jobId 与落库细节留在组合层。 */
export interface DomainCompileSummaryView {
  topics: number
  pages: number
  removedPages: number
  warnings: string[]
}

export type DomainCompileHandler = (
  domainId: string,
  onProgress?: (progress: DomainCompileProgressView) => void,
) => Promise<DomainCompileSummaryView>

export interface DomainRulesView {
  version: number | null
  max: number | null
  minEntities: number | null
  preferRelationTypes: string[]
}

const asNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

const asStringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

/**
 * 规则 JSON 由后端校验；这里只做展示用的宽松解析，解析失败返回空值。
 * 注意：当前 Rust `Domain` 返回的是 `rules` 对象而不是 `rulesJson` 字符串，
 * 因此入参允许缺省，缺省时按「未设置」展示。
 */
export const parseRules = (rulesJson: string | null | undefined): DomainRulesView => {
  const empty: DomainRulesView = {
    version: null,
    max: null,
    minEntities: null,
    preferRelationTypes: [],
  }
  if (typeof rulesJson !== 'string' || !rulesJson.trim()) return empty
  try {
    const parsed: unknown = JSON.parse(rulesJson)
    if (!parsed || typeof parsed !== 'object') return empty
    const root = parsed as Record<string, unknown>
    const topics =
      root.topics && typeof root.topics === 'object' ? (root.topics as Record<string, unknown>) : {}
    return {
      version: asNumber(root.version),
      max: asNumber(topics.max),
      minEntities: asNumber(topics.minEntities),
      preferRelationTypes: asStringList(topics.preferRelationTypes),
    }
  } catch {
    return empty
  }
}

export const buildRulesJson = (input: {
  max: number
  minEntities: number
  preferRelationTypes: string[]
}): string => {
  const topics: Record<string, unknown> = {
    max: input.max,
    minEntities: input.minEntities,
  }
  if (input.preferRelationTypes.length > 0) {
    topics.preferRelationTypes = input.preferRelationTypes
  }
  return JSON.stringify({ version: 1, topics })
}

const safeFileName = (value: string): string =>
  value.replace(/[\\/:*?"<>|]/g, '_').trim() || 'domain'

export const packFileName = (domainName: string): string =>
  `${safeFileName(domainName)}.knowledge-pack.json`

/** 导出后用浏览器下载；不依赖 Tauri 的保存对话框。 */
export const downloadTextFile = (fileName: string, text: string): void => {
  const blob = new Blob([text], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * 领域包报告的 `missingBooks` 目前类型是字符串数组，Rust 侧实际返回
 * `{ fileHash, title, readonlyMissingSource }`；两种都兼容展示。
 */
export const missingBookLabel = (item: unknown): string => {
  if (typeof item === 'string') return item
  if (item && typeof item === 'object') {
    const record = item as Record<string, unknown>
    if (typeof record.title === 'string' && record.title.trim()) return record.title
    if (typeof record.fileHash === 'string' && record.fileHash.trim()) return record.fileHash
  }
  return JSON.stringify(item)
}

export const missingBookReadonly = (item: unknown): boolean =>
  Boolean(
    item &&
    typeof item === 'object' &&
    (item as Record<string, unknown>).readonlyMissingSource === true,
  )

/**
 * 概念名的兼容读取：契约写的是 `name`，Rust 目前序列化的是 `entityName`，
 * 两者都认，避免实体名退化成 ID。
 */
export const conceptName = (row: {
  name?: string
  entityName?: string
  entityId: string
}): string => row.name || row.entityName || row.entityId

/**
 * 契约写的是 `rulesJson`，Rust `Domain` 目前序列化的是已解析的 `rules` 对象；
 * 两种都认，缺省返回 null（展示为未设置）。
 */
export const rulesJsonOf = (domain: { rulesJson?: string; rules?: unknown }): string | null => {
  if (typeof domain.rulesJson === 'string' && domain.rulesJson.trim()) return domain.rulesJson
  if (domain.rules && typeof domain.rules === 'object') {
    try {
      return JSON.stringify(domain.rules)
    } catch {
      return null
    }
  }
  return null
}

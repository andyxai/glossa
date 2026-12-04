import { type CompileDepth, type AiGateResult } from '../../services/ai/settings.ts'
import { translate } from '../../lib/i18n'
import { currentFormattingLocale } from '../../lib/language'
import {
  type ConceptCard,
  type EntitySummary,
  type CompileJob,
  type CrossBookConceptCard,
} from '../../lib/types'
import { type CompileResult } from '../../services/compile/jobs.ts'
import { entityWikiPath } from '../../services/knowledge/domain.ts'

export type Tab = 'overview' | 'wiki' | 'concepts' | 'graph'

export type KnowledgeAskDraft = {
  prompt: string
  quote?: string
  cfi?: string
  scope?: 'paragraph' | 'chapter' | 'book'
}

export const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'overview', label: '概览' },
  { id: 'wiki', label: '知识页' },
  { id: 'concepts', label: '概念' },
  { id: 'graph', label: '图谱' },
]

export const DEPTH_LABELS: Record<CompileDepth, string> = {
  quick: '快速',
  standard: '标准',
  deep: '深入',
}

export const STATUS_LABELS: Record<string, string> = {
  estimated: '已预估',
  queued: '排队中',
  running: '编译中',
  paused: '已暂停',
  completed: '已完成',
  failed: '失败',
}

export const STAGE_LABELS: Record<string, string> = {
  extract: '章节抽取',
  chunk: '切块索引',
  concepts: '概念抽取',
  merge: '实体归并',
  relations: '关系抽取',
  wiki: '知识页生成',
}

export const INCREMENTAL_MODE_LABELS: Record<string, string> = {
  none: '无需重编',
  index_only: '仅重建索引',
  incremental: '增量重编',
  full: '全量重编',
}

export const messageOf = (error: unknown): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return translate('操作失败，请重试')
}

export const gateText = (gate: AiGateResult): string => {
  switch (gate.code) {
    case 'offline':
      return translate('当前离线，恢复网络后再编译。')
    case 'not_configured':
    case 'missing_key':
      return translate(
        '尚未配置 AI 服务或 API Key，请先到设置 → AI 服务；本地模型可勾选「无需 Key」。',
      )
    case 'daily_limit':
      return translate('今日模型调用次数已达上限，可在设置 → AI 服务中调高或设为不限。')
    case 'not_desktop':
      return translate('知识库编译仅在桌面应用中可用。')
    default:
      return gate.message ?? translate('暂时无法编译。')
  }
}

export const formatVersionTime = (value: number): string =>
  new Date(value).toLocaleString(currentFormattingLocale(), { hour12: false })

export const formatVersionSize = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`

export const entityIdForWiki = (path: string, entityIds: ReadonlySet<string>) =>
  [...entityIds].find((id) => entityWikiPath(id) === path)

export const latestCards = (cards: ConceptCard[], entities: EntitySummary[]) => {
  const names = new Map(entities.map((entity) => [entity.id, entity.canonicalName]))
  const byEntity = new Map<string, ConceptCard>()
  for (const card of cards) {
    const current = byEntity.get(card.entityId)
    if (!current || card.version > current.version) byEntity.set(card.entityId, card)
  }
  return [...byEntity.values()].map((card) => ({
    ...card,
    name: names.get(card.entityId) ?? translate('未命名概念'),
  }))
}

interface ReviewConceptItem {
  entityId: string
  name: string
  type: string
  confidence: number
  sourceCfis: string[]
}

interface ReviewMergeItem {
  leftName: string
  rightName: string
  type: string
  confidence: number
  leftCfis: string[]
  rightCfis: string[]
}

export const ENTITY_TYPE_LABELS: Record<string, string> = {
  concept: '概念',
  person: '人物',
  term: '术语',
  theory: '理论',
}

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

/** 从最近一次成功任务的检查点读回待复核明细；旧任务没有该字段时返回空。 */
export const reviewOf = (
  job: CompileJob | null,
): { concepts: ReviewConceptItem[]; merges: ReviewMergeItem[] } => {
  const empty = { concepts: [], merges: [] }
  if (!job || job.status !== 'completed') return empty
  const checkpoint = job.checkpoint
  if (!checkpoint || typeof checkpoint !== 'object') return empty
  const review = (checkpoint as Record<string, unknown>).review
  if (!review || typeof review !== 'object') return empty
  const record = review as Record<string, unknown>
  const concepts = (Array.isArray(record.concepts) ? record.concepts : []).flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const value = item as Record<string, unknown>
    if (typeof value.name !== 'string') return []
    return [
      {
        entityId: typeof value.entityId === 'string' ? value.entityId : '',
        name: value.name,
        type: typeof value.type === 'string' ? value.type : 'concept',
        confidence: typeof value.confidence === 'number' ? value.confidence : 0,
        sourceCfis: stringList(value.sourceCfis),
      },
    ]
  })
  const merges = (Array.isArray(record.merges) ? record.merges : []).flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const value = item as Record<string, unknown>
    if (typeof value.leftName !== 'string' || typeof value.rightName !== 'string') return []
    return [
      {
        leftName: value.leftName,
        rightName: value.rightName,
        type: typeof value.type === 'string' ? value.type : 'concept',
        confidence: typeof value.confidence === 'number' ? value.confidence : 0,
        leftCfis: stringList(value.leftCfis),
        rightCfis: stringList(value.rightCfis),
      },
    ]
  })
  return { concepts, merges }
}

/** 从运行中任务的检查点读回抽取进度；旧任务没有该字段时返回 null。 */
export const extractProgressOf = (
  job: CompileJob | null | undefined,
): { done: number; total: number; chapterTitle: string } | null => {
  if (!job || job.status !== 'running') return null
  const checkpoint = job.checkpoint
  if (!checkpoint || typeof checkpoint !== 'object') return null
  const extract = (checkpoint as Record<string, unknown>).extract
  if (!extract || typeof extract !== 'object') return null
  const record = extract as Record<string, unknown>
  const total = typeof record.total === 'number' ? record.total : 0
  if (total <= 0) return null
  return {
    done: typeof record.done === 'number' ? record.done : 0,
    total,
    chapterTitle: typeof record.chapterTitle === 'string' ? record.chapterTitle : '',
  }
}

export const DISCARD_REASON_LABELS: Record<string, string> = {
  relation_missing_provenance: '关系缺少溯源',
  relation_zero_weight: '关系权重为零',
  relation_low_confidence: '关系置信度低',
  relation_endpoint_dropped: '关系端点不可用',
  unresolved_anchor: '出处无法回溯',
  concept_failed: '概念抽取失败',
  relation_failed: '关系抽取或校验失败',
}

/** 丢弃原因优先取本次结果，回顾历史任务时读检查点。 */
export const discardedReasonsOf = (
  outcome: CompileResult | null,
  job: CompileJob | null,
): Array<{ reason: string; count: number }> => {
  let source: unknown = outcome?.report?.discardedReasons
  if (
    !source &&
    job?.status === 'completed' &&
    job.checkpoint &&
    typeof job.checkpoint === 'object'
  ) {
    source = (job.checkpoint as Record<string, unknown>).discardedReasons
  }
  if (!source || typeof source !== 'object') return []
  return Object.entries(source as Record<string, unknown>)
    .flatMap(([reason, count]) =>
      typeof count === 'number' && count > 0 ? [{ reason, count }] : [],
    )
    .sort((left, right) => right.count - left.count)
}

export const groupCrossCards = (cards: CrossBookConceptCard[]) => {
  const groups = new Map<string, { name: string; items: CrossBookConceptCard[] }>()
  for (const card of cards) {
    const current = groups.get(card.entityId)
    if (current) {
      current.items.push(card)
    } else {
      groups.set(card.entityId, { name: card.entityName, items: [card] })
    }
  }
  return [...groups.values()]
}

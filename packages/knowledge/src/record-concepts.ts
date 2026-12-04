/**
 * S3：概念页分级。`core` 概念沿用编译期模型页；`support/mention` 只由记录模板渲染：
 * 归属章节读记录（等价于 `chapter_record_entities`），关系读记录的边，出处读 firstCfi。
 * 模板不补书外定义——没有定义就留空节，不编造。
 */
import type { ChapterRecordDraft, RecordConceptRole } from './record.ts'
import { renderConceptPage, type ConceptPageInput } from './wiki.ts'

export interface RecordConceptSource {
  chapter: { id: string; index: number; title: string }
  record: ChapterRecordDraft
  /** L1 关系端点：localId → 实体；缺省时端点按 localId 展示。 */
  resolveEndpoint?: (localId: string) => { id: string; name: string } | null
}

export type ConceptPageTier = 'model' | 'template'

export interface RecordConceptPage {
  entityId: string
  name: string
  role: RecordConceptRole
  tier: ConceptPageTier
  input: ConceptPageInput
  body: string
}

const ROLE_RANK: Record<RecordConceptRole, number> = { mention: 0, support: 1, core: 2 }

const strongest = (
  current: RecordConceptRole | undefined,
  next: RecordConceptRole,
): RecordConceptRole =>
  current === undefined || ROLE_RANK[next] > ROLE_RANK[current] ? next : current

interface ConceptAggregate {
  entityId: string
  name: string
  role: RecordConceptRole
  weight: number
  locations: ConceptPageInput['locations']
  relations: ConceptPageInput['relations']
  sourceCfis: string[]
  relationKeys: Set<string>
}

/**
 * 按实体聚合记录里的概念归属。同一章重复出现只留一条位置；
 * 角色取最强（core 覆盖 support/mention），权重取最大。
 */
export function conceptPagesFromRecords(
  sources: readonly RecordConceptSource[],
  options: { includeCore?: boolean } = {},
): RecordConceptPage[] {
  const aggregates = new Map<string, ConceptAggregate>()
  for (const { chapter, record, resolveEndpoint } of sources) {
    for (const concept of record.concepts) {
      if (!concept.entityId) continue
      const existing = aggregates.get(concept.entityId)
      const aggregate: ConceptAggregate = existing ?? {
        entityId: concept.entityId,
        name: concept.name,
        role: concept.role,
        weight: concept.weight,
        locations: [],
        relations: [],
        sourceCfis: [],
        relationKeys: new Set<string>(),
      }
      aggregate.role = strongest(existing?.role, concept.role)
      aggregate.weight = Math.max(aggregate.weight, concept.weight)
      if (concept.firstCfi && !aggregate.sourceCfis.includes(concept.firstCfi)) {
        aggregate.sourceCfis.push(concept.firstCfi)
      }
      if (!aggregate.locations?.some((location) => location.chapterId === chapter.id)) {
        aggregate.locations = [
          ...(aggregate.locations ?? []),
          {
            chapterId: chapter.id,
            chapterIndex: chapter.index,
            chapterTitle: chapter.title,
          },
        ]
      }
      aggregates.set(concept.entityId, aggregate)
    }
    for (const relation of record.relations) {
      const src = resolveEndpoint?.(relation.srcLocalId) ?? {
        id: relation.srcLocalId,
        name: relation.srcLocalId,
      }
      const dst = resolveEndpoint?.(relation.dstLocalId) ?? {
        id: relation.dstLocalId,
        name: relation.dstLocalId,
      }
      for (const [from, to] of [
        [src, dst],
        [dst, src],
      ] as const) {
        const aggregate = aggregates.get(from.id)
        if (!aggregate) continue
        const key = `${to.id}|${relation.type}|${from === src ? 'f' : 'r'}`
        if (aggregate.relationKeys.has(key)) continue
        aggregate.relationKeys.add(key)
        aggregate.relations = [
          ...(aggregate.relations ?? []),
          {
            targetId: to.id,
            targetName: to.name,
            type: relation.type,
            ...(relation.weight === undefined ? {} : { weight: relation.weight }),
          },
        ]
      }
    }
  }

  const pages: RecordConceptPage[] = []
  for (const aggregate of aggregates.values()) {
    const tier: ConceptPageTier = aggregate.role === 'core' ? 'model' : 'template'
    if (tier === 'model' && !options.includeCore) continue
    const input: ConceptPageInput = {
      name: aggregate.name,
      ...(aggregate.locations && aggregate.locations.length > 0
        ? { locations: aggregate.locations }
        : {}),
      ...(aggregate.relations && aggregate.relations.length > 0
        ? { relations: aggregate.relations }
        : {}),
      ...(aggregate.sourceCfis.length > 0 ? { sourceCfis: aggregate.sourceCfis } : {}),
    }
    pages.push({
      entityId: aggregate.entityId,
      name: aggregate.name,
      role: aggregate.role,
      tier,
      input,
      body: renderConceptPage(input),
    })
  }
  pages.sort(
    (left, right) =>
      ROLE_RANK[right.role] - ROLE_RANK[left.role] || left.entityId.localeCompare(right.entityId),
  )
  return pages
}

/** 机器视图侧：记录里出现过的实体 id（去重排序），用于与页面侧对照。 */
export function recordEntityIds(sources: readonly RecordConceptSource[]): string[] {
  const ids = new Set<string>()
  for (const { record } of sources) {
    for (const concept of record.concepts) {
      if (concept.entityId) ids.add(concept.entityId)
    }
  }
  return [...ids].sort()
}

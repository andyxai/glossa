/**
 * 记录关系落库前的端点解析：把 L0/L1 的本地 id 或名字收敛到实体 id。
 * 解析不了的边一律丢弃并计数，不猜测、不建新实体。
 */
import { entityId } from './entities.ts'
import { titleHead } from './record.ts'

export type RecordRelationOrigin = 'authored' | 'body' | 'manual'

export interface DraftRecordRelation {
  srcLocalId: string
  dstLocalId: string
  type: string
  weight?: number
  origin?: string
  provenanceCfis: string[]
}

export interface ResolvedRecordRelation {
  srcEntityId: string
  dstEntityId: string
  type: string
  weight: number
  origin: RecordRelationOrigin
  provenanceCfis: string[]
}

/** 关系端点实体；记录写库前要保证它们已存在（外键）。 */
export interface ResolvedRelationEndpoint {
  id: string
  name: string
  type: 'concept' | 'term'
}

export interface RecordRelationDropCounts {
  unresolvedEndpoint: number
  selfLoop: number
  missingProvenance: number
  missingType: number
  duplicate: number
}

interface ConceptName {
  name: string
  entityId: string
}

interface ChapterRef {
  index: number
  title: string
}

const originRank = (origin: RecordRelationOrigin): number =>
  origin === 'body' ? 2 : origin === 'manual' ? 1 : 0

const asOrigin = (value: string | undefined): RecordRelationOrigin =>
  value === 'body' || value === 'manual' ? value : 'authored'

export function resolveRecordRelations(
  relations: readonly DraftRecordRelation[],
  concepts: readonly ConceptName[],
  chapter: ChapterRef,
  chapters: readonly ChapterRef[],
): {
  links: ResolvedRecordRelation[]
  endpoints: ResolvedRelationEndpoint[]
  dropped: RecordRelationDropCounts
} {
  const dropped: RecordRelationDropCounts = {
    unresolvedEndpoint: 0,
    selfLoop: 0,
    missingProvenance: 0,
    missingType: 0,
    duplicate: 0,
  }
  const byName = new Map(concepts.map((concept) => [concept.name, concept.entityId]))
  const conceptType = (id: string): 'concept' | 'term' =>
    id.startsWith('term:') ? 'term' : 'concept'
  const endpointOf = (id: string, name: string): ResolvedRelationEndpoint => ({
    id,
    name,
    type: conceptType(id),
  })
  const titleEndpoint = (title: string): ResolvedRelationEndpoint => {
    const name = titleHead(title) || title.trim()
    return endpointOf(entityId(name, 'concept'), name)
  }

  const entityOf = (localId: string): ResolvedRelationEndpoint | null => {
    const chapterLocal = /^ch(\d+):c(\d+)$/.exec(localId)
    if (chapterLocal) {
      if (Number(chapterLocal[1]) !== chapter.index) return null
      const concept = concepts[Number(chapterLocal[2]) - 1]
      return concept ? endpointOf(concept.entityId, concept.name) : null
    }
    const chapterTitle = /^ch(\d+):title$/.exec(localId)
    if (chapterTitle) {
      const index = Number(chapterTitle[1])
      const hit = index === chapter.index ? chapter : chapters.find((item) => item.index === index)
      return hit ? titleEndpoint(hit.title) : null
    }
    const id = byName.get(localId)
    return id ? endpointOf(id, localId) : null
  }

  const links: ResolvedRecordRelation[] = []
  const endpoints = new Map<string, ResolvedRelationEndpoint>()
  const byKey = new Map<string, number>()
  for (const relation of relations) {
    const type = relation.type.trim()
    if (!type) {
      dropped.missingType += 1
      continue
    }
    const provenance = [
      ...new Set(relation.provenanceCfis.map((cfi) => cfi.trim()).filter(Boolean)),
    ].sort()
    if (provenance.length === 0) {
      dropped.missingProvenance += 1
      continue
    }
    const src = entityOf(relation.srcLocalId)
    const dst = entityOf(relation.dstLocalId)
    if (!src || !dst) {
      dropped.unresolvedEndpoint += 1
      continue
    }
    if (src.id === dst.id) {
      dropped.selfLoop += 1
      continue
    }
    const weight =
      Number.isFinite(relation.weight) && (relation.weight ?? 0) > 0 ? relation.weight! : 1
    const origin = asOrigin(relation.origin)
    endpoints.set(src.id, src)
    endpoints.set(dst.id, dst)
    const key = `${src.id}\u0000${dst.id}\u0000${type}`
    const existing = byKey.get(key)
    if (existing !== undefined) {
      dropped.duplicate += 1
      const kept = links[existing]
      kept.weight = Math.max(kept.weight, weight)
      kept.provenanceCfis = [...new Set([...kept.provenanceCfis, ...provenance])].sort()
      if (originRank(origin) > originRank(kept.origin)) kept.origin = origin
      continue
    }
    byKey.set(key, links.length)
    links.push({
      srcEntityId: src.id,
      dstEntityId: dst.id,
      type,
      weight,
      origin,
      provenanceCfis: provenance,
    })
  }
  return { links, endpoints: [...endpoints.values()], dropped }
}

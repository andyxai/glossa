/**
 * 领域编译的一次运行：概览页 + 每个主题的综合页。
 *
 * 不读库、不发请求：调用方传入快照与 `DomainSynthesisPort`。
 * 证据按主题裁剪到固定上限，避免把整本书塞进提示词；
 * 单主题失败或证据不足由 `compileDomainTopics` 降级，不影响其他主题。
 */
import {
  buildDomainCompileInput,
  compileDomainTopics,
  synthesizeDomainOverview,
  type DomainBook,
  type DomainCompileWarning,
  type DomainDescriptor,
  type DomainEntity,
  type DomainPage,
  type DomainRelation,
  type DomainSynthesisPort,
  type DomainTopicReport,
} from './domain-compile.ts'
import { evidenceId, type EvidenceItem } from './synthesis.ts'
import { planTopics, type Topic } from './topics.ts'

/** 每个主题最多带入的证据条数与字符数（跨书综合的成本闸门）。 */
export const MAX_TOPIC_EVIDENCE = 30
export const MAX_TOPIC_EVIDENCE_CHARS = 6000

export interface DomainCompileSnapshot {
  domain: DomainDescriptor
  books: DomainBook[]
  entities: DomainEntity[]
  relations: DomainRelation[]
  previousTopics?: Topic[]
  evidence?: EvidenceItem[]
}

export type DomainCompileStage = 'overview' | 'topics' | 'done'

export interface DomainCompileProgress {
  stage: DomainCompileStage
  done: number
  total: number
}

export interface CompileDomainPagesParams {
  snapshot: DomainCompileSnapshot
  port: DomainSynthesisPort
  maxEvidencePerTopic?: number
  maxEvidenceChars?: number
  onProgress?: (progress: DomainCompileProgress) => void
}

export interface CompiledDomainPages {
  pages: DomainPage[]
  topics: Topic[]
  reports: DomainTopicReport[]
  warnings: DomainCompileWarning[]
}

const evidenceIdentity = (item: EvidenceItem): string => {
  const explicit = item.id?.trim()
  if (explicit) return explicit
  if (item.entityId && item.bookId !== undefined && item.chapterIndex !== undefined) {
    return evidenceId(item.entityId, item.bookId, item.chapterIndex)
  }
  return ''
}

const evidenceLength = (item: EvidenceItem): number =>
  [item.definition, item.text, ...(item.points ?? [])]
    .filter((part): part is string => typeof part === 'string')
    .reduce((total, part) => total + part.length, 0)

/**
 * 按主题挑证据：实体必须在该主题内、书必须在主题覆盖书内；
 * 按 id 去重并排序，超过条数或字符预算就停止追加（至少保留第一条）。
 */
export function packEvidenceForTopics(
  evidence: readonly EvidenceItem[],
  topics: readonly Topic[],
  limits: { maxItems?: number; maxChars?: number } = {},
): Map<string, EvidenceItem[]> {
  const maxItems = Math.max(1, limits.maxItems ?? MAX_TOPIC_EVIDENCE)
  const maxChars = Math.max(1, limits.maxChars ?? MAX_TOPIC_EVIDENCE_CHARS)
  const pool = new Map<string, EvidenceItem>()
  for (const item of evidence) {
    const id = evidenceIdentity(item)
    if (!id || !item.entityId) continue
    if (!pool.has(id)) pool.set(id, { ...item, id })
  }
  const ordered = [...pool.values()].sort((left, right) =>
    (left.id ?? '') < (right.id ?? '') ? -1 : (left.id ?? '') > (right.id ?? '') ? 1 : 0,
  )

  const result = new Map<string, EvidenceItem[]>()
  for (const topic of topics) {
    const entities = new Set(topic.entityIds)
    const books = new Set(topic.bookIds)
    const picked: EvidenceItem[] = []
    let chars = 0
    for (const item of ordered) {
      if (!item.entityId || !entities.has(item.entityId)) continue
      if (item.bookId && books.size > 0 && !books.has(item.bookId)) continue
      if (picked.length >= maxItems) break
      const size = evidenceLength(item)
      if (picked.length > 0 && chars + size > maxChars) break
      picked.push(item)
      chars += size
    }
    result.set(topic.slug, picked)
  }
  return result
}

const conceptSummaries = (entities: readonly DomainEntity[]) =>
  [...entities]
    .sort(
      (left, right) =>
        right.bookIds.length - left.bookIds.length ||
        (right.importance ?? 0) - (left.importance ?? 0) ||
        (left.name < right.name ? -1 : left.name > right.name ? 1 : 0) ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    )
    .slice(0, 20)
    .map((entity) => ({
      id: entity.id,
      name: entity.name,
      bookIds: [...entity.bookIds],
      ...(entity.importance !== undefined ? { importance: entity.importance } : {}),
    }))

/**
 * 运行一次领域编译。输出顺序固定：概览页在前，主题页按 `planTopics` 顺序。
 * 模型失败由 port 抛出，交给 `compileDomainTopics` 记 warning 并降级。
 */
export async function compileDomainPages(
  params: CompileDomainPagesParams,
): Promise<CompiledDomainPages> {
  const { snapshot, port } = params
  const input = buildDomainCompileInput({
    domain: snapshot.domain,
    rules: snapshot.domain.rules,
    books: snapshot.books,
    entities: snapshot.entities,
    relations: snapshot.relations,
    previousTopics: snapshot.previousTopics,
  })
  const topics = planTopics(input.planInput)
  const evidenceByTopic = packEvidenceForTopics(snapshot.evidence ?? [], topics, {
    maxItems: params.maxEvidencePerTopic,
    maxChars: params.maxEvidenceChars,
  })

  let done = 0
  const countedPort: DomainSynthesisPort = {
    synthesize: async (request) => {
      try {
        return await port.synthesize(request)
      } finally {
        done += 1
        params.onProgress?.({ stage: 'topics', done, total: topics.length })
      }
    },
  }

  params.onProgress?.({ stage: 'overview', done: 0, total: topics.length })
  const overview = synthesizeDomainOverview({
    domain: { ...snapshot.domain, books: input.books },
    topics,
    counts: {
      books: input.books.length,
      coreBooks: input.books.filter((book) => book.role === 'core').length,
      concepts: input.entities.length,
      relations: input.relations.length,
      topics: topics.length,
      pages: topics.length + 1,
      conceptList: conceptSummaries(input.entities),
    },
  })
  const result = await compileDomainTopics({
    input,
    port: countedPort,
    evidenceByTopic,
  })
  params.onProgress?.({ stage: 'done', done: topics.length, total: topics.length })

  return {
    pages: [overview, ...result.pages],
    topics,
    reports: result.reports,
    warnings: [...input.warnings, ...result.warnings],
  }
}

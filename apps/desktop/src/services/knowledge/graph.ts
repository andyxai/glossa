import {
  CHUNK_TARGET_MAX,
  CHUNK_TARGET_MIN,
  CHUNK_OVERLAP_RATIO,
  SPLIT_VERSION,
  buildDomainMindmap,
  splitChapter,
  stablePageAt,
  stablePageOf,
  chapterPageSpans,
  rrfFuse,
  type DomainMindmapTopicInput,
  type TextChunk,
  type FusedHit,
  type RetrievalStatus,
  type GraphNodeKind,
  type BookGraph,
  buildBookGraph,
  neighborhood,
  filterByKinds,
} from '@glossa/knowledge'
import {
  listBooks,
  listChapters,
  listAnnotations,
  listChunkAnchors,
  listConceptCards,
  listEntities,
  listChapterRecords,
} from '../../lib/api'

export {
  CHUNK_TARGET_MAX,
  CHUNK_TARGET_MIN,
  CHUNK_OVERLAP_RATIO,
  SPLIT_VERSION,
  buildDomainMindmap,
  splitChapter,
  stablePageAt,
  stablePageOf,
  chapterPageSpans,
  rrfFuse,
  type DomainMindmapTopicInput,
  type TextChunk,
  type FusedHit,
  type RetrievalStatus,
}

// ---------------------------------------------------------------------------
// S3-7 图谱档 1：本地结构图，不依赖编译产物
// ---------------------------------------------------------------------------

export interface KnowledgeGraphOptions {
  /** 以该节点为中心取邻域；缺省整图。 */
  nodeId?: string
  hops?: number
  kinds?: GraphNodeKind[]
}

const annotationLabel = (annotation: { note: string | null; quote: string }): string => {
  const note = annotation.note?.trim()
  return (note || annotation.quote).slice(0, 60)
}

export async function buildKnowledgeGraph(
  bookId: string,
  options: KnowledgeGraphOptions = {},
): Promise<BookGraph> {
  const [books, chapters, annotations, anchors, cards, entities, records] = await Promise.all([
    listBooks(),
    listChapters(bookId),
    listAnnotations(bookId),
    listChunkAnchors(bookId),
    listConceptCards(bookId),
    listEntities(bookId),
    listChapterRecords(bookId),
  ])
  const bookTitle = books.find((book) => book.id === bookId)?.title ?? '书籍'
  const visibleChapters = chapters.filter((chapter) => !chapter.hiddenFlow)
  const chapterByIndex = new Map(visibleChapters.map((chapter) => [chapter.idx, chapter.id]))

  const latestCards = new Map<string, (typeof cards)[number]>()
  for (const card of cards) {
    const current = latestCards.get(card.entityId)
    if (!current || card.version > current.version) latestCards.set(card.entityId, card)
  }
  const entityNames = new Map(entities.map((entity) => [entity.id, entity.canonicalName]))

  // 图谱读记录：骨架概念即使没有概念卡也上图（归属与锚点来自记录）。
  const graphConcepts = new Map<string, { label: string; sourceCfis: Set<string> }>()
  for (const card of latestCards.values()) {
    graphConcepts.set(card.entityId, {
      label: entityNames.get(card.entityId) ?? card.definition.slice(0, 24),
      sourceCfis: new Set(card.sourceCfis),
    })
  }
  for (const record of records) {
    if (record.status !== 'complete' && record.status !== 'partial') continue
    const links = Array.isArray(record.concepts) ? record.concepts : []
    for (const link of links) {
      if (!link || typeof link !== 'object') continue
      const entry = link as { entityId?: unknown; name?: unknown; firstCfi?: unknown }
      if (typeof entry.entityId !== 'string' || entry.entityId === '') continue
      const existing = graphConcepts.get(entry.entityId)
      const label =
        entityNames.get(entry.entityId) ??
        (typeof entry.name === 'string' && entry.name !== ''
          ? entry.name
          : (existing?.label ?? entry.entityId))
      const conceptEntry = existing ?? { label, sourceCfis: new Set<string>() }
      if (typeof entry.firstCfi === 'string' && entry.firstCfi !== '') {
        conceptEntry.sourceCfis.add(entry.firstCfi)
      }
      graphConcepts.set(entry.entityId, conceptEntry)
    }
  }

  let graph = buildBookGraph({
    bookId,
    bookTitle,
    chapters: visibleChapters.map((chapter) => ({
      id: chapter.id,
      index: chapter.idx,
      title: chapter.label || `第 ${chapter.idx + 1} 章`,
    })),
    anchors,
    annotations: annotations.map((annotation) => ({
      id: annotation.id,
      kind: annotation.note?.trim() ? 'note' : 'annotation',
      cfi: annotation.anchor ?? annotation.cfi,
      chapterId: chapterByIndex.get(annotation.section) ?? null,
      label: annotationLabel(annotation),
    })),
    concepts: [...graphConcepts.entries()].map(([id, concept]) => ({
      id,
      label: concept.label,
      sourceCfis: [...concept.sourceCfis],
    })),
  })

  if (options.nodeId) {
    graph = neighborhood(graph, options.nodeId, options.hops ?? 2)
  }
  if (options.kinds?.length) {
    graph = filterByKinds(graph, options.kinds)
  }
  return graph
}

/** 界面在已取回的图上切换邻域/筛选，避免重复查询本地库。 */
export function knowledgeGraphView(
  graph: BookGraph,
  nodeId?: string,
  hops = 2,
  kinds?: GraphNodeKind[],
): BookGraph {
  let next = graph
  if (nodeId) next = neighborhood(next, nodeId, hops)
  if (kinds?.length) next = filterByKinds(next, kinds)
  return next
}

import type { LearningGraph, LearningMasteryState } from '../../services/learning/public.ts'

export type GraphMasteryFilter = LearningMasteryState | 'all'

const nodeIndex = (graph: LearningGraph): Map<string, LearningGraph['nodes'][number]> =>
  new Map(graph.nodes.map((node) => [node.id, node]))

/** EPUB CFI 的第一个路径段第二级步长即 spine 序号，用来给节点定阅读先后。 */
const spineStepOf = (cfi: string | null): number | null => {
  if (!cfi) return null
  const match = /^epubcfi\(([^)]*)\)/i.exec(cfi.trim())
  if (!match) return null
  const spinePath = (match[1] ?? '').split('!')[0] ?? ''
  const steps = spinePath.split('/').filter(Boolean)
  if (steps.length < 2) return null
  const step = Number.parseInt((steps[1] ?? '').replace(/\[.*$/, ''), 10)
  return Number.isFinite(step) ? step : null
}

interface SpoilerView {
  graph: LearningGraph
  foldedCount: number
}

/**
 * 只保留阅读进度所在章节及之前的节点。`spoilerLimit` 不在 [0,1) 或没有任何
 * 可定序节点时原样返回。进度按 CFI 的章节步长换算：同一章的概念一起保留，
 * 避免把当前章节切成两半。
 */
export function foldGraphByProgress(
  graph: LearningGraph,
  spoilerLimit: number | undefined,
  bookId: string | null,
): SpoilerView {
  if (
    typeof spoilerLimit !== 'number' ||
    !Number.isFinite(spoilerLimit) ||
    spoilerLimit < 0 ||
    spoilerLimit >= 1
  ) {
    return { graph, foldedCount: 0 }
  }

  const ranked: Array<{ id: string; step: number }> = []
  for (const node of graph.nodes) {
    if (node.kind !== 'concept') continue
    if (bookId && node.bookId && node.bookId !== bookId) continue
    const step = spineStepOf(node.sourceCfi)
    if (step === null) continue
    ranked.push({ id: node.id, step })
  }
  if (ranked.length === 0) return { graph, foldedCount: 0 }
  const steps = [...new Set(ranked.map((item) => item.step))].sort((left, right) => left - right)
  const progressIndex = Math.min(
    steps.length - 1,
    Math.max(0, Math.floor(spoilerLimit * steps.length)),
  )
  const threshold = steps[progressIndex]
  if (threshold === undefined) return { graph, foldedCount: 0 }
  const folded = new Set(ranked.filter((item) => item.step > threshold).map((item) => item.id))
  if (folded.size === 0) return { graph, foldedCount: 0 }

  const nodes = graph.nodes.filter((node) => !folded.has(node.id))
  const kept = new Set(nodes.map((node) => node.id))
  const byId = nodeIndex(graph)
  // 概念全被折叠的主题不再显示；书节点保留作为上下文。
  const topicsWithVisibleChild = new Set<string>()
  for (const edge of graph.edges) {
    if (edge.kind !== 'contains' || !kept.has(edge.to)) continue
    const from = byId.get(edge.from)
    if (from?.kind === 'topic' && byId.get(edge.to)?.kind === 'concept') {
      topicsWithVisibleChild.add(edge.from)
    }
  }
  for (const node of nodes) {
    if (node.kind === 'topic' && !topicsWithVisibleChild.has(node.id)) kept.delete(node.id)
  }
  return {
    graph: {
      ...graph,
      nodes: nodes.filter((node) => kept.has(node.id)),
      edges: graph.edges.filter((edge) => kept.has(edge.from) && kept.has(edge.to)),
    },
    foldedCount: folded.size,
  }
}

export interface ConceptGraphScope {
  kind: 'book' | 'domain'
  id: string
  bookIds?: string[]
}

const inducedGraph = (graph: LearningGraph, ids: ReadonlySet<string>): LearningGraph => ({
  ...graph,
  nodes: graph.nodes.filter((node) => ids.has(node.id)),
  edges: graph.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to)),
})

export function filterGraphByScope(graph: LearningGraph, scope?: ConceptGraphScope): LearningGraph {
  if (!scope) return graph
  const bookIds = new Set(
    (scope.kind === 'book' ? [scope.id] : (scope.bookIds ?? []))
      .map((id) => id.trim())
      .filter(Boolean),
  )
  const ids = new Set(
    graph.nodes.filter((node) => node.bookId && bookIds.has(node.bookId)).map((node) => node.id),
  )
  return inducedGraph(graph, ids)
}

export const isClusteredMasteryGraph = (graph: LearningGraph) =>
  graph.clustered && !graph.nodes.some((node) => node.kind === 'concept')

export function filterGraphByMastery(
  graph: LearningGraph,
  filter: GraphMasteryFilter,
): LearningGraph {
  if (filter === 'all' || isClusteredMasteryGraph(graph)) return graph
  const matches = new Set<string>()
  const context = new Set<string>()
  for (const node of graph.nodes) {
    if (node.kind === 'concept' && node.state === filter) matches.add(node.id)
    if (node.kind === 'book' || node.kind === 'topic') context.add(node.id)
  }
  const keep = new Set(matches)
  for (const { from, to } of graph.edges) {
    if (matches.has(from) && context.has(to)) keep.add(to)
    if (matches.has(to) && context.has(from)) keep.add(from)
  }
  return inducedGraph(graph, keep)
}

/**
 * 图谱档 1：书—章节—标注/笔记—概念的结构图。
 * 纯函数；数据由调用方从本地库装配，未编译也能生成章节与标注骨架。
 */

export type GraphNodeKind = 'book' | 'chapter' | 'annotation' | 'note' | 'concept'
export type GraphEdgeKind = 'contains' | 'mentions' | 'references'

export interface GraphNode {
  id: string
  kind: GraphNodeKind
  label: string
  /** 章节序号，存在时可跳回原文。 */
  chapterIndex?: number
  /** 锚点，存在时可精确跳回。 */
  cfi?: string
}

export interface GraphEdge {
  id: string
  from: string
  to: string
  kind: GraphEdgeKind
}

export interface BookGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
  /** 超出节点上限时发生降级，前端应提示只展示结构。 */
  truncated: boolean
}

export interface GraphAnchor {
  cfi: string
  chapterId: string | null
}

export interface GraphChapterInput {
  id: string
  index: number
  title: string
}

export interface GraphAnnotationInput {
  id: string
  kind: 'annotation' | 'note'
  cfi: string
  chapterId: string | null
  label: string
}

export interface GraphConceptInput {
  id: string
  label: string
  sourceCfis: string[]
}

export interface GraphInput {
  bookId: string
  bookTitle: string
  chapters: GraphChapterInput[]
  anchors?: GraphAnchor[]
  annotations?: GraphAnnotationInput[]
  concepts?: GraphConceptInput[]
}

export const MAX_GRAPH_NODES = 500

export const bookNodeId = (bookId: string): string => `book:${bookId}`
export const chapterNodeId = (chapterId: string): string => `chapter:${chapterId}`
export const annotationNodeId = (id: string): string => `annotation:${id}`
export const conceptNodeId = (id: string): string => `concept:${id}`

const dedupeEdges = (edges: GraphEdge[]): GraphEdge[] => {
  const seen = new Set<string>()
  const result: GraphEdge[] = []
  for (const edge of edges) {
    const key = `${edge.from}\u0000${edge.to}\u0000${edge.kind}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(edge)
  }
  return result.sort((left, right) => left.id.localeCompare(right.id))
}

export function buildBookGraph(input: GraphInput): BookGraph {
  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  const bookId = bookNodeId(input.bookId)
  nodes.push({ id: bookId, kind: 'book', label: input.bookTitle })

  const chapterById = new Map<string, GraphChapterInput>()
  for (const chapter of input.chapters) {
    chapterById.set(chapter.id, chapter)
    const id = chapterNodeId(chapter.id)
    nodes.push({
      id,
      kind: 'chapter',
      label: chapter.title,
      chapterIndex: chapter.index,
    })
    edges.push({ id: `contains:${bookId}:${id}`, from: bookId, to: id, kind: 'contains' })
  }

  const chapterByCfi = new Map<string, string>()
  for (const anchor of input.anchors ?? []) {
    if (anchor.chapterId && chapterById.has(anchor.chapterId)) {
      chapterByCfi.set(anchor.cfi, anchor.chapterId)
    }
  }

  for (const annotation of input.annotations ?? []) {
    const id = annotationNodeId(annotation.id)
    const chapterId =
      (annotation.chapterId && chapterById.has(annotation.chapterId)
        ? annotation.chapterId
        : chapterByCfi.get(annotation.cfi)) ?? null
    const chapter = chapterId ? chapterById.get(chapterId) : undefined
    nodes.push({
      id,
      kind: annotation.kind,
      label: annotation.label,
      cfi: annotation.cfi,
      ...(chapter ? { chapterIndex: chapter.index } : {}),
    })
    const parent = chapterId ? chapterNodeId(chapterId) : bookId
    edges.push({ id: `contains:${parent}:${id}`, from: parent, to: id, kind: 'contains' })
  }

  const chapterBySource = (cfis: string[]): Set<string> => {
    const result = new Set<string>()
    for (const cfi of cfis) {
      const chapterId = chapterByCfi.get(cfi)
      if (chapterId) result.add(chapterId)
    }
    return result
  }

  for (const concept of input.concepts ?? []) {
    const chapters = chapterBySource(concept.sourceCfis)
    if (chapters.size === 0) continue
    const id = conceptNodeId(concept.id)
    nodes.push({ id, kind: 'concept', label: concept.label })
    for (const chapterId of chapters) {
      const target = chapterNodeId(chapterId)
      edges.push({ id: `mentions:${target}:${id}`, from: target, to: id, kind: 'mentions' })
    }
  }

  return limitGraph({ nodes, edges: dedupeEdges(edges), truncated: false })
}

/** 超限时先丢标注/笔记（保留书、章节、概念骨架），仍超限再按稳定顺序截断。 */
export function limitGraph(graph: BookGraph): BookGraph {
  if (graph.nodes.length <= MAX_GRAPH_NODES) return graph
  const kept = graph.nodes.filter((node) => node.kind !== 'annotation' && node.kind !== 'note')
  let nodes = kept
  if (nodes.length > MAX_GRAPH_NODES) {
    const rank = (node: GraphNode): number =>
      node.kind === 'book' ? 0 : node.kind === 'chapter' ? 1 : 2
    nodes = kept
      .slice()
      .sort((left, right) => rank(left) - rank(right) || left.id.localeCompare(right.id))
      .slice(0, MAX_GRAPH_NODES)
  }
  const ids = new Set(nodes.map((node) => node.id))
  return {
    nodes,
    edges: graph.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to)),
    truncated: true,
  }
}

/** 以某节点为中心取 N 跳邻域；节点不存在时返回空图。 */
export function neighborhood(graph: BookGraph, nodeId: string, hops = 2): BookGraph {
  const ids = new Set(graph.nodes.map((node) => node.id))
  if (!ids.has(nodeId)) return { nodes: [], edges: [], truncated: false }
  const depth = Math.max(0, Math.floor(hops))
  const visited = new Set<string>([nodeId])
  let frontier = [nodeId]
  for (let step = 0; step < depth; step += 1) {
    const next: string[] = []
    for (const edge of graph.edges) {
      if (frontier.includes(edge.from) && !visited.has(edge.to)) {
        visited.add(edge.to)
        next.push(edge.to)
      } else if (frontier.includes(edge.to) && !visited.has(edge.from)) {
        visited.add(edge.from)
        next.push(edge.from)
      }
    }
    if (next.length === 0) break
    frontier = next
  }
  return {
    nodes: graph.nodes.filter((node) => visited.has(node.id)),
    edges: graph.edges.filter((edge) => visited.has(edge.from) && visited.has(edge.to)),
    truncated: false,
  }
}

/** 按节点类型筛选；边只保留两端都存活的。 */
export function filterByKinds(graph: BookGraph, kinds: GraphNodeKind[]): BookGraph {
  const allowed = new Set(kinds)
  const nodes = graph.nodes.filter((node) => allowed.has(node.kind))
  const ids = new Set(nodes.map((node) => node.id))
  return {
    nodes,
    edges: graph.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to)),
    truncated: graph.truncated,
  }
}

/**
 * 概念图数据层：实体/关系/书/掌握度 -> 可渲染节点与边。
 *
 * 只做筛选、聚类与邻域，不碰 DOM；渲染器由 §5 实测决定。
 * 颜色编码掌握度五档，形状编码节点类型，大小编码度数。
 */

export type LearningNodeKind = 'concept' | 'book' | 'topic'
export type LearningMasteryState = 'untested' | 'weak' | 'learning' | 'solid' | 'mastered'
export type LearningEdgeKind = 'related' | 'contains'

export interface LearningGraphBookInput {
  id: string
  title: string
}

export interface LearningGraphEntityInput {
  id: string
  name: string
  entityType: string
  bookId: string | null
  mastery: number | null
  state: LearningMasteryState
  confidence: number
  sourceCfi?: string | null
}

export interface LearningGraphRelationInput {
  id: string
  from: string
  to: string
  kind: string
  weight: number
}

export interface LearningGraphInput {
  books: readonly LearningGraphBookInput[]
  entities: readonly LearningGraphEntityInput[]
  relations: readonly LearningGraphRelationInput[]
  truncated?: boolean
}

export interface LearningGraphNode {
  id: string
  kind: LearningNodeKind
  label: string
  /** 概念/主题的实体类型；书节点为 null。 */
  entityType: string | null
  bookId: string | null
  mastery: number | null
  state: LearningMasteryState
  confidence: number
  degree: number
  sourceCount?: number
  /** 可跳回原文的锚点；主题簇与书节点没有。 */
  sourceCfi: string | null
}

export interface LearningGraphEdge {
  id: string
  from: string
  to: string
  kind: LearningEdgeKind
  weight: number
}

export interface LearningGraph {
  nodes: LearningGraphNode[]
  edges: LearningGraphEdge[]
  /** 原图超出节点上限，已降级为主题簇。 */
  clustered: boolean
  truncated: boolean
  totalConcepts: number
}

export interface LearningGraphOptions {
  maxNodes?: number
  focusId?: string | null
  hops?: number
}

/**
 * 选中节点的 N 跳邻域。书/主题是汇聚节点，从第二跳起不再穿过，
 * 否则一个概念会连回整本书，聚焦等于没聚焦。
 */
export function neighborhoodIds(
  nodes: readonly LearningGraphNode[],
  edges: readonly LearningGraphEdge[],
  focusId: string,
  hops = 2,
): Set<string> {
  const adjacency = new Map<string, Set<string>>()
  for (const edge of edges) {
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, new Set())
    if (!adjacency.has(edge.to)) adjacency.set(edge.to, new Set())
    adjacency.get(edge.from)?.add(edge.to)
    adjacency.get(edge.to)?.add(edge.from)
  }
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const visited = new Set<string>([focusId])
  let frontier = [focusId]
  for (let depth = 0; depth < Math.max(0, hops); depth += 1) {
    const next: string[] = []
    for (const id of frontier) {
      if (depth > 0 && byId.get(id)?.kind !== 'concept') continue
      for (const neighbor of adjacency.get(id) ?? []) {
        if (visited.has(neighbor)) continue
        visited.add(neighbor)
        next.push(neighbor)
      }
    }
    frontier = next
    if (frontier.length === 0) break
  }
  return visited
}

/**
 * 全图模式只保留每个节点最强的两条关系边，避免所有关系同时铺开糊成毛球。
 * 聚焦模式不使用这个裁剪，邻域内的边全部保留。
 */
export function strongestEdgeIds(graph: LearningGraph): Set<string> {
  const keep = new Set<string>()
  const byNode = new Map<string, Array<{ id: string; weight: number }>>()
  for (const edge of graph.edges) {
    if (edge.kind === 'contains') {
      keep.add(edge.id)
      continue
    }
    for (const id of [edge.from, edge.to]) {
      const list = byNode.get(id) ?? []
      list.push({ id: edge.id, weight: edge.weight })
      byNode.set(id, list)
    }
  }
  for (const list of byNode.values()) {
    list
      .sort((left, right) => right.weight - left.weight || left.id.localeCompare(right.id))
      .slice(0, 2)
      .forEach((edge) => keep.add(edge.id))
  }
  return keep
}

/**
 * 节点归簇：有主题就跟随主题（同一本书同一类型），没有主题的孤儿概念按
 * 「书 + 类型」兜底；书节点不归簇，交给关系力拉到中心。
 *
 * 纯数据计算，2D 布局与 3D 力导向共用同一套簇定义。
 */
export function clusterIds(graph: LearningGraph): Map<string, string> {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const topicOfConcept = new Map<string, string>()
  for (const edge of graph.edges) {
    if (edge.kind !== 'contains') continue
    const from = byId.get(edge.from)
    const to = byId.get(edge.to)
    if (from?.kind === 'topic' && to?.kind === 'concept') {
      topicOfConcept.set(to.id, from.id)
    }
  }
  const membership = new Map<string, string>()
  for (const node of graph.nodes) {
    if (node.kind === 'book') continue
    if (node.kind === 'topic') {
      membership.set(node.id, node.id)
      continue
    }
    membership.set(
      node.id,
      topicOfConcept.get(node.id) ??
        `type:${node.bookId ?? 'global'}:${node.entityType || 'concept'}`,
    )
  }
  return membership
}

const DEFAULT_MAX_NODES = 500

const topicKey = (entity: LearningGraphEntityInput): string =>
  `topic:${entity.bookId ?? 'global'}:${entity.entityType || 'concept'}`

const average = (values: readonly number[]): number | null =>
  values.length === 0
    ? null
    : Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10

const bandOf = (value: number | null): LearningMasteryState => {
  if (value === null) return 'untested'
  if (value < 40) return 'weak'
  if (value < 70) return 'learning'
  if (value < 85) return 'solid'
  return 'mastered'
}

const sortByStrength = (nodes: LearningGraphNode[]): LearningGraphNode[] =>
  [...nodes].sort(
    (left, right) =>
      (right.mastery ?? -1) - (left.mastery ?? -1) ||
      right.degree - left.degree ||
      left.label.localeCompare(right.label, 'zh-CN'),
  )

/** 主题簇视图：概念折叠进主题，只保留书与主题两级。 */
function clusterView(input: LearningGraphInput, books: LearningGraphNode[]): LearningGraph {
  const byTopic = new Map<string, LearningGraphEntityInput[]>()
  for (const entity of input.entities) {
    const key = topicKey(entity)
    const list = byTopic.get(key) ?? []
    list.push(entity)
    byTopic.set(key, list)
  }
  const nodes: LearningGraphNode[] = [...books]
  const edges: LearningGraphEdge[] = []
  for (const [key, entities] of byTopic) {
    const values = entities.flatMap((entity) => (entity.mastery === null ? [] : [entity.mastery]))
    const mastery = average(values)
    const first = entities[0]
    nodes.push({
      id: key,
      kind: 'topic',
      label: `${first?.entityType || '概念'}（${entities.length}）`,
      entityType: first?.entityType ?? null,
      bookId: first?.bookId ?? null,
      mastery,
      state: bandOf(mastery),
      confidence: average(entities.map((entity) => entity.confidence)) ?? 0,
      degree: entities.length,
      sourceCount: entities.length,
      sourceCfi: null,
    })
    const book = books.find((item) =>
      first?.bookId ? item.id === `book:${first.bookId}` : item.id === 'book:global',
    )
    if (book) {
      edges.push({
        id: `contains:${book.id}:${key}`,
        from: book.id,
        to: key,
        kind: 'contains',
        weight: entities.length,
      })
    }
  }
  const keep = new Set(nodes.map((node) => node.id))
  return {
    nodes,
    edges: edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to)),
    clustered: true,
    truncated: true,
    totalConcepts: input.entities.length,
  }
}

export function buildLearningGraph(
  input: LearningGraphInput,
  options: LearningGraphOptions = {},
): LearningGraph {
  const maxNodes = Math.max(10, options.maxNodes ?? DEFAULT_MAX_NODES)
  const books: LearningGraphNode[] = input.books.map((book) => ({
    id: `book:${book.id}`,
    kind: 'book',
    label: book.title,
    entityType: null,
    bookId: book.id,
    mastery: null,
    state: 'untested',
    confidence: 0,
    degree: 0,
    sourceCfi: null,
  }))

  if (input.entities.length + books.length > maxNodes) {
    return clusterView(input, books)
  }

  const conceptNodes: LearningGraphNode[] = input.entities.map((entity) => ({
    id: entity.id,
    kind: 'concept',
    label: entity.name,
    entityType: entity.entityType,
    bookId: entity.bookId,
    mastery: entity.mastery,
    state: entity.state,
    confidence: entity.confidence,
    degree: 0,
    sourceCfi: entity.sourceCfi ?? null,
  }))
  const topicNodes = new Map<string, LearningGraphNode>()
  const edges: LearningGraphEdge[] = []

  for (const entity of input.entities) {
    const key = topicKey(entity)
    if (!topicNodes.has(key)) {
      topicNodes.set(key, {
        id: key,
        kind: 'topic',
        label: entity.entityType || '概念',
        entityType: entity.entityType,
        bookId: entity.bookId,
        mastery: null,
        state: 'untested',
        confidence: 0,
        degree: 0,
        sourceCfi: null,
      })
    }
    edges.push({
      id: `contains:${key}:${entity.id}`,
      from: key,
      to: entity.id,
      kind: 'contains',
      weight: 1,
    })
  }

  for (const relation of input.relations) {
    edges.push({
      id: `related:${relation.id}`,
      from: relation.from,
      to: relation.to,
      kind: 'related',
      weight: relation.weight,
    })
  }

  for (const book of books) {
    for (const topic of topicNodes.values()) {
      if (topic.bookId === book.bookId) {
        edges.push({
          id: `contains:${book.id}:${topic.id}`,
          from: book.id,
          to: topic.id,
          kind: 'contains',
          weight: 1,
        })
      }
    }
  }

  let nodes: LearningGraphNode[] = [...books, ...topicNodes.values(), ...conceptNodes]
  let keptEdges = edges
  let clustered = false

  if (options.focusId) {
    const visited = neighborhoodIds(nodes, edges, options.focusId, options.hops ?? 2)
    nodes = nodes.filter((node) => visited.has(node.id))
    keptEdges = edges.filter((edge) => visited.has(edge.from) && visited.has(edge.to))
  }

  if (nodes.length > maxNodes) {
    const visible = new Set(
      sortByStrength(nodes)
        .slice(0, maxNodes)
        .map((node) => node.id),
    )
    nodes = nodes.filter((node) => visible.has(node.id))
    keptEdges = keptEdges.filter((edge) => visible.has(edge.from) && visible.has(edge.to))
    clustered = true
  }

  const degree = new Map<string, number>()
  for (const edge of keptEdges) {
    degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1)
    degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1)
  }

  return {
    nodes: nodes.map((node) => ({ ...node, degree: degree.get(node.id) ?? 0 })),
    edges: keptEdges,
    clustered,
    truncated: Boolean(input.truncated) || clustered,
    totalConcepts: input.entities.length,
  }
}

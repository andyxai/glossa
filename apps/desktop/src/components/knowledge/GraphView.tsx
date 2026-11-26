import { FeatureHint, FeatureHintInfo } from '../FeatureHint'
import { buildKnowledgeGraph, knowledgeGraphView } from '../../services/knowledge/graph.ts'
import { useI18n } from '../../lib/i18n'
import { useState, useMemo } from 'react'
import { type KnowledgeAskDraft } from './presentation.ts'

export type Graph = Awaited<ReturnType<typeof buildKnowledgeGraph>>

type GraphNode = Graph['nodes'][number]

const NODE_KIND_LABELS: Record<string, string> = {
  book: '书',
  chapter: '章节',
  annotation: '标注',
  note: '笔记',
  concept: '概念',
}

type GraphNodeKind = GraphNode['kind']

const GRAPH_KINDS = ['book', 'chapter', 'annotation', 'note', 'concept'] as const

const MAX_CANVAS_NODES = 160

const MAX_HOPS = 4

const nodeShape = (node: GraphNode, radius: number) => {
  if (node.kind === 'chapter') {
    return <rect x={-radius} y={-radius} width={radius * 2} height={radius * 2} rx={4} />
  }
  if (node.kind === 'note') {
    return <polygon points={`0,${-radius} ${radius},0 0,${radius} ${-radius},0`} />
  }
  return <circle r={radius} />
}

export const GraphView = ({
  graph,
  currentChapterIndex,
  onGoTo,
  onGoToChapter,
  onAsk,
}: {
  graph: Graph
  currentChapterIndex?: number
  onGoTo(cfi: string): void
  onGoToChapter?(index: number): void
  onAsk?(draft: KnowledgeAskDraft): void
}) => {
  const { t } = useI18n()
  const [enabled, setEnabled] = useState<ReadonlySet<GraphNodeKind>>(() => new Set(GRAPH_KINDS))
  const [focusId, setFocusId] = useState<string | null>(null)
  const [hops, setHops] = useState(2)
  const [selected, setSelected] = useState<string | null>(null)

  const counts = useMemo(() => {
    const next: Record<string, number> = {}
    for (const kind of GRAPH_KINDS) next[kind] = 0
    for (const node of graph.nodes) next[node.kind] = (next[node.kind] ?? 0) + 1
    return next
  }, [graph])

  const filtered = useMemo(() => {
    if (enabled.size === 0) return { nodes: [], edges: [], truncated: graph.truncated }
    if (enabled.size === GRAPH_KINDS.length) return graph
    return knowledgeGraphView(graph, undefined, 0, [...enabled])
  }, [enabled, graph])

  // 默认以当前章为中心；不在阅读中或找不到章节时退回书节点。
  const rootId = useMemo(() => {
    const exists = (id: string | null): id is string =>
      Boolean(id) && filtered.nodes.some((node) => node.id === id)
    if (exists(focusId)) return focusId
    const chapter = filtered.nodes.find(
      (node) => node.kind === 'chapter' && node.chapterIndex === currentChapterIndex,
    )
    if (chapter) return chapter.id
    const book = filtered.nodes.find((node) => node.kind === 'book')
    return book?.id ?? filtered.nodes[0]?.id ?? null
  }, [currentChapterIndex, filtered, focusId])

  const view = useMemo(
    () => (rootId ? knowledgeGraphView(filtered, rootId, hops) : filtered),
    [filtered, hops, rootId],
  )

  const layout = useMemo(() => {
    const degree = new Map<string, number>()
    for (const edge of view.edges) {
      degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1)
      degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1)
    }
    const level = new Map<string, number>()
    if (rootId && view.nodes.some((node) => node.id === rootId)) {
      level.set(rootId, 0)
      const queue = [rootId]
      while (queue.length > 0) {
        const current = queue.shift() as string
        const currentLevel = level.get(current) ?? 0
        if (currentLevel >= hops) continue
        for (const edge of view.edges) {
          const next = edge.from === current ? edge.to : edge.to === current ? edge.from : null
          if (!next || level.has(next)) continue
          level.set(next, currentLevel + 1)
          queue.push(next)
        }
      }
    }
    const deepest = Math.max(0, ...[...level.values()])
    for (const node of view.nodes) {
      if (!level.has(node.id)) level.set(node.id, deepest + 1)
    }
    const rings = new Map<number, GraphNode[]>()
    for (const node of view.nodes.slice(0, MAX_CANVAS_NODES)) {
      const ring = level.get(node.id) ?? 0
      const list = rings.get(ring) ?? []
      list.push(node)
      rings.set(ring, list)
    }
    const maxRing = Math.max(0, ...rings.keys())
    const width = Math.max(680, maxRing * 210 + 160)
    const height = Math.max(260, maxRing * 210 + 140)
    const centerX = width / 2
    const centerY = height / 2
    const positions = new Map<string, { x: number; y: number; radius: number }>()
    for (const [ring, nodes] of rings) {
      const radius = ring * 105
      nodes.forEach((node, index) => {
        const angle = -Math.PI / 2 + ring * 0.4 + (index / Math.max(1, nodes.length)) * Math.PI * 2
        const base =
          node.kind === 'book'
            ? 16
            : node.kind === 'chapter'
              ? 12
              : node.kind === 'concept'
                ? 11
                : 8
        const nodeRadius = Math.min(base + Math.sqrt(degree.get(node.id) ?? 0) * 2, base + 9)
        positions.set(node.id, {
          x: centerX + Math.cos(angle) * radius,
          y: centerY + Math.sin(angle) * radius,
          radius: nodeRadius,
        })
      })
    }
    return { width, height, positions }
  }, [hops, rootId, view])

  const canActivate = (node: GraphNode) =>
    Boolean(node.cfi) ||
    (node.kind === 'chapter' && node.chapterIndex != null && Boolean(onGoToChapter))

  const activate = (node: GraphNode) => {
    setSelected(node.id)
    if (node.cfi) {
      onGoTo(node.cfi)
      return
    }
    if (node.kind === 'chapter' && node.chapterIndex != null) onGoToChapter?.(node.chapterIndex)
  }

  // 图谱本期只把章节与标注/笔记节点接入统一助手，概念节点留到三期。
  const canAsk = (node: GraphNode) =>
    Boolean(onAsk) &&
    (node.kind === 'chapter' ||
      ((node.kind === 'note' || node.kind === 'annotation') && Boolean(node.cfi)))

  const askAbout = (node: GraphNode) => {
    if (!onAsk) return
    if (node.kind === 'chapter') {
      onAsk({
        prompt: `总结「${node.label}」的要点，并列出这一章的关键概念。`,
        cfi: node.cfi ?? undefined,
        scope: 'chapter',
      })
      return
    }
    onAsk({
      prompt: `解释「${node.label}」，并说明它在本书中的含义。`,
      quote: node.label,
      cfi: node.cfi ?? undefined,
      scope: 'paragraph',
    })
  }

  const toggleKind = (kind: GraphNodeKind) => {
    setEnabled((current) => {
      const next = new Set(current)
      if (next.has(kind)) next.delete(kind)
      else next.add(kind)
      return next
    })
  }

  const focusNode = rootId ? graph.nodes.find((node) => node.id === rootId) : undefined
  const selectedNode = selected ? graph.nodes.find((node) => node.id === selected) : undefined
  const selectedNeighbors = selected
    ? view.edges
        .filter((edge) => edge.from === selected || edge.to === selected)
        .map((edge) =>
          view.nodes.find((node) => node.id === (edge.from === selected ? edge.to : edge.from)),
        )
        .filter((node): node is GraphNode => Boolean(node))
    : []

  if (graph.truncated) {
    return (
      <div className="knowledge-graph">
        <h3 className="knowledge-group-title">
          {t('结构图')}
          <FeatureHintInfo
            feature={t('结构图')}
            message={t('看章节、标注和笔记如何相连，并跳回书中。')}
          />
        </h3>
        <p className="knowledge-note">
          {t('节点超过 500 个，已降级为列表；点击条目跳回章节或原文。')}
        </p>
        {GRAPH_KINDS.map((kind) => {
          const nodes = graph.nodes.filter((node) => node.kind === kind)
          if (nodes.length === 0) return null
          return (
            <section key={kind} className="knowledge-graph-list">
              <h3 className="knowledge-group-title">
                {t('{kind}（{count}）', {
                  kind: t(NODE_KIND_LABELS[kind]),
                  count: nodes.length,
                })}
              </h3>
              <ul>
                {nodes.slice(0, 80).map((node) => (
                  <li key={node.id}>
                    {canActivate(node) ? (
                      <FeatureHint
                        as="button"
                        message={t('选择一个节点，查看它的内容和相邻项。')}
                        type="button"
                        className="knowledge-link"
                        onClick={() => activate(node)}
                      >
                        {node.label}
                      </FeatureHint>
                    ) : (
                      <span>{node.label}</span>
                    )}
                  </li>
                ))}
                {nodes.length > 80 && (
                  <li className="knowledge-note">
                    {t('其余 {count} 个节点已省略。', { count: nodes.length - 80 })}
                  </li>
                )}
              </ul>
            </section>
          )
        })}
      </div>
    )
  }

  return (
    <div className="knowledge-graph">
      <h3 className="knowledge-group-title">
        {t('结构图')}
        <FeatureHintInfo
          feature={t('结构图')}
          message={t('看章节、标注和笔记如何相连，并跳回书中。')}
        />
      </h3>
      <div className="knowledge-graph-controls">
        <p className="knowledge-note">
          {t('以「{center}」为中心 · {hops} 跳邻域 · {count} 个节点', {
            center: focusNode?.label ?? t('全书'),
            hops,
            count: view.nodes.length,
          })}
        </p>
        <div className="knowledge-graph-actions">
          <FeatureHint
            as="button"
            message={t('多显示一层相邻内容。')}
            type="button"
            className="knowledge-chip"
            disabled={hops >= MAX_HOPS}
            onClick={() => setHops((value) => Math.min(value + 1, MAX_HOPS))}
          >
            {t('展开 1 跳')}
          </FeatureHint>
          <FeatureHint
            as="button"
            message={t('少显示一层相邻内容，集中看近处。')}
            type="button"
            className="knowledge-chip"
            disabled={hops <= 1}
            onClick={() => setHops((value) => Math.max(value - 1, 1))}
          >
            {t('收起 1 跳')}
          </FeatureHint>
          <FeatureHint
            as="button"
            message={t('将图的中心移回当前阅读章节。')}
            type="button"
            className="knowledge-chip"
            onClick={() => {
              setFocusId(null)
              setHops(2)
            }}
          >
            {t('回到当前章')}
          </FeatureHint>
        </div>
      </div>
      <div className="knowledge-graph-filters" role="group" aria-label={t('节点类型筛选')}>
        {GRAPH_KINDS.map((kind) => (
          <FeatureHint
            as="button"
            message={t('切换是否显示这类章节、笔记或概念。')}
            key={kind}
            type="button"
            className={`knowledge-filter knowledge-legend-${kind}${enabled.has(kind) ? ' is-active' : ''}`}
            aria-pressed={enabled.has(kind)}
            disabled={(counts[kind] ?? 0) === 0}
            onClick={() => toggleKind(kind)}
          >
            {t(NODE_KIND_LABELS[kind])} {counts[kind] ?? 0}
          </FeatureHint>
        ))}
      </div>
      {view.nodes.length === 0 ? (
        <p className="knowledge-empty">{t('当前筛选下没有节点；调整类型筛选或回到当前章。')}</p>
      ) : (
        <>
          <FeatureHint
            as="svg"
            message={t('选择一个节点，查看它的内容和相邻项。')}
            className="knowledge-graph-canvas"
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            role="img"
            aria-label={t('书籍结构图，以{center}为中心 {hops} 跳', {
              center: focusNode?.label ?? t('全书'),
              hops,
            })}
          >
            {view.edges.map((edge) => {
              const from = layout.positions.get(edge.from)
              const to = layout.positions.get(edge.to)
              if (!from || !to) return null
              return (
                <line
                  key={edge.id}
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                  className="knowledge-edge"
                />
              )
            })}
            {view.nodes.slice(0, MAX_CANVAS_NODES).map((node) => {
              const point = layout.positions.get(node.id)
              if (!point) return null
              const active = selected === node.id
              const actionable = canActivate(node)
              return (
                <FeatureHint
                  as="g"
                  message={actionable ? t('选择一个节点，查看它的内容和相邻项。') : undefined}
                  trigger="focus"
                  key={node.id}
                  className={`knowledge-node knowledge-node-${node.kind}${active ? ' is-selected' : ''}`}
                  transform={`translate(${point.x} ${point.y})`}
                  role={actionable ? 'button' : undefined}
                  tabIndex={actionable ? 0 : undefined}
                  aria-label={
                    actionable
                      ? t('{kind}：{label}，点击跳转', {
                          kind: t(NODE_KIND_LABELS[node.kind]),
                          label: node.label,
                        })
                      : t('{kind}：{label}', {
                          kind: t(NODE_KIND_LABELS[node.kind]),
                          label: node.label,
                        })
                  }
                  onClick={() => activate(node)}
                  onKeyDown={(event) => {
                    if (!actionable) return
                    if (event.key !== 'Enter' && event.key !== ' ') return
                    event.preventDefault()
                    activate(node)
                  }}
                >
                  {nodeShape(node, point.radius)}
                  <text y={point.radius + 13}>
                    {node.label.length > 10 ? `${node.label.slice(0, 10)}…` : node.label}
                  </text>
                </FeatureHint>
              )
            })}
          </FeatureHint>
          {view.nodes.length > MAX_CANVAS_NODES && (
            <p className="knowledge-note">
              {t('当前视图 {count} 个节点，画布只显示前 {shown} 个；可用类型筛选收窄。', {
                count: view.nodes.length,
                shown: MAX_CANVAS_NODES,
              })}
            </p>
          )}
        </>
      )}
      {selectedNode && (
        <div className="knowledge-graph-detail">
          <strong>{selectedNode.label}</strong>
          <span>
            {selectedNode.chapterIndex != null
              ? t('{kind} · 第 {index} 章', {
                  kind: t(NODE_KIND_LABELS[selectedNode.kind]),
                  index: selectedNode.chapterIndex + 1,
                })
              : t(NODE_KIND_LABELS[selectedNode.kind])}
          </span>
          <div className="knowledge-graph-actions">
            <FeatureHint
              as="button"
              message={t('以所选内容为中心重画附近节点。')}
              type="button"
              className="knowledge-chip"
              onClick={() => {
                setFocusId(selectedNode.id)
                setHops(2)
              }}
            >
              {t('以此为中心')}
            </FeatureHint>
            {selectedNode.cfi && (
              <FeatureHint
                as="button"
                message={t('打开所选节点对应的原文或章节。')}
                type="button"
                className="knowledge-chip"
                onClick={() => onGoTo(selectedNode.cfi as string)}
              >
                {t('跳回原文')}
              </FeatureHint>
            )}
            {selectedNode.kind === 'chapter' &&
              selectedNode.chapterIndex != null &&
              onGoToChapter && (
                <FeatureHint
                  as="button"
                  message={t('打开所选节点对应的原文或章节。')}
                  type="button"
                  className="knowledge-chip"
                  onClick={() => onGoToChapter(selectedNode.chapterIndex as number)}
                >
                  {t('跳到该章')}
                </FeatureHint>
              )}
            {canAsk(selectedNode) && (
              <FeatureHint
                as="button"
                message={t('以这个节点为线索向助手提问。')}
                type="button"
                className="knowledge-chip"
                onClick={() => askAbout(selectedNode)}
              >
                {t('问助手')}
              </FeatureHint>
            )}
          </div>
          {selectedNeighbors.length > 0 ? (
            <ul>
              {selectedNeighbors.slice(0, 8).map((node) => (
                <li key={node.id}>
                  <FeatureHint
                    as="button"
                    message={t('选择一个节点，查看它的内容和相邻项。')}
                    type="button"
                    className="knowledge-link"
                    onClick={() => activate(node)}
                  >
                    {node.label}
                  </FeatureHint>
                </li>
              ))}
            </ul>
          ) : (
            <p>{t('当前视图内没有相邻节点。')}</p>
          )}
        </div>
      )}
    </div>
  )
}

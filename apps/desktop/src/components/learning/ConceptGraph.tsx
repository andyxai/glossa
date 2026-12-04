/**
 * 概念图：颜色编码掌握度五档，形状编码实体类型，大小编码度数。
 *
 * 渲染器按 ADR 0001 选定为自绘 SVG（§5 实测对比结论），不引第三方图库。
 * 数据经应用服务读取；节点邻域与降级在 @glossa/learning 里算。
 */
import { FeatureHint, FeatureHintInfo } from '../FeatureHint'
import { events } from '@glossa/core'
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { entityWikiPath } from '../../services/knowledge/domain.ts'
import { loadLearningGraph } from '../../services/learning/graph.ts'
import {
  neighborhoodIds,
  strongestEdgeIds,
  type LearningGraph,
} from '../../services/learning/public.ts'
import { ConceptGraph2DForce, type ConceptGraph2DForceHandle } from './ConceptGraph2DForce'
import { translate, useI18n } from '../../lib/i18n'
import { isBookLearningEvent, learningRefresh } from '../../lib/learning-refresh'
import {
  filterGraphByMastery,
  filterGraphByScope,
  foldGraphByProgress,
  isClusteredMasteryGraph,
  type ConceptGraphScope,
  type GraphMasteryFilter,
} from './graph-mastery-filter'
export type { ConceptGraphScope } from './graph-mastery-filter'
import {
  LEGEND_STATES,
  STATE_COLORS,
  STATE_LABELS,
  radiusOf,
  shapeOf,
  typeLabel,
} from './concept-graph-theme'
import './concept-graph.css'

const ConceptGraph3D = lazy(() =>
  import('./ConceptGraph3D').then((module) => ({ default: module.ConceptGraph3D })),
)

interface Props {
  bookId: string | null
  bookTitle?: string
  /**
   * 只显示该范围内的节点。不传时保持原行为（整张图原样渲染）。
   * 领域范围需要 bookIds；没有 bookIds 时组件会显示空范围提示。
   */
  scope?: ConceptGraphScope
  /**
   * 当前阅读进度（0–1）。生效时按节点出处 CFI 的章节步长排序，
   * 只保留进度所在章节及之前的节点，其余折叠为可展开提示；
   * 不传/越界/没有 CFI 时不折叠。
   */
  spoilerLimit?: number
  onGoTo?(cfi: string, bookId: string | null): void
  onOpenWiki?(path: string, bookId: string | null): void
}

interface Point {
  x: number
  y: number
}

interface Transform {
  k: number
  x: number
  y: number
}

const WIDTH = 1200
const HEIGHT = 760
const MAX_NODES = 500

const messageOf = (error: unknown): string =>
  error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : translate('概念图读取失败')

/** 主题簇优先，概念围绕主题做叶序排布；书放在内圈。 */
function computeLayout(graph: LearningGraph): Map<string, Point> {
  const position = new Map<string, Point>()
  const topicIds = graph.nodes.filter((node) => node.kind === 'topic').map((node) => node.id)
  const topicSet = new Set(topicIds)
  const children = new Map<string, string[]>()
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]))
  for (const edge of graph.edges) {
    if (edge.kind !== 'contains' || !topicSet.has(edge.from)) continue
    if (nodeById.get(edge.to)?.kind !== 'concept') continue
    const list = children.get(edge.from) ?? []
    list.push(edge.to)
    children.set(edge.from, list)
  }

  const clusterRadius = Math.min(WIDTH, HEIGHT) * 0.33
  const golden = Math.PI * (3 - Math.sqrt(5))
  topicIds.forEach((id, index) => {
    const angle = -Math.PI / 2 + (index / Math.max(1, topicIds.length)) * Math.PI * 2
    const centerX = WIDTH / 2 + Math.cos(angle) * clusterRadius
    const centerY = HEIGHT / 2 + Math.sin(angle) * clusterRadius * 0.85
    position.set(id, { x: centerX, y: centerY })
    const members = children.get(id) ?? []
    const spread = Math.min(260, 40 + Math.sqrt(members.length) * 26)
    members.forEach((memberId, memberIndex) => {
      const radius = Math.sqrt(memberIndex + 1) * (spread / Math.sqrt(members.length + 1))
      const theta = memberIndex * golden
      position.set(memberId, {
        x: centerX + Math.cos(theta) * radius,
        y: centerY + Math.sin(theta) * radius,
      })
    })
  })

  const books = graph.nodes.filter((node) => node.kind === 'book')
  books.forEach((node, index) => {
    if (books.length === 1) {
      position.set(node.id, { x: WIDTH / 2, y: HEIGHT / 2 })
      return
    }
    const angle = (index / books.length) * Math.PI * 2
    position.set(node.id, {
      x: WIDTH / 2 + Math.cos(angle) * 90,
      y: HEIGHT / 2 + Math.sin(angle) * 90,
    })
  })

  const orphans = graph.nodes.filter((node) => node.kind === 'concept' && !position.has(node.id))
  orphans.forEach((node, index) => {
    const angle = index * golden
    const radius = 60 + Math.sqrt(index + 1) * 12
    position.set(node.id, {
      x: WIDTH / 2 + Math.cos(angle) * radius,
      y: HEIGHT / 2 + Math.sin(angle) * radius,
    })
  })
  return position
}

function fitTransform(position: Map<string, Point>, ids?: ReadonlySet<string>): Transform {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [id, point] of position) {
    if (ids && !ids.has(id)) continue
    minX = Math.min(minX, point.x)
    minY = Math.min(minY, point.y)
    maxX = Math.max(maxX, point.x)
    maxY = Math.max(maxY, point.y)
  }
  if (!Number.isFinite(minX)) return { k: 1, x: 0, y: 0 }
  const padding = 70
  const k = Math.min(
    (WIDTH - padding * 2) / Math.max(1, maxX - minX),
    (HEIGHT - padding * 2) / Math.max(1, maxY - minY),
  )
  return {
    k,
    x: WIDTH / 2 - ((minX + maxX) / 2) * k,
    y: HEIGHT / 2 - ((minY + maxY) / 2) * k,
  }
}

interface ShapeProps {
  shape: ReturnType<typeof shapeOf>
  radius: number
  fill: string
  selected: boolean
}

const NodeShape = ({ shape, radius, fill, selected }: ShapeProps) => {
  const stroke = selected ? 'var(--ink)' : 'color-mix(in srgb, var(--ink) 28%, transparent)'
  const strokeWidth = selected ? 2.4 : 0.8
  if (shape === 'square') {
    return (
      <rect
        x={-radius * 0.85}
        y={-radius * 0.85}
        width={radius * 1.7}
        height={radius * 1.7}
        rx={2}
        fill={fill}
        stroke={stroke}
        strokeWidth={strokeWidth}
      />
    )
  }
  if (shape === 'diamond') {
    return (
      <polygon
        points={`0,${-radius} ${radius},0 0,${radius} ${-radius},0`}
        fill={fill}
        stroke={stroke}
        strokeWidth={strokeWidth}
      />
    )
  }
  if (shape === 'triangle') {
    return (
      <polygon
        points={`0,${-radius} ${radius * 0.9},${radius * 0.75} ${-radius * 0.9},${radius * 0.75}`}
        fill={fill}
        stroke={stroke}
        strokeWidth={strokeWidth}
      />
    )
  }
  return <circle r={radius} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />
}

export const ConceptGraph = ({
  bookId,
  bookTitle,
  scope,
  spoilerLimit,
  onGoTo,
  onOpenWiki,
}: Props) => {
  const { t } = useI18n()
  const [result, setResult] = useState<{ bookId: string | null; graph: LearningGraph } | null>(null)
  const [failure, setFailure] = useState<{ scope: string; message: string } | null>(null)
  const [masteryFilter, setMasteryFilter] = useState<{
    scope: string
    value: GraphMasteryFilter
  } | null>(null)
  const masteryDisabledId = useId()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [hoverId, setHoverId] = useState<string | null>(null)
  const [focusOn, setFocusOn] = useState(true)
  const [mode, setMode] = useState<'2d' | '3d'>('2d')
  const [layout, setLayout] = useState<'structure' | 'force'>('structure')
  const [spoilerExpanded, setSpoilerExpanded] = useState(false)

  const forceRef = useRef<ConceptGraph2DForceHandle | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)
  const rootRef = useRef<SVGGElement | null>(null)
  const transformRef = useRef<Transform>({ k: 1, x: 0, y: 0 })
  const fittedScope = useRef<string | null>(null)
  const retryRef = useRef<(() => void) | null>(null)
  const panRef = useRef<{ pointerId: number; x: number; y: number } | null>(null)

  // 书范围按 scope.id 加载；领域范围沿用 bookId（通常是 null = 全库）再在组件内过滤。
  const loadBookId = scope?.kind === 'book' ? scope.id : bookId
  // Scope props can be built inline by the host.
  const scopeKey = JSON.stringify([loadBookId, scope?.kind, scope?.id, scope?.bookIds])
  const mastery = masteryFilter?.scope === scopeKey ? masteryFilter.value : 'all'
  const graph = result?.bookId === loadBookId ? result.graph : null
  const error = failure?.scope === scopeKey ? failure.message : null
  const graphEntities = useRef<ReadonlySet<string>>(new Set())

  useEffect(() => {
    const refresh = learningRefresh(
      () => loadLearningGraph(loadBookId, { maxNodes: MAX_NODES }),
      (outcome) => {
        setResult({ bookId: loadBookId, graph: outcome.graph })
        setFailure(null)
      },
      (cause) => setFailure({ scope: scopeKey, message: messageOf(cause) }),
    )
    const subscription = events.subscribe('mastery.changed', (event) => {
      if (!loadBookId || isBookLearningEvent(event, loadBookId, graphEntities.current))
        refresh.schedule()
    })
    retryRef.current = () => void refresh.readNow()
    setMasteryFilter((filter) => (filter?.scope === scopeKey ? filter : null))
    void refresh.readNow()
    return () => {
      retryRef.current = null
      subscription.dispose()
      refresh.dispose()
    }
  }, [loadBookId, scopeKey])

  // 进度或范围变化后重新按进度折叠，避免沿用上一次的展开状态。
  useEffect(() => {
    setSpoilerExpanded(false)
  }, [spoilerLimit, scopeKey])

  const scopedGraph = useMemo(() => {
    if (!graph) return null
    return filterGraphByScope(graph, scope)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, scopeKey])
  useEffect(() => {
    graphEntities.current = new Set(
      (scopedGraph?.nodes ?? []).filter((node) => node.kind === 'concept').map((node) => node.id),
    )
  }, [scopedGraph])
  const masteryDisabled = !!scopedGraph && isClusteredMasteryGraph(scopedGraph)

  const spoiler = useMemo(
    () => (scopedGraph ? foldGraphByProgress(scopedGraph, spoilerLimit, loadBookId) : null),
    [loadBookId, scopedGraph, spoilerLimit],
  )

  const visibleGraph = useMemo(() => {
    if (!scopedGraph) return null
    const unfolded = spoilerExpanded ? scopedGraph : (spoiler?.graph ?? scopedGraph)
    return filterGraphByMastery(unfolded, mastery)
  }, [mastery, scopedGraph, spoiler, spoilerExpanded])

  const position = useMemo(
    () => (scopedGraph ? computeLayout(scopedGraph) : new Map<string, Point>()),
    [scopedGraph],
  )

  const nodeById = useMemo(
    () => new Map((visibleGraph?.nodes ?? []).map((node) => [node.id, node])),
    [visibleGraph],
  )

  const bookTitles = useMemo(
    () =>
      new Map(
        (scopedGraph?.nodes ?? [])
          .filter((node) => node.kind === 'book' && node.bookId)
          .map((node) => [node.bookId as string, node.label]),
      ),
    [scopedGraph],
  )

  const labelThreshold = useMemo(() => {
    const nodes = scopedGraph?.nodes ?? []
    if (nodes.length === 0) return 0
    // 小图也限制标签数量：长概念名全量显示会糊成一片。
    const topCount = nodes.length <= 100 ? 24 : nodes.length <= 500 ? 60 : 50
    const degrees = nodes.map((node) => node.degree).sort((left, right) => right - left)
    return degrees[Math.min(topCount, degrees.length - 1)] ?? 0
  }, [scopedGraph])

  // 全图只留每个节点最强的两条关系边，否则所有关系同时铺开就是一团毛球。
  const overviewGraph = useMemo<LearningGraph | null>(() => {
    if (!visibleGraph) return null
    const keep = strongestEdgeIds(visibleGraph)
    return { ...visibleGraph, edges: visibleGraph.edges.filter((edge) => keep.has(edge.id)) }
  }, [visibleGraph])

  // 选中节点后可进入 2 跳邻域；未选中时聚焦开关不改变显示。
  const focusIds = useMemo(() => {
    if (
      !focusOn ||
      mode !== '2d' ||
      layout !== 'structure' ||
      !selectedId ||
      !visibleGraph ||
      !nodeById.has(selectedId)
    )
      return null
    return neighborhoodIds(visibleGraph.nodes, visibleGraph.edges, selectedId, 2)
  }, [focusOn, layout, mode, nodeById, selectedId, visibleGraph])

  const displayGraph = useMemo<LearningGraph | null>(() => {
    if (!visibleGraph || !overviewGraph) return null
    if (!focusIds) return overviewGraph
    return {
      ...visibleGraph,
      nodes: visibleGraph.nodes.filter((node) => focusIds.has(node.id)),
      edges: visibleGraph.edges.filter((edge) => focusIds.has(edge.from) && focusIds.has(edge.to)),
    }
  }, [focusIds, overviewGraph, visibleGraph])

  const displayNodeIds = useMemo(
    () => new Set((displayGraph?.nodes ?? []).map((node) => node.id)),
    [displayGraph],
  )

  // 节点被范围/进度折叠后，清掉指向不可见节点的选中态。
  useEffect(() => {
    if (selectedId && !nodeById.has(selectedId)) setSelectedId(null)
    if (hoverId && !displayNodeIds.has(hoverId)) setHoverId(null)
  }, [displayNodeIds, hoverId, nodeById, selectedId])

  const visiblePosition = useMemo(() => {
    const subset = new Map<string, Point>()
    for (const [id, point] of position) {
      if (displayNodeIds.has(id)) subset.set(id, point)
    }
    return subset
  }, [displayNodeIds, position])

  const selected = selectedId ? (nodeById.get(selectedId) ?? null) : null
  const emphasisId = hoverId ?? selectedId

  const applyTransform = useCallback(() => {
    const current = transformRef.current
    rootRef.current?.setAttribute(
      'transform',
      `translate(${current.x} ${current.y}) scale(${current.k})`,
    )
  }, [])

  const resetView = useCallback(() => {
    transformRef.current = fitTransform(visiblePosition, displayNodeIds)
    applyTransform()
  }, [applyTransform, displayNodeIds, visiblePosition])

  useEffect(() => {
    if (visiblePosition.size === 0 || fittedScope.current === scopeKey) return
    fittedScope.current = scopeKey
    resetView()
  }, [visiblePosition, resetView, scopeKey])

  // SVG 重新挂载后 <g> 还是新的，把上一次的平移缩放补回去。
  useEffect(() => {
    if (mode === '2d' && layout === 'structure') applyTransform()
  }, [applyTransform, layout, mode, graph])

  const zoomBy = useCallback(
    (factor: number) => {
      const current = transformRef.current
      const nextK = Math.min(8, Math.max(0.15, current.k * factor))
      const ratio = nextK / current.k
      transformRef.current = {
        k: nextK,
        x: WIDTH / 2 - (WIDTH / 2 - current.x) * ratio,
        y: HEIGHT / 2 - (HEIGHT / 2 - current.y) * ratio,
      }
      applyTransform()
    },
    [applyTransform],
  )

  const forceMode = mode === '2d' && layout === 'force'
  const viewZoom = (factor: number) => {
    if (forceMode) forceRef.current?.zoomBy(factor)
    else zoomBy(factor)
  }
  const viewReset = () => {
    if (forceMode) forceRef.current?.reset()
    else resetView()
  }

  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = svg.getBoundingClientRect()
      const current = transformRef.current
      const nextK = Math.min(8, Math.max(0.15, current.k * Math.exp(-event.deltaY * 0.0015)))
      const viewX = ((event.clientX - rect.left) / rect.width) * WIDTH
      const viewY = ((event.clientY - rect.top) / rect.height) * HEIGHT
      const ratio = nextK / current.k
      transformRef.current = {
        k: nextK,
        x: viewX - (viewX - current.x) * ratio,
        y: viewY - (viewY - current.y) * ratio,
      }
      applyTransform()
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
    // 切到力导向/3D 时 SVG 会卸载，切回来需要重新挂监听。
  }, [applyTransform, layout, mode, graph])

  const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    const target = (event.target as Element).closest('[data-node-id]')
    const id = target?.getAttribute('data-node-id')
    if (id) {
      setSelectedId(id)
      return
    }
    panRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const pan = panRef.current
    if (!pan || pan.pointerId !== event.pointerId) return
    const rect = event.currentTarget.getBoundingClientRect()
    const current = transformRef.current
    transformRef.current = {
      ...current,
      x: current.x + ((event.clientX - pan.x) / rect.width) * WIDTH,
      y: current.y + ((event.clientY - pan.y) / rect.height) * HEIGHT,
    }
    pan.x = event.clientX
    pan.y = event.clientY
    applyTransform()
  }

  const endPan = () => {
    panRef.current = null
  }

  const focusNode = useCallback(
    (id: string) => {
      const point = position.get(id)
      if (!point) return
      const k = 2.2
      transformRef.current = { k, x: WIDTH / 2 - point.x * k, y: HEIGHT / 2 - point.y * k }
      applyTransform()
    },
    [applyTransform, position],
  )

  const concepts = useMemo(
    () =>
      (displayGraph?.nodes ?? []).filter(
        (node) => node.kind === 'concept' || node.kind === 'topic' || node.kind === 'book',
      ),
    [displayGraph],
  )

  const cycleSelection = (step: number) => {
    if (concepts.length === 0) return
    const currentIndex = selectedId ? concepts.findIndex((node) => node.id === selectedId) : -1
    const nextIndex = (currentIndex + step + concepts.length) % concepts.length
    const nextId = concepts[nextIndex].id
    setSelectedId(nextId)
    if (forceMode) forceRef.current?.focusNode(nextId)
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault()
      cycleSelection(1)
      return
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault()
      cycleSelection(-1)
      return
    }
    if (event.key === 'Enter' && selected?.sourceCfi && onGoTo) {
      event.preventDefault()
      onGoTo(selected.sourceCfi, selected.bookId)
      return
    }
    if (event.key === 'Escape') setSelectedId(null)
  }

  if (!graph && !error) {
    return <p className="concept-graph-empty">{t('正在生成概念图…')}</p>
  }
  const failureNotice = error && (
    <p className="concept-graph-error" role="status">
      {t('概念图刷新失败：{error}', { error })}{' '}
      <button type="button" className="concept-graph-jump" onClick={() => retryRef.current?.()}>
        {t('重试')}
      </button>
    </p>
  )
  if (!graph && error) return failureNotice
  if (
    !scopedGraph ||
    !scopedGraph.nodes.some((node) => node.kind === 'concept' || node.kind === 'topic')
  ) {
    return (
      <div className="concept-graph-empty">
        {failureNotice}
        <p>{scope ? t('当前范围内还没有可显示的概念图。') : t('还没有可显示的概念图。')}</p>
        <p className="concept-graph-note">
          {scope
            ? t('换一个书或领域范围，或先编译范围内的书。')
            : t('先编译一本书（知识库 → 编译），概念与关系落库后这里会出现掌握度着色。')}
        </p>
      </div>
    )
  }

  if (!displayGraph || !overviewGraph || !visibleGraph) return null

  // 聚焦后节点少，可以放开全部标签；全图仍按度数阈值控制，避免糊成一片。
  const allLabels = focusIds !== null && displayGraph.nodes.length <= 80

  return (
    <div className="concept-graph">
      <div className="concept-graph-toolbar">
        <div className="concept-graph-legend" aria-label={t('图例')}>
          {LEGEND_STATES.map((state) => (
            <span key={state} className="concept-graph-legend-item">
              <i style={{ background: STATE_COLORS[state] }} />
              {t(STATE_LABELS[state])}
            </span>
          ))}
          <FeatureHintInfo
            feature={t('图例')}
            message={t('颜色表示掌握状态，点节点查看详情和出处。')}
          />
          <label className="concept-graph-mastery-filter">
            {t('掌握状态')}
            <FeatureHint
              as="select"
              message={t('只显示所选状态的概念，便于定位薄弱处。')}
              value={masteryDisabled ? 'all' : mastery}
              disabled={masteryDisabled}
              aria-describedby={masteryDisabled ? masteryDisabledId : undefined}
              onChange={(event) =>
                setMasteryFilter({
                  scope: scopeKey,
                  value: event.target.value as GraphMasteryFilter,
                })
              }
            >
              <option value="all">{t('全部')}</option>
              {LEGEND_STATES.map((state) => (
                <option key={state} value={state}>
                  {t(STATE_LABELS[state])}
                </option>
              ))}
            </FeatureHint>
          </label>
        </div>
        <div className="concept-graph-actions">
          <div className="concept-graph-group" role="group" aria-label={t('视图模式')}>
            <FeatureHint
              as="button"
              message={t('平面查看概念，键盘也能选节点和回原文。')}
              type="button"
              aria-pressed={mode === '2d'}
              onClick={() => setMode('2d')}
            >
              2D
            </FeatureHint>
            <FeatureHint
              as="button"
              message={t('从立体视角看概念群，可拖动旋转。')}
              type="button"
              aria-pressed={mode === '3d'}
              onClick={() => setMode('3d')}
            >
              3D
            </FeatureHint>
          </div>
          {mode === '2d' && (
            <>
              <div className="concept-graph-group" role="group" aria-label={t('2D 布局')}>
                <FeatureHint
                  as="button"
                  message={t('按主题排开概念，方便对照。')}
                  type="button"
                  aria-pressed={layout === 'structure'}
                  onClick={() => setLayout('structure')}
                >
                  {t('结构')}
                </FeatureHint>
                <FeatureHint
                  as="button"
                  message={t('用可拖动的节点查看关系和附近概念。')}
                  type="button"
                  aria-pressed={layout === 'force'}
                  onClick={() => setLayout('force')}
                >
                  {t('力导向')}
                </FeatureHint>
              </div>
              {layout === 'structure' && (
                <FeatureHint
                  as="button"
                  message={t('切换是否只看所选概念附近的关系。')}
                  type="button"
                  aria-pressed={focusOn}
                  onClick={() => setFocusOn((value) => !value)}
                >
                  {t('聚焦选中')}
                </FeatureHint>
              )}
              <FeatureHint
                as="button"
                message={t('放大当前视图，细看概念和连线。')}
                type="button"
                onClick={() => viewZoom(1.25)}
                aria-label={t('放大')}
              >
                ＋
              </FeatureHint>
              <FeatureHint
                as="button"
                message={t('缩小当前视图，看到更大的范围。')}
                type="button"
                onClick={() => viewZoom(0.8)}
                aria-label={t('缩小')}
              >
                －
              </FeatureHint>
              <FeatureHint
                as="button"
                message={t('将图谱缩放与位置恢复到初始状态。')}
                type="button"
                onClick={viewReset}
              >
                {t('重置视图')}
              </FeatureHint>
            </>
          )}
        </div>
      </div>

      {failureNotice}
      {masteryDisabled && (
        <p id={masteryDisabledId} className="concept-graph-note" role="status">
          {t('请缩小到一本书，再按掌握状态查看')}
        </p>
      )}
      {mastery !== 'all' && !masteryDisabled && visibleGraph.nodes.length === 0 && (
        <p className="concept-graph-note" role="status">
          {t('当前范围没有这个状态的概念')}
        </p>
      )}
      {scopedGraph.clustered && (
        <p className="concept-graph-note" role="status">
          {t(
            '概念超过 {max} 个，已折叠为主题簇（共 {total} 个概念）。点主题可查看类型与平均掌握度，明细在学习页按书筛选。',
            { max: MAX_NODES, total: scopedGraph.totalConcepts },
          )}
        </p>
      )}

      {spoiler && spoiler.foldedCount > 0 && (
        <p className="concept-graph-note" role="status">
          {spoilerExpanded
            ? t('已按阅读进度展开全部节点。')
            : t('后文 {count} 个节点已折叠', { count: spoiler.foldedCount })}
          <FeatureHint
            as="button"
            message={t('切换是否显示阅读进度之后的概念。')}
            type="button"
            className="concept-graph-spoiler-toggle"
            onClick={() => setSpoilerExpanded((value) => !value)}
          >
            {spoilerExpanded ? t('按进度折叠') : t('展开')}
          </FeatureHint>
        </p>
      )}

      {mode === '2d' && layout === 'structure' && focusIds && (
        <p className="concept-graph-note" role="status">
          {t('聚焦「{label}」：显示 {shown} / {total} 个节点，2 跳以内。关掉“聚焦选中”回到全图。', {
            label: selected?.label ?? '',
            shown: displayGraph.nodes.length,
            total: visibleGraph.nodes.length,
          })}
        </p>
      )}

      <div className="concept-graph-body">
        {mode === '3d' ? (
          <FeatureHint
            as="div"
            message={t('拖动旋转、滚动缩放，点击节点看附近关系。')}
            trigger="mouse"
            className="concept-graph-canvas concept-graph-canvas-3d"
          >
            <Suspense fallback={<p className="concept-graph-empty">{t('正在加载 3D 视图…')}</p>}>
              <ConceptGraph3D
                graph={overviewGraph}
                fullGraph={visibleGraph}
                selectedId={selected?.id ?? null}
                onSelect={setSelectedId}
              />
            </Suspense>
            <p className="concept-graph-3d-hint">
              {t(
                '3D 视图用于俯瞰全局：节点按主题/类型聚成簇，点击节点会点亮它的近邻与同簇节点，其余压暗。拖拽旋转、滚轮缩放；键盘导航与跳转请切回 2D。',
              )}
            </p>
          </FeatureHint>
        ) : layout === 'force' ? (
          <FeatureHint
            as="div"
            message={t('点击节点或用方向键切换，查看详情与来源。')}
            className="concept-graph-canvas concept-graph-canvas-force"
            tabIndex={0}
            role="application"
            aria-label={t('力导向概念图：方向键切换节点，回车打开原文，Esc 取消选中')}
            onKeyDown={onKeyDown}
            onPointerDown={(event) => event.currentTarget.focus()}
          >
            <ConceptGraph2DForce
              ref={forceRef}
              graph={overviewGraph}
              initialPosition={position}
              selectedId={selected?.id ?? null}
              onSelect={setSelectedId}
              onOpen={(id) => {
                const node = nodeById.get(id)
                if (node?.sourceCfi && onGoTo) onGoTo(node.sourceCfi, node.bookId)
                else if (node && !node.sourceCfi) forceRef.current?.focusNode(id)
              }}
            />
          </FeatureHint>
        ) : (
          <FeatureHint
            as="div"
            message={t('点击节点或用方向键切换，查看详情与来源。')}
            className="concept-graph-canvas"
            tabIndex={0}
            role="application"
            aria-label={t('概念图：方向键切换节点，回车打开原文，Esc 取消选中')}
            onKeyDown={onKeyDown}
          >
            <svg
              ref={svgRef}
              viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
              preserveAspectRatio="xMidYMid meet"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endPan}
              onPointerCancel={endPan}
            >
              <g ref={rootRef}>
                <g className="concept-graph-edges">
                  {displayGraph.edges.map((edge) => {
                    const from = position.get(edge.from)
                    const to = position.get(edge.to)
                    if (!from || !to) return null
                    const active =
                      emphasisId !== null && (edge.from === emphasisId || edge.to === emphasisId)
                    const opacity = active
                      ? 0.85
                      : edge.kind === 'contains'
                        ? 0.18
                        : Math.min(0.55, 0.12 + edge.weight * 0.12)
                    return (
                      <line
                        key={edge.id}
                        x1={from.x}
                        y1={from.y}
                        x2={to.x}
                        y2={to.y}
                        className={active ? 'is-active' : undefined}
                        strokeWidth={
                          edge.kind === 'contains' ? 0.7 : 0.8 + Math.min(edge.weight, 3) * 0.4
                        }
                        opacity={opacity}
                      />
                    )
                  })}
                </g>
                <g className="concept-graph-nodes">
                  {displayGraph.nodes.map((node) => {
                    const point = position.get(node.id)
                    if (!point) return null
                    const radius = radiusOf(node)
                    const isSelected = node.id === selectedId
                    const isHovered = node.id === hoverId
                    const showLabel =
                      allLabels ||
                      isSelected ||
                      isHovered ||
                      node.kind === 'book' ||
                      node.kind === 'topic' ||
                      node.degree >= labelThreshold
                    return (
                      <g
                        key={node.id}
                        transform={`translate(${point.x} ${point.y})`}
                        data-node-id={node.id}
                        className={`concept-graph-node${isSelected ? ' is-selected' : ''}${
                          isHovered ? ' is-hover' : ''
                        }`}
                        role="button"
                        aria-label={
                          node.mastery === null
                            ? t('{label}，{type}，{state}', {
                                label: node.label,
                                type: t(typeLabel(node.entityType)),
                                state: t(STATE_LABELS[node.state]),
                              })
                            : t('{label}，{type}，{state}，掌握度 {score}', {
                                label: node.label,
                                type: t(typeLabel(node.entityType)),
                                state: t(STATE_LABELS[node.state]),
                                score: Math.round(node.mastery),
                              })
                        }
                        onPointerEnter={() => setHoverId(node.id)}
                        onPointerLeave={() =>
                          setHoverId((current) => (current === node.id ? null : current))
                        }
                        onDoubleClick={() => focusNode(node.id)}
                      >
                        <NodeShape
                          shape={shapeOf(node)}
                          radius={radius}
                          fill={
                            node.kind === 'concept' ? STATE_COLORS[node.state] : 'var(--ink-faint)'
                          }
                          selected={isSelected}
                        />
                        {showLabel && (
                          <text x={radius + 4} y={4} className="concept-graph-label">
                            {node.label}
                          </text>
                        )}
                      </g>
                    )
                  })}
                </g>
              </g>
            </svg>
          </FeatureHint>
        )}

        <aside className="concept-graph-inspector" aria-live="polite">
          {selected ? (
            <>
              <p className="concept-graph-kicker">{t(typeLabel(selected.entityType))}</p>
              <h3>{selected.label}</h3>
              <dl>
                <div>
                  <dt>{t('掌握度')}</dt>
                  <dd>
                    {selected.mastery === null ? (
                      <span className="concept-graph-muted">{t(STATE_LABELS[selected.state])}</span>
                    ) : (
                      `${Math.round(selected.mastery)} · ${t(STATE_LABELS[selected.state])}`
                    )}
                  </dd>
                </div>
                <div>
                  <dt>{t('置信度')}</dt>
                  <dd>{Math.round(selected.confidence * 100)}%</dd>
                </div>
                <div>
                  <dt>{t('连接')}</dt>
                  <dd>{selected.degree}</dd>
                </div>
                {selected.bookId && (
                  <div>
                    <dt>{t('来源书')}</dt>
                    <dd>{bookTitles.get(selected.bookId) ?? bookTitle ?? t('未知书籍')}</dd>
                  </div>
                )}
                {selected.sourceCount != null && (
                  <div>
                    <dt>{t('概念数')}</dt>
                    <dd>{selected.sourceCount}</dd>
                  </div>
                )}
              </dl>
              {selected.kind === 'concept' && (
                <div className="concept-graph-jumps">
                  <FeatureHint
                    as="button"
                    message={t('跳到这个概念在书中的出处。')}
                    type="button"
                    className="concept-graph-jump"
                    disabled={!selected.sourceCfi || !onGoTo}
                    onClick={() => {
                      if (selected.sourceCfi && onGoTo) {
                        onGoTo(selected.sourceCfi, selected.bookId)
                      }
                    }}
                  >
                    {t('回原文看看')}
                  </FeatureHint>
                  <FeatureHint
                    as="button"
                    message={t('打开这个概念的知识页，查看定义和要点。')}
                    type="button"
                    className="concept-graph-jump"
                    disabled={!selected.bookId || !onOpenWiki}
                    onClick={() => {
                      if (selected.bookId && onOpenWiki) {
                        onOpenWiki(entityWikiPath(selected.id), selected.bookId)
                      }
                    }}
                  >
                    {t('打开知识页')}
                  </FeatureHint>
                </div>
              )}
              {!selected.sourceCfi && selected.kind === 'concept' && (
                <p className="concept-graph-note">{t('这个概念没有可回溯的出处锚点。')}</p>
              )}
            </>
          ) : (
            <>
              <p className="concept-graph-kicker">{t('节点详情')}</p>
              <p className="concept-graph-note">
                {mode === '3d'
                  ? t('点一个节点查看掌握度与出处；3D 视图用于俯瞰，键盘导航请切回 2D。')
                  : layout === 'force'
                    ? t(
                        '点一个节点查看掌握度与出处；拖空白处平移、滚轮缩放、拖动节点会重新布局，双击跳到原文。',
                      )
                    : t('点一个节点查看掌握度与出处；方向键可逐个切换，回车打开原文。')}
              </p>
              <p className="concept-graph-note">
                {layout === 'force' && mode === '2d'
                  ? t('颜色=掌握度，大小=连接数；悬停或点选会点亮直接邻居，其余压暗。')
                  : t('颜色=掌握度，形状=类型，大小=连接数。未检验不是 0 分。')}
              </p>
              {mode === '2d' && layout === 'structure' && focusOn && (
                <p className="concept-graph-note">
                  {t('“聚焦选中”已开启：选中节点后只显示它的 2 跳邻域。')}
                </p>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  )
}

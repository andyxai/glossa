/**
 * 3D 概念图：3d-force-graph（MIT，three.js）按需加载，只作俯瞰视图。
 *
 * 默认 2D 聚焦视图仍是主视图；这里用圆球 + 常显文字标签，
 * 颜色编码掌握度、大小编码度数，实体类型放在标签提示与检查器里。
 * 节点按主题（同书同类型）聚成簇，书节点留在簇群中间；点击节点时整簇亮起、
 * 直接相邻节点半亮、其余节点与关系压暗，让“这一簇”一眼可辨。
 */
import { useEffect, useRef } from 'react'
import ForceGraph3D, { type ForceGraph3DInstance } from '3d-force-graph'
import {
  CanvasTexture,
  Group,
  LinearFilter,
  Mesh,
  MeshLambertMaterial,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  Vector3,
  type PerspectiveCamera,
} from 'three'
import {
  neighborhoodIds,
  type LearningGraph,
  type LearningGraphNode,
} from '../../services/learning/public.ts'
import { graphLayoutPlan } from '../../lib/graph-layout'
import { translate, useI18n } from '../../lib/i18n'
import { STATE_COLORS, STATE_LABELS, radiusOf, typeLabel } from './concept-graph-theme'
import './concept-graph-3d.css'

interface Props {
  graph: LearningGraph
  /** 完整关系图：3D 只画裁剪后的边，但高亮近邻要按完整关系算。 */
  fullGraph?: LearningGraph
  selectedId: string | null
  onSelect(id: string | null): void
}

type Node3D = LearningGraphNode & {
  x?: number
  y?: number
  z?: number
  vx?: number
  vy?: number
  vz?: number
}

interface Link3D {
  id: string
  from: string
  to: string
  source: string | Node3D
  target: string | Node3D
  kind: 'related' | 'contains'
  weight: number
}

interface NodeEntry {
  id: string
  color: string
  mesh: Mesh
}

const endpointId = (endpoint: string | Node3D): string =>
  typeof endpoint === 'string' ? endpoint : endpoint.id

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      default:
        return '&#39;'
    }
  })

const supportsWebGL = (): boolean => {
  try {
    const canvas = document.createElement('canvas')
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'))
  } catch {
    return false
  }
}

const materialCache = new Map<string, MeshLambertMaterial>()
const materialFor = (color: string): MeshLambertMaterial => {
  const cached = materialCache.get(color)
  if (cached) return cached
  const material = new MeshLambertMaterial({ color })
  materialCache.set(color, material)
  return material
}

const relatedMaterialCache = new Map<string, MeshLambertMaterial>()
const relatedMaterialFor = (color: string): MeshLambertMaterial => {
  const cached = relatedMaterialCache.get(color)
  if (cached) return cached
  const material = new MeshLambertMaterial({
    color,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  })
  relatedMaterialCache.set(color, material)
  return material
}

const dimMaterialCache = new Map<string, MeshLambertMaterial>()
const dimMaterialFor = (color: string): MeshLambertMaterial => {
  const cached = dimMaterialCache.get(color)
  if (cached) return cached
  const material = new MeshLambertMaterial({
    color,
    transparent: true,
    opacity: 0.08,
    depthWrite: false,
  })
  dimMaterialCache.set(color, material)
  return material
}

interface LabelStyle {
  key: string
  color: string
  screenHeight: number
  maxChars: number
  depthTest: boolean
}

const NODE_LABEL: LabelStyle = {
  key: 'node',
  color: '#eef4fb',
  screenHeight: 0.028,
  maxChars: 14,
  depthTest: true,
}

const CLUSTER_LABEL: LabelStyle = {
  key: 'cluster',
  color: '#a6c8e6',
  screenHeight: 0.034,
  maxChars: 16,
  depthTest: false,
}

/** 标签纹理基准像素尺寸从组件 CSS 变量读取（渲染参数，非 UI 字号）；兜底值仅供 CSS 未加载时降级。 */
const sceneLabelPx = (varName: string, fallback: number): number => {
  const host = document.querySelector('.concept-graph-3d')
  const raw = host ? getComputedStyle(host).getPropertyValue(varName).trim() : ''
  const value = Number.parseFloat(raw)
  return Number.isFinite(value) && value > 0 ? value : fallback
}

interface LabelTexture {
  texture: CanvasTexture
  aspect: number
}

/** 用 canvas 纹理做常显文字标签；同文案同样式共用一张纹理。 */
const labelSprite = (
  rawLabel: string,
  cache: Map<string, LabelTexture>,
  style: LabelStyle = NODE_LABEL,
): Sprite => {
  const text =
    rawLabel.length > style.maxChars ? `${rawLabel.slice(0, style.maxChars - 1)}…` : rawLabel
  const basePx =
    style.key === 'cluster'
      ? sceneLabelPx('--cg3d-cluster-label-px', 30)
      : sceneLabelPx('--cg3d-label-px', 26)
  const cacheKey = `${style.key}:${basePx}:${text}`
  let entry = cache.get(cacheKey)
  if (!entry) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const fontSize = basePx * dpr
    const padding = 8 * dpr
    // 字体栈运行时读宿主解析后的 --sans，避免私拼字体栈
    const family = getComputedStyle(document.body).fontFamily || 'sans-serif'
    const font = `600 ${fontSize}px ${family}`
    const measure = document.createElement('canvas').getContext('2d')
    if (!measure) throw new Error('canvas 2d context unavailable')
    measure.font = font
    const width = Math.ceil(measure.measureText(text).width) + padding * 2
    const height = Math.ceil(fontSize * 1.6)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas 2d context unavailable')
    ctx.font = font
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineWidth = 4 * dpr
    ctx.strokeStyle = 'rgba(8, 12, 18, 0.85)'
    ctx.strokeText(text, width / 2, height / 2)
    ctx.fillStyle = style.color
    ctx.fillText(text, width / 2, height / 2)
    const texture = new CanvasTexture(canvas)
    texture.minFilter = LinearFilter
    texture.needsUpdate = true
    entry = { texture, aspect: width / height }
    cache.set(cacheKey, entry)
  }
  const material = new SpriteMaterial({
    map: entry.texture,
    transparent: true,
    depthWrite: false,
    depthTest: style.depthTest,
    sizeAttenuation: false,
  })
  const sprite = new Sprite(material)
  sprite.scale.set(style.screenHeight * entry.aspect, style.screenHeight, 1)
  return sprite
}

const sphereCache = new Map<number, SphereGeometry>()
const sphereFor = (radius: number): SphereGeometry => {
  const key = Math.round(radius * 2) / 2
  const cached = sphereCache.get(key)
  if (cached) return cached
  const geometry = new SphereGeometry(key, 24, 16)
  sphereCache.set(key, geometry)
  return geometry
}

interface Bounds {
  center: { x: number; y: number; z: number }
  radius: number
}

const boundsOf = (nodes: readonly Node3D[]): Bounds => {
  const placed = nodes.filter((node) =>
    [node.x, node.y, node.z].every((value) => Number.isFinite(value)),
  )
  if (placed.length === 0) return { center: { x: 0, y: 0, z: 0 }, radius: 1 }
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (const node of placed) {
    minX = Math.min(minX, node.x as number)
    minY = Math.min(minY, node.y as number)
    minZ = Math.min(minZ, node.z as number)
    maxX = Math.max(maxX, node.x as number)
    maxY = Math.max(maxY, node.y as number)
    maxZ = Math.max(maxZ, node.z as number)
  }
  const center = {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    z: (minZ + maxZ) / 2,
  }
  const radius = placed.reduce(
    (value, node) =>
      Math.max(
        value,
        Math.hypot(
          (node.x as number) - center.x,
          (node.y as number) - center.y,
          (node.z as number) - center.z,
        ) + radiusOf(node),
      ),
    1,
  )
  return { center, radius }
}

/**
 * 按包围球取景。库自带的 zoomToFit 按包围盒角点算距离，立方体角点会把镜头推远，
 * 这里用视场角反算球半径所需距离；留出簇标题的余量，避免贴边被裁。
 */
const frameView = (
  view: ForceGraph3DInstance<Node3D, Link3D>,
  nodes: readonly Node3D[],
  duration = 0,
): void => {
  const { center, radius } = boundsOf(nodes)
  const camera = view.cameraPosition()
  let dx = camera.x - center.x
  let dy = camera.y - center.y
  let dz = camera.z - center.z
  const length = Math.hypot(dx, dy, dz)
  if (length < 1) {
    dx = 0
    dy = 0
    dz = 1
  } else {
    dx /= length
    dy /= length
    dz /= length
  }
  const perspective = view.camera() as PerspectiveCamera
  const vFov = (perspective.fov * Math.PI) / 180
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(0.2, perspective.aspect))
  const distance = (radius + 40) / Math.sin(Math.min(vFov, hFov) / 2) / 1.1
  view.cameraPosition(
    {
      x: center.x + dx * distance,
      y: center.y + dy * distance,
      z: center.z + dz * distance,
    },
    center,
    duration,
  )
}

/**
 * 标签按度数分位分层：远景只留约 12% 的枢纽（上限 60 个），中度 30%，
 * 拉近后全显。用分位而非固定度数，100 与 2000 节点能落在同一视觉密度。
 */
const labelCutoff = (sortedDegrees: readonly number[], ratio: number): number => {
  const count = sortedDegrees.length
  if (count === 0 || ratio >= 1) return 0
  const budget =
    ratio <= 0.15
      ? Math.min(36, Math.max(10, Math.round(count * ratio)))
      : Math.min(72, Math.max(24, Math.round(count * ratio)))
  return sortedDegrees[Math.min(budget, count) - 1] ?? 0
}

const clusterTitle = (graph: LearningGraph, key: string): string => {
  const node = graph.nodes.find((item) => item.id === key)
  if (node) {
    if (node.kind !== 'concept') return node.label
    return node.entityType ? translate(typeLabel(node.entityType)) : node.label
  }
  if (key.startsWith('type:')) {
    return translate(typeLabel(key.split(':').slice(2).join(':') || 'concept'))
  }
  return translate('其他')
}

export const ConceptGraph3D = ({ graph, fullGraph, selectedId, onSelect }: Props) => {
  const { t } = useI18n()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<ForceGraph3DInstance<Node3D, Link3D> | null>(null)
  const nodesRef = useRef<Node3D[]>([])
  const framedRef = useRef(false)
  const selectedRef = useRef<string | null>(selectedId)
  selectedRef.current = selectedId
  const entriesRef = useRef<Map<string, NodeEntry>>(new Map())
  const clusterSpritesRef = useRef<Map<string, Sprite>>(new Map())
  const clusterGroupRef = useRef<Group | null>(null)
  const labelCacheRef = useRef<Map<string, LabelTexture>>(new Map())
  const nodeObjectBuilderRef = useRef<((node: Node3D) => Group) | null>(null)
  const highlightApiRef = useRef<((id: string | null) => void) | null>(null)
  const labelsRef = useRef<{
    update(): void
    setBounds(next: Bounds): void
    reset(): void
    register(id: string, sprite: Sprite, degree: number): void
    setHighlight(next: ReadonlySet<string> | null, focusId: string | null): void
  } | null>(null)
  const webgl = supportsWebGL()

  useEffect(() => {
    const container = containerRef.current
    if (!container || !webgl) return
    const labelCache = new Map<string, LabelTexture>()
    labelCacheRef.current = labelCache
    const sprites = new Map<string, Sprite>()
    let ordered: Sprite[] = []
    let degrees: number[] = []
    let degreesDirty = true
    let bounds: Bounds = { center: { x: 0, y: 0, z: 0 }, radius: 1 }
    let highlight: ReadonlySet<string> | null = null
    let focusId: string | null = null
    let forceAllLabels = false
    const projected = new Vector3()

    // 标签互相压字时按度数优先保留枢纽；屏幕上放不下的直接隐藏。
    const updateLabels = () => {
      const view = viewRef.current
      const camera = view?.cameraPosition()
      if (!view || !camera) return
      const distance = Math.hypot(
        camera.x - bounds.center.x,
        camera.y - bounds.center.y,
        camera.z - bounds.center.z,
      )
      if (degreesDirty) {
        ordered = [...sprites.values()].sort(
          (left, right) => (right.userData.degree as number) - (left.userData.degree as number),
        )
        degrees = ordered.map((sprite) => sprite.userData.degree as number)
        degreesDirty = false
      }
      const count = sprites.size
      const ratio =
        count <= 25
          ? 1
          : distance > bounds.radius * 1.8
            ? 0.12
            : distance > bounds.radius * 1.2
              ? 0.3
              : 1
      const baseCutoff = labelCutoff(degrees, ratio)
      const litCutoff = labelCutoff(degrees, 0.3)
      const width = container.clientWidth || 900
      const height = container.clientHeight || 560
      const cameraObject = view.camera()
      const placed: Array<[number, number, number, number]> = []
      const collide = count <= 800
      // 簇标题先占位，节点标签不再压在标题上。
      for (const sprite of clusterSpritesRef.current.values()) {
        if (!sprite.visible) continue
        sprite.getWorldPosition(projected).project(cameraObject)
        if (projected.z > 1) continue
        placed.push([
          (projected.x * 0.5 + 0.5) * width,
          (-projected.y * 0.5 + 0.5) * height,
          sprite.scale.x * height,
          sprite.scale.y * height,
        ])
      }
      // 聚焦节点的标签永远优先占位，避免被更高度的邻居挤掉。
      const focusSprite = highlight !== null && focusId ? sprites.get(focusId) : undefined
      const order = focusSprite
        ? [focusSprite, ...ordered.filter((sprite) => sprite !== focusSprite)]
        : ordered
      for (const sprite of order) {
        const id = sprite.userData.labelId as string
        const degree = sprite.userData.degree as number
        let visible =
          highlight === null
            ? degree >= baseCutoff
            : highlight.has(id) &&
              // 高亮时只留近邻标签，压暗的节点连文字一起收起。
              (id === focusId || forceAllLabels || degree >= litCutoff)
        if (visible && collide) {
          sprite.getWorldPosition(projected).project(cameraObject)
          if (projected.z > 1) {
            visible = false
          } else {
            const x = (projected.x * 0.5 + 0.5) * width
            const y = (-projected.y * 0.5 + 0.5) * height
            const boxWidth = sprite.scale.x * height
            const boxHeight = sprite.scale.y * height
            for (const [otherX, otherY, otherWidth, otherHeight] of placed) {
              if (
                Math.abs(x - otherX) * 2 < boxWidth + otherWidth &&
                Math.abs(y - otherY) * 2 < boxHeight + otherHeight
              ) {
                visible = false
                break
              }
            }
            if (visible) placed.push([x, y, boxWidth, boxHeight])
          }
        }
        sprite.visible = visible
        sprite.material.opacity = 1
        // 选中节点的标签压在所有球体之上，避免被前排节点遮住半个词。
        const focused = highlight !== null && id === focusId
        sprite.renderOrder = focused ? 20 : 0
        sprite.material.depthTest = !focused
      }
    }
    labelsRef.current = {
      update: updateLabels,
      setBounds(next) {
        bounds = next
      },
      reset() {
        sprites.clear()
        ordered = []
        degrees = []
        degreesDirty = true
      },
      register(id, sprite, degree) {
        sprite.userData.labelId = id
        sprite.userData.degree = degree
        sprites.set(id, sprite)
        degreesDirty = true
      },
      setHighlight(next, nextFocus) {
        highlight = next
        focusId = nextFocus
        forceAllLabels = next !== null && next.size <= 60
        updateLabels()
      },
    }

    const buildNodeObject = (node: Node3D): Group => {
      const color = node.kind === 'concept' ? STATE_COLORS[node.state] : STATE_COLORS.untested
      const radius = Math.max(5, radiusOf(node)) * 1.15
      const group = new Group()
      const mesh = new Mesh(sphereFor(radius), materialFor(color))
      group.add(mesh)
      entriesRef.current.set(node.id, { id: node.id, color, mesh })
      // 主题节点的名字由簇标题承担，避免同一位置叠两层文字。
      if (node.kind !== 'topic') {
        const sprite = labelSprite(node.label, labelCache)
        sprite.position.y = radius + 7
        labelsRef.current?.register(node.id, sprite, node.degree)
        group.add(sprite)
      }
      return group
    }
    nodeObjectBuilderRef.current = buildNodeObject

    // 库的默认导出不带泛型参数（类型声明里构造签名丢了泛型），这里按运行时同一实例断言。
    const view = new ForceGraph3D(container) as unknown as ForceGraph3DInstance<Node3D, Link3D>
    view
      .width(container.clientWidth || 900)
      .height(container.clientHeight || 560)
      .backgroundColor('rgba(0,0,0,0)')
      .showNavInfo(false)
      .cooldownTicks(200)
      .nodeLabel((node) => {
        const state = translate(STATE_LABELS[node.state] ?? node.state)
        const score =
          node.mastery === null
            ? translate('未检验')
            : translate('{score} 分', { score: Math.round(node.mastery) })
        const type = translate(typeLabel(node.entityType))
        return `<div style="padding:4px 8px;border-radius:6px;background:color-mix(in srgb, var(--scrim) 92%, transparent);color:var(--on-scrim);font-size:var(--text-xs);line-height:1.5">
          <strong>${escapeHtml(node.label)}</strong><br/>${escapeHtml(type)} · ${escapeHtml(state)} · ${escapeHtml(score)}
        </div>`
      })
      .linkOpacity(0.6)
      .onNodeClick((node) => onSelect(node.id))
      .onBackgroundClick(() => onSelect(null))
    viewRef.current = view
    let frame = 0
    const tick = () => {
      updateLabels()
      frame = window.requestAnimationFrame(tick)
    }
    frame = window.requestAnimationFrame(tick)

    const resize = () => {
      if (!container.clientWidth || !container.clientHeight) return
      view.width(container.clientWidth).height(container.clientHeight)
    }
    const observer = new ResizeObserver(resize)
    observer.observe(container)
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
      for (const sprite of sprites.values()) sprite.material.dispose()
      for (const sprite of clusterSpritesRef.current.values()) sprite.material.dispose()
      for (const entry of labelCache.values()) entry.texture.dispose()
      labelCache.clear()
      clusterGroupRef.current?.parent?.remove(clusterGroupRef.current)
      entriesRef.current.clear()
      clusterSpritesRef.current.clear()
      nodeObjectBuilderRef.current = null
      highlightApiRef.current = null
      view._destructor()
      viewRef.current = null
      nodesRef.current = []
      framedRef.current = false
      labelsRef.current = null
    }
    // 3D 实例只创建一次；数据与选中变化由下面的 effect 处理
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [webgl])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    labelsRef.current?.reset()
    entriesRef.current.clear()
    const previous = new Map(nodesRef.current.map((node) => [node.id, node]))
    const nodes = graph.nodes.map((node): Node3D => {
      const position = previous.get(node.id)
      return { ...node, x: position?.x, y: position?.y, z: position?.z }
    })
    nodesRef.current = nodes
    const links: Link3D[] = graph.edges.map((edge) => ({
      ...edge,
      source: edge.from,
      target: edge.to,
    }))
    const {
      membership,
      centers,
      chargeStrength,
      clusterPull,
      bookPull,
      linkDistance,
      linkStrength,
    } = graphLayoutPlan(graph)
    const previousGroup = clusterGroupRef.current
    if (previousGroup) {
      previousGroup.parent?.remove(previousGroup)
      clusterGroupRef.current = null
    }
    clusterSpritesRef.current.clear()

    // 主题簇：同簇节点被拉向各自簇心，跨簇关系拉长，簇之间留出明显间隔。
    const clusterForce = (alpha: number): void => {
      const pull = clusterPull * alpha
      for (const node of nodes) {
        if (![node.x, node.y, node.z].every((value) => Number.isFinite(value))) continue
        const x = node.x as number
        const y = node.y as number
        const z = node.z as number
        const key = membership.get(node.id)
        const plan = key ? centers.get(key) : undefined
        if (plan) {
          node.vx = (node.vx ?? 0) + (plan.center.x - x) * pull
          node.vy = (node.vy ?? 0) + (plan.center.y - y) * pull
          node.vz = (node.vz ?? 0) + (plan.center.z - z) * pull
        } else if (node.kind === 'book') {
          // 书没有类型簇，给一点向心拉力，让它落在簇群中间。
          node.vx = (node.vx ?? 0) - x * pull * bookPull
          node.vy = (node.vy ?? 0) - y * pull * bookPull
          node.vz = (node.vz ?? 0) - z * pull * bookPull
        }
      }
    }
    const sameCluster = (link: Link3D): boolean => {
      const from = membership.get(endpointId(link.source))
      const to = membership.get(endpointId(link.target))
      return Boolean(from) && from === to
    }

    view.graphData({ nodes, links })
    view.nodeThreeObject((node) => {
      const builder = nodeObjectBuilderRef.current
      return builder ? builder(node) : new Group()
    })
    view.d3Force('center', null)
    view.d3Force('cluster', clusterForce)
    const charge = view.d3Force('charge') as { strength(value: number): unknown } | undefined
    charge?.strength(chargeStrength)
    const linkForce = view.d3Force('link') as unknown as
      | {
          distance(fn: (link: Link3D) => number): unknown
          strength(fn: (link: Link3D) => number): unknown
        }
      | undefined
    linkForce?.distance((link) =>
      sameCluster(link) ? linkDistance.sameCluster : linkDistance.crossCluster,
    )
    linkForce?.strength((link) =>
      sameCluster(link) ? linkStrength.sameCluster : linkStrength.crossCluster,
    )
    view.d3ReheatSimulation()

    // 簇标签：告诉用户这一团是什么；只有一个簇时不加。
    if (centers.size > 1) {
      const group = new Group()
      for (const [key, plan] of centers) {
        const sprite = labelSprite(clusterTitle(graph, key), labelCacheRef.current, CLUSTER_LABEL)
        sprite.position.set(plan.center.x, plan.center.y + 70, plan.center.z)
        sprite.renderOrder = 10
        group.add(sprite)
        clusterSpritesRef.current.set(key, sprite)
      }
      view.scene().add(group)
      clusterGroupRef.current = group
    }

    let activeHighlight: ReadonlySet<string> | null = null
    const linkColorOf = (link: Link3D): string => {
      if (activeHighlight) {
        const lit =
          activeHighlight.has(endpointId(link.source)) &&
          activeHighlight.has(endpointId(link.target))
        if (!lit) return link.kind === 'contains' ? '#252c34' : '#1f2a36'
      }
      if (link.kind === 'contains') {
        return sameCluster(link) ? 'rgba(140,155,172,0.34)' : 'rgba(120,134,150,0.2)'
      }
      return sameCluster(link) ? 'rgba(96,165,250,0.4)' : 'rgba(96,165,250,0.16)'
    }

    const applyHighlight = (id: string | null): void => {
      const graphForHighlight = fullGraph ?? graph
      const selectedCluster = id ? membership.get(id) : null
      const ids =
        id === null
          ? null
          : neighborhoodIds(graphForHighlight.nodes, graphForHighlight.edges, id, 1)
      if (ids && selectedCluster) {
        for (const [nodeId, key] of membership) {
          if (key === selectedCluster) ids.add(nodeId)
        }
      }
      activeHighlight = ids
      labelsRef.current?.setHighlight(ids, id)
      for (const entry of entriesRef.current.values()) {
        const lit = ids === null || ids.has(entry.id)
        const inCluster = selectedCluster !== null && membership.get(entry.id) === selectedCluster
        entry.mesh.material =
          ids === null || (lit && (inCluster || entry.id === id))
            ? materialFor(entry.color)
            : lit
              ? relatedMaterialFor(entry.color)
              : dimMaterialFor(entry.color)
        entry.mesh.scale.setScalar(ids !== null && entry.id === id ? 1.3 : 1)
      }
      for (const [key, sprite] of clusterSpritesRef.current) {
        sprite.material.opacity = ids === null || key === selectedCluster ? 1 : 0.1
      }
      view.linkColor(linkColorOf)
    }
    highlightApiRef.current = applyHighlight
    applyHighlight(selectedRef.current)

    // 布局收敛后再取景；立刻 fit 会把刚开始收拢的坐标框死。
    view.onEngineStop(() => {
      labelsRef.current?.setBounds(boundsOf(nodesRef.current))
      if (!framedRef.current && nodesRef.current.length > 0) {
        framedRef.current = true
        frameView(view, nodesRef.current, 600)
      }
      labelsRef.current?.update()
    })
  }, [graph, fullGraph])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    highlightApiRef.current?.(selectedId)
    if (!selectedId) return
    // 布局稳定后再飞镜头；刚加载时坐标可能还是 NaN
    const timer = window.setTimeout(() => {
      const node = nodesRef.current.find((item) => item.id === selectedId)
      if (!node || ![node.x, node.y, node.z].every((value) => Number.isFinite(value))) return
      const { x = 0, y = 0, z = 0 } = node
      const camera = view.cameraPosition()
      let dx = camera.x - x
      let dy = camera.y - y
      let dz = camera.z - z
      const length = Math.hypot(dx, dy, dz)
      if (length < 1) {
        dx = 0
        dy = 0
        dz = 1
      }
      const orbit = Math.hypot(camera.x, camera.y, camera.z)
      const distance = Math.max(80, orbit * 0.35)
      const scale = distance / Math.max(1, Math.hypot(dx, dy, dz))
      view.cameraPosition(
        { x: x + dx * scale, y: y + dy * scale, z: z + dz * scale },
        { x, y, z },
        900,
      )
      window.setTimeout(() => labelsRef.current?.update(), 950)
    }, 400)
    return () => window.clearTimeout(timer)
  }, [selectedId])

  if (!webgl) {
    return (
      <p className="concept-graph-3d-note">
        {t('当前 WebView 不支持 WebGL，3D 视图不可用；2D 视图仍可正常使用。')}
      </p>
    )
  }

  return (
    <div
      ref={containerRef}
      className="concept-graph-3d"
      role="img"
      aria-label={t('3D 概念图：节点按主题聚簇，点击节点高亮近邻与同簇；拖拽旋转、滚轮缩放')}
    />
  )
}

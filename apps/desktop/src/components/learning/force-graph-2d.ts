/**
 * Obsidian 风格的 2D 力导向视图：画布渲染、平移缩放、拖拽、悬停点亮直接邻居。
 *
 * 物理与配色都从外部注入，渲染器本身不依赖 Tauri 与掌握度模型；
 * 仓外对比页因此能复用同一份渲染代码，验收脚本也能直接量 stats()。
 */
import { translate } from '../../lib/i18n'

export interface ForceGraph2DNode {
  id: string
  label: string
  kind: 'concept' | 'book' | 'topic'
  /** 概念节点按掌握度取色；书/主题传 null 用弱化色。 */
  color: string | null
  radius: number
  degree: number
  sourceCfi: string | null
  bookId: string | null
}

export interface ForceGraph2DLink {
  id: string
  source: string
  target: string
  kind: 'contains' | 'related'
  weight: number
}

export interface ForceSimNode {
  id: string
  x: number
  y: number
  vx?: number
  vy?: number
  radius?: number
  pinned?: boolean
}

export interface ForceSimLink {
  source: string
  target: string
  weight?: number
  distance?: number
}

export interface ForceSimOptions {
  linkDistance?: number
  linkStrength?: number
  charge?: number
  range?: number
  gravity?: number
  centerX?: number
  centerY?: number
  collision?: number
  damping?: number
  maxVelocity?: number
}

export type ForceStepper = (
  nodes: ForceSimNode[],
  links: ForceSimLink[],
  options: ForceSimOptions,
  alpha: number,
) => void

export interface ForceGraph2DOptions {
  canvas: HTMLCanvasElement
  nodes: readonly ForceGraph2DNode[]
  links: readonly ForceGraph2DLink[]
  /** 结构布局给出的初始坐标；缺省按圆环确定性铺开。 */
  initialPosition?: ReadonlyMap<string, { x: number; y: number }>
  stepForce: ForceStepper
  selectedId?: string | null
  onSelect?(id: string | null): void
  onOpen?(id: string): void
}

export interface ForceGraph2DStats {
  nodes: number
  edges: number
  labels: number
  k: number
  alpha: number
  layoutMs: number
  width: number
  height: number
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null
}

export interface ForceGraph2DHandle {
  update(
    nodes: readonly ForceGraph2DNode[],
    links: readonly ForceGraph2DLink[],
    initialPosition?: ReadonlyMap<string, { x: number; y: number }>,
  ): void
  setSelected(id: string | null): void
  focusNode(id: string): void
  zoomBy(factor: number): void
  fit(): void
  stats(): ForceGraph2DStats
  destroy(): void
}

interface Theme {
  surface: string
  ink: string
  inkMuted: string
  inkFaint: string
  accent: string
}

interface Transform {
  k: number
  x: number
  y: number
}

/** 对比页也用这份参数做离线松弛，避免两边手感不一致。 */
export const FORCE_GRAPH_2D_OPTIONS: ForceSimOptions = {
  linkDistance: 90,
  linkStrength: 0.5,
  charge: 220,
  range: 260,
  gravity: 0.02,
  collision: 4,
  damping: 0.85,
  maxVelocity: 18,
}

const RELAX_ITERATIONS = 100
const FORCE_OPTIONS = FORCE_GRAPH_2D_OPTIONS

const MIN_K = 0.12
const MAX_K = 5
const LABEL_FONT =
  '11px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'

const readTheme = (canvas: HTMLCanvasElement): Theme => {
  const style = getComputedStyle(canvas)
  const read = (name: string, fallback: string): string => {
    const value = style.getPropertyValue(name).trim()
    return value || fallback
  }
  return {
    surface: read('--surface', '#ffffff'),
    ink: read('--ink', '#1b1f24'),
    inkMuted: read('--ink-muted', '#5b6470'),
    inkFaint: read('--ink-faint', '#8b93a1'),
    accent: read('--accent', '#4c9f70'),
  }
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

export function createForceGraph2D(options: ForceGraph2DOptions): ForceGraph2DHandle {
  const canvas = options.canvas
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error(translate('无法创建 2D 画布上下文'))

  let theme = readTheme(canvas)
  let nodes = options.nodes.slice()
  let links = options.links.slice()
  let selectedId = options.selectedId ?? null
  let hoverId: string | null = null
  let transform: Transform = { k: 1, x: 0, y: 0 }
  let simNodes: ForceSimNode[] = []
  let simLinks: ForceSimLink[] = []
  let adjacency = new Map<string, Set<string>>()
  let width = 0
  let height = 0
  let layoutMs = 0
  let alpha = 0
  let frame = 0
  let fitted = false
  let lastLabelCount = 0
  let destroyed = false
  const reducedMotion =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

  const byId = new Map<string, ForceGraph2DNode>()
  let simById = new Map<string, ForceSimNode>()

  const pointer = {
    mode: 'idle' as 'idle' | 'pan' | 'drag',
    pointerId: -1,
    startClientX: 0,
    startClientY: 0,
    lastClientX: 0,
    lastClientY: 0,
    moved: false,
    node: null as ForceSimNode | null,
    startNodeX: 0,
    startNodeY: 0,
  }

  const nodeRadius = (node: ForceGraph2DNode): number => Math.max(2.5, node.radius * transform.k)

  const rebuild = (
    nextNodes: readonly ForceGraph2DNode[],
    nextLinks: readonly ForceGraph2DLink[],
    initialPosition?: ReadonlyMap<string, { x: number; y: number }>,
  ): void => {
    nodes = nextNodes.slice()
    links = nextLinks.slice()
    byId.clear()
    for (const node of nodes) byId.set(node.id, node)
    if (hoverId && !byId.has(hoverId)) hoverId = null
    if (selectedId && !byId.has(selectedId)) selectedId = null

    const previous = new Map(simNodes.map((node) => [node.id, node]))
    const centerX = width > 0 ? width / 2 : 600
    const centerY = height > 0 ? height / 2 : 380
    const ring = Math.max(80, Math.min(centerX, centerY) * 0.7)

    simNodes = nodes.map((node, index) => {
      const kept = previous.get(node.id)
      const initial = initialPosition?.get(node.id)
      const angle = index * 2.399963
      const radius = initial ? 0 : ring * Math.sqrt((index + 1) / Math.max(1, nodes.length))
      return {
        id: node.id,
        x: kept?.x ?? initial?.x ?? centerX + Math.cos(angle) * radius,
        y: kept?.y ?? initial?.y ?? centerY + Math.sin(angle) * radius,
        vx: 0,
        vy: 0,
        radius: node.radius,
      }
    })

    simById = new Map(simNodes.map((node) => [node.id, node]))
    simLinks = links.map((link) => ({
      source: link.source,
      target: link.target,
      weight: link.kind === 'contains' ? 2.2 : Math.max(0.35, Math.min(2, link.weight)),
    }))

    adjacency = new Map()
    for (const link of links) {
      if (!adjacency.has(link.source)) adjacency.set(link.source, new Set())
      if (!adjacency.has(link.target)) adjacency.set(link.target, new Set())
      adjacency.get(link.source)?.add(link.target)
      adjacency.get(link.target)?.add(link.source)
    }

    const started = performance.now()
    relax(simNodes, simLinks, RELAX_ITERATIONS)
    layoutMs = Math.round(performance.now() - started)

    if (!fitted) fit()
    draw()
  }

  const relax = (simList: ForceSimNode[], simEdges: ForceSimLink[], iterations: number): void => {
    const total = Math.max(1, iterations)
    const decay = Math.pow(0.01, 1 / Math.max(1, total - 1))
    let value = 1
    for (let step = 0; step < total; step += 1) {
      options.stepForce(simList, simEdges, FORCE_OPTIONS, value)
      value *= decay
    }
    for (const node of simList) {
      node.vx = 0
      node.vy = 0
    }
  }

  const bounds = (): ForceGraph2DStats['bounds'] => {
    if (simNodes.length === 0) return null
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const node of simNodes) {
      minX = Math.min(minX, node.x)
      minY = Math.min(minY, node.y)
      maxX = Math.max(maxX, node.x)
      maxY = Math.max(maxY, node.y)
    }
    return { minX, minY, maxX, maxY }
  }

  const fit = (): void => {
    if (width <= 0 || height <= 0) return
    const box = bounds()
    if (!box) return
    // 节点半径也要算进包围盒，否则边缘的圆会被画布裁掉一截。
    let maxRadius = 0
    for (const node of nodes) maxRadius = Math.max(maxRadius, node.radius)
    const padding = 36
    const minX = box.minX - maxRadius
    const minY = box.minY - maxRadius
    const maxX = box.maxX + maxRadius
    const maxY = box.maxY + maxRadius
    const spanX = Math.max(1, maxX - minX)
    const spanY = Math.max(1, maxY - minY)
    const k = clamp(
      Math.min((width - padding * 2) / spanX, (height - padding * 2) / spanY),
      MIN_K,
      2.4,
    )
    transform = {
      k,
      x: width / 2 - ((minX + maxX) / 2) * k,
      y: height / 2 - ((minY + maxY) / 2) * k,
    }
    fitted = true
  }

  const emphasis = (): { id: string; ids: Set<string> } | null => {
    const id = hoverId ?? selectedId
    if (!id || !byId.has(id)) return null
    const ids = new Set<string>([id])
    for (const neighbor of adjacency.get(id) ?? []) ids.add(neighbor)
    return { id, ids }
  }

  const pick = (sx: number, sy: number): { screen: ForceGraph2DNode; sim: ForceSimNode } | null => {
    for (let index = simNodes.length - 1; index >= 0; index -= 1) {
      const sim = simNodes[index]
      const node = byId.get(sim.id)
      if (!node) continue
      const screenX = sim.x * transform.k + transform.x
      const screenY = sim.y * transform.k + transform.y
      const limit = nodeRadius(node) + 4
      if (Math.hypot(sx - screenX, sy - screenY) <= limit) {
        return { screen: node, sim }
      }
    }
    return null
  }

  const draw = (): void => {
    if (destroyed || width <= 0 || height <= 0) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)
    ctx.translate(transform.x, transform.y)
    ctx.scale(transform.k, transform.k)

    const active = emphasis()
    const activeEdges = new Set<string>()
    if (active) {
      for (const link of links) {
        if (active.ids.has(link.source) && active.ids.has(link.target)) {
          if (link.source === active.id || link.target === active.id) activeEdges.add(link.id)
        }
      }
    }

    ctx.lineWidth = 1 / Math.max(0.2, transform.k)
    for (const link of links) {
      const from = simById.get(link.source)
      const to = simById.get(link.target)
      if (!from || !to) continue
      const related = activeEdges.has(link.id)
      const dimmed = active !== null && !active.ids.has(link.source)
      if (active && !active.ids.has(link.source) && !active.ids.has(link.target)) continue
      const base = link.kind === 'contains' ? 0.16 : Math.min(0.5, 0.14 + link.weight * 0.12)
      ctx.strokeStyle = related ? theme.accent : theme.inkFaint
      ctx.globalAlpha = dimmed ? 0.05 : related ? 0.85 : base
      ctx.beginPath()
      ctx.moveTo(from.x, from.y)
      ctx.lineTo(to.x, to.y)
      ctx.stroke()
    }
    ctx.globalAlpha = 1

    for (const sim of simNodes) {
      const node = byId.get(sim.id)
      if (!node) continue
      const isSelected = node.id === selectedId
      const dimmedByFocus = active !== null && !active.ids.has(node.id) && node.id !== active.id
      const fill = node.color ?? theme.inkFaint
      const radius = Math.max(2, node.radius) * (isSelected ? 1.15 : 1)
      ctx.globalAlpha = dimmedByFocus ? 0.1 : 1
      ctx.beginPath()
      ctx.arc(sim.x, sim.y, radius, 0, Math.PI * 2)
      ctx.fillStyle = fill
      ctx.fill()
      if (isSelected) {
        ctx.lineWidth = 2 / Math.max(0.6, transform.k)
        ctx.strokeStyle = theme.ink
        ctx.stroke()
      }
    }
    ctx.globalAlpha = 1
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    drawLabels(active)
    drawHint()
  }

  const drawLabels = (active: { id: string; ids: Set<string> } | null): void => {
    const visible = transform.k >= 0.42 || active !== null || simNodes.length <= 80
    if (!visible) {
      lastLabelCount = 0
      return
    }
    const baseOpacity = clamp((transform.k - 0.34) / 0.34, 0, 1)
    const ranked = simNodes
      .map((sim) => {
        const node = byId.get(sim.id)
        return node ? { sim, node } : null
      })
      .filter((entry): entry is { sim: ForceSimNode; node: ForceGraph2DNode } => entry !== null)
      .sort((left, right) => {
        const rank = (node: ForceGraph2DNode): number =>
          node.id === selectedId
            ? 0
            : node.id === hoverId
              ? 1
              : active?.ids.has(node.id)
                ? 2
                : node.kind === 'book'
                  ? 3
                  : node.kind === 'topic'
                    ? 4
                    : 5
        const delta = rank(left.node) - rank(right.node)
        return delta !== 0 ? delta : right.node.degree - left.node.degree
      })

    const placed: { x: number; y: number; w: number; h: number }[] = []
    ctx.font = LABEL_FONT
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    let drawn = 0
    for (const { sim, node } of ranked) {
      const focused = node.id === selectedId || node.id === hoverId
      const labeled =
        focused ||
        active?.ids.has(node.id) ||
        node.kind === 'book' ||
        node.kind === 'topic' ||
        transform.k >= 1.15 ||
        (transform.k >= 0.85 && topLabelIds().has(node.id))
      if (!labeled) continue
      if (active && !active.ids.has(node.id)) continue
      const sx = sim.x * transform.k + transform.x
      const sy = sim.y * transform.k + transform.y
      if (sx < -60 || sy < -20 || sx > width + 60 || sy > height + 20) continue
      const text = node.label.length > 24 ? `${node.label.slice(0, 23)}…` : node.label
      const textWidth = ctx.measureText(text).width
      const x = sx + nodeRadius(node) + 5
      const y = sy
      const box = { x, y: y - 8, w: textWidth + 2, h: 16 }
      if (!focused) {
        const collides = placed.some(
          (other) =>
            box.x < other.x + other.w &&
            box.x + box.w > other.x &&
            box.y < other.y + other.h &&
            box.y + box.h > other.y,
        )
        if (collides) continue
      }
      if (drawn >= 90 && !focused) continue
      placed.push(box)
      ctx.globalAlpha = focused ? 1 : baseOpacity * 0.92
      ctx.lineWidth = 3
      ctx.strokeStyle = theme.surface
      ctx.strokeText(text, x, y)
      ctx.fillStyle = node.id === selectedId ? theme.ink : theme.inkMuted
      ctx.fillText(text, x, y)
      drawn += 1
    }
    ctx.globalAlpha = 1
    lastLabelCount = drawn
  }

  // 按节点引用缓存：同一份图不重复排序，换书后自然失效。
  let cachedLabelNodes: readonly ForceGraph2DNode[] | null = null
  let cachedLabelIds = new Set<string>()
  const topLabelIds = (): Set<string> => {
    if (cachedLabelNodes === nodes) return cachedLabelIds
    const keep = nodes.length <= 100 ? 18 : 24
    cachedLabelIds = new Set(
      [...nodes]
        .sort((left, right) => right.degree - left.degree)
        .slice(0, keep)
        .map((node) => node.id),
    )
    cachedLabelNodes = nodes
    return cachedLabelIds
  }

  const drawHint = (): void => {
    if (nodes.length > 40 || transform.k > 1.6) return
    ctx.font = LABEL_FONT
    ctx.fillStyle = theme.inkFaint
    ctx.globalAlpha = 0.8
    ctx.fillText(translate('滚轮缩放 · 拖空白处平移 · 悬停点亮邻居'), 12, height - 12)
    ctx.globalAlpha = 1
  }

  const resize = (): void => {
    const rect = canvas.getBoundingClientRect()
    const nextWidth = Math.max(1, Math.round(rect.width))
    const nextHeight = Math.max(1, Math.round(rect.height))
    if (nextWidth === width && nextHeight === height) return
    width = nextWidth
    height = nextHeight
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    theme = readTheme(canvas)
    if (!fitted) fit()
    draw()
  }

  const startLoop = (): void => {
    if (frame !== 0 || destroyed) return
    const tick = (): void => {
      frame = 0
      if (alpha > 0.01) {
        options.stepForce(simNodes, simLinks, FORCE_OPTIONS, alpha)
        alpha *= 0.92
        if (alpha <= 0.01) {
          for (const node of simNodes) {
            node.vx = 0
            node.vy = 0
          }
        }
        draw()
        frame = requestAnimationFrame(tick)
      } else {
        draw()
      }
    }
    frame = requestAnimationFrame(tick)
  }

  const reheat = (): void => {
    if (reducedMotion) {
      relax(simNodes, simLinks, 90)
      draw()
      return
    }
    alpha = Math.max(alpha, 0.55)
    startLoop()
  }

  const onPointerDown = (event: PointerEvent): void => {
    const rect = canvas.getBoundingClientRect()
    const sx = event.clientX - rect.left
    const sy = event.clientY - rect.top
    const hit = pick(sx, sy)
    pointer.pointerId = event.pointerId
    pointer.moved = false
    pointer.startClientX = event.clientX
    pointer.startClientY = event.clientY
    pointer.lastClientX = event.clientX
    pointer.lastClientY = event.clientY
    if (hit) {
      pointer.mode = 'drag'
      pointer.node = hit.sim
      pointer.startNodeX = hit.sim.x
      pointer.startNodeY = hit.sim.y
      hit.sim.pinned = true
      canvas.style.cursor = 'grabbing'
    } else {
      pointer.mode = 'pan'
      canvas.style.cursor = 'grabbing'
    }
    canvas.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: PointerEvent): void => {
    const rect = canvas.getBoundingClientRect()
    const sx = event.clientX - rect.left
    const sy = event.clientY - rect.top
    if (pointer.mode === 'idle') {
      const hit = pick(sx, sy)
      const nextHover = hit?.screen.id ?? null
      if (nextHover !== hoverId) {
        hoverId = nextHover
        canvas.style.cursor = nextHover ? 'pointer' : 'grab'
        draw()
      }
      return
    }
    if (pointer.pointerId !== event.pointerId) return
    const dx = event.clientX - pointer.startClientX
    const dy = event.clientY - pointer.startClientY
    if (Math.hypot(dx, dy) > 4) pointer.moved = true
    if (pointer.mode === 'drag' && pointer.node) {
      pointer.node.x = pointer.startNodeX + dx / transform.k
      pointer.node.y = pointer.startNodeY + dy / transform.k
      alpha = Math.max(alpha, 0.2)
      draw()
      return
    }
    if (pointer.mode === 'pan') {
      transform = {
        ...transform,
        x: transform.x + (event.clientX - pointer.lastClientX),
        y: transform.y + (event.clientY - pointer.lastClientY),
      }
      pointer.lastClientX = event.clientX
      pointer.lastClientY = event.clientY
      draw()
    }
  }

  const onPointerUp = (event: PointerEvent): void => {
    if (pointer.pointerId !== event.pointerId) return
    const mode = pointer.mode
    const moved = pointer.moved
    const node = pointer.node
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
    pointer.mode = 'idle'
    pointer.node = null
    pointer.pointerId = -1
    canvas.style.cursor = 'grab'
    if (mode === 'drag' && node) {
      node.pinned = false
      const screenNode = byId.get(node.id)
      if (!moved && screenNode) {
        setSelected(screenNode.id)
        options.onSelect?.(screenNode.id)
      } else {
        reheat()
      }
      return
    }
    if (mode === 'pan' && !moved) {
      setSelected(null)
      options.onSelect?.(null)
    }
  }

  const onPointerLeave = (): void => {
    if (pointer.mode !== 'idle') return
    if (hoverId !== null) {
      hoverId = null
      canvas.style.cursor = 'grab'
      draw()
    }
  }

  const onWheel = (event: WheelEvent): void => {
    event.preventDefault()
    const rect = canvas.getBoundingClientRect()
    const sx = event.clientX - rect.left
    const sy = event.clientY - rect.top
    const nextK = clamp(transform.k * Math.exp(-event.deltaY * 0.0015), MIN_K, MAX_K)
    const ratio = nextK / transform.k
    transform = {
      k: nextK,
      x: sx - (sx - transform.x) * ratio,
      y: sy - (sy - transform.y) * ratio,
    }
    draw()
  }

  const onDoubleClick = (event: MouseEvent): void => {
    const rect = canvas.getBoundingClientRect()
    const hit = pick(event.clientX - rect.left, event.clientY - rect.top)
    if (hit) options.onOpen?.(hit.screen.id)
  }

  const setSelected = (id: string | null): void => {
    selectedId = id
    draw()
  }

  canvas.style.cursor = 'grab'
  canvas.style.touchAction = 'none'
  canvas.addEventListener('pointerdown', onPointerDown)
  canvas.addEventListener('pointermove', onPointerMove)
  canvas.addEventListener('pointerup', onPointerUp)
  canvas.addEventListener('pointercancel', onPointerUp)
  canvas.addEventListener('pointerleave', onPointerLeave)
  canvas.addEventListener('wheel', onWheel, { passive: false })
  canvas.addEventListener('dblclick', onDoubleClick)

  const observer = new ResizeObserver(() => resize())
  observer.observe(canvas)
  resize()
  rebuild(options.nodes, options.links, options.initialPosition)

  return {
    update(nextNodes, nextLinks, initialPosition) {
      rebuild(nextNodes, nextLinks, initialPosition)
    },
    setSelected,
    focusNode(id) {
      const sim = simNodes.find((node) => node.id === id)
      if (!sim) return
      const k = Math.max(transform.k, 1.1)
      transform = { k, x: width / 2 - sim.x * k, y: height / 2 - sim.y * k }
      draw()
    },
    zoomBy(factor) {
      const nextK = clamp(transform.k * factor, MIN_K, MAX_K)
      const ratio = nextK / transform.k
      transform = {
        k: nextK,
        x: width / 2 - (width / 2 - transform.x) * ratio,
        y: height / 2 - (height / 2 - transform.y) * ratio,
      }
      draw()
    },
    fit() {
      fit()
      draw()
    },
    stats() {
      return {
        nodes: simNodes.length,
        edges: simLinks.length,
        labels: lastLabelCount,
        k: transform.k,
        alpha,
        layoutMs,
        width,
        height,
        bounds: bounds(),
      }
    },
    destroy() {
      destroyed = true
      if (frame !== 0) cancelAnimationFrame(frame)
      frame = 0
      observer.disconnect()
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('pointercancel', onPointerUp)
      canvas.removeEventListener('pointerleave', onPointerLeave)
      canvas.removeEventListener('wheel', onWheel)
      canvas.removeEventListener('dblclick', onDoubleClick)
    },
  }
}

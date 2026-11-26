/**
 * 力导向布局的确定性力学：弹簧 + 局部斥力 + 弱中心引力 + 碰撞分离。
 *
 * 只迭代坐标，不碰 DOM、不读时钟、不用随机数；相同输入与迭代次数得到相同结果。
 * 2D 视图先在结构布局上跑一次 relax 得到稳定坐标，之后交互再按帧 step。
 */

export interface ForceNode {
  id: string
  x: number
  y: number
  vx?: number
  vy?: number
  /** 碰撞半径（世界单位）。 */
  radius?: number
  /** 固定节点不参与位移，但仍然对邻居施力。 */
  pinned?: boolean
}

export interface ForceLink {
  source: string
  target: string
  /** 边权；越大弹簧越硬，默认 1。 */
  weight?: number
  /** 指定目标长度；缺省用 options.linkDistance。 */
  distance?: number
}

export interface ForceOptions {
  /** 弹簧目标长度（世界单位）。 */
  linkDistance?: number
  /** 弹簧刚度。 */
  linkStrength?: number
  /** 局部斥力强度；越大节点越松。 */
  charge?: number
  /** 斥力作用半径，超出后不再互斥；用网格加速，避免 O(n²)。 */
  range?: number
  /** 向中心的弱引力，防止孤立点飘走。 */
  gravity?: number
  centerX?: number
  centerY?: number
  /** 碰撞留白，在节点半径之外再加这么多。 */
  collision?: number
  /** 速度阻尼，0–1；越小停得越快。 */
  damping?: number
  maxVelocity?: number
}

const DEFAULTS = {
  linkDistance: 54,
  linkStrength: 0.5,
  charge: 120,
  range: 160,
  gravity: 0.01,
  centerX: 0,
  centerY: 0,
  collision: 3,
  damping: 0.85,
  maxVelocity: 20,
} as const

const resolveOptions = (options: ForceOptions = {}) => ({ ...DEFAULTS, ...options })

const cellKey = (x: number, y: number, cell: number): string =>
  `${Math.floor(x / cell)},${Math.floor(y / cell)}`

/**
 * 邻居配对遍历：把节点按 range 分桶，只比较 3×3 邻格。
 * 每对只访问一次（j > i），回调里拿到索引和距离。
 */
function forEachNearPair(
  nodes: readonly ForceNode[],
  cell: number,
  visit: (i: number, j: number, dx: number, dy: number, distance: number) => void,
): void {
  const buckets = new Map<string, number[]>()
  nodes.forEach((node, index) => {
    const key = cellKey(node.x, node.y, cell)
    const bucket = buckets.get(key)
    if (bucket) bucket.push(index)
    else buckets.set(key, [index])
  })
  nodes.forEach((node, index) => {
    const cx = Math.floor(node.x / cell)
    const cy = Math.floor(node.y / cell)
    for (let ox = -1; ox <= 1; ox += 1) {
      for (let oy = -1; oy <= 1; oy += 1) {
        const bucket = buckets.get(`${cx + ox},${cy + oy}`)
        if (!bucket) continue
        for (const other of bucket) {
          if (other <= index) continue
          const dx = nodes[other].x - node.x
          const dy = nodes[other].y - node.y
          visit(index, other, dx, dy, Math.hypot(dx, dy))
        }
      }
    }
  })
}

/** 分离重叠节点；固定节点不动，把重叠量全部推给另一端。 */
function resolveCollisions(nodes: ForceNode[], cell: number, padding: number): void {
  forEachNearPair(nodes, cell, (i, j, dx, dy, distance) => {
    const left = nodes[i]
    const right = nodes[j]
    const min = (left.radius ?? 6) + (right.radius ?? 6) + padding
    if (distance >= min) return
    const safe = Math.max(distance, 0.001)
    const push = (min - safe) / 2
    // 完全重合时给一个由索引决定的稳定方向，保证结果可复现。
    const ux = distance > 0.001 ? dx / safe : Math.cos((i + 1) * 2.399963)
    const uy = distance > 0.001 ? dy / safe : Math.sin((i + 1) * 2.399963)
    if (!left.pinned && !right.pinned) {
      left.x -= ux * push
      left.y -= uy * push
      right.x += ux * push
      right.y += uy * push
    } else if (!left.pinned) {
      left.x -= ux * push * 2
      left.y -= uy * push * 2
    } else if (!right.pinned) {
      right.x += ux * push * 2
      right.y += uy * push * 2
    }
  })
}

/** 推进一帧；alpha 是降温系数，relax 从 1 递减到 0。 */
export function stepForce(
  nodes: ForceNode[],
  links: readonly ForceLink[],
  options: ForceOptions = {},
  alpha = 1,
): void {
  if (nodes.length === 0 || alpha <= 0) return
  const opts = resolveOptions(options)
  const count = nodes.length
  const index = new Map<string, number>()
  nodes.forEach((node, i) => index.set(node.id, i))
  const fx = new Float64Array(count)
  const fy = new Float64Array(count)

  forEachNearPair(nodes, opts.range, (i, j, dx, dy, distance) => {
    if (distance > opts.range) return
    const safe = Math.max(distance, 0.001)
    const ux = distance > 0.001 ? dx / safe : Math.cos((i + 1) * 2.399963)
    const uy = distance > 0.001 ? dy / safe : Math.sin((i + 1) * 2.399963)
    const falloff = 1 - safe / opts.range
    const strength = (opts.charge * falloff * falloff) / Math.max(safe, 18)
    fx[i] -= ux * strength
    fy[i] -= uy * strength
    fx[j] += ux * strength
    fy[j] += uy * strength
  })

  for (const link of links) {
    const from = index.get(link.source)
    const to = index.get(link.target)
    if (from === undefined || to === undefined || from === to) continue
    const left = nodes[from]
    const right = nodes[to]
    const dx = right.x - left.x
    const dy = right.y - left.y
    const distance = Math.hypot(dx, dy)
    const target = Math.max(6, link.distance ?? opts.linkDistance)
    const weight = Math.min(3, Math.max(0.2, link.weight ?? 1))
    const strength = opts.linkStrength * weight
    const ux = distance > 0.001 ? dx / distance : 1
    const uy = distance > 0.001 ? dy / distance : 0
    const pull = (distance - target) * strength
    fx[from] += ux * pull
    fy[from] += uy * pull
    fx[to] -= ux * pull
    fy[to] -= uy * pull
  }

  nodes.forEach((node, i) => {
    fx[i] += (opts.centerX - node.x) * opts.gravity
    fy[i] += (opts.centerY - node.y) * opts.gravity
  })

  nodes.forEach((node, i) => {
    if (node.pinned) {
      node.vx = 0
      node.vy = 0
      return
    }
    const damping = Math.min(0.98, Math.max(0.3, opts.damping))
    let vx = ((node.vx ?? 0) + fx[i] * alpha) * damping
    let vy = ((node.vy ?? 0) + fy[i] * alpha) * damping
    const speed = Math.hypot(vx, vy)
    if (speed > opts.maxVelocity) {
      const scale = opts.maxVelocity / speed
      vx *= scale
      vy *= scale
    }
    node.vx = vx
    node.vy = vy
    node.x += vx
    node.y += vy
  })

  resolveCollisions(nodes, opts.range, opts.collision)
}

/** 离线松弛到稳定态：初始化、拖拽结束后都可以直接调用。 */
export function relaxForce(
  nodes: ForceNode[],
  links: readonly ForceLink[],
  options: ForceOptions = {},
  iterations = 140,
): void {
  if (nodes.length === 0 || iterations <= 0) return
  const total = Math.max(1, Math.round(iterations))
  const decay = total > 1 ? Math.pow(0.01, 1 / (total - 1)) : 0
  let alpha = 1
  for (let step = 0; step < total; step += 1) {
    stepForce(nodes, links, options, alpha)
    alpha *= decay
  }
  for (const node of nodes) {
    node.vx = 0
    node.vy = 0
  }
}

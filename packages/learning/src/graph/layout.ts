import { clusterIds, type LearningGraph } from './graph.ts'
import { stepForce, type ForceLink, type ForceNode, type ForceOptions } from './force.ts'

export interface ClusterCenter {
  readonly key: string
  readonly center: { readonly x: number; readonly y: number; readonly z: number }
}

/** 3D 俯瞰视图的力导参数与簇心；2D 视图只取 step2d。 */
export interface GraphLayoutPlan {
  readonly membership: ReadonlyMap<string, string>
  readonly centers: ReadonlyMap<string, ClusterCenter>
  readonly chargeStrength: number
  readonly clusterPull: number
  readonly bookPull: number
  readonly linkDistance: {
    readonly sameCluster: number
    readonly crossCluster: number
  }
  readonly linkStrength: {
    readonly sameCluster: number
    readonly crossCluster: number
  }
}

export type LayoutStep = (
  nodes: ForceNode[],
  links: readonly ForceLink[],
  options: ForceOptions | undefined,
  alpha?: number,
) => void

export interface GraphLayoutProvider {
  readonly id: string
  readonly label: string
  plan(graph: LearningGraph): GraphLayoutPlan
  /** 2D 力导的单帧推进；宿主每帧调用，provider 不得依赖 DOM。 */
  readonly step2d: LayoutStep
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

/** 簇心按斐波那契球面均分，簇越多彼此越远；只有一个簇时回原点。 */
export const clusterCenters = (
  membership: ReadonlyMap<string, string>,
): Map<string, ClusterCenter> => {
  const sizes = new Map<string, number>()
  for (const key of membership.values()) {
    sizes.set(key, (sizes.get(key) ?? 0) + 1)
  }
  const keys = [...sizes.keys()].sort()
  const spread = 90 + Math.sqrt(membership.size) * 17
  const centers = new Map<string, ClusterCenter>()
  keys.forEach((key, index) => {
    if (keys.length === 1) {
      centers.set(key, { key, center: { x: 0, y: 0, z: 0 } })
      return
    }
    const y = 1 - (index / (keys.length - 1)) * 2
    const ring = Math.sqrt(Math.max(0, 1 - y * y))
    const theta = index * GOLDEN_ANGLE
    centers.set(key, {
      key,
      center: {
        x: Math.cos(theta) * ring * spread,
        y: y * spread * 0.72,
        z: Math.sin(theta) * ring * spread,
      },
    })
  })
  return centers
}

export const createDefaultGraphLayoutProvider = (): GraphLayoutProvider => ({
  id: 'layout.force',
  label: '内置力导布局',
  plan(graph) {
    const membership = clusterIds(graph)
    return {
      membership,
      centers: clusterCenters(membership),
      chargeStrength: -40,
      clusterPull: 0.11,
      bookPull: 0.25,
      linkDistance: { sameCluster: 26, crossCluster: 240 },
      linkStrength: { sameCluster: 0.8, crossCluster: 0.02 },
    }
  },
  step2d: stepForce,
})

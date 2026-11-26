/**
 * 概念图视觉与邻域规则的共享定义：2D SVG 与 3D 视图读同一套颜色、半径与形状。
 *
 * 只做展示计算，不改变掌握度或图数据。
 */
import {
  type LearningGraphNode,
  type LearningMasteryState,
} from '../../services/learning/public.ts'

export const STATE_COLORS: Record<LearningMasteryState, string> = {
  untested: '#8b93a1',
  weak: '#d1495b',
  learning: '#e0a458',
  solid: '#4c9f70',
  mastered: '#3f7fbf',
}

/** 状态/类型标签保留简体中文原文作为 i18n key，渲染处再用 t()/translate() 取译文。 */
export const STATE_LABELS: Record<LearningMasteryState, string> = {
  untested: '未检验',
  weak: '有漏洞',
  learning: '在学',
  solid: '较扎实',
  mastered: '已掌握',
}

export const TYPE_LABELS: Record<string, string> = {
  concept: '概念',
  person: '人物',
  term: '术语',
  theory: '理论',
}

export const LEGEND_STATES: LearningMasteryState[] = [
  'untested',
  'weak',
  'learning',
  'solid',
  'mastered',
]

export const typeLabel = (type: string | null): string =>
  type ? (TYPE_LABELS[type] ?? type) : '书'

const hashOf = (text: string): number => {
  let hash = 0
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) >>> 0
  }
  return hash
}

/** 用类型名的稳定哈希选形状，避免新类型打乱已有图的视觉记忆。 */
export const shapeOf = (node: LearningGraphNode): 'circle' | 'square' | 'diamond' | 'triangle' => {
  if (node.kind === 'book') return 'square'
  if (node.kind === 'topic') return 'diamond'
  const type = node.entityType ?? 'concept'
  const shapes = ['circle', 'square', 'diamond', 'triangle'] as const
  if (type === 'concept') return 'circle'
  return shapes[hashOf(type) % shapes.length]
}

export const radiusOf = (node: LearningGraphNode): number => {
  if (node.kind === 'book') return 15
  if (node.kind === 'topic') return 13
  return Math.min(5 + Math.sqrt(node.degree) * 2.2, 20)
}

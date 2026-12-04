/**
 * 二次讲述对比：只比较两次评分的五维覆盖与漏洞清单。
 *
 * 不重算评分、不碰数据库；两次报告的原始稿仍留在各自文件里，可追溯。
 */

import { FEYNMAN_DIMENSIONS, type FeynmanDimension } from '../feynman/state.ts'
import { DIMENSION_LABELS } from '../feynman/rubric.ts'

export const COMPARISON_DELTA = 10

export interface FeynmanRunSnapshot {
  coverage: Record<FeynmanDimension, number>
  gaps: readonly string[]
  createdAt: number
}

export interface FeynmanDimensionDelta {
  dimension: FeynmanDimension
  before: number
  after: number
  delta: number
}

export interface FeynmanComparison {
  previousAt: number
  currentAt: number
  improved: FeynmanDimensionDelta[]
  regressed: FeynmanDimensionDelta[]
  resolvedGaps: string[]
  newGaps: string[]
  headline: string
}

const clampScore = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0

const readCoverage = (raw: unknown): Record<FeynmanDimension, number> => {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return Object.fromEntries(
    FEYNMAN_DIMENSIONS.map((dimension) => [dimension, clampScore(source[dimension])]),
  ) as Record<FeynmanDimension, number>
}

const readGaps = (raw: unknown): string[] =>
  Array.isArray(raw)
    ? raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : []

/** 从 `learning_report_save` 的 stats 还原一次讲述；旧报告缺字段时按空处理。 */
export const snapshotFromReportStats = (stats: Record<string, unknown>): FeynmanRunSnapshot => ({
  coverage: readCoverage(stats.coverage),
  gaps: readGaps(stats.gaps),
  createdAt: typeof stats.createdAt === 'number' ? stats.createdAt : 0,
})

const quote = (name: string): string => `「${name}」`

export function compareFeynmanRuns(
  previous: FeynmanRunSnapshot,
  current: FeynmanRunSnapshot,
): FeynmanComparison {
  const improved: FeynmanDimensionDelta[] = []
  const regressed: FeynmanDimensionDelta[] = []
  for (const dimension of FEYNMAN_DIMENSIONS) {
    const before = previous.coverage[dimension] ?? 0
    const after = current.coverage[dimension] ?? 0
    const delta = after - before
    const row = { dimension, before, after, delta }
    if (delta >= COMPARISON_DELTA) improved.push(row)
    else if (delta <= -COMPARISON_DELTA) regressed.push(row)
  }
  const previousGaps = new Set(previous.gaps.map((gap) => gap.trim()))
  const currentGaps = new Set(current.gaps.map((gap) => gap.trim()))
  const resolvedGaps = [...previousGaps].filter((gap) => !currentGaps.has(gap))
  const newGaps = [...currentGaps].filter((gap) => !previousGaps.has(gap))

  const headline = ((): string => {
    if (resolvedGaps.length > 0 && improved.length > 0) {
      return `上次漏了${quote(resolvedGaps[0])}，这次说清了${quote(DIMENSION_LABELS[improved[0].dimension])}`
    }
    if (resolvedGaps.length > 0) return `上次的漏洞${quote(resolvedGaps[0])}这次补上了`
    if (improved.length > 0)
      return `这次在${quote(DIMENSION_LABELS[improved[0].dimension])}上说得更清楚了`
    if (newGaps.length > 0) return `这次多了一个漏洞${quote(newGaps[0])}`
    if (regressed.length > 0)
      return `这次${quote(DIMENSION_LABELS[regressed[0].dimension])}比上次弱了`
    return '和上次相比没有明显变化'
  })()

  return {
    previousAt: previous.createdAt,
    currentAt: current.createdAt,
    improved,
    regressed,
    resolvedGaps,
    newGaps,
    headline,
  }
}

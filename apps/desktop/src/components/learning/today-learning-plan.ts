import type { MasteryListRow, ReviewItemRow } from '../../lib/learning-api.ts'
import type { ProjectRow } from '../../lib/project-api.ts'

export function todayProject<T extends Pick<ProjectRow, 'status' | 'due' | 'pendingChecks'>>(
  projects: readonly T[],
): T | undefined {
  const active = projects.filter((project) => project.status === 'active')
  return (
    active.find((project) => project.due > 0) ??
    active.find((project) => project.pendingChecks > 0) ??
    active[0]
  )
}

export function weakestToday({
  sources,
  entityIds,
  reviewCards,
}: {
  sources: readonly { bookId: string; rows: readonly MasteryListRow[] }[]
  entityIds?: ReadonlySet<string>
  reviewCards: readonly ReviewItemRow[]
}): MasteryListRow | null {
  const covered = new Set(reviewCards.map((card) => card.entityId))
  const candidates = new Map<string, MasteryListRow & { value: number }>()
  for (const { bookId, rows } of sources) {
    for (const row of rows) {
      if (
        row.state !== 'weak' ||
        row.value === null ||
        !Number.isFinite(row.value) ||
        covered.has(row.entityId) ||
        (entityIds && !entityIds.has(row.entityId)) ||
        candidates.has(row.entityId)
      )
        continue
      candidates.set(row.entityId, { ...row, value: row.value, bookId })
    }
  }
  return (
    [...candidates.values()].sort(
      (left, right) => left.value - right.value || (left.entityId < right.entityId ? -1 : 1),
    )[0] ?? null
  )
}

export type TodayStep = 'review' | 'weak' | 'draft'
export type TodayStatus = 'loading' | 'unavailable' | 'paused' | 'empty' | 'ready' | 'done'

export function firstTodayAction(steps: ReadonlyArray<{ id: TodayStep; status: TodayStatus }>) {
  for (const step of steps) {
    if (step.status === 'loading') return undefined
    if (step.status === 'ready') return step.id
  }
}

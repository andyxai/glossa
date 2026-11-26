import type { MasteryListRow, ReviewItemRow } from '../../lib/learning-api.ts'

export const KNOWLEDGE_REVIEW_LIMIT = 500

export interface ConceptLearningSnapshot {
  mastery: ReadonlyMap<string, MasteryListRow>
  review: ReadonlyMap<string, ReviewItemRow> | null
  truncated: boolean
  paused: boolean | null
}

export function conceptLearningSnapshot(
  mastery: PromiseSettledResult<MasteryListRow[]>,
  review: PromiseSettledResult<ReviewItemRow[]>,
  paused: PromiseSettledResult<boolean>,
  bookId: string,
): ConceptLearningSnapshot {
  const byEntity = new Map<string, ReviewItemRow>()
  if (review.status === 'fulfilled') {
    for (const row of review.value) {
      if (row.bookId !== bookId || row.paused || !Number.isFinite(row.dueAt)) continue
      const previous = byEntity.get(row.entityId)
      if (!previous || row.dueAt < previous.dueAt) byEntity.set(row.entityId, row)
    }
  }
  return {
    mastery: new Map(
      mastery.status === 'fulfilled' ? mastery.value.map((row) => [row.entityId, row]) : [],
    ),
    review: review.status === 'fulfilled' ? byEntity : null,
    truncated: review.status === 'fulfilled' && review.value.length >= KNOWLEDGE_REVIEW_LIMIT,
    paused: paused.status === 'fulfilled' ? paused.value : null,
  }
}

export function conceptLearningStatus(
  snapshot: ConceptLearningSnapshot,
  entityId: string,
  now: number,
) {
  const mastery = snapshot.mastery.get(entityId)
  const card = snapshot.review?.get(entityId)
  if (snapshot.paused) return { mastery, review: 'paused' } as const
  if (snapshot.paused === null || !snapshot.review)
    return { mastery, review: 'unavailable' } as const
  if (card)
    return {
      mastery,
      review: card.dueAt <= now ? 'due' : 'future',
      date: card.dueAt,
    } as const
  return { mastery, review: snapshot.truncated ? 'unavailable' : 'inactive' } as const
}

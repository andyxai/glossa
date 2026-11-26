import type { ReviewItemRow } from '../../lib/learning-api.ts'
import { dailyQueue } from '../../services/learning/public.ts'

export interface ReviewScope {
  bookId: string
  bookIds?: ReadonlySet<string>
  entityIds?: ReadonlySet<string>
}

export function scopeReviewQueue(items: readonly ReviewItemRow[], scope: ReviewScope) {
  return items.filter(
    (item) =>
      (!scope.bookId || item.bookId === scope.bookId) &&
      (!scope.bookIds || (item.bookId !== null && scope.bookIds.has(item.bookId))) &&
      (!scope.entityIds || scope.entityIds.has(item.entityId)),
  )
}

export function interleaveReviewCards(items: readonly ReviewItemRow[]): ReviewItemRow[] {
  const remaining = [...items]
  const ordered: ReviewItemRow[] = []
  while (remaining.length > 0) {
    const previous = ordered.at(-1)
    const index = previous ? remaining.findIndex((item) => item.bookId !== previous.bookId) : 0
    ordered.push(remaining.splice(Math.max(0, index), 1)[0])
  }
  return ordered
}

export interface ReviewSession {
  ids: readonly string[]
  cards: ReadonlyMap<string, ReviewItemRow>
  cursor: number
  reviewed: number
}

export function startReviewSession(
  candidates: readonly ReviewItemRow[],
  cap: number,
  paused: boolean,
  now: number,
): ReviewSession | null {
  const items = paused ? [] : interleaveReviewCards(dailyQueue(candidates, cap, now))
  if (items.length === 0) return null
  return {
    ids: items.map((item) => item.id),
    cards: new Map(items.map((item) => [item.id, item])),
    cursor: 0,
    reviewed: 0,
  }
}

export const currentReviewCard = (session: ReviewSession | null) =>
  session?.cards.get(session.ids[session.cursor]) ?? null

export function advanceReviewSession(
  session: ReviewSession,
  id: string,
  outcome: 'rated' | 'paused',
): ReviewSession {
  if (session.ids[session.cursor] !== id) return session
  if (outcome === 'rated') {
    return { ...session, cursor: session.cursor + 1, reviewed: session.reviewed + 1 }
  }
  return { ...session, ids: session.ids.filter((cardId) => cardId !== id) }
}

export async function writeReviewCard(
  session: ReviewSession,
  id: string,
  outcome: 'rated' | 'paused',
  pending: { current: boolean },
  write: (item: ReviewItemRow) => Promise<unknown>,
): Promise<ReviewSession | null> {
  const card = currentReviewCard(session)
  if (pending.current || !card || card.id !== id) return null
  pending.current = true
  try {
    await write(card)
    return advanceReviewSession(session, id, outcome)
  } finally {
    pending.current = false
  }
}

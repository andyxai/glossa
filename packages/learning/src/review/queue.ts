/**
 * 今日复习队列的条数上限：暂停卡与未到期卡不占名额。
 *
 * 队列排序由 Rust 统一给出（变弱 → 到期 → 最近错题），这里只截断，不改顺序。
 */
export interface QueueCandidate {
  dueAt: number
  paused?: boolean
}

export const DEFAULT_DAILY_CAP = 5
export const MAX_DAILY_CAP = 50

export function dailyQueue<T extends QueueCandidate>(
  items: readonly T[],
  dailyCap: number,
  now: number,
): T[] {
  const cap = Number.isFinite(dailyCap)
    ? Math.max(1, Math.min(MAX_DAILY_CAP, Math.round(dailyCap)))
    : DEFAULT_DAILY_CAP
  return items.filter((item) => !item.paused && item.dueAt <= now).slice(0, cap)
}

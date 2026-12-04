/**
 * 变式复测（LQ-7）：状态机与每日上限的纯函数镜像，Rust 侧同规则落库。
 * 复测只决定题目级队列，不改 FSRS 卡片的 due_at。
 */

export const DAY_MS = 86_400_000

/** 答错或答对后下次到期间隔：统一 +2 天。 */
export const RETEST_INTERVAL_MS = 2 * DAY_MS

/** 超过 7 天未作答降级为普通复习（stale），退出复测队列。 */
export const RETEST_STALE_MS = 7 * DAY_MS

/** 连续答对两次关闭。 */
export const RETEST_CLOSE_STREAK = 2

/** 每天最多返回的复测数。 */
export const RETEST_DAILY_CAP = 2

export type RetestStatus = 'open' | 'closed'

export interface RetestState {
  status: RetestStatus
  streak: number
  dueAt: number
  stale: boolean
}

/** 状态机：答对 streak+1（满 2 关闭），答错归零；到期都 +2 天。 */
export const nextRetestState = (
  current: RetestState,
  correct: boolean,
  now: number,
): RetestState => {
  const streak = correct ? current.streak + 1 : 0
  return {
    status: correct && streak >= RETEST_CLOSE_STREAK ? 'closed' : 'open',
    streak,
    dueAt: now + RETEST_INTERVAL_MS,
    stale: false,
  }
}

/** 到期后超过 7 天仍未作答即 stale。 */
export const isRetestStale = (item: { dueAt: number }, now: number): boolean =>
  now - item.dueAt > RETEST_STALE_MS

/** 当天剩余可出的复测数：上限按「已作答」计，只展示不扣。 */
export const retestRemainingToday = (
  answeredToday: number,
  cap: number = RETEST_DAILY_CAP,
): number => Math.max(0, Math.min(cap, cap - answeredToday))

export interface RetestCandidate {
  dueAt: number
  status?: RetestStatus
  stale?: boolean
}

/** 到期复测排最前；stale、已关闭与未到期都不出现在今日队列。 */
export const selectDailyRetests = <T extends RetestCandidate>(
  items: T[],
  answeredToday: number,
  now: number,
  cap: number = RETEST_DAILY_CAP,
): T[] => {
  const remaining = retestRemainingToday(answeredToday, cap)
  if (remaining === 0) return []
  return items
    .filter(
      (item) =>
        (item.status ?? 'open') === 'open' &&
        item.stale !== true &&
        !isRetestStale(item, now) &&
        item.dueAt <= now,
    )
    .sort((left, right) => left.dueAt - right.dueAt)
    .slice(0, remaining)
}

/** 复测作答是否关闭；用于 UI 提示。 */
export const retestClosedAfter = (state: RetestState): boolean => state.status === 'closed'

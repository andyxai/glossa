import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DAY_MS,
  RETEST_DAILY_CAP,
  RETEST_INTERVAL_MS,
  RETEST_STALE_MS,
  isRetestStale,
  nextRetestState,
  retestClosedAfter,
  retestRemainingToday,
  selectDailyRetests,
  type RetestState,
} from './retest.ts'

const NOW = 1_800_000_000_000
const open = (streak = 0, dueAt = NOW): RetestState => ({
  status: 'open',
  streak,
  dueAt,
  stale: false,
})

test('retest_intervals_match_rules', () => {
  assert.equal(RETEST_INTERVAL_MS, 2 * DAY_MS)
  assert.equal(RETEST_STALE_MS, 7 * DAY_MS)
  assert.equal(RETEST_DAILY_CAP, 2)
})

test('correct_answer_increments_and_closes_at_streak_two', () => {
  const first = nextRetestState(open(), true, NOW)
  assert.equal(first.streak, 1)
  assert.equal(first.status, 'open')
  assert.equal(first.dueAt, NOW + RETEST_INTERVAL_MS)

  const second = nextRetestState(first, true, NOW + DAY_MS)
  assert.equal(second.streak, 2)
  assert.equal(second.status, 'closed')
  assert.equal(retestClosedAfter(second), true)
})

test('wrong_answer_resets_streak_and_due_stays_two_days', () => {
  const state = nextRetestState(open(1), false, NOW)
  assert.equal(state.streak, 0)
  assert.equal(state.status, 'open')
  assert.equal(state.dueAt, NOW + RETEST_INTERVAL_MS)
})

test('stale_after_seven_days_overdue', () => {
  assert.equal(isRetestStale({ dueAt: NOW }, NOW + RETEST_STALE_MS), false)
  assert.equal(isRetestStale({ dueAt: NOW }, NOW + RETEST_STALE_MS + 1), true)
})

test('daily_cap_counts_answered_items_and_filters_stale', () => {
  assert.equal(retestRemainingToday(0), 2)
  assert.equal(retestRemainingToday(1), 1)
  assert.equal(retestRemainingToday(2), 0)
  assert.equal(retestRemainingToday(5), 0)

  const items = [
    { id: 'a', dueAt: NOW - 1000 },
    { id: 'b', dueAt: NOW - 2000 },
    { id: 'c', dueAt: NOW - 3000 },
    { id: 'stale', dueAt: NOW - RETEST_STALE_MS - 1000 },
    { id: 'future', dueAt: NOW + DAY_MS },
    { id: 'closed', dueAt: NOW - 4000, status: 'closed' as const },
  ]
  assert.deepEqual(
    selectDailyRetests(items, 0, NOW).map((item) => item.id),
    ['c', 'b'],
  )
  assert.deepEqual(
    selectDailyRetests(items, 1, NOW).map((item) => item.id),
    ['c'],
  )
  assert.deepEqual(selectDailyRetests(items, 2, NOW), [])
})

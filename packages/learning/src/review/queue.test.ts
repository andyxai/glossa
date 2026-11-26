import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_DAILY_CAP, MAX_DAILY_CAP, dailyQueue } from './queue.ts'

const NOW = 1_700_000_000_000

const item = (id: string, dueAt = NOW - 1, paused = false) => ({ id, dueAt, paused })

test('每日上限截断队列且保持原有排序', () => {
  const queue = dailyQueue([item('a'), item('b'), item('c')], 2, NOW)
  assert.deepEqual(
    queue.map((entry) => entry.id),
    ['a', 'b'],
  )
})

test('暂停与未到期卡片不占每日名额', () => {
  const queue = dailyQueue(
    [item('paused', NOW - 1, true), item('future', NOW + 1), item('due')],
    2,
    NOW,
  )
  assert.deepEqual(
    queue.map((entry) => entry.id),
    ['due'],
  )
})

test('非法上限退回默认值并夹在 1–50', () => {
  assert.equal(dailyQueue([], DEFAULT_DAILY_CAP, NOW).length, 0)
  assert.equal(dailyQueue([], Number.NaN, NOW).length, 0)
  const many = Array.from({ length: 60 }, (_, index) => item(`q${index}`))
  assert.equal(dailyQueue(many, 999, NOW).length, MAX_DAILY_CAP)
  assert.equal(dailyQueue(many, -3, NOW).length, 1)
})

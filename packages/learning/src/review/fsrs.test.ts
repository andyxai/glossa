import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_REVIEW_PARAMS, createReviewCard, scheduleReview } from './fsrs.ts'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 10, 6)

test('新卡首次正确次日到期', () => {
  const card = createReviewCard(NOW)
  const result = scheduleReview(card, 'remembered', NOW)
  assert.equal(result.card.due, NOW + DAY)
  assert.equal(result.card.scheduledDays, 1)
  assert.equal(result.card.state, 'review')
  assert.equal(result.log.reviewedAt, NOW)
})

test('同一评分序列在固定时钟下可复算', () => {
  const run = () => {
    let card = createReviewCard(NOW)
    const first = scheduleReview(card, 'remembered', NOW)
    card = first.card
    const second = scheduleReview(card, 'hazy', NOW + DAY)
    card = second.card
    return { card, logs: [first.log, second.log] }
  }
  assert.deepEqual(run(), run())
})

test('忘记会把卡片推回更短的间隔', () => {
  const card = createReviewCard(NOW)
  const first = scheduleReview(card, 'remembered', NOW)
  const remembered = scheduleReview(first.card, 'remembered', NOW + DAY)
  const forgot = scheduleReview(first.card, 'forgot', NOW + DAY)
  assert.ok(forgot.card.due < remembered.card.due)
  assert.ok(forgot.card.lapses >= 1)
})

test('参数版本与最大间隔可约束调度', () => {
  const card = createReviewCard(NOW)
  const result = scheduleReview(card, 'remembered', NOW, {
    ...DEFAULT_REVIEW_PARAMS,
    maximumIntervalDays: 1,
  })
  assert.ok(result.card.scheduledDays <= 1)
  assert.throws(
    () =>
      scheduleReview(card, 'remembered', NOW, {
        ...DEFAULT_REVIEW_PARAMS,
        desiredRetention: 0,
      }),
    /desiredRetention/,
  )
})

test('非法时间与评分被拒绝', () => {
  assert.throws(() => createReviewCard(0), /正数/)
  const card = createReviewCard(NOW)
  assert.throws(() => scheduleReview(card, 'easy' as never, NOW), /未知/)
})

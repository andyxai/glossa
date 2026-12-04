import test from 'node:test'
import assert from 'node:assert/strict'
import { EventBus } from './events.ts'
import type { AppEvent } from './events.ts'

test('精确订阅与域通配都能收到事件', () => {
  const bus = new EventBus()
  const exact: AppEvent[] = []
  const wildcard: AppEvent[] = []
  bus.subscribe('reading.chapterFinished', (event) => exact.push(event))
  bus.subscribe('reading.*', (event) => wildcard.push(event))

  bus.emit('reading.chapterFinished', { chapter: 3 }, { bookId: 'b1', at: 42 })
  bus.emit('reading.opened', { bookId: 'b1' })

  assert.equal(exact.length, 1)
  assert.deepEqual(exact[0], {
    topic: 'reading.chapterFinished',
    payload: { chapter: 3 },
    at: 42,
    bookId: 'b1',
  })
  assert.equal(wildcard.length, 2)
})

test('取消订阅后不再收到事件', () => {
  const bus = new EventBus()
  let count = 0
  const subscription = bus.subscribe('annotation.created', () => {
    count += 1
  })
  bus.emit('annotation.created', {})
  subscription.dispose()
  subscription.dispose()
  bus.emit('annotation.created', {})
  assert.equal(count, 1)
  assert.equal(bus.listenerCount(), 0)
})

test('未知主题的订阅与发送都直接失败', () => {
  const bus = new EventBus()
  assert.throws(() => bus.subscribe('unknown.topic', () => {}), /unknown event topic/)
  assert.throws(() => bus.emit('unknown.topic', {}), /unknown event topic/)
  assert.throws(() => bus.emit('reading.*', {}), /unknown event topic/)
})

test('单个订阅者抛错不影响其他订阅者', () => {
  const bus = new EventBus()
  const seen: string[] = []
  const errors: unknown[] = []
  bus.subscribe(
    'review.completed',
    () => {
      throw new Error('boom')
    },
    { onError: (error) => errors.push(error) },
  )
  bus.subscribe('review.completed', () => seen.push('ok'))

  bus.emit('review.completed', {})
  assert.deepEqual(seen, ['ok'])
  assert.equal(errors.length, 1)
})

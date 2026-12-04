import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createFrameEventBridge, type SubscribedFrameEvent } from './plugin-frame-events.ts'

const createHarness = (permissions: string[]) => {
  const patterns: string[] = []
  const handlers = new Map<string, Set<(event: SubscribedFrameEvent) => void>>()
  const subscribe = (pattern: string, handler: (event: SubscribedFrameEvent) => void) => {
    patterns.push(pattern)
    const set = handlers.get(pattern) ?? new Set()
    set.add(handler)
    handlers.set(pattern, set)
    let active = true
    return {
      dispose(): void {
        if (!active) return
        active = false
        set.delete(handler)
      },
    }
  }
  const emit = (event: SubscribedFrameEvent): void => {
    for (const [pattern, set] of handlers) {
      const matches =
        pattern === event.topic ||
        (pattern.endsWith('.*') && event.topic.startsWith(pattern.slice(0, -1)))
      if (!matches) continue
      for (const handler of [...set]) handler(event)
    }
  }
  return { patterns, handlers, subscribe, emit }
}

const makeBridge = (
  permissions: string[],
  send: (event: SubscribedFrameEvent) => void = () => {},
) => {
  const bus = createHarness(permissions)
  const bridge = createFrameEventBridge({
    manifest: { permissions: { required: permissions } },
    send,
    subscribe: (pattern, handler) => bus.subscribe(pattern, handler),
  })
  return { bridge, bus }
}

test('没有事件订阅权限时整批拒绝', () => {
  const { bridge, bus } = makeBridge([])
  const result = bridge.subscribe({ topics: ['reading.opened'] })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.code, 'PERMISSION_DENIED')
  assert.equal(bus.patterns.length, 0)
})

test('非法 topics 整批拒绝，不做部分订阅', () => {
  const cases: unknown[] = [
    { topics: ['reading.unknownTopic'] },
    { topics: ['unknown.*'] },
    { topics: 'reading.opened' },
    { topics: [] },
    { topics: Array.from({ length: 17 }, () => 'reading.opened') },
    { topics: [42] },
    { topics: ['   '] },
    { topics: [`reading.${'x'.repeat(121)}`] },
    null,
    [],
    {},
  ]
  for (const input of cases) {
    const { bridge, bus } = makeBridge(['events:subscribe'])
    const result = bridge.subscribe(input)
    assert.equal(result.ok, false, `应拒绝：${JSON.stringify(input)}`)
    if (result.ok) continue
    assert.equal(result.code, 'INVALID_INPUT')
    assert.equal(bus.patterns.length, 0)
  }
})

test('通用权限支持通配，返回去重后的主题且底层只订阅一次', () => {
  const { bridge, bus } = makeBridge(['events:subscribe'])
  const result = bridge.subscribe({
    topics: ['reading.chapterFinished', 'reading.*', ' reading.chapterFinished '],
  })
  assert.deepEqual(result, {
    ok: true,
    topics: ['reading.chapterFinished', 'reading.*'],
  })
  assert.deepEqual(bus.patterns, ['reading.chapterFinished', 'reading.*'])
  assert.deepEqual(bridge.patterns(), ['reading.chapterFinished', 'reading.*'])
})

test('作用域权限只放行被覆盖的主题', () => {
  const scoped = makeBridge(['events:subscribe:reading.*'])
  const allowed = scoped.bridge.subscribe({ topics: ['reading.chapterFinished'] })
  assert.deepEqual(allowed, { ok: true, topics: ['reading.chapterFinished'] })

  const blocked = makeBridge(['events:subscribe:reading.*'])
  const denied = blocked.bridge.subscribe({ topics: ['annotation.created'] })
  assert.equal(denied.ok, false)
  if (!denied.ok) assert.equal(denied.code, 'PERMISSION_DENIED')
  assert.equal(blocked.bus.patterns.length, 0)

  const exact = makeBridge(['events:subscribe:annotation.created'])
  assert.equal(exact.bridge.subscribe({ topics: ['annotation.created'] }).ok, true)
  assert.equal(exact.bridge.subscribe({ topics: ['annotation.updated'] }).ok, false)
})

test('事件到达后原样投递四个字段', () => {
  const received: SubscribedFrameEvent[] = []
  const { bridge, bus } = makeBridge(['events:subscribe'], (event) => {
    received.push(event)
  })
  bridge.subscribe({ topics: ['reading.*'] })
  const event: SubscribedFrameEvent = {
    topic: 'reading.chapterFinished',
    payload: { chapter: 3, durationMs: 1200 },
    at: 1_700_000_000_000,
    bookId: 'book-1',
  }
  bus.emit(event)
  assert.deepEqual(received, [event])
})

test('send 抛错不影响后续事件投递', () => {
  const received: SubscribedFrameEvent[] = []
  let attempts = 0
  const { bridge, bus } = makeBridge(['events:subscribe'], (event) => {
    attempts += 1
    if (attempts === 1) throw new Error('插件界面已崩溃')
    received.push(event)
  })
  bridge.subscribe({ topics: ['reading.opened'] })
  assert.doesNotThrow(() =>
    bus.emit({ topic: 'reading.opened', payload: null, at: 1, bookId: null }),
  )
  bus.emit({ topic: 'reading.opened', payload: { again: true }, at: 2, bookId: null })
  assert.equal(attempts, 2)
  assert.deepEqual(received, [
    { topic: 'reading.opened', payload: { again: true }, at: 2, bookId: null },
  ])
})

test('dispose 后停止投递且可重复调用', () => {
  const received: SubscribedFrameEvent[] = []
  const { bridge, bus } = makeBridge(['events:subscribe'], (event) => {
    received.push(event)
  })
  bridge.subscribe({ topics: ['reading.opened'] })
  bus.emit({ topic: 'reading.opened', payload: 1, at: 1, bookId: null })
  bridge.dispose()
  assert.doesNotThrow(() => bridge.dispose())
  bus.emit({ topic: 'reading.opened', payload: 2, at: 2, bookId: null })
  assert.equal(received.length, 1)
  assert.deepEqual(bridge.patterns(), [])

  const after = bridge.subscribe({ topics: ['reading.opened'] })
  assert.equal(after.ok, false)
  if (!after.ok) assert.equal(after.code, 'INVALID_INPUT')
})

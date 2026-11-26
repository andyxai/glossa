import { describe, it, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createTauriTraceStore, createMemoryTraceStore } from './trace-store.ts'
import type { TraceEvent } from '@glossa/assistant'

const event = (seq: number): TraceEvent => ({
  seq,
  ts: seq,
  eventType: 'model.response',
  payloadJson: '{}',
  payloadBytes: 2,
})

describe('createTauriTraceStore 批量与收尾', () => {
  it('满 32 条立即批量 append', async () => {
    const invoke = mock.fn(async (_cmd: string, _args?: Record<string, unknown>) => undefined)
    const store = createTauriTraceStore(invoke)
    await store.append(
      'r1',
      Array.from({ length: 32 }, (_, i) => event(i)),
    )
    assert.equal(invoke.mock.callCount(), 1)
    assert.equal(invoke.mock.calls[0].arguments[0], 'trace_append')
    assert.equal((invoke.mock.calls[0].arguments[1] as { events: TraceEvent[] }).events.length, 32)
  })

  it('不足 32 条 500ms 后 flush', async () => {
    const invoke = mock.fn(async (_cmd: string, _args?: Record<string, unknown>) => undefined)
    const store = createTauriTraceStore(invoke)
    await store.append('r1', [event(1)])
    assert.equal(invoke.mock.callCount(), 0)
    await new Promise((resolve) => setTimeout(resolve, 550))
    assert.equal(invoke.mock.callCount(), 1)
    assert.equal(invoke.mock.calls[0].arguments[0], 'trace_append')
  })

  it('finish 先 flush 再 trace_finish；begin 走 trace_begin', async () => {
    const invoke = mock.fn(async (_cmd: string, _args?: Record<string, unknown>) => undefined)
    const store = createTauriTraceStore(invoke)
    await store.begin({ id: 'r1' })
    await store.append('r1', [event(1)])
    await store.finish('r1', { status: 'completed' })
    assert.deepEqual(
      invoke.mock.calls.map((c) => c.arguments[0]),
      ['trace_begin', 'trace_append', 'trace_finish'],
    )
  })
})

describe('createMemoryTraceStore', () => {
  it('记录调用供采集器测试', async () => {
    const store = createMemoryTraceStore()
    await store.append('r1', [event(1)])
    assert.equal(store.calls.length, 1)
    assert.equal(store.calls[0].cmd, 'trace_append')
  })
})

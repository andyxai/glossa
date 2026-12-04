import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { GlossaRunCollector, type FrameworkRun, type TraceEvent, type TraceStore } from './trace.ts'

function memoryStore(): TraceStore & { events: TraceEvent[] } {
  const events: TraceEvent[] = []
  return {
    events,
    async begin() {},
    async append(_runId, batch) {
      events.push(...batch)
    },
    async finish() {},
  }
}

const run = (over: Partial<FrameworkRun>): FrameworkRun => ({
  id: 'span1',
  name: 'n',
  run_type: 'llm',
  start_time: 1000,
  end_time: 1500,
  ...over,
})

const persist = (c: GlossaRunCollector, r: FrameworkRun) =>
  (c as unknown as { persistRun(run: FrameworkRun): Promise<void> }).persistRun(r)

describe('GlossaRunCollector 白名单与脱敏', () => {
  it('llm/tool/retriever/顶层chain 映射到白名单事件，嵌套 chain 丢弃', async () => {
    const store = memoryStore()
    const c = new GlossaRunCollector(store, 'run1')
    await persist(
      c,
      run({
        run_type: 'llm',
        prompt_tokens: 10,
        completion_tokens: 5,
        outputs: { text: '模型输出正文' },
      }),
    )
    await persist(c, run({ id: 's2', run_type: 'llm', error: 'boom sk-abcdefgh12345678' }))
    await persist(
      c,
      run({
        id: 's3',
        run_type: 'tool',
        name: 'search',
        inputs: { path: '/secret/file', q: '用户原文' },
        outputs: { hits: '结果正文' },
      }),
    )
    await persist(c, run({ id: 's4', run_type: 'retriever', outputs: { documents: [{}, {}, {}] } }))
    await persist(c, run({ id: 's5', run_type: 'chain', parent_run_id: undefined }))
    await persist(c, run({ id: 's6', run_type: 'chain', parent_run_id: 's5' }))
    const types = store.events.map((e) => e.eventType)
    assert.ok(types.includes('model.response'))
    assert.ok(types.includes('model.error'))
    assert.ok(types.includes('tool.started'))
    assert.ok(types.includes('tool.finished'))
    assert.ok(types.includes('recall.result'))
    assert.ok(types.includes('run.finished'))
    assert.equal(types.filter((t) => t === 'run.finished').length, 1)
  })

  it('不存正文/路径/密钥；argsHash 为 16 位 hex；错误脱敏', async () => {
    const store = memoryStore()
    const c = new GlossaRunCollector(store, 'run1')
    await persist(
      c,
      run({
        id: 's3',
        run_type: 'tool',
        name: 'search',
        inputs: { path: '/secret/file', q: '用户原文' },
        outputs: { hits: '结果正文' },
      }),
    )
    await persist(
      c,
      run({
        id: 's2',
        run_type: 'llm',
        error: 'boom sk-abcdefgh12345678 Bearer abcdefgh12345678 api_key=abcdefgh12345678',
      }),
    )
    const all = store.events.map((e) => e.payloadJson).join('\n')
    assert.ok(!all.includes('/secret/file'))
    assert.ok(!all.includes('用户原文'))
    assert.ok(!all.includes('结果正文'))
    assert.ok(!all.includes('sk-abcdefgh12345678'))
    assert.ok(!all.includes('Bearer abcdefgh12345678'))
    assert.ok(!all.includes('api_key=abcdefgh12345678'))
    assert.ok(all.includes('[REDACTED]'))
    const started = store.events.find((e) => e.eventType === 'tool.started')!
    const payload = JSON.parse(started.payloadJson) as { argsHash: string }
    assert.match(payload.argsHash, /^[0-9a-f]{16}$/)
  })

  it('retriever 只记片段数量不记片段正文', async () => {
    const store = memoryStore()
    const c = new GlossaRunCollector(store, 'run1')
    await persist(c, run({ run_type: 'retriever', outputs: { documents: [{ text: '片段正文' }] } }))
    const e = store.events.find((x) => x.eventType === 'recall.result')!
    assert.equal(JSON.parse(e.payloadJson).total, 1)
    assert.ok(!e.payloadJson.includes('片段正文'))
  })
})

describe('GlossaRunCollector 限额', () => {
  it('单 run 超 500 事件后追加 trace.truncated 并停止细项', () => {
    const store = memoryStore()
    const c = new GlossaRunCollector(store, 'run1')
    for (let i = 0; i < 600; i += 1) c.appendEvent('model.response', { i })
    assert.equal(store.events.length, 501)
    assert.equal(store.events[500].eventType, 'trace.truncated')
  })

  it('单事件超 4KB 截断并置 truncated', () => {
    const store = memoryStore()
    const c = new GlossaRunCollector(store, 'run1')
    c.appendEvent('context.assembled', { big: 'x'.repeat(5000) })
    const payload = JSON.parse(store.events[0].payloadJson) as { truncated: boolean }
    assert.equal(payload.truncated, true)
    assert.ok(store.events[0].payloadBytes <= 4096)
  })
})

describe('GlossaRunCollector 聚合', () => {
  it('metrics 累计模型/工具调用与 token，错误工具单独计数', async () => {
    const store = memoryStore()
    const c = new GlossaRunCollector(store, 'run1')
    await persist(c, run({ run_type: 'llm', prompt_tokens: 10, completion_tokens: 5 }))
    await persist(c, run({ id: 's2', run_type: 'llm', error: 'boom' }))
    await persist(c, run({ id: 's3', run_type: 'tool', name: 'search', inputs: {} }))
    await persist(c, run({ id: 's4', run_type: 'tool', name: 'read', inputs: {}, error: 'fail' }))
    assert.deepEqual(c.metrics(), {
      modelCalls: 2,
      toolCalls: 2,
      toolErrors: 1,
      inputTokens: 10,
      outputTokens: 5,
    })
  })
})

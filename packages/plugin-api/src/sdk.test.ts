import test from 'node:test'
import assert from 'node:assert/strict'
import { API_VERSION, SLOTS, validateManifest } from '@glossa/plugin-api/manifest'
import type { ToolResult } from '@glossa/plugin-api/contracts'
import {
  FRAME_AI_TIMEOUT_MS,
  FRAME_CHANNEL,
  FRAME_DEFAULT_TIMEOUT_MS,
  FRAME_FEATURE_I18N,
  frameRequestTimeoutMs,
} from '@glossa/plugin-api/protocol'
import { createFrameClient } from '@glossa/plugin-api/client'
import {
  assertFrameMessage,
  createMockHost,
  fixtureErrorResponse,
  fixtureEvent,
  fixtureInit,
  mockClientOptions,
} from '@glossa/plugin-api/testing'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test('分域入口各自导出自己的契约', () => {
  assert.equal(typeof SLOTS['action.lookup'].contractVersion, 'number')
  assert.equal(validateManifest({}).ok, false)
  assert.equal(FRAME_CHANNEL, 'glossa.frame/v1')
  assert.equal(API_VERSION, 1)
})

test('协议计时：慢能力单独放宽，其余走默认值', () => {
  assert.equal(
    frameRequestTimeoutMs('capability.call', { cap: 'retrieval.search' }),
    FRAME_DEFAULT_TIMEOUT_MS,
    FRAME_FEATURE_I18N,
  )
  assert.equal(
    frameRequestTimeoutMs('capability.call', { cap: 'ai.generate' }),
    FRAME_AI_TIMEOUT_MS,
  )
  assert.equal(frameRequestTimeoutMs('log', {}), FRAME_DEFAULT_TIMEOUT_MS)
})

test('握手前调用返回 NOT_READY，握手后拿到上下文视图', async () => {
  const host = createMockHost({
    capabilities: ['retrieval.search'],
    context: { scopeKind: 'book' },
  })
  const client = createFrameClient(mockClientOptions(host))
  const early = await client.call('retrieval.search', { query: 'x' })
  assert.equal(early.ok, false)
  assert.equal(early.error?.code, 'NOT_READY')

  const init = host.sendInit()
  assert.deepEqual(
    host.received.map((message) => message.type),
    ['ready'],
  )
  const ready = await client.whenReady()
  assert.equal(ready.nonce, init.nonce)
  assert.equal(client.context?.contextId, init.context.contextId)
  assert.equal(client.context?.scopeKind, 'book')
  assert.deepEqual([...client.capabilities], ['retrieval.search'])
  client.dispose()
  host.dispose()
})

test('capability.call 带 nonce 与调用 id，宿主处理器回包按原样返回', async () => {
  const host = createMockHost({ autoInit: true, capabilities: ['retrieval.search'] })
  const client = createFrameClient(mockClientOptions(host))
  await client.whenReady()
  host.handle('capability.call', (params) => {
    assert.equal(params.cap, 'retrieval.search')
    assert.equal(params.target, 'book-1')
    assert.deepEqual(params.payload, { query: '术语' })
    return { ok: true, data: { status: 'complete', hits: [{ chunkId: 'c-1' }] } }
  })
  const result = await client.call('retrieval.search', { query: '术语' }, { target: 'book-1' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.data, { status: 'complete', hits: [{ chunkId: 'c-1' }] })

  const request = host.received.find((message) => message.type === 'request')
  assert.ok(request && request.type === 'request')
  assert.equal(request.channel, FRAME_CHANNEL)
  assert.equal(request.method, 'capability.call')
  assert.equal(request.nonce, host.init?.nonce)
  assert.equal(request.params?.id, request.id)
  assert.match(request.id, /^call-\d+$/)
  client.dispose()
  host.dispose()
})

test('宿主错误码映射到 ToolResult；未知方法按 INVALID_INPUT', async () => {
  const host = createMockHost({ autoInit: true })
  const client = createFrameClient(mockClientOptions(host))
  await client.whenReady()
  host.handle('capability.call', () => ({
    ok: false,
    error: { code: 'PERMISSION_DENIED', message: '缺少权限：data:read:content', retryable: false },
  }))
  const denied = await client.call('sources.read', { chunkIds: ['c-1'] })
  assert.equal(denied.ok, false)
  assert.equal(denied.error?.code, 'PERMISSION_DENIED')

  const unknown = await client.request('storage.sql.exec', { sql: 'select 1' })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.error?.code, 'INVALID_INPUT')
  client.dispose()
  host.dispose()
})

test('客户端本地超时只结束本次调用，不伪造宿主结果', async () => {
  const host = createMockHost({ autoInit: true })
  const client = createFrameClient(mockClientOptions(host))
  await client.whenReady()
  host.handle('capability.call', () => new Promise<ToolResult>(() => {}))
  const result = await client.call('ai.generate', { messages: [] }, { timeoutMs: 20 })
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'TIMEOUT')
  client.dispose()
  host.dispose()
})

test('取消信号结束调用并按 CANCELLED 返回', async () => {
  const host = createMockHost({ autoInit: true })
  const client = createFrameClient(mockClientOptions(host))
  await client.whenReady()
  host.handle('capability.call', () => new Promise<ToolResult>(() => {}))
  const controller = new AbortController()
  const pending = client.call('sources.read', { chunkIds: [] }, { signal: controller.signal })
  controller.abort()
  const result = await pending
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'CANCELLED')
  client.dispose()
  host.dispose()
})

test('nonce 不符的响应被忽略，调用按本地超时结束', async () => {
  const host = createMockHost({ autoInit: true })
  const client = createFrameClient(mockClientOptions(host))
  await client.whenReady()
  host.handle('capability.call', (params) => {
    host.deliver(
      fixtureErrorResponse(String(params.id), 'PERMISSION_DENIED', '伪造', 'stale-nonce'),
    )
    return new Promise<ToolResult>(() => {})
  })
  const result = await client.call('sources.read', {}, { timeoutMs: 20 })
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'TIMEOUT')
  client.dispose()
  host.dispose()
})

test('握手超时后 whenReady 拒绝', async () => {
  const host = createMockHost()
  const client = createFrameClient({ ...mockClientOptions(host), handshakeTimeoutMs: 10 })
  await assert.rejects(() => client.whenReady(), /握手超时/)
  client.dispose()
  host.dispose()
})

test('dispose 结束在途调用并移除消息监听', async () => {
  const host = createMockHost({ autoInit: true })
  const client = createFrameClient(mockClientOptions(host))
  await client.whenReady()
  host.handle('capability.call', () => new Promise<ToolResult>(() => {}))
  const pending = client.call('sources.read', {})
  await wait(0)
  client.dispose()
  const result = await pending
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'CANCELLED')
  assert.equal(host.pluginListenerCount(), 0)
  host.dispose()
})

test('宿主调用插件工具时通过 onToolCall 回包，未实现按 NOT_FOUND', async () => {
  const host = createMockHost({ autoInit: true })
  const client = createFrameClient({
    ...mockClientOptions(host),
    onToolCall: ({ tool, input }) => ({ ok: true, data: { tool, input } }),
  })
  const init = await client.whenReady()
  const toolCall = {
    channel: FRAME_CHANNEL,
    type: 'tool.call',
    nonce: init.nonce,
    id: 'tool-1',
    tool: 'sample.summarize',
    input: { text: '原文' },
  }
  host.deliver(toolCall)
  await wait(0)
  assert.deepEqual(host.responses.at(-1), {
    channel: FRAME_CHANNEL,
    type: 'response',
    nonce: init.nonce,
    id: 'tool-1',
    ok: true,
    result: { tool: 'sample.summarize', input: { text: '原文' } },
  })

  host.deliver({
    channel: FRAME_CHANNEL,
    type: 'provider.call',
    nonce: init.nonce,
    id: 'provider-1',
    slot: 'action.lookup',
    provider: 'lookup.example',
    method: 'lookup',
    input: {},
  })
  await wait(0)
  const missing = host.responses.at(-1)
  assert.equal(missing?.ok, false)
  assert.equal(missing && !missing.ok ? missing.error.code : '', 'NOT_FOUND')

  const stale = { ...toolCall, id: 'tool-2', nonce: 'stale' }
  host.deliver(stale)
  await wait(0)
  assert.equal(host.responses.length, 2)
  client.dispose()
  host.dispose()
})

test('事件按 topic 分发，夹具消息通过信封校验', async () => {
  const host = createMockHost({ autoInit: true })
  const events: unknown[] = []
  const client = createFrameClient({
    ...mockClientOptions(host),
    onEvent: (event) => events.push(event),
  })
  await client.whenReady()
  host.emitEvent('reading.opened', { at: 'chapter-1' }, { bookId: 'book-1', at: 42 })
  assert.equal(events.length, 1)
  assert.deepEqual(
    events[0],
    fixtureEvent(
      'reading.opened',
      { at: 'chapter-1' },
      {
        nonce: host.init?.nonce,
        bookId: 'book-1',
        at: 42,
      },
    ),
  )
  assert.equal(assertFrameMessage(fixtureInit()).type, 'init')
  assert.throws(() => assertFrameMessage({ channel: 'other', type: 'init' }), /glossa\.frame\/v1/)
  client.dispose()
  host.dispose()
})

test('locale updates replace the SDK snapshot without replacing the handshake or pending requests', async () => {
  const host = createMockHost({ features: [FRAME_FEATURE_I18N] })
  const changes: string[] = []
  const client = createFrameClient({
    ...mockClientOptions(host),
    onLocaleChange: (value) => changes.push(value.locale),
  })
  try {
    const initial = {
      locale: 'en',
      dir: 'ltr' as const,
      formattingLocale: 'en-GB',
      messages: { 'panel.count': { locale: 'en', message: '{count} books' } },
    }
    const init = host.sendInit({ locale: 'en', localization: initial })
    await client.whenReady()
    assert.equal(client.t('panel.count', { count: 1000 }), '1,000 books')

    let finish!: (result: ToolResult<number>) => void
    host.handle(
      'test.pending',
      () =>
        new Promise<ToolResult<number>>((resolve) => {
          finish = resolve
        }),
    )
    const pending = client.request('test.pending')
    await wait(0)

    const arabic = {
      ...initial,
      locale: 'ar',
      dir: 'rtl' as const,
      formattingLocale: 'ar-EG-u-nu-arab',
      messages: { 'panel.count': { locale: 'ar', message: '{count} كتاب' } },
    }
    host.deliver({ ...fixtureEvent('locale.changed', arabic), nonce: 'expired' })
    host.emitEvent('locale.changed', { ...arabic, formattingLocale: 'invalid_tag' })
    assert.equal(client.localization?.locale, 'en')

    host.emitEvent('locale.changed', arabic)
    assert.equal(client.init?.nonce, init.nonce)
    assert.equal(client.localization?.dir, 'rtl')
    assert.equal(client.t('panel.count', { count: 1000 }), '١٬٠٠٠ كتاب')
    assert.equal(client.t('constructor'), undefined)
    assert.deepEqual(changes, ['en', 'ar'])
    finish({ ok: true, data: 17 })
    assert.deepEqual(await pending, { ok: true, data: 17 })
  } finally {
    client.dispose()
    host.dispose()
  }
})

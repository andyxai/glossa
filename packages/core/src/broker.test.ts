import test from 'node:test'
import assert from 'node:assert/strict'
import { CapabilityBroker, type CapabilityAuditRecord } from './broker.ts'

const signal = (): AbortSignal => new AbortController().signal

const healthy = (overrides: Partial<Parameters<CapabilityBroker['register']>[0]> = {}) => ({
  cap: 'data.read',
  permission: 'data:read:content',
  execute: async (input: unknown) => ({ ok: true as const, data: { echo: input } }),
  ...overrides,
})

const request = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  v: 1,
  id: 'req-1',
  cap: 'data.read',
  ...overrides,
})

test('未启用、未授权、未知能力都拒绝且不执行，并记审计', async () => {
  let executed = 0
  const audits: CapabilityAuditRecord[] = []
  const broker = new CapabilityBroker({
    audit: (record) => audits.push(record),
  })
  broker.register(
    healthy({
      execute: async () => {
        executed += 1
        return { ok: true, data: null }
      },
    }),
  )

  const disabled = await broker.execute(request(), {
    pluginId: 'com.example.a',
    bookId: null,
    signal: signal(),
  })
  assert.equal(disabled.ok, false)
  assert.equal(!disabled.ok && disabled.error.code, 'PERMISSION_DENIED')
  assert.equal(executed, 0)

  const enabled = new CapabilityBroker({
    isEnabled: () => true,
    audit: (record) => audits.push(record),
  })
  enabled.register(
    healthy({
      execute: async () => {
        executed += 1
        return { ok: true, data: null }
      },
    }),
  )
  const noPermission = await enabled.execute(request(), {
    pluginId: 'com.example.a',
    bookId: null,
    signal: signal(),
  })
  assert.equal(!noPermission.ok && noPermission.error.code, 'PERMISSION_DENIED')
  assert.equal(executed, 0)

  const allowed = new CapabilityBroker({
    isEnabled: () => true,
    checkPermission: () => true,
    audit: (record) => audits.push(record),
  })
  const unknown = await allowed.execute(request({ cap: 'net.http' }), {
    pluginId: 'com.example.a',
    bookId: null,
    signal: signal(),
  })
  assert.equal(!unknown.ok && unknown.error.code, 'PERMISSION_DENIED')

  assert.equal(audits.length, 3)
  const unknownAudit = audits[2]
  assert.equal(unknownAudit.permission, 'unknown')
  assert.equal(unknownAudit.ok, false)
  assert.equal(unknownAudit.errorCode, 'PERMISSION_DENIED')
  assert.equal('payload' in unknownAudit, false)
})

test('正常调用返回数据，target 透传，审计不含载荷', async () => {
  let seen: { target?: string; pluginId?: string; requestId?: string } = {}
  const audits: CapabilityAuditRecord[] = []
  const broker = new CapabilityBroker({
    isEnabled: () => true,
    checkPermission: () => true,
    audit: (record) => audits.push(record),
  })
  broker.register(
    healthy({
      scope: ({ target, context }) => {
        seen = { target, pluginId: context.pluginId, requestId: context.requestId }
        return true
      },
    }),
  )

  const result = await broker.execute(request({ target: 'book:42', payload: { query: '密文' } }), {
    pluginId: 'com.example.a',
    bookId: '42',
    signal: signal(),
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.ok && result.data, { echo: { query: '密文' } })
  assert.deepEqual(seen, {
    target: 'book:42',
    pluginId: 'com.example.a',
    requestId: 'req-1',
  })
  assert.equal(audits.length, 1)
  assert.equal(audits[0].ok, true)
  assert.equal(audits[0].target, 'book:42')
  assert.equal(JSON.stringify(audits).includes('密文'), false)
})

test('作用域与入参 Schema 拒绝时不执行', async () => {
  let executed = 0
  const broker = new CapabilityBroker({ isEnabled: () => true, checkPermission: () => true })
  broker.register(
    healthy({
      scope: ({ target }) => (target === 'book:1' ? true : '只能读取当前书'),
      inputSchema: {
        type: 'object',
        required: ['query'],
        properties: { query: { type: 'string' } },
      },
      execute: async () => {
        executed += 1
        return { ok: true, data: null }
      },
    }),
  )

  const scope = await broker.execute(request({ target: 'book:2', payload: { query: 'x' } }), {
    pluginId: 'com.example.a',
    bookId: null,
    signal: signal(),
  })
  assert.equal(!scope.ok && scope.error.code, 'PERMISSION_DENIED')
  assert.equal(!scope.ok && scope.error.message, '只能读取当前书')

  const schema = await broker.execute(request({ target: 'book:1', payload: { query: 1 } }), {
    pluginId: 'com.example.a',
    bookId: null,
    signal: signal(),
  })
  assert.equal(!schema.ok && schema.error.code, 'INVALID_INPUT')
  assert.equal(executed, 0)
})

test('请求形状非法直接拒绝', async () => {
  const broker = new CapabilityBroker({ isEnabled: () => true, checkPermission: () => true })
  broker.register(healthy())
  const base = { pluginId: 'com.example.a', bookId: null, signal: signal() }
  for (const bad of [
    null,
    [],
    { v: 2, id: 'x', cap: 'data.read' },
    { v: 1, id: '', cap: 'data.read' },
    { v: 1, id: 'x', cap: 'Data.Read' },
    { v: 1, id: 'x', cap: 'data.read', target: 1 },
    { v: 1, id: 'x', cap: 'data.read', extra: true },
  ]) {
    const result = await broker.execute(bad, base)
    assert.equal(!result.ok && result.error.code, 'INVALID_INPUT', JSON.stringify(bad))
  }
})

test('按插件与能力限速，窗口滑过后恢复', async () => {
  let clock = 1_000
  const broker = new CapabilityBroker({
    isEnabled: () => true,
    checkPermission: () => true,
    now: () => clock,
    defaultRate: { limit: 2, windowMs: 1_000 },
  })
  broker.register(healthy())
  const base = { pluginId: 'com.example.a', bookId: null, signal: signal() }

  assert.equal((await broker.execute(request(), base)).ok, true)
  assert.equal((await broker.execute(request({ id: 'req-2' }), base)).ok, true)
  const limited = await broker.execute(request({ id: 'req-3' }), base)
  assert.equal(!limited.ok && limited.error.code, 'RATE_LIMITED')
  assert.equal(!limited.ok && limited.error.retryable, true)

  const other = await broker.execute(request({ id: 'req-4' }), {
    ...base,
    pluginId: 'com.example.b',
  })
  assert.equal(other.ok, true)

  clock += 1_001
  assert.equal((await broker.execute(request({ id: 'req-5' }), base)).ok, true)
})

test('超时返回 TIMEOUT 并中止执行', async () => {
  let received: AbortSignal | undefined
  const broker = new CapabilityBroker({ isEnabled: () => true, checkPermission: () => true })
  broker.register(
    healthy({
      timeoutMs: 10,
      execute: async (_input, context) => {
        received = context.signal
        return new Promise(() => {})
      },
    }),
  )
  const result = await broker.execute(request(), {
    pluginId: 'com.example.a',
    bookId: null,
    signal: signal(),
  })
  assert.equal(!result.ok && result.error.code, 'TIMEOUT')
  assert.equal(received?.aborted, true)
})

test('外部取消返回 CANCELLED', async () => {
  const broker = new CapabilityBroker({ isEnabled: () => true, checkPermission: () => true })
  broker.register(healthy())
  const controller = new AbortController()
  controller.abort()
  const result = await broker.execute(request(), {
    pluginId: 'com.example.a',
    bookId: null,
    signal: controller.signal,
  })
  assert.equal(!result.ok && result.error.code, 'CANCELLED')
})

test('重复注册拒绝，disposer 撤销，名单按启用过滤', () => {
  let enabled = true
  const broker = new CapabilityBroker({
    isEnabled: () => enabled,
    checkPermission: () => true,
  })
  const disposable = broker.register(healthy())
  assert.throws(() => broker.register(healthy()), /already registered/)
  assert.deepEqual(broker.namesFor('com.example.a'), ['data.read'])
  enabled = false
  assert.deepEqual(broker.namesFor('com.example.a'), [])
  disposable.dispose()
  assert.equal(broker.get('data.read'), undefined)
})

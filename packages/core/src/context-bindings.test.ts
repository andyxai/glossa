import test from 'node:test'
import assert from 'node:assert/strict'
import { CapabilityBroker } from './broker.ts'
import { ContextBindingRegistry } from './context-bindings.ts'

const registry = () => new ContextBindingRegistry()

test('绑定按插件与实例生效，过期和撤销分别拒绝', () => {
  const bindings = registry()
  const bound = bindings.bind({ pluginId: 'p', instanceId: 'frame-1' }, 1000)
  assert.equal(bindings.check(bound.contextId, 'p', 1001).ok, true)
  const other = bindings.check(bound.contextId, 'q', 1001)
  assert.deepEqual(other, { ok: false, reason: 'plugin' })
  assert.deepEqual(bindings.check(bound.contextId, 'p', 1001, 'frame-1').ok, true)
  assert.deepEqual(bindings.check(bound.contextId, 'p', 1001, 'frame-2'), {
    ok: false,
    reason: 'instance',
  })

  bindings.revoke(bound.contextId)
  assert.deepEqual(bindings.check(bound.contextId, 'p', 1001), {
    ok: false,
    reason: 'revoked',
  })

  const second = bindings.bind({ pluginId: 'p', instanceId: 'frame-2', ttlMs: 10 }, 2000)
  assert.deepEqual(bindings.check(second.contextId, 'p', 2010), {
    ok: false,
    reason: 'expired',
  })
  assert.equal(bindings.check('unknown', 'p', 2010).ok, false)
})

test('整实例撤销不影响其他实例，清理只删失效绑定', () => {
  const bindings = registry()
  const a = bindings.bind({ pluginId: 'p', instanceId: 'frame-1' }, 1)
  const b = bindings.bind({ pluginId: 'p', instanceId: 'frame-2' }, 1)
  assert.equal(bindings.revokeInstance('frame-1'), 1)
  assert.equal(bindings.check(a.contextId, 'p', 2).ok, false)
  assert.equal(bindings.check(b.contextId, 'p', 2).ok, true)
  assert.equal(bindings.purge(2), 1)
  assert.equal(bindings.check(b.contextId, 'p', 2).ok, true)
})

test('拒绝非法绑定参数', () => {
  const bindings = registry()
  assert.throws(() => bindings.bind({ pluginId: '', instanceId: 'f' }))
  assert.throws(() => bindings.bind({ pluginId: 'p', instanceId: ' '.repeat(2) }))
})

test('能力代理在上下文校验失败时不执行', async () => {
  const bindings = registry()
  const bound = bindings.bind({ pluginId: 'p', instanceId: 'frame-1' }, 1)
  let executed = 0
  const broker = new CapabilityBroker({
    isEnabled: () => true,
    checkPermission: () => true,
    verifyContext: (context) => {
      const check = bindings.check(context.contextId, context.pluginId, 2, context.instanceId)
      return check.ok ? true : `运行上下文无效（${check.reason}）`
    },
  })
  broker.register({
    cap: 'data.read',
    permission: 'data:read:content',
    execute: async () => {
      executed += 1
      return { ok: true, data: null }
    },
  })

  const request = { v: 1, id: 'req-1', cap: 'data.read' }
  const missing = await broker.execute(request, {
    pluginId: 'p',
    bookId: null,
    signal: new AbortController().signal,
  })
  assert.equal(missing.ok, false)
  assert.equal(!missing.ok && missing.error.code, 'PERMISSION_DENIED')
  assert.equal(executed, 0)

  const allowed = await broker.execute(request, {
    pluginId: 'p',
    instanceId: 'frame-1',
    bookId: null,
    contextId: bound.contextId,
    signal: new AbortController().signal,
  })
  assert.equal(allowed.ok, true)
  assert.equal(executed, 1)

  // 同插件的另一个 frame 拷贝 contextId 也不放行。
  const copied = await broker.execute(request, {
    pluginId: 'p',
    instanceId: 'frame-2',
    bookId: null,
    contextId: bound.contextId,
    signal: new AbortController().signal,
  })
  assert.equal(copied.ok, false)
  assert.match(!copied.ok ? copied.error.message : '', /instance/)
  assert.equal(executed, 1)

  bindings.revoke(bound.contextId)
  const revoked = await broker.execute(request, {
    pluginId: 'p',
    instanceId: 'frame-1',
    bookId: null,
    contextId: bound.contextId,
    signal: new AbortController().signal,
  })
  assert.equal(revoked.ok, false)
  assert.match(!revoked.ok ? revoked.error.message : '', /revoked/)
  assert.equal(executed, 1)
})

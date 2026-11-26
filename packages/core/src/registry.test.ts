import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SlotRegistry,
  UiSlotRegistry,
  registerBuiltin,
  registerBuiltinUi,
  registry,
  uiRegistry,
} from './index.ts'
import type { PluginManifest } from './index.ts'

const provider = (id: string, contract = 1) => ({
  slot: 'reader.format' as const,
  id,
  contract,
  value: { id },
})

test('注册表支持注册、读取、列举与存在性判断', () => {
  const registry = new SlotRegistry()
  registry.register(provider('format.epub'))

  assert.deepEqual(registry.get('reader.format', 'format.epub'), { id: 'format.epub' })
  assert.equal(registry.has('reader.format', 'format.epub'), true)
  assert.equal(registry.has('action.lookup', 'format.epub'), false)
  assert.deepEqual(
    registry.list('reader.format').map((entry) => entry.id),
    ['format.epub'],
  )
  assert.deepEqual(registry.list('action.lookup'), [])
})

test('拒绝同槽位重复注册', () => {
  const registry = new SlotRegistry()
  registry.register(provider('format.epub'))
  assert.throws(() => registry.register(provider('format.epub')), /already registered/)
})

test('拒绝与当期契约不兼容的 provider', () => {
  const registry = new SlotRegistry()
  assert.throws(() => registry.register(provider('format.epub', 2)), /incompatible/)
})

// 冻结评审项：文档 §10.1 声明 N/N-1 兼容，manifest 校验与注册表都放行 N-1。
test('注册表接受 N-1 contract', () => {
  const registry = new SlotRegistry()
  registry.register(provider('format.legacy', 0))
  assert.equal(registry.has('reader.format', 'format.legacy'), true)
})

test('ordered 槽位按 order 稳定解析，跳过不可用 provider', () => {
  const registry = new SlotRegistry()
  registry.register({
    slot: 'action.lookup',
    id: 'lookup.second',
    contract: 1,
    order: 20,
    value: { id: 'second' },
  })
  registry.register({
    slot: 'action.lookup',
    id: 'lookup.first',
    contract: 1,
    order: 10,
    value: { id: 'first' },
  })
  registry.register({
    slot: 'action.lookup',
    id: 'lookup.disabled',
    contract: 1,
    order: 0,
    isAvailable: () => false,
    value: { id: 'disabled' },
  })

  assert.deepEqual(
    registry.listOrdered('action.lookup').map((entry) => entry.id),
    ['lookup.disabled', 'lookup.first', 'lookup.second'],
  )
  assert.deepEqual(registry.resolve('action.lookup'), { id: 'first' })
})

const builtinManifest = (id: string): PluginManifest => ({
  id,
  name: '测试内置提供方',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/test.js',
  provides: [{ slot: 'reader.format', id: `${id}.provider`, contract: 1 }],
  permissions: { required: ['data:read:content'] },
})

test('内置注册要求 provider 已在 manifest 中声明', () => {
  assert.throws(
    () =>
      registerBuiltin(builtinManifest('test.undeclared'), [provider('test.undeclared.provider2')]),
    /did not declare/,
  )
})

test('内置注册拒绝非法 manifest', () => {
  const manifest = builtinManifest('test.invalid')
  manifest.license = ''
  assert.throws(
    () => registerBuiltin(manifest, [provider('test.invalid.provider')]),
    /invalid builtin manifest/,
  )
})

test('内置注册成功后 provider 可被解析', () => {
  registerBuiltin(builtinManifest('test.registered'), [provider('test.registered.provider')])
  assert.equal(registry.has('reader.format', 'test.registered.provider'), true)
  assert.deepEqual(registry.get('reader.format', 'test.registered.provider'), {
    id: 'test.registered.provider',
  })
})

test('注册返回的 disposer 可撤销，且不影响后续注册', () => {
  const registry = new SlotRegistry()
  const first = registry.register(provider('format.epub'))
  registry.register(provider('format.txt'))

  first.dispose()
  first.dispose()

  assert.equal(registry.has('reader.format', 'format.epub'), false)
  assert.equal(registry.has('reader.format', 'format.txt'), true)
})

test('setEnabled 控制解析但不移除注册', () => {
  const registry = new SlotRegistry()
  registry.register(provider('format.epub'))
  registry.register(provider('format.txt'))

  registry.setEnabled('reader.format', 'format.epub', false)
  assert.equal(registry.has('reader.format', 'format.epub'), true)
  assert.deepEqual(registry.resolve('reader.format', { input: { extension: 'epub' } }), undefined)
  registry.setEnabled('reader.format', 'format.epub', true)
  assert.deepEqual(registry.resolve('reader.format', { input: { extension: 'epub' } }), {
    id: 'format.epub',
  })
})

test('keyed 槽位按扩展名分发，未知扩展名不回退', () => {
  const registry = new SlotRegistry()
  registry.register(provider('format.epub'))
  registry.register(provider('format.pdf'))

  assert.deepEqual(registry.resolve('reader.format', { input: { extension: 'pdf' } }), {
    id: 'format.pdf',
  })
  assert.equal(registry.resolve('reader.format', { input: { extension: 'cbz' } }), undefined)
  assert.deepEqual(registry.resolve('reader.format'), { id: 'format.epub' })
})

test('配置顺序优先于注册 order，禁用黑名单生效', () => {
  const registry = new SlotRegistry()
  registry.register({
    slot: 'action.lookup',
    id: 'lookup.dict',
    contract: 1,
    order: 0,
    value: { id: 'dict' },
  })
  registry.register({
    slot: 'action.lookup',
    id: 'lookup.glossary',
    contract: 1,
    order: 10,
    value: { id: 'glossary' },
  })

  const config = {
    global: { 'action.lookup': { order: ['lookup.glossary'], disabled: [] } },
  }
  assert.deepEqual(
    registry.resolveAll('action.lookup', { config }).map((entry) => entry.id),
    ['lookup.glossary', 'lookup.dict'],
  )
  assert.deepEqual(
    registry
      .resolveAll('action.lookup', {
        config: { global: { 'action.lookup': { disabled: ['lookup.glossary'] } } },
      })
      .map((entry) => entry.id),
    ['lookup.dict'],
  )
  assert.deepEqual(
    registry
      .resolveAll('action.lookup', {
        config: {
          global: { 'action.lookup': { order: ['lookup.dict'] } },
          book: { 'action.lookup': { order: ['lookup.glossary'] } },
        },
      })
      .map((entry) => entry.id),
    ['lookup.glossary', 'lookup.dict'],
  )
})

test('内置注册失败时回滚已注册的 provider', () => {
  const id = 'test.rollback'
  const manifest = builtinManifest(id)
  manifest.provides = [
    { slot: 'reader.format', id: `${id}.a`, contract: 1 },
    { slot: 'reader.format', id: `${id}.b`, contract: 1 },
  ]
  registry.register(provider(`${id}.b`))

  assert.throws(
    () => registerBuiltin(manifest, [provider(`${id}.a`), provider(`${id}.b`)]),
    /already registered/,
  )
  assert.equal(registry.has('reader.format', `${id}.a`), false)
})

test('registerBuiltin 按 manifest 资源默认值决定启用状态', () => {
  const id = 'test.resources'
  const manifest = builtinManifest(id)
  manifest.provides = [{ slot: 'reader.format', id: 'format.epub', contract: 1 }]
  manifest.resources = [{ id: 'format.epub', kind: 'provider', defaultEnabled: false }]

  const disposable = registerBuiltin(manifest, [provider('format.epub')])
  assert.equal(registry.has('reader.format', 'format.epub'), true)
  assert.equal(registry.resolve('reader.format', { input: { extension: 'epub' } }), undefined)
  registry.setEnabled('reader.format', 'format.epub', true)
  assert.deepEqual(registry.resolve('reader.format', { input: { extension: 'epub' } }), {
    id: 'format.epub',
  })
  disposable.dispose()
  assert.equal(registry.has('reader.format', 'format.epub'), false)
})

test('UI 挂载点注册按 order 稳定排序，未声明的贡献被拒绝', () => {
  const ui = new UiSlotRegistry()
  ui.register({ slot: 'selection.toolbar', id: 'action.b', order: 20, value: { id: 'b' } })
  ui.register({ slot: 'selection.toolbar', id: 'action.a', order: 10, value: { id: 'a' } })
  assert.deepEqual(
    ui.listOrdered('selection.toolbar').map((entry) => entry.id),
    ['action.a', 'action.b'],
  )
  assert.throws(
    () => ui.register({ slot: 'selection.toolbar', id: 'action.a', order: 30, value: {} }),
    /already registered/,
  )
  assert.ok(registerBuiltinUi)
})

test('UI 贡献支持资源级启停，禁用项保留注册但不参与渲染', () => {
  const ui = new UiSlotRegistry()
  ui.register({ slot: 'selection.toolbar', id: 'action.b', order: 20, value: { id: 'b' } })
  ui.register({ slot: 'selection.toolbar', id: 'action.a', order: 10, value: { id: 'a' } })

  ui.setEnabled('selection.toolbar', 'action.a', false)
  assert.deepEqual(
    ui.listEnabledOrdered('selection.toolbar').map((entry) => entry.id),
    ['action.b'],
  )
  assert.deepEqual(
    ui.listOrdered('selection.toolbar').map((entry) => entry.id),
    ['action.a', 'action.b'],
  )
  assert.equal(ui.isEnabled('selection.toolbar', 'action.a'), false)

  ui.setEnabled('selection.toolbar', 'action.a', true)
  assert.deepEqual(
    ui.listEnabledOrdered('selection.toolbar').map((entry) => entry.id),
    ['action.a', 'action.b'],
  )
  assert.throws(
    () => ui.setEnabled('selection.toolbar', 'action.missing', false),
    /is not registered/,
  )
})

test('内置 UI 贡献读取 manifest.resources 的默认启停', () => {
  const manifest: PluginManifest = {
    id: 'builtin.test-ui-resources',
    name: 'UI 资源测试',
    type: 'capability',
    version: '1.0.0',
    apiVersion: 1,
    engines: { glossa: '>=0.1 <1' },
    license: 'AGPL-3.0-only',
    entry: './builtin/test-ui.js',
    provides: [],
    contributes: {
      ui: [
        { slot: 'command.palette', id: 'command.test.on' },
        { slot: 'command.palette', id: 'command.test.off' },
      ],
    },
    resources: [
      { id: 'command.test.on', kind: 'contribution', defaultEnabled: true },
      { id: 'command.test.off', kind: 'contribution', defaultEnabled: false },
    ],
    permissions: { required: [] },
  }

  const disposable = registerBuiltinUi(manifest, [
    { slot: 'command.palette', id: 'command.test.on', order: 10, value: { on: true } },
    { slot: 'command.palette', id: 'command.test.off', order: 20, value: { off: true } },
  ])

  assert.equal(uiRegistry.isEnabled('command.palette', 'command.test.on'), true)
  assert.equal(uiRegistry.isEnabled('command.palette', 'command.test.off'), false)
  assert.deepEqual(
    uiRegistry
      .listEnabledOrdered('command.palette')
      .filter((entry) => entry.id.startsWith('command.test.'))
      .map((entry) => entry.id),
    ['command.test.on'],
  )

  disposable.dispose()
  assert.equal(uiRegistry.has('command.palette', 'command.test.off'), false)
})

test('single 槽位未显式配置时优先默认 provider', () => {
  const registry = new SlotRegistry()
  registry.register({
    slot: 'action.ask',
    id: 'agent.custom',
    contract: 1,
    order: 0,
    value: { id: 'custom' },
  })
  registry.register({
    slot: 'action.ask',
    id: 'builtin.assistant',
    contract: 1,
    order: 10,
    value: { id: 'builtin' },
  })

  assert.equal(registry.resolve<{ id: string }>('action.ask')?.id, 'builtin')

  registry.setConfig({ global: { 'action.ask': { order: ['agent.custom'] } } })
  assert.equal(registry.resolve<{ id: string }>('action.ask')?.id, 'custom')

  registry.setConfig({ global: { 'action.ask': { disabled: ['builtin.assistant'] } } })
  assert.equal(registry.resolve<{ id: string }>('action.ask')?.id, 'custom')
})

test('内置 agent 可用 contributes.agents 声明 action.ask 提供方', () => {
  const manifest: PluginManifest = {
    id: 'com.example.agent-test',
    name: 'Agent 测试',
    type: 'agent',
    version: '1.0.0',
    apiVersion: 1,
    engines: { glossa: '>=0.1 <1' },
    license: 'MIT',
    entry: './agent-test.js',
    contributes: { agents: [{ id: 'agent.test', displayName: '测试助手' }] },
    permissions: { required: ['agent:run'] },
  }

  const disposable = registerBuiltin(manifest, [
    { slot: 'action.ask', id: 'agent.test', contract: 1, value: { id: 'agent.test' } },
  ])
  assert.deepEqual(registry.get('action.ask', 'agent.test'), { id: 'agent.test' })
  disposable.dispose()
  assert.equal(registry.has('action.ask', 'agent.test'), false)
})

test('提供方参数按系统默认与清单声明合并，撤销后消失', () => {
  const manifest: PluginManifest = {
    id: 'com.example.review-params',
    name: '复习调度测试',
    version: '1.0.0',
    apiVersion: 1,
    engines: { glossa: '>=0.1 <1' },
    license: 'MIT',
    entry: './review-test.js',
    provides: [
      {
        slot: 'review.scheduler',
        id: 'review.test',
        contract: 1,
        parameters: { desiredRetention: 0.85 },
      },
    ],
    permissions: { required: ['data:write:review'] },
  }

  const disposable = registerBuiltin(manifest, [
    { slot: 'review.scheduler', id: 'review.test', contract: 1, value: { id: 'review.test' } },
  ])
  assert.deepEqual(registry.parameters('review.scheduler', 'review.test'), {
    desiredRetention: 0.85,
    maximumIntervalDays: 365,
  })
  registry.setParameterOverrides('review.scheduler', 'review.test', {
    desiredRetention: 0.95,
    maximumIntervalDays: 9999,
    unknown: 1,
  })
  assert.deepEqual(registry.parameters('review.scheduler', 'review.test'), {
    desiredRetention: 0.95,
    maximumIntervalDays: 365,
  })
  registry.setParameterOverrides('review.scheduler', 'review.test', {
    desiredRetention: 0.5,
  })
  assert.deepEqual(registry.parameters('review.scheduler', 'review.test'), {
    desiredRetention: 0.85,
    maximumIntervalDays: 365,
  })
  registry.setParameterOverrides('review.scheduler', 'review.test', undefined)
  assert.equal(registry.parameters('action.lookup', 'missing.provider'), undefined)
  disposable.dispose()
  assert.equal(registry.parameters('review.scheduler', 'review.test'), undefined)
})

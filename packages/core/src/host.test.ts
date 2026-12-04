import test from 'node:test'
import assert from 'node:assert/strict'
import type { PluginManifest } from '@glossa/plugin-api'
import { languageDefinition, registry, uiRegistry } from './index.ts'
import {
  PluginHost,
  activatePlugin,
  contributions,
  parseLockfile,
  planPlugins,
  type DiscoveredPlugin,
  type PluginModule,
  type SurfaceCallRequest,
} from './host.ts'

const manifest = (id: string, overrides: Partial<PluginManifest> = {}): PluginManifest => ({
  id,
  name: id,
  type: 'pack',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'MIT',
  entry: 'dist/index.js',
  provides: [{ slot: 'action.lookup', id: `lookup.${id.split('.').pop()}`, contract: 1 }],
  permissions: { required: ['data:read:content'] },
  ...overrides,
})

const discovered = (
  id: string,
  overrides: Partial<PluginManifest> = {},
  origin: 'builtin' | 'user' = 'user',
  trustTier: DiscoveredPlugin['trustTier'] = origin === 'builtin' ? 'builtin' : 'verified',
): DiscoveredPlugin => ({
  id,
  version: overrides.version ?? '1.0.0',
  root: `/plugins/${id}`,
  manifest: manifest(id, {
    execution: origin === 'builtin' ? 'builtin' : 'worker',
    ...overrides,
  }),
  origin,
  trustTier,
})

test('锁文件只接受 v1 与合法插件 id', () => {
  const ok = parseLockfile({
    version: 1,
    plugins: {
      'com.example.dict': {
        activeVersion: '1.2.0',
        packageName: 'glossa-dict',
        source: { type: 'git', url: 'https://example.com/repo.git', ref: 'v1.2.0' },
      },
    },
  })
  assert.equal(ok.ok, true)

  assert.equal(parseLockfile(null).ok, false)
  assert.equal(parseLockfile({ version: 2, plugins: {} }).ok, false)
  assert.equal(
    parseLockfile({ version: 1, plugins: { 'Bad Id': { activeVersion: '1.0.0' } } }).ok,
    false,
  )
  assert.equal(parseLockfile({ version: 1, plugins: { 'com.example.dict': {} } }).ok, false)
})

test('内置优先，同 id 用户版本被跳过', () => {
  const plan = planPlugins(
    [discovered('com.example.dict', {}, 'user'), discovered('com.example.dict', {}, 'builtin')],
    { platform: 'macos' },
  )
  assert.equal(plan.order.length, 1)
  assert.equal(plan.order[0].origin, 'builtin')
  assert.ok(plan.skipped.some((item) => item.reason === 'trust'))
})

test('平台与执行面策略：iOS 只允许内置与数据型', () => {
  const iframe = discovered('com.example.ui', {
    execution: 'iframe',
    ui: { entry: 'dist/frame.js' },
  })
  const data = discovered('com.example.data', {
    execution: 'data',
    entry: undefined,
    provides: [],
    resources: [{ id: 'theme.paper', kind: 'contribution' }],
    contributes: { themes: [{ id: 'theme.paper' }] },
  })
  const builtin = discovered('com.example.core', {}, 'builtin', 'builtin')

  const ios = planPlugins([iframe, data, builtin], { platform: 'ios' })
  assert.deepEqual(
    ios.order.map((item) => item.id),
    ['com.example.core', 'com.example.data'],
  )
  assert.ok(ios.skipped.some((item) => item.id === 'com.example.ui'))

  const android = planPlugins([iframe], { platform: 'android' })
  assert.equal(android.order.length, 0)
  const androidOpen = planPlugins([iframe], {
    platform: 'android',
    allowExecutableOnAndroid: true,
  })
  assert.equal(androidOpen.order.length, 1)

  const mac = planPlugins([iframe], { platform: 'macos' })
  assert.equal(mac.order.length, 1)
})

test('依赖缺失、版本不满足、能力无提供者都跳过', () => {
  const missing = planPlugins(
    [
      discovered('com.example.a', {
        dependencies: { plugins: { 'com.example.missing': '^1.0.0' } },
      }),
    ],
    { platform: 'macos' },
  )
  assert.equal(missing.order.length, 0)
  assert.equal(missing.skipped[0].reason, 'missing-dependency')

  const version = planPlugins(
    [
      discovered('com.example.a', {
        dependencies: { plugins: { 'com.example.b': '^2.0.0' } },
      }),
      discovered('com.example.b'),
    ],
    { platform: 'macos' },
  )
  assert.deepEqual(
    version.order.map((item) => item.id),
    ['com.example.b'],
  )
  assert.ok(version.skipped.some((item) => item.message.includes('不满足')))

  const capability = planPlugins(
    [
      discovered('com.example.a', {
        dependencies: { capabilities: ['export.target@1'] },
      }),
    ],
    { platform: 'macos' },
  )
  assert.equal(capability.order.length, 0)
  assert.ok(capability.skipped.some((item) => item.message.includes('export.target')))

  const builtinCapability = planPlugins(
    [
      discovered('com.example.a', {
        dependencies: { capabilities: ['export.target@1'] },
      }),
    ],
    { platform: 'macos', builtinCapabilities: ['export.target@1'] },
  )
  assert.equal(builtinCapability.order.length, 1)
})

test('依赖环整条链路跳过，拓扑序保证依赖先激活', () => {
  const cyclic = planPlugins(
    [
      discovered('com.example.a', {
        dependencies: { plugins: { 'com.example.b': '^1.0.0' } },
      }),
      discovered('com.example.b', {
        dependencies: { plugins: { 'com.example.a': '^1.0.0' } },
      }),
      discovered('com.example.c'),
    ],
    { platform: 'macos' },
  )
  assert.deepEqual(
    cyclic.order.map((item) => item.id),
    ['com.example.c'],
  )
  assert.equal(cyclic.skipped.filter((item) => item.reason === 'cycle').length, 2)

  const ordered = planPlugins(
    [
      discovered('com.example.z', {
        dependencies: { plugins: { 'com.example.b': '^1.0.0' } },
      }),
      discovered('com.example.b'),
    ],
    { platform: 'macos' },
  )
  assert.deepEqual(
    ordered.order.map((item) => item.id),
    ['com.example.b', 'com.example.z'],
  )
})

test('贡献项 id 跨插件冲突时拒绝注册，同插件可替换', () => {
  const id = 'theme.conflict-test'
  const first = contributions.register(
    'com.example.a',
    'themes',
    { id, value: { name: 'A' } },
    true,
  )
  assert.throws(
    () => contributions.register('com.example.b', 'themes', { id, value: { name: 'B' } }, true),
    /already registered/,
  )
  const replacement = contributions.register(
    'com.example.a',
    'themes',
    { id, value: { name: 'A2' } },
    false,
  )
  first.dispose()
  const entry = contributions.list('themes').find((item) => item.id === id)
  assert.equal(entry?.pluginId, 'com.example.a')
  assert.equal(entry?.enabled, false)
  replacement.dispose()
  assert.equal(
    contributions.list('themes').some((item) => item.id === id),
    false,
  )
})

test('激活失败逆序回滚该插件全部注册', async () => {
  const plugin = discovered(
    'com.example.rollback',
    {
      provides: [{ slot: 'action.lookup', id: 'lookup.rollback', contract: 1 }],
    },
    'builtin',
    'builtin',
  )
  const loadModule = async (): Promise<PluginModule> => ({
    activate(ctx) {
      ctx.registerProvider({
        slot: 'action.lookup',
        id: 'lookup.rollback',
        contract: 1,
        value: { label: '回滚' },
      })
      throw new Error('boom')
    },
  })
  await assert.rejects(activatePlugin(plugin, { loadModule }), /boom/)
  assert.equal(registry.has('action.lookup', 'lookup.rollback'), false)
})

test('宿主按顺序激活，依赖失败会级联，失败不阻塞其他插件', async () => {
  const hostPlugin = discovered('com.example.host-a', {}, 'builtin', 'builtin')
  const dependent = discovered(
    'com.example.host-b',
    { dependencies: { plugins: { 'com.example.host-a': '^1.0.0' } } },
    'builtin',
    'builtin',
  )
  const independent = discovered('com.example.host-c', {}, 'builtin', 'builtin')
  const loaded: string[] = []
  const host = new PluginHost({
    platform: 'macos',
    loadModule: async (plugin) => {
      loaded.push(plugin.id)
      if (plugin.id === 'com.example.host-a') throw new Error('load failed')
      return { activate() {} }
    },
  })

  const result = await host.load([dependent, independent, hostPlugin])
  assert.deepEqual(loaded, ['com.example.host-a', 'com.example.host-c'])
  assert.deepEqual(
    result.report.activated.map((item) => item.id),
    ['com.example.host-c'],
  )
  assert.deepEqual(
    result.report.failed.map((item) => item.id),
    ['com.example.host-a', 'com.example.host-b'],
  )
  assert.ok(result.report.failed[1].error.includes('依赖'))

  PluginHost.disposeAll(result.report.activated)
})

test('激活时校验 manifest 声明并支持资源级启停', async () => {
  const plugin = discovered(
    'com.example.declared',
    {
      resources: [{ id: 'lookup.declared', kind: 'provider', defaultEnabled: false }],
      provides: [{ slot: 'action.lookup', id: 'lookup.declared', contract: 1 }],
    },
    'builtin',
    'builtin',
  )
  const { disposables } = await activatePlugin(plugin, {
    loadModule: async () => ({
      activate(ctx) {
        ctx.registerProvider({
          slot: 'action.lookup',
          id: 'lookup.declared',
          contract: 1,
          value: { label: '声明' },
        })
        assert.throws(
          () =>
            ctx.registerProvider({
              slot: 'action.lookup',
              id: 'lookup.undeclared',
              contract: 1,
              value: {},
            }),
          /未在 manifest 声明/,
        )
      },
    }),
  })
  assert.equal(registry.has('action.lookup', 'lookup.declared'), true)
  assert.equal(
    registry.list('action.lookup').find((entry) => entry.id === 'lookup.declared')?.enabled,
    false,
  )
  for (const disposable of disposables) disposable.dispose()
  assert.equal(registry.has('action.lookup', 'lookup.declared'), false)
})

test('激活时把插件语言参数并入系统语言表，dispose 后撤回', async () => {
  const plugin = discovered(
    'com.example.lang-pack',
    {
      catalog: {
        languages: [{ tag: 'he', zhName: '希伯来语', direction: 'rtl' }],
      },
    },
    'builtin',
    'builtin',
  )
  assert.equal(languageDefinition('he'), null)
  const { disposables } = await activatePlugin(plugin, {
    loadModule: async () => ({ activate() {} }),
  })
  assert.equal(languageDefinition('he')?.zhName, '希伯来语')
  for (const disposable of disposables) disposable.dispose()
  assert.equal(languageDefinition('he'), null)
})

test('声明式执行面按 manifest 物化 provider、UI 与贡献项', async () => {
  const plugin = discovered('com.example.declarative', {
    execution: 'iframe',
    ui: { entry: 'dist/frame.js' },
    provides: [{ slot: 'action.lookup', id: 'lookup.declarative', contract: 1 }],
    contributes: {
      ui: [{ slot: 'settings.sections', id: 'settings.declarative', mount: 'frame' }],
      themes: [{ id: 'theme.declarative' }],
      skills: [
        {
          id: 'skill.declarative',
          displayName: '示例技能',
          description: '测试技能贡献',
          whenToUse: ['测试声明式执行面时'],
          tools: [],
        },
      ],
    },
    resources: [
      { id: 'lookup.declarative', kind: 'provider' },
      { id: 'settings.declarative', kind: 'contribution' },
      { id: 'theme.declarative', kind: 'contribution', defaultEnabled: false },
      { id: 'skill.declarative', kind: 'contribution' },
    ],
  })
  const calls: SurfaceCallRequest[] = []
  let lookup: ((term: string) => Promise<unknown>) | undefined
  const { disposables, contributions: contributed } = await activatePlugin(plugin, {
    callProvider: async (request) => {
      calls.push(request)
      return { term: 'hi', results: [] }
    },
    surfaces: {
      iframe: {
        provider({ plugin: source, provide, call }) {
          assert.equal(source.id, 'com.example.declarative')
          assert.equal(provide.slot, 'action.lookup')
          lookup = (term) => call({ method: 'lookup', input: { term }, timeoutMs: 5_000 })
          return { providerId: provide.id }
        },
        ui({ plugin: source, contribution, entry }) {
          return { kind: 'frame', pluginId: source.id, contributionId: contribution.id, entry }
        },
      },
    },
  })

  assert.equal(contributed, 2)
  assert.equal(registry.has('action.lookup', 'lookup.declarative'), true)
  assert.equal(uiRegistry.has('settings.sections', 'settings.declarative'), true)
  assert.deepEqual(
    uiRegistry.list('settings.sections').find((item) => item.id === 'settings.declarative')?.value,
    {
      kind: 'frame',
      pluginId: 'com.example.declarative',
      contributionId: 'settings.declarative',
      entry: 'dist/frame.js',
    },
  )
  assert.equal(
    contributions.list('themes').find((item) => item.id === 'theme.declarative')?.enabled,
    false,
  )
  assert.equal(
    contributions.list('skills').find((item) => item.id === 'skill.declarative')?.enabled,
    true,
  )

  await lookup?.('hello')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].plugin.id, 'com.example.declarative')
  assert.equal(calls[0].slot, 'action.lookup')
  assert.equal(calls[0].providerId, 'lookup.declarative')
  assert.equal(calls[0].method, 'lookup')
  assert.equal(calls[0].timeoutMs, 5_000)

  for (const disposable of disposables) disposable.dispose()
  assert.equal(registry.has('action.lookup', 'lookup.declarative'), false)
  assert.equal(uiRegistry.has('settings.sections', 'settings.declarative'), false)
  assert.equal(
    contributions.list('themes').some((item) => item.id === 'theme.declarative'),
    false,
  )
})

test('适配器不支持的声明跳过，槽位冲突时整插件回滚', async () => {
  const skip = discovered('com.example.unsupported', {
    execution: 'iframe',
    ui: { entry: 'dist/frame.js' },
    provides: [{ slot: 'export.target', id: 'export.unsupported', contract: 1 }],
  })
  const skipped = await activatePlugin(skip, {
    callProvider: async () => ({}),
    surfaces: { iframe: { provider: () => undefined } },
  })
  assert.equal(skipped.disposables.length, 0)
  assert.equal(registry.has('export.target', 'export.unsupported'), false)

  uiRegistry.register({
    slot: 'settings.sections',
    id: 'settings.occupied',
    order: 1,
    value: { kind: 'host' },
    pluginId: 'com.example.occupied',
  })
  const conflict = discovered('com.example.conflict', {
    execution: 'iframe',
    ui: { entry: 'dist/frame.js' },
    provides: [{ slot: 'action.lookup', id: 'lookup.conflict', contract: 1 }],
    contributes: { ui: [{ slot: 'settings.sections', id: 'settings.occupied', mount: 'frame' }] },
  })
  await assert.rejects(
    activatePlugin(conflict, {
      callProvider: async () => ({}),
      surfaces: {
        iframe: {
          provider: () => ({ providerId: 'lookup.conflict' }),
          ui: () => ({ kind: 'frame' }),
        },
      },
    }),
    /界面槽位 settings.sections:settings.occupied 已被占用/,
  )
  assert.equal(registry.has('action.lookup', 'lookup.conflict'), false)
})

test('没有执行面适配器时不物化任何条目', async () => {
  const plugin = discovered('com.example.no-surface', { execution: 'worker' })
  const result = await activatePlugin(plugin)
  assert.deepEqual(result, { disposables: [], contributions: 0 })
})

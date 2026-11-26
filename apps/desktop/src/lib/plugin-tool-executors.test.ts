import assert from 'node:assert/strict'
import test from 'node:test'
import { buildPluginToolExecutors, pluginToolModelName } from './plugin-tool-executors.ts'
import type { CatalogPlugin } from '@glossa/core'
import type { ManifestTool, PluginManifest } from '@glossa/plugin-api'

const lookup: ManifestTool = {
  id: 'hello.lookup',
  displayName: '查词',
  description: '查一个词',
  module: 'reader',
  scope: 'book',
  cost: 'instant',
  sideEffects: 'none',
  exposure: 'assistant',
  inputSchema: { type: 'object', properties: { word: { type: 'string' } } },
  whenToUse: ['用户问词义'],
}

const writeMemo: ManifestTool = {
  id: 'hello.saveMemo',
  displayName: '记笔记',
  description: '保存一条笔记',
  cost: 'slow',
  sideEffects: 'write',
  exposure: 'assistant',
  whenToUse: ['用户要记录'],
}

const plugin = (
  id: string,
  tools: ManifestTool[],
  extra: Partial<PluginManifest> = {},
  active = true,
): CatalogPlugin => ({
  id,
  name: id,
  version: '1.0.0',
  origin: 'user',
  active,
  manifest: {
    id,
    name: id,
    type: 'capability',
    version: '1.0.0',
    apiVersion: 1,
    engines: { glossa: '>=0.1 <1' },
    license: 'MIT',
    execution: 'iframe',
    entry: 'dist/index.js',
    ui: { entry: 'dist/frame.html' },
    ...extra,
    contributes: { tools },
    permissions: { required: ['data:read:content'] },
  } as PluginManifest,
})

const never = async (): Promise<unknown> => {
  throw new Error('不应调用')
}

test('只注册已启用 iframe 插件的 assistant 能力', () => {
  const manual = { ...lookup, id: 'hello.manual', exposure: 'manual' as const }
  const provided = {
    ...lookup,
    id: 'hello.provided',
    provider: { slot: 'action.ask' as const, id: 'x' },
  }
  const dataPlugin = plugin('hello.data', [lookup], { execution: 'data' })
  const set = buildPluginToolExecutors({
    plugins: [
      plugin('hello.frame', [lookup, manual, provided, writeMemo]),
      plugin('hello.off', [lookup], {}, false),
      dataPlugin,
    ],
    call: never,
  })
  assert.deepEqual(set.declaredIds, ['hello.lookup', 'hello.saveMemo'])
  assert.deepEqual(
    set.executors.map((tool) => tool.name),
    ['hello_lookup_260534', 'hello_saveMemo_312241'],
  )
})

test('provider 声明的能力在宿主接入适配层后按槽位执行', async () => {
  const provided: ManifestTool = {
    ...lookup,
    id: 'hello.dictionary',
    provider: { slot: 'action.lookup', id: 'hello.dictionary' },
  }
  const calls: Array<{ slot: string; providerId: string; input: unknown }> = []
  const set = buildPluginToolExecutors({
    plugins: [plugin('hello.frame', [provided])],
    call: never,
    providerTools: {
      supports: (slot) => slot === 'action.lookup',
      call: async (call) => {
        calls.push({ slot: call.slot, providerId: call.providerId, input: call.input })
        return { ok: true }
      },
    },
  })
  assert.deepEqual(set.declaredIds, ['hello.dictionary'])
  const result = await set.executors[0].execute(
    { term: '熵' },
    { signal: new AbortController().signal },
  )
  assert.deepEqual(result, { ok: true })
  assert.deepEqual(calls, [
    { slot: 'action.lookup', providerId: 'hello.dictionary', input: { term: '熵' } },
  ])

  const unsupported = buildPluginToolExecutors({
    plugins: [plugin('hello.frame', [provided])],
    call: never,
    providerTools: { supports: () => false, call: never },
  })
  assert.deepEqual(unsupported.declaredIds, [])

  const disabled = buildPluginToolExecutors({
    plugins: [plugin('hello.frame', [provided])],
    call: never,
    providerTools: {
      supports: () => true,
      available: () => false,
      call: never,
    },
  })
  assert.deepEqual(disabled.declaredIds, [])
})

test('写入能力在没有审批入口时不注册', () => {
  const set = buildPluginToolExecutors({
    plugins: [plugin('hello.frame', [lookup, writeMemo])],
    call: never,
    allowWrite: false,
  })
  assert.deepEqual(set.declaredIds, ['hello.lookup'])
})

test('权限、超时与入参 Schema 来自能力声明', () => {
  const set = buildPluginToolExecutors({
    plugins: [plugin('hello.frame', [lookup, writeMemo])],
    call: never,
  })
  const [read, write] = set.executors
  assert.equal(read.permission, 'read')
  assert.equal(read.timeoutMs, 10_000)
  assert.deepEqual(read.parameters, lookup.inputSchema)
  assert.equal(write.permission, 'write')
  assert.equal(write.timeoutMs, 120_000)
  assert.equal(write.parameters, undefined)
})

test('模型函数名合法且避开内置工具重名', () => {
  assert.equal(pluginToolModelName('lookup'), 'lookup')
  assert.equal(pluginToolModelName('hello.lookup'), 'hello_lookup_260534')
  assert.equal(pluginToolModelName('hello.lookup'), pluginToolModelName('hello.lookup'))
  assert.notEqual(pluginToolModelName('a.b'), pluginToolModelName('a_b'))

  const set = buildPluginToolExecutors({
    plugins: [plugin('hello.frame', [lookup])],
    call: never,
    reservedNames: ['hello_lookup_260534'],
  })
  assert.equal(set.executors[0].name, 'hello_lookup_260534_2')
})

test('同一声明 id 只归第一个插件，执行时透传入参与超时', async () => {
  const calls: Array<{ pluginId: string; toolId: string; input: unknown; timeoutMs: number }> = []
  const set = buildPluginToolExecutors({
    plugins: [plugin('hello.b', [lookup]), plugin('hello.a', [lookup])],
    call: async ({ pluginId, toolId, input, timeoutMs }) => {
      calls.push({ pluginId, toolId, input, timeoutMs })
      return { echoed: input }
    },
  })
  assert.deepEqual(set.declaredIds, ['hello.lookup'])
  const result = await set.executors[0].execute(
    { word: '熵' },
    { signal: new AbortController().signal },
  )
  assert.deepEqual(result, { echoed: { word: '熵' } })
  assert.deepEqual(calls, [
    { pluginId: 'hello.a', toolId: 'hello.lookup', input: { word: '熵' }, timeoutMs: 10_000 },
  ])
})

test('调用失败向上抛错，已取消则不发起调用', async () => {
  let count = 0
  const set = buildPluginToolExecutors({
    plugins: [plugin('hello.frame', [lookup])],
    call: async () => {
      count += 1
      throw new Error('插件拒绝执行')
    },
  })
  await assert.rejects(
    set.executors[0].execute({}, { signal: new AbortController().signal }),
    /插件拒绝执行/,
  )
  assert.equal(count, 1)

  const controller = new AbortController()
  controller.abort()
  await assert.rejects(set.executors[0].execute({}, { signal: controller.signal }), {
    name: 'AbortError',
  })
  assert.equal(count, 1)
})

import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'
import type { PluginManifest } from '@glossa/plugin-api'

// 宿主模块带 Tauri 数据层依赖，Node 无法直接加载；这里用 esbuild 打包真实宿主代码，
// 只把数据与存储入口替换成桩，验证握手、能力清单与事件订阅的接线。
const STUBS: Record<string, string> = {
  language: `
    export const currentUiLocale = () => 'zh-Hans'
    export const currentFormattingLocale = () => 'zh-CN'
    export const subscribeUiLocale = () => () => {}
    export const directionForLanguageTag = () => 'ltr'
  `,
  'plugin-provider-adapters': 'export const providerMethodsFor = () => undefined',
  'plugin-diagnostics': 'export const recordPluginDiagnostic = () => {}',
  'plugin-install': `
    export const pluginStorageGet = async () => null
    export const pluginStorageSet = async () => {}
    export const pluginStorageRemove = async () => {}
    export const pluginStoreBatch = async () => ({})
    export const pluginStoreExec = async () => ({})
    export const pluginStoreInfo = async () => ({})
    export const pluginStoreQuery = async () => []
  `,
  api: `
    export const listBooks = async () => [
      { id: 'book-1', title: '测试书', author: '作者', format: 'epub' },
    ]
    export const listAnnotations = async () => []
    export const listWikiPages = async () => []
    export const getWikiPage = async () => null
    export const listEntities = async () => []
    export const readWikiFile = async () => ''
    export const chunksByIds = async (ids) =>
      ids.flatMap((id) =>
        id === 'chunk-1'
          ? [{ chunkId: 'chunk-1', bookId: 'book-1', chapterId: 'ch-1', chapterIndex: 0, charStart: 0, charEnd: 2, cfi: null, text: '正文' }]
          : [],
      )
    export const searchChunksFts = async () => [
      { chunkId: 'chunk-1', chapterId: 'ch-1', chapterIndex: 0, charStart: 0, charEnd: 2, cfi: null, score: 1.5, snippet: '正文' },
    ]
  `,
  'knowledge-api': 'export const listConceptNotes = async () => []',
  'learning-api': `
    export const listMastery = async () => []
    export const listReviewQueue = async () => []
  `,
  'learning-records': `
    export const registerPluginDatasets = async () => {}
    export const upsertLearningRecord = async (record) => record
    export const listLearningRecords = async () => []
    export const getLearningRecord = async () => null
    export const deleteLearningRecord = async () => true
    export const exportLearningRecords = async () => ({})
  `,
  artifacts: `
    export const proposeArtifact = async (input) => ({ ...input, id: 'prop-1', status: 'draft' })
    export const getArtifactProposal = async () => null
    export const requestArtifactCommit = async () => ({})
  `,
}

const stubPlugin = () => ({
  name: 'stub-data-layer',
  setup(buildApi: any) {
    buildApi.onResolve(
      {
        filter:
          /^\.\/(language|plugin-provider-adapters|plugin-diagnostics|plugin-install|api|knowledge-api|learning-api|learning-records|artifacts)(\.ts)?$/,
      },
      (args: { path: string; importer: string }) => {
        const key = args.path.replace(/^\.\//, '').replace(/\.ts$/, '')
        if (!STUBS[key]) return undefined
        // 只替桌面端 lib 内的数据与存储入口；packages/core 有同名模块，必须走真实实现。
        if (!args.importer.includes('/apps/desktop/src/lib/')) return undefined
        return { path: key, namespace: 'stub' }
      },
    )
    buildApi.onLoad({ filter: /.*/, namespace: 'stub' }, (args: { path: string }) => ({
      contents: STUBS[args.path],
      loader: 'ts',
    }))
  },
})

const ALL_PERMISSIONS = [
  'data:read:library',
  'data:read:annotations',
  'data:read:content',
  'data:read:notes',
  'data:read:wiki',
  'data:read:entities',
  'data:read:mastery',
  'data:read:review',
  'data:read:artifacts',
  'data:write:artifacts',
  'events:subscribe',
  'ai:complete',
]

const manifest = {
  id: 'com.example.host-test',
  permissions: { required: ALL_PERMISSIONS },
  provides: [],
  contributes: {},
} as unknown as PluginManifest

const outputDir = await mkdtemp(join(tmpdir(), 'glossa-frame-host-'))
const outputFile = join(outputDir, 'bundle.mjs')
const result = await build({
  stdin: {
    contents: `
      export * from './plugin-frame.ts'
      export { events } from '@glossa/core'
    `,
    resolveDir: new URL('.', import.meta.url).pathname,
    loader: 'ts',
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  plugins: [stubPlugin()],
})
await writeFile(outputFile, result.outputFiles[0].contents)
const hostModule = (await import(pathToFileURL(outputFile).href)) as any
await rm(outputDir, { recursive: true, force: true })

type Posted = Record<string, any>

const setupWindow = () => {
  const listeners = new Set<(event: any) => void>()
  const target = {
    postMessage: (message: Posted) => posted.push(message),
  }
  const posted: Posted[] = []
  ;(globalThis as any).window = {
    addEventListener: (type: string, handler: (event: any) => void) => {
      if (type === 'message') listeners.add(handler)
    },
    removeEventListener: (type: string, handler: (event: any) => void) => {
      if (type === 'message') listeners.delete(handler)
    },
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
  }
  ;(globalThis as any).document = { documentElement: {} }
  const deliver = (data: Posted) => {
    for (const handler of listeners) handler({ source: target, data })
  }
  return { posted, deliver, target, listenerCount: () => listeners.size }
}

test('宿主持握手、能力清单、事件订阅与销毁释放', async () => {
  const env = setupWindow()
  const frame = {
    contentWindow: env.target,
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  const host = hostModule.createFrameHost({
    frame,
    pluginId: 'com.example.host-test',
    manifest,
    onResize: () => {},
    onFatal: () => {},
  })

  env.deliver({ channel: 'glossa.frame/v1', type: 'ready', features: [] })
  const init = env.posted.find((message) => message.type === 'init')
  assert.ok(init, '缺少 init 消息')
  assert.deepEqual([...init.capabilities].sort(), [
    'ai.generate',
    'annotations.list',
    'artifacts.proposal',
    'artifacts.propose',
    'artifacts.submit',
    'context.get',
    'context.sources',
    'entities.list',
    'library.list',
    'mastery.list',
    'notes.list',
    'retrieval.search',
    'review.list',
    'sources.read',
    'wiki.get',
    'wiki.list',
  ])
  assert.equal(init.context.scopeKind, 'library')
  assert.equal(typeof init.context.contextId, 'string')
  assert.ok(init.context.contextId.length > 0)
  assert.deepEqual([...init.context.capabilities].sort(), [...init.capabilities].sort())
  assert.equal(typeof init.context.expiresAt, 'number')
  assert.ok(init.context.expiresAt > Date.now())
  assert.deepEqual(init.features, ['chunk', 'i18n.v1'])
  assert.equal(init.localization, undefined)

  const request = (id: string, method: string, params: unknown) =>
    env.deliver({
      channel: 'glossa.frame/v1',
      type: 'request',
      nonce: init.nonce,
      id,
      method,
      params,
    })

  request('req-list', 'events.subscribe', { topics: ['reading.opened', 'annotation.created'] })
  const subscribed = env.posted.find(
    (message) => message.type === 'response' && message.id === 'req-list',
  )
  assert.deepEqual(subscribed, {
    channel: 'glossa.frame/v1',
    type: 'response',
    nonce: init.nonce,
    id: 'req-list',
    ok: true,
    result: { topics: ['reading.opened', 'annotation.created'] },
  })

  request('req-notes', 'capability.call', {
    id: 'cap-1',
    cap: 'notes.list',
    target: 'book-1',
    payload: {},
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  const notes = env.posted.find(
    (message) => message.type === 'response' && message.id === 'req-notes',
  )
  assert.ok(notes)
  assert.equal(notes.ok, true)
  assert.deepEqual(notes.result, [])

  request('req-sources', 'capability.call', {
    id: 'cap-2',
    cap: 'sources.read',
    target: 'book-1',
    payload: { chunkIds: ['chunk-1', 'chunk-2'] },
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  const sources = env.posted.find(
    (message) => message.type === 'response' && message.id === 'req-sources',
  )
  assert.ok(sources)
  assert.equal(sources.ok, true)
  assert.equal(sources.result.status, 'partial')
  assert.deepEqual(sources.result.dropped, { unverified: 1, outOfScope: 0 })
  assert.equal(sources.result.chunks.length, 1)
  assert.equal(sources.result.chunks[0].chunkId, 'chunk-1')

  // 测试环境没有装配 AI 服务：请求应走完能力管线后按 INTERNAL 拒绝，而不是卡在 30 秒默认计时。
  request('req-ai', 'capability.call', {
    id: 'cap-3',
    cap: 'ai.generate',
    payload: { messages: [{ role: 'user', content: '你好' }] },
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  const ai = env.posted.find((message) => message.type === 'response' && message.id === 'req-ai')
  assert.ok(ai)
  assert.equal(ai.ok, false)
  assert.equal(ai.error.code, 'INTERNAL')
  assert.match(ai.error.message, /AI 服务尚未就绪/)

  const before = env.posted.length
  hostModule.events.emit('reading.opened', { at: 'chapter-1' }, { bookId: 'book-1', at: 42 })
  const event = env.posted[before]
  assert.deepEqual(event, {
    channel: 'glossa.frame/v1',
    type: 'event',
    event: 'reading.opened',
    nonce: init.nonce,
    payload: { at: 'chapter-1' },
    bookId: 'book-1',
    at: 42,
  })

  const afterEvent = env.posted.length
  host.dispose()
  hostModule.events.emit('reading.opened', { at: 'chapter-2' }, { bookId: 'book-1' })
  assert.equal(env.posted.length, afterEvent, '销毁后仍收到事件')
  assert.equal(env.listenerCount(), 0, '销毁后仍有消息监听')
})

test('工作台挂载把书籍写入 init 上下文并作为能力调用缺省 target', async () => {
  const env = setupWindow()
  const frame = {
    contentWindow: env.target,
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  const host = hostModule.createFrameHost({
    frame,
    pluginId: 'com.example.host-test',
    manifest,
    onResize: () => {},
    onFatal: () => {},
    scope: { kind: 'book', target: ' book-1 ' },
  })
  env.deliver({ channel: 'glossa.frame/v1', type: 'ready', features: [] })
  const init = env.posted.find((message) => message.type === 'init')
  assert.ok(init, '缺少 init 消息')
  assert.equal(init.context.scopeKind, 'book')

  env.deliver({
    channel: 'glossa.frame/v1',
    type: 'request',
    nonce: init.nonce,
    id: 'req-scoped',
    method: 'capability.call',
    params: { id: 'cap-scoped', cap: 'notes.list', payload: {} },
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  const scoped = env.posted.find(
    (message) => message.type === 'response' && message.id === 'req-scoped',
  )
  assert.ok(scoped)
  assert.equal(scoped.ok, true)
  assert.deepEqual(scoped.result, [])
  host.dispose()
})

test('慢能力单独放宽宿主计时，其余请求保持默认', () => {
  assert.equal(
    hostModule.capabilityRequestTimeoutMs('capability.call', { cap: 'wiki.list' }),
    30_000,
  )
  assert.equal(
    hostModule.capabilityRequestTimeoutMs('capability.call', { cap: 'ai.generate' }),
    180_000,
  )
  assert.equal(hostModule.capabilityRequestTimeoutMs('log', {}), 30_000)
})

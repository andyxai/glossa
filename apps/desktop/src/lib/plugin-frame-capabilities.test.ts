import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CapabilityExecutionContext } from '@glossa/core'
import type { PluginManifest } from '@glossa/plugin-api'
import type { ConceptNote } from './knowledge-api.ts'
import type { MasteryListRow, ReviewItemRow } from './learning-api.ts'
import { createFrameCapabilities, type FrameCapabilityDeps } from './plugin-frame-capabilities.ts'
import { registerFrameAiService } from './plugin-ai-service.ts'
import type { Annotation, Book, ChunkRecord, EntitySummary, WikiPage } from './types.ts'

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
  'ai:complete',
]

const manifest = (permissions: string[] = ALL_PERMISSIONS): PluginManifest =>
  ({ permissions: { required: permissions } }) as PluginManifest

const context: Omit<CapabilityExecutionContext, 'target' | 'requestId'> = {
  pluginId: 'com.example.test',
  bookId: null,
  signal: new AbortController().signal,
}

let seq = 0
const request = (cap: string, target?: string, payload?: unknown) => ({
  v: 1 as const,
  id: `req-${++seq}`,
  cap,
  ...(target === undefined ? {} : { target }),
  ...(payload === undefined ? {} : { payload }),
})

type Call = { fn: string; args: unknown[] }

const book: Book = {
  id: 'book-1',
  title: '测试书',
  author: '作者',
  language: 'zh',
  format: 'epub',
  hasCover: false,
  createdAt: 1,
  lastOpenedAt: null,
  fraction: 0,
  cfi: null,
  projectId: null,
}

const annotation = (quote: string): Annotation => ({
  id: 'annotation-1',
  bookId: 'book-1',
  cfi: 'cfi-1',
  section: 0,
  fraction: 0.1,
  chapter: '第一章',
  quote,
  quotePrefix: null,
  quoteSuffix: null,
  kind: 'highlight',
  style: 'highlight',
  color: 'yellow',
  note: '备注',
  anchor: null,
  anchorKind: null,
  createdAt: 1,
  updatedAt: 2,
})

const wikiPage = (path: string, overrides: Record<string, unknown> = {}): WikiPage => ({
  id: `wiki-${path}`,
  bookId: 'book-1',
  path,
  title: path,
  sourceCfis: [],
  version: 1,
  anchorsHash: null,
  compiledAt: null,
  stale: false,
  updatedAt: 1,
  fileSyncedAt: null,
  ...overrides,
})

const note: ConceptNote = {
  entityId: 'entity-1',
  bookId: 'book-1',
  definition: '定义',
  example: '例子',
  updatedAt: 1,
}

const entity: EntitySummary = { id: 'entity-1', canonicalName: '概念', type: 'concept' }

const masteryRow: MasteryListRow = {
  entityId: 'entity-1',
  name: '概念',
  entityType: 'concept',
  bookId: 'book-1',
  value: 0.5,
  confidence: 0.8,
  state: 'learning',
  evidenceCount: 3,
  lastEvidenceAt: 10,
  lowConfidence: false,
}

const reviewRow: ReviewItemRow = {
  id: 'review-1',
  entityId: 'entity-1',
  name: '概念',
  bookId: 'book-1',
  state: 'review',
  dueAt: 100,
  intervalDays: 1,
  reps: 2,
  lapses: 0,
  paused: false,
  fsrsJson: '{}',
  mastery: 0.5,
  masteryState: 'learning',
  confidence: 0.8,
}

const fakeDeps = (options: { wikiPage?: WikiPage | null } = {}) => {
  const calls: Call[] = []
  const write = <T>(fn: string, args: unknown[], value: T): Promise<T> => {
    calls.push({ fn, args })
    return Promise.resolve(value)
  }
  const page = options.wikiPage === undefined ? wikiPage('wiki/a.md') : options.wikiPage
  const records: Record<string, ChunkRecord> = {
    'chunk-1': {
      chunkId: 'chunk-1',
      bookId: 'book-1',
      chapterId: 'chapter-1',
      chapterIndex: 0,
      charStart: 0,
      charEnd: 12,
      cfi: 'cfi-1',
      text: 'z'.repeat(5000),
    },
    'chunk-2': {
      chunkId: 'chunk-2',
      bookId: 'book-2',
      chapterId: null,
      chapterIndex: null,
      charStart: 0,
      charEnd: 3,
      cfi: null,
      text: '别书',
    },
  }
  const deps: FrameCapabilityDeps = {
    listBooks: () => write('listBooks', [], [book]),
    listAnnotations: (bookId) => write('listAnnotations', [bookId], [annotation('引文')]),
    listWikiPages: (bookId) => write('listWikiPages', [bookId], [wikiPage('wiki/a.md')]),
    getWikiPage: (bookId, path) => write('getWikiPage', [bookId, path], page),
    listEntities: (bookId) => write('listEntities', [bookId], [entity]),
    listConceptNotes: (bookId) => write('listConceptNotes', [bookId], [note]),
    chunksByIds: (ids) =>
      write(
        'chunksByIds',
        [ids],
        ids.flatMap((id) => (records[id] ? [records[id]] : [])),
      ),
    searchChunksFts: (bookId, query, limit) =>
      write(
        'searchChunksFts',
        [bookId, query, limit],
        [
          {
            chunkId: 'chunk-1',
            chapterId: 'chapter-1',
            chapterIndex: 0,
            charStart: 0,
            charEnd: 12,
            cfi: 'cfi-1',
            score: 1.5,
            snippet: '片段',
          },
          {
            chunkId: 'chunk-1',
            chapterId: 'chapter-1',
            chapterIndex: 0,
            charStart: 0,
            charEnd: 12,
            cfi: 'cfi-1',
            score: 1.2,
            snippet: '重复',
          },
          {
            chunkId: 'chunk-2',
            chapterId: null,
            chapterIndex: null,
            charStart: 0,
            charEnd: 3,
            cfi: null,
            score: 1,
            snippet: '别书',
          },
          {
            chunkId: 'chunk-missing',
            chapterId: null,
            chapterIndex: null,
            charStart: 0,
            charEnd: 1,
            cfi: null,
            score: 0.8,
            snippet: '缺失',
          },
        ],
      ),
    listMastery: (input) => write('listMastery', [input], [masteryRow]),
    listReviewQueue: (bookId, input) => write('listReviewQueue', [bookId, input], [reviewRow]),
    generateAi: (input, ctx) =>
      write('generateAi', [input, { pluginId: ctx.pluginId }], {
        text: '由宿主生成',
        model: 'fake-model',
      }),
    listRecords: (input) => write('listRecords', [input], []),
    getRecord: (pluginId, datasetId, id) => write('getRecord', [pluginId, datasetId, id], null),
    upsertRecord: (record) =>
      write('upsertRecord', [record], { ...record, createdAt: 1, updatedAt: 2 }),
    deleteRecord: (pluginId, datasetId, id) =>
      write('deleteRecord', [pluginId, datasetId, id], true),
    proposeArtifact: (input) =>
      write('proposeArtifact', [input], {
        id: 'prop-1',
        pluginId: input.pluginId,
        pluginVersion: input.pluginVersion,
        kind: input.kind,
        title: input.title,
        ownerKind: input.owner.kind,
        ownerId: input.owner.id ?? null,
        contentSchemaId: input.contentSchema.id,
        contentSchemaVersion: input.contentSchema.version,
        content: input.content,
        fallbackMediaType: input.fallbackMediaType,
        fallback: input.fallback,
        evidenceRefs: input.evidenceRefs ?? [],
        skillRef: input.skillRef ?? null,
        runId: input.runId ?? null,
        inputHash: 'a'.repeat(64),
        revision: '1',
        status: 'draft' as const,
        artifactId: null,
        createdAt: 1,
        updatedAt: 2,
      }),
    getArtifactProposal: (pluginId, id) =>
      write(
        'getArtifactProposal',
        [pluginId, id],
        id === 'prop-1'
          ? {
              id,
              pluginId,
              pluginVersion: '2.3.4',
              kind: 'example.compare-table',
              title: '对照表',
              ownerKind: 'book' as const,
              ownerId: 'book-1',
              contentSchemaId: 'example.compare-table',
              contentSchemaVersion: 1,
              content: {},
              fallbackMediaType: 'text/markdown' as const,
              fallback: '# 对照',
              evidenceRefs: ['chunk-1'],
              skillRef: null,
              runId: null,
              inputHash: 'a'.repeat(64),
              revision: '1',
              status: 'committed' as const,
              artifactId: 'art-1',
              createdAt: 1,
              updatedAt: 2,
            }
          : null,
      ),
    requestArtifactCommit: async (pluginId, id, revision) => {
      calls.push({ fn: 'requestArtifactCommit', args: [pluginId, id, revision] })
      if (revision !== '1') throw new Error('产物草稿版本已变化，请重新读取')
      return {
        id,
        pluginId,
        pluginVersion: '2.3.4',
        kind: 'example.compare-table',
        title: '对照表',
        ownerKind: 'book' as const,
        ownerId: 'book-1',
        contentSchemaId: 'example.compare-table',
        contentSchemaVersion: 1,
        content: {},
        fallbackMediaType: 'text/markdown' as const,
        fallback: '# 对照',
        evidenceRefs: ['chunk-1'],
        skillRef: null,
        runId: null,
        inputHash: 'a'.repeat(64),
        revision: '1',
        status: 'commit_requested' as const,
        artifactId: null,
        createdAt: 1,
        updatedAt: 3,
      }
    },
  }
  return { deps, calls }
}

test('未授予权限时 broker 直接拒绝且不触碰依赖', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(manifest([]), deps)
  const result = await broker.execute(request('notes.list', 'book-1', {}), context)
  assert.equal(result.ok, false)
  assert.equal(!result.ok && result.error.code, 'PERMISSION_DENIED')
  assert.equal(calls.length, 0)
})

test('缺少 target 时返回 INVALID_INPUT', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(manifest(), deps)
  for (const cap of ['annotations.list', 'notes.list', 'wiki.list', 'entities.list']) {
    const result = await broker.execute(request(cap, undefined, {}), context)
    assert.equal(result.ok, false, cap)
    assert.equal(!result.ok && result.error.code, 'INVALID_INPUT', cap)
  }
  const wikiGet = await broker.execute(
    request('wiki.get', undefined, { path: 'wiki/a.md' }),
    context,
  )
  assert.equal(!wikiGet.ok && wikiGet.error.code, 'INVALID_INPUT')
  assert.equal(calls.length, 0)
})

test('library.list 与 annotations.list 保持原有返回值并收敛字段', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(manifest(), deps)
  const library = await broker.execute(request('library.list'), context)
  assert.equal(library.ok, true)
  assert.deepEqual(library.ok && library.data, [
    { id: 'book-1', title: '测试书', author: '作者', format: 'epub' },
  ])

  const annotations = await broker.execute(request('annotations.list', 'book-1', {}), context)
  assert.equal(annotations.ok, true)
  const rows = (annotations.ok ? annotations.data : []) as Array<Record<string, unknown>>
  assert.equal(rows[0].quote, '引文')
  assert.equal(rows[0].bookId, 'book-1')
  assert.deepEqual(
    calls.map((call) => call.fn),
    ['listBooks', 'listAnnotations'],
  )
  assert.deepEqual(calls[1].args, ['book-1'])
})

test('notes.list 按 target 调用概念笔记并截断正文', async () => {
  const { deps, calls } = fakeDeps()
  deps.listConceptNotes = (bookId) => {
    calls.push({ fn: 'listConceptNotes', args: [bookId] })
    return Promise.resolve([
      { entityId: 'entity-1', bookId, definition: 'x'.repeat(2500), example: null, updatedAt: 1 },
    ])
  }
  const broker = createFrameCapabilities(manifest(), deps)
  const result = await broker.execute(request('notes.list', 'book-1', { limit: 10 }), context)
  assert.equal(result.ok, true)
  const rows = (result.ok ? result.data : []) as Array<Record<string, unknown>>
  assert.equal((rows[0].definition as string).length, 2000)
  assert.equal(rows[0].example, null)
  assert.equal(rows[0].truncated, true)
  assert.deepEqual(calls, [{ fn: 'listConceptNotes', args: ['book-1'] }])
})

test('wiki.list 只返回页面元数据', async () => {
  const { deps, calls } = fakeDeps({
    wikiPage: wikiPage('wiki/a.md', { content: '正文'.repeat(100) }),
  })
  const broker = createFrameCapabilities(manifest(), deps)
  const result = await broker.execute(request('wiki.list', 'book-1', { limit: 5 }), context)
  assert.equal(result.ok, true)
  const rows = (result.ok ? result.data : []) as Array<Record<string, unknown>>
  assert.equal(rows[0].path, 'wiki/a.md')
  assert.equal('content' in rows[0], false)
  assert.deepEqual(calls, [{ fn: 'listWikiPages', args: ['book-1'] }])
})

test('wiki.get 找不到页面返回 data:null', async () => {
  const { deps, calls } = fakeDeps({ wikiPage: null })
  const broker = createFrameCapabilities(manifest(), deps)
  const result = await broker.execute(
    request('wiki.get', 'book-1', { path: 'wiki/missing.md' }),
    context,
  )
  assert.deepEqual(result, { ok: true, data: null })
  assert.deepEqual(calls, [{ fn: 'getWikiPage', args: ['book-1', 'wiki/missing.md'] }])
})

test('wiki.get 正文按 8000 字符截断并带 truncated 标记', async () => {
  const page = wikiPage('wiki/big.md', { content: 'y'.repeat(9000) })
  const { deps, calls } = fakeDeps({ wikiPage: page })
  const broker = createFrameCapabilities(manifest(), deps)
  const result = await broker.execute(
    request('wiki.get', 'book-1', { path: 'wiki/big.md' }),
    context,
  )
  assert.equal(result.ok, true)
  const data = (result.ok ? result.data : null) as Record<string, unknown>
  assert.equal((data.content as string).length, 8000)
  assert.equal(data.truncated, true)
  assert.equal(data.path, 'wiki/big.md')
  assert.deepEqual(calls, [{ fn: 'getWikiPage', args: ['book-1', 'wiki/big.md'] }])
})

test('entities.list 返回收敛后的实体字段', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(manifest(), deps)
  const result = await broker.execute(request('entities.list', 'book-1', { offset: 0 }), context)
  assert.equal(result.ok, true)
  assert.deepEqual(result.ok && result.data, [{ id: 'entity-1', name: '概念', type: 'concept' }])
  assert.deepEqual(calls, [{ fn: 'listEntities', args: ['book-1'] }])
})

test('mastery.list 允许跨书查询并透传 states/limit/offset', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(manifest(), deps)
  const result = await broker.execute(
    request('mastery.list', undefined, { states: ['weak'], limit: 10, offset: 5 }),
    context,
  )
  assert.equal(result.ok, true)
  const rows = (result.ok ? result.data : []) as Array<Record<string, unknown>>
  assert.equal(rows[0].state, 'learning')
  assert.equal(rows[0].name, '概念')
  assert.deepEqual(calls, [
    { fn: 'listMastery', args: [{ bookId: null, states: ['weak'], limit: 10, offset: 5 }] },
  ])
})

test('review.list 透传 includeFuture/limit，缺省不带 target 时按跨书查询', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(manifest(), deps)
  const scoped = await broker.execute(
    request('review.list', 'book-1', { includeFuture: true, limit: 5 }),
    context,
  )
  assert.equal(scoped.ok, true)
  const crossBook = await broker.execute(request('review.list', undefined, {}), context)
  assert.equal(crossBook.ok, true)
  const rows = (scoped.ok ? scoped.data : []) as Array<Record<string, unknown>>
  assert.equal(rows[0].id, 'review-1')
  assert.equal('fsrsJson' in rows[0], false)
  assert.deepEqual(calls, [
    { fn: 'listReviewQueue', args: ['book-1', { includeFuture: true, limit: 5 }] },
    { fn: 'listReviewQueue', args: [null, { includeFuture: false, limit: 50 }] },
  ])
})

test('limit 越界被 schema 拒绝且不调用依赖', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(manifest(), deps)
  for (const cap of ['notes.list', 'wiki.list', 'entities.list', 'mastery.list']) {
    const result = await broker.execute(
      request(cap, cap === 'mastery.list' ? undefined : 'book-1', { limit: 201 }),
      context,
    )
    assert.equal(result.ok, false, cap)
    assert.equal(!result.ok && result.error.code, 'INVALID_INPUT', cap)
  }
  const zero = await broker.execute(request('review.list', 'book-1', { limit: 0 }), context)
  assert.equal(!zero.ok && zero.error.code, 'INVALID_INPUT')
  assert.equal(calls.length, 0)
})

test('sources.read 只放行宿主回读且同书的片段', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(manifest(), deps)
  const result = await broker.execute(
    request('sources.read', 'book-1', {
      chunkIds: ['chunk-1', 'chunk-2', 'chunk-missing'],
    }),
    context,
  )
  assert.equal(result.ok, true)
  const data = (result.ok ? result.data : null) as Record<string, unknown>
  assert.equal(data.status, 'partial')
  assert.deepEqual(data.dropped, { unverified: 1, outOfScope: 1 })
  const chunks = data.chunks as Array<Record<string, unknown>>
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0].chunkId, 'chunk-1')
  assert.equal(chunks[0].bookId, 'book-1')
  assert.equal((chunks[0].text as string).length, 4000)
  assert.equal(chunks[0].truncated, true)
  assert.deepEqual(calls, [{ fn: 'chunksByIds', args: [['chunk-1', 'chunk-2', 'chunk-missing']] }])
})

test('sources.read 缺 target、空列表或被硬塞未声明字段都拒绝', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(manifest(), deps)
  const noTarget = await broker.execute(
    request('sources.read', undefined, { chunkIds: ['chunk-1'] }),
    context,
  )
  assert.equal(!noTarget.ok && noTarget.error.code, 'INVALID_INPUT')
  const empty = await broker.execute(request('sources.read', 'book-1', { chunkIds: [] }), context)
  assert.equal(!empty.ok && empty.error.code, 'INVALID_INPUT')
  const extra = await broker.execute(
    request('sources.read', 'book-1', { chunkIds: ['chunk-1'], path: '/etc/passwd' }),
    context,
  )
  assert.equal(!extra.ok && extra.error.code, 'INVALID_INPUT')
  assert.equal(calls.length, 0)
})

test('sources.read 未授予 data:read:content 时拒绝', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(manifest(['data:read:library']), deps)
  const result = await broker.execute(
    request('sources.read', 'book-1', { chunkIds: ['chunk-1'] }),
    context,
  )
  assert.equal(!result.ok && result.error.code, 'PERMISSION_DENIED')
  assert.equal(calls.length, 0)
})

test('retrieval.search 回读核验、按 chunk 去重并统计丢弃', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(manifest(), deps)
  const result = await broker.execute(
    request('retrieval.search', 'book-1', { query: '概念', limit: 5 }),
    context,
  )
  assert.equal(result.ok, true)
  const data = (result.ok ? result.data : null) as Record<string, unknown>
  assert.equal(data.status, 'partial')
  assert.equal(data.mode, 'keyword')
  assert.deepEqual(data.dropped, { unverified: 1, outOfScope: 1 })
  assert.deepEqual(data.errors, [])
  const hits = data.hits as Array<Record<string, unknown>>
  assert.equal(hits.length, 1)
  assert.equal(hits[0].chunkId, 'chunk-1')
  assert.equal(hits[0].score, 1.5)
  assert.equal((hits[0].text as string).length, 2000)
  assert.equal(hits[0].truncated, true)
  assert.deepEqual(
    calls.map((call) => call.fn),
    ['searchChunksFts', 'chunksByIds'],
  )
  assert.deepEqual(calls[0].args, ['book-1', '概念', 5])
  assert.deepEqual(calls[1].args, [['chunk-1', 'chunk-2', 'chunk-missing']])
})

test('retrieval.search 检索失败按不可用降级而不是抛错', async () => {
  const { deps } = fakeDeps()
  deps.searchChunksFts = () => Promise.reject(new Error('index down'))
  const broker = createFrameCapabilities(manifest(), deps)
  const result = await broker.execute(
    request('retrieval.search', 'book-1', { query: '概念' }),
    context,
  )
  assert.equal(result.ok, true)
  const data = (result.ok ? result.data : null) as Record<string, unknown>
  assert.equal(data.status, 'unavailable')
  assert.deepEqual(data.hits, [])
  assert.deepEqual(data.errors, [{ source: 'fts', message: '检索不可用' }])
})

test('retrieval.search 空查询与越界 limit 被拒绝且不调用依赖', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(manifest(), deps)
  const blank = await broker.execute(
    request('retrieval.search', 'book-1', { query: '   ' }),
    context,
  )
  assert.equal(!blank.ok && blank.error.code, 'INVALID_INPUT')
  const tooMany = await broker.execute(
    request('retrieval.search', 'book-1', { query: 'x', limit: 21 }),
    context,
  )
  assert.equal(!tooMany.ok && tooMany.error.code, 'INVALID_INPUT')
  const noTarget = await broker.execute(
    request('retrieval.search', undefined, { query: 'x' }),
    context,
  )
  assert.equal(!noTarget.ok && noTarget.error.code, 'INVALID_INPUT')
  assert.equal(calls.length, 0)
})

test('ai.generate 只把消息与限额交给宿主并带上插件身份', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(manifest(), deps)
  const result = await broker.execute(
    request('ai.generate', undefined, {
      messages: [{ role: 'user', content: '解释勾股定理' }],
      maxOutputTokens: 800,
      json: true,
    }),
    context,
  )
  assert.equal(result.ok, true)
  assert.deepEqual(result.ok && result.data, {
    text: '由宿主生成',
    model: 'fake-model',
    truncated: false,
  })
  assert.deepEqual(calls, [
    {
      fn: 'generateAi',
      args: [
        {
          messages: [{ role: 'user', content: '解释勾股定理' }],
          maxOutputTokens: 800,
          json: true,
        },
        { pluginId: 'com.example.test' },
      ],
    },
  ])
})

test('ai.generate 未授予 ai:complete 时拒绝且不调用宿主', async () => {
  const { deps, calls } = fakeDeps()
  const permissions = ALL_PERMISSIONS.filter((item) => item !== 'ai:complete')
  const broker = createFrameCapabilities(manifest(permissions), deps)
  const result = await broker.execute(
    request('ai.generate', undefined, { messages: [{ role: 'user', content: 'hi' }] }),
    context,
  )
  assert.equal(!result.ok && result.error.code, 'PERMISSION_DENIED')
  assert.equal(calls.length, 0)
})

test('ai.generate 入参越界被 schema 拒绝：输出上限、自选字段、空消息与非法 role', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(manifest(), deps)
  const cases: unknown[] = [
    { messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 4001 },
    { messages: [{ role: 'user', content: 'hi' }], model: 'gpt-4o' },
    { messages: [{ role: 'user', content: 'hi' }], url: 'https://example.com' },
    { messages: [] },
    { messages: [{ role: 'tool', content: 'hi' }] },
    { messages: [{ role: 'user', content: '' }] },
  ]
  for (const payload of cases) {
    const result = await broker.execute(request('ai.generate', undefined, payload), context)
    assert.equal(!result.ok && result.error.code, 'INVALID_INPUT', JSON.stringify(payload))
  }
  assert.equal(calls.length, 0)
})

test('ai.generate 输入总长超过 24000 字符时拒绝', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(manifest(), deps)
  const messages = Array.from({ length: 4 }, () => ({
    role: 'user',
    content: 'x'.repeat(8000),
  }))
  const result = await broker.execute(request('ai.generate', undefined, { messages }), context)
  assert.equal(!result.ok && result.error.code, 'INVALID_INPUT')
  assert.equal(calls.length, 0)
})

test('ai.generate 输出超过 20000 字符时截断并标记', async () => {
  const { deps } = fakeDeps()
  const broker = createFrameCapabilities(manifest(), {
    ...deps,
    generateAi: async () => ({ text: 'y'.repeat(20001), model: 'big-model' }),
  })
  const result = await broker.execute(
    request('ai.generate', undefined, { messages: [{ role: 'user', content: 'hi' }] }),
    context,
  )
  assert.equal(result.ok, true)
  const data = (result.ok ? result.data : {}) as Record<string, unknown>
  assert.equal(data.model, 'big-model')
  assert.equal(data.truncated, true)
  assert.equal(String(data.text).length, 20000)
})

test('宿主未登记 AI 服务时按 INTERNAL 拒绝并给出原因', async () => {
  registerFrameAiService(null)
  const broker = createFrameCapabilities(manifest())
  const result = await broker.execute(
    request('ai.generate', undefined, { messages: [{ role: 'user', content: 'hi' }] }),
    context,
  )
  assert.equal(!result.ok && result.error.code, 'INTERNAL')
  assert.match(!result.ok ? result.error.message : '', /尚未就绪/)
})

test('context.get 返回插件身份、作用域与已授予能力', async () => {
  const { deps } = fakeDeps()
  const broker = createFrameCapabilities(manifest(['data:read:library']), deps)
  const result = await broker.execute(request('context.get'), context)
  assert.equal(result.ok, true)
  const data = (result.ok ? result.data : {}) as Record<string, unknown>
  assert.equal(data.pluginId, 'com.example.test')
  assert.equal(data.scopeKind, 'library')
  assert.deepEqual(data.permissions, ['data:read:library'])
  assert.deepEqual([...((data.capabilities as string[]) ?? [])].sort(), [
    'context.get',
    'context.sources',
    'library.list',
  ])
})

test('context.sources 分页返回脱敏书单且未授权时拒绝', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(manifest(), deps)
  const page = await broker.execute(
    request('context.sources', undefined, { limit: 1, offset: 0 }),
    context,
  )
  assert.equal(page.ok, true)
  assert.deepEqual(page.ok && page.data, [
    { id: 'book-1', title: '测试书', author: '作者', format: 'epub' },
  ])
  const empty = await broker.execute(request('context.sources', undefined, { offset: 5 }), context)
  assert.deepEqual(empty.ok && empty.data, [])

  const denied = await (async () => {
    const brokerDenied = createFrameCapabilities(manifest(['data:read:content']), deps)
    return brokerDenied.execute(request('context.sources'), context)
  })()
  assert.equal(!denied.ok && denied.error.code, 'PERMISSION_DENIED')
  assert.equal(calls.filter((call) => call.fn === 'listBooks').length, 2)
})

const recordsManifest = (extra: string[] = []): PluginManifest =>
  ({
    permissions: {
      required: [
        ...ALL_PERMISSIONS,
        'data:read:learning',
        'data:write:learning',
        'data:delete',
        ...extra,
      ],
    },
    datasets: [
      { id: 'dataset.book', schemaVersion: 3, scope: 'book' },
      { id: 'dataset.global', schemaVersion: 1, scope: 'global' },
    ],
  }) as PluginManifest

test('records.upsert 的 scope/owner/schemaVersion 由宿主按数据集声明决定', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(recordsManifest(), deps)
  const result = await broker.execute(
    request('records.upsert', 'book-7', {
      datasetId: 'dataset.book',
      id: 'rec-1',
      payload: { text: 'hi' },
    }),
    context,
  )
  assert.equal(result.ok, true)
  const call = calls.find((item) => item.fn === 'upsertRecord')
  assert.deepEqual(call?.args[0], {
    id: 'rec-1',
    pluginId: 'com.example.test',
    datasetId: 'dataset.book',
    scope: 'book' as const,
    ownerId: 'book-7',
    schemaVersion: 3,
    payload: { text: 'hi' },
  })
  assert.equal(result.ok && (result.data as Record<string, unknown>).ownerId, 'book-7')
})

test('records：book 数据集缺 target 拒绝，global 数据集不要求 target 且 owner 为空', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(recordsManifest(), deps)
  const missing = await broker.execute(
    request('records.upsert', undefined, {
      datasetId: 'dataset.book',
      payload: { text: 'hi' },
    }),
    context,
  )
  assert.equal(!missing.ok && missing.error.code, 'INVALID_INPUT')
  const global = await broker.execute(
    request('records.upsert', undefined, {
      datasetId: 'dataset.global',
      payload: { text: 'hi' },
    }),
    context,
  )
  assert.equal(global.ok, true)
  const call = calls.find((item) => item.fn === 'upsertRecord')
  const saved = call?.args[0] as Record<string, unknown>
  assert.equal(saved.scope, 'global')
  assert.equal(saved.ownerId, null)
  assert.match(String(saved.id), /^rec-[\w-]+$/)
})

test('records 拒绝未声明数据集、伪造字段与超限 payload', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(recordsManifest(), deps)
  const undeclared = await broker.execute(
    request('records.upsert', 'book-7', { datasetId: 'dataset.other', payload: {} }),
    context,
  )
  assert.equal(!undeclared.ok && undeclared.error.code, 'NOT_FOUND')
  for (const extra of [
    { ownerId: 'book-9' },
    { pluginId: 'com.other.plugin' },
    { scope: 'global' },
    { schemaVersion: 99 },
  ]) {
    const result = await broker.execute(
      request('records.upsert', 'book-7', {
        datasetId: 'dataset.book',
        payload: {},
        ...extra,
      }),
      context,
    )
    assert.equal(!result.ok && result.error.code, 'INVALID_INPUT', JSON.stringify(extra))
  }
  const huge = await broker.execute(
    request('records.upsert', 'book-7', {
      datasetId: 'dataset.book',
      payload: 'x'.repeat(262_144),
    }),
    context,
  )
  assert.equal(!huge.ok && huge.error.code, 'INVALID_INPUT')
  assert.equal(calls.length, 0)
})

test('records.list 按当前书过滤并按 offset/limit 分页', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(recordsManifest(), deps)
  const page = await broker.execute(
    request('records.list', 'book-7', { datasetId: 'dataset.book', limit: 10, offset: 20 }),
    context,
  )
  assert.equal(page.ok, true)
  assert.deepEqual(calls[0], {
    fn: 'listRecords',
    args: [
      {
        pluginId: 'com.example.test',
        datasetId: 'dataset.book',
        scope: 'book',
        ownerId: 'book-7',
        limit: 30,
      },
    ],
  })
  const noTarget = await broker.execute(
    request('records.list', undefined, { datasetId: 'dataset.book' }),
    context,
  )
  assert.equal(!noTarget.ok && noTarget.error.code, 'INVALID_INPUT')
})

test('records.get/delete 把别的书的记录视为不存在', async () => {
  const { deps } = fakeDeps()
  const foreign = {
    id: 'rec-9',
    pluginId: 'com.example.test',
    datasetId: 'dataset.book',
    scope: 'book' as const,
    ownerId: 'book-9',
    schemaVersion: 3,
    payload: {},
    createdAt: 1,
    updatedAt: 2,
  }
  const withRow = {
    ...deps,
    getRecord: async () => foreign,
  }
  const broker = createFrameCapabilities(recordsManifest(), withRow)
  const got = await broker.execute(
    request('records.get', 'book-7', { datasetId: 'dataset.book', id: 'rec-9' }),
    context,
  )
  assert.equal(got.ok, true)
  assert.equal(got.ok && got.data, null)
  const removed = await broker.execute(
    request('records.delete', 'book-7', { datasetId: 'dataset.book', id: 'rec-9' }),
    context,
  )
  assert.deepEqual(removed.ok && removed.data, { deleted: false })
})

test('records 各方法按权限拒绝', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(
    {
      permissions: { required: ['data:read:learning'] },
      datasets: [{ id: 'dataset.book', schemaVersion: 1, scope: 'book' }],
    } as PluginManifest,
    deps,
  )
  const upsert = await broker.execute(
    request('records.upsert', 'book-7', { datasetId: 'dataset.book', payload: {} }),
    context,
  )
  assert.equal(!upsert.ok && upsert.error.code, 'PERMISSION_DENIED')
  const remove = await broker.execute(
    request('records.delete', 'book-7', { datasetId: 'dataset.book', id: 'rec-1' }),
    context,
  )
  assert.equal(!remove.ok && remove.error.code, 'PERMISSION_DENIED')
  assert.equal(calls.length, 0)
})

const artifactManifest = (version = '2.3.4'): PluginManifest =>
  ({
    version,
    permissions: { required: [...ALL_PERMISSIONS] },
  }) as PluginManifest

const artifactInput = (overrides: Record<string, unknown> = {}) => ({
  kind: 'example.compare-table',
  title: '对照表',
  content: { rows: [{ book: 'A', claim: 'x' }] },
  contentSchema: { id: 'example.compare-table', version: 1 },
  fallback: '# 对照表',
  evidenceRefs: ['chunk-1'],
  ...overrides,
})

test('artifacts.propose 由宿主补齐插件身份与版本，归属只能落在当前书', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(artifactManifest(), deps)
  const result = await broker.execute(
    request('artifacts.propose', 'book-7', artifactInput()),
    context,
  )
  assert.equal(result.ok, true)
  const call = calls.find((item) => item.fn === 'proposeArtifact')
  assert.deepEqual(call?.args[0], {
    pluginId: 'com.example.test',
    pluginVersion: '2.3.4',
    kind: 'example.compare-table',
    title: '对照表',
    owner: { kind: 'book', id: 'book-7' },
    content: { rows: [{ book: 'A', claim: 'x' }] },
    contentSchema: { id: 'example.compare-table', version: 1 },
    fallbackMediaType: 'text/markdown',
    fallback: '# 对照表',
    evidenceRefs: ['chunk-1'],
    skillRef: null,
    runId: null,
  })
  assert.equal(result.ok && (result.data as Record<string, unknown>).status, 'draft')

  const crossBook = await broker.execute(
    request(
      'artifacts.propose',
      'book-7',
      artifactInput({ owner: { kind: 'book', id: 'book-8' } }),
    ),
    context,
  )
  assert.equal(!crossBook.ok && crossBook.error.code, 'PERMISSION_DENIED')
  const libraryWithId = await broker.execute(
    request('artifacts.propose', undefined, artifactInput({ owner: { kind: 'library', id: 'x' } })),
    context,
  )
  assert.equal(!libraryWithId.ok && libraryWithId.error.code, 'INVALID_INPUT')
})

test('artifacts.propose 拒绝伪造字段、坏 kind、项目归属与超限内容', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(artifactManifest(), deps)
  const forged = await broker.execute(
    request('artifacts.propose', 'book-7', artifactInput({ pluginId: 'other.plugin' })),
    context,
  )
  assert.equal(!forged.ok && forged.error.code, 'INVALID_INPUT')
  const badKind = await broker.execute(
    request('artifacts.propose', 'book-7', artifactInput({ kind: 'Bad Kind' })),
    context,
  )
  assert.equal(!badKind.ok && badKind.error.code, 'INVALID_INPUT')
  const projectOwner = await broker.execute(
    request(
      'artifacts.propose',
      undefined,
      artifactInput({ owner: { kind: 'project', id: 'p-1' } }),
    ),
    context,
  )
  assert.equal(!projectOwner.ok && projectOwner.error.code, 'INVALID_INPUT')
  const huge = await broker.execute(
    request(
      'artifacts.propose',
      'book-7',
      artifactInput({ content: { text: 'x'.repeat(262_145) } }),
    ),
    context,
  )
  assert.equal(!huge.ok && huge.error.code, 'INVALID_INPUT')
  assert.equal(calls.length, 0)
})

test('artifacts.proposal 只按当前插件读取，跨插件返回 null', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(artifactManifest(), deps)
  const found = await broker.execute(
    request('artifacts.proposal', undefined, { proposalId: 'prop-1' }),
    context,
  )
  assert.equal(found.ok, true)
  assert.equal(found.ok && (found.data as Record<string, unknown>).artifactId, 'art-1')
  const missing = await broker.execute(
    request('artifacts.proposal', undefined, { proposalId: 'prop-x' }),
    context,
  )
  assert.equal(missing.ok, true)
  assert.equal(missing.ok && missing.data, null)
  assert.deepEqual(calls[0].args, ['com.example.test', 'prop-1'])
})

test('artifacts.submit 带 revision，版本不符按 CONFLICT 返回', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(artifactManifest(), deps)
  const ok = await broker.execute(
    request('artifacts.submit', undefined, {
      proposalId: 'prop-1',
      expectedRevision: '1',
    }),
    context,
  )
  assert.equal(ok.ok, true)
  assert.equal(ok.ok && (ok.data as Record<string, unknown>).status, 'commit_requested')
  assert.deepEqual(calls[0].args, ['com.example.test', 'prop-1', '1'])
  const stale = await broker.execute(
    request('artifacts.submit', undefined, {
      proposalId: 'prop-1',
      expectedRevision: '2',
    }),
    context,
  )
  assert.equal(!stale.ok && stale.error.code, 'CONFLICT')
})

test('artifacts 各方法按权限拒绝', async () => {
  const { deps, calls } = fakeDeps()
  const broker = createFrameCapabilities(
    { version: '1.0.0', permissions: { required: ['data:read:artifacts'] } } as PluginManifest,
    deps,
  )
  const propose = await broker.execute(
    request('artifacts.propose', 'book-7', artifactInput()),
    context,
  )
  assert.equal(!propose.ok && propose.error.code, 'PERMISSION_DENIED')
  const commit = await broker.execute(
    request('artifacts.submit', undefined, {
      proposalId: 'prop-1',
      expectedRevision: '1',
    }),
    context,
  )
  assert.equal(!commit.ok && commit.error.code, 'PERMISSION_DENIED')
  const read = await broker.execute(
    request('artifacts.proposal', undefined, { proposalId: 'prop-1' }),
    context,
  )
  assert.equal(read.ok, true)
  assert.equal(calls.length, 1)
})

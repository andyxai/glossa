import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createKnowledgeRetrievalService,
  type KnowledgeRetrievalServiceOptions,
  type KnowledgeRetrieverProvider,
} from './retrieval-service.ts'
import type { RankedList } from './retrieval.ts'

const provider = (
  source: string,
  hits: RankedList['hits'],
  fail = false,
): KnowledgeRetrieverProvider => ({
  id: `retriever.${source}`,
  source,
  retrieve: async () => {
    if (fail) throw new Error(`${source} unavailable`)
    return { source, hits }
  },
})

/** 纯计算用例默认信任合成来源；来源回读用例显式覆盖 trustedSources。 */
const serviceOf = (
  options: Omit<KnowledgeRetrievalServiceOptions, 'trustedSources'> & {
    trustedSources?: readonly string[]
  },
) =>
  createKnowledgeRetrievalService({
    trustedSources: ['fts', 'vector', 'p', 'plugin', 'q', 'slow'],
    ...options,
  })

test('统一检索 fanout 候选并由内核 RRF 融合', async () => {
  const service = serviceOf({
    retrievers: () => [
      provider('fts', [
        { id: 'a', score: 9, chapterIndex: 0, charStart: 10 },
        { id: 'b', score: 5, chapterIndex: 0, charStart: 20 },
      ]),
      provider('vector', [
        { id: 'b', score: 0.9, chapterIndex: 0, charStart: 20 },
        { id: 'c', score: 0.8, chapterIndex: 1, charStart: 5 },
      ]),
    ],
  })
  const result = await service.retrieve({ query: 'entropy', limit: 2 })
  assert.equal(result.mode, 'hybrid')
  assert.deepEqual(result.errors, [])
  assert.equal(result.hits[0]?.id, 'b')
  assert.deepEqual(result.hits[0]?.sources, ['fts', 'vector'])
  assert.equal(result.hits.length, 2)
})

test('单个 retriever 失败只降级该来源', async () => {
  const service = serviceOf({
    retrievers: () => [
      provider('fts', [{ id: 'a', score: 1, chapterIndex: 0 }]),
      provider('vector', [], true),
    ],
  })
  const result = await service.retrieve({ query: 'entropy' })
  assert.equal(result.mode, 'keyword')
  assert.equal(result.hits[0]?.id, 'a')
  assert.equal(result.errors[0]?.source, 'vector')
})

test('防剧透上界在融合后统一执行', async () => {
  const service = serviceOf({
    retrievers: () => [
      provider('fts', [
        { id: 'past', score: 1, chapterIndex: 0, charStart: 5 },
        { id: 'future', score: 2, chapterIndex: 2, charStart: 0 },
        { id: 'unknown', score: 3 },
      ]),
    ],
  })
  const result = await service.retrieve({
    query: 'entropy',
    bound: { chapterIndex: 1, charStart: 100 },
  })
  assert.deepEqual(
    result.hits.map((hit) => hit.id),
    ['past'],
  )
})

test('sources 可限定候选来源，空查询直接返回 empty', async () => {
  const service = serviceOf({
    retrievers: () => [
      provider('fts', [{ id: 'a', score: 1, chapterIndex: 0 }]),
      provider('vector', [{ id: 'b', score: 1, chapterIndex: 0 }]),
    ],
  })
  const onlyFts = await service.retrieve({ query: 'entropy', sources: ['fts'] })
  assert.deepEqual(
    onlyFts.hits.map((hit) => hit.id),
    ['a'],
  )
  assert.equal(onlyFts.mode, 'keyword')

  const empty = await service.retrieve({ query: '   ' })
  assert.equal(empty.mode, 'empty')
  assert.deepEqual(empty.hits, [])
})
test('重排器按相关性重排候选并截到 limit', async () => {
  const seen: string[][] = []
  const service = serviceOf({
    retrievers: () => [
      provider('fts', [
        { id: 'a', score: 3, chapterIndex: 0, text: 'alpha' },
        { id: 'b', score: 2, chapterIndex: 0, text: 'beta' },
        { id: 'c', score: 1, chapterIndex: 0, text: 'gamma' },
      ]),
    ],
    reranker: {
      id: 'rerank.local',
      score: async (_query, documents) => {
        seen.push(documents)
        return [0.1, 0.9, 0.5]
      },
    },
  })
  const result = await service.retrieve({ query: 'entropy', limit: 2 })
  assert.deepEqual(
    result.hits.map((hit) => hit.id),
    ['b', 'c'],
  )
  assert.deepEqual(seen[0], ['alpha', 'beta', 'gamma'])
  assert.deepEqual(result.errors, [])
})

test('送重排的候选不超过后端单次上限', async () => {
  const hits = Array.from({ length: 100 }, (_, index) => ({
    id: `p${index}`,
    score: 100 - index,
    chapterIndex: 0,
    text: `passage ${index}`,
  }))
  const seen: number[] = []
  const service = serviceOf({
    retrievers: () => [provider('fts', hits)],
    reranker: {
      id: 'rerank.local',
      score: async (_query, documents) => {
        seen.push(documents.length)
        return documents.map(() => 0)
      },
    },
  })
  const result = await service.retrieve({ query: 'entropy', limit: 30 })
  assert.equal(seen[0], 64)
  assert.equal(result.hits.length, 30)
})

test('先过滤阅读边界再截断，越界高分不挤掉可见候选', async () => {
  const service = serviceOf({
    retrievers: () => [
      provider('p', [
        { id: 'future', score: 2, chapterIndex: 9 },
        { id: 'visible', score: 1, chapterIndex: 0 },
      ]),
    ],
  })
  const result = await service.retrieve({
    query: 'x',
    limit: 1,
    bound: { chapterIndex: 1 },
  })
  assert.deepEqual(
    result.hits.map((hit) => hit.id),
    ['visible'],
  )
  assert.equal(result.dropped.outOfScope, 0)
})

test('单书请求丢弃越界或缺少 bookId 的候选并计数', async () => {
  const service = serviceOf({
    retrievers: () => [
      provider('p', [
        { id: 'other', score: 3, bookId: 'OTHER-BOOK', chapterIndex: 0 },
        { id: 'unknown', score: 2, chapterIndex: 0 },
        { id: 'ok', score: 1, bookId: 'CURRENT-BOOK', chapterIndex: 0 },
      ]),
    ],
  })
  const result = await service.retrieve({ query: 'x', bookId: 'CURRENT-BOOK' })
  assert.deepEqual(
    result.hits.map((hit) => hit.id),
    ['ok'],
  )
  assert.equal(result.dropped.outOfScope, 2)
})

test('未限定单书时不按 bookId 过滤候选', async () => {
  const service = serviceOf({
    retrievers: () => [
      provider('p', [
        { id: 'a', score: 2, bookId: 'BOOK-A', chapterIndex: 0 },
        { id: 'b', score: 1, bookId: 'BOOK-B', chapterIndex: 0 },
      ]),
    ],
  })
  const result = await service.retrieve({ query: 'x' })
  assert.deepEqual(
    result.hits.map((hit) => hit.id),
    ['a', 'b'],
  )
  assert.equal(result.dropped.outOfScope, 0)
})

test('项目范围只保留成员书候选并计数越界', async () => {
  const service = serviceOf({
    retrievers: () => [
      provider('p', [
        { id: 'in-a', score: 3, bookId: 'BOOK-A', chapterIndex: 0 },
        { id: 'in-b', score: 2, bookId: 'BOOK-B', chapterIndex: 0 },
        { id: 'outside', score: 1, bookId: 'BOOK-C', chapterIndex: 0 },
        { id: 'no-book', score: 1, chapterIndex: 0 },
      ]),
    ],
  })
  const result = await service.retrieve({
    query: 'x',
    scopeBookIds: ['BOOK-A', 'BOOK-B'],
  })
  assert.deepEqual(result.hits.map((hit) => hit.id).sort(), ['in-a', 'in-b'])
  assert.equal(result.dropped.outOfScope, 2)
})

test('请求书不在范围内整次拒绝，不静默换书', async () => {
  const service = serviceOf({
    retrievers: () => [provider('p', [{ id: 'a', score: 1, bookId: 'BOOK-A', chapterIndex: 0 }])],
  })
  await assert.rejects(
    service.retrieve({ query: 'x', bookId: 'BOOK-C', scopeBookIds: ['BOOK-A', 'BOOK-B'] }),
    (error: Error & { code?: string }) =>
      error.name === 'ScopeError' && error.code === 'SCOPE_DENIED',
  )
})

test('空范围直接拒绝', async () => {
  const service = serviceOf({
    retrievers: () => [provider('p', [{ id: 'a', score: 1, bookId: 'BOOK-A', chapterIndex: 0 }])],
  })
  await assert.rejects(
    service.retrieve({ query: 'x', scopeBookIds: [] }),
    (error: Error & { code?: string }) =>
      error.name === 'ScopeError' && error.code === 'SCOPE_EMPTY',
  )
})

test('重排失败退回 RRF 顺序并记一条来源错误', async () => {
  const service = serviceOf({
    retrievers: () => [
      provider('fts', [
        { id: 'a', score: 2, chapterIndex: 0, text: 'alpha' },
        { id: 'b', score: 1, chapterIndex: 0, text: 'beta' },
      ]),
    ],
    reranker: {
      id: 'rerank.local',
      score: async () => {
        throw new Error('模型未安装')
      },
    },
  })
  const result = await service.retrieve({ query: 'entropy', limit: 2 })
  assert.deepEqual(
    result.hits.map((hit) => hit.id),
    ['a', 'b'],
  )
  assert.equal(result.errors[0]?.source, 'rerank.local')
  assert.equal(result.status, 'partial')
})

test('未受信来源必须回读，宿主记录替换自报正文与定位', async () => {
  const seen: string[][] = []
  const service = serviceOf({
    trustedSources: ['fts'],
    retrievers: () => [
      provider('plugin:craft', [
        {
          id: 'chunk-1',
          score: 1,
          bookId: 'CURRENT-BOOK',
          chapterIndex: 0,
          charStart: 0,
          cfi: 'forged-cfi',
          text: '插件自报的正文',
        },
      ]),
    ],
    verifier: {
      id: 'host.chunks',
      verify: async (ids, signal) => {
        assert.equal(signal?.aborted ?? false, false)
        seen.push([...ids])
        return [
          {
            id: 'chunk-1',
            bookId: 'CURRENT-BOOK',
            chapterIndex: 2,
            charStart: 40,
            charEnd: 80,
            cfi: 'epubcfi(/6/8!/4/2)',
            text: '宿主回读的正文',
          },
        ]
      },
    },
  })
  const result = await service.retrieve({ query: 'x', bookId: 'CURRENT-BOOK' })
  assert.deepEqual(seen, [['chunk-1']])
  assert.equal(result.hits[0]?.text, '宿主回读的正文')
  assert.equal(result.hits[0]?.cfi, 'epubcfi(/6/8!/4/2)')
  assert.equal(result.hits[0]?.chapterIndex, 2)
  assert.equal(result.hits[0]?.charStart, 40)
  assert.equal(result.dropped.unverified, 0)
  assert.equal(result.status, 'complete')
})

test('回读缺失的候选按未核验丢弃并计数', async () => {
  const service = serviceOf({
    trustedSources: [],
    retrievers: () => [
      provider('plugin:craft', [
        { id: 'exists', score: 2, bookId: 'B1', chapterIndex: 0 },
        { id: 'made-up', score: 1, bookId: 'B1', chapterIndex: 0 },
      ]),
    ],
    verifier: {
      id: 'host.chunks',
      verify: async () => [{ id: 'exists', bookId: 'B1', text: '真实正文', chapterIndex: 0 }],
    },
  })
  const result = await service.retrieve({ query: 'x', bookId: 'B1' })
  assert.deepEqual(
    result.hits.map((hit) => hit.id),
    ['exists'],
  )
  assert.equal(result.dropped.unverified, 1)
})

test('没有核验器时未受信来源一律不放行', async () => {
  const service = serviceOf({
    trustedSources: ['fts'],
    retrievers: () => [provider('plugin:craft', [{ id: 'a', score: 1, bookId: 'B1' }])],
  })
  const result = await service.retrieve({ query: 'x', bookId: 'B1' })
  assert.deepEqual(result.hits, [])
  assert.equal(result.dropped.unverified, 1)
  assert.equal(result.status, 'empty')
})

test('慢来源超时只降级该来源，其余结果保留', async () => {
  const slow: KnowledgeRetrieverProvider = {
    id: 'retriever.slow',
    source: 'slow',
    retrieve: () => new Promise(() => {}),
  }
  const service = serviceOf({
    retrievers: () => [slow, provider('fts', [{ id: 'ok', score: 1, chapterIndex: 0 }])],
    sourceTimeoutMs: 10,
  })
  const result = await service.retrieve({ query: 'x' })
  assert.deepEqual(
    result.hits.map((hit) => hit.id),
    ['ok'],
  )
  assert.equal(result.errors[0]?.source, 'slow')
  assert.equal(result.status, 'partial')
})

test('父运行取消直接抛出，不伪装成空结果', async () => {
  const controller = new AbortController()
  controller.abort()
  const service = serviceOf({
    retrievers: () => [provider('fts', [{ id: 'a', score: 1, chapterIndex: 0 }])],
  })
  await assert.rejects(
    service.retrieve({ query: 'x', signal: controller.signal }),
    (error: Error) => error.name === 'AbortError',
  )
})

test('总 deadline 已过时来源按超时失败并标 unavailable', async () => {
  const service = serviceOf({
    retrievers: () => [provider('fts', [{ id: 'a', score: 1, chapterIndex: 0 }])],
    sourceTimeoutMs: 50,
  })
  const result = await service.retrieve({ query: 'x', deadlineAt: Date.now() - 1 })
  assert.deepEqual(result.hits, [])
  assert.equal(result.errors[0]?.source, 'fts')
  assert.equal(result.status, 'unavailable')
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  KNOWLEDGE_DICT_PREFIX,
  aggregateLookupResponses,
  mapKnowledgeEntry,
  runLookupProviders,
  type LookupProvider,
} from './lookup-results.ts'
import type { KnowledgeEntry, LookupResponse } from './types.ts'
import { setActiveUiLocale } from './language.ts'

setActiveUiLocale('zh-Hans')

const response = (term: string, results: LookupResponse['results'] = []): LookupResponse => ({
  term,
  results,
  missing: results.length === 0,
})

const provider = (
  id: string,
  label: string,
  run: () => Promise<LookupResponse>,
  languages?: string[],
): LookupProvider => ({ id, label, ...(languages ? { languages } : {}), lookup: run })

const dictResult = (headword: string) => ({
  headword,
  body: '释义',
  source: '内置词典',
  dictId: 'lookup.builtin',
  dictName: '内置词典',
})

test('aggregate keeps provider order and marks per-source misses', () => {
  const merged = aggregateLookupResponses('Agent', [
    {
      provider: provider('lookup.knowledge', '知识库', async () => response('Agent')),
      response: response('Agent'),
    },
    {
      provider: provider('lookup.builtin', '内置词典', async () => response('Agent')),
      response: response('Agent', [dictResult('Agent')]),
    },
  ])
  assert.deepEqual(
    merged.results.map((result) => result.headword),
    ['Agent'],
  )
  assert.deepEqual(merged.sources, [
    { id: 'lookup.knowledge', label: '知识库', missing: true },
    { id: 'lookup.builtin', label: '内置词典', missing: false },
  ])
  assert.equal(merged.missing, false)
})

test('single source failure is isolated into sourceErrors', async () => {
  const merged = await runLookupProviders('Agent', { bookId: 'b1' }, [
    provider('lookup.knowledge', '知识库', async () => {
      throw new Error('数据库忙')
    }),
    provider('lookup.builtin', '内置词典', async () => response('Agent', [dictResult('Agent')])),
  ])
  assert.equal(merged.results.length, 1)
  assert.deepEqual(merged.sourceErrors, [
    { id: 'lookup.knowledge', label: '知识库', message: '数据库忙' },
  ])
})

test('all sources failing surfaces the combined error', async () => {
  await assert.rejects(
    () =>
      runLookupProviders('Agent', undefined, [
        provider('lookup.knowledge', '知识库', async () => {
          throw new Error('知识库坏了')
        }),
        provider('lookup.builtin', '内置词典', async () => {
          throw new Error('词典坏了')
        }),
      ]),
    /知识库查询失败：知识库坏了；内置词典查询失败：词典坏了/,
  )
})

test('explicit provider id only runs that source', async () => {
  let knowledgeCalls = 0
  const merged = await runLookupProviders(
    'Agent',
    undefined,
    [
      provider('lookup.knowledge', '知识库', async () => {
        knowledgeCalls += 1
        return response('Agent')
      }),
      provider('lookup.builtin', '内置词典', async () => response('Agent', [dictResult('Agent')])),
    ],
    'lookup.builtin',
  )
  assert.equal(knowledgeCalls, 0)
  assert.equal(merged.results.length, 1)
})

test('按书语言跳过不匹配的来源，未声明语言的来源始终参与', async () => {
  const calls: string[] = []
  const source = (id: string, languages?: string[]) =>
    provider(
      id,
      id,
      async () => {
        calls.push(id)
        return response('Agent')
      },
      languages,
    )
  const merged = await runLookupProviders('Agent', { lang: 'zh-Hans' }, [
    source('dict.zh-en', ['en']),
    source('dict.zh', ['zh-Hant']),
    source('lookup.builtin'),
  ])
  assert.deepEqual(calls, ['dict.zh', 'lookup.builtin'])
  assert.deepEqual(
    merged.sources?.map((item) => item.id),
    ['dict.zh', 'lookup.builtin'],
  )
})

test('书语言缺失时不按语言过滤', async () => {
  const calls: string[] = []
  const source = (id: string, languages: string[]) =>
    provider(
      id,
      id,
      async () => {
        calls.push(id)
        return response('Agent')
      },
      languages,
    )
  await runLookupProviders('Agent', { bookId: 'b1', lang: null }, [
    source('dict.en', ['en']),
    source('dict.ja', ['ja']),
  ])
  assert.deepEqual(calls, ['dict.en', 'dict.ja'])
})

test('没有来源匹配书语言时回退全部来源', async () => {
  const calls: string[] = []
  const source = (id: string, languages: string[]) =>
    provider(
      id,
      id,
      async () => {
        calls.push(id)
        return response('Agent')
      },
      languages,
    )
  await runLookupProviders('Agent', { lang: 'ko' }, [
    source('dict.en', ['en']),
    source('dict.ja', ['ja']),
  ])
  assert.deepEqual(calls, ['dict.en', 'dict.ja'])
})

test('显式指定来源时跳过语言路由', async () => {
  let called = false
  const response = await runLookupProviders(
    'Agent',
    { lang: 'zh' },
    [
      provider(
        'dict.en',
        '英文词典',
        async () => {
          called = true
          return { term: 'Agent', results: [dictResult('Agent')], missing: false }
        },
        ['en'],
      ),
    ],
    'dict.en',
  )
  assert.equal(called, true)
  assert.equal(response.results.length, 1)
})

test('unknown explicit provider id is rejected', async () => {
  await assert.rejects(
    () => runLookupProviders('Agent', undefined, [], 'missing.provider'),
    /该查词来源已不可用/,
  )
})

test('knowledge entries map to the shared lookup shape', () => {
  const entry: KnowledgeEntry = {
    entityId: 'e1',
    canonicalName: 'Agent',
    type: 'concept',
    aliases: ['智能体'],
    definition: '能感知环境并采取行动的实体。',
    points: ['要点一', ' '],
    bookId: 'b2',
    bookTitle: '他书',
    cardVersion: 3,
    sourceCfis: ['cfi-1'],
    stale: true,
    match: 'alias',
  }
  const mapped = mapKnowledgeEntry(entry, 'b1')
  assert.equal(mapped.headword, 'Agent')
  assert.equal(mapped.body, '能感知环境并采取行动的实体。\n· 要点一')
  assert.equal(mapped.source, '他书')
  assert.equal(mapped.dictId, `${KNOWLEDGE_DICT_PREFIX}b2`)
  assert.equal(mapped.dictName, '其他书 · 他书')
  assert.deepEqual(mapped.knowledge, {
    kind: 'knowledge',
    entityId: 'e1',
    bookId: 'b2',
    bookTitle: '他书',
    type: 'concept',
    aliases: ['智能体'],
    definition: '能感知环境并采取行动的实体。',
    points: ['要点一', ' '],
    sourceCfis: ['cfi-1'],
    wikiPath: undefined,
    stale: true,
    cardVersion: 3,
    match: 'alias',
  })
})

test('current book knowledge is labelled as 本书', () => {
  const entry: KnowledgeEntry = {
    canonicalName: '涌现',
    type: 'wiki',
    aliases: [],
    definition: '片段',
    points: [],
    bookId: 'b1',
    bookTitle: '本书',
    sourceCfis: [],
    wikiPath: 'concepts/emergence.md',
    stale: false,
    match: 'wiki',
  }
  const mapped = mapKnowledgeEntry(entry, 'b1')
  assert.equal(mapped.dictName, '本书 · 本书')
  assert.equal(mapped.knowledge?.wikiPath, 'concepts/emergence.md')
})

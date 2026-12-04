import { deepStrictEqual, strictEqual } from 'node:assert'
import { test } from 'node:test'
import {
  KNOWLEDGE_PROVIDER_ID,
  BUILTIN_PROVIDER_ID,
  listLookupProviders,
  registerBuiltinLookupPlugins,
  type LookupResult,
} from './index.ts'

let prefixResults: LookupResult[] = []
const wordCalls: Array<{ term: string; prefix: boolean }> = []

registerBuiltinLookupPlugins({
  candidates: (term) => [term],
  async lookupWord(request) {
    wordCalls.push({ term: request.candidates[0] ?? '', prefix: request.prefix })
    return request.prefix
      ? { term: 'prefixed', results: prefixResults, missing: prefixResults.length === 0 }
      : { term: 'exact', results: [], missing: true }
  },
  async knowledgeLookup() {
    return {
      term: '知识',
      currentBookCompiled: true,
      entries: [
        {
          canonicalName: '智能体',
          type: 'concept',
          aliases: [],
          definition: '能自主行动的模型',
          points: [],
          bookId: 'b1',
          bookTitle: '智能体入门',
          sourceCfis: [],
          stale: false,
          match: 'exact',
        },
      ],
    }
  },
  mapKnowledgeEntry: (entry, bookId) => ({
    headword: entry.canonicalName,
    body: entry.definition,
    source: entry.bookTitle,
    dictId: `knowledge:${bookId}`,
    dictName: '知识库',
  }),
})

const providerOf = (id: string) => {
  const provider = listLookupProviders().find((item) => item.id === id)
  if (!provider) throw new Error(`未注册：${id}`)
  return provider
}

test('知识库来源排在词典前面，按 order 升序', () => {
  deepStrictEqual(
    listLookupProviders().map((provider) => provider.id),
    [KNOWLEDGE_PROVIDER_ID, BUILTIN_PROVIDER_ID],
  )
})

test('中文查不到精确词时退回前缀检索', async () => {
  wordCalls.length = 0
  prefixResults = [
    { headword: '智能体', body: '', source: '词典', dictId: 'd', dictName: '内置词典' },
  ]
  const response = await providerOf(BUILTIN_PROVIDER_ID).lookup('智能体')
  deepStrictEqual(wordCalls, [
    { term: '智能体', prefix: false },
    { term: '智能体', prefix: true },
  ])
  strictEqual(response.term, 'prefixed')
  strictEqual(response.missing, false)
})

test('非中文只查精确词，不退回前缀检索', async () => {
  wordCalls.length = 0
  const response = await providerOf(BUILTIN_PROVIDER_ID).lookup('agent')
  deepStrictEqual(wordCalls, [{ term: 'agent', prefix: false }])
  strictEqual(response.term, 'exact')
  strictEqual(response.missing, true)
})

test('知识库来源按注入的映射生成结果，并带出编译状态', async () => {
  const response = await providerOf(KNOWLEDGE_PROVIDER_ID).lookup('智能体', { bookId: 'b1' })
  strictEqual(response.term, '知识')
  strictEqual(response.currentBookCompiled, true)
  strictEqual(response.missing, false)
  strictEqual(response.results[0].dictId, 'knowledge:b1')
})

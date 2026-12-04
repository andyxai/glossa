import { deepStrictEqual, strictEqual } from 'node:assert'
import { test } from 'node:test'
import { buildBridgedProvider } from './plugin-provider-bridge.ts'
import {
  PROVIDER_ADAPTERS,
  normalizeLookupResponse,
  providerMethodsFor,
  type BridgedCall,
} from './plugin-provider-adapters.ts'
import { SLOTS } from '@glossa/plugin-api'
import type { ExportTarget } from '@glossa/plugins-system'
import type { LookupProvider } from './lookup-results.ts'

const options = {
  term: 'serendipity',
  pluginId: 'com.example.hello',
  providerId: 'hello.dictionary',
  label: '示例插件',
}

test('查词结果只保留词典字段，dictId 由宿主生成', () => {
  const response = normalizeLookupResponse(
    {
      term: 'serendipity',
      currentBookCompiled: true,
      missing: true,
      results: [
        {
          headword: 'serendipity',
          body: '意外发现美好事物的运气。',
          source: '示例词典',
          dictId: 'lookup.knowledge:other',
          dictName: '示例词典',
          knowledge: { entityId: 'fake' },
        },
      ],
    },
    options,
  )
  deepStrictEqual(response, {
    term: 'serendipity',
    results: [
      {
        headword: 'serendipity',
        body: '意外发现美好事物的运气。',
        source: '示例词典',
        dictId: 'plugin:com.example.hello:hello.dictionary',
        dictName: '示例词典',
      },
    ],
    missing: false,
  })
  strictEqual('currentBookCompiled' in response, false)
})

test('缺字段与超限结果被丢弃，results 上限 50', () => {
  const results = Array.from({ length: 60 }, (_, index) => ({
    headword: `w${index}`,
    body: '释义',
  }))
  results.push({ headword: '', body: '没有词头' })
  results.push({ headword: 'ok', body: '' })
  const response = normalizeLookupResponse({ results }, options)
  strictEqual(response.results.length, 50)
  strictEqual(response.missing, false)
  strictEqual(response.results[0].dictName, '示例插件')
  strictEqual(response.results[0].source, '示例插件')

  const empty = normalizeLookupResponse({ results: [{ headword: 'x' }] }, options)
  strictEqual(empty.missing, true)
  strictEqual(empty.term, 'serendipity')
})

test('适配器表与槽位声明一致，未登记槽位不桥接', () => {
  for (const adapter of PROVIDER_ADAPTERS) {
    strictEqual(SLOTS[adapter.slot].id, adapter.slot)
    strictEqual(adapter.methods.length > 0, true)
    deepStrictEqual(providerMethodsFor(adapter.slot), adapter.methods)
  }
  strictEqual(providerMethodsFor('action.ask'), undefined)
})

test('查词代理按方法转发，方法白名单来自适配器表', async () => {
  const calls: BridgedCall[] = []
  const provide = {
    slot: 'action.lookup' as const,
    id: 'hello.dictionary',
    contract: 1,
  }
  const value = buildBridgedProvider({
    pluginId: options.pluginId,
    pluginName: options.label,
    provide,
    call: async (call) => {
      calls.push(call)
      return { term: 'serendipity', results: [{ headword: 'serendipity', body: '运气' }] }
    },
  })
  const provider = value as LookupProvider
  strictEqual(provider.id, 'hello.dictionary')
  strictEqual(provider.label, '示例插件')
  deepStrictEqual(providerMethodsFor('action.lookup'), ['lookup'])

  const response = await provider.lookup('serendipity', { bookId: 'book-1' })
  strictEqual(calls.length, 1)
  strictEqual(calls[0].method, 'lookup')
  strictEqual(calls[0].timeoutMs, 15_000)
  deepStrictEqual(calls[0].input, {
    term: 'serendipity',
    context: { bookId: 'book-1' },
  })
  strictEqual(response.results[0].body, '运气')

  const skipped = buildBridgedProvider({
    pluginId: options.pluginId,
    pluginName: options.label,
    provide: { slot: 'action.ask', id: 'hello.assistant', contract: 1 },
    call: async () => ({}),
  })
  strictEqual(skipped, undefined)
})

test('提供方声明的语言随桥接写入代理，未声明时留空', () => {
  const withLanguages = buildBridgedProvider({
    pluginId: options.pluginId,
    pluginName: options.label,
    provide: { slot: 'action.lookup', id: 'hello.dictionary', contract: 1, languages: ['en'] },
    call: async () => ({}),
  }) as LookupProvider
  deepStrictEqual(withLanguages.languages, ['en'])

  const plain = buildBridgedProvider({
    pluginId: options.pluginId,
    pluginName: options.label,
    provide: { slot: 'action.lookup', id: 'hello.dictionary', contract: 1 },
    call: async () => ({}),
  }) as LookupProvider
  strictEqual(plain.languages, undefined)
})

test('插件执行失败原样抛出，由聚合层记入 sourceErrors', async () => {
  const provider = buildBridgedProvider({
    pluginId: options.pluginId,
    pluginName: options.label,
    provide: { slot: 'action.lookup', id: 'hello.dictionary', contract: 1 },
    call: async () => {
      throw new Error('插件能力调用超时')
    },
  }) as LookupProvider
  await provider.lookup('term').then(
    () => {
      throw new Error('应当失败')
    },
    (error: unknown) => {
      strictEqual((error as Error).message, '插件能力调用超时')
    },
  )
})

interface BridgedQuiz {
  readonly id: string
  readonly label?: string
  generate(request: unknown): Promise<{
    accepted: Array<{ type: string; stem: string }>
    discarded: Array<{ index: number; reasons: string[] }>
  }>
}

const quizRequest = (overrides: Record<string, unknown> = {}) => ({
  bookId: 'book:1',
  chapterId: 'chapter:1',
  bookTitle: '示例书',
  chapterTitle: '第一章',
  conceptName: '示例概念',
  definition: '',
  points: [],
  excerpts: [{ cfi: 'epubcfi(/6/4!/4/2/1:0)', text: '原文片段' }],
  count: 1,
  difficulty: 'standard',
  includeSummary: false,
  model: 'builtin.quiz',
  validCfis: new Set(['epubcfi(/6/4!/4/2/1:0)']),
  ...overrides,
})

const bridgedQuiz = (call: (call: BridgedCall) => Promise<unknown>): BridgedQuiz =>
  buildBridgedProvider({
    pluginId: 'com.example.quiz',
    pluginName: '示例出题',
    provide: { slot: 'action.quiz', id: 'quiz.example', contract: 1 },
    call,
  }) as BridgedQuiz

test('出题槽位登记了 generate 方法并可由 iframe 提供方构造', () => {
  deepStrictEqual(providerMethodsFor('action.quiz'), ['generate'])
  const provider = bridgedQuiz(async () => ({ questions: [] }))
  strictEqual(provider.id, 'quiz.example')
  strictEqual(provider.label, '示例出题')
  strictEqual(typeof provider.generate, 'function')
})

test('出题结果由宿主校验锚点，非法题目被丢弃', async () => {
  const provider = bridgedQuiz(async () => ({
    questions: [
      {
        type: 'short_answer',
        stem: '请解释锚点校验的意义',
        rubric: ['说明来源', '说明作用'],
        sourceCfis: ['epubcfi(/6/4!/4/2/1:0)'],
      },
      {
        type: 'short_answer',
        stem: '这道题的锚点无法解析',
        rubric: ['说明来源', '说明作用'],
        sourceCfis: ['epubcfi(/6/9)'],
      },
    ],
  }))
  const result = await provider.generate(quizRequest({ count: 2 }))
  strictEqual(result.accepted.length, 1)
  strictEqual(result.discarded.length, 1)
  strictEqual(result.discarded[0].index, 1)
  strictEqual(result.discarded[0].reasons.includes('锚点无法解析：epubcfi(/6/9)'), true)
})

test('请求 Set 转成数组后跨帧传输', async () => {
  const calls: BridgedCall[] = []
  const provider = bridgedQuiz(async (call) => {
    calls.push(call)
    return {
      questions: [
        {
          type: 'short_answer',
          stem: '请解释锚点校验的意义',
          rubric: ['说明来源', '说明作用'],
          sourceCfis: ['epubcfi(/6/4!/4/2/1:0)'],
        },
      ],
    }
  })
  await provider.generate(quizRequest())
  const input = calls[0].input as { validCfis: unknown; bookId: string }
  deepStrictEqual(input.validCfis, ['epubcfi(/6/4!/4/2/1:0)'])
  strictEqual(input.bookId, 'book:1')
})

test('章末关卡缺少总结题时带说明重试一次', async () => {
  let attempts = 0
  const provider = bridgedQuiz(async (call) => {
    attempts += 1
    if (attempts === 1) {
      return {
        questions: [
          {
            type: 'short_answer',
            stem: '请解释锚点校验的意义',
            rubric: ['说明来源', '说明作用'],
            sourceCfis: ['epubcfi(/6/4!/4/2/1:0)'],
          },
        ],
      }
    }
    const input = call.input as { retryNote?: string }
    strictEqual(typeof input.retryNote, 'string')
    return {
      questions: [
        {
          type: 'summary',
          stem: '总结本章的核心论证',
          rubric: ['覆盖主旨', '给出结论'],
          sourceCfis: ['epubcfi(/6/4!/4/2/1:0)'],
        },
      ],
    }
  })
  const result = await provider.generate(quizRequest({ includeSummary: true }))
  strictEqual(attempts, 2)
  strictEqual(result.accepted[0].type, 'summary')
})

const bridgedExport = (
  call: (call: BridgedCall) => Promise<unknown>,
  exportTarget: { label?: string; extension: string; binary?: boolean } = { extension: 'md' },
): ExportTarget =>
  buildBridgedProvider({
    pluginId: 'com.example.export',
    pluginName: '示例导出',
    provide: {
      slot: 'export.target',
      id: 'hello.markdown',
      contract: 1,
      exportTarget,
    },
    call,
  }) as ExportTarget

test('导出槽位登记了 render 方法，文本结果带精确条数', async () => {
  deepStrictEqual(providerMethodsFor('export.target'), ['render'])
  const calls: BridgedCall[] = []
  const target = bridgedExport(async (call) => {
    calls.push(call)
    return { content: '# 标注\n', count: 2, skipped: 1 }
  })
  strictEqual(target.id, 'hello.markdown')
  strictEqual(target.label, '示例导出')
  strictEqual(target.extension, 'md')

  const rendered = await target.renderWithCount?.('book-1')
  deepStrictEqual(rendered, { content: '# 标注\n', count: 2, skipped: 1 })
  strictEqual(calls[0].method, 'render')
  strictEqual(calls[0].timeoutMs, 120_000)
  deepStrictEqual(calls[0].input, { bookId: 'book-1' })
})

test('二进制导出解码 base64 并保留条数', async () => {
  const target = bridgedExport(async () => ({ base64: btoa('zip-bytes'), count: 3 }), {
    label: '示例压缩包',
    extension: 'zip',
    binary: true,
  })
  strictEqual(target.binary, true)
  const rendered = (await target.renderBinary?.('book-1')) as {
    bytes: Uint8Array
    count?: number
  }
  strictEqual(new TextDecoder().decode(rendered.bytes), 'zip-bytes')
  strictEqual(rendered.count, 3)
})

test('导出返回值缺少内容或 base64 非法时明确报错', async () => {
  const text = bridgedExport(async () => ({ count: 1 }))
  await text.render('book-1').then(
    () => {
      throw new Error('应当失败')
    },
    (error: unknown) => {
      strictEqual((error as Error).message, '导出插件没有返回文本内容')
    },
  )

  const binary = bridgedExport(async () => ({ base64: '***' }), { extension: 'zip', binary: true })
  await binary.renderBinary?.('book-1').then(
    () => {
      throw new Error('应当失败')
    },
    (error: unknown) => {
      strictEqual((error as Error).message, '导出插件返回的 base64 内容无法解码')
    },
  )
})

test('列表元数据缺失时仍构造出可用目标，由清单校验拦截声明缺失', () => {
  const target = buildBridgedProvider({
    pluginId: 'com.example.export',
    pluginName: '示例导出',
    provide: { slot: 'export.target', id: 'hello.export', contract: 1 },
    call: async () => ({ content: 'x' }),
  }) as ExportTarget
  strictEqual(target.id, 'hello.export')
  strictEqual(target.label, '示例导出')
  strictEqual(target.extension, 'txt')
})

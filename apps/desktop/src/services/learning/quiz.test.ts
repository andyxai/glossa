import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { registry } from '@glossa/core'
import { createBuiltinQuizProvider, stemHash, type QuestionForm } from '@glossa/learning'
import { createServer } from 'vite'
import type { QuizGenerationInput, QuizQuestionInput } from '../../lib/learning-api.ts'
import type { QuizRunMaterial } from './quiz.ts'

const anchor = 'epubcfi(/6/2)'
const otherAnchor = 'epubcfi(/6/4)'
const oldStem = 'How   does the old system work?'
const material: QuizRunMaterial = {
  bookId: 'book',
  bookTitle: '测试书',
  chapterId: 'chapter',
  chapterTitle: '第一章',
  concept: { entityId: 'entity', name: '测试概念', definition: '概念定义', points: ['要点'] },
  excerpts: [
    { cfi: anchor, text: '与原题有关的材料' },
    { cfi: otherAnchor, text: '其他章末材料' },
  ],
}

const choice = (stem: string, extra: Record<string, unknown> = {}) => ({
  type: 'single_choice',
  stem,
  options: ['甲', '乙', '丙', '丁'],
  answerIndex: 0,
  explanation: '原文支持。',
  sourceCfis: [anchor],
  ...extra,
})

const prior = (id: string, form?: QuestionForm, extra: Record<string, unknown> = {}) => ({
  ...choice(id === 'q-original' ? oldStem : `已出的题 ${id}`, extra),
  id,
  form,
  setId: 'prior-set',
  entityId: 'entity',
  status: 'approved',
  answer: { answerIndex: 0 },
  createdAt: Date.now(),
})

test('主动出题通过模拟 AI 流和真实 IPC 包装接通变式题', async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../../../', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    ssr: { external: ['@glossa/core', '@glossa/learning'] },
    appType: 'custom',
  })
  t.after(() => vite.close())
  let history: ReturnType<typeof prior>[] = []
  let cache: ReturnType<typeof prior>[] = []
  let outputs: unknown[][] = []
  let prompts: string[] = []
  let writes: Array<{ questions: QuizQuestionInput[]; quality: QuizGenerationInput }> = []
  let starts: string[] = []
  let quizLists: Array<Record<string, unknown>> = []

  const invoke = async (command: string, args: Record<string, unknown>) => {
    switch (command) {
      case 'get_settings':
        return {
          global: {
            'learning.quiz': { count: 3 },
            'ai.providers': {
              mock: {
                kind: 'openai',
                model: 'mock',
                baseUrl: 'http://localhost:43210',
                noKey: true,
              },
            },
          },
          book: {},
        }
      case 'domain_question_preferences':
        return { focus: [], avoid: [] }
      case 'learning_quiz_list':
        quizLists.push(args)
        return args.entityId ? history : cache
      case 'list_chapter_records':
        return []
      case 'ai_ledger_usage':
        return { requestsToday: 0 }
      case 'ai_budget_reserve':
        return { id: 'mock-reservation' }
      case 'ai_budget_release':
      case 'ai_budget_settle':
      case 'runtime_trace_record':
        return undefined
      case 'learning_quiz_save': {
        const payload = args as (typeof writes)[number] & { set: { id: string } }
        writes.push(payload)
        return { setId: payload.set.id, saved: payload.questions.length, rejected: [] }
      }
      case 'learning_quiz_start':
        starts.push(String(args.setId))
        return 'mock-attempt'
      default:
        throw new Error(`未预期的 IPC 调用 ${command}`)
    }
  }
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { __TAURI_INTERNALS__: { invoke } },
  })
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    assert.match(url, /^http:\/\/localhost:43210\//)
    const { messages } = JSON.parse(String(init?.body)) as {
      messages: Array<{ content: string }>
    }
    prompts.push(messages[1].content)
    const questions = outputs.shift()
    assert.ok(questions, '每次模拟模型调用都需要预设响应')
    const event = { choices: [{ delta: { content: JSON.stringify({ questions }) } }] }
    return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    })
  })

  const { startQuizRun, quizPort } = (await vite.ssrLoadModule(
    '/src/services/learning/quiz.ts',
  )) as typeof import('./quiz.ts')
  const { listQuiz } = (await vite.ssrLoadModule(
    '/src/lib/learning-api.ts',
  )) as typeof import('../../lib/learning-api.ts')
  assert.ok(quizPort)
  const registration = registry.register({
    slot: 'action.quiz',
    id: 'quiz-variant.test',
    contract: 1,
    value: createBuiltinQuizProvider(quizPort),
  })
  t.after(() => registration.dispose())

  t.beforeEach(() => {
    history = []
    cache = []
    outputs = []
    prompts = []
    writes = []
    starts = []
    quizLists = []
  })

  await t.test('已覆盖问法、旧题哈希和可用原文决定提示词与批写', async () => {
    history = [
      prior('q-original', 'definition'),
      prior('q-applied', 'application', { variant_of: 'q-original' }),
    ]
    cache = [prior('q-cache-1'), prior('q-cache-2'), prior('q-cache-3')]
    outputs = [
      [
        choice('HOW DOES THE OLD SYSTEM WORK?', { form: 'mechanism', variantOf: 'q-original' }),
        choice('已经给出的原题有哪些边界？', { form: 'counterexample', variant_of: 'q-original' }),
        choice('这道题指向另一条变式？', { form: 'comparison', variantOf: 'q-applied' }),
      ],
    ]

    const run = await startQuizRun(material)
    assert.deepEqual(quizLists, [
      { bookId: 'book', chapterId: null, entityId: 'entity', status: 'approved', limit: 200 },
    ])
    assert.equal(prompts.length, 1)
    assert.match(prompts[0], /本次要覆盖的问法：mechanism \/ counterexample \/ comparison/)
    assert.match(prompts[0], /\["q-original"\]/)
    assert.ok(prompts[0].includes(stemHash(oldStem, 'single_choice')))
    assert.ok(prompts[0].includes(stemHash(history[1].stem, 'single_choice')))
    assert.ok(prompts[0].includes(`参考 CFI：${anchor}\n`))
    assert.equal(run.reused, false)
    assert.equal(run.discarded, 2)
    assert.deepEqual(starts, [run.setId])
    assert.equal(run.session.questions[0].id, writes[0].questions[0].id)
    assert.equal(writes[0].questions.length, 1)
    assert.equal(writes[0].questions[0].form, 'counterexample')
    assert.equal(writes[0].questions[0].variantOf, 'q-original')
    assert.equal(writes[0].questions[0].entityId, 'entity')
    assert.deepEqual(writes[0].quality, {
      mode: 'quiz',
      accepted: 1,
      discarded: 2,
      reasons: ['题干与既有题目重复', '变式原题不在本次请求中'],
    })
  })

  await t.test('读取接受两种列名并保留旧题空值', async () => {
    cache = [
      prior('q-original'),
      prior('q-camel', 'mechanism', { variantOf: 'q-original', variant_of: 'q-other' }),
      prior('q-snake', 'application', { variant_of: 'q-original' }),
    ]
    const rows = await listQuiz({ bookId: 'book' })
    assert.deepEqual(
      rows.map(({ form, variantOf }) => [form, variantOf]),
      [
        [null, null],
        ['mechanism', 'q-original'],
        ['application', 'q-original'],
      ],
    )
  })

  await t.test('无原题保持首轮出题，已有完整缓存仍生成零次', async () => {
    outputs = [[choice('这是第一次出题？')]]
    await startQuizRun(material)
    assert.doesNotMatch(prompts[0], /本次是变式出题/)
    assert.equal(writes[0].questions[0].form, undefined)
    assert.equal(writes[0].questions[0].variantOf, undefined)

    cache = [prior('q-cache-1'), prior('q-cache-2'), prior('q-cache-3')]
    const cached = await startQuizRun(material)
    assert.equal(cached.reused, true)
    assert.equal(cached.session.questions.length, 3)
    assert.equal(prompts.length, 1)
    assert.equal(writes.length, 1)
  })

  await t.test('五种问法均已覆盖时直接复用可用题集', async () => {
    history = [
      prior('q-original', 'definition'),
      prior('q-mechanism', 'mechanism', { variantOf: 'q-original' }),
      prior('q-application', 'application', { variantOf: 'q-original' }),
      prior('q-counterexample', 'counterexample', { variantOf: 'q-original' }),
      prior('q-comparison', 'comparison', { variantOf: 'q-original' }),
    ]
    cache = history.slice(1, 4)
    const run = await startQuizRun(material)
    assert.equal(run.reused, true)
    assert.deepEqual(
      run.session.questions.map((question) => question.id),
      cache.map((row) => row.id),
    )
    assert.deepEqual(prompts, [])
    assert.deepEqual(writes, [])
  })

  await t.test('缺原题引用、问法已覆盖或材料越界的变式均不保存或开始作答', async () => {
    history = [prior('q-original', 'definition')]
    outputs = [
      [
        choice('没有原题引用的变式？', { form: 'mechanism' }),
        choice('问法已经覆盖的变式？', { form: 'definition', variantOf: 'q-original' }),
        choice('使用其他材料的变式？', {
          form: 'application',
          variantOf: 'q-original',
          sourceCfis: [otherAnchor],
        }),
      ],
    ]
    await assert.rejects(startQuizRun(material), /缺少原题 id.*问法不在本次请求中.*实体材料以外/)
    await assert.rejects(startQuizRun({ ...material, excerpts: [] }))
    assert.equal(prompts.length, 1)
    assert.deepEqual(writes, [])
    assert.deepEqual(starts, [])
  })

  await t.test('章末只剩一种问法时仍保留独立总结，缺总结时沿用一次重试', async () => {
    history = [
      prior('q-original', 'definition', { sourceCfis: ['epubcfi(/9/9)'] }),
      prior('q-1', 'mechanism', { variantOf: 'q-original' }),
      prior('q-2', 'application', { variantOf: 'q-original' }),
      prior('q-3', 'counterexample', { variantOf: 'q-original' }),
    ]
    const comparison = choice('这两个观点有什么区别？', {
      form: 'comparison',
      variantOf: 'q-original',
    })
    outputs = [
      [comparison],
      [
        comparison,
        {
          type: 'summary',
          stem: '请用一句话总结本章。',
          rubric: ['要点甲', '要点乙'],
          sourceCfis: [otherAnchor],
        },
      ],
    ]
    const run = await startQuizRun(
      { ...material, concept: { ...material.concept!, sourceCfis: [anchor] } },
      { mode: 'chapter_check' },
    )
    assert.equal(prompts.length, 2)
    assert.match(prompts[0], /章末总结题另计/)
    assert.match(prompts[0], /本次要覆盖的问法：comparison\n/)
    assert.match(prompts[1], /重试要求/)
    assert.deepEqual(
      run.session.questions.map((question) => question.type),
      ['summary', 'single_choice'],
    )
    assert.deepEqual(
      writes[0].questions.map((question) => question.variantOf),
      ['q-original', undefined],
    )
  })
})

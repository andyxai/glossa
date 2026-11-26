import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BUILTIN_FSRS_ID,
  BUILTIN_QUIZ_ID,
  createBuiltinQuizProvider,
  createBuiltinReviewScheduler,
} from './providers.ts'
import { stemHash } from './quiz/contracts.ts'
import type { ReviewCardState } from './review/fsrs.ts'

const request = {
  bookId: 'b1',
  chapterId: 'c1',
  bookTitle: '测试书',
  chapterTitle: '第一章',
  conceptName: '晒太阳',
  definition: '猫喜欢在窗台晒太阳。',
  points: ['窗台', '阳光'],
  excerpts: [{ cfi: 'epubcfi(/6/2)', text: '猫在窗台上晒太阳。' }],
  count: 3,
  difficulty: 'standard' as const,
  model: 'test-model',
  validCfis: new Set(['epubcfi(/6/2)']),
}

test('quiz provider drops questions with unresolvable anchors', async () => {
  const provider = createBuiltinQuizProvider({
    generate: async () => ({
      questions: [
        {
          type: 'single_choice',
          stem: '猫在哪里晒太阳？',
          options: ['窗台', '地板', '屋顶', '水里'],
          answerIndex: 0,
          explanation: '原文写明窗台。',
          sourceCfis: ['epubcfi(/6/2)'],
        },
        {
          type: 'single_choice',
          stem: '另一道题在哪里？',
          options: ['甲', '乙', '丙', '丁'],
          answerIndex: 1,
          explanation: '锚点不存在。',
          sourceCfis: ['epubcfi(/9/9)'],
        },
      ],
    }),
  })
  const result = await provider.generate(request)
  assert.equal(provider.id, BUILTIN_QUIZ_ID)
  assert.equal(result.accepted.length, 1)
  assert.equal(result.discarded.length, 1)
  assert.ok(result.discarded[0].reasons.some((reason) => reason.includes('锚点无法解析')))
})

test('quiz provider rejects out-of-range counts', async () => {
  const provider = createBuiltinQuizProvider({ generate: async () => ({ questions: [] }) })
  await assert.rejects(() => provider.generate({ ...request, count: 0 }), /1–20/)
})

const choice = (stem: string) => ({
  type: 'single_choice',
  stem,
  options: ['甲', '乙', '丙', '丁'],
  answerIndex: 0,
  explanation: '原文支持。',
  sourceCfis: ['epubcfi(/6/2)'],
})

test('chapter check retries once when summary question is missing', async () => {
  let calls = 0
  const retryNotes: string[] = []
  const provider = createBuiltinQuizProvider({
    generate: async (input) => {
      calls += 1
      if (input.retryNote) retryNotes.push(input.retryNote)
      if (calls === 1) {
        return { questions: [choice('第一题？'), choice('第二题？'), choice('第三题？')] }
      }
      return {
        questions: [
          choice('第一题？'),
          choice('第二题？'),
          {
            type: 'summary',
            stem: '用一句话总结本章核心论点。',
            rubric: ['点出核心论点', '用自己的话概括'],
            sourceCfis: ['epubcfi(/6/2)'],
          },
        ],
      }
    },
  })
  const result = await provider.generate({ ...request, includeSummary: true })
  assert.equal(calls, 2)
  assert.match(retryNotes[0] ?? '', /summary/)
  assert.ok(result.accepted.some((item) => item.type === 'summary'))
})

test('summary question without rubric is discarded', async () => {
  const provider = createBuiltinQuizProvider({
    generate: async () => ({
      questions: [
        {
          type: 'summary',
          stem: '用一句话总结本章核心论点。',
          sourceCfis: ['epubcfi(/6/2)'],
        },
      ],
    }),
  })
  const result = await provider.generate({ ...request, includeSummary: true })
  assert.equal(result.accepted.length, 0)
  assert.ok(result.discarded[0].reasons.some((reason) => reason.includes('2–4 条评分要点')))
})

test('quiz provider filters variants by avoidStemHashes, form and variantOf', async () => {
  const oldStem = '猫在哪里晒太阳？'
  const variant = {
    entityId: 'e1',
    name: '晒太阳',
    definition: '猫喜欢在窗台晒太阳。',
    points: ['窗台', '阳光'],
    forms: ['definition' as const, 'counterexample' as const],
    avoidStemHashes: [stemHash(oldStem, 'single_choice')],
    sourceCfis: ['epubcfi(/6/2)'],
  }
  const provider = createBuiltinQuizProvider({
    generate: async () => ({
      questions: [
        {
          ...choice('以下哪项不是猫晒太阳的地点？'),
          form: 'counterexample',
          variantOf: 'q-original',
        },
        { ...choice('晒太阳的定义是什么？'), form: 'definition', variantOf: 'q-original' },
        { ...choice('又一道定义题？'), form: 'definition', variantOf: 'q-original' },
        { ...choice(oldStem), form: 'application', variantOf: 'q-original' },
        { ...choice('指向不存在原题的变式？'), form: 'comparison', variantOf: 'q-ghost' },
        { ...choice('未知问法的题？'), form: 'analogy', variantOf: 'q-original' },
      ],
    }),
  })
  const result = await provider.generate({
    ...request,
    count: 6,
    variants: [variant],
    originalQuestionIds: ['q-original'],
  })
  assert.equal(result.accepted.length, 2)
  assert.deepEqual(
    result.accepted.map((item) => item.form),
    ['counterexample', 'definition'],
  )
  assert.ok(result.accepted.every((item) => item.variantOf === 'q-original'))
  assert.ok(
    result.discarded.some((item) => item.reasons.some((reason) => reason.includes('既有题目重复'))),
  )
  assert.ok(
    result.discarded.some((item) => item.reasons.some((reason) => reason.includes('问法重复'))),
  )
  assert.ok(
    result.discarded.some((item) => item.reasons.some((reason) => reason.includes('变式原题'))),
  )
  assert.ok(
    result.discarded.some((item) => item.reasons.some((reason) => reason.includes('未知问法'))),
  )
})

test('旧请求（不传 variants）仍接受不带 form 的题', async () => {
  const provider = createBuiltinQuizProvider({
    generate: async () => ({ questions: [choice('猫在哪里晒太阳？'), choice('猫喜欢什么？')] }),
  })
  const result = await provider.generate(request)
  assert.equal(result.accepted.length, 2)
  assert.ok(
    result.accepted.every((item) => item.form === undefined && item.variantOf === undefined),
  )
})

test('builtin scheduler is deterministic and first correct is due next day', () => {
  const scheduler = createBuiltinReviewScheduler()
  const now = 1_700_000_000_000
  const card = scheduler.create(now)
  const first = scheduler.schedule({ state: card, rating: 'remembered', now })
  assert.equal(scheduler.id, BUILTIN_FSRS_ID)
  assert.equal(first.card.due, now + 86_400_000)
  assert.equal(first.card.scheduledDays, 1)

  const again = scheduler.schedule({ state: card, rating: 'remembered', now })
  assert.deepEqual(again, first)
})

test('builtin scheduler applies declared retention overrides', () => {
  const now = 1_700_000_000_000
  const state: ReviewCardState = {
    due: now,
    stability: 10,
    difficulty: 5,
    elapsedDays: 10,
    scheduledDays: 10,
    learningSteps: 0,
    reps: 3,
    lapses: 0,
    state: 'review',
    lastReview: now - 10 * 86_400_000,
  }
  const lenient = createBuiltinReviewScheduler({ desiredRetention: 0.7 })
  const strict = createBuiltinReviewScheduler({ desiredRetention: 0.95 })
  const lax = lenient.schedule({ state, rating: 'remembered', now })
  const tight = strict.schedule({ state, rating: 'remembered', now })
  assert.ok(tight.card.scheduledDays < lax.card.scheduledDays)
})

test('builtin scheduler reads dynamic overrides on every schedule', () => {
  const now = 1_700_000_000_000
  const state: ReviewCardState = {
    due: now,
    stability: 10,
    difficulty: 5,
    elapsedDays: 10,
    scheduledDays: 10,
    learningSteps: 0,
    reps: 3,
    lapses: 0,
    state: 'review',
    lastReview: now - 10 * 86_400_000,
  }
  let retention = 0.7
  const scheduler = createBuiltinReviewScheduler(() => ({ desiredRetention: retention }))
  const lax = scheduler.schedule({ state, rating: 'remembered', now })
  retention = 0.95
  const tight = scheduler.schedule({ state, rating: 'remembered', now })
  assert.ok(tight.card.scheduledDays < lax.card.scheduledDays)
})

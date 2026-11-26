import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  answerQuestion,
  chapterCheckQuestions,
  createQuizSession,
  currentQuestion,
  finishQuizSession,
  goToQuestion,
  itemStatus,
  nextQuestion,
  shouldOfferChapterCheck,
  skipCurrent,
  sourceAnchor,
  summarizeQuiz,
  type QuizSessionQuestion,
} from './session.ts'

const questions: QuizSessionQuestion[] = [
  {
    id: 'q1',
    type: 'single_choice',
    stem: '熵是什么？',
    options: ['甲', '乙', '丙', '丁'],
    answerIndex: 1,
    sourceCfis: ['epubcfi(/6/2)'],
  },
  {
    id: 'q2',
    type: 'single_choice',
    stem: '熵减需要什么？',
    options: ['甲', '乙', '丙', '丁'],
    answerIndex: 2,
    sourceCfis: ['epubcfi(/6/4)'],
  },
  { id: 'q3', type: 'summary', stem: '用一句话总结', sourceCfis: ['epubcfi(/6/6)'] },
]

const session = () => createQuizSession({ attemptId: 'a1', mode: 'quiz', questions, now: 1_000 })

const answer = (correct?: boolean) => ({
  response: { answerIndex: 1 },
  correct,
  answeredAt: 0,
})

test('没有来源的题目不能进入检验', () => {
  assert.throws(() =>
    createQuizSession({
      attemptId: 'a1',
      mode: 'quiz',
      questions: [{ ...questions[0], sourceCfis: [] }],
      now: 1_000,
    }),
  )
})

test('跳回原文再回来，题号与已答状态都保留', () => {
  let state = answerQuestion(session(), 'q1', answer(false), 1_100)
  state = nextQuestion(state)
  assert.equal(currentQuestion(state)?.id, 'q2')
  state = goToQuestion(state, 0)
  assert.equal(currentQuestion(state)?.id, 'q1')
  assert.equal(itemStatus(state, 'q1'), 'incorrect')
  assert.deepEqual(state.answers.q1?.response, { answerIndex: 1 })
})

test('重复作答同一题不覆盖第一次结果', () => {
  let state = answerQuestion(session(), 'q1', answer(true), 1_100)
  state = answerQuestion(state, 'q1', answer(false), 1_200)
  assert.equal(itemStatus(state, 'q1'), 'correct')
})

test('跳过的题记状态并前进，不产生对错', () => {
  let state = skipCurrent(session(), 1_100)
  assert.equal(itemStatus(state, 'q1'), 'skipped')
  assert.equal(currentQuestion(state)?.id, 'q2')
})

test('小结区分对错、跳过与未答', () => {
  let state = answerQuestion(session(), 'q1', answer(true), 1_100)
  state = answerQuestion(state, 'q2', answer(false), 1_200)
  const summary = summarizeQuiz(state)
  assert.deepEqual(
    {
      correct: summary.correct,
      incorrect: summary.incorrect,
      skipped: summary.skipped,
      unanswered: summary.unanswered,
      firstWrongIndex: summary.firstWrongIndex,
    },
    { correct: 1, incorrect: 1, skipped: 0, unanswered: 1, firstWrongIndex: 1 },
  )
  assert.deepEqual(summary.wrongQuestionIds, ['q2'])
})

test('结束后的会话拒绝继续作答', () => {
  const done = finishQuizSession(session(), 2_000)
  assert.throws(() => answerQuestion(done, 'q1', answer(true), 2_100))
})

test('错题锚点取第一个非空来源', () => {
  assert.equal(sourceAnchor(questions[0]), 'epubcfi(/6/2)')
  assert.equal(sourceAnchor({ ...questions[0], sourceCfis: ['  '] }), null)
})

test('章末第一题恒为 summary，且不随输入顺序改变', () => {
  for (let i = 0; i < 20; i += 1) {
    const offset = i % questions.length
    const rotated = [...questions.slice(offset), ...questions.slice(0, offset)]
    const picked = chapterCheckQuestions(rotated)
    assert.equal(picked[0]?.type, 'summary')
    assert.equal(picked.missingSummary, false)
    const choiceIds = rotated
      .filter((question) => question.type === 'single_choice')
      .slice(0, 2)
      .map((question) => question.id)
    assert.deepEqual(
      picked.slice(1).map((question) => question.id),
      choiceIds,
    )
    assert.deepEqual(picked.map((question) => question.id).sort(), ['q1', 'q2', 'q3'])
  }
})

test('总结原本在末尾或中间，也提到第一题', () => {
  const summaryMiddle = [questions[0], questions[2], questions[1]]
  assert.deepEqual(
    chapterCheckQuestions(summaryMiddle).map((question) => question.id),
    ['q3', 'q1', 'q2'],
  )
  assert.deepEqual(
    chapterCheckQuestions([...questions].reverse()).map((question) => question.id),
    ['q3', 'q2', 'q1'],
  )
})

test('无 summary 时退回纯选择题并标记 missingSummary', () => {
  const choicesOnly = questions.filter((question) => question.type === 'single_choice')
  const picked = chapterCheckQuestions(choicesOnly)
  assert.equal(picked.missingSummary, true)
  assert.deepEqual(
    picked.map((question) => question.id),
    ['q1', 'q2'],
  )
  assert.ok(picked.every((question) => question.type === 'single_choice'))
  const empty = chapterCheckQuestions([])
  assert.equal(empty.missingSummary, true)
  assert.equal(empty.length, 0)
})

test('跳过总结不阻塞后面的两道选择题', () => {
  const picked = chapterCheckQuestions(questions)
  let state = createQuizSession({
    attemptId: 'a2',
    mode: 'chapter_check',
    questions: picked,
    now: 1_000,
  })
  state = skipCurrent(state, 1_100)
  assert.equal(currentQuestion(state)?.type, 'single_choice')
  assert.equal(itemStatus(state, 'q3'), 'skipped')
  state = answerQuestion(state, 'q1', answer(true), 1_200)
  state = answerQuestion(state, 'q2', answer(false), 1_300)
  state = finishQuizSession(state, 1_400)
  const summary = summarizeQuiz(state)
  assert.deepEqual(
    {
      total: summary.total,
      correct: summary.correct,
      incorrect: summary.incorrect,
      skipped: summary.skipped,
      unanswered: summary.unanswered,
    },
    { total: 3, correct: 1, incorrect: 1, skipped: 1, unanswered: 0 },
  )
  assert.equal(state.status, 'completed')
})

test('章末关卡只在 EPUB/TXT 章节完成且未处理时出现', () => {
  assert.equal(shouldOfferChapterCheck({ format: 'epub', chapterFinished: true }), true)
  assert.equal(shouldOfferChapterCheck({ format: 'pdf', chapterFinished: true }), false)
  assert.equal(shouldOfferChapterCheck({ format: 'txt', chapterFinished: false }), false)
  assert.equal(
    shouldOfferChapterCheck({ format: 'epub', chapterFinished: true, existingStatus: 'skipped' }),
    false,
  )
})

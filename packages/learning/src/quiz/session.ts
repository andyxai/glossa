/**
 * 检验会话状态机：题目顺序、作答记录、跳回原文与小结。
 *
 * 会话只记状态，不写数据库；作答提交与证据落库由 app 层调用 learning-api。
 * 错题与跳过的题不会被移除，跳回原文再回来时题号与已答状态都还在。
 */
import type { QuestionType } from './contracts.ts'

export type QuizMode = 'quiz' | 'chapter_check' | 'review'
export type QuizSessionStatus = 'active' | 'completed'
export type QuizItemStatus = 'unanswered' | 'correct' | 'incorrect' | 'skipped'

export interface QuizSessionQuestion {
  id: string
  type: QuestionType
  stem: string
  options?: string[]
  answerIndex?: number
  explanation?: string
  rubric?: string[]
  sourceCfis: string[]
}

export interface QuizAnswerState {
  response: unknown
  correct?: boolean
  score?: number
  confidence?: number
  rubric?: unknown
  answeredAt: number
}

export interface QuizSession {
  attemptId: string
  mode: QuizMode
  questions: QuizSessionQuestion[]
  index: number
  answers: Record<string, QuizAnswerState>
  skipped: string[]
  status: QuizSessionStatus
  startedAt: number
  completedAt?: number
}

const assertTime = (now: number) => {
  if (!Number.isFinite(now) || now <= 0) throw new Error('时间必须是正数毫秒时间戳')
}

export interface CreateQuizSessionInput {
  attemptId: string
  mode: QuizMode
  questions: QuizSessionQuestion[]
  now: number
}

export function createQuizSession(input: CreateQuizSessionInput): QuizSession {
  if (!input.attemptId.trim()) throw new Error('缺少作答 id')
  assertTime(input.now)
  if (input.questions.length === 0) throw new Error('没有可作答的题目')
  const ids = new Set<string>()
  for (const question of input.questions) {
    if (!question.id.trim()) throw new Error('题目 id 不能为空')
    if (ids.has(question.id)) throw new Error(`题目 id 重复：${question.id}`)
    ids.add(question.id)
    if (!question.stem.trim()) throw new Error(`题目 ${question.id} 缺少题干`)
    if (question.sourceCfis.length === 0) {
      throw new Error(`题目 ${question.id} 没有可解析来源，不能进入检验`)
    }
  }
  return {
    attemptId: input.attemptId,
    mode: input.mode,
    questions: input.questions,
    index: 0,
    answers: {},
    skipped: [],
    status: 'active',
    startedAt: input.now,
  }
}

export function currentQuestion(session: QuizSession): QuizSessionQuestion | null {
  return session.questions[session.index] ?? null
}

export function itemStatus(session: QuizSession, questionId: string): QuizItemStatus {
  if (session.skipped.includes(questionId)) return 'skipped'
  const answer = session.answers[questionId]
  if (!answer) return 'unanswered'
  return answer.correct === true ? 'correct' : answer.correct === false ? 'incorrect' : 'unanswered'
}

export function answerQuestion(
  session: QuizSession,
  questionId: string,
  answer: QuizAnswerState,
  now: number,
): QuizSession {
  assertTime(now)
  if (session.status !== 'active') throw new Error('检验已结束，不能继续作答')
  if (!session.questions.some((question) => question.id === questionId)) {
    throw new Error('题目不属于本次检验')
  }
  if (session.answers[questionId]) return session
  return {
    ...session,
    answers: { ...session.answers, [questionId]: { ...answer, answeredAt: now } },
  }
}

/** 跳过只记状态并前进一步，不做对错判断，也不会自动生成掌握度证据。 */
export function skipCurrent(session: QuizSession, now: number): QuizSession {
  assertTime(now)
  if (session.status !== 'active') throw new Error('检验已结束，不能跳过')
  const question = currentQuestion(session)
  if (!question) return session
  return {
    ...session,
    skipped: session.skipped.includes(question.id)
      ? session.skipped
      : [...session.skipped, question.id],
    index: Math.min(session.index + 1, session.questions.length - 1),
  }
}

/** 跳回原文后再回来：只改题号，作答与跳过状态都保留。 */
export function goToQuestion(session: QuizSession, index: number): QuizSession {
  if (!Number.isInteger(index) || index < 0 || index >= session.questions.length) {
    throw new Error('题号越界')
  }
  return { ...session, index }
}

export function nextQuestion(session: QuizSession): QuizSession {
  if (session.index >= session.questions.length - 1) return session
  return { ...session, index: session.index + 1 }
}

export function finishQuizSession(session: QuizSession, now: number): QuizSession {
  assertTime(now)
  if (session.status === 'completed') return session
  return { ...session, status: 'completed', completedAt: now }
}

export interface QuizSummary {
  total: number
  correct: number
  incorrect: number
  skipped: number
  unanswered: number
  wrongQuestionIds: string[]
  firstWrongIndex: number
}

export function summarizeQuiz(session: QuizSession): QuizSummary {
  let correct = 0
  let incorrect = 0
  let skipped = 0
  let unanswered = 0
  const wrongQuestionIds: string[] = []
  let firstWrongIndex = -1
  session.questions.forEach((question, index) => {
    const status = itemStatus(session, question.id)
    if (status === 'correct') correct += 1
    else if (status === 'incorrect') {
      incorrect += 1
      wrongQuestionIds.push(question.id)
      if (firstWrongIndex < 0) firstWrongIndex = index
    } else if (status === 'skipped') skipped += 1
    else unanswered += 1
  })
  return {
    total: session.questions.length,
    correct,
    incorrect,
    skipped,
    unanswered,
    wrongQuestionIds,
    firstWrongIndex,
  }
}

/** 错题「回原文看看」的目标：题目来源里的第一个 CFI。 */
export function sourceAnchor(question: QuizSessionQuestion): string | null {
  const cfi = question.sourceCfis.find((entry) => entry.trim())
  return cfi?.trim() ?? null
}

/**
 * 章末关卡取 1 句总结 + 2 道选择，总结恒在首位，与输入顺序无关。
 * 缺总结时退回纯选择题，并用 `missingSummary` 明示，不假装有总结题。
 * PDF 不发章节完成事件，因此不提供章末关卡。
 */
export type ChapterCheckSelection = QuizSessionQuestion[] & { missingSummary: boolean }

export function chapterCheckQuestions(questions: QuizSessionQuestion[]): ChapterCheckSelection {
  const choices = questions.filter((question) => question.type === 'single_choice').slice(0, 2)
  const summary = questions.find((question) => question.type === 'summary')
  const picked = summary ? [summary, ...choices] : choices
  const result = (picked.length > 0 ? picked : questions.slice(0, 3)) as ChapterCheckSelection
  result.missingSummary = summary === undefined
  return result
}

export interface ChapterCheckGate {
  format: 'epub' | 'txt' | 'pdf' | string
  chapterFinished: boolean
  existingStatus?: 'pending' | 'shown' | 'skipped' | 'completed'
}

export function shouldOfferChapterCheck(gate: ChapterCheckGate): boolean {
  if (gate.format === 'pdf') return false
  if (!gate.chapterFinished) return false
  return gate.existingStatus === undefined || gate.existingStatus === 'pending'
}

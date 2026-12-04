/**
 * 费曼工作台的状态机：草稿随时保留，评分与报告在完成时才产生。
 * 五维固定为定义 / 机制 / 边界 / 反例 / 关联；漏洞清单是报告输出，不是第六维。
 */

export const FEYNMAN_DIMENSIONS = [
  'definition',
  'mechanism',
  'boundary',
  'counterexample',
  'connection',
] as const

export type FeynmanDimension = (typeof FEYNMAN_DIMENSIONS)[number]
export type FeynmanStatus = 'draft' | 'active' | 'paused' | 'completed'

export const FEYNMAN_RUBRIC_VERSION = 1

export interface FeynmanTurn {
  id: string
  role: 'user' | 'assistant'
  content: string
  dimension?: FeynmanDimension
  createdAt: number
}

export type FeynmanCoverage = Record<FeynmanDimension, number>

export interface FeynmanSession {
  id: string
  bookId: string
  entityId: string
  status: FeynmanStatus
  draft: string
  turns: FeynmanTurn[]
  coverage: FeynmanCoverage
  rubricVersion: number
  promptVersion: number
  createdAt: number
  updatedAt: number
  completedAt?: number
}

const emptyCoverage = (): FeynmanCoverage => ({
  definition: 0,
  mechanism: 0,
  boundary: 0,
  counterexample: 0,
  connection: 0,
})

const assertTime = (now: number) => {
  if (!Number.isFinite(now) || now <= 0) throw new Error('时间必须是正数毫秒时间戳')
}

export interface CreateFeynmanInput {
  id: string
  bookId: string
  entityId: string
  now: number
  promptVersion?: number
}

export function createFeynmanSession(input: CreateFeynmanInput): FeynmanSession {
  if (!input.id.trim()) throw new Error('费曼会话 id 不能为空')
  if (!input.bookId.trim()) throw new Error('缺少 bookId')
  if (!input.entityId.trim()) throw new Error('缺少 entityId')
  assertTime(input.now)
  return {
    id: input.id,
    bookId: input.bookId,
    entityId: input.entityId,
    status: 'draft',
    draft: '',
    turns: [],
    coverage: emptyCoverage(),
    rubricVersion: FEYNMAN_RUBRIC_VERSION,
    promptVersion: input.promptVersion ?? 1,
    createdAt: input.now,
    updatedAt: input.now,
  }
}

function transition(
  session: FeynmanSession,
  from: readonly FeynmanStatus[],
  to: FeynmanStatus,
  now: number,
): FeynmanSession {
  assertTime(now)
  if (!from.includes(session.status)) {
    throw new Error(`费曼会话不能从 ${session.status} 变为 ${to}`)
  }
  return {
    ...session,
    status: to,
    updatedAt: now,
    completedAt: to === 'completed' ? now : session.completedAt,
  }
}

export function startFeynman(session: FeynmanSession, now: number): FeynmanSession {
  return transition(session, ['draft', 'paused'], 'active', now)
}

export function pauseFeynman(session: FeynmanSession, now: number): FeynmanSession {
  return transition(session, ['active'], 'paused', now)
}

export function resumeFeynman(session: FeynmanSession, now: number): FeynmanSession {
  return transition(session, ['paused'], 'active', now)
}

export function updateDraft(session: FeynmanSession, draft: string, now: number): FeynmanSession {
  assertTime(now)
  if (session.status === 'completed') throw new Error('已完成的费曼会话不能再改草稿')
  return { ...session, draft, updatedAt: now }
}

export function appendFeynmanTurn(session: FeynmanSession, turn: FeynmanTurn): FeynmanSession {
  if (session.status !== 'active') throw new Error('只有 active 会话可以追加轮次')
  if (!turn.id.trim() || !turn.content.trim()) throw new Error('轮次 id 与内容不能为空')
  if (!Number.isFinite(turn.createdAt) || turn.createdAt <= 0) {
    throw new Error('轮次时间必须是正数毫秒时间戳')
  }
  return {
    ...session,
    turns: [...session.turns, turn],
    updatedAt: Math.max(session.updatedAt, turn.createdAt),
  }
}

export function updateCoverage(
  session: FeynmanSession,
  coverage: Partial<FeynmanCoverage>,
  now: number,
): FeynmanSession {
  assertTime(now)
  if (session.status === 'completed') throw new Error('已完成的费曼会话不能再改覆盖度')
  if (!['draft', 'active', 'paused'].includes(session.status)) {
    throw new Error(`当前状态 ${session.status} 不能更新覆盖度`)
  }
  const next = { ...session.coverage }
  for (const dimension of FEYNMAN_DIMENSIONS) {
    const value = coverage[dimension]
    if (value === undefined) continue
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      throw new Error(`维度 ${dimension} 的覆盖度必须在 0..100`)
    }
    next[dimension] = value
  }
  return { ...session, coverage: next, updatedAt: now }
}

export function completeFeynman(session: FeynmanSession, now: number): FeynmanSession {
  if (!session.draft.trim()) throw new Error('空讲述不能完成评分')
  if (!['active', 'paused'].includes(session.status)) {
    throw new Error(`费曼会话不能从 ${session.status} 完成`)
  }
  return transition(session, ['active', 'paused'], 'completed', now)
}

export function coveredDimensions(session: FeynmanSession, threshold = 60): FeynmanDimension[] {
  return FEYNMAN_DIMENSIONS.filter((dimension) => session.coverage[dimension] >= threshold)
}

export function missingDimensions(session: FeynmanSession, threshold = 60): FeynmanDimension[] {
  return FEYNMAN_DIMENSIONS.filter((dimension) => session.coverage[dimension] < threshold)
}

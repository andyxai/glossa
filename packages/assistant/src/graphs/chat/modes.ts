/**
 * 问答模式状态：苏格拉底轮次与费曼五维位置。
 *
 * 推进规则是确定的，不交给模型判断：
 * - 苏格拉底每轮加一，到上限后转为收口回答；用户要直答当轮退出引导。
 * - 费曼维持一个当前维度，用户讲完一维才推进；提问或卡住留在当前维度。
 *
 * 状态每轮由 commit 写回 `assistant_sessions.mode_state_json`，
 * 下一轮 ingest 读回。图检查点只管本次运行，不承担模式进度。
 */
import type { ChatMode } from './state.ts'
import {
  SOCRATIC_MAX_ROUNDS,
  createSocraticState,
  socraticTurn as socraticKernel,
  FEYNMAN_DIMENSIONS,
  DIMENSION_LABELS,
  type FeynmanDimension,
  type SocraticState,
} from '@glossa/learning'

// 苏格拉底轮次/提示档位内核与费曼五维词表收敛到 @glossa/learning：一份内核，两种投影。
// 本文件只保留「自然语言 → typed input 适配 + 对话引导投影」；打分证据投影在 learning。
// 费曼顺序维度步进是对话投影专属（learning 工作台按覆盖度打分，无第二消费者），故留在此处。
export { SOCRATIC_MAX_ROUNDS, FEYNMAN_DIMENSIONS, type FeynmanDimension }

export const FEYNMAN_LABELS: Record<FeynmanDimension, string> = DIMENSION_LABELS

export interface SocraticModeState {
  kind: 'socratic'
  round: number
  maxRounds: number
  hintLevel: number
  status: 'guiding' | 'concluded'
}

export interface FeynmanModeState {
  kind: 'feynman'
  dimension: FeynmanDimension
  completed: FeynmanDimension[]
}

export type ChatModeState = SocraticModeState | FeynmanModeState

/** 「直接告诉我」「别问了」：当轮退出引导，不改写已存轮次。 */
const DIRECT_REQUEST =
  /(直接(告诉|说|给|答)|别问|不要问|不用问|给我答案|告诉我答案|说答案|just tell|give me the answer)/i

/** 「不知道」「卡住了」：苏格拉底提高提示档位。 */
const STUCK = /(不知道|不会|不太会|不懂|不太懂|没思路|想不出|卡住|stuck)/i

/** 停止费曼讲述：收尾，不再推进维度。 */
const STOP = /^(停止|结束|不讲了|到这里|先这样|stop|done)[\s!！。.？?]*$/i

/** 用户这一轮是在问问题，不是在讲；费曼留在当前维度。 */
const QUESTION =
  /[？?]\s*$|^\s*(?:为什么|怎么|如何|什么|是不是|能否|可否|可以.*吗|what\b|why\b|how\b)/i

const clampHints = (value: number): number =>
  Number.isFinite(value) ? Math.max(0, Math.min(2, Math.trunc(value))) : 0

const cleanDimensions = (value: unknown): FeynmanDimension[] => {
  if (!Array.isArray(value)) return []
  const seen = new Set(
    value.filter((item): item is FeynmanDimension =>
      FEYNMAN_DIMENSIONS.includes(item as FeynmanDimension),
    ),
  )
  return FEYNMAN_DIMENSIONS.filter((dimension) => seen.has(dimension))
}

/** 读回的 JSON 可能是旧版本或脏数据；不合规就丢弃，当新会话开始。 */
export function parseModeState(value: unknown): ChatModeState | undefined {
  let parsed = value
  if (typeof parsed === 'string') {
    if (!parsed.trim()) return undefined
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return undefined
    }
  }
  if (!parsed || typeof parsed !== 'object') return undefined
  const record = parsed as Record<string, unknown>
  if (record.kind === 'socratic') {
    const round = Number(record.round)
    const maxRounds = Number(record.maxRounds)
    if (!Number.isInteger(round) || round < 1) return undefined
    if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 5) return undefined
    return {
      kind: 'socratic',
      round: Math.min(round, maxRounds),
      maxRounds,
      hintLevel: clampHints(Number(record.hintLevel)),
      status: record.status === 'concluded' ? 'concluded' : 'guiding',
    }
  }
  if (record.kind === 'feynman') {
    if (!FEYNMAN_DIMENSIONS.includes(record.dimension as FeynmanDimension)) {
      return undefined
    }
    return {
      kind: 'feynman',
      dimension: record.dimension as FeynmanDimension,
      completed: cleanDimensions(record.completed),
    }
  }
  return undefined
}

export interface ModeTurnInput {
  mode: ChatMode
  prior?: ChatModeState
  query: string
}

export interface ModeTurn {
  /** 本轮实际使用的模式；直答请求与模式完成后会切换。 */
  mode: ChatMode
  /** 供本轮提示拼装的状态。 */
  current?: ChatModeState
  /** 本轮结束后写回会话的状态；undefined 表示不改写。 */
  next?: ChatModeState
}

function socraticTurn(prior: ChatModeState | undefined, query: string): ModeTurn {
  const state = prior?.kind === 'socratic' ? prior : undefined
  const base = createSocraticState(state?.maxRounds ?? SOCRATIC_MAX_ROUNDS)
  const kernelState: SocraticState = state
    ? {
        ...base,
        round: state.round,
        hintLevel: state.hintLevel,
        status: state.status === 'concluded' ? 'concluded' : 'guiding',
      }
    : base
  const kind = DIRECT_REQUEST.test(query) ? 'ask_direct' : STUCK.test(query) ? 'stuck' : 'reply'
  const result = socraticKernel(kernelState, { kind, content: query })
  // 助手投影：超出上限当轮即直答（内核在 round==maxRounds 收口、下一轮才直答）。
  if (result.state.mode === 'direct' || result.state.round > result.state.maxRounds) {
    return { mode: 'direct' }
  }
  const next: SocraticModeState = {
    kind: 'socratic',
    round: result.state.round,
    maxRounds: result.state.maxRounds,
    hintLevel: clampHints(result.state.hintLevel),
    status: result.state.status === 'concluded' ? 'concluded' : 'guiding',
  }
  return { mode: 'socratic', current: next, next }
}

function feynmanTurn(prior: ChatModeState | undefined, query: string): ModeTurn {
  if (DIRECT_REQUEST.test(query) || STOP.test(query)) return { mode: 'direct' }
  const state = prior?.kind === 'feynman' ? prior : undefined
  if (!state) {
    const initial: FeynmanModeState = {
      kind: 'feynman',
      dimension: 'definition',
      completed: [],
    }
    return { mode: 'feynman', current: initial, next: initial }
  }
  if (state.completed.length >= FEYNMAN_DIMENSIONS.length) {
    return { mode: 'direct', current: state, next: state }
  }
  // 用户在问概念或说卡住，不算讲完，本轮仍停在这个维度。
  if (QUESTION.test(query) || STUCK.test(query)) {
    return { mode: 'feynman', current: state, next: state }
  }
  const completed = cleanDimensions([...state.completed, state.dimension])
  const nextDimension = FEYNMAN_DIMENSIONS.find((dimension) => !completed.includes(dimension))
  if (!nextDimension) {
    const finished: FeynmanModeState = {
      kind: 'feynman',
      dimension: state.dimension,
      completed,
    }
    return { mode: 'direct', current: finished, next: finished }
  }
  const current: FeynmanModeState = {
    kind: 'feynman',
    dimension: nextDimension,
    completed,
  }
  return { mode: 'feynman', current, next: current }
}

export function resolveModeTurn(input: ModeTurnInput): ModeTurn {
  const query = input.query.trim()
  if (input.mode === 'socratic') return socraticTurn(input.prior, query)
  if (input.mode === 'feynman') return feynmanTurn(input.prior, query)
  return { mode: 'direct' }
}

function socraticBlock(state: SocraticModeState): string {
  if (state.status === 'concluded') {
    return [
      '苏格拉底模式已到最后一轮：给出完整答案，收束前面几轮的推理。',
      '不要再提问；指出用户已经说对的部分，再补上缺的环节。',
    ].join('\n')
  }
  const hint =
    state.hintLevel >= 2
      ? '提示已经接近答案，可以用二选一或填空题收口。'
      : state.hintLevel === 1
        ? '给一个具体线索，再问一个能推进的问题。'
        : '先给一个轻提示，再问一个开放问题。'
  return [
    `苏格拉底模式：当前第 ${state.round} 轮，最多 ${state.maxRounds} 轮。`,
    '这一轮只提一个问题，不要给出答案或完整解释；只针对用户推理中的一步。',
    hint,
    '用户说「直接告诉我」时不必再问，直接回答。',
  ].join('\n')
}

function feynmanBlock(state: FeynmanModeState): string {
  const label = FEYNMAN_LABELS[state.dimension]
  const done = state.completed.length
    ? state.completed.map((dimension) => FEYNMAN_LABELS[dimension]).join(' → ')
    : '（还没有完成任何维度）'
  return [
    '费曼模式：用户正在用自己的话讲这个概念。',
    `五个维度顺序：${FEYNMAN_DIMENSIONS.map((dimension) => FEYNMAN_LABELS[dimension]).join(' → ')}。`,
    `本轮只推进「${label}」：先判断用户上一轮是否讲清楚，再围绕这一维追问一个问题；不要替用户讲，也不要展开其他维度。`,
    `已完成：${done}。`,
    '用户问概念时先简短回答，再把问题拉回当前维度；用户说停止时只总结已完成维度并标出未覆盖项。',
  ].join('\n')
}

/** 模式规则以图结构表达；提示词只负责把当前规则讲给模型。 */
export function buildModeBlock(state: ChatModeState | undefined, mode: ChatMode): string {
  if (!state) return ''
  if (mode === 'direct') return ''
  if (state.kind === 'socratic') return socraticBlock(state)
  if (state.kind === 'feynman') return feynmanBlock(state)
  return ''
}

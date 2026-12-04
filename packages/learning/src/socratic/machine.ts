/**
 * 苏格拉底引导只负责"下一步怎么问"，不负责生成文本。
 * 最多三轮；每轮只给一个提示或反问；用户要求直答当轮退出引导。
 */

export const SOCRATIC_MAX_ROUNDS = 3

export type SocraticMode = 'direct' | 'socratic'
export type SocraticAction = 'hint' | 'answer' | 'conclude'
export type SocraticStatus = 'idle' | 'guiding' | 'answered' | 'concluded'

export interface SocraticState {
  mode: SocraticMode
  status: SocraticStatus
  round: number
  maxRounds: number
  /** 0=轻提示，1=更具体，2=接近答案。 */
  hintLevel: number
  reasoning: string[]
}

export interface SocraticTurnInput {
  kind: 'reply' | 'stuck' | 'ask_direct'
  content?: string
}

export interface SocraticTurnResult {
  state: SocraticState
  action: SocraticAction
}

export function createSocraticState(maxRounds = SOCRATIC_MAX_ROUNDS): SocraticState {
  if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 5) {
    throw new Error('苏格拉底最大轮数必须是 1..5 的整数')
  }
  return {
    mode: 'socratic',
    status: 'idle',
    round: 0,
    maxRounds,
    hintLevel: 0,
    reasoning: [],
  }
}

function withReasoning(state: SocraticState, input: SocraticTurnInput): SocraticState {
  const content = input.content?.trim()
  if (!content) return state
  return { ...state, reasoning: [...state.reasoning, content] }
}

export function socraticTurn(state: SocraticState, input: SocraticTurnInput): SocraticTurnResult {
  if (input.kind === 'ask_direct') {
    return {
      state: { ...state, mode: 'direct', status: 'answered' },
      action: 'answer',
    }
  }

  if (state.status === 'answered' || state.status === 'concluded') {
    return { state: { ...state, mode: 'direct' }, action: 'answer' }
  }

  const round = state.round + 1
  const base = withReasoning({ ...state, round, status: 'guiding' }, input)

  if (round >= state.maxRounds) {
    return {
      state: { ...base, status: 'concluded' },
      action: 'conclude',
    }
  }

  if (input.kind === 'stuck') {
    return {
      state: { ...base, hintLevel: Math.min(2, state.hintLevel + 1) },
      action: 'hint',
    }
  }

  return { state: base, action: 'hint' }
}

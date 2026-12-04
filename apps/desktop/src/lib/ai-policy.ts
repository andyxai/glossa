export interface AiCallPolicy {
  /** false 只对本地服务商生效：云端模型不支持统一的思考开关。 */
  thinking: boolean
  timeoutMs: number
  firstTokenTimeoutMs: number
  idleTimeoutMs: number
  /** 首个内容输出前的上限；思考增量不续这条，防止思考链吃满总预算。 */
  contentTimeoutMs: number
}

export type AiCallTask =
  'qa' | 'compile' | 'translate' | 'embed' | 'quiz' | 'grade' | 'feynman' | 'socratic' | 'output'

const LOCAL_HTTP_BASE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/

export function isLocalAiBaseUrl(baseUrl?: string): boolean {
  return Boolean(baseUrl && LOCAL_HTTP_BASE.test(baseUrl.trim()))
}

interface TaskTiming {
  thinking: boolean
  cloud: { totalMs: number; idleMs: number }
  local: { totalMs: number; idleMs: number }
}

/** 本机模型冷加载和低速出字都远慢于在线服务，本地档整体放宽。 */
const TASK_TIMINGS: Record<AiCallTask, TaskTiming> = {
  qa: {
    thinking: true,
    cloud: { totalMs: 120_000, idleMs: 45_000 },
    local: { totalMs: 300_000, idleMs: 120_000 },
  },
  compile: {
    thinking: true,
    cloud: { totalMs: 300_000, idleMs: 60_000 },
    local: { totalMs: 600_000, idleMs: 180_000 },
  },
  translate: {
    thinking: false,
    cloud: { totalMs: 60_000, idleMs: 30_000 },
    local: { totalMs: 120_000, idleMs: 60_000 },
  },
  embed: {
    thinking: false,
    cloud: { totalMs: 60_000, idleMs: 30_000 },
    local: { totalMs: 120_000, idleMs: 60_000 },
  },
  quiz: {
    thinking: false,
    cloud: { totalMs: 120_000, idleMs: 45_000 },
    local: { totalMs: 300_000, idleMs: 120_000 },
  },
  grade: {
    thinking: false,
    cloud: { totalMs: 90_000, idleMs: 45_000 },
    local: { totalMs: 180_000, idleMs: 90_000 },
  },
  feynman: {
    thinking: true,
    cloud: { totalMs: 120_000, idleMs: 45_000 },
    local: { totalMs: 300_000, idleMs: 120_000 },
  },
  socratic: {
    thinking: true,
    cloud: { totalMs: 120_000, idleMs: 45_000 },
    local: { totalMs: 300_000, idleMs: 120_000 },
  },
  output: {
    thinking: true,
    cloud: { totalMs: 120_000, idleMs: 45_000 },
    local: { totalMs: 300_000, idleMs: 120_000 },
  },
}

const CLOUD_FIRST_TOKEN_MS = 60_000
const LOCAL_FIRST_TOKEN_MS = 180_000
/** 实测合法长思考最长 292 秒才出首个文本；超过它多半是失控思考链。 */
const CONTENT_TIMEOUT_MS = 360_000

export function aiCallPolicy(
  task: AiCallTask,
  options: { baseUrl?: string; thinking?: boolean } = {},
): AiCallPolicy {
  const timing = TASK_TIMINGS[task]
  const local = isLocalAiBaseUrl(options.baseUrl)
  const budget = local ? timing.local : timing.cloud
  return {
    thinking: options.thinking ?? timing.thinking,
    timeoutMs: budget.totalMs,
    firstTokenTimeoutMs: local ? LOCAL_FIRST_TOKEN_MS : CLOUD_FIRST_TOKEN_MS,
    idleTimeoutMs: budget.idleMs,
    // 显式下发而不是靠网关缺省：总时限更短时以总时限为准。
    contentTimeoutMs: Math.min(budget.totalMs, CONTENT_TIMEOUT_MS),
  }
}

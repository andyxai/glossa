import type { BudgetDecision } from './events.ts'

export interface BudgetLimits {
  /** 每日模型调用次数上限；0 表示不限。供应商计费口径不同，只统计调用次数。 */
  dailyCalls: number
}

export interface BudgetUsage {
  callsToday: number
}

export const BUDGET_WARNING_RATIO = 0.8

export function evaluateBudget(usage: BudgetUsage, limits: BudgetLimits): BudgetDecision {
  if (limits.dailyCalls > 0 && usage.callsToday >= limits.dailyCalls) {
    return { allowed: false, code: 'daily_limit' }
  }
  const warning =
    limits.dailyCalls > 0 && usage.callsToday / limits.dailyCalls >= BUDGET_WARNING_RATIO
  return warning ? { allowed: true, warning: true } : { allowed: true }
}

export type LedgerTask =
  'qa' | 'compile' | 'translate' | 'embed' | 'quiz' | 'grade' | 'feynman' | 'socratic' | 'output'

export interface LedgerEntryInput {
  id: string
  pluginId: string
  task: LedgerTask
  provider: string
  model: string
  inputTokens: number
  outputTokens: number
  costCny: number
  runId?: string
  createdAt: number
}

export interface LedgerEntry {
  id: string
  pluginId: string
  task: LedgerTask
  provider: string
  model: string
  inputTokens: number
  outputTokens: number
  cost: number
  currency: 'CNY'
  runId?: string
  createdAt: number
}

/** 账本字段是白名单：调用方无法把正文或 Key 带进来。 */
export function ledgerEntry(input: LedgerEntryInput): LedgerEntry {
  return {
    id: input.id,
    pluginId: input.pluginId,
    task: input.task,
    provider: input.provider,
    model: input.model,
    inputTokens: Math.max(0, Math.floor(input.inputTokens)),
    outputTokens: Math.max(0, Math.floor(input.outputTokens)),
    cost: Number.isFinite(input.costCny) ? Math.max(0, input.costCny) : 0,
    currency: 'CNY',
    runId: input.runId,
    createdAt: input.createdAt,
  }
}

const SECRET_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9_-]{8,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /api[_-]?key["'=:\s]+[A-Za-z0-9._~+/=-]{8,}/gi,
]

/** 日志脱敏；只用于错误/诊断文本，不用于账本字段。 */
export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((current, pattern) => current.replace(pattern, '[REDACTED]'), text)
}

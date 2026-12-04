/**
 * 助手 agent 装配。
 *
 * 循环、工具路由与步数预算用框架现成实现，审批保持框架语义：
 * - 循环 / 工具节点 / ToolMessage 回填：`langchain` 的 `createAgent`
 * - 写工具审批：`createWriteApprovalMiddleware`，用框架的 `interrupt()`
 *   暂停、`Command({ resume })` 续跑（WebView 里没有真正的 AsyncLocalStorage，
 *   由该中间件自己补上下文）
 * - 步数预算：`modelCallLimitMiddleware`
 * - 检查点：项目自带的 SQLite saver（WebView 内没有可用的官方 SQLite 实现）
 *
 * 本文件只保留业务装配：用哪些工具、哪些要审批、预算多少、系统提示是什么。
 */
import type { BaseCheckpointSaver } from '@langchain/langgraph'
import { createAgent, modelCallLimitMiddleware } from 'langchain'
import type { GatewayChunk, GatewayRequest, ToolExecutor } from '../../events.ts'
import { descriptorOf } from '../../tool-runner.ts'
import { createWriteApprovalMiddleware } from './approval.ts'
import { GatewayChatModel } from './model.ts'
import { createLangChainTools } from './tools.ts'

export interface ToolApprovalRequest {
  kind: 'tool'
  toolCallId: string
  name: string
  args: Record<string, unknown>
  summary: string
}

/**
 * 调用方在模型流里做业务前置检查（如每日预算）时抛这个错误，
 * `runAgent` 会把它映射成 `run.finished(budget)`，而不是 run.failed。
 */
export class AgentBudgetError extends Error {
  constructor(message = '预算不足') {
    super(message)
    this.name = 'AgentBudgetError'
  }
}

export interface AgentDeps {
  /** 一次模型调用；网关不执行工具，循环由框架拥有。 */
  stream(request: GatewayRequest): AsyncIterable<GatewayChunk>
  tools: ToolExecutor[]
  signal: AbortSignal
  runId: string
  task?: GatewayRequest['task']
  systemPrompt?: string
}

export interface AgentGraphOptions {
  checkpointer?: BaseCheckpointSaver
  /** 缺省 8；由 modelCallLimitMiddleware 按单次运行计数。 */
  stepBudget?: number
}

const DEFAULT_STEP_BUDGET = 8

export type AssistantAgent = ReturnType<typeof createAgent>

export function createAgentGraph(deps: AgentDeps, options: AgentGraphOptions = {}): AssistantAgent {
  const descriptors = deps.tools.map(descriptorOf)
  const writeTools = descriptors.filter((tool) => tool.permission === 'write')

  const model = new GatewayChatModel({
    stream: (request) => deps.stream(request),
    descriptors,
    signal: deps.signal,
    runId: deps.runId,
    task: deps.task,
  })

  const middleware = [
    ...(writeTools.length > 0
      ? [createWriteApprovalMiddleware(writeTools.map((tool) => tool.name))]
      : []),
    modelCallLimitMiddleware({
      runLimit: options.stepBudget ?? DEFAULT_STEP_BUDGET,
      // 超限抛错，由 runAgent 映射成 run.finished(max_steps)；
      // 'end' 会往消息里塞一条英文提示，和图结束原因对不上。
      exitBehavior: 'error' as const,
    }),
  ]

  return createAgent({
    model,
    tools: createLangChainTools(deps.tools, deps.signal),
    systemPrompt: deps.systemPrompt,
    middleware,
    checkpointer: options.checkpointer,
    name: 'glossa-assistant',
  })
}

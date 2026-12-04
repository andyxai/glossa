import type { CitationReport } from './context/citations.ts'

export type CitationAssessment = Pick<CitationReport, 'sourceStatus' | 'support'>

/** 事件名与插件契约一致；UI 只消费事件流，不保存第二份会话状态。 */
export type AssistantEvent =
  | { type: 'run.started'; runId: string }
  | { type: 'text.delta'; text: string }
  | { type: 'tool.started'; toolCallId: string; name: string }
  | {
      type: 'tool.finished'
      toolCallId: string
      name: string
      ok: boolean
      result?: unknown
      error?: string
    }
  | { type: 'confirmation.required'; toolCallId: string; name: string }
  | {
      type: 'citation'
      label: string
      passageId: string
      cfi?: string
      path?: string
      bookId?: string
      chapterId?: string
      chapterIndex?: number
    }
  | {
      type: 'run.finished'
      reason: 'completed' | 'max_steps' | 'budget'
      citationAssessment?: CitationAssessment
    }
  | { type: 'run.aborted' }
  | { type: 'run.failed'; message: string }

export type AssistantRunScope = 'paragraph' | 'chapter' | 'book' | 'library'

export interface AssistantRun {
  id: string
  scope: AssistantRunScope
  sessionId: string
  signal: AbortSignal
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  /** 会话存储 id；只用于判断摘要覆盖范围，不进入供应商请求体。 */
  id?: string
  toolCallId?: string
  toolName?: string
  toolCalls?: ToolCall[]
}

export interface ToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
}

export type GatewayChunk =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; call: ToolCall }
  /** 供应商在流结束时回报的用量；不支持时不下发该事件。 */
  | { type: 'usage'; inputTokens?: number; outputTokens?: number }
  | { type: 'done' }

export interface GatewayRequest {
  messages: ChatMessage[]
  tools: ToolDescriptor[]
  signal: AbortSignal
  /** 账本归类；缺省按问答记账。 */
  task?:
    'qa' | 'compile' | 'translate' | 'embed' | 'quiz' | 'grade' | 'feynman' | 'socratic' | 'output'
  runId?: string
  /** false 表示请求模型关闭思考；只有本地服务商会实际下发。 */
  thinking?: boolean
  /** 要求 OpenAI 兼容端点原生输出 JSON；只对已验证的模型开启。 */
  jsonMode?: boolean
  /** 以下为单次请求的超时覆盖，缺省用网关运行时配置。 */
  timeoutMs?: number
  idleTimeoutMs?: number
  firstTokenTimeoutMs?: number
  /** 从请求开始到首个内容输出（文本或工具调用）的上限，思考增量不重置。 */
  contentTimeoutMs?: number
  /** 稳定账本 id；编译续编时传入可避免重复计费。 */
  usageId?: string
  /** 观测归属：让 trace 能按章与阶段汇总，不参与请求内容。 */
  trace?: { chapterId?: string; stage?: string; segment?: number }
}

export interface Gateway {
  stream(request: GatewayRequest): AsyncIterable<GatewayChunk>
}
export type ToolPermission = 'read' | 'write'

export interface ToolDescriptor {
  name: string
  description: string
  permission: ToolPermission
  timeoutMs?: number
  /** JSON Schema；真实 provider 用它生成函数调用声明。 */
  parameters?: Record<string, unknown>
}

export interface ToolExecutor extends ToolDescriptor {
  execute(
    args: Record<string, unknown>,
    context: { signal: AbortSignal; toolCallId?: string },
  ): Promise<unknown>
}

export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled'

export interface ApprovalGate {
  request(call: ToolCall, tool: ToolDescriptor, signal: AbortSignal): Promise<ApprovalOutcome>
}

export interface BudgetDecision {
  allowed: boolean
  code?: 'daily_limit'
  warning?: boolean
}

export interface BudgetGuard {
  checkRequest(): BudgetDecision
}

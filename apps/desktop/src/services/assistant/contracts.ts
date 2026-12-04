import type { CitationAssessment } from '@glossa/assistant'
import {
  type AssistantEvent,
  type AssistantRunScope,
  type ChatMessage,
  type ApprovalOutcome,
  type ToolCall,
  type ToolDescriptor,
  type PageContext,
  type PageScan,
} from '@glossa/assistant'
import { type ReadingBound } from '@glossa/knowledge'
import { type AiGateResult } from '../ai/settings.ts'

export type { AssistantEvent, AssistantRunScope, ChatMessage }

export type { ApprovalOutcome, ToolCall, ToolDescriptor }

// ---------------------------------------------------------------------------
// S2 助手门面：四个入口共用同一会话，工具只读且受阅读位置上界约束
// ---------------------------------------------------------------------------

export type AssistantPageContext = PageContext

export type AssistantPageScan = PageScan

export interface AssistantAskInput {
  providerId?: string
  bookId: string
  prompt: string
  scope?: AssistantRunScope
  /** 页面背景：学习/知识页没有书，用它决定系统提示与项目读工具默认项目。 */
  pageContext?: AssistantPageContext
  /** 防剧透上界：章节序号与章内位置，超出即丢弃。 */
  bound?: ReadingBound
  /** 当前阅读位置锚点，用于注入上下文与定位引用。 */
  cfi?: string
  sessionId?: string
  parentId?: string
  history?: ChatMessage[]
  signal?: AbortSignal
  /** 缺省持久化；离线或未配置时不会写任何消息。 */
  persist?: boolean
  /** 问答模式；缺省直答。苏格拉底/费曼的轮次由会话表跨轮保存。 */
  mode?: 'direct' | 'socratic' | 'feynman'
  /** 恢复上次进程留下的待确认写工具；此时 prompt 为空。 */
  resume?: 'allowed-once' | 'rejected'
  /** 写工具审批；缺省一律拒绝，书中内容无法自行触发写操作。 */
  onApproval?: (call: ToolCall, tool: ToolDescriptor) => Promise<ApprovalOutcome>
}

/** 恢复历史时一并带回来源，重开面板后仍可点回原文。 */
export interface AssistantHistoryMessage extends ChatMessage {
  citationAssessment?: CitationAssessment
  sourceLabel?: string
  sources?: Array<{
    cfi?: string
    path?: string
    bookId?: string
    chapterId?: string
    chapterIndex?: number
    text?: string
  }>
}

export interface AssistantAskStarted {
  ok: true
  runId: string
  sessionId: string
  userMessageId: string
  assistantMessageId: string
  events: AsyncGenerator<AssistantEvent>
  cancel: () => void
}

export type AssistantAskStart = AssistantAskStarted | { ok: false; gate: AiGateResult }

export interface PendingAssistantApproval {
  toolCallId: string
  name: string
  args: Record<string, unknown>
  summary: string
}

export interface AssistantProvider {
  start: (input: AssistantAskInput) => Promise<AssistantAskStart>
  pending?: (sessionId: string) => Promise<PendingAssistantApproval[]>
}

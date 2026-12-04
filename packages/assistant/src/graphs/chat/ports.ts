/**
 * 问答图与宿主之间的端口。
 *
 * 图不直接访问 Tauri、SQLite 或检索实现：
 * - recall 由宿主接知识检索（桌面 hybrid，移动端 keyword）；
 * - commit 由宿主写会话表（检查点不是会话真相）。
 */
import type { CitationPassage, CitationReport, CitationSeed } from '../../context/citations.ts'
import type { ChatMessage } from '../../events.ts'
import type { AssistantAgent } from '../agent/graph.ts'
import type { ChatModeState } from './modes.ts'

export interface ChatRecallInput {
  query: string
  bookId?: string
  scope: 'paragraph' | 'chapter' | 'book' | 'library'
  limit: number
}

export interface ChatRecallResult {
  passages: CitationSeed[]
  retrievalMode: 'hybrid' | 'keyword' | 'wiki'
}

export interface ChatCommitInput {
  sessionId: string
  branchId?: string
  /** 本次运行新增的消息（persistedCount 之后），已经转成应用消息。 */
  messages: ChatMessage[]
  citations?: CitationReport
  passages: CitationPassage[]
  mode: 'direct' | 'socratic' | 'feynman'
  /** 苏格拉底轮次 / 费曼维度的下一状态；缺省表示不改写。 */
  modeState?: ChatModeState
  round: number
}

export interface ChatCommitResult {
  sessionVersion: number
}

export interface ChatMemoryInput {
  sessionId: string
  query: string
  bookId?: string
  scope: 'paragraph' | 'chapter' | 'book' | 'library'
}

export interface ChatMemoryResult {
  /** 已渲染好的记忆块；空串表示本轮没有可注入的记忆。 */
  block?: string
}

export interface ChatPorts {
  recall(input: ChatRecallInput): Promise<ChatRecallResult>
  /** 读回会话级模式进度；缺省视为新会话。 */
  loadModeState?(sessionId: string): Promise<ChatModeState | undefined>
  /** 读本轮记忆（会话摘要 + 长期记忆）；缺省不注入。 */
  loadMemory?(input: ChatMemoryInput): Promise<ChatMemoryResult | undefined>
  commit(input: ChatCommitInput): Promise<ChatCommitResult>
}

/** 每次运行按系统提示装配一个 agent；图内不持有模型与工具。 */
export type ChatAgentFactory = (systemPrompt: string) => AssistantAgent

/**
 * 问答图状态。
 *
 * 消息在边界转成 LangChain 消息（agent 的契约），会话表仍以应用消息为准；
 * `persistedCount` 标记检查点里已经落库的前缀，commit 只写它之后的部分。
 */
import type { BaseMessage } from '@langchain/core/messages'
import { Annotation } from '@langchain/langgraph'
import type { CitationPassage, CitationReport } from '../../context/citations.ts'
import type { ChatModeState } from './modes.ts'

export type ChatMode = 'direct' | 'socratic' | 'feynman'
export type ChatScope = 'paragraph' | 'chapter' | 'book' | 'library'

export const ChatState = Annotation.Root({
  messages: Annotation<BaseMessage[]>({
    reducer: (_current, next) => next,
    default: () => [],
  }),
  persistedCount: Annotation<number>({
    reducer: (_current, next) => next,
    default: () => 0,
  }),
  sessionId: Annotation<string>,
  sessionVersion: Annotation<number>({
    reducer: (_current, next) => next,
    default: () => 0,
  }),
  branchId: Annotation<string | undefined>,
  mode: Annotation<ChatMode>({
    reducer: (_current, next) => next,
    default: () => 'direct',
  }),
  scope: Annotation<ChatScope>({
    reducer: (_current, next) => next,
    default: () => 'book',
  }),
  bookId: Annotation<string | undefined>,
  query: Annotation<string>({
    reducer: (_current, next) => next,
    default: () => '',
  }),
  needsRecall: Annotation<boolean>({
    reducer: (_current, next) => next,
    default: () => false,
  }),
  passages: Annotation<CitationPassage[]>({
    reducer: (_current, next) => next,
    default: () => [],
  }),
  retrievalMode: Annotation<'hybrid' | 'keyword' | 'wiki' | undefined>,
  citations: Annotation<CitationReport | undefined>,
  /** 苏格拉底轮次 / 费曼维度：本轮提示用。 */
  modeState: Annotation<ChatModeState | undefined>,
  /** 本轮结束后写回 mode_state_json 的状态。 */
  nextModeState: Annotation<ChatModeState | undefined>,
  round: Annotation<number>({
    reducer: (_current, next) => next,
    default: () => 0,
  }),
  stepBudget: Annotation<number>({
    reducer: (_current, next) => next,
    default: () => 8,
  }),
  /** 宿主给定的基础系统提示；片段由 recall 之后追加。 */
  systemPrompt: Annotation<string>({
    reducer: (_current, next) => next,
    default: () => '',
  }),
})

export type ChatStateType = typeof ChatState.State

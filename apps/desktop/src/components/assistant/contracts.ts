import type { CitationAssessment } from '@glossa/assistant'
import {
  type AssistantRunScope,
  type AssistantPageContext,
} from '../../services/assistant/contracts.ts'
import { type ReadingBound } from '../../services/retrieval.ts'

export type AssistantPractice = 'quiz' | 'explain' | 'socratic'

export interface Props {
  bookId: string | null
  bookTitle?: string
  scope: AssistantRunScope
  /** 学习/知识页等无书页面的背景，拼进系统提示并给项目工具兜底。 */
  pageContext?: AssistantPageContext
  /** 助手写入或撤销后回调，让背后的页面重新拉数据。 */
  onDataChanged?(): void
  bound?: ReadingBound
  cfi?: string
  /** 选区/章节入口带出的预填问题，不自动发送。 */
  draft?: { prompt: string; quote?: string; task?: 'summary' } | null
  docked?: boolean
  collapsed?: boolean
  /** 第二参数为引用原文片段，供定位失败时重新定位。 */
  onGoTo?(cfi: string, quote?: string): void
  /** 书库级助手可打开引用所在的书，并定位到原文或章节。 */
  onOpenBook?(bookId: string, target?: { cfi?: string; chapterId?: string }): void
  /** wiki 引用：打开对应知识页；bookId 为空表示当前书。 */
  onOpenWiki?(bookId: string | null, path: string): void
  resolveBookTitle?(bookId: string): string | undefined
  /** 当前书的章节稳定页码；书库级助手没有排版上下文时不传。 */
  resolveStablePage?(chapterIndex: number): number | undefined
  /** 练：把助手入口接到同一套检验/费曼工作台；缺省表示当前页面不可用。 */
  onPractice?(action: AssistantPractice): void
  onOpenSettings?(): void
  onClose(): void
}

type MessageStatus = 'streaming' | 'done' | 'error' | 'cancelled'

export interface Citation {
  key: string
  label: string
  detail?: string
  cfi?: string
  bookId?: string
  chapterId?: string
  chapterIndex?: number
  wikiPath?: string
}

export interface ToolRun {
  id: string
  name: string
  ok?: boolean
  error?: string
  hits?: number
}

export interface UiMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  tools: ToolRun[]
  citations: Citation[]
  status: MessageStatus
  error?: string
  sourceLabel?: string
  unsourced?: boolean
  citationAssessment?: CitationAssessment
}

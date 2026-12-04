/**
 * 编译图状态。
 *
 * 抽取产物按章聚合（`artifacts`），检查点因此落在单元级：进程死掉后
 * 已完成的单元直接从状态/staging 复用，只重跑未完成章节。
 */
import { Annotation } from '@langchain/langgraph'
import type { PromptLanguage } from '@glossa/core'
import type { ChapterExtraction, CompileChapter, PipelineResult } from '@glossa/knowledge'
import type { CompileEstimate, CompileUnit } from './ports.ts'

export type CompileStatus =
  | 'planning'
  | 'awaiting_approval'
  | 'extracting'
  | 'merging'
  | 'verifying'
  | 'publishing'
  | 'published'
  | 'rejected'
  | 'failed'

export interface CompileError {
  chapterId?: string
  message: string
}

export interface CompileVerifyIssue {
  code: 'unit_failed' | 'no_concepts' | 'no_relations' | 'empty_page'
  chapterId?: string
  message: string
}

export interface CompileVerifyReport {
  ok: boolean
  issues: CompileVerifyIssue[]
  pages: number
  concepts: number
  relations: number
}

/** `Send` 分发到单章抽取节点的完整输入；Send 参数不会并入主图状态。 */
export interface CompileTask {
  unit: CompileUnit
  chapter: CompileChapter
  depth: 'quick' | 'standard' | 'deep'
  language?: PromptLanguage
  /** 同批编译的章节；Related 指向整章主题时靠它把条目映射成跨章端点。 */
  siblings?: Array<{ index: number; title: string }>
}

const appendErrors = (current: CompileError[], next: CompileError[]): CompileError[] => [
  ...current,
  ...next,
]

const mergeArtifacts = (
  current: Record<string, ChapterExtraction>,
  next: Record<string, ChapterExtraction>,
): Record<string, ChapterExtraction> => ({ ...current, ...next })

export const CompileState = Annotation.Root({
  runId: Annotation<string>,
  bookId: Annotation<string>,
  depth: Annotation<'quick' | 'standard' | 'deep'>,
  language: Annotation<PromptLanguage | undefined>,
  /** 只编译这些章节序号；缺省整书。 */
  scope: Annotation<number[] | undefined>,
  chapters: Annotation<CompileChapter[]>({
    reducer: (_current, next) => next,
    default: () => [],
  }),
  units: Annotation<CompileUnit[]>({
    reducer: (_current, next) => next,
    default: () => [],
  }),
  skipped: Annotation<CompileUnit[]>({
    reducer: (_current, next) => next,
    default: () => [],
  }),
  estimate: Annotation<CompileEstimate | undefined>,
  version: Annotation<number>({
    reducer: (_current, next) => next,
    default: () => 1,
  }),
  approved: Annotation<boolean | undefined>,
  artifacts: Annotation<Record<string, ChapterExtraction>>({
    reducer: mergeArtifacts,
    default: () => ({}),
  }),
  merged: Annotation<PipelineResult | undefined>,
  /** 通道名不能与节点名 `verify` 相同，故用 verification。 */
  verification: Annotation<CompileVerifyReport | undefined>,
  publishedVersion: Annotation<number | undefined>,
  status: Annotation<CompileStatus>({
    reducer: (_current, next) => next,
    default: () => 'planning',
  }),
  errors: Annotation<CompileError[]>({
    reducer: appendErrors,
    default: () => [],
  }),
  /** fanout 通过 Send 注入的当前单元任务。 */
  task: Annotation<CompileTask | undefined>,
})

export type CompileStateType = typeof CompileState.State

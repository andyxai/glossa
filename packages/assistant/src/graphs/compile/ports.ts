/**
 * 编译图端口：计划、单元产物落盘、发布都由宿主注入，图本身不碰 SQLite 与模型。
 */
import type {
  ChapterExtraction,
  CompileChapter,
  CompilePipelineInput,
  PipelinePorts,
  PipelineResult,
} from '@glossa/knowledge'

export interface CompilePlanInput {
  runId: string
  bookId: string
  depth: 'quick' | 'standard' | 'deep'
  chapterIndexes?: number[]
}

export interface CompileUnit {
  chapterId: string
  chapterIndex: number
  title: string
  /** 章节正文哈希；与上次相同时可跳过抽取。 */
  hash: string
}

export interface CompileEstimate {
  /** 预计模型调用次数（概念 + 关系 + 合并裁定）。 */
  calls: number
  inputTokens: number
  outputTokens: number
  amountCny: number
  model: string
}

export interface CompilePlanResult {
  chapters: CompileChapter[]
  units: CompileUnit[]
  /** 本次不需要重跑的单元（正文未变或已有可复用产物）。 */
  skipped: CompileUnit[]
  estimate: CompileEstimate
  /** 本次要发布的版本号。 */
  version: number
  /** plan 阶段就能复用的产物（staging 或上次版本）；按 chapterId 索引。 */
  artifacts?: Record<string, ChapterExtraction>
}

export interface CompilePublishInput {
  runId: string
  bookId: string
  version: number
  result: PipelineResult
  depth: 'quick' | 'standard' | 'deep'
  /** 本次实际编译的章节；子集编译时宿主据此保留未重编部分。 */
  chapterIds: string[]
}

export interface CompilePorts {
  plan(input: CompilePlanInput): Promise<CompilePlanResult>
  /** 按单元持久化抽取产物，供续跑复用。 */
  staging: {
    read(unit: CompileUnit): Promise<ChapterExtraction | null>
    write(unit: CompileUnit, artifact: ChapterExtraction): Promise<void>
    clear(bookId: string): Promise<void>
  }
  publish(input: CompilePublishInput): Promise<{ version: number }>
  /** 抽取/归并/溯源的模型与锚点端口，与旧流水线共用。 */
  pipeline: PipelinePorts
}

export type CompilePipelineSource = Pick<
  CompilePipelineInput,
  'jobId' | 'bookId' | 'version' | 'depth' | 'chapters' | 'outputLanguage'
>

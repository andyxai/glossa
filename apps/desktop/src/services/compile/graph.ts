import {
  type CompileDepth,
  type CostEstimate,
  type CompileChapter,
  type PipelinePorts,
  type ChapterExtraction,
  type PipelineResult,
  CompileCancelled,
} from '@glossa/knowledge'
import { type PromptLanguage } from '@glossa/core'
import { compileUnitRead, compileUnitWrite, compileUnitClear } from '../../lib/api'
import { type CompilePorts } from '@glossa/assistant/graph'
import { translate } from '../../lib/i18n/catalog.ts'
import { persistCompileResult } from './publication.ts'
import { updateJob } from './job-store.ts'

/** 章节正文摘要；正文一变 hash 就变，staging 产物随之失效。 */
const textHash = (text: string): string => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `fnv1a:${hash.toString(16).padStart(8, '0')}:${text.length}`
}

interface GraphCompileInput {
  jobId: string
  bookId: string
  bookTitle: string
  version: number
  depth: CompileDepth
  chapterIds?: string[]
  estimate: CostEstimate
  model: string
  chapters: CompileChapter[]
  outputLanguage: PromptLanguage
  pipeline: PipelinePorts
  checkpoint: Record<string, unknown>
  signal: AbortSignal
}

const readStagedUnit = async (
  jobId: string,
  unitId: string,
  unitHash: string,
): Promise<ChapterExtraction | null> => {
  // 正文变化会换 hash，旧产物自动失效，不能拿去发布。
  const raw = await compileUnitRead(jobId, unitId, unitHash)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<ChapterExtraction> | null
    if (
      !parsed ||
      parsed.chapterId !== unitId ||
      !Array.isArray(parsed.concepts) ||
      !Array.isArray(parsed.relations)
    ) {
      return null
    }
    return parsed as ChapterExtraction
  } catch {
    return null
  }
}

/**
 * 编译图的宿主端口：计划直接复用已加载章节与估算，staging 落在 compile_units，
 * 发布在一个事务里切换版本；图只负责编排与单元级续跑。
 */
export async function runCompileGraph(input: GraphCompileInput): Promise<{
  result: PipelineResult
  written: number
  skipped: number
}> {
  const { SqliteCheckpointSaver, createCompileGraph, runCompile } =
    await import('@glossa/assistant/graph')
  const checkpoints = await import('../../lib/checkpoint-store')
  const store = checkpoints.createCheckpointStore()
  // 每次尝试独立线程：续跑靠 staging，不继承上次尝试的图状态。
  const threadId = `compile:${input.jobId}:${crypto.randomUUID()}`
  const published: {
    value: { result: PipelineResult; written: number; skipped: number } | null
  } = { value: null }

  const ports: CompilePorts = {
    plan: async (request) => {
      const selected = request.chapterIndexes?.length
        ? input.chapters.filter((chapter) => request.chapterIndexes?.includes(chapter.index))
        : input.chapters
      if (selected.length === 0) throw new Error(translate('没有可编译的章节文本'))
      const callsPerChapter = input.depth === 'quick' ? 3 : input.depth === 'standard' ? 4 : 5
      return {
        chapters: selected,
        units: selected.map((chapter) => ({
          chapterId: chapter.id,
          chapterIndex: chapter.index,
          title: chapter.title,
          hash: `${chapter.id}:${textHash(chapter.text)}`,
        })),
        skipped: [],
        estimate: {
          calls: Math.max(1, selected.length * callsPerChapter),
          inputTokens: Math.round(input.estimate.chars / 2),
          outputTokens: Math.round(input.estimate.chars / 16),
          amountCny: input.estimate.maxCny,
          model: input.model,
        },
        version: input.version,
      }
    },
    staging: {
      read: (unit) => readStagedUnit(input.jobId, unit.chapterId, unit.hash),
      write: async (unit, artifact) => {
        await compileUnitWrite({
          runId: input.jobId,
          unitId: unit.chapterId,
          bookId: input.bookId,
          unitHash: unit.hash,
          artifactJson: JSON.stringify(artifact),
        })
      },
      clear: async () => {
        await compileUnitClear(input.jobId)
      },
    },
    publish: async (payload) => {
      const stats = await persistCompileResult({
        bookId: payload.bookId,
        bookTitle: input.bookTitle,
        jobId: payload.runId,
        version: payload.version,
        depth: payload.depth,
        result: payload.result,
        merge: Boolean(input.chapterIds?.length),
      })
      published.value = { result: payload.result, ...stats }
      return { version: payload.version }
    },
    pipeline: input.pipeline,
  }

  const graph = createCompileGraph({
    ports,
    checkpointer: new SqliteCheckpointSaver(store),
  })

  try {
    const events = runCompile(
      graph,
      {
        runId: input.jobId,
        bookId: input.bookId,
        depth: input.depth,
        language: input.outputLanguage,
      },
      {
        threadId,
        runId: input.jobId,
        signal: input.signal,
        // 用户点「编译」已是一次确认，图里的确认门只保留成本展示。
        approval: async () => ({ approved: true }),
        maxConcurrency: 3,
      },
    )

    for await (const event of events) {
      if (event.type === 'compile.planned') {
        input.checkpoint.chapterIds = event.units.map((unit) => unit.chapterId)
        await updateJob(input.jobId, 'running', 'extract', 0.1, input.checkpoint)
      } else if (event.type === 'compile.progress') {
        await updateJob(
          input.jobId,
          'running',
          'concepts',
          0.1 + 0.5 * (event.done / Math.max(1, event.total)),
          input.checkpoint,
        )
      } else if (event.type === 'stage.finished' && event.stage === 'merging') {
        await updateJob(input.jobId, 'running', 'merge', 0.7, input.checkpoint)
      } else if (event.type === 'compile.verify') {
        await updateJob(input.jobId, 'running', 'verify', 0.9, input.checkpoint)
      } else if (event.type === 'run.failed') {
        throw new Error(event.message)
      } else if (event.type === 'run.aborted') {
        throw new CompileCancelled()
      } else if (event.type === 'run.finished') {
        if (event.reason === 'failed' || event.reason === 'rejected') {
          throw new Error(
            event.issues?.length
              ? event.issues.map((issue) => issue.message).join('；')
              : translate('编译未通过校验'),
          )
        }
        if (event.reason === 'awaiting_approval') throw new CompileCancelled()
      }
    }
  } finally {
    await store.deleteThread(threadId).catch(() => undefined)
  }

  if (!published.value) throw new Error(translate('编译未发布'))
  return published.value
}

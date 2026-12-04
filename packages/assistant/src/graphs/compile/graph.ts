/**
 * 知识编译图：plan → awaitApproval → fanout → extract × N → merge → verify → publish → finalize。
 *
 * - 章节是编排单元：`Send` 并发分发，抽取完成即写 staging 与检查点；
 * - 归并、溯源、wiki 组装复用 `@glossa/knowledge` 的纯函数，图只负责顺序与持久化；
 * - 确认门用 `interrupt`，宿主以 `Command({ resume })` 恢复，等待期间状态保留。
 */
import {
  END,
  START,
  Send,
  StateGraph,
  interrupt,
  type BaseCheckpointSaver,
} from '@langchain/langgraph'
import {
  CompileCancelled,
  assembleCompilation,
  extractChapter,
  mergeExtraction,
  type ChapterExtraction,
} from '@glossa/knowledge'
import type { CompilePipelineSource, CompilePorts, CompileUnit } from './ports.ts'
import { CompileState, type CompileVerifyIssue } from './state.ts'

export interface CompileApprovalRequest {
  kind: 'compile.confirm'
  bookId: string
  estimate: import('./ports.ts').CompileEstimate
  units: Array<{ chapterId: string; chapterIndex: number; title: string }>
  skipped: number
}

export interface CompileApprovalDecision {
  approved: boolean
  /** 只编译其中部分章节；缺省为计划里的全部待办单元。 */
  chapterIds?: string[]
}

export interface CompileGraphDeps {
  ports: CompilePorts
  /** 中断审批与单元检查点需要；缺省时只能一次跑完，不能暂停恢复。 */
  checkpointer?: BaseCheckpointSaver
}

const emptyArtifact = (unit: CompileUnit): ChapterExtraction => ({
  chapterId: unit.chapterId,
  concepts: [],
  relations: [],
  failures: [],
  discarded: [],
  warnings: [],
  unknownRelationTypes: {},
})

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const sourceOf = (state: {
  runId: string
  bookId: string
  version: number
  depth: 'quick' | 'standard' | 'deep'
  language?: CompilePipelineSource['outputLanguage']
  chapters: CompilePipelineSource['chapters']
}): CompilePipelineSource => ({
  jobId: state.runId,
  bookId: state.bookId,
  version: state.version,
  depth: state.depth,
  chapters: state.chapters,
  ...(state.language ? { outputLanguage: state.language } : {}),
})

export function createCompileGraph(deps: CompileGraphDeps) {
  const { ports } = deps

  const graph = new StateGraph(CompileState)
    .addNode('plan', async (state) => {
      const prepared = await ports.plan({
        runId: state.runId,
        bookId: state.bookId,
        depth: state.depth,
        ...(state.scope?.length ? { chapterIndexes: state.scope } : {}),
      })
      // 先把 plan 自带的产物和 staging 里已完成的单元收进状态，extract 只跑缺口。
      const artifacts: Record<string, ChapterExtraction> = { ...prepared.artifacts }
      for (const unit of prepared.units) {
        if (artifacts[unit.chapterId]) continue
        const staged = await ports.staging.read(unit)
        if (staged) artifacts[unit.chapterId] = staged
      }
      return {
        chapters: prepared.chapters,
        units: prepared.units,
        skipped: prepared.skipped,
        estimate: prepared.estimate,
        version: prepared.version,
        artifacts,
        status: 'awaiting_approval' as const,
      }
    })
    .addNode('awaitApproval', (state) => {
      const decision = interrupt<CompileApprovalRequest, CompileApprovalDecision>({
        kind: 'compile.confirm',
        bookId: state.bookId,
        estimate: state.estimate ?? {
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
          amountCny: 0,
          model: '',
        },
        units: state.units.map((unit) => ({
          chapterId: unit.chapterId,
          chapterIndex: unit.chapterIndex,
          title: unit.title,
        })),
        skipped: state.skipped.length,
      })
      if (!decision || !decision.approved) {
        return { approved: false, status: 'rejected' as const }
      }
      const allowed = decision.chapterIds?.length ? new Set(decision.chapterIds) : null
      return {
        approved: true,
        units: allowed ? state.units.filter((unit) => allowed.has(unit.chapterId)) : state.units,
        status: 'extracting' as const,
      }
    })
    .addNode('fanout', () => ({}))
    .addNode('extract', async (state, config) => {
      const task = state.task
      if (!task) return {}
      const { unit, chapter } = task
      try {
        const artifact = await extractChapter(
          chapter,
          {
            depth: task.depth,
            ...(task.language ? { outputLanguage: task.language } : {}),
            siblings: task.siblings ?? [],
          },
          { ...ports.pipeline, signal: config.signal ?? ports.pipeline.signal },
        )
        await ports.staging.write(unit, artifact)
        return { artifacts: { [unit.chapterId]: artifact } }
      } catch (error) {
        // 取消/预算中止要整轮停下；其他异常只影响本章。
        if (error instanceof CompileCancelled || config.signal?.aborted) throw error
        // 单章失败只落空产物并记错，其他章照常继续；verify 会把缺口列出来。
        return {
          artifacts: { [unit.chapterId]: emptyArtifact(unit) },
          errors: [{ chapterId: unit.chapterId, message: messageOf(error) }],
        }
      }
    })
    .addNode('merge', async (state) => {
      // 只装配本次批准并完成的章节；未重编的部分由发布端口从旧版本保留。
      const scope = new Set(state.units.map((unit) => unit.chapterId))
      const source = {
        ...sourceOf(state),
        chapters: state.chapters.filter((chapter) => scope.has(chapter.id)),
      }
      const artifacts = state.units
        .map((unit) => state.artifacts[unit.chapterId])
        .filter((artifact): artifact is ChapterExtraction => Boolean(artifact))
      const extraction = mergeExtraction(source.chapters, artifacts)
      const merged = await assembleCompilation(source, ports.pipeline, extraction)
      return { merged, status: 'verifying' as const }
    })
    .addNode('verify', (state) => {
      const issues: CompileVerifyIssue[] = []
      for (const error of state.errors) {
        issues.push({
          code: 'unit_failed',
          ...(error.chapterId ? { chapterId: error.chapterId } : {}),
          message: error.message,
        })
      }
      const merged = state.merged
      // 流水线内部降级（模型输出两次仍不合法）不抛错，只在产物里记 failure。
      for (const failure of merged?.failures ?? []) {
        issues.push({
          code: 'unit_failed',
          ...(failure.chapterId ? { chapterId: failure.chapterId } : {}),
          message: `章节抽取失败（${failure.stage}）：${failure.reason}`,
        })
      }
      const concepts = merged?.concepts.length ?? 0
      const relations = merged?.relations.length ?? 0
      if (!merged || concepts === 0) {
        issues.push({ code: 'no_concepts', message: '没有任何概念通过溯源校验' })
      }
      if (concepts >= 5 && relations === 0) {
        issues.push({ code: 'no_relations', message: '概念足够多但关系为零，关系抽取待复核' })
      }
      for (const page of merged?.pages ?? []) {
        if (page.body.trim() === '') {
          issues.push({ code: 'empty_page', message: `知识页为空：${page.path}` })
        }
      }
      // 只有结构性问题阻断发布；单章失败与零关系作为可接受的部分结果发布。
      const ok = !issues.some(
        (issue) => issue.code === 'no_concepts' || issue.code === 'empty_page',
      )
      return {
        verification: {
          ok,
          issues,
          pages: merged?.pages.length ?? 0,
          concepts,
          relations,
        },
        status: ok ? ('publishing' as const) : ('failed' as const),
      }
    })
    .addNode('publish', async (state) => {
      if (!state.merged) return { status: 'failed' as const }
      const result = await ports.publish({
        runId: state.runId,
        bookId: state.bookId,
        version: state.version,
        result: state.merged,
        depth: state.depth,
        chapterIds: state.units.map((unit) => unit.chapterId),
      })
      return { publishedVersion: result.version, status: 'published' as const }
    })
    .addNode('finalize', async (state) => {
      // 失败/拒绝时保留 staging，下次续跑还能复用已完成的章。
      if (state.status === 'published') {
        await ports.staging.clear(state.bookId).catch(() => undefined)
      }
      return {}
    })
    .addEdge(START, 'plan')
    .addEdge('plan', 'awaitApproval')
    .addConditionalEdges(
      'awaitApproval',
      (state) => (state.status === 'rejected' ? 'finalize' : 'fanout'),
      { finalize: 'finalize', fanout: 'fanout' },
    )
    .addConditionalEdges(
      'fanout',
      (state) => {
        const pending = state.units.filter((unit) => !state.artifacts[unit.chapterId])
        if (pending.length === 0) return 'merge'
        // 跨章 Related 端点只能落到本次一并编译的章节，未编的章不暴露。
        const siblings = pending.map((unit) => ({
          index: unit.chapterIndex,
          title: unit.title,
        }))
        const tasks = pending.flatMap((unit) => {
          const chapter = state.chapters.find((item) => item.id === unit.chapterId)
          if (!chapter) return []
          return [
            new Send('extract', {
              task: {
                unit,
                chapter,
                depth: state.depth,
                ...(state.language ? { language: state.language } : {}),
                siblings,
              },
            }),
          ]
        })
        return tasks.length > 0 ? tasks : 'merge'
      },
      ['extract', 'merge'],
    )
    .addEdge('extract', 'merge')
    .addEdge('merge', 'verify')
    .addConditionalEdges('verify', (state) => (state.verification?.ok ? 'publish' : 'finalize'), {
      publish: 'publish',
      finalize: 'finalize',
    })
    .addEdge('publish', 'finalize')
    .addEdge('finalize', END)

  return graph.compile(deps.checkpointer ? { checkpointer: deps.checkpointer } : undefined)
}

export type CompileGraph = ReturnType<typeof createCompileGraph>

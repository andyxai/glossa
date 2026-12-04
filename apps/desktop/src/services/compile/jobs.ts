import { type BudgetGuard, evaluateBudget, isLocalBaseUrl, redactSecrets } from '@glossa/assistant'
import { registry } from '@glossa/core'
import {
  type CompileChapter,
  type CompileDepth,
  type CompileReport,
  type CostEstimate,
  type KnowledgeProcessorProvider,
  type PipelineCachePort,
  type PipelinePorts,
  type PipelineResult,
  chapterPageSpans,
  CompileCancelled,
  estimateFromChapters,
} from '@glossa/knowledge'
import { isLocalAiBaseUrl } from '../../lib/ai-policy'
import {
  chapterText,
  compileCacheClear,
  compileCacheRead,
  compileCacheWrite,
  compileUnitClear,
  createCompileJob,
  getCompileJob,
  listAnnotations,
  listBooks,
  listChapters,
  listChunkAnchors,
  listCompileJobs,
  writeCompileRaw,
} from '../../lib/api'
import { translate } from '../../lib/i18n/catalog.ts'
import { promptLanguage } from '../../lib/language'
import { resolveOutputLanguageFromSettings } from '../../lib/language-settings'
import { type Chapter, type CompileJob as DbCompileJob } from '../../lib/types'
import {
  createAiGateway,
  createGatewayExtractPort,
  createGatewayMergeAdjudicator,
} from '../ai/gateway.ts'
import {
  type AiGateResult,
  type AiProviderEntry,
  checkAiGate,
  gateMessage,
  loadAiSettings,
  loadAiUsage,
  loadCompileDepth,
  loadCompileRuntime,
  normalizeCompileDepth,
} from '../ai/settings.ts'
import { isRecord } from '../shared/value.ts'
import { runCompileGraph } from './graph.ts'
import { updateJob } from './job-store.ts'
import { persistCompileResult } from './publication.ts'
import { backfillChapterRecords } from './records.ts'
import { saveCompileSnapshot } from './snapshots.ts'

// ---------------------------------------------------------------------------
// S3 编译编排
// ---------------------------------------------------------------------------

const activeCompiles = new Map<string, AbortController>()

export interface CompilePreflight {
  bookId: string
  bookTitle: string
  chapters: number
  chars: number
  estimate: CostEstimate
  gate: AiGateResult
  latestJob: DbCompileJob | null
}

export interface CompileInput {
  bookId: string
  depth?: CompileDepth
  /** 只编译指定章节（增量编译用）；缺省整书。 */
  chapterIds?: string[]
  /** 复用已落审计的任务（助手发起）；缺省新建任务。 */
  job?: { id: string; version: number }
}

export interface CompileResult {
  status: 'completed' | 'paused' | 'blocked' | 'failed'
  jobId?: string
  report?: CompileReport
  estimate: CostEstimate
  gate?: AiGateResult
  error?: string
  written: number
  skipped: number
}

const compilableChapters = (chapters: Chapter[]): Chapter[] =>
  chapters
    .filter((chapter) => !chapter.hiddenFlow)
    .slice()
    .sort((left, right) => left.idx - right.idx)

async function loadCompileChapters(chapters: Chapter[]): Promise<CompileChapter[]> {
  const result: CompileChapter[] = []
  for (const chapter of chapters) {
    const text = await chapterText(chapter.id)
    if (!text || text.trim() === '') continue
    result.push({
      id: chapter.id,
      index: chapter.idx,
      title: chapter.label,
      text,
    })
  }
  return result
}

const cacheKey = (key: string): string => key.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120)

/** 续编缓存按任务隔离；命中即跳过模型调用，写完才落盘。 */
function createCompileCache(jobId: string): PipelineCachePort {
  return {
    read: async (key) => {
      const raw = await compileCacheRead(jobId, cacheKey(key))
      if (!raw) return null
      try {
        return JSON.parse(raw)
      } catch {
        return null
      }
    },
    write: async (key, value) => {
      await compileCacheWrite(jobId, cacheKey(key), JSON.stringify(value))
    },
  }
}

export async function preflightCompile(
  bookId: string,
  depth?: CompileDepth,
  chapterIds?: string[],
): Promise<CompilePreflight> {
  const resolvedDepth = depth ?? (await loadCompileDepth())
  const selected = chapterIds?.length ? new Set(chapterIds) : null
  const chapters = compilableChapters(await listChapters(bookId)).filter(
    (chapter) => !selected || selected.has(chapter.id),
  )
  const [gate, books, jobs] = await Promise.all([
    checkAiGate(),
    listBooks(),
    listCompileJobs(bookId),
  ])
  const estimate = estimateFromChapters(
    chapters.map((chapter) => chapter.charCount),
    resolvedDepth,
    isLocalBaseUrl(gate.provider?.baseUrl),
  )
  const bookTitle = books.find((book) => book.id === bookId)?.title ?? '知识库'
  return {
    bookId,
    bookTitle,
    chapters: chapters.length,
    chars: estimate.chars,
    estimate,
    gate,
    latestJob: jobs[0] ?? null,
  }
}

interface ExecuteCompileInput {
  jobId: string
  bookId: string
  bookTitle: string
  version: number
  depth: CompileDepth
  chapterIds?: string[]
  providerId: string
  provider: AiProviderEntry
  estimate: CostEstimate
  resume: boolean
}

const checkpointOf = (job: DbCompileJob | null): Record<string, unknown> =>
  job && isRecord(job.checkpoint) ? job.checkpoint : {}

async function executeCompile(input: ExecuteCompileInput): Promise<CompileResult> {
  const controller = new AbortController()
  activeCompiles.set(input.jobId, controller)
  let budgetExhausted = false
  const checkpoint: Record<string, unknown> = {
    depth: input.depth,
    version: input.version,
  }
  if (input.chapterIds?.length) checkpoint.chapterIds = input.chapterIds

  try {
    const allChapters = compilableChapters(await listChapters(input.bookId))
    // 页码按全书可见章节累计，不因本次只编译部分章节而漂移。
    const stablePages = new Map(
      chapterPageSpans(
        allChapters.map((chapter) => ({
          chapterId: chapter.id,
          charCount: chapter.charCount,
          hiddenFlow: chapter.hiddenFlow,
        })),
      ).map((span) => [span.chapterId, span.startPage]),
    )
    const chapters = allChapters.filter(
      (chapter) => !input.chapterIds?.length || input.chapterIds.includes(chapter.id),
    )
    const compileChapters = await loadCompileChapters(chapters)
    if (compileChapters.length === 0) {
      throw new Error(translate('没有可编译的章节文本'))
    }
    checkpoint.chapterIds = compileChapters.map((chapter) => chapter.id)

    const anchors = await listChunkAnchors(input.bookId)
    const anchorsByChapter = new Map<string, typeof anchors>()
    for (const anchor of anchors) {
      if (!anchor.chapterId) continue
      const list = anchorsByChapter.get(anchor.chapterId) ?? []
      list.push(anchor)
      anchorsByChapter.set(anchor.chapterId, list)
    }
    for (const chapter of compileChapters) {
      const list = anchorsByChapter.get(chapter.id) ?? []
      chapter.anchors = list.map((anchor) => anchor.cfi)
      // 锚点位置用于按段过滤与在提示词里附原文片段，修掉跨段抄 cfi。
      chapter.anchorSpans = list.map((anchor) => ({
        cfi: anchor.cfi,
        start: anchor.charStart,
        end: anchor.charEnd,
      }))
    }
    const anchorSet = new Set(anchors.map((anchor) => anchor.cfi))

    // raw/ 只增不改：把本次编译实际读到的章节文本与标注留档。
    const scopeSections = new Set(compileChapters.map((chapter) => chapter.index))
    const annotations = await listAnnotations(input.bookId)
    const snapshot = {
      kind: 'compile-input',
      jobId: input.jobId,
      bookId: input.bookId,
      bookTitle: input.bookTitle,
      depth: input.depth,
      version: input.version,
      savedAt: new Date().toISOString(),
      scope: input.chapterIds?.length ? 'chapters' : 'book',
      chapters: compileChapters.map((chapter) => ({
        id: chapter.id,
        index: chapter.index,
        title: chapter.title,
        chars: chapter.text.length,
        text: chapter.text,
      })),
      annotations: annotations
        .filter((annotation) => scopeSections.has(annotation.section))
        .map((annotation) => ({
          id: annotation.id,
          section: annotation.section,
          cfi: annotation.cfi,
          anchor: annotation.anchor,
          chapter: annotation.chapter,
          quote: annotation.quote,
          note: annotation.note,
          updatedAt: annotation.updatedAt,
        })),
    }
    await writeCompileRaw(input.bookId, `${JSON.stringify(snapshot, null, 2)}\n`).catch(
      () => undefined,
    )

    await updateJob(input.jobId, 'running', 'concepts', 0.1, checkpoint)
    const gateway = createAiGateway(input.providerId, input.provider, {
      runId: input.jobId,
      task: 'compile',
    })
    // 编译一次可能上百次模型调用，必须逐步过每日上限，不能只在开跑前检查。
    const [settings, usage] = await Promise.all([loadAiSettings(), loadAiUsage()])
    let callsToday = usage.requestsToday
    const budgetLimits = isLocalAiBaseUrl(input.provider.baseUrl)
      ? { dailyCalls: 0 }
      : settings.budget
    const budget: BudgetGuard = {
      checkRequest: () => {
        const decision = evaluateBudget({ callsToday }, budgetLimits)
        if (!decision.allowed) {
          // 中止整轮编译：流水线会吞掉端口异常，靠信号保证下一处检查点停下。
          budgetExhausted = true
          controller.abort()
          return decision
        }
        callsToday += 1
        return decision
      },
    }
    const pipelinePorts: PipelinePorts = {
      extract: createGatewayExtractPort(gateway, input.jobId, budget, input.provider.model),
      adjudicate: createGatewayMergeAdjudicator(gateway, input.jobId, budget, input.provider.model),
      resolveAnchor: (cfi) => anchorSet.has(cfi),
      stablePageOfChapter: (chapterId) => stablePages.get(chapterId),
      cache: createCompileCache(input.jobId),
      signal: controller.signal,
      // 本机解码受带宽限制，段内并发只对云端有意义。
      segmentConcurrency: isLocalAiBaseUrl(input.provider.baseUrl) ? 1 : 2,
      onProgress: (progress) => {
        checkpoint.extract = progress
        void updateJob(
          input.jobId,
          'running',
          'concepts',
          0.1 + 0.5 * (progress.done / Math.max(1, progress.total)),
          checkpoint,
        )
      },
    }
    const outputLanguage = promptLanguage(await resolveOutputLanguageFromSettings())
    const runtime = await loadCompileRuntime()

    let result: PipelineResult
    let stats: { written: number; skipped: number }
    if (runtime === 'graph') {
      const outcome = await runCompileGraph({
        jobId: input.jobId,
        bookId: input.bookId,
        bookTitle: input.bookTitle,
        version: input.version,
        depth: input.depth,
        ...(input.chapterIds?.length ? { chapterIds: input.chapterIds } : {}),
        estimate: input.estimate,
        model: input.provider.model,
        chapters: compileChapters,
        outputLanguage,
        pipeline: pipelinePorts,
        checkpoint,
        signal: controller.signal,
      })
      result = outcome.result
      stats = { written: outcome.written, skipped: outcome.skipped }
    } else {
      // 图谱编排是实验运行时，自带检查点与落库；默认管线走知识处理槽位。
      const processor = registry.resolve<KnowledgeProcessorProvider>('knowledge.processor')
      if (!processor) throw new Error(translate('知识处理插件未启用'))
      result = await processor.process(
        {
          jobId: input.jobId,
          bookId: input.bookId,
          version: input.version,
          depth: input.depth,
          chapters: compileChapters,
          outputLanguage,
        },
        pipelinePorts,
      )
      await updateJob(input.jobId, 'running', 'wiki', 0.75, checkpoint)
      stats = await persistCompileResult({
        bookId: input.bookId,
        bookTitle: input.bookTitle,
        jobId: input.jobId,
        version: input.version,
        depth: input.depth,
        result,
        merge: Boolean(input.chapterIds?.length),
      })
    }
    // S3：记录回填与页面投影放在产物落盘之后，且两种运行时共用。
    // 图谱编排内部不再回填，避免页面先被记录改写、随后又被编译期页覆写。
    await backfillChapterRecords({
      bookId: input.bookId,
      chapters: compileChapters,
      extract: (request) =>
        pipelinePorts.extract({
          stage: request.stage === 'keyPoints' ? 'concepts' : request.stage,
          traceStage: request.stage,
          chapter: request.chapter,
          segmentIndex: 0,
          segmentCount: 1,
          concepts: [],
          attempt: 0,
          system: request.system,
          user: request.user,
          ...(request.budget === 'off' ? { thinking: false } : {}),
          ...(request.signal ? { signal: request.signal } : {}),
        }),
      model: input.provider.model,
      signal: controller.signal,
    })
    await compileCacheClear(input.jobId)
    await compileUnitClear(input.jobId)
    await updateJob(input.jobId, 'completed', 'verify', 1, {
      ...checkpoint,
      concepts: result.report.concepts,
      relations: result.report.relations,
      needsReview: result.report.needsReview,
      discarded: result.report.discarded,
      discardedReasons: result.report.discardedReasons ?? {},
      review: {
        concepts: result.needsReview.map((concept) => ({
          entityId: concept.entityId,
          name: concept.name,
          type: concept.type,
          confidence: concept.confidence,
          sourceCfis: concept.sourceCfis,
        })),
        merges: result.reviewMerges,
      },
    })
    // 指纹基线失败不应否定已完成的编译，下次增量会提示基线缺失。
    await saveCompileSnapshot(input.bookId, input.chapterIds).catch(() => undefined)
    // 丢弃与失败明细只在内存里活到面板关闭；关系被全丢时没有它就无从判断是误杀还是正确拒绝。
    await writeCompileRaw(
      input.bookId,
      `${JSON.stringify(
        {
          kind: 'compile-diagnostics',
          jobId: input.jobId,
          bookId: input.bookId,
          version: input.version,
          savedAt: new Date().toISOString(),
          report: result.report,
          discarded: result.discarded,
          failures: result.failures,
        },
        null,
        2,
      )}\n`,
    ).catch(() => undefined)
    return {
      status: 'completed',
      jobId: input.jobId,
      report: result.report,
      estimate: input.estimate,
      written: stats.written,
      skipped: stats.skipped,
    }
  } catch (error) {
    if (budgetExhausted) {
      const message = gateMessage('daily_limit')
      await updateJob(
        input.jobId,
        'paused',
        'concepts',
        0.1,
        { ...checkpoint, pausedAt: Date.now() },
        message,
      )
      return {
        status: 'paused',
        jobId: input.jobId,
        estimate: input.estimate,
        error: message,
        written: 0,
        skipped: 0,
      }
    }
    if (error instanceof CompileCancelled || controller.signal.aborted) {
      await updateJob(
        input.jobId,
        'paused',
        'concepts',
        0.1,
        { ...checkpoint, pausedAt: Date.now() },
        translate('编译已取消，检查点已保留，可续编'),
      )
      return {
        status: 'paused',
        jobId: input.jobId,
        estimate: input.estimate,
        error: translate('编译已取消，检查点已保留，可续编'),
        written: 0,
        skipped: 0,
      }
    }
    const message = redactSecrets(error instanceof Error ? error.message : String(error))
    await updateJob(input.jobId, 'failed', 'concepts', 0.1, checkpoint, message)
    return {
      status: 'failed',
      jobId: input.jobId,
      estimate: input.estimate,
      error: message,
      written: 0,
      skipped: 0,
    }
  } finally {
    activeCompiles.delete(input.jobId)
  }
}

export async function runCompile(input: CompileInput): Promise<CompileResult> {
  const depth = input.depth ?? (await loadCompileDepth())
  const chapterIds = input.chapterIds?.length ? input.chapterIds : undefined
  const preflight = await preflightCompile(input.bookId, depth, chapterIds)
  if (!preflight.gate.allowed) {
    return {
      status: 'blocked',
      estimate: preflight.estimate,
      gate: preflight.gate,
      written: 0,
      skipped: 0,
    }
  }
  if (!preflight.gate.providerId || !preflight.gate.provider) {
    return {
      status: 'blocked',
      estimate: preflight.estimate,
      gate: preflight.gate,
      error: translate('尚未选择 AI 服务'),
      written: 0,
      skipped: 0,
    }
  }
  const jobs = await listCompileJobs(input.bookId)
  if (jobs.some((job) => job.status === 'running')) {
    return {
      status: 'blocked',
      estimate: preflight.estimate,
      error: translate('同一本书已有编译任务在运行'),
      written: 0,
      skipped: 0,
    }
  }
  if (jobs.some((job) => job.status === 'paused')) {
    return {
      status: 'blocked',
      estimate: preflight.estimate,
      error: translate('本书有暂停中的编译任务，请续编或先取消'),
      written: 0,
      skipped: 0,
    }
  }

  const jobId = input.job?.id ?? `compile-${crypto.randomUUID()}`
  const version = input.job?.version ?? (preflight.latestJob?.version ?? 0) + 1
  // 助手发起的任务已由 Rust 落库并记审计，这里只执行，避免同一编译出现两条任务。
  if (!input.job) {
    await createCompileJob({
      id: jobId,
      bookId: input.bookId,
      status: 'queued',
      stage: 'extract',
      costEstimate: null,
      version,
    })
  }
  return executeCompile({
    jobId,
    bookId: input.bookId,
    bookTitle: preflight.bookTitle,
    version,
    depth,
    chapterIds,
    providerId: preflight.gate.providerId,
    provider: preflight.gate.provider,
    estimate: preflight.estimate,
    resume: false,
  })
}

/** 续编沿用原任务与版本号，已完成步骤由缓存跳过，不重复计费。 */
export async function resumeCompile(jobId: string): Promise<CompileResult> {
  const job = await getCompileJob(jobId)
  if (!job) throw new Error(translate('编译任务不存在'))
  if (job.status !== 'paused' && job.status !== 'failed') {
    throw new Error(translate('只有暂停或失败的编译任务可以续编'))
  }
  const checkpoint = checkpointOf(job)
  const depth = normalizeCompileDepth(checkpoint.depth)
  const chapterIds = Array.isArray(checkpoint.chapterIds)
    ? checkpoint.chapterIds.filter((id): id is string => typeof id === 'string')
    : undefined
  const estimate = estimateFromChapters(
    compilableChapters(await listChapters(job.bookId)).map((chapter) => chapter.charCount),
    depth,
  )
  const gate = await checkAiGate()
  if (!gate.allowed) {
    return { status: 'blocked', estimate, gate, written: 0, skipped: 0 }
  }
  if (!gate.providerId || !gate.provider) {
    return {
      status: 'blocked',
      estimate,
      gate,
      error: translate('尚未选择 AI 服务'),
      written: 0,
      skipped: 0,
    }
  }
  const [books, jobs] = await Promise.all([listBooks(), listCompileJobs(job.bookId)])
  if (
    jobs.some(
      (other) => other.id !== jobId && (other.status === 'running' || other.status === 'paused'),
    )
  ) {
    return {
      status: 'blocked',
      estimate,
      error: translate('同一本书已有未完成的编译任务'),
      written: 0,
      skipped: 0,
    }
  }
  const bookTitle = books.find((book) => book.id === job.bookId)?.title ?? '知识库'
  return executeCompile({
    jobId,
    bookId: job.bookId,
    bookTitle,
    version: job.version,
    depth,
    chapterIds,
    providerId: gate.providerId,
    provider: gate.provider,
    estimate,
    resume: true,
  })
}

/** 取消运行中的编译；网关请求随 AbortSignal 中止，检查点保留。 */
export function cancelCompile(jobId: string): boolean {
  const controller = activeCompiles.get(jobId)
  if (!controller) return false
  controller.abort()
  return true
}

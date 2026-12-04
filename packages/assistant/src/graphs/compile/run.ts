/**
 * 编译图运行：把图更新映射成编译事件。
 *
 * 审批中断与问答图同构：`interrupt` 冒泡到 updates，宿主以
 * `Command({ resume })` 恢复；进程重启后从检查点读回待确认请求。
 */
import { Command } from '@langchain/langgraph'
import type { PromptLanguage } from '@glossa/core'
import { CompileCancelled } from '@glossa/knowledge'
import type { CompileApprovalDecision, CompileApprovalRequest, CompileGraph } from './graph.ts'
import type { CompileEstimate, CompileUnit } from './ports.ts'
import type { CompileStatus, CompileVerifyIssue, CompileVerifyReport } from './state.ts'

export type CompileEvent =
  | { type: 'run.started'; runId: string }
  | {
      type: 'compile.planned'
      version: number
      estimate: CompileEstimate
      units: Array<{ chapterId: string; chapterIndex: number; title: string }>
      skipped: number
    }
  | { type: 'confirmation.required'; kind: 'compile'; request: CompileApprovalRequest }
  | {
      type: 'compile.progress'
      done: number
      total: number
      chapterId: string
      unitTitle: string
    }
  | { type: 'compile.verify'; report: CompileVerifyReport }
  | { type: 'compile.published'; version: number }
  | { type: 'stage.finished'; stage: CompileStatus }
  | {
      type: 'run.finished'
      reason: 'completed' | 'rejected' | 'failed' | 'awaiting_approval'
      issues?: CompileVerifyIssue[]
    }
  | { type: 'run.aborted' }
  | { type: 'run.failed'; message: string }

export interface RunCompileInput {
  runId: string
  bookId: string
  depth: 'quick' | 'standard' | 'deep'
  language?: PromptLanguage
  /** 只编译这些章节序号；缺省整书。 */
  scope?: number[]
}

export type CompileApprovalHandler = (
  request: CompileApprovalRequest,
  signal: AbortSignal,
) => Promise<CompileApprovalDecision | 'cancelled'>

export interface RunCompileConfig {
  threadId: string
  runId: string
  signal?: AbortSignal
  approval?: CompileApprovalHandler
  /** 同时抽取的章节数；桌面 3–4，移动 1–2，缺省不限。 */
  maxConcurrency?: number
  /** 对上一次运行留下的编译确认做决定。 */
  resume?: CompileApprovalDecision
}

const isAbort = (error: unknown): boolean => error instanceof Error && error.name === 'AbortError'

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const isApprovalInterrupt = (value: unknown): value is { value: CompileApprovalRequest } =>
  typeof value === 'object' &&
  value !== null &&
  (value as { value?: { kind?: string } }).value?.kind === 'compile.confirm'

/** 从检查点读回待确认的编译计划；进程重启后界面据此恢复确认卡片。 */
export async function pendingCompileApproval(
  graph: CompileGraph,
  threadId: string,
): Promise<CompileApprovalRequest | null> {
  const snapshot = await graph.getState({ configurable: { thread_id: threadId } })
  for (const task of snapshot.tasks) {
    for (const interrupt of task.interrupts ?? []) {
      if (isApprovalInterrupt(interrupt)) return interrupt.value
    }
  }
  return null
}

interface ScanState {
  planned: Map<string, CompileUnit>
  total: number
  completed: Set<string>
}

const scanUpdates = (payload: unknown, scan: ScanState): CompileEvent[] => {
  if (typeof payload !== 'object' || payload === null) return []
  const events: CompileEvent[] = []
  for (const [node, update] of Object.entries(payload as Record<string, unknown>)) {
    if (typeof update !== 'object' || update === null) continue
    if (node === 'plan') {
      const planned = update as {
        version?: number
        estimate?: CompileEstimate
        units?: CompileUnit[]
        skipped?: CompileUnit[]
        artifacts?: Record<string, unknown>
      }
      for (const unit of planned.units ?? []) scan.planned.set(unit.chapterId, unit)
      scan.total = planned.units?.length ?? 0
      for (const chapterId of Object.keys(planned.artifacts ?? {})) {
        scan.completed.add(chapterId)
      }
      events.push({
        type: 'compile.planned',
        version: planned.version ?? 1,
        estimate: planned.estimate ?? {
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
          amountCny: 0,
          model: '',
        },
        units: (planned.units ?? []).map((unit) => ({
          chapterId: unit.chapterId,
          chapterIndex: unit.chapterIndex,
          title: unit.title,
        })),
        skipped: planned.skipped?.length ?? 0,
      })
      continue
    }
    if (node === 'awaitApproval') {
      const decided = update as { units?: CompileUnit[] }
      if (decided.units) scan.total = decided.units.length
      continue
    }
    if (node === 'extract') {
      const artifacts = (update as { artifacts?: Record<string, unknown> }).artifacts
      for (const chapterId of Object.keys(artifacts ?? {})) {
        if (scan.completed.has(chapterId)) continue
        scan.completed.add(chapterId)
        events.push({
          type: 'compile.progress',
          done: scan.completed.size,
          total: scan.total,
          chapterId,
          unitTitle: scan.planned.get(chapterId)?.title ?? chapterId,
        })
      }
      continue
    }
    if (node === 'merge') {
      events.push({ type: 'stage.finished', stage: 'merging' })
      continue
    }
    if (node === 'verify') {
      const report = (update as { verification?: CompileVerifyReport }).verification
      if (report) events.push({ type: 'compile.verify', report })
      continue
    }
    if (node === 'publish') {
      const version = (update as { publishedVersion?: number }).publishedVersion
      if (typeof version === 'number') {
        events.push({ type: 'compile.published', version })
      }
    }
  }
  return events
}

export async function* runCompile(
  graph: CompileGraph,
  input: RunCompileInput,
  config: RunCompileConfig,
): AsyncGenerator<CompileEvent> {
  yield { type: 'run.started', runId: config.runId }

  const signal = config.signal ?? new AbortController().signal
  const scan: ScanState = { planned: new Map(), total: 0, completed: new Set() }

  let next: unknown = config.resume
    ? new Command({ resume: config.resume })
    : {
        runId: input.runId,
        bookId: input.bookId,
        depth: input.depth,
        ...(input.language ? { language: input.language } : {}),
        ...(input.scope?.length ? { scope: input.scope } : {}),
      }

  try {
    for (;;) {
      if (signal.aborted) {
        yield { type: 'run.aborted' }
        return
      }

      let pending: unknown

      const stream = await graph.stream(
        next as never,
        {
          configurable: { thread_id: config.threadId },
          signal,
          streamMode: 'updates',
          recursionLimit: 32 + scan.total * 2,
          ...(config.maxConcurrency ? { maxConcurrency: config.maxConcurrency } : {}),
        } as never,
      )

      for await (const raw of stream as AsyncIterable<unknown>) {
        const payload =
          Array.isArray(raw) && raw.length === 3
            ? raw[2]
            : Array.isArray(raw) && raw.length === 2
              ? raw[1]
              : raw
        if (typeof payload !== 'object' || payload === null) continue
        const interrupts = (payload as { __interrupt__?: unknown[] }).__interrupt__
        if (Array.isArray(interrupts) && interrupts.length > 0) {
          pending = interrupts[0]
          continue
        }
        for (const event of scanUpdates(payload, scan)) yield event
      }

      if (pending === undefined) break
      if (!isApprovalInterrupt(pending)) break

      const request = pending.value
      yield { type: 'confirmation.required', kind: 'compile', request }

      if (!config.approval) {
        yield { type: 'run.finished', reason: 'awaiting_approval' }
        return
      }

      const decision = await config.approval(request, signal)
      if (decision === 'cancelled' || signal.aborted) {
        yield { type: 'run.aborted' }
        return
      }

      if (decision.chapterIds?.length) {
        scan.total = decision.chapterIds.length
      }
      next = new Command({ resume: decision })
    }

    if (signal.aborted) {
      yield { type: 'run.aborted' }
      return
    }

    const state = await graph.getState({ configurable: { thread_id: config.threadId } })
    const values = state.values as {
      status?: CompileStatus
      verification?: CompileVerifyReport
      publishedVersion?: number
    }

    if (values.status === 'published') {
      yield { type: 'stage.finished', stage: 'published' }
      yield { type: 'run.finished', reason: 'completed' }
      return
    }
    if (values.status === 'rejected') {
      yield { type: 'run.finished', reason: 'rejected' }
      return
    }
    yield {
      type: 'run.finished',
      reason: 'failed',
      ...(values.verification?.issues?.length ? { issues: values.verification.issues } : {}),
    }
  } catch (error) {
    if (isAbort(error) || signal.aborted || error instanceof CompileCancelled) {
      yield { type: 'run.aborted' }
      return
    }
    yield { type: 'run.failed', message: messageOf(error) }
  }
}

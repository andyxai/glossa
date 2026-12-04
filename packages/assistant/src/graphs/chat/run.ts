/**
 * 问答图运行：把框架原生流映射成 AssistantEvent。
 *
 * agent 作为子图嵌套在问答图里，必须用 `subgraphs: true` 才能拿到子图的
 * messages / tools 事件；审批中断会从子图冒泡到父图的 updates。
 */
import { AIMessage, AIMessageChunk, ToolMessage } from '@langchain/core/messages'
import { Command } from '@langchain/langgraph'
import { isToolApprovalInterrupt } from 'langchain'
import type { CitationReport } from '../../context/citations.ts'
import type { AssistantEvent, ChatMessage } from '../../events.ts'
import type { ToolApprovalRequest } from '../agent/graph.ts'
import { textOfContent, toBaseMessage } from '../agent/messages.ts'
import type { ApprovalHandler } from '../agent/run.ts'
import type { ChatGraph } from './graph.ts'
import type { ChatMode, ChatScope } from './state.ts'

export interface RunChatInput {
  messages: ChatMessage[]
  /** 已落库的消息条数（含本轮用户消息）。 */
  persistedCount: number
  sessionId: string
  sessionVersion?: number
  branchId?: string
  mode?: ChatMode
  scope?: ChatScope
  bookId?: string
  round?: number
  stepBudget?: number
  systemPrompt: string
}

export interface RunChatConfig {
  threadId: string
  runId: string
  signal?: AbortSignal
  approval?: ApprovalHandler
  resume?: { decision: 'allowed-once' | 'rejected' }
  /** 框架回调（如 GlossaRunCollector），挂到 graph.stream 采集 llm/tool/chain span。 */
  callbacks?: readonly unknown[]
}

type StreamEntry = [string[] | string, string, unknown]

const isAbort = (error: unknown): boolean => error instanceof Error && error.name === 'AbortError'

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const parseToolResult = (output: unknown): unknown => {
  if (typeof output !== 'string') return output
  try {
    return JSON.parse(output)
  } catch {
    return output
  }
}

type ApprovalValue = {
  tool_call_id: string
  name: string
  args?: Record<string, unknown>
  description?: string
}

const normalizeEntry = (raw: unknown): StreamEntry | null => {
  if (!Array.isArray(raw)) return null
  if (raw.length === 3) {
    const [namespace, mode, payload] = raw as [unknown, unknown, unknown]
    return [Array.isArray(namespace) ? (namespace as string[]) : [], String(mode), payload]
  }
  if (raw.length === 2) {
    return [[], String(raw[0]), raw[1]]
  }
  return null
}

export interface PendingToolApproval {
  toolCallId: string
  name: string
  args: Record<string, unknown>
  summary: string
}

/** 从检查点读回待确认的写工具；进程重启后界面据此恢复审批卡片。 */
export async function pendingToolApprovals(
  graph: ChatGraph,
  threadId: string,
): Promise<PendingToolApproval[]> {
  const snapshot = await graph.getState({ configurable: { thread_id: threadId } })
  const out: PendingToolApproval[] = []
  for (const task of snapshot.tasks) {
    for (const interrupt of task.interrupts ?? []) {
      if (!isToolApprovalInterrupt(interrupt as never)) continue
      const value = (interrupt as { value: ApprovalValue }).value
      out.push({
        toolCallId: value.tool_call_id,
        name: value.name,
        args: value.args ?? {},
        summary: value.description ?? '',
      })
    }
  }
  return out
}

const citationsOf = (state: unknown): CitationReport | undefined => {
  const value = (state as { values?: { citations?: CitationReport } } | undefined)?.values
  return value?.citations
}

export async function* runChat(
  graph: ChatGraph,
  input: RunChatInput,
  config: RunChatConfig,
): AsyncGenerator<AssistantEvent> {
  yield { type: 'run.started', runId: config.runId }

  const signal = config.signal ?? new AbortController().signal

  if (config.resume?.decision === 'rejected') {
    for (const pending of await pendingToolApprovals(graph, config.threadId)) {
      yield {
        type: 'tool.finished',
        toolCallId: pending.toolCallId,
        name: pending.name,
        ok: false,
        error: '用户拒绝',
      }
    }
  }

  let next: unknown = config.resume
    ? new Command({
        resume:
          config.resume.decision === 'allowed-once'
            ? { type: 'approve' }
            : { type: 'reject', message: '用户拒绝执行该工具' },
      })
    : {
        messages: input.messages.map(toBaseMessage),
        persistedCount: input.persistedCount,
        sessionId: input.sessionId,
        sessionVersion: input.sessionVersion ?? 0,
        ...(input.branchId ? { branchId: input.branchId } : {}),
        mode: input.mode ?? 'direct',
        scope: input.scope ?? 'book',
        ...(input.bookId ? { bookId: input.bookId } : {}),
        round: input.round ?? 0,
        stepBudget: input.stepBudget ?? 8,
        systemPrompt: input.systemPrompt,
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
          streamMode: ['messages', 'tools', 'updates'] as never,
          subgraphs: true,
          recursionLimit: Math.max(40, (input.stepBudget ?? 8) * 8 + 8),
          ...(config.callbacks ? { callbacks: config.callbacks } : {}),
        } as never,
      )

      for await (const raw of stream as AsyncIterable<unknown>) {
        const entry = normalizeEntry(raw)
        if (!entry) continue
        const [, mode, payload] = entry

        if (mode === 'messages') {
          const message = (payload as [unknown, unknown] | undefined)?.[0]
          if (AIMessageChunk.isInstance(message as never)) {
            const text = textOfContent((message as AIMessageChunk).content)
            if (text) yield { type: 'text.delta', text }
          }
          continue
        }

        if (mode === 'tools') {
          const event = payload as {
            event?: string
            toolCallId?: string
            name?: string
            output?: unknown
            error?: unknown
          }
          const toolCallId = event.toolCallId ?? ''
          const name = event.name ?? ''
          if (event.event === 'on_tool_start') {
            yield { type: 'tool.started', toolCallId, name }
          } else if (event.event === 'on_tool_end') {
            const failed =
              ToolMessage.isInstance(event.output as never) &&
              (event.output as ToolMessage).status === 'error'
            yield {
              type: 'tool.finished',
              toolCallId,
              name,
              ok: !failed,
              result: failed ? undefined : parseToolResult(event.output),
              ...(failed ? { error: textOfContent((event.output as ToolMessage).content) } : {}),
            }
          } else if (event.event === 'on_tool_error') {
            yield {
              type: 'tool.finished',
              toolCallId,
              name,
              ok: false,
              error: messageOf(event.error),
            }
          }
          continue
        }

        if (mode === 'updates') {
          const interrupts = (payload as { __interrupt__?: unknown[] })?.__interrupt__
          if (Array.isArray(interrupts) && interrupts.length > 0) {
            pending = interrupts[0]
          }
        }
      }

      if (pending === undefined) break

      if (!isToolApprovalInterrupt(pending as never)) break
      const approval = (pending as { value: ApprovalValue }).value
      const request: ToolApprovalRequest = {
        kind: 'tool',
        toolCallId: approval.tool_call_id,
        name: approval.name,
        args: approval.args ?? {},
        summary: approval.description ?? '',
      }

      yield {
        type: 'confirmation.required',
        toolCallId: request.toolCallId,
        name: request.name,
      }

      const outcome = config.approval ? await config.approval(request, signal) : 'rejected'

      if (outcome === 'cancelled' || signal.aborted) {
        yield { type: 'run.aborted' }
        return
      }

      if (outcome !== 'allowed-once') {
        yield {
          type: 'tool.finished',
          toolCallId: request.toolCallId,
          name: request.name,
          ok: false,
          error: '用户拒绝',
        }
        next = new Command({
          resume: { type: 'reject', message: '用户拒绝执行该工具' },
        })
      } else {
        next = new Command({ resume: { type: 'approve' } })
      }
    }

    if (signal.aborted) {
      yield { type: 'run.aborted' }
      return
    }

    const state = await graph.getState({
      configurable: { thread_id: config.threadId },
    })
    const citations = citationsOf(state)
    for (const citation of citations?.citations ?? []) {
      yield {
        type: 'citation',
        label: citation.label,
        passageId: citation.passageId,
        ...(citation.cfi ? { cfi: citation.cfi } : {}),
        ...(citation.path ? { path: citation.path } : {}),
        ...(citation.bookId ? { bookId: citation.bookId } : {}),
        ...(citation.chapterId ? { chapterId: citation.chapterId } : {}),
        ...(typeof citation.chapterIndex === 'number'
          ? { chapterIndex: citation.chapterIndex }
          : {}),
      }
    }

    const messages = ((state.values as { messages?: unknown[] })?.messages ?? []) as unknown[]
    const last = [...messages]
      .reverse()
      .find((message) => AIMessage.isInstance(message as never)) as AIMessage | undefined
    yield {
      type: 'run.finished',
      reason: (last?.tool_calls?.length ?? 0) > 0 ? 'max_steps' : 'completed',
      ...(citations && {
        citationAssessment: { sourceStatus: citations.sourceStatus, support: citations.support },
      }),
    }
  } catch (error) {
    if (isAbort(error) || signal.aborted) {
      yield { type: 'run.aborted' }
      return
    }
    if ((error as { name?: string } | null)?.name === 'ModelCallLimitMiddlewareError') {
      yield { type: 'run.finished', reason: 'max_steps' }
      return
    }
    if ((error as { name?: string } | null)?.name === 'AgentBudgetError') {
      yield { type: 'run.finished', reason: 'budget' }
      return
    }
    if (signal.aborted) {
      yield { type: 'run.aborted' }
      return
    }
    yield { type: 'run.failed', message: messageOf(error) }
  }
}

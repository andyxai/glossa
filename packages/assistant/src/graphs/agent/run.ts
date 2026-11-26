/**
 * 框架原生流 → 应用事件。
 *
 * token、工具生命周期和中断都来自 LangGraph 的 `messages` / `tools` / `updates`
 * 流模式，不再由节点手写 writer。审批仍然通过既有 ApprovalGate 回调交给界面，
 * 但暂停/恢复由框架的 interrupt + Command 完成，可跨进程续跑。
 */
import { AIMessage, AIMessageChunk, ToolMessage } from '@langchain/core/messages'
import { Command } from '@langchain/langgraph'
import { isToolApprovalInterrupt } from 'langchain'
import type { ApprovalOutcome, AssistantEvent, ChatMessage } from '../../events.ts'
import type { AssistantAgent, ToolApprovalRequest } from './graph.ts'
import { textOfContent, toBaseMessage } from './messages.ts'

export type ApprovalHandler = (
  request: ToolApprovalRequest,
  signal: AbortSignal,
) => Promise<ApprovalOutcome>

export interface RunAgentInput {
  messages: ChatMessage[]
}

export interface RunAgentConfig {
  threadId: string
  runId: string
  stepBudget?: number
  signal?: AbortSignal
  approval?: ApprovalHandler
  /** 从已中断的 thread 续跑；跨进程恢复时用。 */
  resume?: { decision: 'allowed-once' | 'rejected' }
}

type StreamTuple = [string, unknown]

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

/** 从检查点快照里读出所有待审批的工具调用（跨进程恢复用）。 */
const pendingApprovals = async (
  agent: AssistantAgent,
  threadId: string,
): Promise<ApprovalValue[]> => {
  const snapshot = await agent.graph.getState({
    configurable: { thread_id: threadId },
  })
  const out: ApprovalValue[] = []
  for (const task of snapshot.tasks) {
    for (const interrupt of task.interrupts ?? []) {
      if (!isToolApprovalInterrupt(interrupt as never)) continue
      out.push((interrupt as { value: ApprovalValue }).value)
    }
  }
  return out
}

export async function* runAgent(
  agent: AssistantAgent,
  input: RunAgentInput,
  config: RunAgentConfig,
): AsyncGenerator<AssistantEvent> {
  yield { type: 'run.started', runId: config.runId }

  const signal = config.signal ?? new AbortController().signal

  // 跨进程拒绝：框架不会为「没执行的工具」发 tools 流事件，
  // 这里从恢复点的 interrupt 里补一条，界面才能收起审批态。
  if (config.resume?.decision === 'rejected') {
    for (const pending of await pendingApprovals(agent, config.threadId)) {
      yield {
        type: 'tool.finished',
        toolCallId: pending.tool_call_id,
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
    : { messages: input.messages.map(toBaseMessage) }

  try {
    for (;;) {
      if (signal.aborted) {
        yield { type: 'run.aborted' }
        return
      }

      let pending: unknown

      const stream = await agent.stream(next as never, {
        configurable: { thread_id: config.threadId },
        signal,
        streamMode: ['messages', 'tools', 'updates'] as never,
        recursionLimit: Math.max(25, (config.stepBudget ?? 8) * 4 + 1),
      })

      for await (const raw of stream as AsyncIterable<StreamTuple | unknown>) {
        if (!Array.isArray(raw)) continue
        const [mode, payload] = raw as StreamTuple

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

    const state = await agent.graph.getState({
      configurable: { thread_id: config.threadId },
    })
    const messages = (state.values as { messages?: unknown[] })?.messages ?? []
    const last = [...messages]
      .reverse()
      .find((message) => AIMessage.isInstance(message as never)) as AIMessage | undefined
    const pendingCalls = last?.tool_calls?.length ?? 0
    yield {
      type: 'run.finished',
      reason: pendingCalls > 0 ? 'max_steps' : 'completed',
    }
  } catch (error) {
    if (isAbort(error) || signal.aborted) {
      yield { type: 'run.aborted' }
      return
    }
    // modelCallLimitMiddleware(exitBehavior:'error') 抛出的超限错误。
    if ((error as { name?: string } | null)?.name === 'ModelCallLimitMiddlewareError') {
      yield { type: 'run.finished', reason: 'max_steps' }
      return
    }
    // 调用方在模型流里的预算前置检查。
    if ((error as { name?: string } | null)?.name === 'AgentBudgetError') {
      yield { type: 'run.finished', reason: 'budget' }
      return
    }
    yield { type: 'run.failed', message: messageOf(error) }
  }
}

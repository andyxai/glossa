import { RunCollectorCallbackHandler } from '@langchain/core/tracers/run_collector'
import { redactSecrets } from './budget.ts'

// 过程数据采集器：复用框架 BaseTracer 的 span 树与生命周期（D7），
// 自研只做白名单收敛 + 脱敏 + 限额 + 落库端口（D8）。
// 白名单与限额见 assistant-trace-and-evolution.md §3.2 / §4.4。不存任何正文。

export interface TraceEvent {
  seq: number
  ts: number
  eventType: string
  spanId?: string
  parentSpanId?: string
  payloadJson: string
  payloadBytes: number
}

export interface TraceStore {
  begin(run: Record<string, unknown>): Promise<void>
  append(runId: string, events: TraceEvent[]): Promise<void>
  finish(runId: string, summary: Record<string, unknown>): Promise<void>
}

// 框架 Run 的结构子集（避免直接依赖 langsmith 包）。
// id 在基类 BaseRun 里可选，这里保持可选以满足 persistRun 覆写的参数逆变。
export interface FrameworkRun {
  id?: string
  name: string
  run_type: string
  start_time?: number | string
  end_time?: number | string
  error?: string
  inputs?: unknown
  outputs?: unknown
  parent_run_id?: string
  trace_id?: string
  dotted_order?: string
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
  // 框架只对根 run 调 persistRun，整棵 span 树嵌套在 child_runs 里。
  child_runs?: FrameworkRun[]
}

const MAX_EVENT_BYTES = 4096
const MAX_EVENTS_PER_RUN = 500

const toMs = (t?: number | string): number => {
  if (typeof t === 'number') return t
  if (typeof t === 'string') return Date.parse(t) || Date.now()
  return Date.now()
}

const bytesOf = (s: string): number => new TextEncoder().encode(s).length

async function hash16(value: unknown): Promise<string> {
  const data = new TextEncoder().encode(JSON.stringify(value ?? null))
  const digest = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 16)
}

const jsonBytes = (value: unknown): number => bytesOf(JSON.stringify(value ?? null))

const passageCount = (outputs: unknown): number => {
  if (Array.isArray(outputs)) return outputs.length
  const docs = (outputs as { documents?: unknown[] } | null)?.documents
  return Array.isArray(docs) ? docs.length : 0
}

export class GlossaRunCollector extends RunCollectorCallbackHandler {
  private seq = 0
  private eventCount = 0
  private truncated = false
  private modelCalls = 0
  private toolCalls = 0
  private toolErrors = 0
  private inputTokens = 0
  private outputTokens = 0
  private readonly store: TraceStore
  readonly runId: string

  constructor(store: TraceStore, runId: string) {
    super()
    this.store = store
    this.runId = runId
  }

  /** run 级聚合，供 finish 回写 assistant_runs 的指标列。 */
  metrics(): {
    modelCalls: number
    toolCalls: number
    toolErrors: number
    inputTokens: number
    outputTokens: number
  } {
    return {
      modelCalls: this.modelCalls,
      toolCalls: this.toolCalls,
      toolErrors: this.toolErrors,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
    }
  }

  protected async persistRun(run: FrameworkRun): Promise<void> {
    // BaseTracer._endTrace 只对根 run 调 persistRun，llm/tool/retriever 子 span
    // 嵌套在 child_runs 里；后序遍历整棵树，子 span 先于父 run.finished 落库。
    const children = run.child_runs
    if (Array.isArray(children)) {
      for (const child of children) await this.persistRun(child)
    }
    const mapped = await this.mapRun(run)
    for (const m of mapped) this.appendEvent(m.eventType, m.payload, m.spanId, m.parentSpanId, m.ts)
  }

  /** 产品层补框架不发的事件（context.assembled / recall 判定 / verify / commit / approval）。 */
  appendEvent(
    eventType: string,
    payload: Record<string, unknown>,
    spanId?: string,
    parentSpanId?: string,
    ts?: number,
  ): void {
    if (this.eventCount >= MAX_EVENTS_PER_RUN) {
      if (!this.truncated) {
        this.truncated = true
        this.push('trace.truncated', { droppedEvents: true }, undefined, undefined, Date.now())
      }
      return
    }
    this.push(eventType, payload, spanId, parentSpanId, ts ?? Date.now())
  }

  private push(
    eventType: string,
    payload: Record<string, unknown>,
    spanId?: string,
    parentSpanId?: string,
    ts = Date.now(),
  ): void {
    let payloadJson = JSON.stringify(payload)
    let payloadBytes = bytesOf(payloadJson)
    if (payloadBytes > MAX_EVENT_BYTES) {
      payloadJson = JSON.stringify({ truncated: true, originalBytes: payloadBytes })
      payloadBytes = bytesOf(payloadJson)
    }
    this.seq += 1
    this.eventCount += 1
    const event: TraceEvent = {
      seq: this.seq,
      ts,
      eventType,
      spanId,
      parentSpanId,
      payloadJson,
      payloadBytes,
    }
    void this.store.append(this.runId, [event]).catch(() => undefined)
  }

  private async mapRun(run: FrameworkRun): Promise<
    Array<{
      eventType: string
      payload: Record<string, unknown>
      spanId?: string
      parentSpanId?: string
      ts?: number
    }>
  > {
    const start = toMs(run.start_time)
    const end = toMs(run.end_time)
    const durationMs = Math.max(0, end - start)
    const spanId = run.id
    const parentSpanId = run.parent_run_id
    const base = { spanId, parentSpanId }

    if (run.run_type === 'llm') {
      this.modelCalls += 1
      if (run.error) {
        return [
          {
            ...base,
            eventType: 'model.error',
            ts: end,
            payload: { message: redactSecrets(run.error).slice(0, 500), durationMs },
          },
        ]
      }
      this.inputTokens += run.prompt_tokens ?? 0
      this.outputTokens += run.completion_tokens ?? 0
      return [
        {
          ...base,
          eventType: 'model.response',
          ts: end,
          payload: {
            inputTokens: run.prompt_tokens ?? 0,
            outputTokens: run.completion_tokens ?? 0,
            durationMs,
            textChars: jsonBytes(run.outputs),
          },
        },
      ]
    }

    if (run.run_type === 'tool') {
      this.toolCalls += 1
      if (run.error) this.toolErrors += 1
      const argsHash = await hash16(run.inputs)
      return [
        {
          ...base,
          eventType: 'tool.started',
          ts: start,
          payload: {
            toolCallId: run.id,
            name: run.name,
            argsHash,
            argsBytes: jsonBytes(run.inputs),
          },
        },
        {
          ...base,
          eventType: 'tool.finished',
          ts: end,
          payload: {
            toolCallId: run.id,
            name: run.name,
            ok: !run.error,
            ...(run.error
              ? { code: 'ERROR', message: redactSecrets(run.error).slice(0, 500) }
              : {}),
            durationMs,
            resultBytes: jsonBytes(run.outputs),
          },
        },
      ]
    }

    if (run.run_type === 'retriever') {
      return [
        {
          ...base,
          eventType: 'recall.result',
          ts: end,
          payload: { total: passageCount(run.outputs), durationMs },
        },
      ]
    }

    if (run.run_type === 'chain' && !run.parent_run_id) {
      return [
        {
          ...base,
          eventType: run.error ? 'run.failed' : 'run.finished',
          ts: end,
          payload: {
            reason: run.error ? redactSecrets(run.error).slice(0, 500) : 'completed',
            durationMs,
          },
        },
      ]
    }

    return []
  }
}

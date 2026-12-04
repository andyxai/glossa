import { invoke } from '@tauri-apps/api/core'
import type { TraceEvent, TraceStore } from '@glossa/assistant'

// 过程数据落库端口：客户端缓冲满 32 条或 500ms 批量 append（§4.2）。
// 命令由 src-tauri assistant_trace.rs 提供、lib.rs 注册（trace_begin/append/finish）。

const BATCH_SIZE = 32
const FLUSH_MS = 500

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>

export function createTauriTraceStore(invokeFn: Invoke = invoke): TraceStore {
  const buffers = new Map<string, TraceEvent[]>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  const flush = (runId: string): Promise<void> => {
    const events = buffers.get(runId) ?? []
    buffers.delete(runId)
    const timer = timers.get(runId)
    if (timer) {
      clearTimeout(timer)
      timers.delete(runId)
    }
    if (events.length === 0) return Promise.resolve()
    return invokeFn('trace_append', { runId, events }).then(() => undefined)
  }

  return {
    async begin(run) {
      await invokeFn('trace_begin', { run })
    },
    async append(runId, events) {
      const buffer = buffers.get(runId) ?? []
      buffer.push(...events)
      buffers.set(runId, buffer)
      if (buffer.length >= BATCH_SIZE) {
        await flush(runId)
        return
      }
      if (!timers.has(runId)) {
        timers.set(
          runId,
          setTimeout(() => void flush(runId).catch(() => undefined), FLUSH_MS),
        )
      }
    },
    async finish(runId, summary) {
      await flush(runId)
      await invokeFn('trace_finish', { runId, summary })
    },
  }
}

/** 测试用：记录调用，不触达 Tauri。 */
export function createMemoryTraceStore(): TraceStore & {
  calls: Array<{ cmd: string; args: Record<string, unknown> }>
} {
  const calls: Array<{ cmd: string; args: Record<string, unknown> }> = []
  return {
    calls,
    async begin(run) {
      calls.push({ cmd: 'trace_begin', args: { run } })
    },
    async append(runId, events) {
      calls.push({ cmd: 'trace_append', args: { runId, events } })
    },
    async finish(runId, summary) {
      calls.push({ cmd: 'trace_finish', args: { runId, summary } })
    },
  }
}

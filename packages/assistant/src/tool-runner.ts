import type { ToolDescriptor, ToolExecutor } from './events.ts'

export const isAbort = (error: unknown): boolean =>
  error instanceof Error && error.name === 'AbortError'

export const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * 工具侧失败必须变成 Error：Tauri 的 invoke 会以字符串 reject，
 * 而 LangChain 中间件给错误挂 cause 时，对原始字符串赋值在 JavaScriptCore
 * 里会抛 “Attempted to assign to readonly property.”，把真实错误盖掉。
 */
export const asToolError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error))

export const descriptorOf = (tool: ToolExecutor): ToolDescriptor => ({
  name: tool.name,
  description: tool.description,
  permission: tool.permission,
  timeoutMs: tool.timeoutMs,
  parameters: tool.parameters,
})

/** 单次工具执行的超时与取消；循环归属由调用方（agent 图）决定。 */
export async function executeWithLimit(
  tool: ToolExecutor,
  args: Record<string, unknown>,
  signal: AbortSignal,
  toolCallId?: string,
): Promise<unknown> {
  if (signal.aborted) {
    throw Object.assign(new Error('已取消'), { name: 'AbortError' })
  }
  const timeoutMs = Math.max(1, tool.timeoutMs ?? 15_000)
  return new Promise((resolve, reject) => {
    const controller = new AbortController()
    let settled = false
    const finish = (action: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      action()
    }
    const onAbort = () => {
      controller.abort(signal.reason)
      finish(() => reject(Object.assign(new Error('已取消'), { name: 'AbortError' })))
    }
    const timer = setTimeout(() => {
      controller.abort(new Error('timeout'))
      finish(() => reject(Object.assign(new Error('工具超时'), { name: 'TimeoutError' })))
    }, timeoutMs)
    if (signal.aborted) {
      controller.abort(signal.reason)
      finish(() => reject(Object.assign(new Error('已取消'), { name: 'AbortError' })))
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      tool
        .execute(args, { signal: controller.signal, toolCallId })
        .then((value) => finish(() => resolve(value)))
        .catch((error) => finish(() => reject(asToolError(error))))
    } catch (error) {
      finish(() => reject(asToolError(error)))
    }
  })
}

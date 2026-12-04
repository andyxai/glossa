/**
 * 写工具审批。
 *
 * 语义与 `humanInTheLoopMiddleware` 的 per_call 模式一致：中断值保持
 * `{ type: 'tool_approval', tool_call_id, name, args, description }`，
 * 恢复值为 `{ type: 'approve' } | { type: 'reject', message }`，
 * 界面与检查点恢复逻辑不需要区分是哪个实现。
 *
 * 自己实现而不是直接用框架中间件，是因为后者在 WebView 的浏览器构建里
 * 拿不到 AsyncLocalStorage 上下文（见 `interrupt-scope.ts`）。
 */
import { ToolMessage } from '@langchain/core/messages'
import { interrupt } from '@langchain/langgraph'
import { createMiddleware } from 'langchain'
import { withInterruptConfig } from './interrupt-scope.ts'

interface ApprovalValue {
  type: 'tool_approval'
  tool_call_id: string
  name: string
  args: Record<string, unknown>
  description: string
}

type Decision = { type?: string; message?: string }

export const createWriteApprovalMiddleware = (toolNames: readonly string[]) => {
  const gated = new Set(toolNames)
  return createMiddleware({
    name: 'GlossaWriteApproval',
    wrapToolCall: async (request, handler) => {
      const { toolCall } = request
      if (!gated.has(toolCall.name)) return handler(request)
      if (toolCall.id == null) {
        throw new Error(
          `Tool call \`${toolCall.name}\` has no ID, so its result can't be matched to it.`,
        )
      }
      const value: ApprovalValue = {
        type: 'tool_approval',
        tool_call_id: toolCall.id,
        name: toolCall.name,
        args: (toolCall.args ?? {}) as Record<string, unknown>,
        description: `${toolCall.name} 需要确认后才会写入。`,
      }
      const runtime = request.runtime as unknown as {
        configurable?: Record<string, unknown>
      }
      const decision = withInterruptConfig(runtime.configurable, () =>
        interrupt(value as never),
      ) as Decision | undefined
      if (decision?.type === 'approve') {
        try {
          return await handler(request)
        } catch (error) {
          /**
           * 框架默认会重抛中间件里的工具错误，整轮就断了；
           * 这里回填成工具消息，模型能看见「项目不存在」并自己改参数重试。
           * 中断与取消要继续上抛，不能当成工具失败。
           */
          const name = (error as { name?: string })?.name
          if (name === 'AbortError' || name === 'GraphInterrupt') throw error
          return new ToolMessage({
            content: error instanceof Error ? error.message : String(error),
            name: toolCall.name,
            tool_call_id: toolCall.id,
            status: 'error',
          })
        }
      }
      return new ToolMessage({
        content: decision?.message ?? `用户拒绝执行该工具：${toolCall.name}`,
        name: toolCall.name,
        tool_call_id: toolCall.id,
        status: 'error',
      })
    },
  })
}

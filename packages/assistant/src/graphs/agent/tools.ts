/**
 * 把项目内 ToolExecutor 适配成 LangChain 工具。
 *
 * 只做字段翻译与超时/取消封装；并行调用、参数校验、未知工具、错误回填
 * 与 ToolMessage 生成由框架的 ToolNode 负责。
 */
import { DynamicStructuredTool, type StructuredToolInterface } from '@langchain/core/tools'
import type { ToolExecutor } from '../../events.ts'
import { executeWithLimit } from '../../tool-runner.ts'

const EMPTY_SCHEMA = {
  type: 'object',
  properties: {},
  additionalProperties: true,
} as const

export type LangChainTool = StructuredToolInterface

export function createLangChainTools(
  tools: ToolExecutor[],
  fallbackSignal: AbortSignal,
): LangChainTool[] {
  return tools.map(
    (tool) =>
      new DynamicStructuredTool({
        name: tool.name,
        description: tool.description,
        // ToolDescriptor.parameters 本来就是 JSON Schema，直接交给框架，
        // 不在这里再维护一份 Zod 定义。
        schema: (tool.parameters ?? EMPTY_SCHEMA) as Record<string, unknown>,
        func: async (input, _runManager, config) => {
          // 运行时配置里有 toolCallId，但当前 LangChain 的 RunnableConfig 类型未声明。
          const toolCallId = (config as { toolCallId?: string } | undefined)?.toolCallId
          const result = await executeWithLimit(
            tool,
            (input ?? {}) as Record<string, unknown>,
            config?.signal ?? fallbackSignal,
            toolCallId,
          )
          return JSON.stringify(result ?? null)
        },
      }) as LangChainTool,
  )
}

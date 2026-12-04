/**
 * 应用内 ChatMessage 与 LangChain 消息对象的边界。
 *
 * 图状态、检查点和流事件都由框架持有；应用只在入口/出口做一次转换，
 * 不维护第二套消息语义。
 */
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from '@langchain/core/messages'
import type { ChatMessage } from '../../events.ts'

type ContentPart = { type?: string; text?: string }

/** 多模态内容块里只取文本；本项目暂不下发图片。 */
export function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => {
      if (typeof part === 'string') return part
      const text = (part as ContentPart | null)?.text
      return typeof text === 'string' ? text : ''
    })
    .join('')
}

export function toBaseMessage(message: ChatMessage): BaseMessage {
  switch (message.role) {
    case 'system':
      return new SystemMessage(message.content)
    case 'user':
      return new HumanMessage(message.content)
    case 'assistant':
      return new AIMessage({
        content: message.content,
        ...(message.toolCalls?.length
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                type: 'tool_call' as const,
                name: call.name,
                args: call.arguments,
                id: call.id,
              })),
            }
          : {}),
      })
    case 'tool':
      return new ToolMessage({
        content: message.content,
        tool_call_id: message.toolCallId ?? '',
        ...(message.toolName ? { name: message.toolName } : {}),
      })
  }
}

export function toChatMessage(message: BaseMessage): ChatMessage {
  if (SystemMessage.isInstance(message)) {
    return { role: 'system', content: textOfContent(message.content) }
  }
  if (HumanMessage.isInstance(message)) {
    return { role: 'user', content: textOfContent(message.content) }
  }
  if (ToolMessage.isInstance(message)) {
    return {
      role: 'tool',
      content: textOfContent(message.content),
      toolCallId: message.tool_call_id,
      ...(message.name ? { toolName: message.name } : {}),
    }
  }
  if (AIMessage.isInstance(message)) {
    return {
      role: 'assistant',
      content: textOfContent(message.content),
      ...(message.tool_calls?.length
        ? {
            toolCalls: message.tool_calls.map((call) => ({
              id: call.id ?? '',
              name: call.name,
              arguments: call.args ?? {},
            })),
          }
        : {}),
    }
  }
  return { role: 'user', content: textOfContent(message.content) }
}

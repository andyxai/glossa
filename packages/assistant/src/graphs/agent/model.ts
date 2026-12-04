/**
 * 把「一次模型调用」适配成 LangChain 的 BaseChatModel。
 *
 * 这是本项目唯一需要自写的模型层：传输仍走既有网关（AI SDK 单步、预算、
 * 账本、取消、本地/云端同构）。循环、工具路由、审批与流式事件全部交给
 * LangGraph / LangChain 的 agent 运行时，这里只负责一次请求的进出。
 */
import type { CallbackManagerForLLMRun } from '@langchain/core/callbacks/manager'
import {
  BaseChatModel,
  type BaseChatModelCallOptions,
  type BindToolsInput,
} from '@langchain/core/language_models/chat_models'
import { AIMessageChunk } from '@langchain/core/messages'
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs'
import type { StructuredToolInterface } from '@langchain/core/tools'
import type {
  ChatMessage,
  GatewayChunk,
  GatewayRequest,
  ToolCall,
  ToolDescriptor,
} from '../../events.ts'
import { textOfContent, toBaseMessage, toChatMessage } from './messages.ts'

export type GatewayChatModelOptions = {
  stream(request: GatewayRequest): AsyncIterable<GatewayChunk>
  /** 已按权限筛选过的工具描述；模型侧函数声明直接用它。 */
  descriptors: ToolDescriptor[]
  signal: AbortSignal
  runId: string
  task?: GatewayRequest['task']
  /** bindTools 的结果；undefined 表示模型侧不提供工具。 */
  toolNames?: readonly string[]
}

const toolNameOf = (tool: BindToolsInput): string | undefined => {
  if (typeof (tool as StructuredToolInterface).name === 'string') {
    return (tool as StructuredToolInterface).name
  }
  const name = (tool as { function?: { name?: unknown } }).function?.name
  return typeof name === 'string' ? name : undefined
}

const abortError = () => Object.assign(new Error('已取消'), { name: 'AbortError' })

export class GatewayChatModel extends BaseChatModel<BaseChatModelCallOptions> {
  readonly options: GatewayChatModelOptions

  constructor(options: GatewayChatModelOptions) {
    super({})
    this.options = options
  }

  _llmType(): string {
    return 'glossa-gateway'
  }

  override bindTools(
    tools: BindToolsInput[],
    _kwargs?: Partial<BaseChatModelCallOptions>,
  ): GatewayChatModel {
    const toolNames = tools.map(toolNameOf).filter((name): name is string => Boolean(name))
    return new GatewayChatModel({ ...this.options, toolNames })
  }

  private activeDescriptors(): ToolDescriptor[] {
    const names = this.options.toolNames
    if (!names) return []
    const wanted = new Set(names)
    return this.options.descriptors.filter((descriptor) => wanted.has(descriptor.name))
  }

  async _generate(
    messages: Parameters<GatewayChatModel['_streamResponseChunks']>[0],
    options: Parameters<GatewayChatModel['_streamResponseChunks']>[1],
    runManager?: CallbackManagerForLLMRun,
  ): Promise<ChatResult> {
    let message = new AIMessageChunk({ content: '' })
    for await (const chunk of this._streamResponseChunks(messages, options)) {
      if (chunk.text) runManager?.handleLLMNewToken(chunk.text)
      message = message.concat(chunk.message as AIMessageChunk)
    }
    return {
      generations: [{ text: textOfContent(message.content), message }],
    }
  }

  override async *_streamResponseChunks(
    messages: Parameters<BaseChatModel['_streamResponseChunks']>[0],
    options: Parameters<BaseChatModel['_streamResponseChunks']>[1],
    _runManager?: CallbackManagerForLLMRun,
  ): AsyncGenerator<ChatGenerationChunk> {
    const signal = options.signal ?? this.options.signal
    const calls: ToolCall[] = []
    const request: GatewayRequest = {
      messages: messages.map((message) => toChatMessage(message) as ChatMessage),
      tools: this.activeDescriptors(),
      signal,
      task: this.options.task,
      runId: this.options.runId,
    }

    for await (const chunk of this.options.stream(request)) {
      if (signal.aborted) throw abortError()
      if (chunk.type === 'text') {
        if (!chunk.text) continue
        yield new ChatGenerationChunk({
          text: chunk.text,
          message: new AIMessageChunk({ content: chunk.text }),
        })
      } else if (chunk.type === 'tool_call') {
        calls.push(chunk.call)
      }
    }

    if (calls.length > 0) {
      yield new ChatGenerationChunk({
        text: '',
        message: new AIMessageChunk({
          content: '',
          tool_call_chunks: calls.map((call, index) => ({
            type: 'tool_call_chunk' as const,
            name: call.name,
            args: JSON.stringify(call.arguments ?? {}),
            id: call.id,
            index,
          })),
        }),
      })
    }
  }
}

export { toBaseMessage }

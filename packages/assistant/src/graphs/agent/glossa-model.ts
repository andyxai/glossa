/**
 * 模型层：GlossaChatModel 直接包 @langchain providers（迁移期与 GatewayChatModel 并存）。
 *
 * 这是统一 LangChain 单栈后的唯一自研模型件：传输协议交 providers，循环/工具路由/
 * 审批/流式事件交 LangGraph。本类只负责一次请求的进出 + 11 项定制能力里与传输无关的
 * 那些（三级超时/预算/钥匙串/离线/usage/错误映射）；provider 专属能力（关思考/浏览器头/
 * 流式 usage/fetch 包装）在 models/providers.ts 构造时注入。
 *
 * 逻辑平移自 gateway.ts 的 call()，宿主从 AI SDK streamText 换成 provider.stream()。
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
import type { BudgetGuard, ToolDescriptor } from '../../events.ts'
import {
  GatewayError,
  estimateTokens,
  type AiProviderConfig,
  type GatewayRuntime,
  type UsageRecord,
} from '../../gateway.ts'
import { redactSecrets, type LedgerTask } from '../../budget.ts'
import { createLangChainProvider } from '../../models/providers.ts'
import { textOfContent } from './messages.ts'

export interface GlossaChatModelOptions {
  config: AiProviderConfig
  runtime: GatewayRuntime
  /** 已按权限筛选过的工具描述。 */
  descriptors: ToolDescriptor[]
  signal: AbortSignal
  runId: string
  task?: LedgerTask
  /** 请求级思考开关；缺省用 runtime.thinking。 */
  thinking?: boolean
  budget?: BudgetGuard
  toolNames?: readonly string[]
}

const DEFAULT_TIMEOUT_MS = 120_000
const DEFAULT_FIRST_TOKEN_TIMEOUT_MS = 60_000
const DEFAULT_IDLE_TIMEOUT_MS = 45_000

const toolNameOf = (tool: BindToolsInput): string | undefined => {
  if (typeof (tool as StructuredToolInterface).name === 'string') {
    return (tool as StructuredToolInterface).name
  }
  const name = (tool as { function?: { name?: unknown } }).function?.name
  return typeof name === 'string' ? name : undefined
}

const abortError = (): Error => Object.assign(new Error('已取消'), { name: 'AbortError' })

const isAbort = (error: unknown): boolean => error instanceof Error && error.name === 'AbortError'

/** 工具描述 → provider.bindTools 接受的函数声明形状。 */
const toProviderTools = (descriptors: ToolDescriptor[]) =>
  descriptors.map((descriptor) => ({
    type: 'function' as const,
    function: {
      name: descriptor.name,
      description: descriptor.description,
      parameters: descriptor.parameters ?? {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
  }))

export class GlossaChatModel extends BaseChatModel<BaseChatModelCallOptions> {
  readonly options: GlossaChatModelOptions

  constructor(options: GlossaChatModelOptions) {
    super({})
    this.options = options
  }

  _llmType(): string {
    return 'glossa-langchain'
  }

  override bindTools(
    tools: BindToolsInput[],
    _kwargs?: Partial<BaseChatModelCallOptions>,
  ): GlossaChatModel {
    const toolNames = tools.map(toolNameOf).filter((name): name is string => Boolean(name))
    return new GlossaChatModel({ ...this.options, toolNames })
  }

  private activeDescriptors(): ToolDescriptor[] {
    const names = this.options.toolNames
    if (!names) return []
    const wanted = new Set(names)
    return this.options.descriptors.filter((descriptor) => wanted.has(descriptor.name))
  }

  async _generate(
    messages: Parameters<GlossaChatModel['_streamResponseChunks']>[0],
    options: Parameters<GlossaChatModel['_streamResponseChunks']>[1],
    runManager?: CallbackManagerForLLMRun,
  ): Promise<ChatResult> {
    let message = new AIMessageChunk({ content: '' })
    for await (const chunk of this._streamResponseChunks(messages, options)) {
      if (chunk.text) runManager?.handleLLMNewToken(chunk.text)
      message = message.concat(chunk.message as AIMessageChunk)
    }
    return { generations: [{ text: textOfContent(message.content), message }] }
  }

  override async *_streamResponseChunks(
    messages: Parameters<BaseChatModel['_streamResponseChunks']>[0],
    options: Parameters<BaseChatModel['_streamResponseChunks']>[1],
    _runManager?: CallbackManagerForLLMRun,
  ): AsyncGenerator<ChatGenerationChunk> {
    const { config, runtime } = this.options
    const signal = options.signal ?? this.options.signal

    if (runtime.isOnline && !runtime.isOnline()) {
      throw new GatewayError('当前处于离线状态，在线功能已禁用', 'offline')
    }
    if (signal.aborted) throw abortError()
    const decision = this.options.budget?.checkRequest()
    if (decision && !decision.allowed) {
      throw Object.assign(new Error('预算不足'), { name: 'AgentBudgetError' })
    }
    const key = config.noKey ? null : await runtime.getKey(config.id)
    if (!config.noKey && !key) {
      throw new GatewayError(`未配置 ${config.id} 的密钥`, 'missing_key')
    }

    const thinkingOff = (this.options.thinking ?? runtime.thinking) === false
    const provider = createLangChainProvider(config, {
      apiKey: key,
      thinkingOff,
      fetch: runtime.fetch,
    })
    const descriptors = this.activeDescriptors()
    const model =
      descriptors.length > 0
        ? (provider.bindTools?.(toProviderTools(descriptors)) ?? provider)
        : provider

    const meter = { inputTokens: 0, outputTokens: 0, outputChars: 0 }
    const controller = new AbortController()
    let timedOut: GatewayError | null = null
    const onAbort = () => controller.abort()
    signal.addEventListener('abort', onAbort, { once: true })

    const totalMs = Math.max(1, runtime.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    const firstTokenMs = Math.max(
      1,
      runtime.firstTokenTimeoutMs ?? Math.min(totalMs, DEFAULT_FIRST_TOKEN_TIMEOUT_MS),
    )
    const idleMs = Math.max(1, runtime.idleTimeoutMs ?? Math.min(totalMs, DEFAULT_IDLE_TIMEOUT_MS))
    const fail = (message: string) => {
      timedOut = new GatewayError(message, 'timeout')
      controller.abort()
    }
    const totalTimer = setTimeout(
      () => fail(`请求超过 ${Math.round(totalMs / 1000)} 秒总时限`),
      totalMs,
    )
    let firstTokenTimer: ReturnType<typeof setTimeout> | null = setTimeout(
      () => fail(`等待模型首个输出超过 ${Math.round(firstTokenMs / 1000)} 秒`),
      firstTokenMs,
    )
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    const activity = () => {
      if (firstTokenTimer) {
        clearTimeout(firstTokenTimer)
        firstTokenTimer = null
      }
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(
        () => fail(`模型输出中断：${Math.round(idleMs / 1000)} 秒内没有新内容`),
        idleMs,
      )
    }

    try {
      const stream = await model.stream(messages, {
        signal: controller.signal,
      })
      for await (const chunk of stream) {
        if (signal.aborted) throw abortError()
        activity()
        const text = textOfContent(chunk.content)
        if (text) {
          meter.outputChars += text.length
          yield new ChatGenerationChunk({
            text,
            message: new AIMessageChunk({ content: text }),
          })
        }
        const usage = (
          chunk as { usage_metadata?: { input_tokens?: number; output_tokens?: number } }
        ).usage_metadata
        if (usage) {
          if (typeof usage.input_tokens === 'number') meter.inputTokens = usage.input_tokens
          if (typeof usage.output_tokens === 'number') meter.outputTokens = usage.output_tokens
        }
        const toolChunks = (chunk as AIMessageChunk).tool_call_chunks
        if (toolChunks && toolChunks.length > 0) {
          yield new ChatGenerationChunk({
            text: '',
            message: new AIMessageChunk({ content: '', tool_call_chunks: toolChunks }),
          })
        }
      }
      if (signal.aborted) throw abortError()
      if (timedOut) throw timedOut
      yield new ChatGenerationChunk({
        text: '',
        message: new AIMessageChunk({ content: '' }),
      })
    } catch (error) {
      throw this.mapError(error, signal, timedOut)
    } finally {
      clearTimeout(totalTimer)
      if (firstTokenTimer) clearTimeout(firstTokenTimer)
      if (idleTimer) clearTimeout(idleTimer)
      signal.removeEventListener('abort', onAbort)
      await this.record(meter)
    }
  }

  private mapError(error: unknown, signal: AbortSignal, timedOut: GatewayError | null): unknown {
    if (error instanceof GatewayError) return error
    if (signal.aborted) return abortError()
    if (timedOut) return timedOut
    if (isAbort(error)) return error
    const name = (error as { name?: string } | null)?.name
    if (name === 'AgentBudgetError') return error
    const message = error instanceof Error ? error.message : String(error)
    return new GatewayError(`服务返回了无法解析的内容：${redactSecrets(message)}`, 'protocol')
  }

  private async record(meter: { inputTokens: number; outputTokens: number; outputChars: number }) {
    const { config, runtime } = this.options
    const hasUsage = meter.inputTokens > 0 || meter.outputTokens > 0 || meter.outputChars > 0
    if (!hasUsage) return
    const usage: UsageRecord = {
      provider: config.id,
      model: config.model,
      task: this.options.task ?? 'qa',
      inputTokens: meter.inputTokens || estimateTokens(''),
      outputTokens: meter.outputTokens || Math.ceil(meter.outputChars / 2),
      costCny: 0,
      runId: this.options.runId,
    }
    try {
      await runtime.recordUsage?.(usage)
    } catch {
      // 账本失败不应让用户请求失败。
    }
  }
}

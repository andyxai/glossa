import {
  APICallError,
  LoadAPIKeyError,
  jsonSchema,
  streamText,
  type AssistantContent,
  type JSONSchema7,
  type LanguageModel,
  type ModelMessage,
  type ToolResultPart,
  type ToolSet,
} from 'ai'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type {
  ChatMessage,
  Gateway,
  GatewayChunk,
  GatewayRequest,
  ToolCall,
  ToolDescriptor,
} from './events.ts'
import { redactSecrets, type LedgerTask } from './budget.ts'
import {
  endpointOf,
  resolveAiPreset,
  thinkingOffBody,
  thinkingOffProviderOptions,
  transportKind,
  type AiPresetId,
  type AiProviderKind,
} from './models/presets.ts'

export type { AiProviderKind } from './models/presets.ts'

export interface AiProviderConfig {
  id: string
  kind: AiProviderKind
  /** 厂商预设；显式设置时覆盖 kind 与默认端点。 */
  preset?: AiPresetId
  /** 默认使用官方端点；自填端点必须走 HTTPS，本机地址可用 HTTP。 */
  baseUrl?: string
  model: string
  /** 本地部署通常不校验密钥；声明后网关不发送鉴权头。 */
  noKey?: boolean
  maxOutputTokens?: number
  temperature?: number
}

export interface UsageRecord {
  provider: string
  model: string
  task: LedgerTask
  inputTokens: number
  outputTokens: number
  costCny: number
  runId?: string
  usageId?: string
  /** 预算预留 id；结算失败前账本以预留为锚。 */
  reservationId?: string
  /** 服务未返回 usage 时为 false：仍占一次请求，但不虚构 token 与金额。 */
  usageKnown?: boolean
}

export interface GatewayRuntime {
  fetch: typeof fetch
  getKey(providerId: string): Promise<string | null>
  recordUsage?(usage: UsageRecord): Promise<void>
  /** 执行前申请共享预算预留；返回预留 id。抛错则不发起请求。 */
  reserveBudget?(input: {
    task: LedgerTask
    runId?: string
    usageId?: string
  }): Promise<string | null>
  /** 执行前取消才释放预留；已发出去或已有输出的调用不释放。 */
  releaseBudget?(reservationId: string): Promise<void>
  /** 每次调用的结束回调；失败与提前终止同样上报，供诊断无用功。 */
  onCall?(outcome: GatewayCallOutcome): void
  isOnline?(): boolean
  /** 任务级思考默认值；请求级 thinking 优先。 */
  thinking?: boolean
  timeoutMs?: number
  /** 首字超时；本地模型冷加载会明显长于在线服务。 */
  firstTokenTimeoutMs?: number
  /** 首个内容输出的时限；思考增量不重置，防止思考链吃满总预算。 */
  contentTimeoutMs?: number
  /** 两个输出片段之间的最长空档，持续出字时不会触发。 */
  idleTimeoutMs?: number
  retries?: number
}

export type GatewayErrorCode =
  'offline' | 'missing_key' | 'http' | 'protocol' | 'timeout' | 'aborted'

export class GatewayError extends Error {
  readonly code: GatewayErrorCode
  readonly status?: number

  constructor(message: string, code: GatewayErrorCode, status?: number) {
    super(message)
    this.name = 'GatewayError'
    this.code = code
    this.status = status
  }
}

/** 单次调用的结果；成功、失败、消费方提前终止都会产生一条。 */
export interface GatewayCallOutcome {
  task: LedgerTask
  runId?: string
  usageId?: string
  trace?: { chapterId?: string; stage?: string; segment?: number }
  status: 'ok' | 'error'
  durationMs: number
  errorCode?: GatewayErrorCode | 'stream_stopped'
  errorMessage?: string
  inputTokens?: number
  outputTokens?: number
}

const DEFAULT_BASE_URLS: Record<AiProviderKind, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
}

const DEFAULT_TIMEOUT_MS = 120_000
const DEFAULT_FIRST_TOKEN_TIMEOUT_MS = 60_000
const DEFAULT_IDLE_TIMEOUT_MS = 45_000
/**
 * 首个内容输出的上限。思考增量会让首字与空档计时一直续命，只有总时限兜得住，
 * 于是失控的思考链能烧满 600 秒、出 0 字。实测本机编译的合法长思考最长 292 秒
 * 才出首个文本，取 360 秒留出余量。
 */
const DEFAULT_CONTENT_TIMEOUT_MS = 360_000
const DEFAULT_RETRIES = 3

const LOCAL_HTTP_BASE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/

/** 本机服务（Ollama、LM Studio、vLLM）才允许下发 Ollama 专属的思考开关。 */
export function isLocalBaseUrl(baseUrl?: string): boolean {
  return Boolean(baseUrl && LOCAL_HTTP_BASE.test(baseUrl.trim()))
}

const AUTH_HEADERS = new Set(['authorization', 'x-api-key', 'x-goog-api-key'])

const abortError = (): Error => Object.assign(new Error('已取消'), { name: 'AbortError' })

const isAbort = (error: unknown): boolean => error instanceof Error && error.name === 'AbortError'

const plainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function estimateTokens(text: string): number {
  let cjk = 0
  let other = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (
      (code >= 0x3000 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff)
    ) {
      cjk += 1
    } else {
      other += 1
    }
  }
  return Math.ceil(cjk + other / 4)
}

interface UsageMeter {
  inputTokens?: number
  outputTokens?: number
  outputChars: number
  /** 已产出结束标记：消费方读到 done 后立即停止也不算提前终止。 */
  finished?: boolean
}

function asArguments(input: unknown): Record<string, unknown> {
  if (input === undefined || input === null || input === '') return {}
  if (plainObject(input)) return input
  if (typeof input === 'string') {
    try {
      const parsed = JSON.parse(input)
      if (plainObject(parsed)) return parsed
    } catch {
      // 落到下方统一报错
    }
  }
  throw new GatewayError('模型返回的工具参数不是合法 JSON', 'protocol')
}

/** 会话树消息 → AI SDK 的 ModelMessage；连续同角色片段合并，减少供应商差异。 */
function toModelMessages(messages: ChatMessage[]): ModelMessage[] {
  const mapped: ModelMessage[] = []
  for (const message of messages) {
    if (message.role === 'system') {
      const last = mapped.at(-1)
      if (last?.role === 'system' && typeof last.content === 'string') {
        last.content = `${last.content}\n\n${message.content}`
      } else {
        mapped.push({ role: 'system', content: message.content })
      }
      continue
    }
    if (message.role === 'tool') {
      const part: ToolResultPart = {
        type: 'tool-result',
        toolCallId: message.toolCallId ?? '',
        toolName: message.toolName ?? 'tool',
        output: { type: 'text', value: message.content },
      }
      const last = mapped.at(-1)
      if (last?.role === 'tool') {
        last.content.push(part)
      } else {
        mapped.push({ role: 'tool', content: [part] })
      }
      continue
    }
    if (message.role === 'assistant') {
      if (!message.toolCalls?.length) {
        mapped.push({ role: 'assistant', content: message.content })
        continue
      }
      const content: AssistantContent = []
      if (message.content) content.push({ type: 'text', text: message.content })
      for (const call of message.toolCalls) {
        content.push({
          type: 'tool-call',
          toolCallId: call.id,
          toolName: call.name,
          input: call.arguments ?? {},
        })
      }
      mapped.push({ role: 'assistant', content })
      continue
    }
    mapped.push({ role: message.role, content: message.content })
  }
  return mapped
}

/** 工具声明交给 AI SDK 生成函数调用；执行仍由本地 loop 负责。 */
function toTools(tools: ToolDescriptor[]): ToolSet | undefined {
  if (tools.length === 0) return undefined
  const entries = tools.map((tool) => [
    tool.name,
    {
      description: tool.description,
      inputSchema: jsonSchema(
        (tool.parameters ?? {
          type: 'object',
          properties: {},
          additionalProperties: false,
        }) as JSONSchema7,
      ),
    },
  ])
  return Object.fromEntries(entries) as ToolSet
}

/** OpenAI 兼容 / Anthropic / Gemini 三类流式网关，传输层交给 Vercel AI SDK。 */
export class HttpClientGateway implements Gateway {
  readonly config: AiProviderConfig
  readonly runtime: GatewayRuntime

  constructor(config: AiProviderConfig, runtime: GatewayRuntime) {
    this.config = config
    this.runtime = runtime
  }

  private baseUrl(): string {
    return endpointOf(this.config, (kind) => DEFAULT_BASE_URLS[kind])
  }

  /** 统一强制不跟随重定向；本地免密钥服务不发送鉴权头。 */
  private fetchImpl(): typeof fetch {
    const stripAuth = this.config.noKey === true
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = (init?.headers ?? {}) as Record<string, string>
      const headers = stripAuth
        ? Object.fromEntries(
            Object.entries(raw).filter(([name]) => !AUTH_HEADERS.has(name.toLowerCase())),
          )
        : raw
      return this.runtime.fetch(input, { ...init, headers, redirect: 'error' })
    }) as typeof fetch
  }

  /**
   * 每次请求单独构造模型：关闭思考的字段由预设决定，必须随请求变化，
   * 不能把「关思考」固化成 provider 实例的永久配置。
   */
  private model(apiKey: string | null, thinkingOff: boolean, jsonMode: boolean): LanguageModel {
    const baseURL = this.baseUrl()
    const fetch = this.fetchImpl()
    const preset = resolveAiPreset(this.config)
    const bodyPatch = {
      ...(thinkingOff ? thinkingOffBody(preset) : {}),
      // 只有 OpenAI 兼容传输支持 response_format；未知服务商已在调用方按白名单拦住。
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
    }
    const patch = Object.keys(bodyPatch).length > 0 ? bodyPatch : undefined
    switch (transportKind(this.config)) {
      case 'openai':
        return createOpenAICompatible({
          name: this.config.id,
          baseURL,
          fetch,
          includeUsage: true,
          ...(patch ? { transformRequestBody: (args) => ({ ...args, ...patch }) } : {}),
          ...(apiKey ? { apiKey } : {}),
        })(this.config.model)
      case 'anthropic':
        return createAnthropic({
          apiKey: apiKey ?? 'local',
          baseURL,
          fetch,
          headers: { 'anthropic-dangerous-direct-browser-access': 'true' },
        })(this.config.model)
      case 'gemini':
        return createGoogleGenerativeAI({
          apiKey: apiKey ?? 'local',
          baseURL,
          fetch,
        })(this.config.model)
    }
  }

  async *stream(request: GatewayRequest): AsyncGenerator<GatewayChunk> {
    const startedAt = Date.now()
    const meter: UsageMeter = { outputChars: 0 }
    let completed = false
    let failure: unknown = null
    let reservationId: string | null = null
    try {
      if (this.runtime.isOnline && !this.runtime.isOnline()) {
        throw new GatewayError('当前处于离线状态，在线功能已禁用', 'offline')
      }
      if (request.signal.aborted) throw abortError()
      const key = this.config.noKey ? null : await this.runtime.getKey(this.config.id)
      if (!this.config.noKey && !key) {
        throw new GatewayError(`未配置 ${this.config.id} 的密钥`, 'missing_key')
      }
      // 预算在真正发请求前申请；申请失败直接抛错，调用方不会再发出本次请求。
      reservationId =
        (await this.runtime.reserveBudget?.({
          task: request.task ?? 'qa',
          ...(request.runId ? { runId: request.runId } : {}),
          ...(request.usageId ? { usageId: request.usageId } : {}),
        })) ?? null
      yield* this.call(request, key, meter)
      completed = true
    } catch (error) {
      failure = error
      throw error
    } finally {
      this.report(request, startedAt, meter, completed, failure)
      // 只有「取消且未产生任何输出」才释放额度；出过字或拿到 usage 的调用按已消耗处理。
      const released =
        failure !== null &&
        isAbort(failure) &&
        meter.outputChars === 0 &&
        meter.inputTokens === undefined &&
        meter.outputTokens === undefined
      await this.record(request, meter, reservationId, released)
    }
  }

  /** 失败与提前终止也上报；回调自身异常不能影响请求。 */
  private report(
    request: GatewayRequest,
    startedAt: number,
    meter: UsageMeter,
    completed: boolean,
    failure: unknown,
  ): void {
    if (!this.runtime.onCall) return
    const outcome: GatewayCallOutcome = {
      task: request.task ?? 'qa',
      ...(request.runId ? { runId: request.runId } : {}),
      ...(request.usageId ? { usageId: request.usageId } : {}),
      ...(request.trace ? { trace: request.trace } : {}),
      status: failure || !(completed || meter.finished) ? 'error' : 'ok',
      durationMs: Date.now() - startedAt,
      ...(meter.inputTokens !== undefined ? { inputTokens: meter.inputTokens } : {}),
      ...(meter.outputTokens !== undefined ? { outputTokens: meter.outputTokens } : {}),
    }
    if (failure instanceof GatewayError) {
      outcome.errorCode = failure.code
      outcome.errorMessage = failure.message
    } else if (isAbort(failure)) {
      outcome.errorCode = 'aborted'
      outcome.errorMessage = '已取消'
    } else if (!completed && !meter.finished) {
      outcome.errorCode = 'stream_stopped'
      outcome.errorMessage = '调用被提前终止'
    } else if (failure instanceof Error) {
      outcome.errorMessage = failure.message
    } else if (failure !== null && failure !== undefined) {
      outcome.errorMessage = String(failure)
    }
    try {
      this.runtime.onCall(outcome)
    } catch {
      // 观测失败不放大成请求失败。
    }
  }

  private async *call(
    request: GatewayRequest,
    key: string | null,
    meter: UsageMeter,
  ): AsyncGenerator<GatewayChunk> {
    const controller = new AbortController()
    let timedOut: GatewayError | null = null
    const onAbort = () => controller.abort()
    request.signal.addEventListener('abort', onAbort, { once: true })
    const totalMs = Math.max(1, request.timeoutMs ?? this.runtime.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    const firstTokenMs = Math.max(
      1,
      request.firstTokenTimeoutMs ??
        this.runtime.firstTokenTimeoutMs ??
        Math.min(totalMs, DEFAULT_FIRST_TOKEN_TIMEOUT_MS),
    )
    const idleMs = Math.max(
      1,
      request.idleTimeoutMs ??
        this.runtime.idleTimeoutMs ??
        Math.min(totalMs, DEFAULT_IDLE_TIMEOUT_MS),
    )
    const contentMs = Math.max(
      1,
      request.contentTimeoutMs ??
        this.runtime.contentTimeoutMs ??
        Math.min(totalMs, DEFAULT_CONTENT_TIMEOUT_MS),
    )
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
    // 与首字计时分开：思考增量只续首字与空档，不续这一条，思考链才烧不穿预算。
    let contentTimer: ReturnType<typeof setTimeout> | null = setTimeout(
      () => fail(`模型持续思考超过 ${Math.round(contentMs / 1000)} 秒仍未开始输出内容`),
      contentMs,
    )
    const contentArrived = () => {
      if (contentTimer) {
        clearTimeout(contentTimer)
        contentTimer = null
      }
    }
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    /** 收到实际模型输出才重置计时；reasoning 也算活跃，避免思考时被误杀。 */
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

    // 思考开关按预设下发；未知 provider 不下发，避免请求被拒。
    const thinkingOff = (request.thinking ?? this.runtime.thinking) === false
    const preset = resolveAiPreset(this.config)
    const providerOptions = thinkingOff ? thinkingOffProviderOptions(preset) : undefined

    try {
      const result = streamText({
        // 原生 JSON 只对 OpenAI 兼容传输有效，其它传输按普通请求处理。
        model: this.model(key, thinkingOff, request.jsonMode === true),
        messages: toModelMessages(request.messages),
        // 阅读边界与书页上下文按 system 消息下发，AI SDK 默认禁止。
        allowSystemInMessages: true,
        tools: toTools(request.tools),
        abortSignal: controller.signal,
        maxRetries: Math.max(0, (this.runtime.retries ?? DEFAULT_RETRIES) - 1),
        // 错误经 fullStream 转成 GatewayError，不再重复打到控制台。
        onError: () => {},
        ...(providerOptions ? { providerOptions } : {}),
        ...(this.config.temperature !== undefined ? { temperature: this.config.temperature } : {}),
        ...(this.config.maxOutputTokens ? { maxOutputTokens: this.config.maxOutputTokens } : {}),
      })

      let aborted = false
      let toolCalls = 0
      let pendingError: unknown = null
      for await (const part of result.fullStream) {
        switch (part.type) {
          case 'text-delta':
            if (part.text) {
              activity()
              contentArrived()
              meter.outputChars += part.text.length
              yield { type: 'text', text: part.text }
            }
            break
          case 'reasoning-delta':
            activity()
            break
          case 'tool-call':
            activity()
            contentArrived()
            toolCalls += 1
            yield {
              type: 'tool_call',
              call: {
                id: part.toolCallId,
                name: part.toolName,
                arguments: asArguments(part.input),
              },
            }
            break
          case 'finish':
            activity()
            contentArrived()
            if (typeof part.totalUsage.inputTokens === 'number') {
              meter.inputTokens = part.totalUsage.inputTokens
            }
            if (typeof part.totalUsage.outputTokens === 'number') {
              meter.outputTokens = part.totalUsage.outputTokens
            }
            if (meter.inputTokens !== undefined || meter.outputTokens !== undefined) {
              yield {
                type: 'usage',
                inputTokens: meter.inputTokens,
                outputTokens: meter.outputTokens,
              }
            }
            break
          case 'abort':
            aborted = true
            break
          case 'error':
            activity()
            pendingError = part.error
            break
        }
      }

      if (request.signal.aborted) throw abortError()
      if (timedOut) throw timedOut
      if (aborted) throw abortError()
      // 部分本地兼容服务不发 finish_reason；已有内容时按正常结束处理。
      const missingFinish =
        pendingError instanceof Error && /without a finish reason/.test(pendingError.message)
      if (pendingError && !(missingFinish && (meter.outputChars > 0 || toolCalls > 0))) {
        throw pendingError
      }
      meter.finished = true
      yield { type: 'done' }
    } catch (error) {
      throw this.mapError(error, request.signal, timedOut)
    } finally {
      clearTimeout(totalTimer)
      if (firstTokenTimer) clearTimeout(firstTokenTimer)
      if (contentTimer) clearTimeout(contentTimer)
      if (idleTimer) clearTimeout(idleTimer)
      request.signal.removeEventListener('abort', onAbort)
    }
  }

  private mapError(error: unknown, signal: AbortSignal, timedOut: GatewayError | null): unknown {
    if (error instanceof GatewayError) return error
    if (signal.aborted) return abortError()
    if (timedOut) return timedOut
    if (isAbort(error)) return error
    if (LoadAPIKeyError.isInstance(error)) {
      return new GatewayError(`未配置 ${this.config.id} 的密钥`, 'missing_key')
    }
    if (APICallError.isInstance(error)) {
      const status = error.statusCode
      const detail = error.responseBody?.slice(0, 300) ?? ''
      const message = detail
        ? `${status ?? 'HTTP'}：${redactSecrets(detail)}`
        : status
          ? `HTTP ${status}`
          : '服务请求失败'
      return new GatewayError(message, 'http', status)
    }
    return new GatewayError(
      `服务返回了无法解析的内容：${redactSecrets(
        error instanceof Error ? error.message : String(error),
      )}`,
      'protocol',
    )
  }

  private async record(
    request: GatewayRequest,
    meter: UsageMeter,
    reservationId: string | null,
    released: boolean,
  ) {
    if (reservationId && released) {
      try {
        await this.runtime.releaseBudget?.(reservationId)
      } catch {
        // 释放失败留给预留过期兜底，不阻断用户取消。
      }
      return
    }
    const hasUsage =
      meter.inputTokens !== undefined || meter.outputTokens !== undefined || meter.outputChars > 0
    // 有预留但无 usage 时仍要结算：按 unknown 占一次请求，不虚构 token。
    if (!hasUsage && !reservationId) return
    const input = hasUsage
      ? (meter.inputTokens ??
        estimateTokens(request.messages.map((message) => message.content).join('\n')))
      : 0
    const output = hasUsage ? (meter.outputTokens ?? Math.ceil(meter.outputChars / 2)) : 0
    try {
      await this.runtime.recordUsage?.({
        provider: this.config.id,
        model: this.config.model,
        task: request.task ?? 'qa',
        inputTokens: input,
        outputTokens: output,
        // 供应商定价各不相同，不按硬编码单价估算金额；账本只记 token 与调用次数。
        costCny: 0,
        runId: request.runId,
        usageId: request.usageId,
        ...(reservationId ? { reservationId } : {}),
        usageKnown: hasUsage,
      })
    } catch {
      // 账本失败不应让用户请求失败；下次可重试记账。
    }
  }
}

export interface MockScriptStep {
  text?: string
  toolCall?: ToolCall
}

/** 测试与离线演示用网关；按脚本顺序产出。 */
export function createMockGateway(
  script: MockScriptStep[][],
): Gateway & { calls: GatewayRequest[] } {
  const calls: GatewayRequest[] = []
  let index = 0
  return {
    calls,
    async *stream(request) {
      calls.push(request)
      const steps = script[index] ?? []
      index += 1
      for (const step of steps) {
        if (step.text) yield { type: 'text', text: step.text }
        if (step.toolCall) yield { type: 'tool_call', call: step.toolCall }
      }
      yield { type: 'done' }
    },
  }
}

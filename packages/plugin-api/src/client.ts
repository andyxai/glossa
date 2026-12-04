import { formatPluginMessage, type PluginMessageParams } from './localization.ts'
import type { ToolError, ToolResult } from './contracts.ts'
import {
  FRAME_CHANNEL,
  FRAME_FEATURE_I18N,
  FRAME_LOCALE_CHANGED,
  isFrameLocalization,
  type FrameLocalization,
  FRAME_HANDSHAKE_TIMEOUT_MS,
  FRAME_REQUEST_ID_MAX,
  frameRequestTimeoutMs,
  isFrameErrorCode,
  isFrameMessage,
  type FrameContextView,
  type FrameError,
  type FrameErrorCode,
  type FrameEventMessage,
  type FrameInitMessage,
  type FrameProviderCallMessage,
  type FrameToolCallMessage,
} from './protocol.ts'

/** 插件侧持有的窗口视图；Node 测试可注入替身，浏览器里默认取全局 window。 */
export interface FrameMessageWindow {
  addEventListener(
    type: 'message',
    handler: (event: { source: unknown; data: unknown }) => void,
  ): void
  removeEventListener(
    type: 'message',
    handler: (event: { source: unknown; data: unknown }) => void,
  ): void
}

export interface FrameMessageTarget {
  postMessage(message: unknown, targetOrigin: string): void
}

export interface FrameClientOptions {
  /** 插件自身所在窗口；默认全局 window。 */
  self?: FrameMessageWindow
  /** 宿主窗口；默认 `self.parent`。 */
  target?: FrameMessageTarget
  /** `ready` 里声明的特性；客户端不做分片重组，缺省为空。 */
  features?: string[]
  /** 握手等待上限，默认与宿主一致（8 秒）。超时后 `whenReady` 拒绝。 */
  handshakeTimeoutMs?: number
  /** 单次请求的本地超时；默认复用宿主的计时表。 */
  requestTimeoutMs?: (method: string, params: Record<string, unknown>) => number
  /** Receives the initial language and each negotiated locale update. */
  onLocaleChange?: (localization: FrameLocalization) => void
  onEvent?: (event: FrameEventMessage) => void
  onError?: (error: FrameError) => void
  /** 宿主调用插件声明的工具；未提供时按 NOT_FOUND 回包。 */
  onToolCall?: (call: FrameToolCall) => ToolResult<unknown> | Promise<ToolResult<unknown>>
  /** 宿主跨帧调用插件声明的 provider；未提供时按 NOT_FOUND 回包。 */
  onProviderCall?: (call: FrameProviderCall) => ToolResult<unknown> | Promise<ToolResult<unknown>>
}

export interface FrameToolCall {
  id: string
  tool: string
  input: unknown
}

export interface FrameProviderCall {
  id: string
  slot: string
  provider: string
  method: string
  input: unknown
}

export interface FrameCallOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

export interface FrameCallOptionsWithTarget extends FrameCallOptions {
  /** `capability.call` 的作用范围目标，通常是书籍 id。 */
  target?: string
  /** 调用 id，供宿主日志与后续任务查询关联；缺省自动生成。 */
  id?: string
}

export interface FrameClient {
  readonly localization: FrameLocalization | null
  t(id: string, params?: PluginMessageParams): string | undefined
  readonly init: FrameInitMessage | null
  readonly context: FrameContextView | null
  readonly capabilities: readonly string[]
  /** 握手完成（收到 `init`）时兑现；握手超时或销毁后拒绝。 */
  whenReady(): Promise<FrameInitMessage>
  request(
    method: string,
    params?: Record<string, unknown>,
    options?: FrameCallOptions,
  ): Promise<ToolResult<unknown>>
  call(
    cap: string,
    payload?: unknown,
    options?: FrameCallOptionsWithTarget,
  ): Promise<ToolResult<unknown>>
  resize(height: number): void
  log(message: string, level?: 'info' | 'warn' | 'error'): void
  dispose(): void
}

interface Pending {
  resolve(result: ToolResult<unknown>): void
  timer: ReturnType<typeof setTimeout>
  onAbort?: () => void
  signal?: AbortSignal
}

const failure = (code: FrameErrorCode, message: string): ToolResult<never> => ({
  ok: false,
  error: { code, message, retryable: false } satisfies ToolError,
})

const defaultSelf = (): FrameMessageWindow | undefined => {
  const candidate = (globalThis as { window?: FrameMessageWindow }).window
  return candidate
}

const defaultTarget = (self: FrameMessageWindow): FrameMessageTarget | undefined =>
  (self as unknown as { parent?: FrameMessageTarget }).parent

/**
 * 插件侧 frame 客户端：发出 `ready`，等宿主 `init`，之后按
 * `request`/`response` 信封调用服务；本地计时超时只影响本次 Promise，
 * 不会伪造宿主结果。宿主未下发 `init` 前发起调用按 `NOT_READY` 失败。
 */
export const createFrameClient = (options: FrameClientOptions = {}): FrameClient => {
  const self = options.self ?? defaultSelf()
  if (!self) throw new Error('createFrameClient 需要浏览器 window 或显式传入 self')
  const target = options.target ?? defaultTarget(self)
  if (!target) throw new Error('createFrameClient 需要宿主窗口或显式传入 target')

  const timeoutFor =
    options.requestTimeoutMs ??
    ((method: string, params: Record<string, unknown>) => frameRequestTimeoutMs(method, params))

  const pending = new Map<string, Pending>()
  let init: FrameInitMessage | null = null
  let localization: FrameLocalization | null = null
  let seq = 0
  let disposed = false
  let handshakeTimer: ReturnType<typeof setTimeout> | null = null
  let resolveReady: (value: FrameInitMessage) => void = () => {}
  let rejectReady: (error: Error) => void = () => {}
  const ready = new Promise<FrameInitMessage>((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
  })
  // 调用方可能只走 request；避免未使用 whenReady 时出现未处理的拒绝。
  ready.catch(() => {})

  const clearHandshake = (): void => {
    if (handshakeTimer !== null) {
      clearTimeout(handshakeTimer)
      handshakeTimer = null
    }
  }

  const settle = (id: string, result: ToolResult<unknown>): void => {
    const entry = pending.get(id)
    if (!entry) return
    pending.delete(id)
    clearTimeout(entry.timer)
    if (entry.signal && entry.onAbort) {
      entry.signal.removeEventListener('abort', entry.onAbort)
    }
    entry.resolve(result)
  }

  const post = (message: Record<string, unknown>): void => {
    if (disposed) return
    try {
      target.postMessage(message, '*')
    } catch (error) {
      options.onError?.({
        code: 'INTERNAL',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const send = (
    method: string,
    params: Record<string, unknown>,
    callOptions: FrameCallOptions = {},
    idPrefix = 'plugin',
  ): Promise<ToolResult<unknown>> => {
    if (disposed) return Promise.resolve(failure('CANCELLED', '插件客户端已销毁'))
    if (!init) return Promise.resolve(failure('NOT_READY', '插件尚未完成握手'))
    if (callOptions.signal?.aborted) return Promise.resolve(failure('CANCELLED', '调用已取消'))
    const explicitId = typeof params.id === 'string' && params.id ? params.id : null
    const id = explicitId ?? `${idPrefix}-${++seq}`
    if (id.length > FRAME_REQUEST_ID_MAX)
      return Promise.resolve(failure('INVALID_INPUT', '调用 id 过长'))
    const timeoutMs = callOptions.timeoutMs ?? Math.max(1000, timeoutFor(method, params))

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        settle(id, failure('TIMEOUT', '插件请求超时'))
      }, timeoutMs)
      const entry: Pending = { resolve, timer, signal: callOptions.signal }
      if (callOptions.signal) {
        const onAbort = () => settle(id, failure('CANCELLED', '调用已取消'))
        entry.onAbort = onAbort
        callOptions.signal.addEventListener('abort', onAbort, { once: true })
      }
      pending.set(id, entry)
      post({ channel: FRAME_CHANNEL, type: 'request', nonce: init!.nonce, id, method, params })
    })
  }

  const handleInit = (message: FrameInitMessage): void => {
    if (init || disposed) return
    init = message
    clearHandshake()
    localization = isFrameLocalization(message.localization)
      ? message.localization
      : { locale: message.locale, formattingLocale: message.locale, dir: message.dir, messages: {} }
    resolveReady(message)
    options.onLocaleChange?.(localization)
  }

  const handleResponse = (message: Record<string, unknown>): void => {
    const id = typeof message.id === 'string' ? message.id : ''
    if (!id || !pending.has(id)) return
    if (init && message.nonce !== init.nonce) return
    if (message.ok === true) {
      settle(id, { ok: true, data: message.result ?? null })
      return
    }
    const raw =
      message.error && typeof message.error === 'object' && !Array.isArray(message.error)
        ? (message.error as Record<string, unknown>)
        : {}
    const code = isFrameErrorCode(raw.code) ? raw.code : 'INTERNAL'
    const text =
      typeof raw.message === 'string' && raw.message.trim() ? raw.message.trim() : '请求执行失败'
    settle(id, failure(code, text))
  }

  const respondTo = (id: string, result: ToolResult<unknown>): void => {
    if (!init) return
    post(
      result.ok
        ? {
            channel: FRAME_CHANNEL,
            type: 'response',
            nonce: init.nonce,
            id,
            ok: true,
            result: result.data ?? null,
          }
        : {
            channel: FRAME_CHANNEL,
            type: 'response',
            nonce: init.nonce,
            id,
            ok: false,
            error: result.error ?? {
              code: 'INTERNAL',
              message: '插件未给出错误',
              retryable: false,
            },
          },
    )
  }

  const runHandler = (
    id: string,
    handler: (() => ToolResult<unknown> | Promise<ToolResult<unknown>>) | undefined,
    missing: string,
  ): void => {
    if (!handler) {
      respondTo(id, failure('NOT_FOUND', missing))
      return
    }
    void Promise.resolve(handler())
      .then((result) => respondTo(id, result))
      .catch((error: unknown) =>
        respondTo(id, failure('INTERNAL', error instanceof Error ? error.message : String(error))),
      )
  }

  const onMessage = (event: { source: unknown; data: unknown }): void => {
    if (disposed) return
    if (event.source !== target) return
    if (!isFrameMessage(event.data)) return
    const message = event.data as unknown as Record<string, unknown>
    if (message.type === 'init') {
      handleInit(message as unknown as FrameInitMessage)
      return
    }
    if (message.type === 'response') {
      handleResponse(message)
      return
    }
    if (message.type === 'event') {
      if (!init || message.nonce !== init.nonce) return
      if (message.event === FRAME_LOCALE_CHANGED) {
        if (!init.features?.includes(FRAME_FEATURE_I18N) || !isFrameLocalization(message.payload))
          return
        localization = message.payload
        options.onLocaleChange?.(localization)
        return
      }
      options.onEvent?.(message as unknown as FrameEventMessage)
      return
    }
    if (message.type !== 'tool.call' && message.type !== 'provider.call') return
    if (!init || message.nonce !== init.nonce) return
    if (message.type === 'tool.call') {
      const call = message as unknown as FrameToolCallMessage
      runHandler(
        call.id,
        options.onToolCall
          ? () => options.onToolCall!({ id: call.id, tool: call.tool, input: call.input })
          : undefined,
        `未实现工具：${call.tool}`,
      )
      return
    }
    const call = message as unknown as FrameProviderCallMessage
    runHandler(
      call.id,
      options.onProviderCall
        ? () =>
            options.onProviderCall!({
              id: call.id,
              slot: call.slot,
              provider: call.provider,
              method: call.method,
              input: call.input,
            })
        : undefined,
      `未实现 provider：${call.slot}:${call.provider}.${call.method}`,
    )
  }

  self.addEventListener('message', onMessage)
  post({
    channel: FRAME_CHANNEL,
    type: 'ready',
    features: [...new Set([...(options.features ?? []), FRAME_FEATURE_I18N])],
  })
  handshakeTimer = setTimeout(
    () => {
      handshakeTimer = null
      if (init || disposed) return
      const error: FrameError = { code: 'NOT_READY', message: '宿主握手超时' }
      options.onError?.(error)
      rejectReady(new Error(error.message))
    },
    Math.max(1000, options.handshakeTimeoutMs ?? FRAME_HANDSHAKE_TIMEOUT_MS),
  )

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    clearHandshake()
    for (const id of [...pending.keys()]) settle(id, failure('CANCELLED', '插件客户端已销毁'))
    rejectReady(new Error('插件客户端已销毁'))
    self.removeEventListener('message', onMessage)
  }

  return {
    get localization() {
      return localization
    },
    t(id, params) {
      const current = localization
      if (!current || !Object.hasOwn(current.messages, id)) return undefined
      return formatPluginMessage(current.messages[id], current.formattingLocale, params)
    },
    get init() {
      return init
    },
    get context() {
      return init?.context ?? null
    },
    get capabilities() {
      return init?.capabilities ?? []
    },
    whenReady: () => ready,
    request: (method, params = {}, callOptions = {}) => send(method, params, callOptions),
    call: (cap, payload, callOptions = {}) => {
      const callId = callOptions.id ?? `call-${++seq}`
      const params: Record<string, unknown> = {
        id: callId,
        cap,
        payload: payload ?? {},
      }
      if (callOptions.target !== undefined) params.target = callOptions.target
      return send('capability.call', params, callOptions, 'call')
    },
    resize: (height) => {
      void send('ui.resize', { height: Math.round(height) }, { timeoutMs: 10_000 }, 'resize')
    },
    log: (message, level = 'info') => {
      void send('log', { level, message }, { timeoutMs: 10_000 }, 'log')
    },
    dispose,
  }
}

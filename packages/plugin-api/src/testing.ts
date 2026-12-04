import type { ToolError, ToolResult } from './contracts.ts'
import type { PluginManifest } from './manifest.ts'
import {
  FRAME_CHANNEL,
  isFrameMessage,
  type FrameContextView,
  type FrameErrorCode,
  type FrameEventMessage,
  type FrameInitMessage,
  type FrameMessage,
  type FrameOutboundMessage,
  type FrameRequestMessage,
  type FrameResponseMessage,
  type FrameTheme,
} from './protocol.ts'
import type { FrameClientOptions, FrameMessageTarget, FrameMessageWindow } from './client.ts'

export { validateManifest as verifyManifest } from './manifest.ts'

export const FIXTURE_NONCE = 'nonce-fixture'

const defaultTheme: FrameTheme = {
  surface: '#fbfaf7',
  surface2: '#f1efe8',
  ink: '#1f2328',
  inkMuted: '#5c6370',
  inkFaint: '#8a919c',
  accent: '#2f6f4f',
  line: '#e2ded3',
}

const defaultContext: FrameContextView = {
  contextId: 'ctx-fixture',
  scopeKind: 'library',
  capabilities: [],
  expiresAt: Number.MAX_SAFE_INTEGER,
}

export const fixtureInit = (overrides: Partial<FrameInitMessage> = {}): FrameInitMessage => ({
  channel: FRAME_CHANNEL,
  type: 'init',
  nonce: FIXTURE_NONCE,
  pluginId: 'com.example.fixture',
  locale: 'zh-Hans',
  dir: 'ltr',
  theme: defaultTheme,
  context: defaultContext,
  capabilities: [],
  tools: [],
  providers: [],
  features: [],
  ...overrides,
})

export const fixtureResponse = (
  id: string,
  result: unknown,
  nonce: string = FIXTURE_NONCE,
): FrameResponseMessage => ({
  channel: FRAME_CHANNEL,
  type: 'response',
  nonce,
  id,
  ok: true,
  result,
})

export const fixtureErrorResponse = (
  id: string,
  code: FrameErrorCode,
  message: string,
  nonce: string = FIXTURE_NONCE,
): FrameResponseMessage => ({
  channel: FRAME_CHANNEL,
  type: 'response',
  nonce,
  id,
  ok: false,
  error: { code, message },
})

export const fixtureEvent = (
  event: string,
  payload: unknown,
  extra: { bookId?: string; at?: number; nonce?: string } = {},
): FrameEventMessage => ({
  channel: FRAME_CHANNEL,
  type: 'event',
  event,
  nonce: extra.nonce ?? FIXTURE_NONCE,
  payload,
  bookId: extra.bookId,
  at: extra.at,
})

/** 把不可信输入断言成协议消息；不是 `glossa.frame/v1` 信封时抛错。 */
export const assertFrameMessage = (value: unknown): FrameMessage => {
  if (!isFrameMessage(value)) throw new Error('不是 glossa.frame/v1 消息')
  return value
}

export interface MockHostRequest {
  id: string
  nonce: string
  method: string
  params: Record<string, unknown>
}

export type MockHostHandler = (
  params: Record<string, unknown>,
  request: MockHostRequest,
) => ToolResult<unknown> | Promise<ToolResult<unknown>>

export interface MockHostOptions {
  capabilities?: string[]
  context?: Partial<FrameContextView>
  features?: string[]
  manifest?: PluginManifest
  /** 收到 `ready` 后立即下发 `init`；缺省关闭，便于验证 NOT_READY 分支。 */
  autoInit?: boolean
}

export interface MockHost {
  readonly received: FrameOutboundMessage[]
  /** 插件回的响应（工具/provider 调用结果），按到达顺序记录。 */
  readonly responses: FrameResponseMessage[]
  /** 传给 `createFrameClient` 的窗口对：self 是插件窗口，target 是宿主窗口。 */
  readonly client: { self: FrameMessageWindow; target: FrameMessageTarget }
  readonly init: FrameInitMessage | null
  sendInit(overrides?: Partial<FrameInitMessage>): FrameInitMessage
  handle(method: string, handler: MockHostHandler): MockHost
  emitEvent(event: string, payload: unknown, extra?: { bookId?: string; at?: number }): void
  deliver(message: unknown): void
  /** 插件侧仍挂着的 message 监听数量；客户端 dispose 后应为 0。 */
  pluginListenerCount(): number
  dispose(): void
}

type MessageListener = (event: { source: unknown; data: unknown }) => void

const createWindowPair = (): {
  pluginSelf: FrameMessageWindow
  hostWindow: FrameMessageTarget
  deliverToPlugin(message: unknown): void
  pluginListenerCount(): number
  addHostListener(handler: MessageListener): void
} => {
  const pluginListeners = new Set<MessageListener>()
  const hostListeners = new Set<MessageListener>()
  // 插件侧把宿主窗口对象当作 `event.source`；两个方向的消息都带同一个 source。
  const hostWindow: FrameMessageTarget = {
    postMessage: (message) => {
      for (const handler of hostListeners) handler({ source: hostWindow, data: message })
    },
  }
  return {
    pluginSelf: {
      addEventListener: (type: 'message', handler: MessageListener) => {
        if (type === 'message') pluginListeners.add(handler)
      },
      removeEventListener: (type: 'message', handler: MessageListener) => {
        if (type === 'message') pluginListeners.delete(handler)
      },
    },
    hostWindow,
    deliverToPlugin: (message) => {
      for (const handler of pluginListeners) handler({ source: hostWindow, data: message })
    },
    pluginListenerCount: () => pluginListeners.size,
    addHostListener: (handler) => {
      hostListeners.add(handler)
    },
  }
}

/**
 * 协议夹具宿主：记录插件发出的 `ready`/`request`，按注册的处理器回
 * `response`，并可下发 `init` 与事件。用于第三方契约自检与宿主侧回归。
 */
export const createMockHost = (options: MockHostOptions = {}): MockHost => {
  const { pluginSelf, hostWindow, deliverToPlugin, pluginListenerCount, addHostListener } =
    createWindowPair()
  const received: FrameOutboundMessage[] = []
  const responses: FrameResponseMessage[] = []
  const handlers = new Map<string, MockHostHandler>()
  let init: FrameInitMessage | null = null
  let disposed = false

  const deliver = (message: unknown): void => {
    if (disposed) return
    deliverToPlugin(message)
  }

  const sendInit = (overrides: Partial<FrameInitMessage> = {}): FrameInitMessage => {
    init = fixtureInit({
      capabilities: options.capabilities ?? [],
      context: { ...defaultContext, ...options.context },
      features: options.features ?? [],
      ...overrides,
    })
    deliver(init)
    return init
  }

  const respond = (request: FrameRequestMessage, result: ToolResult<unknown>): void => {
    const envelope: FrameResponseMessage = result.ok
      ? {
          channel: FRAME_CHANNEL,
          type: 'response',
          nonce: init?.nonce ?? request.nonce,
          id: request.id,
          ok: true,
          result: result.data ?? null,
        }
      : {
          channel: FRAME_CHANNEL,
          type: 'response',
          nonce: init?.nonce ?? request.nonce,
          id: request.id,
          ok: false,
          error: (result.error ?? {
            code: 'INTERNAL',
            message: '处理器未给出错误',
            retryable: false,
          }) as ToolError,
        }
    deliver(envelope)
  }

  addHostListener((event) => {
    if (disposed) return
    if (!isFrameMessage(event.data)) return
    const message = event.data
    if (message.channel !== FRAME_CHANNEL) return
    if (message.type === 'ready') {
      received.push(message)
      if (options.autoInit && !init) sendInit()
      return
    }
    if (message.type === 'response') {
      responses.push(message)
      return
    }
    if (message.type !== 'request') return
    received.push(message)
    const request = message as FrameRequestMessage
    const params = request.params ?? {}
    const handler = handlers.get(request.method)
    if (!handler) {
      respond(request, {
        ok: false,
        error: { code: 'INVALID_INPUT', message: `未知方法：${request.method}`, retryable: false },
      })
      return
    }
    void Promise.resolve(handler(params, { ...request, params }))
      .then((result) => respond(request, result))
      .catch((error: unknown) =>
        respond(request, {
          ok: false,
          error: {
            code: 'INTERNAL',
            message: error instanceof Error ? error.message : String(error),
            retryable: false,
          },
        }),
      )
  })

  return {
    received,
    responses,
    client: { self: pluginSelf, target: hostWindow },
    get init() {
      return init
    },
    sendInit,
    handle(method, handler) {
      handlers.set(method, handler)
      return this
    },
    emitEvent(event, payload, extra = {}) {
      deliver(fixtureEvent(event, payload, { nonce: init?.nonce, ...extra }))
    },
    deliver,
    pluginListenerCount,
    dispose() {
      disposed = true
    },
  }
}

/** 客户端选项助手：把 mock 宿主接成 `createFrameClient` 的 self/target。 */
export const mockClientOptions = (host: MockHost): FrameClientOptions => ({
  self: host.client.self,
  target: host.client.target,
})

import { ContextBindingRegistry } from '@glossa/core'
import {
  resolvePluginMessages,
  type PluginManifest,
  type SlotId,
  type ToolError,
  type ToolResult,
} from '@glossa/plugin-api'
import {
  FRAME_CHANNEL,
  FRAME_FEATURE_I18N,
  FRAME_LOCALE_CHANGED,
  parseFrameFeatures,
  type FrameLocalization,
  FRAME_HANDSHAKE_TIMEOUT_MS,
  FRAME_MAX_INFLIGHT,
  FRAME_MAX_INVALID,
  FRAME_SPACING_SCALE,
  FRAME_TEXT_SIZE_KEYS,
  frameRequestTimeoutMs,
  type FrameTextSizes,
  type FrameTheme,
} from '@glossa/plugin-api/protocol'
import {
  currentFormattingLocale,
  currentUiLocale,
  directionForLanguageTag,
  subscribeUiLocale,
} from './language'
import { recordPluginDiagnostic } from './plugin-diagnostics'
import { createFrameCapabilities } from './plugin-frame-capabilities'
import { createFrameEventBridge } from './plugin-frame-events'
import {
  chunkMessage,
  createFrameReassembler,
  FRAME_CHUNK_FEATURE,
  FRAME_CHUNK_TIMEOUT_MS,
  FRAME_CHUNK_TYPE,
  shouldChunkMessage,
  supportsFrameChunk,
} from './plugin-frame-fragments'
import { frameMessageLimit } from './plugin-frame-limits'
import {
  pluginStorageGet,
  pluginStorageRemove,
  pluginStorageSet,
  pluginStoreBatch,
  pluginStoreExec,
  pluginStoreInfo,
  pluginStoreQuery,
  type PluginStoreStatement,
} from './plugin-install'
import { providerMethodsFor } from './plugin-provider-adapters'

export { FRAME_CHANNEL }
const MIN_HEIGHT = 80
const MAX_HEIGHT = 1200
const MAX_TOOL_INPUT_CHARS = 64 * 1024
const MAX_TOOL_ERROR_CHARS = 500
const TOOL_ERROR_CODES = new Set<string>([
  'PERMISSION_DENIED',
  'INVALID_INPUT',
  'NOT_FOUND',
  'CONFLICT',
  'TIMEOUT',
  'CANCELLED',
  'RATE_LIMITED',
  'INTERNAL',
])

export type { FrameTheme }

/** 字号档兜底：styles.css 的七档新字号落地前的过渡值，token 落地后自动取真值。 */
const TEXT_SIZE_FALLBACKS: FrameTextSizes = {
  xs: '12px',
  sm: '13px',
  base: '14px',
  lg: '16px',
  xl: '20px',
  '2xl': '24px',
  '3xl': '32px',
}

export const readThemeTokens = (): FrameTheme => {
  const styles =
    typeof window === 'undefined' ? null : window.getComputedStyle(document.documentElement)
  const read = (name: string, fallback: string): string =>
    styles?.getPropertyValue(name).trim() || fallback
  // 字体栈 token 在 styles.css 里跨行书写，压平空白后再下发。
  const readStack = (name: string, fallback: string): string =>
    read(name, fallback).replace(/\s+/g, ' ')
  const textSizes = Object.fromEntries(
    FRAME_TEXT_SIZE_KEYS.map((key) => [key, read(`--text-${key}`, TEXT_SIZE_FALLBACKS[key])]),
  ) as FrameTextSizes
  return {
    surface: read('--surface', '#fbfaf7'),
    surface2: read('--surface-2', '#f1efe8'),
    ink: read('--ink', '#1f2328'),
    inkMuted: read('--ink-muted', '#5c6370'),
    inkFaint: read('--ink-faint', '#8a919c'),
    accent: read('--accent', '#2f6f4f'),
    line: read('--line', '#e2ded3'),
    fontSans: readStack(
      '--sans',
      '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    ),
    fontSerif: readStack('--serif', '"Songti SC", "Noto Serif SC", Georgia, serif'),
    // --mono 尚未在 styles.css 落地时回退到标准等宽栈。
    fontMono: readStack('--mono', '"JetBrains Mono", "SF Mono", ui-monospace, Menlo, monospace'),
    textSizes,
    spacing: [...FRAME_SPACING_SCALE],
  }
}

const failure = (code: ToolError['code'], message: string): ToolResult<never> => ({
  ok: false,
  error: { code, message, retryable: false },
})

/** 能力请求的宿主侧计时：与 SDK 共用同一张表，未登记的能力按默认值。 */
export const capabilityRequestTimeoutMs = frameRequestTimeoutMs

/** 挂载点的最小上下文：写入 init 的 scopeKind，并作为能力调用的缺省 target。 */
export interface FrameScope {
  kind: 'book' | 'library' | 'global' | 'project'
  target?: string
}

export type FrameHostFailure = 'timeout' | 'invalid'

export interface FrameHostOptions {
  frame: HTMLIFrameElement
  pluginId: string
  manifest: PluginManifest
  onResize(height: number): void
  onFatal(message: string, reason: FrameHostFailure): void
  onLog?(level: string, message: string): void
  /** `init` 下发完成；工具宿主等无界面场景据此判断可以发起调用。 */
  onReady?(supportsLiveLocale: boolean): void
  /** 缺省 library；工作台按打开的书注入 book + 书籍 id。 */
  scope?: FrameScope
}

export interface FrameHost {
  postTheme(theme: FrameTheme): void
  /** 调用插件声明的能力；只允许清单里声明过、且权限已授予的工具。 */
  callTool(toolId: string, input: unknown, timeoutMs: number): Promise<ToolResult<unknown>>
  /** 调用插件声明的 provider；只允许白名单槽位里声明过的方法。 */
  callProvider(
    slot: SlotId,
    providerId: string,
    method: string,
    input: unknown,
    timeoutMs: number,
  ): Promise<ToolResult<unknown>>
  dispose(): void
}

/**
 * 宿主侧 iframe 协议：`ready` → `init` 握手，之后按 `request`/`response`
 * 信封处理 resize、存储、能力与日志；非法消息累计到阈值直接销毁。
 */
export const createFrameHost = (options: FrameHostOptions): FrameHost => {
  const { frame, pluginId, manifest, scope } = options
  const scopeKind = scope?.kind ?? 'library'
  const scopeTarget =
    typeof scope?.target === 'string' && scope.target.trim() ? scope.target.trim() : undefined
  // 每个 frame 实例一个上下文绑定：卸载即撤销，宿主不把 contextId 交给页面自选。
  const bindings = new ContextBindingRegistry()
  const instanceId = `frame-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}`}`
  const binding = bindings.bind({ pluginId, instanceId })
  const broker = createFrameCapabilities(
    manifest,
    {},
    {
      verifyContext: (context) => {
        const check = bindings.check(
          context.contextId,
          context.pluginId,
          Date.now(),
          context.instanceId,
        )
        return check.ok ? true : `运行上下文无效（${check.reason}）`
      },
    },
  )
  const permissions = new Set(manifest.permissions.required)
  const declaredTools = new Map<string, { dataScopes: string[] }>()
  for (const tool of manifest.contributes?.tools ?? []) {
    if (typeof tool?.id !== 'string') continue
    declaredTools.set(tool.id, {
      dataScopes: Array.isArray(tool.dataScopes) ? tool.dataScopes : [],
    })
  }
  const declaredProviders = new Map<string, { slot: SlotId; id: string }>()
  for (const provide of manifest.provides ?? []) {
    if (!providerMethodsFor(provide.slot)) continue
    declaredProviders.set(`${provide.slot}:${provide.id}`, {
      slot: provide.slot,
      id: provide.id,
    })
  }
  const calls = new Map<
    string,
    {
      resolve(result: ToolResult<unknown>): void
      timer: number
      slot?: SlotId
      label: string
    }
  >()
  const inflight = new Map<string, number>()
  /** 能力调用的宿主侧取消源：超时或宿主卸载时中止子执行，让预算能及时释放。 */
  const inflightAborts = new Map<string, AbortController>()
  let nonce: string | null = null
  let invalid = 0
  let disposed = false
  let handshakeTimer: number | null = null
  let callSeq = 0
  const reassembler = createFrameReassembler()
  /** 插件在 `ready` 里声明的能力；老插件没有该字段。 */
  let peerFeatures: unknown = undefined
  let chunkSeq = 0
  let sweepTimer: number | null = null
  const chunkPrefix =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(16).slice(2)}`

  const clearHandshake = (): void => {
    if (handshakeTimer !== null) {
      window.clearTimeout(handshakeTimer)
      handshakeTimer = null
    }
  }

  const fail = (message: string, reason: FrameHostFailure = 'invalid'): void => {
    if (disposed) return
    recordPluginDiagnostic({
      pluginId,
      level: 'error',
      kind: 'fatal',
      message,
    })
    options.onFatal(message, reason)
    dispose()
  }

  const nextTransferId = (): string => `host-${chunkPrefix}-${++chunkSeq}`

  /**
   * 发送一条帧消息。超过当前槽位上限且对端声明 `chunk` 时切成
   * `frame.chunk`；握手消息（`init`）不参与分片，对端此刻还
   * 不知道宿主能力。导出结果本身走放宽上限，不会触发分片。
   */
  const post = (message: Record<string, unknown>, allowChunk = true): void => {
    if (disposed) return
    const target = frame.contentWindow
    if (!target) return
    if (allowChunk && supportsFrameChunk(peerFeatures)) {
      let serialized = ''
      try {
        serialized = JSON.stringify(message) ?? ''
      } catch {
        serialized = ''
      }
      const limit = frameMessageLimit(
        message.type,
        typeof message.slot === 'string' ? (message.slot as SlotId) : undefined,
      )
      if (serialized.length > limit && shouldChunkMessage(serialized, limit, peerFeatures)) {
        const transferId = nextTransferId()
        for (const chunk of chunkMessage(serialized, transferId)) {
          target.postMessage({ channel: FRAME_CHANNEL, ...chunk }, '*')
        }
        return
      }
    }
    target.postMessage(message, '*')
  }

  const reply = (id: string, payload: Record<string, unknown>): void => {
    const timer = inflight.get(id)
    if (timer !== undefined) {
      window.clearTimeout(timer)
      inflight.delete(id)
    }
    inflightAborts.delete(id)
    post({ channel: FRAME_CHANNEL, type: 'response', nonce, id, ...payload })
  }

  const reject = (id: string, code: string, message: string): void => {
    reply(id, { ok: false, error: { code, message } })
  }

  const eventBridge = createFrameEventBridge({
    manifest,
    send: (event) =>
      post({
        channel: FRAME_CHANNEL,
        type: 'event',
        event: event.topic,
        nonce,
        payload: event.payload,
        bookId: event.bookId,
        at: event.at,
      }),
  })

  const supportsLiveLocale = () => parseFrameFeatures(peerFeatures).includes(FRAME_FEATURE_I18N)

  const localization = (): FrameLocalization => {
    const locale = currentUiLocale()
    return {
      locale,
      formattingLocale: currentFormattingLocale(),
      dir: directionForLanguageTag(locale) ?? 'ltr',
      messages: resolvePluginMessages(manifest.i18n, currentFormattingLocale()),
    }
  }

  const sendInit = (): void => {
    nonce =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `nonce-${Date.now()}-${Math.random().toString(16).slice(2)}`
    const capabilities = broker
      .list()
      .filter((definition) => permissions.has(definition.permission))
      .map((definition) => definition.cap)
    post(
      {
        channel: FRAME_CHANNEL,
        type: 'init',
        nonce,
        pluginId,
        locale: currentUiLocale(),
        dir: directionForLanguageTag(currentUiLocale()) ?? 'ltr',
        ...(supportsLiveLocale() ? { localization: localization() } : {}),
        theme: readThemeTokens(),
        // 宿主签发的最小上下文视图：contextId 只对本次握手有效，插件不能自选。
        context: {
          contextId: binding.contextId,
          scopeKind,
          capabilities,
          expiresAt: binding.expiresAt,
        },
        capabilities,
        tools: [...declaredTools.keys()],
        providers: [...declaredProviders.values()],
        features: [FRAME_CHUNK_FEATURE, FRAME_FEATURE_I18N],
      },
      false,
    )
  }

  const resize = (params: Record<string, unknown>): void => {
    const value = typeof params.height === 'number' ? params.height : Number.NaN
    if (!Number.isFinite(value)) return
    options.onResize(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(value))))
  }

  const callTool = (
    toolId: string,
    input: unknown,
    timeoutMs: number,
  ): Promise<ToolResult<unknown>> =>
    new Promise((resolve) => {
      if (disposed) return resolve(failure('CANCELLED', '插件已卸载'))
      if (nonce === null) return resolve(failure('INTERNAL', '插件尚未完成握手'))
      const declared = declaredTools.get(toolId)
      if (!declared) return resolve(failure('NOT_FOUND', `插件未声明该能力：${toolId}`))
      const missing = declared.dataScopes.find((scope) => !permissions.has(scope))
      if (missing !== undefined) {
        return resolve(failure('PERMISSION_DENIED', `缺少权限：${missing}`))
      }
      let size = 0
      try {
        size = JSON.stringify(input)?.length ?? 0
      } catch {
        return resolve(failure('INVALID_INPUT', '入参无法序列化'))
      }
      if (size > MAX_TOOL_INPUT_CHARS) {
        return resolve(failure('INVALID_INPUT', '入参超过 64KB 上限'))
      }
      const id = `tool-${++callSeq}`
      const timer = window.setTimeout(
        () => {
          if (!calls.delete(id)) return
          recordPluginDiagnostic({
            pluginId,
            level: 'error',
            kind: 'call',
            message: `${toolId} 调用超时`,
          })
          resolve(failure('TIMEOUT', '插件能力调用超时'))
        },
        Math.max(1000, timeoutMs),
      )
      calls.set(id, { resolve, timer, label: toolId })
      post({
        channel: FRAME_CHANNEL,
        type: 'tool.call',
        nonce,
        id,
        tool: toolId,
        input: input ?? null,
      })
    })

  const callProvider = (
    slot: SlotId,
    providerId: string,
    method: string,
    input: unknown,
    timeoutMs: number,
  ): Promise<ToolResult<unknown>> =>
    new Promise((resolve) => {
      if (disposed) return resolve(failure('CANCELLED', '插件已卸载'))
      if (nonce === null) return resolve(failure('INTERNAL', '插件尚未完成握手'))
      const methods = providerMethodsFor(slot)
      if (!methods) return resolve(failure('NOT_FOUND', `槽位不支持跨帧调用：${slot}`))
      if (!declaredProviders.has(`${slot}:${providerId}`)) {
        return resolve(failure('NOT_FOUND', `插件未声明该能力：${slot}:${providerId}`))
      }
      if (!methods.includes(method)) {
        return resolve(failure('INVALID_INPUT', `槽位 ${slot} 不支持方法：${method}`))
      }
      let size = 0
      try {
        size = JSON.stringify(input)?.length ?? 0
      } catch {
        return resolve(failure('INVALID_INPUT', '入参无法序列化'))
      }
      if (size > MAX_TOOL_INPUT_CHARS) {
        return resolve(failure('INVALID_INPUT', '入参超过 64KB 上限'))
      }
      const id = `provider-${++callSeq}`
      const label = `${slot}:${providerId}.${method}`
      const timer = window.setTimeout(
        () => {
          if (!calls.delete(id)) return
          recordPluginDiagnostic({
            pluginId,
            level: 'error',
            kind: 'call',
            message: `${label} 调用超时`,
          })
          resolve(failure('TIMEOUT', '插件能力调用超时'))
        },
        Math.max(1000, timeoutMs),
      )
      calls.set(id, { resolve, timer, slot, label })
      post({
        channel: FRAME_CHANNEL,
        type: 'provider.call',
        nonce,
        id,
        slot,
        provider: providerId,
        method,
        input: input ?? null,
      })
    })

  const settleCall = (message: Record<string, unknown>): void => {
    const id = message.id
    if (typeof id !== 'string') {
      invalid += 1
      if (invalid >= FRAME_MAX_INVALID) fail('插件发送了过多非法消息')
      return
    }
    const entry = calls.get(id)
    if (!entry) return
    calls.delete(id)
    window.clearTimeout(entry.timer)
    if (message.ok === true) {
      entry.resolve({ ok: true, data: message.result ?? null })
      return
    }
    const raw = message.error
    const error =
      raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
    const code =
      typeof error.code === 'string' && TOOL_ERROR_CODES.has(error.code)
        ? (error.code as ToolError['code'])
        : 'INTERNAL'
    const text =
      typeof error.message === 'string' && error.message.trim()
        ? error.message.trim().slice(0, MAX_TOOL_ERROR_CHARS)
        : '插件能力执行失败'
    recordPluginDiagnostic({
      pluginId,
      level: 'error',
      kind: 'call',
      message: `${entry.label} 失败（${code}）：${text}`,
    })
    entry.resolve({ ok: false, error: { code, message: text, retryable: false } })
  }

  const run = async (
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolResult<unknown> | { ok: true }> => {
    if (method === 'capability.call') {
      return broker.execute(
        {
          v: 1,
          id: String(params.id ?? ''),
          cap: params.cap,
          // 挂载点已绑定书籍时作为缺省 target；插件显式传值仍以自身为准。
          target:
            typeof params.target === 'string' && params.target.trim() ? params.target : scopeTarget,
          // 无载荷按空对象处理：JSON Schema 无法校验 undefined 实例。
          payload: params.payload ?? {},
        },
        {
          pluginId,
          instanceId,
          bookId: null,
          contextId: binding.contextId,
          signal,
        },
      )
    }
    if (method.startsWith('storage.sql.')) {
      if (!permissions.has('storage:sql')) {
        return failure('PERMISSION_DENIED', '缺少权限：storage:sql')
      }
      const sql = typeof params.sql === 'string' ? params.sql : ''
      if (method === 'storage.sql.exec') {
        const values = Array.isArray(params.params) ? params.params : []
        return { ok: true, data: await pluginStoreExec(pluginId, sql, values) }
      }
      if (method === 'storage.sql.query') {
        const values = Array.isArray(params.params) ? params.params : []
        const limit = typeof params.limit === 'number' ? params.limit : undefined
        return { ok: true, data: await pluginStoreQuery(pluginId, sql, values, limit) }
      }
      if (method === 'storage.sql.batch') {
        const statements = Array.isArray(params.statements)
          ? (params.statements as PluginStoreStatement[])
          : []
        return { ok: true, data: await pluginStoreBatch(pluginId, statements) }
      }
      if (method === 'storage.sql.info') {
        return { ok: true, data: await pluginStoreInfo(pluginId) }
      }
      return failure('INVALID_INPUT', `未知方法：${method}`)
    }
    if (method === 'storage.get') {
      if (!permissions.has('storage:plugin') && !permissions.has('fs:read:plugin-data')) {
        return failure('PERMISSION_DENIED', '缺少权限：storage:plugin')
      }
      const key = typeof params.key === 'string' ? params.key : ''
      const value = await pluginStorageGet(pluginId, key)
      return { ok: true, data: value ?? null }
    }
    if (method === 'storage.set' || method === 'storage.remove') {
      if (!permissions.has('storage:plugin') && !permissions.has('fs:write:plugin-data')) {
        return failure('PERMISSION_DENIED', '缺少权限：storage:plugin')
      }
      const key = typeof params.key === 'string' ? params.key : ''
      if (method === 'storage.set') {
        if (params.value === undefined) {
          return failure('INVALID_INPUT', 'storage.set 缺少 value')
        }
        await pluginStorageSet(pluginId, key, params.value)
        return { ok: true }
      }
      const removed = await pluginStorageRemove(pluginId, key)
      return { ok: true, data: removed }
    }
    return failure('INVALID_INPUT', `未知方法：${method}`)
  }

  const handleRequest = (message: Record<string, unknown>): void => {
    const id = message.id
    if (typeof id !== 'string' || id.length === 0 || id.length > 128) {
      invalid += 1
      if (invalid >= FRAME_MAX_INVALID) fail('插件发送了过多非法消息')
      return
    }
    if (typeof message.method !== 'string') {
      reject(id, 'INVALID_INPUT', '缺少 method')
      return
    }
    if (inflight.size >= FRAME_MAX_INFLIGHT) {
      reject(id, 'RATE_LIMITED', '并发请求超过 16')
      return
    }
    const method = message.method
    const params =
      message.params && typeof message.params === 'object' && !Array.isArray(message.params)
        ? (message.params as Record<string, unknown>)
        : {}

    const controller = method === 'capability.call' ? new AbortController() : null
    if (controller) inflightAborts.set(id, controller)
    const timer = window.setTimeout(
      () => {
        if (!inflight.has(id)) return
        controller?.abort(new Error('timeout'))
        reject(id, 'TIMEOUT', '插件请求超时')
      },
      capabilityRequestTimeoutMs(method, params),
    )
    inflight.set(id, timer)

    if (method === 'events.subscribe') {
      const result = eventBridge.subscribe(params)
      if (result.ok) reply(id, { ok: true, result: { topics: result.topics } })
      else reject(id, result.code, result.message)
      return
    }

    if (method === 'ui.resize' || method === 'log') {
      if (method === 'ui.resize') resize(params)
      if (method === 'log') {
        const text = typeof params.message === 'string' ? params.message : ''
        const level = typeof params.level === 'string' ? params.level : 'info'
        recordPluginDiagnostic({
          pluginId,
          level: level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'info',
          kind: 'log',
          message: text,
        })
        options.onLog?.(level, text)
      }
      reply(id, { ok: true })
      return
    }
    if (method === 'action.invoke') {
      reject(id, 'NOT_FOUND', '宿主尚未注册可调用动作')
      return
    }
    void run(method, params, controller?.signal ?? new AbortController().signal)
      .then((result) => {
        if ('error' in result && result.error) {
          reply(id, { ok: false, error: result.error })
        } else if ('data' in result) {
          reply(id, { ok: true, result: result.data ?? null })
        } else {
          reply(id, { ok: true })
        }
      })
      .catch((error: unknown) => {
        reject(id, 'INTERNAL', error instanceof Error ? error.message : String(error))
      })
  }

  const noteInvalid = (reason: string): void => {
    invalid += 1
    if (invalid >= FRAME_MAX_INVALID) fail(reason)
  }

  const clearSweep = (): void => {
    if (sweepTimer === null) return
    window.clearTimeout(sweepTimer)
    sweepTimer = null
  }

  /** 缺片清理：定时扫描未完成传输，命中计入现有协议错误阈值。 */
  const scheduleSweep = (): void => {
    if (sweepTimer !== null || disposed) return
    sweepTimer = window.setTimeout(() => {
      sweepTimer = null
      const expired = reassembler.sweep()
      for (const transferId of expired) {
        recordPluginDiagnostic({
          pluginId,
          level: 'warn',
          kind: 'log',
          message: `分片传输超时：${transferId}`,
        })
      }
      if (expired.length > 0) noteInvalid('插件分片传输超时')
      if (!disposed && reassembler.pending() > 0) scheduleSweep()
    }, FRAME_CHUNK_TIMEOUT_MS)
  }

  const acceptChunk = (chunk: Record<string, unknown>): void => {
    const outcome = reassembler.accept(chunk)
    if (outcome.status === 'error') {
      recordPluginDiagnostic({
        pluginId,
        level: 'warn',
        kind: 'log',
        message: `分片重组失败：${outcome.message}`,
      })
      noteInvalid('插件发送了非法分片消息')
      return
    }
    if (outcome.status !== 'complete') {
      scheduleSweep()
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(outcome.payload)
    } catch {
      noteInvalid('插件分片消息无法解析')
      return
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      noteInvalid('插件分片消息不是对象')
      return
    }
    const assembled = parsed as Record<string, unknown>
    if (assembled.channel !== FRAME_CHANNEL) {
      noteInvalid('插件分片消息频道错误')
      return
    }
    // 总长度已在重组时按分片上限校验，分派时不再套单条上限。
    dispatch(assembled, true)
  }

  const dispatch = (message: Record<string, unknown>, chunked: boolean): void => {
    const pending = typeof message.id === 'string' ? calls.get(message.id) : undefined
    // 分片消息的总长度已由重组器按分片上限校验，这里不再套单条上限。
    if (!chunked) {
      const limit = frameMessageLimit(message.type, pending?.slot)
      let size = 0
      try {
        size = JSON.stringify(message)?.length ?? 0
      } catch {
        noteInvalid('插件消息无法序列化')
        return
      }
      if (size > limit) {
        noteInvalid(`插件消息超过 ${Math.floor(limit / 1024 / 1024)}MB 上限`)
        return
      }
    }

    if (message.type === 'ready') {
      // 只握手一次：重复 ready 会换掉 nonce，让进行中的 tool.call 应答被判非法。
      if (nonce !== null) return
      peerFeatures = message.features
      clearHandshake()
      sendInit()
      recordPluginDiagnostic({
        pluginId,
        level: 'info',
        kind: 'ready',
        message: '插件已就绪',
      })
      options.onReady?.(supportsLiveLocale())
      return
    }
    if (message.type === 'tool.result' || message.type === 'provider.result') {
      if (nonce === null || message.nonce !== nonce) {
        noteInvalid('插件握手无效')
        return
      }
      settleCall(message)
      return
    }
    if (message.type !== 'request') return
    if (nonce === null || message.nonce !== nonce) {
      noteInvalid('插件握手无效')
      return
    }
    handleRequest(message)
  }

  const onMessage = (event: MessageEvent): void => {
    if (disposed || event.source !== frame.contentWindow) return
    const data = event.data
    if (!data || typeof data !== 'object' || Array.isArray(data)) return
    const message = data as Record<string, unknown>
    if (message.channel !== FRAME_CHANNEL) return
    if (message.type === FRAME_CHUNK_TYPE) {
      acceptChunk(message)
      return
    }
    dispatch(message, false)
  }

  const onLoad = (): void => {
    clearHandshake()
    handshakeTimer = window.setTimeout(() => {
      if (nonce === null) fail('插件界面握手超时', 'timeout')
    }, FRAME_HANDSHAKE_TIMEOUT_MS)
  }

  const unsubscribeLocale = subscribeUiLocale(() => {
    if (!nonce || !supportsLiveLocale()) return
    post({
      channel: FRAME_CHANNEL,
      type: 'event',
      event: FRAME_LOCALE_CHANGED,
      nonce,
      payload: localization(),
    })
  })
  window.addEventListener('message', onMessage)
  frame.addEventListener('load', onLoad)

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    unsubscribeLocale()
    bindings.revoke(binding.contextId)
    eventBridge.dispose()
    clearHandshake()
    clearSweep()
    reassembler.clear()
    window.removeEventListener('message', onMessage)
    frame.removeEventListener('load', onLoad)
    for (const timer of inflight.values()) window.clearTimeout(timer)
    inflight.clear()
    for (const controller of inflightAborts.values()) controller.abort(new Error('disposed'))
    inflightAborts.clear()
    for (const call of calls.values()) {
      window.clearTimeout(call.timer)
      call.resolve(failure('CANCELLED', '插件已卸载'))
    }
    calls.clear()
  }

  return {
    postTheme(theme: FrameTheme): void {
      post({ channel: FRAME_CHANNEL, type: 'event', event: 'theme.changed', nonce, payload: theme })
    },
    callTool,
    callProvider,
    dispose,
  }
}

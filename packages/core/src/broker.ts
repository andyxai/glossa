import type { ToolError, ToolResult } from '@glossa/plugin-api'
import type { Disposable } from './index.ts'
import { validateSchema } from './schema.ts'

/** iframe / Worker / 内置共用的线协议：`capability.call` 的载荷。 */
export interface CapabilityRequest {
  v: 1
  id: string
  cap: string
  target?: string
  payload?: unknown
}

export interface CapabilityExecutionContext {
  pluginId: string
  /** 宿主创建的实例标识；与 contextId 一起校验，防止同插件跨 frame 复用。 */
  instanceId?: string
  bookId: string | null
  target?: string
  requestId: string
  /** 宿主签发的运行上下文；frame 无法自选，只能沿用宿主注入值。 */
  contextId?: string
  signal: AbortSignal
}

export interface CapabilityScopeInput {
  target?: string
  payload?: unknown
  context: CapabilityExecutionContext
}

export interface CapabilityRateLimit {
  limit: number
  windowMs: number
}

export interface CapabilityDefinition<TInput = unknown, TOutput = unknown> {
  /** 能力名，如 `data.read` / `net.http` / `ai.complete`。 */
  cap: string
  /** 调用所需权限，按 manifest 权限语法（`data:read:content` 等）。 */
  permission: string
  /** 归属资源；与 manifest.resources 对齐，参与启用判断。 */
  resourceId?: string
  /** 返回 false 或字符串时拒绝，字符串作为拒绝原因。 */
  scope?: (input: CapabilityScopeInput) => boolean | string
  inputSchema?: Record<string, unknown>
  rate?: CapabilityRateLimit
  timeoutMs?: number
  execute(input: TInput, context: CapabilityExecutionContext): Promise<ToolResult<TOutput>>
}

export interface CapabilityAuditRecord {
  pluginId: string
  cap: string
  target?: string
  requestId: string
  permission: string
  ok: boolean
  durationMs: number
  errorCode?: ToolError['code']
}

export interface CapabilityBrokerOptions {
  /** 缺省拒绝：未配置启用查询时任何调用都失败。 */
  isEnabled?: (pluginId: string, resourceId: string | undefined) => boolean
  /** 缺省拒绝：未配置权限查询时任何调用都失败。 */
  checkPermission?: (pluginId: string, permission: string) => boolean
  /** 运行上下文校验；返回 false/字符串即拒绝。缺省不校验。 */
  verifyContext?: (context: CapabilityExecutionContext) => boolean | string
  audit?: (record: CapabilityAuditRecord) => void
  now?: () => number
  /** 未单独声明的能力按此限速；缺省 120 次 / 60s。 */
  defaultRate?: CapabilityRateLimit
  /** 未单独声明的能力按此超时；缺省 30s。 */
  defaultTimeoutMs?: number
}

const failure = (code: ToolError['code'], message: string): ToolResult<never> => ({
  ok: false,
  error: { code, message, retryable: code === 'TIMEOUT' || code === 'RATE_LIMITED' },
})

const CAP_PATTERN = /^[a-z][a-z0-9]*(?:\.[a-z0-9]+)*$/
const REQUEST_KEYS = new Set(['v', 'id', 'cap', 'target', 'payload'])

const parseRequest = (
  input: unknown,
): { ok: true; request: CapabilityRequest } | { ok: false; message: string } => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: '能力请求必须是对象' }
  }
  const record = input as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!REQUEST_KEYS.has(key)) return { ok: false, message: `未知字段：${key}` }
  }
  if (record.v !== 1) return { ok: false, message: '能力协议版本必须为 1' }
  if (typeof record.id !== 'string' || record.id.length === 0 || record.id.length > 128) {
    return { ok: false, message: '请求 id 不合法' }
  }
  if (typeof record.cap !== 'string' || !CAP_PATTERN.test(record.cap)) {
    return { ok: false, message: '能力名不合法' }
  }
  if (record.target !== undefined && typeof record.target !== 'string') {
    return { ok: false, message: 'target 必须是字符串' }
  }
  return {
    ok: true,
    request: {
      v: 1,
      id: record.id,
      cap: record.cap,
      target: record.target as string | undefined,
      payload: record.payload,
    },
  }
}

/**
 * 能力代理：第三方与内置插件访问宿主能力的唯一入口。
 * 顺序：启用 → 权限 → 作用域 → 入参 Schema → 限速 → 执行 → 审计；任一步失败即终止。
 */
export class CapabilityBroker {
  readonly #definitions = new Map<string, CapabilityDefinition>()
  readonly #isEnabled: NonNullable<CapabilityBrokerOptions['isEnabled']>
  readonly #checkPermission: NonNullable<CapabilityBrokerOptions['checkPermission']>
  readonly #verifyContext: CapabilityBrokerOptions['verifyContext']
  readonly #audit: CapabilityBrokerOptions['audit']
  readonly #now: () => number
  readonly #defaultRate: CapabilityRateLimit
  readonly #defaultTimeoutMs: number
  readonly #hits = new Map<string, number[]>()

  constructor(options: CapabilityBrokerOptions = {}) {
    this.#isEnabled = options.isEnabled ?? (() => false)
    this.#checkPermission = options.checkPermission ?? (() => false)
    this.#verifyContext = options.verifyContext
    this.#audit = options.audit
    this.#now = options.now ?? (() => Date.now())
    this.#defaultRate = options.defaultRate ?? { limit: 120, windowMs: 60_000 }
    this.#defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000
  }

  register<TInput, TOutput>(definition: CapabilityDefinition<TInput, TOutput>): Disposable {
    if (!CAP_PATTERN.test(definition.cap)) {
      throw new Error(`invalid capability name: ${definition.cap}`)
    }
    if (this.#definitions.has(definition.cap)) {
      throw new Error(`capability ${definition.cap} is already registered`)
    }
    const rate = definition.rate ?? this.#defaultRate
    if (!Number.isInteger(rate.limit) || rate.limit <= 0) {
      throw new Error(`${definition.cap}: rate.limit must be a positive integer`)
    }
    if (!Number.isFinite(rate.windowMs) || rate.windowMs <= 0) {
      throw new Error(`${definition.cap}: rate.windowMs must be positive`)
    }
    const timeoutMs = definition.timeoutMs ?? this.#defaultTimeoutMs
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new Error(`${definition.cap}: timeoutMs must be positive`)
    }
    this.#definitions.set(definition.cap, definition as CapabilityDefinition)
    let disposed = false
    return {
      dispose: () => {
        if (disposed) return
        disposed = true
        if (this.#definitions.get(definition.cap) === definition) {
          this.#definitions.delete(definition.cap)
        }
      },
    }
  }

  get(cap: string): CapabilityDefinition | undefined {
    return this.#definitions.get(cap)
  }

  list(): CapabilityDefinition[] {
    return [...this.#definitions.values()]
  }

  /** 供 `init` 消息下发给插件的能力清单。 */
  namesFor(pluginId: string): string[] {
    return this.list()
      .filter((definition) => this.#isEnabled(pluginId, definition.resourceId ?? definition.cap))
      .map((definition) => definition.cap)
  }

  async execute(
    request: unknown,
    context: Omit<CapabilityExecutionContext, 'target' | 'requestId'>,
  ): Promise<ToolResult<unknown>> {
    const parsed = parseRequest(request)
    if (!parsed.ok) return failure('INVALID_INPUT', parsed.message)
    const { request: call } = parsed
    const definition = this.#definitions.get(call.cap)

    const started = this.#now()
    let errorCode: ToolError['code'] | undefined
    const reject = (code: ToolError['code'], message: string): ToolResult<never> => {
      errorCode = code
      return failure(code, message)
    }
    const audit = (ok: boolean): void => {
      if (!definition) {
        this.#audit?.({
          pluginId: context.pluginId,
          cap: call.cap,
          target: call.target,
          requestId: call.id,
          permission: 'unknown',
          ok,
          durationMs: this.#now() - started,
          errorCode,
        })
        return
      }
      this.#audit?.({
        pluginId: context.pluginId,
        cap: call.cap,
        target: call.target,
        requestId: call.id,
        permission: definition.permission,
        ok,
        durationMs: this.#now() - started,
        errorCode,
      })
    }

    // 未知能力按拒绝处理，不泄露能力表结构；越权同样记审计。
    if (!definition) {
      const result = reject('PERMISSION_DENIED', `能力不可用：${call.cap}`)
      audit(false)
      return result
    }

    const resourceId = definition.resourceId ?? definition.cap
    if (!this.#isEnabled(context.pluginId, resourceId)) {
      const result = reject('PERMISSION_DENIED', `插件或资源未启用：${resourceId}`)
      audit(false)
      return result
    }
    if (!this.#checkPermission(context.pluginId, definition.permission)) {
      const result = reject('PERMISSION_DENIED', `缺少权限：${definition.permission}`)
      audit(false)
      return result
    }
    if (this.#verifyContext) {
      const verdict = this.#verifyContext({ ...context, target: call.target, requestId: call.id })
      if (verdict !== true) {
        const result = reject(
          'PERMISSION_DENIED',
          typeof verdict === 'string' ? verdict : '运行上下文无效',
        )
        audit(false)
        return result
      }
    }

    const scopeInput: CapabilityScopeInput = {
      target: call.target,
      payload: call.payload,
      context: { ...context, target: call.target, requestId: call.id },
    }
    if (definition.scope) {
      const scope = definition.scope(scopeInput)
      if (scope !== true) {
        const result = reject(
          'PERMISSION_DENIED',
          typeof scope === 'string' ? scope : '调用超出作用域',
        )
        audit(false)
        return result
      }
    }

    if (definition.inputSchema !== undefined) {
      const invalid = validateSchema(definition.inputSchema, call.payload)
      if (invalid) {
        const result = reject('INVALID_INPUT', `参数不合法：${invalid}`)
        audit(false)
        return result
      }
    }

    const rate = definition.rate ?? this.#defaultRate
    if (!this.#takeSlot(`${context.pluginId}\u0000${call.cap}`, rate)) {
      const result = reject('RATE_LIMITED', `调用过于频繁：${call.cap}`)
      audit(false)
      return result
    }

    if (context.signal.aborted) {
      const result = reject('CANCELLED', '调用已取消')
      audit(false)
      return result
    }

    const controller = new AbortController()
    const forwardAbort = (): void => controller.abort(context.signal.reason)
    context.signal.addEventListener('abort', forwardAbort, { once: true })
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, rejectTimeout) => {
      timer = setTimeout(() => {
        timedOut = true
        controller.abort(new Error('timeout'))
        rejectTimeout(new Error('timeout'))
      }, definition.timeoutMs ?? this.#defaultTimeoutMs)
    })

    try {
      const result = await Promise.race([
        definition.execute(call.payload, {
          pluginId: context.pluginId,
          bookId: context.bookId,
          target: call.target,
          requestId: call.id,
          signal: controller.signal,
        }),
        timeout,
      ])
      if (typeof result?.ok !== 'boolean') {
        const rejected = reject('INTERNAL', '能力返回值不符合契约')
        audit(false)
        return rejected
      }
      if (!result.ok) {
        errorCode = result.error?.code ?? 'INTERNAL'
        audit(false)
        return result
      }
      audit(true)
      return result
    } catch (error) {
      const code: ToolError['code'] = timedOut
        ? 'TIMEOUT'
        : context.signal.aborted
          ? 'CANCELLED'
          : 'INTERNAL'
      const rejected = reject(code, error instanceof Error ? error.message : '能力执行失败')
      audit(false)
      return rejected
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      context.signal.removeEventListener('abort', forwardAbort)
    }
  }

  #takeSlot(key: string, rate: CapabilityRateLimit): boolean {
    const now = this.#now()
    const windowStart = now - rate.windowMs
    const hits = (this.#hits.get(key) ?? []).filter((at) => at > windowStart)
    if (hits.length >= rate.limit) {
      this.#hits.set(key, hits)
      return false
    }
    hits.push(now)
    this.#hits.set(key, hits)
    return true
  }
}

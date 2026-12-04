import type { ApprovalOutcome, ToolDefinition, ToolError, ToolResult } from '@glossa/plugin-api'
import type { Disposable } from './index.ts'
import { assertSupportedSchema, validateSchema } from './schema.ts'

export interface ApprovalRequest {
  pluginId: string
  toolId: string
  permission: string
  input: unknown
}

export interface AuditRecord {
  pluginId: string
  resourceId?: string
  toolId: string
  permission: string
  /** 输入摘要；正文不落审计。 */
  inputHash: string
  approval: ApprovalOutcome
  ok: boolean
  durationMs: number
  errorCode?: ToolError['code']
}

export interface ToolPipelineOptions {
  /** 缺省拒绝：未配置权限检查时任何调用都失败。 */
  checkPermission?: (pluginId: string, permission: string) => boolean
  /** 缺省 unavailable：需要审批时直接按拒绝处理。 */
  approve?: (request: ApprovalRequest) => Promise<ApprovalOutcome>
  audit?: (record: AuditRecord) => void
  now?: () => number
}

export interface ToolExecutionContext {
  pluginId: string
  bookId: string | null
  signal: AbortSignal
}

const failure = (code: ToolError['code'], message: string): ToolResult => ({
  ok: false,
  error: { code, message, retryable: false },
})

const stableStringify = (value: unknown, seen = new WeakSet<object>()): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (seen.has(value)) return '"[circular]"'
  seen.add(value)
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item, seen)).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item, seen)}`)
    .join(',')}}`
}

/** 输入只留摘要；优先 SHA-256，缺少 WebCrypto 时退化为 FNV-1a。 */
const hashInput = async (input: unknown): Promise<string> => {
  const text = stableStringify(input)
  const subtle = globalThis.crypto?.subtle
  if (subtle) {
    try {
      const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text))
      return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
        '',
      )
    } catch {
      // WebCrypto 不可用时退化为非加密摘要，审计可用性优先。
    }
  }
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `fnv1a:${hash.toString(16).padStart(8, '0')}`
}

const normalizeOutcome = (outcome: unknown): ApprovalOutcome => {
  switch (outcome) {
    case 'allowed-once':
    case 'rejected':
    case 'cancelled':
    case 'unavailable':
      return outcome
    default:
      return 'rejected'
  }
}

/**
 * 工具执行管线：权限 → 审批 → 执行 → 结果 → 审计。
 * 任一阶段失败即终止，后续阶段不执行。
 */
export class ToolPipeline {
  readonly #tools = new Map<string, ToolDefinition>()
  readonly #checkPermission: NonNullable<ToolPipelineOptions['checkPermission']>
  readonly #approve: ToolPipelineOptions['approve']
  readonly #audit: ToolPipelineOptions['audit']
  readonly #now: () => number

  constructor(options: ToolPipelineOptions = {}) {
    this.#checkPermission = options.checkPermission ?? (() => false)
    this.#approve = options.approve
    this.#audit = options.audit
    this.#now = options.now ?? (() => Date.now())
  }

  register(tool: ToolDefinition): Disposable {
    if (this.#tools.has(tool.id)) {
      throw new Error(`tool ${tool.id} is already registered`)
    }
    for (const [name, schema] of [
      ['inputSchema', tool.inputSchema],
      ['outputSchema', tool.outputSchema],
    ] as const) {
      if (schema === undefined) continue
      try {
        assertSupportedSchema(schema)
      } catch (error) {
        throw new Error(
          `tool ${tool.id} has an unsupported ${name}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }
    this.#tools.set(tool.id, tool)
    let disposed = false
    return {
      dispose: () => {
        if (disposed) return
        disposed = true
        if (this.#tools.get(tool.id) === tool) this.#tools.delete(tool.id)
      },
    }
  }

  get(id: string): ToolDefinition | undefined {
    return this.#tools.get(id)
  }

  list(): ToolDefinition[] {
    return [...this.#tools.values()]
  }

  async execute(
    toolId: string,
    input: unknown,
    context: ToolExecutionContext,
  ): Promise<ToolResult> {
    const started = this.#now()
    const tool = this.#tools.get(toolId)
    if (!tool) return failure('NOT_FOUND', `工具不存在：${toolId}`)

    let approval: ApprovalOutcome = 'unavailable'
    const inputHash = await hashInput(input)
    const record = (ok: boolean, errorCode?: ToolError['code']): void => {
      this.#audit?.({
        pluginId: context.pluginId,
        resourceId: tool.resourceId,
        toolId,
        permission: tool.permission,
        inputHash,
        approval,
        ok,
        durationMs: this.#now() - started,
        errorCode,
      })
    }

    if (context.signal.aborted) {
      record(false, 'CANCELLED')
      return failure('CANCELLED', '调用已取消')
    }

    if (!this.#checkPermission(context.pluginId, tool.permission)) {
      record(false, 'PERMISSION_DENIED')
      return failure('PERMISSION_DENIED', `缺少权限：${tool.permission}`)
    }

    const invalid = validateSchema(tool.inputSchema, input)
    if (invalid) {
      record(false, 'INVALID_INPUT')
      return failure('INVALID_INPUT', `参数不合法：${invalid}`)
    }

    if (tool.sideEffects !== 'none' || tool.confirmation === 'always') {
      if (!this.#approve) {
        record(false, 'APPROVAL_REJECTED')
        return failure('APPROVAL_REJECTED', '需要审批，但当前没有可用的审批入口')
      }
      approval = normalizeOutcome(
        await this.#approve({
          pluginId: context.pluginId,
          toolId,
          permission: tool.permission,
          input,
        }),
      )
      if (approval !== 'allowed-once') {
        record(false, 'APPROVAL_REJECTED')
        return failure('APPROVAL_REJECTED', `审批未通过：${approval}`)
      }
    }

    let timedOut = false
    const controller = new AbortController()
    let settled = false
    let settleDeadline: ((result: ToolResult) => void) | null = null
    const deadline = new Promise<ToolResult>((resolve) => {
      settleDeadline = resolve
    })
    const finish = (result: ToolResult): ToolResult => {
      if (settled) return result
      settled = true
      clearTimeout(timer)
      context.signal.removeEventListener('abort', onCancel)
      record(result.ok, result.error?.code)
      return result
    }
    const onCancel = (): void => {
      controller.abort(context.signal.reason)
      settleDeadline?.(failure('CANCELLED', '调用已取消'))
    }
    const timer = setTimeout(
      () => {
        timedOut = true
        controller.abort(new Error('timeout'))
        settleDeadline?.(failure('TIMEOUT', '工具执行超时'))
      },
      Math.max(1, tool.timeoutMs),
    )
    if (context.signal.aborted) {
      controller.abort(context.signal.reason)
      return finish(failure('CANCELLED', '调用已取消'))
    }
    context.signal.addEventListener('abort', onCancel, { once: true })

    const execution = (async (): Promise<ToolResult> => {
      try {
        const result = await tool.execute(input, {
          pluginId: context.pluginId,
          bookId: context.bookId,
          signal: controller.signal,
        })
        if (typeof result?.ok !== 'boolean') {
          return failure('INTERNAL', '工具返回值不符合契约')
        }
        if (result.ok && tool.outputSchema !== undefined) {
          const invalidOutput = validateSchema(tool.outputSchema, result.data)
          if (invalidOutput) {
            return failure('INTERNAL', `输出不符合契约：${invalidOutput}`)
          }
        }
        return result
      } catch (error) {
        const code: ToolError['code'] = timedOut
          ? 'TIMEOUT'
          : controller.signal.aborted
            ? 'CANCELLED'
            : 'INTERNAL'
        return failure(code, error instanceof Error ? error.message : '工具执行失败')
      }
    })()

    return Promise.race([execution.then(finish), deadline.then(finish)])
  }
}

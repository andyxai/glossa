import type { PluginManifest } from './manifest.ts'

/** 审批结果是闭合枚举；未知值一律按拒绝处理。 */
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

export type ToolSideEffect = 'none' | 'write' | 'external'

export interface ToolError {
  code:
    | 'PERMISSION_DENIED'
    | 'APPROVAL_REJECTED'
    | 'INVALID_INPUT'
    | 'NOT_READY'
    | 'NOT_FOUND'
    | 'CONFLICT'
    | 'TIMEOUT'
    | 'CANCELLED'
    | 'RATE_LIMITED'
    | 'CONTEXT_EXPIRED'
    | 'INSTANCE_REPLACED'
    | 'INTERNAL'
  message: string
  retryable: boolean
}

export interface SourceRef {
  cfi?: string
  nodeId?: string
  bookId?: string
}

export type ToolResult<T = unknown> =
  | { ok: true; data?: T; sources?: SourceRef[]; error?: never }
  | { ok: false; error: ToolError; data?: never; sources?: SourceRef[] }

/** 工具契约；执行必须经内核管线，插件不能直接写库。 */
export interface ToolDefinition<TInput = unknown, TOutput = unknown> {
  /** 必须带插件命名空间，如 `quiz.create`。 */
  id: string
  version: string
  description: string
  inputSchema: Record<string, unknown>
  outputSchema?: Record<string, unknown>
  permission: string
  sideEffects: ToolSideEffect
  confirmation: 'never' | 'on-write' | 'always'
  timeoutMs: number
  idempotent: boolean
  /** 所属资源 id；与 manifest.resources 对齐，写入审计用于追溯启停单位。 */
  resourceId?: string
  execute(input: TInput, ctx: ToolExecutionContext): Promise<ToolResult<TOutput>>
}

export interface ToolExecutionContext {
  readonly pluginId: string
  readonly bookId: string | null
  readonly signal: AbortSignal
}

export type ValidationResult =
  { ok: true; manifest: PluginManifest } | { ok: false; errors: string[] }

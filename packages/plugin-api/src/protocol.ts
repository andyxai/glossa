import type { ResolvedPluginMessage } from './localization.ts'

/** frame 消息协议 `glossa.frame/v1` 的公共类型与边界值；宿主与插件共用同一份。 */
export const FRAME_PROTOCOL_VERSION = 1

export const FRAME_CHANNEL = 'glossa.frame/v1'

export const FRAME_DEFAULT_TIMEOUT_MS = 30_000
export const FRAME_HANDSHAKE_TIMEOUT_MS = 8_000
export const FRAME_MAX_INFLIGHT = 16
export const FRAME_MAX_INVALID = 5
export const FRAME_REQUEST_ID_MAX = 128

/** 生成式能力自身耗时远超默认值，协议层单独放宽。 */
export const FRAME_AI_TIMEOUT_MS = 180_000

export const FRAME_FEATURE_I18N = 'i18n.v1'
export const FRAME_LOCALE_CHANGED = 'locale.changed'

export interface FrameLocalization {
  locale: string
  formattingLocale: string
  dir: 'ltr' | 'rtl'
  messages: Record<string, ResolvedPluginMessage>
}

export const isFrameLocalization = (value: unknown): value is FrameLocalization => {
  if (
    !isRecord(value) ||
    !isRecord(value.messages) ||
    (value.dir !== 'ltr' && value.dir !== 'rtl')
  ) {
    return false
  }
  return [value.locale, value.formattingLocale].every((tag) => {
    if (typeof tag !== 'string') return false
    try {
      return Intl.getCanonicalLocales(tag).length === 1
    } catch {
      return false
    }
  })
}

export const FRAME_FEATURE_CHUNK = 'chunk'
export const FRAME_CHUNK_TYPE = 'frame.chunk'

/** 慢能力的宿主侧计时表；未登记的能力取默认值。 */
const SLOW_CAPABILITY_TIMEOUT_MS: Record<string, number> = {
  'ai.generate': FRAME_AI_TIMEOUT_MS,
}

/** 一次请求的宿主/客户端计时；客户端可用同一函数决定本地超时。 */
export const frameRequestTimeoutMs = (method: string, params?: Record<string, unknown>): number => {
  if (method !== 'capability.call') return FRAME_DEFAULT_TIMEOUT_MS
  const cap = typeof params?.cap === 'string' ? params.cap : ''
  return Math.max(FRAME_DEFAULT_TIMEOUT_MS, SLOW_CAPABILITY_TIMEOUT_MS[cap] ?? 0)
}

export const FRAME_ERROR_CODES = [
  'PERMISSION_DENIED',
  'APPROVAL_REJECTED',
  'INVALID_INPUT',
  'NOT_READY',
  'NOT_FOUND',
  'CONFLICT',
  'TIMEOUT',
  'CANCELLED',
  'RATE_LIMITED',
  'CONTEXT_EXPIRED',
  'INSTANCE_REPLACED',
  'INTERNAL',
] as const

export type FrameErrorCode = (typeof FRAME_ERROR_CODES)[number]

export const isFrameErrorCode = (value: unknown): value is FrameErrorCode =>
  typeof value === 'string' && (FRAME_ERROR_CODES as readonly string[]).includes(value)

export interface FrameError {
  code: FrameErrorCode
  message: string
}

/** frame 主题字号七档，与宿主 `--text-*` token 一一对应。 */
export const FRAME_TEXT_SIZE_KEYS = ['xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl'] as const

export type FrameTextSizeKey = (typeof FRAME_TEXT_SIZE_KEYS)[number]

/** 每档是像素值字符串（如 `"14px"`），可直接写进 CSS `font-size`。 */
export type FrameTextSizes = Record<FrameTextSizeKey, string>

/** 标准间距档（px），frame 内按序映射为 `--space-1` … `--space-7`。 */
export const FRAME_SPACING_SCALE = [4, 8, 12, 16, 24, 32, 48] as const

export interface FrameTheme {
  surface: string
  surface2: string
  ink: string
  inkMuted: string
  inkFaint: string
  accent: string
  line: string
  /**
   * 以下为追加的宿主 token 通道（字体/字号/间距）。旧宿主握手可能缺省，
   * 消费方需自带兜底默认；当前宿主在 `init` 与 `theme.changed` 时必填。
   * 旧 frame 插件只读上方颜色字段，不受影响。
   */
  fontSans?: string
  fontSerif?: string
  fontMono?: string
  textSizes?: FrameTextSizes
  spacing?: number[]
}

/** 宿主签发的最小上下文视图；`contextId` 只对本次握手有效。 */
export interface FrameContextView {
  contextId: string
  scopeKind: 'book' | 'library' | 'global' | 'project'
  capabilities: string[]
  expiresAt: number
}

export interface FrameProviderRef {
  slot: string
  id: string
}

export interface FrameReadyMessage {
  channel: typeof FRAME_CHANNEL
  type: 'ready'
  features?: string[]
}

export interface FrameInitMessage {
  channel: typeof FRAME_CHANNEL
  type: 'init'
  nonce: string
  pluginId: string
  locale: string
  dir: 'ltr' | 'rtl'
  localization?: FrameLocalization
  theme: FrameTheme
  context: FrameContextView
  capabilities: string[]
  tools: string[]
  providers: FrameProviderRef[]
  features: string[]
}

export interface FrameRequestMessage {
  channel: typeof FRAME_CHANNEL
  type: 'request'
  nonce: string
  id: string
  method: string
  params?: Record<string, unknown>
}

export interface FrameResponseOkMessage {
  channel: typeof FRAME_CHANNEL
  type: 'response'
  nonce: string | null
  id: string
  ok: true
  result?: unknown
}

export interface FrameResponseErrorMessage {
  channel: typeof FRAME_CHANNEL
  type: 'response'
  nonce: string | null
  id: string
  ok: false
  error: FrameError
}

export type FrameResponseMessage = FrameResponseOkMessage | FrameResponseErrorMessage

export interface FrameEventMessage {
  channel: typeof FRAME_CHANNEL
  type: 'event'
  event: string
  nonce: string
  payload: unknown
  bookId?: string
  at?: number
}

export interface FrameToolCallMessage {
  channel: typeof FRAME_CHANNEL
  type: 'tool.call'
  nonce: string
  id: string
  tool: string
  input: unknown
}

export interface FrameProviderCallMessage {
  channel: typeof FRAME_CHANNEL
  type: 'provider.call'
  nonce: string
  id: string
  slot: string
  provider: string
  method: string
  input: unknown
}

export interface FrameChunkMessage {
  channel: typeof FRAME_CHANNEL
  type: typeof FRAME_CHUNK_TYPE
  transferId: string
  index: number
  total: number
  data: string
}

export type FrameInboundMessage =
  | FrameInitMessage
  | FrameResponseMessage
  | FrameEventMessage
  | FrameToolCallMessage
  | FrameProviderCallMessage
  | FrameChunkMessage

export type FrameOutboundMessage = FrameReadyMessage | FrameRequestMessage

export type FrameMessage = FrameInboundMessage | FrameOutboundMessage

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 轻量信封校验：只认 channel 与 type，字段完整性由各方向的处理方再核。 */
export const isFrameMessage = (value: unknown): value is FrameMessage => {
  if (!isRecord(value)) return false
  if (value.channel !== FRAME_CHANNEL) return false
  return (
    value.type === 'ready' ||
    value.type === 'init' ||
    value.type === 'request' ||
    value.type === 'response' ||
    value.type === 'event' ||
    value.type === 'tool.call' ||
    value.type === 'provider.call' ||
    value.type === FRAME_CHUNK_TYPE
  )
}

/** 握手声明的能力集合；老插件缺字段或类型不对时按不支持处理。 */
export const parseFrameFeatures = (value: unknown): string[] => {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) seen.add(item.trim())
  }
  return [...seen]
}

export const supportsFrameChunk = (features: unknown): boolean =>
  parseFrameFeatures(features).includes(FRAME_FEATURE_CHUNK)

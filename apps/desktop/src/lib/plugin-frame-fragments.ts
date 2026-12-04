/**
 * 帧消息分片：把超过槽位上限的单条消息切成 `frame.chunk` 传输，
 * 接收端按 transferId 重组回原 JSON 再按原类型分派。
 *
 * 这里只做纯逻辑（分片、乱序/重复/超时/超量判定），不碰 iframe、
 * 不读时钟以外的全局状态；宿主在 `plugin-frame.ts` 里负责收发、
 * 协议错误计数与清理调度。
 */

/** 单个分片片段的目标长度（字符）。与序列化长度口径一致。 */
export const FRAME_CHUNK_CHARS = 60 * 1024

/** 一个传输重组后的总长度上限，防止对端用大量分片撑爆内存。 */
export const MAX_FRAME_CHUNK_CHARS = 8 * 1024 * 1024

/** 缺片超时：超过这个时间没有新分片就丢弃整个传输。 */
export const FRAME_CHUNK_TIMEOUT_MS = 10_000

/** 同时未完成的传输数上限。 */
export const MAX_FRAME_TRANSFERS = 8

/** 单条传输的分片数上限，兜住「大量空分片」这类畸形输入。 */
export const MAX_FRAME_CHUNKS = 4096

/** 握手里声明的能力名；只有对端声明才启用分片。 */
export const FRAME_CHUNK_FEATURE = 'chunk'

/** 分片信封的内部类型；重组后按原消息的 type 分派。 */
export const FRAME_CHUNK_TYPE = 'frame.chunk'

const MAX_TRANSFER_ID_CHARS = 128

export interface FrameChunkFrame {
  type: typeof FRAME_CHUNK_TYPE
  transferId: string
  index: number
  total: number
  chunk: string
}

/** 把序列化后的消息切成顺序分片；空串也会得到一个分片。 */
export const chunkMessage = (
  serialized: string,
  transferId: string,
  chunkChars: number = FRAME_CHUNK_CHARS,
): FrameChunkFrame[] => {
  if (!Number.isInteger(chunkChars) || chunkChars <= 0) {
    throw new Error('分片长度必须是正整数')
  }
  const total = Math.max(1, Math.ceil(serialized.length / chunkChars))
  const frames: FrameChunkFrame[] = []
  for (let index = 0; index < total; index += 1) {
    frames.push({
      type: FRAME_CHUNK_TYPE,
      transferId,
      index,
      total,
      chunk: serialized.slice(index * chunkChars, (index + 1) * chunkChars),
    })
  }
  return frames
}

/** 只保留字符串能力名，去重且保持声明顺序。 */
export const parseFrameFeatures = (value: unknown): string[] => {
  if (!Array.isArray(value)) return []
  const features: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0) continue
    if (!features.includes(item)) features.push(item)
  }
  return features
}

/** 对端是否声明了分片能力；老插件没有 `features`，按不支持处理。 */
export const supportsFrameChunk = (features: unknown): boolean =>
  parseFrameFeatures(features).includes(FRAME_CHUNK_FEATURE)

/**
 * 发送策略：只有对端声明 chunk、序列化长度超过当前槽位上限，
 * 且不超过重组总上限时才分片。超过总上限时分片没有意义，
 * 保持原样交给接收端按原上限拒绝。
 */
export const shouldChunkMessage = (
  serialized: string,
  limit: number,
  peerFeatures: unknown,
  maxChars: number = MAX_FRAME_CHUNK_CHARS,
): boolean =>
  supportsFrameChunk(peerFeatures) && serialized.length > limit && serialized.length <= maxChars

export type FrameFragmentError = 'malformed' | 'conflict' | 'too-large' | 'overflow'

export type FrameReassembleOutcome =
  | { status: 'pending' }
  | { status: 'duplicate' }
  | { status: 'complete'; transferId: string; payload: string }
  | { status: 'error'; reason: FrameFragmentError; message: string }

export interface FrameReassemblerOptions {
  timeoutMs?: number
  maxChars?: number
  maxPending?: number
  /** 测试注入时钟。 */
  now?: () => number
}

export interface FrameReassembler {
  /** 接收一个分片；完整时返回拼好的 JSON 文本。 */
  accept(frame: unknown): FrameReassembleOutcome
  /** 丢弃超时未完成的传输，返回被清理的 transferId。 */
  sweep(): string[]
  /** 当前未完成的传输数。 */
  pending(): number
  /** 清空指定传输或全部传输。 */
  clear(transferId?: string): void
  /** 丢弃全部未完成传输；宿主销毁与测试复位用。 */
  reset(): void
}

interface PartialTransfer {
  total: number
  chunks: Map<number, string>
  chars: number
  updatedAt: number
}

const readChunkFrame = (frame: unknown, maxChars: number): FrameChunkFrame | string => {
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
    return '分片消息不是对象'
  }
  const value = frame as Record<string, unknown>
  if (value.type !== FRAME_CHUNK_TYPE) return '分片消息类型错误'
  const transferId = value.transferId
  if (
    typeof transferId !== 'string' ||
    transferId.length === 0 ||
    transferId.length > MAX_TRANSFER_ID_CHARS
  ) {
    return '分片 transferId 非法'
  }
  const index = value.index
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
    return '分片 index 非法'
  }
  const total = value.total
  if (typeof total !== 'number' || !Number.isInteger(total) || total < 1) {
    return '分片 total 非法'
  }
  if (index >= total) return '分片 index 超出 total'
  if (total > MAX_FRAME_CHUNKS) return '分片 total 超过上限'
  const chunk = value.chunk
  if (typeof chunk !== 'string') return '分片 chunk 非法'
  if (chunk.length > maxChars) return '单个分片超过重组总上限'
  return { type: FRAME_CHUNK_TYPE, transferId, index, total, chunk }
}

/**
 * 重组器：transferId → { total, chunks, chars, updatedAt }。
 * 乱序可直接接收；重复片同内容忽略、不同内容按协议错误丢弃整条传输。
 */
export const createFrameReassembler = (options: FrameReassemblerOptions = {}): FrameReassembler => {
  const timeoutMs = options.timeoutMs ?? FRAME_CHUNK_TIMEOUT_MS
  const maxChars = options.maxChars ?? MAX_FRAME_CHUNK_CHARS
  const maxPending = options.maxPending ?? MAX_FRAME_TRANSFERS
  const now = options.now ?? (() => Date.now())
  const transfers = new Map<string, PartialTransfer>()

  const failure = (reason: FrameFragmentError, message: string): FrameReassembleOutcome => ({
    status: 'error',
    reason,
    message,
  })

  const accept = (frame: unknown): FrameReassembleOutcome => {
    const parsed = readChunkFrame(frame, maxChars)
    if (typeof parsed === 'string') return failure('malformed', parsed)
    const { transferId, index, total, chunk } = parsed

    let entry = transfers.get(transferId)
    if (!entry) {
      if (transfers.size >= maxPending) {
        return failure('overflow', `未完成的分片传输超过 ${maxPending} 条`)
      }
      entry = { total, chunks: new Map(), chars: 0, updatedAt: now() }
      transfers.set(transferId, entry)
    } else if (entry.total !== total) {
      transfers.delete(transferId)
      return failure('conflict', '同一传输的分片总数不一致')
    }
    entry.updatedAt = now()

    const existing = entry.chunks.get(index)
    if (existing !== undefined) {
      if (existing === chunk) return { status: 'duplicate' }
      transfers.delete(transferId)
      return failure('conflict', '同一分片序号的内容不一致')
    }

    entry.chunks.set(index, chunk)
    entry.chars += chunk.length
    if (entry.chars > maxChars) {
      transfers.delete(transferId)
      return failure('too-large', `分片重组超过 ${maxChars} 字符上限`)
    }
    if (entry.chunks.size < entry.total) return { status: 'pending' }

    const parts: string[] = []
    for (let cursor = 0; cursor < entry.total; cursor += 1) {
      const part = entry.chunks.get(cursor)
      // 只有收齐全部分片才会走到这里；缺片保持 pending。
      if (part === undefined) return { status: 'pending' }
      parts.push(part)
    }
    transfers.delete(transferId)
    return { status: 'complete', transferId, payload: parts.join('') }
  }

  const sweep = (): string[] => {
    const at = now()
    const expired: string[] = []
    for (const [transferId, entry] of transfers) {
      if (at - entry.updatedAt < timeoutMs) continue
      transfers.delete(transferId)
      expired.push(transferId)
    }
    return expired
  }

  const clear = (transferId?: string): void => {
    if (transferId === undefined) {
      transfers.clear()
      return
    }
    transfers.delete(transferId)
  }

  return {
    accept,
    sweep,
    pending: () => transfers.size,
    clear,
    reset: () => transfers.clear(),
  }
}

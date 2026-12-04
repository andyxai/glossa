/** 四期 S2-1：导出目标契约的纯逻辑部分（无 Tauri 依赖，便于单测）。 */

/** 二进制导出的硬上限；Rust 侧有同一常量，超限两侧都会拒绝。 */
export const MAX_EXPORT_BYTES = 64 * 1024 * 1024

export interface ExportStats {
  books: number
  annotations: number
  withNotes: number
  /** 毫秒时间戳；null 表示不限。 */
  from: number | null
  to: number | null
}

export interface ExportTarget {
  id: string
  label: string
  extension: string
  /** 为 true 时必须提供 renderBinary；旧的纯文本 target 不需要改。 */
  binary?: boolean
  /** 生成导出内容；bookId 为 null 表示整个书库。 */
  render(bookId: string | null): Promise<string>
  /** 文本导出同时返回精确条数与跳过行数（Readwise 等），避免解析 CSV 统计。 */
  renderWithCount?(bookId: string | null): Promise<TextExport>
  /** 生成二进制内容（Obsidian zip 等）；仅 binary target 需要。 */
  renderBinary?(bookId: string | null): Promise<Uint8Array | BinaryExport>
  /** 导出前统计，用于确认对话框；可选。 */
  stats?(bookId: string | null): Promise<ExportStats>
  /** 从生成的内容推断条目数；二进制 target 收到 Uint8Array。 */
  count?(content: string | Uint8Array): number
}

/** 二进制内容可附带条目数，避免前端再解压 zip 统计。 */
export interface BinaryExport {
  bytes: Uint8Array
  count?: number
}

/** 文本内容可附带精确条数与因缺少书名跳过的行数。 */
export interface TextExport {
  content: string
  count: number
  skipped?: number
}

export type ExportPayload =
  | { kind: 'text'; content: string; count?: number; skipped?: number }
  | { kind: 'binary'; content: Uint8Array; count?: number }

export const isBinaryTarget = (
  target: ExportTarget,
): target is ExportTarget & {
  binary: true
  renderBinary: NonNullable<ExportTarget['renderBinary']>
} => target.binary === true

/** 部分平台/超大数组下 `String.fromCharCode(...bytes)` 会爆栈，只按 32 KiB 分块。 */
const BASE64_CHUNK = 0x8000

export const encodeBase64 = (bytes: Uint8Array): string => {
  let binary = ''
  for (let index = 0; index < bytes.length; index += BASE64_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(index, index + BASE64_CHUNK))
  }
  return btoa(binary)
}

/** Rust 侧返回 base64（Anki 之外的内置格式），这里解回字节。 */
export const decodeBase64 = (value: string): Uint8Array => {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

export const assertBinarySize = (bytes: Uint8Array, limit = MAX_EXPORT_BYTES): void => {
  if (bytes.byteLength > limit) {
    throw new Error(`导出文件超过 ${Math.floor(limit / 1024 / 1024)} MiB 上限`)
  }
}

/**
 * 按目标类型生成内容。文本 target 的旧路径保持不变；
 * binary target 缺少 renderBinary 时明确报错，而不是退化成文本。
 */
export const renderExportPayload = async (
  target: ExportTarget,
  bookId: string | null,
): Promise<ExportPayload> => {
  if (!isBinaryTarget(target)) {
    if (target.renderWithCount) {
      const rendered = await target.renderWithCount(bookId)
      return {
        kind: 'text',
        content: rendered.content,
        count: rendered.count,
        skipped: rendered.skipped,
      }
    }
    return { kind: 'text', content: await target.render(bookId) }
  }
  const rendered = await target.renderBinary(bookId)
  const content = rendered instanceof Uint8Array ? rendered : rendered?.bytes
  if (!(content instanceof Uint8Array)) {
    throw new Error('二进制导出目标没有返回 Uint8Array')
  }
  assertBinarySize(content)
  const count = rendered instanceof Uint8Array ? undefined : rendered.count
  return count === undefined ? { kind: 'binary', content } : { kind: 'binary', content, count }
}

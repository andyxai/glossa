import {
  assertBinarySize,
  decodeBase64,
  MAX_EXPORT_BYTES,
  type ExportTarget,
} from '@glossa/plugins-system'
import type { ProviderAdapter } from './plugin-provider-adapters.ts'

/**
 * 跨帧导出目标：插件只拿到 `bookId`，标注数据经 `annotations.list`
 * 能力自行读取。导入与写盘仍由宿主完成，插件不接触文件系统。
 */

const EXPORT_TIMEOUT_MS = 120_000
/** 文本与二进制共用同一上限；文本按 UTF-8 字节数算，避免多字节文本绕过上限。 */
const encoder = new TextEncoder()
const MAX_TEXT_BYTES = MAX_EXPORT_BYTES

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const countOf = (value: unknown): number | undefined =>
  Number.isInteger(value) && (value as number) >= 0 ? (value as number) : undefined

const normalizeText = (raw: unknown): { content: string; count?: number; skipped?: number } => {
  const record = asRecord(raw)
  if (typeof record.content !== 'string') {
    throw new Error('导出插件没有返回文本内容')
  }
  if (encoder.encode(record.content).byteLength > MAX_TEXT_BYTES) {
    throw new Error(`插件导出的文本超过 ${Math.floor(MAX_TEXT_BYTES / 1024 / 1024)} MiB 上限`)
  }
  return {
    content: record.content,
    count: countOf(record.count),
    skipped: countOf(record.skipped),
  }
}

const normalizeBinary = (raw: unknown): { bytes: Uint8Array; count?: number } => {
  const record = asRecord(raw)
  if (typeof record.base64 !== 'string' || record.base64.length === 0) {
    throw new Error('导出插件没有返回 base64 内容')
  }
  let bytes: Uint8Array
  try {
    bytes = decodeBase64(record.base64)
  } catch {
    throw new Error('导出插件返回的 base64 内容无法解码')
  }
  assertBinarySize(bytes)
  return { bytes, count: countOf(record.count) }
}

export const exportAdapter: ProviderAdapter = {
  slot: 'export.target',
  methods: ['render'],
  create(context) {
    const { exportTarget, providerId, call } = context
    const label = () => context.exportLabel ?? exportTarget?.label ?? context.pluginName
    const extension = exportTarget?.extension ?? 'txt'
    const binary = exportTarget?.binary === true
    const render = (bookId: string | null) =>
      call({ method: 'render', input: { bookId }, timeoutMs: EXPORT_TIMEOUT_MS })

    if (binary) {
      const target: ExportTarget = {
        id: providerId,
        get label() {
          return label()
        },
        extension,
        binary: true,
        render: async () => '',
        renderBinary: async (bookId) => normalizeBinary(await render(bookId)),
      }
      return target
    }

    const target: ExportTarget = {
      id: providerId,
      get label() {
        return label()
      },
      extension,
      render: async (bookId) => normalizeText(await render(bookId)).content,
      renderWithCount: async (bookId) => {
        const result = normalizeText(await render(bookId))
        return { content: result.content, count: result.count ?? 0, skipped: result.skipped }
      },
    }
    return target
  },
}

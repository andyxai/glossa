import chardet from 'chardet'

export type TxtEncoding = 'auto' | 'utf-8' | 'utf-16le' | 'utf-16be' | 'gb18030' | 'big5'

export const TXT_ENCODING_LABELS: Record<TxtEncoding, string> = {
  auto: '自动检测',
  'utf-8': 'UTF-8',
  'utf-16le': 'UTF-16 LE',
  'utf-16be': 'UTF-16 BE',
  gb18030: 'GB18030 / GBK',
  big5: 'Big5',
}

const UTF16_ERROR = '当前系统不支持 UTF-16 解码，请转存为 UTF-8 后重试'
const LEGACY_ERROR = '当前系统不支持 GB18030/Big5 解码，请转存为 UTF-8 后重试'
/** 编码判定只读头部，避免对整个文件做统计。 */
const DETECT_BYTES = 64 * 1024

const tryCreateDecoder = (label: string): TextDecoder | null => {
  try {
    return new TextDecoder(label)
  } catch {
    // 运行时不支持该编码（RangeError）
    return null
  }
}

const decodeWith = (label: string, bytes: Uint8Array): string | null => {
  const decoder = tryCreateDecoder(label)
  if (!decoder) return null
  try {
    return decoder.decode(bytes)
  } catch {
    return null
  }
}

const decodeRequired = (label: string, bytes: Uint8Array, message: string): string => {
  const text = decodeWith(label, bytes)
  if (text === null) throw new Error(message)
  return text
}

const decodeUtf8Strict = (bytes: Uint8Array): string | null => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

/** CJK 字符数减去替换字符惩罚，用于在 GB18030 / Big5 之间择优。 */
const scoreLegacy = (text: string): number => {
  let score = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0x4e00 && code <= 0x9fff) score += 1
    else if (code === 0xfffd) score -= 20
  }
  return score
}

const heuristicLegacy = (bytes: Uint8Array): Exclude<TxtEncoding, 'auto'> => {
  const gb = decodeWith('gb18030', bytes)
  const big5 = decodeWith('big5', bytes)
  if (gb !== null && big5 !== null) {
    return scoreLegacy(big5) > scoreLegacy(gb) ? 'big5' : 'gb18030'
  }
  return big5 !== null && gb === null ? 'big5' : 'gb18030'
}

const normalizeDetected = (label: string | null): Exclude<TxtEncoding, 'auto'> | null => {
  if (!label) return null
  switch (label.toLowerCase()) {
    case 'utf-8':
    case 'ascii':
      return 'utf-8'
    case 'utf-16le':
      return 'utf-16le'
    case 'utf-16be':
      return 'utf-16be'
    case 'big5':
      return 'big5'
    case 'gb18030':
    case 'gbk':
    case 'gb2312':
      return 'gb18030'
    default:
      return null
  }
}

/** chardet 的概率判定；结果必须能被对应解码器完整解开，否则退回启发式。 */
const statisticalLegacy = (bytes: Uint8Array): Exclude<TxtEncoding, 'auto'> | null => {
  const head = bytes.subarray(0, DETECT_BYTES)
  if (decodeUtf8Strict(head) !== null) return null
  let label: string | null
  try {
    label = chardet.detect(head)
  } catch {
    return null
  }
  const detected = normalizeDetected(label)
  if (!detected || detected === 'utf-8') return null
  const text = decodeWith(detected, head)
  if (text === null) return null
  // 允许头部分片尾部截断带来的个别替换字符；占比明显偏高说明猜错了。
  let bad = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 0xfffd) bad += 1
  }
  return bad > 1 && bad / text.length > 0.01 ? null : detected
}

/** 严格 UTF-8 判定时允许丢掉尾部被截断的 1–3 字节（预览只读了前 64KB） */
const isUtf8Prefix = (bytes: Uint8Array): boolean => {
  for (let drop = 0; drop <= 3 && drop < bytes.length; drop += 1) {
    if (decodeUtf8Strict(bytes.subarray(0, bytes.length - drop)) !== null) return true
  }
  return false
}

export const detectTxtEncoding = (buffer: ArrayBuffer): Exclude<TxtEncoding, 'auto'> => {
  const bytes = new Uint8Array(buffer)
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return 'utf-8'
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le'
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be'
  if (isUtf8Prefix(bytes)) return 'utf-8'
  return statisticalLegacy(bytes) ?? heuristicLegacy(bytes)
}

const decodeBuffer = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer)

  // a. BOM 优先
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return decodeRequired('utf-8', bytes.subarray(3), LEGACY_ERROR)
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return decodeRequired('utf-16le', bytes.subarray(2), UTF16_ERROR)
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return decodeRequired('utf-16be', bytes.subarray(2), UTF16_ERROR)
  }

  // b. 无 BOM：严格 UTF-8 成功即视为 UTF-8
  const utf8 = decodeUtf8Strict(bytes)
  if (utf8 !== null) return utf8

  // c. 无 BOM 的旧编码：先交给 chardet，失败再按 CJK 字符密度回退
  const detected = statisticalLegacy(bytes) ?? heuristicLegacy(bytes)
  return decodeRequired(detected, bytes, LEGACY_ERROR)
}

/** 按指定编码解码；`auto` 走 BOM / UTF-8 / chardet / 启发式 */
export const decodeText = (buffer: ArrayBuffer, encoding: TxtEncoding = 'auto'): string => {
  if (encoding === 'auto') return decodeBuffer(buffer)
  const bytes = new Uint8Array(buffer)
  if (encoding === 'utf-8') {
    const dropBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
    return decodeRequired('utf-8', dropBom ? bytes.subarray(3) : bytes, LEGACY_ERROR)
  }
  if (encoding === 'utf-16le' || encoding === 'utf-16be') {
    let start = 0
    if (bytes.length >= 2) {
      if (encoding === 'utf-16le' && bytes[0] === 0xff && bytes[1] === 0xfe) start = 2
      if (encoding === 'utf-16be' && bytes[0] === 0xfe && bytes[1] === 0xff) start = 2
    }
    return decodeRequired(encoding, bytes.subarray(start), UTF16_ERROR)
  }
  return decodeRequired(encoding, bytes, LEGACY_ERROR)
}

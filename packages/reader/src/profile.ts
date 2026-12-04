export type Layout = 'reflow' | 'fixed'
export type TextAvailability = 'full' | 'partial' | 'none'
export type ChapterModel = 'structured' | 'page' | 'none'
export type SelectionModel = 'text' | 'region' | 'both' | 'none'

/** provider 对一本书的事实描述；按钮开合由宿主派生，不在这里决定。 */
export interface BookProfile {
  layout: Layout
  /** PDF 的初值是 full，打开后可调用 probeText 细化。 */
  text: TextAvailability
  chapters: ChapterModel
  selection: SelectionModel
  toc: boolean
  blockText: boolean
  /** 原版 HTML/Word 自带作者样式，阅读器的字体与版式开关需要让位。 */
  authorStyles?: boolean
}

/** 有文字的样本页至少包含这么多非空白字符，才算这一页可读。 */
export const TEXT_SAMPLE_MIN_CHARS = 20

/** 首页、第 2 页、中间页、末页；页数不够时去重。 */
export const samplePageIndexes = (total: number): number[] => {
  if (!Number.isFinite(total) || total <= 0) return []
  const picks = [0, 1, Math.floor(total / 2), total - 1]
  return Array.from(
    new Set(picks.filter((index) => Number.isInteger(index) && index >= 0 && index < total)),
  )
}

export const classifyTextSamples = (
  counts: number[],
  threshold = TEXT_SAMPLE_MIN_CHARS,
): TextAvailability => {
  if (counts.length === 0) return 'none'
  const readable = counts.filter((count) => count >= threshold).length
  if (readable === counts.length) return 'full'
  return readable > 0 ? 'partial' : 'none'
}

export const nonWhitespaceLength = (text: string): number => text.replace(/\s/g, '').length

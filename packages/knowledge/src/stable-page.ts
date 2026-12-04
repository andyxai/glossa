/**
 * 稳定页码：按累计字符数固定分页，与字号、窗口、滚动模式无关。
 * 隐藏流章节不推进页码；版本号变化时旧页码作废。
 */

export const STABLE_PAGE_CHARS = 1000
export const STABLE_PAGE_VERSION = 1

export interface StableChapter {
  chapterId: string
  charCount: number
  /** 隐藏流（linear=no）不计入累计。 */
  hiddenFlow?: boolean
}

export interface ChapterPageSpan {
  chapterId: string
  excluded: boolean
  /** 章节正文起点所在的稳定页。 */
  startPage: number
  /** 章节正文终点所在页；空章节与 startPage 相同。 */
  endPage: number
  /** 该章之前的累计字符数；隐藏流沿用上一章结束值。 */
  cumulativeStart: number
}

export function stablePageOf(cumulativeChars: number): number {
  const value = Number.isFinite(cumulativeChars) ? Math.max(0, cumulativeChars) : 0
  return Math.floor(value / STABLE_PAGE_CHARS) + 1
}

/** 同一章内按字符偏移取页；offset 超出章节时按实际输入计算，不回卷。 */
export function stablePageAt(cumulativeStart: number, charOffset: number): number {
  return stablePageOf(cumulativeStart + Math.max(0, charOffset))
}

export function chapterPageSpans(chapters: StableChapter[]): ChapterPageSpan[] {
  let cumulative = 0
  return chapters.map((chapter) => {
    const charCount =
      Number.isFinite(chapter.charCount) && chapter.charCount > 0
        ? Math.floor(chapter.charCount)
        : 0
    const excluded = chapter.hiddenFlow === true
    const startPage = stablePageOf(cumulative)
    const endPage = stablePageOf(cumulative + Math.max(0, charCount - 1))
    const span: ChapterPageSpan = {
      chapterId: chapter.chapterId,
      excluded,
      startPage,
      endPage: excluded || charCount === 0 ? startPage : endPage,
      cumulativeStart: cumulative,
    }
    if (!excluded) cumulative += charCount
    return span
  })
}

/**
 * 书级思维导图的确定性投影：书名 → 章 → 概念 → 要点（markmap 兼容 Markdown）。
 * 纯函数：无 IO、无时间戳、无随机；结构与顺序只由输入决定。
 */

/** 每章最多投影的概念数。 */
export const MINDMAP_CONCEPT_LIMIT = 6
/** 每个概念最多投影的要点数。 */
export const MINDMAP_POINT_LIMIT = 3
/** 导图深度：书名（1）→ 章（2）→ 概念（3）；要点是概念下的列表叶。 */
export const MINDMAP_DEPTH = 3

export interface MindmapConceptInput {
  name: string
  /** 重要度，越大越靠前；缺省按 0 处理。 */
  importance?: number
  points?: readonly string[]
}

export interface MindmapChapterInput {
  /** 章节序号，升序投影。 */
  idx: number
  title: string
  concepts?: readonly MindmapConceptInput[]
}

export interface MindmapInput {
  bookTitle: string
  chapters?: readonly MindmapChapterInput[]
}

/** 单行化：标题与要点里的换行会破坏 Markdown 结构，统一压成空格。 */
const oneLine = (value: string): string =>
  value
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const finiteImportance = (value: number | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0

/**
 * 概念按重要度降序、同分按名称升序（码点序，跨环境确定）；
 * 名称也相同时保持输入顺序（Array#sort 稳定）。
 */
const compareConcepts = (left: MindmapConceptInput, right: MindmapConceptInput): number => {
  const byImportance = finiteImportance(right.importance) - finiteImportance(left.importance)
  if (byImportance !== 0) return byImportance
  const leftName = oneLine(left.name)
  const rightName = oneLine(right.name)
  if (leftName < rightName) return -1
  if (leftName > rightName) return 1
  return 0
}

/**
 * 生成书级思维导图 Markdown。
 * 缺章节或章节无有效概念时只输出书名根节点，不抛错。
 */
export function buildBookMindmap(input: MindmapInput): string {
  const bookTitle = oneLine(input.bookTitle) || '未命名书籍'
  const lines = [`# ${bookTitle}`]

  const chapters = (input.chapters ?? [])
    .map((chapter, order) => ({ chapter, order }))
    .sort((left, right) => {
      const leftIdx = Number.isFinite(left.chapter.idx) ? left.chapter.idx : 0
      const rightIdx = Number.isFinite(right.chapter.idx) ? right.chapter.idx : 0
      return leftIdx - rightIdx || left.order - right.order
    })

  for (const { chapter } of chapters) {
    const chapterTitle = oneLine(chapter.title)
    const concepts = (chapter.concepts ?? [])
      .filter((concept) => oneLine(concept.name) !== '')
      .slice()
      .sort(compareConcepts)
      .slice(0, MINDMAP_CONCEPT_LIMIT)
    const fallbackTitle = Number.isFinite(chapter.idx) ? `第 ${chapter.idx} 章` : '未命名章节'
    lines.push(`## ${chapterTitle || fallbackTitle}`)
    for (const concept of concepts) {
      lines.push(`### ${oneLine(concept.name)}`)
      const points = (concept.points ?? [])
        .map(oneLine)
        .filter((point) => point !== '')
        .slice(0, MINDMAP_POINT_LIMIT)
      for (const point of points) lines.push(`- ${point}`)
    }
  }

  return `${lines.join('\n')}\n`
}

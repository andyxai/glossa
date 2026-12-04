import {
  listMastery,
  listReviewQueue,
  writeLearningOutput,
  saveReport,
  learningGraphData,
} from '../../lib/learning-api'
import { renderUnderstandingMap, type LearningGraph, buildLearningGraph } from '@glossa/learning'
import { safeSlug } from './paths.ts'

export interface UnderstandingMapOutcome {
  path: string
  counts: {
    mastered: number
    solid: number
    learning: number
    weak: number
    untested: number
    dueToday: number
  }
}

/** 读后理解地图：同一份掌握度 + 队列数据，写成可回看的 Markdown 并登记报告。 */
export async function generateUnderstandingMap(
  book: { id: string; title: string },
  now: number = Date.now(),
): Promise<UnderstandingMapOutcome> {
  const [rows, due] = await Promise.all([
    listMastery({ bookId: book.id, limit: 1000 }),
    listReviewQueue(book.id),
  ])
  const counts = {
    mastered: rows.filter((row) => row.state === 'mastered').length,
    solid: rows.filter((row) => row.state === 'solid').length,
    learning: rows.filter((row) => row.state === 'learning').length,
    weak: rows.filter((row) => row.state === 'weak').length,
    untested: rows.filter((row) => row.state === 'untested').length,
    dueToday: due.length,
  }
  const date = new Date(now).toISOString().slice(0, 10)
  const markdown = renderUnderstandingMap({
    bookTitle: book.title,
    date,
    ...counts,
    weakConcepts: rows
      .filter((row) => row.state === 'weak')
      .slice(0, 20)
      .map((row) => ({
        name: row.name,
        value: row.value,
        confidence: row.confidence,
        state: row.state,
      })),
    dueItems: due.slice(0, 20).map((item) => ({ name: item.name, dueAt: item.dueAt })),
    untestedNames: rows
      .filter((row) => row.state === 'untested')
      .slice(0, 40)
      .map((row) => row.name),
  })
  const path = await writeLearningOutput(
    `reports/${date}-${safeSlug(book.title)}-理解地图.md`,
    markdown,
  )
  await saveReport({ bookId: book.id, kind: 'understanding_map', path, stats: counts })
  return { path, counts }
}

export interface LearningGraphOutcome {
  graph: LearningGraph
  truncated: boolean
}

/** 概念图：Rust 取一次数据，邻域与降级在纯函数里算。 */
export async function loadLearningGraph(
  bookId: string | null,
  options: { maxNodes?: number; focusId?: string | null; hops?: number } = {},
): Promise<LearningGraphOutcome> {
  const data = await learningGraphData(bookId, options.maxNodes)
  return {
    graph: buildLearningGraph(data, {
      maxNodes: options.maxNodes,
      focusId: options.focusId,
      hops: options.hops,
    }),
    truncated: data.truncated,
  }
}

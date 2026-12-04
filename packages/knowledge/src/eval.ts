export interface RetrievalEvalCase {
  id: string
  query: string
  relevantIds: string[]
}

export interface RetrievalEvalMetrics {
  caseId: string
  query: string
  k: number
  retrieved: number
  hits: number
  precisionAtK: number
  recallAtK: number
  mrr: number
}

export interface RetrievalEvalSummary {
  cases: number
  k: number
  meanPrecisionAtK: number
  meanRecallAtK: number
  meanMrr: number
  results: RetrievalEvalMetrics[]
}

const unique = (ids: string[]): Set<string> => new Set(ids.filter((id) => id.length > 0))

/** 单条检索评测：只按 top-k 排序结果计算，不依赖具体检索实现。 */
export function evaluateRetrievalCase(
  evalCase: RetrievalEvalCase,
  rankedIds: string[],
  k = 10,
): RetrievalEvalMetrics {
  const top = rankedIds.slice(0, Math.max(1, k))
  const relevant = unique(evalCase.relevantIds)
  const hits = top.filter((id) => relevant.has(id)).length
  const firstRank = top.findIndex((id) => relevant.has(id))
  return {
    caseId: evalCase.id,
    query: evalCase.query,
    k: Math.max(1, k),
    retrieved: top.length,
    hits,
    precisionAtK: top.length === 0 ? 0 : hits / top.length,
    recallAtK: relevant.size === 0 ? 0 : hits / relevant.size,
    mrr: firstRank < 0 ? 0 : 1 / (firstRank + 1),
  }
}

export function summarizeRetrievalEval(
  results: RetrievalEvalMetrics[],
  k = 10,
): RetrievalEvalSummary {
  const count = results.length
  const mean = (pick: (item: RetrievalEvalMetrics) => number): number =>
    count === 0 ? 0 : results.reduce((sum, item) => sum + pick(item), 0) / count
  return {
    cases: count,
    k: Math.max(1, k),
    meanPrecisionAtK: mean((item) => item.precisionAtK),
    meanRecallAtK: mean((item) => item.recallAtK),
    meanMrr: mean((item) => item.mrr),
    results,
  }
}

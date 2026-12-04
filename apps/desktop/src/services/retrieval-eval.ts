import {
  evaluateRetrievalCase,
  summarizeRetrievalEval,
  type RetrievalEvalCase,
  type RetrievalEvalSummary,
} from '@glossa/knowledge'
import { hybridSearchBook } from './retrieval.ts'
import { recordEvalRun } from '../lib/runtime-trace'

export type { RetrievalEvalCase, RetrievalEvalSummary } from '@glossa/knowledge'

export interface RetrievalEvalOptions {
  limit?: number
  queryVector?: number[]
  sources?: string[]
}

export interface EvalChunkCandidate {
  id: string
  text: string
  score: number
}

/** 为评测用例挑选相关片段：复用统一检索，返回真实 chunk id 与原文，免去手写 id。 */
export async function searchEvalChunks(
  bookId: string,
  query: string,
  limit = 8,
): Promise<EvalChunkCandidate[]> {
  const trimmed = query.trim()
  if (!bookId || !trimmed) return []
  const { hits } = await hybridSearchBook({ bookId, query: trimmed, limit })
  return hits.map((hit) => ({
    id: hit.id,
    text: hit.text?.trim() ?? '',
    score: hit.score,
  }))
}

/** 检索评测Harness：逐案跑统一检索，指标落 eval_runs，汇总返回给调用方。 */
export async function runRetrievalEval(
  bookId: string,
  cases: RetrievalEvalCase[],
  options: RetrievalEvalOptions = {},
): Promise<RetrievalEvalSummary> {
  const limit = options.limit ?? 10
  const results = []
  for (const evalCase of cases) {
    const { hits } = await hybridSearchBook({
      bookId,
      query: evalCase.query,
      limit,
      queryVector: options.queryVector,
      sources: options.sources,
    })
    const metrics = evaluateRetrievalCase(
      evalCase,
      hits.map((hit) => hit.id),
      limit,
    )
    await recordEvalRun({
      id: crypto.randomUUID(),
      suite: 'retrieval',
      caseId: evalCase.id,
      query: evalCase.query,
      metricsJson: JSON.stringify(metrics),
    })
    results.push(metrics)
  }
  return summarizeRetrievalEval(results, limit)
}

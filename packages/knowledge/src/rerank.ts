/**
 * 重排（cross-encoder）在候选生成之后的纯计算部分。
 *
 * 检索回候选、再让本地小模型逐条打相关性分：模型缺失或推理失败时调用方
 * 退回 RRF 顺序，不影响检索可用性。
 */

export interface KnowledgeRerankerProvider {
  readonly id: string
  /** 返回与 documents 等长的相关性分数，越大越相关。 */
  score(query: string, documents: string[], signal?: AbortSignal): Promise<number[]>
}

/**
 * 按重排分数稳定排序；分数数量不符（模型少返回）时原序返回，
 * 位置相同时保持候选生成阶段的先后，避免同分条目抖动。
 */
export function orderByScores<T extends { id: string }>(
  hits: readonly T[],
  scores: readonly number[],
): T[] {
  if (scores.length !== hits.length) return [...hits]
  const ranked = hits.map((hit, index) => ({
    hit,
    index,
    score: Number.isFinite(scores[index]) ? scores[index] : Number.NEGATIVE_INFINITY,
  }))
  ranked.sort((a, b) => b.score - a.score || a.index - b.index)
  return ranked.map((entry) => entry.hit)
}

/** 送进交叉编码器的文档长度上限，超出部分对相关性判断几乎没有帮助。 */
export const RERANK_DOC_MAX_CHARS = 1200

/**
 * 单次送重排的候选上限，需与 Rust 侧 MAX_DOCUMENTS 一致：
 * 超出会被后端截断，分数条数就对不上、重排静默失效。
 */
export const RERANK_MAX_CANDIDATES = 64

/**
 * 回忆判定：字符二元组 + Jaccard 的确定性判分，不依赖分词，也不调模型。
 *
 * 设计口径见 docs/iterations/learning-quality/DESIGN.md §3：
 * 归一化 → 去空白与标点 → 字符二元组集合 → Jaccard；阈值只做粗判，
 * 宁可判「部分」，不要轻易判「未命中」。判定只用于提示与保守降档，
 * 用户仍可改自评；最终档位由 finalRating 合成，只降不升、最多降一档。
 */

export type RecallVerdict = 'hit' | 'partial' | 'miss'

/** 与 fsrs.ts 的三档自评保持一致，避免两处枚举漂移。 */
export type RecallSelfRating = 'remembered' | 'hazy' | 'forgot'

export interface RecallJudgement {
  verdict: RecallVerdict
  /** 用户文本与参考文本的字符二元组 Jaccard 相似度，0–1。 */
  similarity: number
  /** 判定置信度：命中 0.8、部分 0.55、未命中 0.6。 */
  confidence: number
  /** 与用户文本重叠不足的要点，最缺的在前，最多 3 条。 */
  missingPoints: string[]
}

export const RECALL_THRESHOLDS = {
  /** s ≥ 0.35 判命中。 */
  hit: 0.35,
  /** 0.18 ≤ s < 0.35 判部分。 */
  partial: 0.18,
  /** 单个要点与用户文本的相似度低于该值视为缺失。 */
  missingPoint: 0.2,
} as const

export const RECALL_VERDICT_CONFIDENCE: Record<RecallVerdict, number> = {
  hit: 0.8,
  partial: 0.55,
  miss: 0.6,
}

/** 有效字符下限：不足 8 个视为跳过，调用方不应判定。 */
export const RECALL_MIN_CHARS = 8

/** 一次判定最多展示的缺失要点条数。 */
export const RECALL_MAX_MISSING_POINTS = 3

const STRIP_PATTERN = /[\s\p{P}\p{S}]+/gu

/**
 * NFKC → 小写 → 去空白/标点/符号。
 * 纯符号与空白会归零，调用方据此视为跳过；函数本身不抛错。
 */
export function normalizeRecallText(value: string): string {
  if (typeof value !== 'string') return ''
  return value.normalize('NFKC').toLowerCase().replace(STRIP_PATTERN, '')
}

/** 有效字符数（按码点计，已归一化去噪）。 */
export function countEffectiveChars(value: string): number {
  return Array.from(normalizeRecallText(value)).length
}

/** 字符二元组集合；单字符文本保留自身，空文本得到空集。 */
function bigrams(text: string): Set<string> {
  const chars = Array.from(text)
  const tokens = new Set<string>()
  if (chars.length === 0) return tokens
  if (chars.length === 1) {
    tokens.add(chars[0])
    return tokens
  }
  for (let index = 0; index < chars.length - 1; index += 1) {
    tokens.add(chars[index] + chars[index + 1])
  }
  return tokens
}

function jaccard(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0
  let intersection = 0
  for (const token of left) {
    if (right.has(token)) intersection += 1
  }
  return intersection / (left.size + right.size - intersection)
}

function verdictFor(similarity: number): RecallVerdict {
  if (similarity >= RECALL_THRESHOLDS.hit) return 'hit'
  if (similarity >= RECALL_THRESHOLDS.partial) return 'partial'
  return 'miss'
}

/**
 * 判定用户回忆。参考文本为空时返回 miss 且 similarity = 0，
 * 调用方（概念卡没有定义/要点）应直接跳过判定、不展示结果。
 */
export function judgeRecall(
  userText: string,
  referenceText: string,
  points: string[] = [],
): RecallJudgement {
  const user = normalizeRecallText(userText)
  const reference = normalizeRecallText(referenceText)
  if (user.length === 0 || reference.length === 0) {
    return {
      verdict: 'miss',
      similarity: 0,
      confidence: RECALL_VERDICT_CONFIDENCE.miss,
      missingPoints: [],
    }
  }

  const userTokens = bigrams(user)
  const similarity = jaccard(userTokens, bigrams(reference))
  const verdict = verdictFor(similarity)

  // 整体已命中时不再报缺失要点：用户文本越长，并集越大，逐点 Jaccard
  // 会把已经写到的要点也算成「缺失」，与「命中」结论自相矛盾。
  const missingPoints =
    verdict === 'hit'
      ? []
      : points
          .filter((point) => typeof point === 'string' && normalizeRecallText(point).length > 0)
          .map((point) => ({
            point,
            similarity: jaccard(bigrams(normalizeRecallText(point)), userTokens),
          }))
          .filter((entry) => entry.similarity < RECALL_THRESHOLDS.missingPoint)
          .sort((left, right) => left.similarity - right.similarity)
          .slice(0, RECALL_MAX_MISSING_POINTS)
          .map((entry) => entry.point)

  return {
    verdict,
    similarity,
    confidence: RECALL_VERDICT_CONFIDENCE[verdict],
    missingPoints,
  }
}

/**
 * 自评 + 判定 → 最终档位。命中不降；部分最多降到模糊；
 * 未命中最多降一档。任何情况下都不升级。
 */
export function finalRating(self: RecallSelfRating, verdict: RecallVerdict): RecallSelfRating {
  if (verdict === 'hit') return self
  if (verdict === 'partial') return self === 'remembered' ? 'hazy' : self
  if (self === 'remembered') return 'hazy'
  if (self === 'hazy') return 'forgot'
  return 'forgot'
}

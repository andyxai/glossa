import { type ReviewItemRow, type ReviewApplyResult, applyReview } from '../../lib/learning-api'
import { type ReviewRating, type ReviewCardState } from '@glossa/learning'
import { translate } from '../../lib/i18n/catalog.ts'
import { getReviewScheduler } from './providers.ts'

/**
 * 复习自评：FSRS 在纯逻辑包里算，Rust 只落库并写一条自评证据。
 * 队列行里的 fsrsJson 可能是空对象（首次复习），这时从新卡片起步。
 *
 * `rating` 必须是最终档位（自评经 finalRating 合成后的结果），
 * 否则会出现「日志写模糊、间隔按想起来算」的分裂。
 */
export interface ReviewEvidenceOptions {
  sourceType?: 'review' | 'recall_check'
  note?: string
  confidence?: number
  sourceCfi?: string
  /** 翻答案前预测把握度（0–1）；只进 review_logs，不影响调度。 */
  predictedConfidence?: number
}

export async function applyReviewRating(
  item: ReviewItemRow,
  rating: ReviewRating,
  now: number = Date.now(),
  evidence: ReviewEvidenceOptions = {},
): Promise<ReviewApplyResult> {
  const scheduler = getReviewScheduler()
  if (!scheduler) {
    throw new Error(translate('复习调度已关闭，请在设置中启用一个复习调度器'))
  }
  const stored = ((): ReviewCardState => {
    try {
      const parsed = JSON.parse(item.fsrsJson) as Partial<ReviewCardState>
      if (
        typeof parsed.due === 'number' &&
        Number.isFinite(parsed.due) &&
        typeof parsed.stability === 'number' &&
        Number.isFinite(parsed.stability) &&
        typeof parsed.difficulty === 'number' &&
        Number.isFinite(parsed.difficulty) &&
        typeof parsed.state === 'string' &&
        typeof parsed.reps === 'number'
      ) {
        return parsed as ReviewCardState
      }
    } catch {
      // 旧数据或空对象：按新卡处理
    }
    return scheduler.create(now)
  })()
  const { card, log } = scheduler.schedule({ state: stored, rating, now })
  return applyReview({
    entityId: item.entityId,
    bookId: item.bookId ?? undefined,
    state: card.state,
    dueAt: card.due,
    intervalDays: card.scheduledDays,
    ease: card.difficulty,
    reps: card.reps,
    lapses: card.lapses,
    fsrsJson: JSON.stringify(card),
    paramsVersion: scheduler.paramsVersion,
    rating,
    reviewedAt: now,
    dueBefore: log.dueBefore,
    elapsedDays: log.elapsedDays,
    scheduledDays: log.scheduledDays,
    stability: log.stability,
    difficulty: log.difficulty,
    logId: `review:${item.id}:${now}`,
    sourceType: evidence.sourceType,
    note: evidence.note,
    confidence: evidence.confidence,
    sourceCfi: evidence.sourceCfi,
    predictedConfidence: evidence.predictedConfidence,
  })
}

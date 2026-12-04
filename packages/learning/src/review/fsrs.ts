/**
 * FSRS 适配层：只暴露产品需要的三档自评与可持久化卡片状态。
 * 算法本身来自 vendor/ts-fsrs（MIT），不自研调度。
 */
import {
  Rating,
  createEmptyCard,
  fsrs,
  generatorParameters,
  type Card,
} from '../../vendor/ts-fsrs/index.mjs'

export const REVIEW_PARAMS_VERSION = 1

export interface ReviewParams {
  desiredRetention: number
  maximumIntervalDays: number
  paramsVersion: number
}

export const DEFAULT_REVIEW_PARAMS: ReviewParams = {
  desiredRetention: 0.9,
  maximumIntervalDays: 365,
  paramsVersion: REVIEW_PARAMS_VERSION,
}

/** 产品只有三档；Easy 暂不暴露，避免用户无脑点"简单"。 */
export type ReviewRating = 'forgot' | 'hazy' | 'remembered'

const RATING_MAP: Record<ReviewRating, Rating> = {
  forgot: Rating.Again,
  hazy: Rating.Hard,
  remembered: Rating.Good,
}

const STATE_NAMES = ['new', 'learning', 'review', 'relearning'] as const
export type ReviewCardStateName = (typeof STATE_NAMES)[number]

export interface ReviewCardState {
  due: number
  stability: number
  difficulty: number
  elapsedDays: number
  scheduledDays: number
  learningSteps: number
  reps: number
  lapses: number
  state: ReviewCardStateName
  lastReview?: number
}

export interface ReviewLogEntry {
  rating: ReviewRating
  reviewedAt: number
  dueBefore: number
  dueAfter: number
  elapsedDays: number
  scheduledDays: number
  stability: number
  difficulty: number
}

export interface ScheduleResult {
  card: ReviewCardState
  log: ReviewLogEntry
}

function buildScheduler(params: ReviewParams) {
  if (!(params.desiredRetention > 0 && params.desiredRetention <= 1)) {
    throw new Error('desiredRetention 必须在 (0,1]')
  }
  if (!Number.isInteger(params.maximumIntervalDays) || params.maximumIntervalDays <= 0) {
    throw new Error('maximumIntervalDays 必须是正整数')
  }
  return fsrs(
    generatorParameters({
      request_retention: params.desiredRetention,
      maximum_interval: params.maximumIntervalDays,
      enable_fuzz: false,
      // 产品规则：首次正确次日到期；关闭分钟级学习步。
      enable_short_term: false,
    }),
  )
}

export function createReviewCard(now: number): ReviewCardState {
  if (!Number.isFinite(now) || now <= 0) throw new Error('now 必须是正数毫秒时间戳')
  return fromCard(createEmptyCard(new Date(now)))
}

function fromCard(card: Card): ReviewCardState {
  return {
    due: card.due.getTime(),
    stability: card.stability,
    difficulty: card.difficulty,
    elapsedDays: card.elapsed_days,
    scheduledDays: card.scheduled_days,
    learningSteps: card.learning_steps,
    reps: card.reps,
    lapses: card.lapses,
    state: STATE_NAMES[card.state] ?? 'new',
    lastReview: card.last_review?.getTime(),
  }
}

function toCard(state: ReviewCardState): Card {
  return {
    due: new Date(state.due),
    stability: state.stability,
    difficulty: state.difficulty,
    elapsed_days: state.elapsedDays,
    scheduled_days: state.scheduledDays,
    learning_steps: state.learningSteps,
    reps: state.reps,
    lapses: state.lapses,
    state: STATE_NAMES.indexOf(state.state),
    last_review: state.lastReview === undefined ? undefined : new Date(state.lastReview),
  }
}

export function scheduleReview(
  state: ReviewCardState,
  rating: ReviewRating,
  now: number,
  params: ReviewParams = DEFAULT_REVIEW_PARAMS,
): ScheduleResult {
  if (!Number.isFinite(now) || now <= 0) throw new Error('now 必须是正数毫秒时间戳')
  if (!(rating in RATING_MAP)) throw new Error(`未知自评档位：${rating}`)
  const scheduler = buildScheduler(params)
  const preview = scheduler.repeat(toCard(state), new Date(now)) as unknown as Record<
    number,
    { card: Card; log: { elapsed_days: number; scheduled_days: number } }
  >
  const item = preview[RATING_MAP[rating]]
  if (!item) throw new Error('FSRS 未返回调度结果')

  let card = fromCard(item.card)
  // 产品规则（T7）：首次正确次日到期；之后完全交给 FSRS。
  if (state.state === 'new' && rating === 'remembered') {
    card = { ...card, due: now + 86_400_000, scheduledDays: 1 }
  }

  return {
    card,
    log: {
      rating,
      reviewedAt: now,
      dueBefore: state.due,
      dueAfter: card.due,
      elapsedDays: item.log.elapsed_days,
      scheduledDays: card.scheduledDays,
      stability: card.stability,
      difficulty: card.difficulty,
    },
  }
}

/**
 * 内置 provider 契约：槽位解析拿到的值只需实现这两个接口。
 * 具体 AI 调用与持久化在组合根接线，纯逻辑包不碰 IO。
 */
import {
  validateGeneratedQuestions,
  type GeneratedQuestion,
  type VariantRequest,
} from './quiz/contracts.ts'
import {
  createReviewCard,
  scheduleReview,
  DEFAULT_REVIEW_PARAMS,
  type ReviewCardState,
  type ReviewParams,
  type ReviewRating,
  type ScheduleResult,
} from './review/fsrs.ts'

export const BUILTIN_QUIZ_ID = 'builtin.quiz'
export const BUILTIN_FSRS_ID = 'builtin.fsrs'

export interface QuizGenerateRequest {
  bookId: string
  chapterId?: string
  bookTitle: string
  chapterTitle: string
  conceptName: string
  definition: string
  points: string[]
  excerpts: Array<{ cfi: string; text: string }>
  count: number
  difficulty: 'easy' | 'standard' | 'hard'
  includeSummary?: boolean
  /** 首次输出不合要求时的定向重试说明；由 provider 注入。 */
  retryNote?: string
  /** 变式出题：按实体分批的材料与避重哈希；缺省时行为与旧调用完全一致。 */
  variants?: VariantRequest[]
  /** 领域出题偏好：只传给生成，不落库、不改历史题。 */
  questionFocus?: string[]
  questionAvoid?: string[]
  /** 本次请求里已存在的原题 id；变式题的 variantOf 必须落在其中。 */
  originalQuestionIds?: string[]
  /** 章节骨架关键点：生成时优先覆盖，落库时用 id 溯源。 */
  keyPoints?: ReadonlyArray<{ id: string; text: string; cfi?: string | null }>
  model: string
  validCfis: ReadonlySet<string>
}

export interface QuizGeneratePort {
  generate(request: QuizGenerateRequest): Promise<unknown>
}

export interface QuizProviderResult {
  accepted: GeneratedQuestion[]
  discarded: Array<{ index: number; reasons: string[] }>
}

export interface QuizProvider {
  readonly id: string
  /** 展示名；槽位配置里区分内置与插件来源。 */
  readonly label?: string
  generate(request: QuizGenerateRequest): Promise<QuizProviderResult>
}

/** 生成结果一律过质量门槛：锚点不可解析、选项不唯一即丢弃。 */
export function createBuiltinQuizProvider(port: QuizGeneratePort): QuizProvider {
  return {
    id: BUILTIN_QUIZ_ID,
    async generate(request) {
      if (!Number.isInteger(request.count) || request.count < 1 || request.count > 20) {
        throw new Error('出题数量必须在 1–20')
      }
      if (request.excerpts.length === 0) throw new Error('缺少出题材料')
      const avoidStemHashes = (request.variants ?? []).flatMap((variant) => variant.avoidStemHashes)
      const originalQuestionIds = new Set(request.originalQuestionIds ?? [])
      const run = async (retryNote?: string): Promise<QuizProviderResult> => {
        const raw = await port.generate(retryNote ? { ...request, retryNote } : request)
        const result = validateGeneratedQuestions(raw, {
          bookId: request.bookId,
          chapterId: request.chapterId ?? '',
          model: request.model,
          validCfis: request.validCfis,
          maxQuestions: request.count,
          originalQuestionIds,
          avoidStemHashes,
          variant:
            request.variants?.length === 1 && originalQuestionIds.size > 0
              ? request.variants[0]
              : undefined,
          includeSummary: request.includeSummary,
        })
        return {
          accepted: result.accepted,
          discarded: result.discarded.map((item) => ({
            index: item.index,
            reasons: [...item.reasons],
          })),
        }
      }
      let result = await run()
      // 章末关卡依赖 summary 题；模型漏掉时带明确要求重试一次。
      if (request.includeSummary && !result.accepted.some((item) => item.type === 'summary')) {
        result = await run(
          '上一次输出缺少 type=summary 的总结题。这次必须恰好包含 1 道 summary 题，给它 2–4 条 rubric，且不要 options 或 answerIndex。',
        )
      }
      return result
    },
  }
}

export interface ReviewScheduleInput {
  state: ReviewCardState
  rating: ReviewRating
  now: number
  params?: ReviewParams
}

export interface ReviewSchedulerProvider {
  readonly id: string
  readonly paramsVersion: number
  create(now: number): ReviewCardState
  schedule(input: ReviewScheduleInput): ScheduleResult
}

export function createBuiltinReviewScheduler(
  overrides: Partial<ReviewParams> | (() => Partial<ReviewParams>) = {},
): ReviewSchedulerProvider {
  const resolve = typeof overrides === 'function' ? overrides : () => overrides
  const initial = { ...DEFAULT_REVIEW_PARAMS, ...resolve() }
  return {
    id: BUILTIN_FSRS_ID,
    paramsVersion: initial.paramsVersion,
    create: (now) => createReviewCard(now),
    schedule: (input) =>
      scheduleReview(
        input.state,
        input.rating,
        input.now,
        input.params ?? {
          ...DEFAULT_REVIEW_PARAMS,
          ...resolve(),
        },
      ),
  }
}

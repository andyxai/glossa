import {
  validateGeneratedQuestions,
  type QuizGenerateRequest,
  type QuizProvider,
  type QuizProviderResult,
} from '@glossa/learning'
import type { ProviderAdapter } from './plugin-provider-adapters.ts'

/** 出题要跑一次模型，给足 90 秒；超时由帧协议按单次调用处理。 */
const QUIZ_TIMEOUT_MS = 90_000
const MAX_QUESTIONS = 20

const SUMMARY_RETRY_NOTE =
  '上一次输出缺少 type=summary 的总结题。这次必须恰好包含 1 道 summary 题，给它 2–4 条 rubric，且不要 options 或 answerIndex。'

/** 帧协议只能传 JSON：把 Set 展开成数组，其余字段原样透传。 */
const toFrameInput = (request: QuizGenerateRequest, retryNote?: string) => ({
  ...request,
  validCfis: [...request.validCfis],
  originalQuestionIds: request.originalQuestionIds ? [...request.originalQuestionIds] : undefined,
  ...(retryNote ? { retryNote } : {}),
})

/**
 * 跨帧出题：插件只产出原始题目，锚点解析、质量门槛与去重由宿主执行，
 * 返回值再收敛成 `QuizProviderResult`，插件无法伪造通过校验的题目。
 */
export const quizAdapter: ProviderAdapter = {
  slot: 'action.quiz',
  methods: ['generate'],
  create({ pluginName, providerId, call }) {
    const provider: QuizProvider = {
      id: providerId,
      label: pluginName,
      async generate(request) {
        if (
          !Number.isInteger(request.count) ||
          request.count < 1 ||
          request.count > MAX_QUESTIONS
        ) {
          throw new Error(`出题数量必须在 1–${MAX_QUESTIONS}`)
        }
        if (request.excerpts.length === 0) throw new Error('缺少出题材料')

        const run = async (retryNote?: string): Promise<QuizProviderResult> => {
          const raw = await call({
            method: 'generate',
            input: toFrameInput(request, retryNote),
            timeoutMs: QUIZ_TIMEOUT_MS,
          })
          const result = validateGeneratedQuestions(raw, {
            bookId: request.bookId,
            chapterId: request.chapterId ?? '',
            model: request.model,
            validCfis: request.validCfis,
            maxQuestions: request.count,
            originalQuestionIds: request.originalQuestionIds
              ? new Set(request.originalQuestionIds)
              : undefined,
            avoidStemHashes: (request.variants ?? []).flatMap((variant) => variant.avoidStemHashes),
            variant:
              request.variants?.length === 1 && request.originalQuestionIds?.length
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
        if (
          request.includeSummary &&
          !result.accepted.some((question) => question.type === 'summary')
        ) {
          result = await run(SUMMARY_RETRY_NOTE)
        }
        return result
      },
    }
    return provider
  },
}

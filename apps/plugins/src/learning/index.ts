import { registerBuiltin, registry } from '@glossa/core'
import { resolveSlotParameters, type PluginManifest } from '@glossa/plugin-api'
import {
  BUILTIN_FSRS_ID,
  BUILTIN_QUIZ_ID,
  DEFAULT_REVIEW_PARAMS,
  createBuiltinQuizProvider,
  createBuiltinReviewScheduler,
  type QuizGeneratePort,
} from '@glossa/learning'

export interface LearningPluginOptions {
  /** 每次出题时读取当前端口；宿主可在启动后替换实现。 */
  quizPort(): QuizGeneratePort | null
}

const quizManifest: PluginManifest = {
  id: 'builtin.quiz',
  name: '内置出题',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/quiz.js',
  provides: [{ slot: 'action.quiz', id: BUILTIN_QUIZ_ID, contract: 1 }],
  permissions: { required: ['data:read:content', 'ai:complete'] },
}

const reviewManifest: PluginManifest = {
  id: 'builtin.fsrs',
  name: 'FSRS 复习调度',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/review.js',
  provides: [
    {
      slot: 'review.scheduler',
      id: BUILTIN_FSRS_ID,
      contract: 1,
      /** 参数键由系统槽位声明；这里只给本算法实际生效的取值。 */
      parameters: {
        desiredRetention: DEFAULT_REVIEW_PARAMS.desiredRetention,
        maximumIntervalDays: DEFAULT_REVIEW_PARAMS.maximumIntervalDays,
      },
    },
  ],
  permissions: { required: ['data:write:review'] },
}

const reviewParamsOf = (): { desiredRetention: number; maximumIntervalDays: number } => {
  // 每次调度都读注册表：设置页改完覆盖值后无需重新构造 provider。
  const values =
    registry.parameters('review.scheduler', BUILTIN_FSRS_ID) ??
    resolveSlotParameters('review.scheduler', reviewManifest.provides?.[0]?.parameters)
  return {
    desiredRetention: Number(values.desiredRetention),
    maximumIntervalDays: Number(values.maximumIntervalDays),
  }
}

/**
 * 出题与复习调度的内置实现：模型调用、提示词与预算仍由宿主的端口提供，
 * 插件只负责清单声明与把端口适配成槽位契约。
 */
export const registerBuiltinLearningPlugins = (options: LearningPluginOptions): void => {
  if (!registry.has('action.quiz', BUILTIN_QUIZ_ID)) {
    const quizProvider = createBuiltinQuizProvider({
      generate: async (request) => {
        const port = options.quizPort()
        if (!port) throw new Error('出题 provider 尚未接线')
        return port.generate(request)
      },
    })
    registerBuiltin(quizManifest, [
      { slot: 'action.quiz', id: BUILTIN_QUIZ_ID, contract: 1, order: 10, value: quizProvider },
    ])
  }

  if (!registry.has('review.scheduler', BUILTIN_FSRS_ID)) {
    registerBuiltin(reviewManifest, [
      {
        slot: 'review.scheduler',
        id: BUILTIN_FSRS_ID,
        contract: 1,
        order: 10,
        value: createBuiltinReviewScheduler(reviewParamsOf),
      },
    ])
  }
}

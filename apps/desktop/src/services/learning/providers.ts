import { type QuizProvider, type ReviewSchedulerProvider } from '@glossa/learning'
import { registry } from '@glossa/core'

export const getQuizProvider = (): QuizProvider | undefined =>
  registry.resolve<QuizProvider>('action.quiz')

export const getReviewScheduler = (): ReviewSchedulerProvider | undefined =>
  registry.resolve<ReviewSchedulerProvider>('review.scheduler')

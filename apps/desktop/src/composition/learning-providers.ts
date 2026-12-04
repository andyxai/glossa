/** 应用装配：注册内置 provider，不承载业务流程。 */
import {
  registerBuiltinLearningPlugins,
  registerBuiltinGraphLayoutPlugin,
} from '@glossa/plugins-system'
import { quizPort } from '../services/learning/quiz.ts'

export function registerLearningProviders(): void {
  registerBuiltinLearningPlugins({ quizPort: () => quizPort })
  registerBuiltinGraphLayoutPlugin()
}

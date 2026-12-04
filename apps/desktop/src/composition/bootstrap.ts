import { registerApplicationProviders } from './providers.ts'
import { registerLearningProviders } from './learning-providers.ts'

/** 应用启动时装配内置能力；服务模块导入本身不执行 provider 注册。 */
export function initializeApplication(): void {
  registerApplicationProviders()
  registerLearningProviders()
}

initializeApplication()

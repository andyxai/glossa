import { registry } from '@glossa/core'
import { type AssistantProvider } from './contracts.ts'

/** 四入口通过槽位解析助手，第三方 Agent 可替换默认提供方。 */
export const assistantProvider = (): AssistantProvider | undefined =>
  registry.resolve<AssistantProvider>('action.ask')

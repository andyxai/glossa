import { applyPluginSlotConfig } from './slots.ts'
import { reapplyPluginSettings } from '../../lib/plugins'
import { loadUserPlugins, reloadSingleUserPlugin } from '../../lib/user-plugins'

let chain: Promise<void> = Promise.resolve()

/**
 * 安装、升级、回滚、卸载后的原地重载：先重建注册与沙箱宿主，
 * 再把已持久化的资源启停与槽位配置重新落到新注册表。
 * 串行执行，避免两次变更交错后留下半套注册。
 */
export const reloadUserPlugins = (): Promise<void> => {
  const run = chain.then(async () => {
    await loadUserPlugins()
    reapplyPluginSettings()
    await applyPluginSlotConfig()
  })
  chain = run.catch(() => undefined)
  return run
}

/** 单插件重载：只重建该插件的注册与隐藏宿主，其余插件保持原状。 */
export const reloadUserPlugin = (pluginId: string): Promise<void> => {
  const run = chain.then(async () => {
    await reloadSingleUserPlugin(pluginId)
    reapplyPluginSettings()
    await applyPluginSlotConfig()
  })
  chain = run.catch(() => undefined)
  return run
}

import { registerBuiltin, registry } from '@glossa/core'
import { baiduManifest, baiduProvider } from './baidu'
import { directManifest, directProvider } from './direct'
import { gdriveManifest, gdriveProvider } from './gdrive'
import type { ImportProviderPlugin } from '../../lib/import-plugins/contract'

/** 每个网盘/导入方式一个内置包，注册进 import.provider 槽位后即可独立启停。 */
const PACKAGES = [
  { manifest: directManifest, id: 'import.direct', order: 0, plugin: directProvider },
  { manifest: gdriveManifest, id: 'import.gdrive', order: 10, plugin: gdriveProvider },
  { manifest: baiduManifest, id: 'import.baidu', order: 20, plugin: baiduProvider },
]

for (const item of PACKAGES) {
  if (registry.has('import.provider', item.id)) continue
  registerBuiltin(item.manifest, [
    {
      slot: 'import.provider',
      id: item.id,
      contract: 1,
      order: item.order,
      value: item.plugin,
    },
  ])
}

/** 已启用的接入方式；关掉某个包后这里不再返回它。 */
export const listImportProviders = (): ImportProviderPlugin[] =>
  registry.listEnabled<ImportProviderPlugin>('import.provider').map((entry) => entry.value)

export const importProviderFor = (
  provider: ImportProviderPlugin['provider'],
): ImportProviderPlugin | undefined =>
  listImportProviders().find((plugin) => plugin.provider === provider)

/** 已注册但被用户关闭的接入方式；用于在对话框里说明为什么不能用。 */
export const isImportProviderRegistered = (provider: ImportProviderPlugin['provider']): boolean =>
  registry
    .list<ImportProviderPlugin>('import.provider')
    .some((entry) => entry.value.provider === provider)

export const manualImportProviders = (): ImportProviderPlugin[] =>
  listImportProviders().filter((plugin) => plugin.manual)

export type { ImportProviderHandle, ImportProviderPlugin } from '../../lib/import-plugins/contract'

import { type ComponentType, createContext } from 'react'
import { translate } from '../../lib/i18n'
import { type PluginResource } from '../../lib/plugins'

export interface SettingsSection {
  id: string
  title: string
  description?: string
  render: ComponentType
  /**
   * 导航分组：缺省为用户分区；'advanced' 进「高级」折叠组（开发者向），
   * 'plugin' 为插件注入分区，导航上跟随宿主「插件」分区之后。
   */
  group?: 'advanced' | 'plugin'
}

export const messageOf = (error: unknown): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return translate('保存设置失败')
}

export interface ResourceGroup {
  category: string
  label: string
  items: PluginResource[]
}

export interface SettingsScope {
  bookId: string | null
  bookTitle?: string
}

/** 设置面板由书库或阅读器打开；阅读器传入当前书，槽位配置才能落到本书。 */
export const SettingsScopeContext = createContext<SettingsScope>({ bookId: null })

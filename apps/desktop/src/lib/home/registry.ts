import type { ComponentType } from 'react'
import { uiRegistry } from '@glossa/core'
import type {
  HomeModuleCategory,
  HomeModuleContribution,
  HomeModuleOption,
} from '@glossa/plugin-api'
import type { Book } from '../types'
import type { ModuleSettings, Span } from './types'

export type { HomeModuleCategory, HomeModuleOption }

export interface HomeModuleContext {
  books: Book[]
  settings: ModuleSettings
  onOpen(book: Book): void
  onOpenLibrary(): void
  onImport(): void
  onReload(): Promise<void> | void
}

/**
 * 宿主侧模块定义：插件贡献只给元数据，渲染器由宿主绑定。
 * 外部插件将来经 manifest 的 contributes.ui + home.modules 槽位注册。
 */
export interface HomeModuleDef extends HomeModuleContribution {
  readonly render: ComponentType<HomeModuleContext>
}

export const CATEGORY_LABELS: Record<HomeModuleCategory, string> = {
  books: '书籍',
  stats: '统计',
  shortcuts: '快捷操作',
  extras: '其他',
}

export const CATEGORY_ORDER: readonly HomeModuleCategory[] = [
  'books',
  'stats',
  'shortcuts',
  'extras',
]

export const HOME_MODULE_SLOT = 'home.modules' as const

/** 已注册的全部模块，包含被用户关闭的；配置归一化与尺寸回退需要它们。 */
const registered = (): readonly HomeModuleDef[] =>
  uiRegistry.listOrdered<HomeModuleDef>(HOME_MODULE_SLOT).map((entry) => entry.value)

/** 渲染与编辑器使用的列表：跳过已关闭模块。 */
export const homeModules = (): readonly HomeModuleDef[] =>
  uiRegistry.listEnabledOrdered<HomeModuleDef>(HOME_MODULE_SLOT).map((entry) => entry.value)

export const homeModule = (id: string): HomeModuleDef | undefined =>
  homeModules().find((module) => module.id === id)

export const isHomeModule = (id: string): boolean => uiRegistry.has(HOME_MODULE_SLOT, id)

export const moduleDefaults = (
  module: HomeModuleDef,
  settings: ModuleSettings | undefined,
): ModuleSettings => ({ ...module.defaultSettings, ...settings })

export const defaultSpanOf = (id: string): Span => {
  const module = registered().find((item) => item.id === id)
  return module && ([2, 3, 4, 6] as readonly number[]).includes(module.defaultSpan)
    ? module.defaultSpan
    : 6
}

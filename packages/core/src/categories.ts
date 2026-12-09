import type { PluginManifest, SlotId, UiSlotId } from '@glossa/plugin-api'
import { baseLanguage } from './language.ts'

/**
 * 插件归类：类别的唯一来源是「槽位 → 领域」映射，插件声明的
 * `catalog.categories` 只做补充。类别不参与激活、权限与槽位解析。
 */

/** 资源归类用到的槽位标识；主题、技能与不挂槽位的命令贡献单独列出。 */
export type PluginCategorySlot = SlotId | UiSlotId | 'themes' | 'skills' | 'commands'

export const SLOT_CATEGORIES: Record<PluginCategorySlot, string> = {
  'import.provider': 'import',
  'document.ocr': 'import.ocr',
  'reader.format': 'reading.format',
  'reader.textFlow': 'reading.layout',
  'knowledge.processor': 'knowledge',
  'knowledge.retriever': 'knowledge.retrieval',
  'knowledge.embedder': 'knowledge.embedding',
  'action.lookup': 'language.dictionary',
  'action.quiz': 'learning.quiz',
  'action.ask': 'agent',
  'export.target': 'export',
  'graph.layout': 'knowledge.graph',
  'review.scheduler': 'learning.review',
  'selection.toolbar': 'ui.reader',
  'settings.sections': 'ui.panel',
  'command.palette': 'ui.command',
  'home.modules': 'ui.home',
  'learning.workbench': 'learning.workbench',
  themes: 'ui.theme',
  skills: 'tool',
  commands: 'ui.command',
}

export const slotCategory = (slot: PluginCategorySlot): string => SLOT_CATEGORIES[slot]

const unique = (values: string[]): string[] => {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    if (!value || seen.has(value)) continue
    seen.add(value)
    result.push(value)
  }
  return result
}

const tagsOf = (value: unknown): string[] => {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim().toLowerCase())
}

/**
 * 插件对外声明的类别：`catalog.categories` 在前，其余由贡献推导。
 * 同一插件可能横跨多个类别，调用方决定如何分组。
 */
export const pluginCategoriesOf = (manifest: PluginManifest): string[] => {
  const categories = tagsOf(manifest.catalog?.categories)
  for (const provide of manifest.provides ?? []) {
    const category = SLOT_CATEGORIES[provide.slot as PluginCategorySlot]
    if (category) categories.push(category)
  }
  const hasEntries = (value: unknown): boolean => Array.isArray(value) && value.length > 0
  const contributes = manifest.contributes
  if (contributes) {
    if (hasEntries(contributes.ui)) categories.push('ui.panel')
    if (hasEntries(contributes.themes)) categories.push('ui.theme')
    if (hasEntries(contributes.tools) || hasEntries(contributes.skills)) {
      categories.push('tool')
    }
    if (hasEntries(contributes.agents)) categories.push('agent')
    if (hasEntries(contributes.commands)) categories.push('ui.command')
  }
  return unique(categories)
}

/** 插件涉及的能力语言：只由各提供方声明的语言汇总，统一归到基础语种。 */
export const pluginLanguagesOf = (manifest: PluginManifest): string[] => {
  const languages: string[] = []
  for (const provide of manifest.provides ?? []) {
    for (const language of tagsOf(provide.languages)) languages.push(baseLanguage(language))
  }
  return unique(languages)
}

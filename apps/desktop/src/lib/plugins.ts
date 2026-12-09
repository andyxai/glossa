import {
  contributions,
  pluginCategoriesOf,
  registry,
  slotCategory,
  uiRegistry,
  type SlotId,
  type UiSlotId,
} from '@glossa/core'
import { loadPluginSettings, savePluginSettings, type PluginSettings } from './settings'
import { userPluginManifest as manifestOf } from './plugin-catalog'
import { pluginUiText } from './plugin-localization'

/** 能力槽位、UI 槽位与不挂槽位的贡献资源（主题、技能、命令）。 */
export type PluginResourceSlot = SlotId | UiSlotId | 'themes' | 'skills' | 'commands'

export interface PluginResource {
  /** 持久化键：`${pluginId}/${resourceId}`。 */
  key: string
  pluginId: string
  resourceId: string
  kind: 'provider' | 'contribution' | 'theme' | 'skill' | 'command'
  slot: PluginResourceSlot
  slotLabel: string
  label: string
  /** 分组主类别；由插件声明与槽位共同决定。 */
  category: string
  /** 主类别在前，其余声明类别跟在后面，供筛选与展示。 */
  categories: string[]
  enabled: boolean
  toggleable: boolean
}

export const SLOT_LABELS: Record<PluginResourceSlot, string> = {
  'reader.format': '阅读格式',
  'reader.textFlow': '文字方向',
  'import.provider': '导入方式',
  'document.ocr': '扫描识别',
  'action.lookup': '查词',
  'action.quiz': '测验',
  'action.ask': '问答',
  'knowledge.processor': '知识处理',
  'knowledge.retriever': '检索候选',
  'knowledge.embedder': '向量化',
  'export.target': '导出格式',
  'graph.layout': '图谱布局',
  'review.scheduler': '复习调度',
  'selection.toolbar': '划词动作',
  'settings.sections': '设置分区',
  'command.palette': '命令面板',
  'home.modules': '书房模块',
  'learning.workbench': '学习工作台',
  themes: '阅读主题',
  skills: '插件技能',
  commands: '插件命令',
}

/**
 * 资源的主类别：槽位映射给出默认值；插件只声明了一个类别时以它为准，
 * 声明多个时仍按槽位归类，避免一个插件的各项能力被塞进同一个分组。
 */
const categoryOf = (pluginId: string, slot: PluginResourceSlot): string => {
  const base = slotCategory(slot)
  const declared = (() => {
    const manifest = manifestOf(pluginId)
    return manifest ? pluginCategoriesOf(manifest) : []
  })()
  if (declared.includes(base)) return base
  if (declared.length === 1) return declared[0]
  return base
}

const withCategory = (
  resource: Omit<PluginResource, 'category' | 'categories'>,
): PluginResource => {
  const category = categoryOf(resource.pluginId, resource.slot)
  const declared = (() => {
    const manifest = manifestOf(resource.pluginId)
    return manifest ? pluginCategoriesOf(manifest) : []
  })()
  const categories = [category, ...declared.filter((item) => item !== category)]
  return { ...resource, category, categories }
}

export const PROVIDER_SLOTS: SlotId[] = [
  'reader.format',
  'reader.textFlow',
  'import.provider',
  'document.ocr',
  'action.lookup',
  'action.quiz',
  'action.ask',
  'knowledge.processor',
  'knowledge.retriever',
  'knowledge.embedder',
  'export.target',
  'graph.layout',
  'review.scheduler',
]

const CONTRIBUTION_SLOTS: UiSlotId[] = [
  'selection.toolbar',
  'settings.sections',
  'command.palette',
  'home.modules',
  'learning.workbench',
]

/** 设置页自身的分区不允许关闭，否则会失去重新启用的入口。 */
const FIXED_RESOURCE_ID = 'settings.capabilities'

/** 内置 provider 的 value 不带展示名，这里补一层可读名称。 */
const BUILTIN_RESOURCE_LABELS: Record<string, string> = {
  'builtin.assistant': '内置助手',
  'builtin.quiz': '内置出题',
  'builtin.fsrs': 'FSRS 复习调度',
  'lookup.builtin': '内置词典',
  'module.feynman': '费曼学习',
  'retriever.fts': '关键词检索',
  'retriever.vector': '语义检索',
  'embedder.desktop': '本机向量化',
}

const labelOf = (value: unknown, slot: PluginResourceSlot): string | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  for (const field of ['label', 'title', 'name', 'displayName']) {
    const candidate = record[field]
    if (typeof candidate === 'string' && candidate.trim()) return candidate
  }
  if (slot === 'reader.format' && Array.isArray(record.extensions)) {
    const extensions = record.extensions
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.toUpperCase())
    if (extensions.length > 0) return extensions.join(' / ')
  }
  return undefined
}

export const pluginResourceUiLabel = (resource: PluginResource): string => {
  const manifest = manifestOf(resource.pluginId)
  const id = resource.resourceId
  const messageIds = {
    contribution: 'ui.' + id + '.title',
    theme: 'themes.' + id + '.name',
    skill: 'skills.' + id + '.displayname',
    command: 'commands.' + id + '.title',
    provider: 'export.' + id + '.label',
  }
  const isModule =
    resource.kind === 'contribution' &&
    manifest?.contributes?.modules?.some(
      (module) => module.id === id && (module.uiSlot ?? 'learning.workbench') === resource.slot,
    )
  if (isModule) return pluginUiText(manifest, `modules.${id}.title`, resource.label)
  const declaredPanel =
    resource.kind === 'contribution' &&
    manifest?.contributes?.ui?.find((item) => item.id === id && item.slot === resource.slot)
  const messageId =
    declaredPanel && declaredPanel.title === undefined ? 'plugin.name' : messageIds[resource.kind]
  return pluginUiText(manifest, messageId, resource.label)
}

export const listPluginResources = (): PluginResource[] => {
  const resources: PluginResource[] = []
  for (const slot of PROVIDER_SLOTS) {
    for (const entry of registry.listOrdered(slot)) {
      if (!entry.pluginId) continue
      resources.push(
        withCategory({
          key: `${entry.pluginId}/${entry.id}`,
          pluginId: entry.pluginId,
          resourceId: entry.id,
          kind: 'provider',
          slot,
          slotLabel: SLOT_LABELS[slot],
          label: labelOf(entry.value, slot) ?? BUILTIN_RESOURCE_LABELS[entry.id] ?? entry.id,
          enabled: entry.enabled !== false,
          toggleable: entry.id !== FIXED_RESOURCE_ID,
        }),
      )
    }
  }
  for (const slot of CONTRIBUTION_SLOTS) {
    for (const entry of uiRegistry.listOrdered(slot)) {
      if (!entry.pluginId) continue
      resources.push(
        withCategory({
          key: `${entry.pluginId}/${entry.id}`,
          pluginId: entry.pluginId,
          resourceId: entry.id,
          kind: 'contribution',
          slot,
          slotLabel: SLOT_LABELS[slot],
          label: labelOf(entry.value, slot) ?? BUILTIN_RESOURCE_LABELS[entry.id] ?? entry.id,
          enabled: entry.enabled !== false,
          toggleable: entry.id !== FIXED_RESOURCE_ID,
        }),
      )
    }
  }
  for (const entry of contributions.list('themes')) {
    if (!entry.pluginId) continue
    resources.push(
      withCategory({
        key: `${entry.pluginId}/${entry.id}`,
        pluginId: entry.pluginId,
        resourceId: entry.id,
        kind: 'theme',
        slot: 'themes',
        slotLabel: SLOT_LABELS.themes,
        label: labelOf(entry.value, 'themes') ?? entry.id,
        enabled: entry.enabled !== false,
        toggleable: true,
      }),
    )
  }
  // 技能只影响助手可见性，关闭后仍保留注册，重新启用无需重载插件。
  for (const entry of contributions.list('skills')) {
    if (!entry.pluginId) continue
    resources.push(
      withCategory({
        key: `${entry.pluginId}/${entry.id}`,
        pluginId: entry.pluginId,
        resourceId: entry.id,
        kind: 'skill',
        slot: 'skills',
        slotLabel: '插件技能',
        label: labelOf(entry.value, 'skills') ?? entry.id,
        enabled: entry.enabled !== false,
        toggleable: true,
      }),
    )
  }
  // 插件命令同上：停用只从命令面板消失，插件其余能力不受影响。
  for (const entry of contributions.list('commands')) {
    if (!entry.pluginId) continue
    resources.push(
      withCategory({
        key: `${entry.pluginId}/${entry.id}`,
        pluginId: entry.pluginId,
        resourceId: entry.id,
        kind: 'command',
        slot: 'commands',
        slotLabel: '插件命令',
        label: labelOf(entry.value, 'commands') ?? entry.id,
        enabled: entry.enabled !== false,
        toggleable: true,
      }),
    )
  }
  return resources
}

const applyOne = (resource: PluginResource, enabled: boolean): void => {
  if (resource.kind === 'provider') {
    registry.setEnabled(resource.slot as SlotId, resource.resourceId, enabled)
  } else if (resource.kind === 'contribution') {
    uiRegistry.setEnabled(resource.slot as UiSlotId, resource.resourceId, enabled)
  } else if (resource.kind === 'theme') {
    contributions.setEnabled('themes', resource.resourceId, enabled)
  } else if (resource.kind === 'skill') {
    contributions.setEnabled('skills', resource.resourceId, enabled)
  } else {
    contributions.setEnabled('commands', resource.resourceId, enabled)
  }
}

const applySettings = (settings: PluginSettings): void => {
  for (const resource of listPluginResources()) {
    if (!resource.toggleable) continue
    const next = settings.enabled[resource.key]
    if (next === undefined || next === resource.enabled) continue
    try {
      applyOne(resource, next)
    } catch {
      // 已卸载的资源保留旧偏好，等它重新注册后再生效
    }
  }
}

let cached: PluginSettings = { version: 1, enabled: {} }
let saveChain: Promise<unknown> = Promise.resolve()

export const PLUGIN_SETTINGS_CHANGED = 'glossa:plugins-changed'

const notifyChanged = (): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PLUGIN_SETTINGS_CHANGED))
  }
}

export const initializePluginSettings = async (): Promise<void> => {
  cached = await loadPluginSettings()
  applySettings(cached)
}

/** 热重载后把已缓存的启停偏好落到新注册表，无需重新读库。 */
export const reapplyPluginSettings = (): void => {
  applySettings(cached)
}

export const pluginSettings = (): PluginSettings => cached

const toggle = async (resource: PluginResource, enabled: boolean): Promise<void> => {
  if (!resource.toggleable) throw new Error('该资源不支持关闭')
  if (resource.enabled === enabled) return
  applyOne(resource, enabled)
  const next: PluginSettings = {
    version: 1,
    enabled: { ...cached.enabled, [resource.key]: enabled },
  }
  try {
    await savePluginSettings(next)
  } catch (error) {
    applyOne(resource, resource.enabled)
    throw error
  }
  cached = next
  notifyChanged()
}

/**
 * 立即切换资源启停并持久化；保存失败时回滚运行时状态。
 * 连续切换排队执行，避免并发写回互相覆盖。
 */
export const setPluginResourceEnabled = (
  resource: PluginResource,
  enabled: boolean,
): Promise<void> => {
  const run = saveChain.then(() => toggle(resource, enabled))
  saveChain = run.catch(() => undefined)
  return run
}

/** 组级启停：先改运行时状态，再一次性写回；失败时恢复本组已改动项。 */
const toggleGroup = async (resources: PluginResource[], enabled: boolean): Promise<void> => {
  const targets = resources.filter(
    (resource) => resource.toggleable && resource.enabled !== enabled,
  )
  if (targets.length === 0) return
  const applied: PluginResource[] = []
  const enabledMap = { ...cached.enabled }
  for (const resource of targets) {
    try {
      applyOne(resource, enabled)
    } catch {
      continue
    }
    applied.push(resource)
    enabledMap[resource.key] = enabled
  }
  if (applied.length === 0) return
  try {
    await savePluginSettings({ version: 1, enabled: enabledMap })
  } catch (error) {
    for (const resource of applied) {
      try {
        applyOne(resource, resource.enabled)
      } catch {
        // 注册已消失时无需回滚
      }
    }
    throw error
  }
  cached = { version: 1, enabled: enabledMap }
  notifyChanged()
}

export const setPluginResourceGroupEnabled = (
  resources: PluginResource[],
  enabled: boolean,
): Promise<void> => {
  const run = saveChain.then(() => toggleGroup(resources, enabled))
  saveChain = run.catch(() => undefined)
  return run
}

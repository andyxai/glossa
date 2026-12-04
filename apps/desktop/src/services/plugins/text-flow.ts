import {
  DEFAULT_TEXT_FLOW_PRESET,
  TEXT_FLOW_SLOT,
  detectTextDirection,
  directionForLanguageTag,
  listTextFlowPresets,
  resolveTextFlow,
  resolveTextFlowPreset,
  textFlowDeclarations,
  type TextFlowPlan,
  type TextFlowPreset,
} from '@glossa/text-flow'

export { detectTextDirection, directionForLanguageTag, resolveTextFlow }
import { savePluginSlotSettings } from './slots.ts'
import { loadPluginSlots, type SettingsScope } from '../../lib/settings'

/** 已启用的预设；全部被用户在插件设置里关掉时退回默认预设，避免方向区空白。 */
export const textFlowOptions = (): TextFlowPreset[] => {
  const presets = listTextFlowPresets()
  return presets.length > 0 ? presets : [DEFAULT_TEXT_FLOW_PRESET]
}

export const currentTextFlow = (): TextFlowPreset =>
  resolveTextFlowPreset() ?? DEFAULT_TEXT_FLOW_PRESET

export const currentTextFlowPlan = (bookDirection?: 'ltr' | 'rtl' | null): TextFlowPlan =>
  resolveTextFlow(currentTextFlow(), bookDirection)

/** 预设是否声明排版轴；只有声明了才需要在切换后重建节视图。 */
export const textFlowDeclaresAxis = (preset: TextFlowPreset): boolean =>
  textFlowDeclarations(preset) !== ''

const presetById = (id: string | undefined): TextFlowPreset | undefined => {
  if (!id) return undefined
  return textFlowOptions().find((preset) => preset.id === id)
}

/** 面板展示用：按当前作用域读取，单书未覆盖时继承全局。 */
export const textFlowSelectionFor = async (
  scope: SettingsScope,
  bookId: string | null,
): Promise<TextFlowPreset> => {
  const { global, book } = await loadPluginSlots(bookId)
  const inherited = book[TEXT_FLOW_SLOT] ?? global[TEXT_FLOW_SLOT]
  const selection = scope === 'book' && bookId ? inherited : global[TEXT_FLOW_SLOT]
  return presetById(selection?.order?.[0]) ?? textFlowOptions()[0] ?? DEFAULT_TEXT_FLOW_PRESET
}

/** 选择落到 plugins.slots 的当前作用域，随书覆盖与全局继承沿用既有规则。 */
export const saveTextFlowSelection = async (
  scope: SettingsScope,
  bookId: string | null,
  presetId: string,
): Promise<void> => {
  const { global, book } = await loadPluginSlots(bookId)
  const useBook = scope === 'book' && Boolean(bookId)
  const current = useBook ? book : global
  await savePluginSlotSettings(useBook ? (bookId as string) : 'global', {
    ...current,
    [TEXT_FLOW_SLOT]: { order: [presetId] },
  })
}

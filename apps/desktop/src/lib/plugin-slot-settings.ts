import { SLOTS, slotParameterError, type SlotId, type SlotParameterValues } from '@glossa/core'

/** 单槽位配置：order 决定解析顺序，disabled 显式排除，parameters 为用户覆盖；缺省项表示不覆盖。 */
export interface SlotSelectionSetting {
  order?: string[]
  disabled?: string[]
  /** provider id → 用户覆盖的参数值；只保存该槽位声明过的键。 */
  parameters?: Record<string, SlotParameterValues>
}

export type PluginSlotSettings = Record<string, SlotSelectionSetting>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 设置边界校验：未知槽位、未声明键、类型不符与越界值一律丢弃。 */
export const normalizePluginSlots = (value: unknown): PluginSlotSettings => {
  if (!isRecord(value)) return {}
  const ids = (raw: unknown): string[] | undefined => {
    if (!Array.isArray(raw)) return undefined
    const list = raw
      .filter(
        (item): item is string =>
          typeof item === 'string' && item.trim() !== '' && item.length <= 128,
      )
      .slice(0, 32)
    return list.length > 0 ? list : undefined
  }
  const parameters = (
    raw: unknown,
    slot: string,
  ): Record<string, SlotParameterValues> | undefined => {
    if (!isRecord(raw) || !(slot in SLOTS)) return undefined
    const result: Record<string, SlotParameterValues> = {}
    for (const [providerId, values] of Object.entries(raw).slice(0, 16)) {
      if (!providerId || providerId.length > 128 || !isRecord(values)) continue
      const clean: SlotParameterValues = {}
      for (const [key, item] of Object.entries(values).slice(0, 16)) {
        if (typeof item !== 'boolean' && typeof item !== 'number' && typeof item !== 'string') {
          continue
        }
        if (slotParameterError(slot as SlotId, key, item) !== null) continue
        clean[key] = item
      }
      if (Object.keys(clean).length > 0) result[providerId] = clean
    }
    return Object.keys(result).length > 0 ? result : undefined
  }
  const result: PluginSlotSettings = {}
  for (const [slot, selection] of Object.entries(value).slice(0, 16)) {
    if (!isRecord(selection)) continue
    const order = ids(selection.order)
    const disabled = ids(selection.disabled)
    const params = parameters(selection.parameters, slot)
    if (order || disabled || params) result[slot] = { order, disabled, parameters: params }
  }
  return result
}

import { type PluginSlotSettings, loadPluginSlots, saveSetting } from '../../lib/settings'
import { type SlotConfig, registry, SLOTS, type SlotId } from '@glossa/core'

// ---------------------------------------------------------------------------
// 槽位配置：global / book 两级持久化，读盘后灌回注册表
// ---------------------------------------------------------------------------

let currentSlotBookId: string | null = null

const toSlotSelection = (input: PluginSlotSettings): SlotConfig['global'] =>
  Object.fromEntries(
    Object.entries(input).map(([slot, selection]) => [
      slot,
      { order: selection.order, disabled: selection.disabled },
    ]),
  )

/** 全局覆盖按 provider + 参数键合并，本书逐键覆盖全局。 */
const applyParameterOverrides = (global: PluginSlotSettings, book: PluginSlotSettings): void => {
  registry.clearParameterOverrides()
  for (const slot of new Set([...Object.keys(global), ...Object.keys(book)])) {
    if (!(slot in SLOTS)) continue
    const globalProviders = global[slot]?.parameters ?? {}
    const bookProviders = book[slot]?.parameters ?? {}
    for (const providerId of new Set([
      ...Object.keys(globalProviders),
      ...Object.keys(bookProviders),
    ])) {
      registry.setParameterOverrides(slot as SlotId, providerId, {
        ...globalProviders[providerId],
        ...bookProviders[providerId],
      })
    }
  }
}

/**
 * 重新读取当前作用域的槽位配置并写入注册表。
 * bookId 缺省沿用上一次，便于设置页保存后就地生效。
 */
export async function applyPluginSlotConfig(
  bookId: string | null = currentSlotBookId,
): Promise<void> {
  currentSlotBookId = bookId
  try {
    const { global, book } = await loadPluginSlots(bookId)
    registry.setConfig({
      global: toSlotSelection(global),
      book: bookId ? toSlotSelection(book) : undefined,
    })
    applyParameterOverrides(global, bookId ? book : {})
  } catch {
    registry.setConfig({})
    registry.clearParameterOverrides()
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('glossa:plugins-changed'))
  }
}

/** scope 为 'global' 或书籍 id；写入后立即重算当前作用域的解析结果。 */
export async function savePluginSlotSettings(
  scope: string,
  value: PluginSlotSettings,
): Promise<void> {
  await saveSetting('plugins.slots', scope, value)
  await applyPluginSlotConfig(currentSlotBookId)
}

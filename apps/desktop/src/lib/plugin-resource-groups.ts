/** 类别只影响设置页分组与筛选；未知类别原样显示，便于插件先行试用。 */
export const PLUGIN_CATEGORY_LABELS: Record<string, string> = {
  'language.dictionary': '语言 · 词典',
  'language.translation': '语言 · 翻译',
  'language.explain': '语言 · 讲解',
  'learning.quiz': '学习 · 测验',
  'learning.review': '学习 · 复习',
  knowledge: '知识',
  'knowledge.graph': '知识 · 图谱',
  'reading.format': '阅读 · 格式',
  'reading.layout': '阅读 · 排版',
  import: '导入',
  'import.ocr': '导入 · 扫描识别',
  export: '导出',
  sync: '同步',
  agent: '助手',
  tool: '工具',
  'ui.theme': '界面 · 主题',
  'ui.panel': '界面 · 面板',
  'ui.reader': '界面 · 阅读',
  'ui.command': '界面 · 命令',
  'ui.home': '界面 · 书房',
}

/** 分组顺序：语言与学习在前，界面类靠后，未知类别排最后。 */
const CATEGORY_ORDER = Object.keys(PLUGIN_CATEGORY_LABELS)

export const categoryLabel = (category: string): string =>
  PLUGIN_CATEGORY_LABELS[category] ?? category

export interface PluginResourceGroup<T> {
  category: string
  label: string
  items: T[]
}

/** 按主类别分组；组内保持注册顺序（内置在前、插件按 order）。 */
export const groupResourcesByCategory = <T extends { category: string }>(
  resources: T[],
): PluginResourceGroup<T>[] => {
  const groups = new Map<string, T[]>()
  for (const resource of resources) {
    const items = groups.get(resource.category) ?? []
    items.push(resource)
    groups.set(resource.category, items)
  }
  const rank = (category: string): number => {
    const index = CATEGORY_ORDER.indexOf(category)
    return index === -1 ? CATEGORY_ORDER.length : index
  }
  return [...groups.entries()]
    .sort(([left], [right]) => rank(left) - rank(right) || left.localeCompare(right))
    .map(([category, items]) => ({ category, label: categoryLabel(category), items }))
}

export interface OllamaModelOption {
  id: string
  label: string
  /** 官方 manifest 的模型层大小。 */
  sizeBytes: number
  minRamBytes: number
  note: string
}

export const GB = 1_000_000_000

export const OLLAMA_MODEL_CATALOG: OllamaModelOption[] = [
  {
    id: 'qwen3:1.7b',
    label: 'Qwen3 1.7B',
    sizeBytes: 1.36 * GB,
    minRamBytes: 8 * GB,
    note: '轻量档，低内存机器也能跑',
  },
  {
    id: 'qwen3:4b',
    label: 'Qwen3 4B',
    sizeBytes: 2.5 * GB,
    minRamBytes: 12 * GB,
    note: '小模型里中文表现更稳',
  },
  {
    id: 'qwen3:8b',
    label: 'Qwen3 8B',
    sizeBytes: 5.23 * GB,
    minRamBytes: 16 * GB,
    note: '日常问答与章节总结的均衡档',
  },
  {
    id: 'gemma4:12b',
    label: 'Gemma 4 12B',
    sizeBytes: 7.38 * GB,
    minRamBytes: 24 * GB,
    note: '新一代通用模型，速度与质量兼顾',
  },
  {
    id: 'qwen3:14b',
    label: 'Qwen3 14B',
    sizeBytes: 9.28 * GB,
    minRamBytes: 24 * GB,
    note: '理解与总结质量更高，占用更大',
  },
  {
    id: 'qwen3:30b-a3b',
    label: 'Qwen3 30B A3B',
    sizeBytes: 18.56 * GB,
    minRamBytes: 48 * GB,
    note: '大内存首选，激活参数少、出字快',
  },
]

/** 从大到小找第一台机器放得下的模型；磁盘留 25% 余量。 */
const RECOMMENDATION_ORDER = ['qwen3:30b-a3b', 'qwen3:14b', 'qwen3:8b', 'qwen3:4b', 'qwen3:1.7b']

export function recommendModel(
  totalMemoryBytes: number,
  freeDiskBytes: number,
): OllamaModelOption | null {
  for (const id of RECOMMENDATION_ORDER) {
    const model = OLLAMA_MODEL_CATALOG.find((item) => item.id === id)
    if (!model) continue
    if (totalMemoryBytes < model.minRamBytes) continue
    if (freeDiskBytes > 0 && freeDiskBytes < model.sizeBytes * 1.25) continue
    return model
  }
  return null
}

export interface InstalledModelSummary {
  name: string
  size: number
  capabilities?: readonly string[]
}

export interface LocalModelChoice {
  id: string
  label: string
  sizeBytes: number
  note?: string
  installed: boolean
}

const isCompletionModel = (model: InstalledModelSummary): boolean =>
  !model.capabilities ||
  model.capabilities.length === 0 ||
  model.capabilities.includes('completion')

const catalogChoice = (model: OllamaModelOption, installed: boolean): LocalModelChoice => ({
  id: model.id,
  label: model.label,
  sizeBytes: model.sizeBytes,
  note: model.note,
  installed,
})

/**
 * 首次引导只给一个选择：本机已有能跑的模型就直接用最大的那个，
 * 没有再按内存和磁盘推荐目录里的模型。
 */
export function pickLocalModel(
  resources: { totalMemoryBytes: number; freeDiskBytes: number },
  installedModels: readonly InstalledModelSummary[] = [],
): LocalModelChoice | null {
  const usable = installedModels
    .filter(isCompletionModel)
    .filter((model) => model.size === 0 || model.size <= resources.totalMemoryBytes * 1.1)
    .sort((a, b) => b.size - a.size)
  const best = usable[0]
  if (best) {
    const catalog = OLLAMA_MODEL_CATALOG.find((model) => model.id === best.name)
    if (catalog) return catalogChoice(catalog, true)
    return {
      id: best.name,
      label: best.name,
      sizeBytes: best.size,
      installed: true,
    }
  }

  const recommended = recommendModel(resources.totalMemoryBytes, resources.freeDiskBytes)
  if (recommended) return catalogChoice(recommended, false)

  const fallback = [...installedModels].filter(isCompletionModel).sort((a, b) => b.size - a.size)[0]
  if (fallback) {
    const catalog = OLLAMA_MODEL_CATALOG.find((model) => model.id === fallback.name)
    if (catalog) return catalogChoice(catalog, true)
    return {
      id: fallback.name,
      label: fallback.name,
      sizeBytes: fallback.size,
      installed: true,
    }
  }
  return null
}

export function formatModelSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '未知大小'
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`
  return `${Math.round(bytes / 1_000_000)} MB`
}

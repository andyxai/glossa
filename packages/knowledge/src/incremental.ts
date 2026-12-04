/**
 * 增量编译的纯判定：变更锚点 → 受影响 wiki 页。
 * 只做计划，不读写文件；执行方按计划标记 stale 并重编。
 */

export interface WikiPageSource {
  path: string
  sourceCfis: string[]
}

export interface ChangeSet {
  /** 新增/修改的标注、笔记、章节文本或用户编辑所产生的锚点。 */
  changedCfis: string[]
  /** 章节正文或分块参数变化：无论是否命中页面，索引都要重建。 */
  textChanged: boolean
  /** 章节增删/顺序变化：页面结构整体失效。 */
  structureChanged?: boolean
}

export type IncrementalMode = 'none' | 'index_only' | 'incremental' | 'full'

export interface IncrementalPlan {
  mode: IncrementalMode
  affectedPages: string[]
  stalePages: string[]
  rebuildIndex: boolean
  reason: string
}

const normalize = (cfis: string[]): Set<string> =>
  new Set(cfis.map((cfi) => cfi.trim()).filter(Boolean))

export function planIncremental(changes: ChangeSet, pages: WikiPageSource[]): IncrementalPlan {
  if (changes.structureChanged) {
    return {
      mode: 'full',
      affectedPages: pages.map((page) => page.path),
      stalePages: pages.map((page) => page.path),
      rebuildIndex: true,
      reason: '章节结构变化，全部页面重编',
    }
  }

  const changed = normalize(changes.changedCfis)
  const affected = pages
    .filter((page) => page.sourceCfis.some((cfi) => changed.has(cfi.trim())))
    .map((page) => page.path)

  if (affected.length === 0) {
    if (changes.textChanged) {
      return {
        mode: 'index_only',
        affectedPages: [],
        stalePages: [],
        rebuildIndex: true,
        reason: '正文变化未命中现有页面，只重建索引',
      }
    }
    return {
      mode: 'none',
      affectedPages: [],
      stalePages: [],
      rebuildIndex: false,
      reason: '变更未命中任何页面',
    }
  }

  return {
    mode: 'incremental',
    affectedPages: affected,
    stalePages: affected,
    rebuildIndex: changes.textChanged,
    reason: `命中 ${affected.length} 个页面`,
  }
}

/** 把受影响页标记为 stale；其余页保持原状态。 */
export function markStale<T extends { path: string; stale: boolean }>(
  pages: T[],
  plan: IncrementalPlan,
): T[] {
  const targets = new Set(plan.stalePages)
  return pages.map((page) => ({
    ...page,
    stale: targets.has(page.path) ? true : page.stale,
  }))
}

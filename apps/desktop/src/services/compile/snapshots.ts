import { loadScopedSetting, saveSetting } from '../../lib/settings'
import { isRecord } from '../shared/value.ts'
import { listChapters } from '../../lib/api'
import { type Chapter } from '../../lib/types'

// ---------------------------------------------------------------------------
// S3-5 增量编译：变更集 → 受影响页 → 标 stale → 只重编相关章节
// ---------------------------------------------------------------------------

export interface IncrementalChanges {
  changedCfis?: string[]
  textChanged?: boolean
  structureChanged?: boolean
}

interface CompileSnapshot {
  version: 1
  savedAt: number
  /** 章节 id → 正文 sha256；编译完成时写入，供下次增量判定。 */
  chapters: Record<string, string>
  /** 可见章节按 idx 排列的 id；用于判定章节增删或重排。 */
  order: string[]
}

export async function loadCompileSnapshot(bookId: string): Promise<CompileSnapshot | null> {
  const raw = await loadScopedSetting('kb.snapshot', bookId)
  if (!isRecord(raw) || !isRecord(raw.chapters)) return null
  const chapters: Record<string, string> = {}
  for (const [id, hash] of Object.entries(raw.chapters)) {
    if (typeof hash === 'string' && hash) chapters[id] = hash
  }
  const order = Array.isArray(raw.order)
    ? raw.order.filter((id): id is string => typeof id === 'string')
    : []
  return {
    version: 1,
    savedAt: typeof raw.savedAt === 'number' ? raw.savedAt : 0,
    chapters,
    order,
  }
}

/** 全量编译记录全部章节；子集编译只更新本次纳入的章节，其余沿用旧值。 */
export async function saveCompileSnapshot(bookId: string, chapterIds?: string[]): Promise<void> {
  const [chapters, previous] = await Promise.all([
    listChapters(bookId),
    chapterIds?.length ? loadCompileSnapshot(bookId) : Promise.resolve(null),
  ])
  const visible = chapters.filter((chapter) => !chapter.hiddenFlow)
  const selected = chapterIds?.length ? new Set(chapterIds) : null
  const map: Record<string, string> = {}
  for (const chapter of visible) {
    const prior = previous?.chapters[chapter.id]
    map[chapter.id] = selected && !selected.has(chapter.id) && prior ? prior : chapter.textHash
  }
  await saveSetting('kb.snapshot', bookId, {
    version: 1,
    savedAt: Date.now(),
    chapters: map,
    order: visible.map((chapter) => chapter.id),
  } satisfies CompileSnapshot)
}

export const sameChapterText = (snapshot: CompileSnapshot, chapter: Chapter): boolean =>
  snapshot.chapters[chapter.id] === chapter.textHash

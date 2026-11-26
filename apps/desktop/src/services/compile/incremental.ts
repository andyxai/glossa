import { type IncrementalChanges, loadCompileSnapshot, sameChapterText } from './snapshots.ts'
import {
  listChapters,
  listAnnotations,
  listChunkAnchors,
  listCompileJobs,
  listWikiEdits,
  chunkContext,
  listWikiPages,
  listBooks,
  writeWikiIndex,
  readWikiFile,
  upsertWikiPage,
  isDesktop,
  listPendingWiki,
  readPendingWiki,
  getWikiPage,
  writeWikiFile,
  clearPendingWiki,
  markWikiStale,
} from '../../lib/api'
import {
  type CompileDepth,
  type IncrementalPlan,
  planIncremental,
  parseFrontMatter,
} from '@glossa/knowledge'
import { type CompileResult, runCompile } from './jobs.ts'
import { type WikiIndexSections } from '../../lib/types'
import { wikiSyncBaseline } from './publication.ts'
import { translate } from '../../lib/i18n/catalog.ts'

export interface IncrementalCheck {
  changes: IncrementalChanges
  /** 上次完成编译的时间；为空表示本书尚未编译。 */
  baselineAt: number | null
  /** 基线之后新增或修改的标注数量。 */
  annotationCount: number
  /** 正文发生变化的章节 id。 */
  changedChapterIds: string[]
  /** 上次编译后用户手改过的知识页，编译时会保留。 */
  editedPages: string[]
  /** 缺少章节指纹基线（旧版本编译），本次无法判定正文变化。 */
  snapshotMissing: boolean
}

/**
 * 用户显式触发时才收集变更：标注/笔记按更新时间，正文按指纹比对。
 * 不做后台扫描；没有已完成编译时返回空变更集。
 */
export async function collectIncrementalChanges(bookId: string): Promise<IncrementalCheck> {
  const [chapters, annotations, anchors, jobs, editedPages, snapshot] = await Promise.all([
    listChapters(bookId),
    listAnnotations(bookId),
    listChunkAnchors(bookId),
    listCompileJobs(bookId),
    listWikiEdits(bookId),
    loadCompileSnapshot(bookId),
  ])
  const visible = chapters.filter((chapter) => !chapter.hiddenFlow)
  const anchorsByChapter = new Map<string, string[]>()
  const anchorSet = new Set<string>()
  for (const anchor of anchors) {
    anchorSet.add(anchor.cfi)
    if (!anchor.chapterId) continue
    const list = anchorsByChapter.get(anchor.chapterId) ?? []
    list.push(anchor.cfi)
    anchorsByChapter.set(anchor.chapterId, list)
  }
  const chapterByIndex = new Map(visible.map((chapter) => [chapter.idx, chapter.id]))
  const baselineAt = jobs.reduce<number | null>(
    (latest, job) =>
      job.status === 'completed' && (latest === null || job.updatedAt > latest)
        ? job.updatedAt
        : latest,
    null,
  )
  if (baselineAt === null) {
    return {
      changes: { changedCfis: [], textChanged: false, structureChanged: false },
      baselineAt,
      annotationCount: 0,
      changedChapterIds: [],
      editedPages,
      snapshotMissing: true,
    }
  }

  const changedChapters = new Set<string>()
  if (snapshot) {
    for (const chapter of visible) {
      if (!sameChapterText(snapshot, chapter)) changedChapters.add(chapter.id)
    }
  }
  const order = visible.map((chapter) => chapter.id)
  const previousOrder = snapshot?.order ?? []
  // 旧快照没有 order 时无法判定结构变化，按未变化处理。
  const structureChanged =
    previousOrder.length > 0 &&
    (previousOrder.length !== order.length ||
      previousOrder.some((id, index) => id !== order[index]))

  const changedAnnotations = annotations.filter((annotation) => annotation.updatedAt > baselineAt)
  const changedCfis = new Set<string>()
  for (const annotation of changedAnnotations) {
    const context = await chunkContext(bookId, annotation.anchor ?? annotation.cfi, 0, 0)
    if (context?.cfi && anchorSet.has(context.cfi)) {
      changedCfis.add(context.cfi)
      continue
    }
    // 无法精确定位时退回所在章节，宁可多编一章也不漏页。
    const chapterId = chapterByIndex.get(annotation.section)
    if (chapterId) changedChapters.add(chapterId)
  }

  for (const chapterId of changedChapters) {
    for (const cfi of anchorsByChapter.get(chapterId) ?? []) changedCfis.add(cfi)
  }

  return {
    changes: {
      changedCfis: [...changedCfis].sort(),
      textChanged: changedChapters.size > 0,
      structureChanged,
    },
    baselineAt,
    annotationCount: changedAnnotations.length,
    changedChapterIds: [...changedChapters],
    editedPages,
    snapshotMissing: !snapshot,
  }
}

export interface IncrementalCompileInput extends IncrementalChanges {
  bookId: string
  depth?: CompileDepth
}

export interface IncrementalCompileResult {
  plan: IncrementalPlan
  staleMarked: number
  /** 实际纳入重编的章节；为空表示退回全量。 */
  chapterIds: string[]
  /** 命中页面但无法归属章节，按全量编译执行。 */
  fullFallback: boolean
  compile?: CompileResult
}

export async function previewIncrementalCompile(
  bookId: string,
  changes: IncrementalChanges,
): Promise<IncrementalPlan> {
  const pages = await listWikiPages(bookId)
  return planIncremental(
    {
      changedCfis: changes.changedCfis ?? [],
      textChanged: changes.textChanged ?? false,
      structureChanged: changes.structureChanged ?? false,
    },
    pages.map((page) => ({ path: page.path, sourceCfis: page.sourceCfis })),
  )
}

/** 页面溯源锚点 → 章节；无法归属的页面留给下一次全量编译。 */
async function chaptersForWikiPages(bookId: string, paths: string[]): Promise<string[]> {
  const targets = new Set(paths)
  if (targets.size === 0) return []
  const [pages, anchors] = await Promise.all([listWikiPages(bookId), listChunkAnchors(bookId)])
  const chapterByCfi = new Map<string, string>()
  for (const anchor of anchors) {
    if (anchor.chapterId) chapterByCfi.set(anchor.cfi, anchor.chapterId)
  }
  const chapters = new Set<string>()
  for (const page of pages) {
    if (!targets.has(page.path)) continue
    for (const cfi of page.sourceCfis) {
      const chapterId = chapterByCfi.get(cfi)
      if (chapterId) chapters.add(chapterId)
    }
  }
  return [...chapters]
}

function wikiKindOf(path: string): 'chapter' | 'concept' | 'entity' | 'relation' | null {
  if (path.startsWith('chapters/')) return 'chapter'
  if (path.startsWith('concepts/')) return 'concept'
  if (path.startsWith('entities/')) return 'entity'
  if (path.startsWith('relations/')) return 'relation'
  return null
}

/** 无引用变更只重建索引，正文页与版本保持不变。 */
async function rebuildWikiIndex(bookId: string): Promise<void> {
  const [pages, books] = await Promise.all([listWikiPages(bookId), listBooks()])
  const bookTitle = books.find((book) => book.id === bookId)?.title ?? '知识库'
  const sections: WikiIndexSections = {
    chapters: [],
    concepts: [],
    entities: [],
    relations: [],
  }
  for (const page of pages) {
    const kind = wikiKindOf(page.path)
    if (!kind) continue
    const key = `${kind}s` as keyof WikiIndexSections
    sections[key].push({ title: page.title ?? page.path, path: page.path })
  }
  const now = Date.now()
  const existing = pages.find((page) => page.path === 'index.md')
  const baseline = wikiSyncBaseline(existing)
  const outcome = await writeWikiIndex(bookId, bookTitle, sections, baseline, true)
  const indexContent = await readWikiFile(bookId, 'index.md')
  await upsertWikiPage({
    id: existing?.id ?? `${bookId}:index.md`,
    bookId,
    path: 'index.md',
    title: bookTitle,
    sourceCfis: Array.from(
      new Set(pages.filter((page) => page.path !== 'index.md').flatMap((page) => page.sourceCfis)),
    ),
    version: existing ? existing.version + 1 : 1,
    anchorsHash: existing?.anchorsHash ?? null,
    compiledAt: now,
    fileSyncedAt: outcome === 'skipped-user-edit' ? baseline : Date.now(),
    content: indexContent ?? '',
  })
}

export interface WikiConflict {
  path: string
  savedAt: number
  title: string | null
}

/** 编译时因用户手改被跳过的知识页；新编译版暂存在 .pending 目录。 */
export const listWikiConflicts = async (bookId: string): Promise<WikiConflict[]> => {
  if (!isDesktop()) return []
  const [pending, pages] = await Promise.all([listPendingWiki(bookId), listWikiPages(bookId)])
  const titleByPath = new Map(pages.map((page) => [page.path, page.title]))
  return pending.map((item) => ({
    path: item.path,
    savedAt: item.savedAt,
    title: titleByPath.get(item.path) ?? null,
  }))
}

export interface WikiConflictDetail {
  path: string
  user: string | null
  compiled: string | null
}

export const readWikiConflict = async (
  bookId: string,
  path: string,
): Promise<WikiConflictDetail> => {
  const [user, compiled] = await Promise.all([
    readWikiFile(bookId, path),
    readPendingWiki(bookId, path),
  ])
  return { path, user, compiled }
}

/** 写入最终正文后，用同一内容回写索引记录；文件与索引保持一致。 */
async function syncWikiPageRecord(bookId: string, path: string, content: string): Promise<void> {
  const existing = await getWikiPage(bookId, path)
  const { meta } = parseFrontMatter(content)
  const version =
    typeof meta.version === 'number' && Number.isFinite(meta.version)
      ? meta.version
      : (existing?.version ?? 1)
  const compiledAt =
    typeof meta.compiledAt === 'number' && Number.isFinite(meta.compiledAt)
      ? meta.compiledAt
      : (existing?.compiledAt ?? null)
  await upsertWikiPage({
    id: existing?.id ?? `${bookId}:${path}`,
    bookId,
    path,
    title: meta.title ?? existing?.title ?? null,
    sourceCfis: meta.sourceCfis.length > 0 ? meta.sourceCfis : (existing?.sourceCfis ?? []),
    version,
    anchorsHash: meta.anchorsHash ?? existing?.anchorsHash ?? null,
    compiledAt,
    fileSyncedAt: Date.now(),
    content,
  })
}

/** 采用新编译版：原用户版本进入历史版本，暂存内容写入后清空。 */
export const adoptWikiConflict = async (bookId: string, path: string): Promise<void> => {
  const compiled = await readPendingWiki(bookId, path)
  if (compiled === null) throw new Error(translate('待处理编译版已不存在，请重新编译'))
  await writeWikiFile(bookId, path, compiled, null, false)
  await syncWikiPageRecord(bookId, path, compiled)
}

/** 用户采用手动合并结果；写入后按最终正文更新索引记录。 */
export const saveWikiMerge = async (
  bookId: string,
  path: string,
  content: string,
): Promise<void> => {
  if (!content.trim()) throw new Error(translate('合并结果不能为空'))
  await writeWikiFile(bookId, path, content, null, false)
  await syncWikiPageRecord(bookId, path, content)
}

/** 保留用户版本：只丢弃本次编译结果，不写磁盘。 */
export const dismissWikiConflict = async (bookId: string, path: string): Promise<void> => {
  await clearPendingWiki(bookId, path)
}

/**
 * 执行增量编译。变更集未命中页面时不产生模型调用；
 * 命中但无法归属到章节时退回整书编译，保证产物一致。
 */
export async function runIncrementalCompile(
  input: IncrementalCompileInput,
): Promise<IncrementalCompileResult> {
  const plan = await previewIncrementalCompile(input.bookId, input)
  if (plan.mode === 'none') {
    return { plan, staleMarked: 0, chapterIds: [], fullFallback: false }
  }
  const staleMarked = plan.stalePages.length
    ? await markWikiStale(input.bookId, plan.stalePages)
    : 0
  if (plan.mode === 'index_only') {
    await rebuildWikiIndex(input.bookId)
    return { plan, staleMarked, chapterIds: [], fullFallback: false }
  }
  const chapterIds =
    plan.mode === 'full' ? undefined : await chaptersForWikiPages(input.bookId, plan.affectedPages)
  // 受影响页找不到所属章节时只能整书重编；交给 runCompile 的费用门控兜底。
  const fullFallback = plan.mode === 'full' || !chapterIds?.length
  const compile = await runCompile({
    bookId: input.bookId,
    depth: input.depth,
    chapterIds,
  })
  return {
    plan,
    staleMarked,
    chapterIds: chapterIds ?? [],
    fullFallback,
    compile,
  }
}

import {
  type NewChapterRecord,
  isDesktop,
  listChapterRecords,
  upsertChapterRecord,
  listEntities,
  upsertEntities,
  listWikiPages,
  readWikiFile,
  writeWikiFile,
  upsertWikiPage,
} from '../../lib/api'
import {
  type ResolvedRelationEndpoint,
  type ChapterRecordDraft,
  type CompileChapter,
  resolveRecordRelations,
  buildL0Records,
  recordNeedsRefresh,
  type L1ExtractPort,
  type StageBudgets,
  DEFAULT_STAGE_BUDGETS,
  promptVersionFor,
  KEYPOINT_PROMPT_VERSION,
  SPAN_RELATION_PROMPT_VERSION,
  VERIFY_PROMPT_VERSION,
  type ConceptCandidate,
  runChapterL1,
  chapterPageFromRecord,
  wikiPath,
  parseFrontMatter,
  anchorsHash,
  assembleWikiPage,
  conceptPagesFromRecords,
} from '@glossa/knowledge'
import { type NewEntityRecord } from '../../lib/types'
import { wikiSyncBaseline } from './publication.ts'

interface PreparedChapterRecord {
  record: NewChapterRecord
  endpoints: ResolvedRelationEndpoint[]
}

const toNewChapterRecord = (
  draft: ChapterRecordDraft,
  chapters: readonly CompileChapter[],
): PreparedChapterRecord => {
  const chapter = chapters.find((item) => item.id === draft.chapterId)
  const resolved = chapter
    ? resolveRecordRelations(
        draft.relations,
        draft.concepts,
        { index: chapter.index, title: chapter.title },
        chapters.map((item) => ({ index: item.index, title: item.title })),
      )
    : null
  if (resolved) {
    const dropped =
      resolved.dropped.unresolvedEndpoint +
      resolved.dropped.selfLoop +
      resolved.dropped.missingProvenance +
      resolved.dropped.missingType
    if (dropped > 0) {
      console.warn('章节记录关系部分未落库', draft.chapterId, resolved.dropped)
    }
  }
  return {
    record: {
      id: draft.id,
      bookId: draft.bookId,
      chapterId: draft.chapterId,
      recordVersion: draft.recordVersion,
      schemaVersion: draft.schemaVersion,
      status: draft.status,
      sourceHash: draft.sourceHash,
      extractVersion: draft.extractVersion,
      promptVersion: draft.promptVersion,
      model: draft.model,
      thesis: draft.thesis,
      thesisCfi: draft.thesisCfi,
      structure: draft.structure,
      keyPoints: draft.keyPoints,
      concepts: draft.concepts,
      layers: { related: draft.related },
      coverage: draft.coverage,
      contentHash: draft.contentHash,
      compiledAt: Date.now(),
      entities: draft.concepts.map((concept) => ({
        entityId: concept.entityId,
        role: concept.role,
        weight: concept.weight,
        firstCfi: concept.firstCfi ?? null,
      })),
      relations: resolved?.links ?? [],
    },
    endpoints: resolved?.endpoints ?? [],
  }
}

/**
 * 单书 L0 回填：纯代码、按 source_hash + 版本幂等。正文或契约版本没变就跳过。
 * 只补不覆盖已有实体名——L0 名称来自作者原文，不该盖掉编译产物。
 */
export async function syncChapterRecords(
  bookId: string,
  chapters: CompileChapter[],
): Promise<number> {
  if (!isDesktop() || chapters.length === 0) return 0
  const previous = new Map(
    (await listChapterRecords(bookId)).map((record) => [record.chapterId, record]),
  )
  const drafts = buildL0Records({ bookId, chapters }).filter((draft) => {
    const prior = previous.get(draft.chapterId)
    return !prior || recordNeedsRefresh(prior, draft)
  })
  if (drafts.length === 0) return 0
  const prepared = drafts.map((draft) => toNewChapterRecord(draft, chapters))
  await ensureRecordEntities(
    bookId,
    drafts,
    prepared.flatMap((item) => item.endpoints),
  )
  let written = 0
  for (const item of prepared) {
    await upsertChapterRecord(item.record)
    written += 1
  }
  return written
}

/** 记录引用的实体必须先存在（外键）；只补本书记录里还没建过的 id。 */
async function ensureRecordEntities(
  bookId: string,
  drafts: readonly ChapterRecordDraft[],
  endpoints: readonly ResolvedRelationEndpoint[] = [],
  known?: Set<string>,
): Promise<Set<string>> {
  known ??= new Set((await listEntities(bookId)).map((entity) => entity.id))
  const fresh: NewEntityRecord[] = []
  for (const draft of drafts) {
    for (const concept of draft.concepts) {
      if (known.has(concept.entityId)) continue
      known.add(concept.entityId)
      fresh.push({
        id: concept.entityId,
        canonicalName: concept.name,
        type: concept.entityId.startsWith('term:') ? 'term' : 'concept',
        description: null,
        aliases: [],
        bookId,
        firstCfi: concept.firstCfi ?? null,
        mergedInto: null,
      })
    }
  }
  for (const endpoint of endpoints) {
    if (known.has(endpoint.id)) continue
    known.add(endpoint.id)
    fresh.push({
      id: endpoint.id,
      canonicalName: endpoint.name,
      type: endpoint.type,
      description: null,
      aliases: [],
      bookId,
      firstCfi: null,
      mergedInto: null,
    })
  }
  if (fresh.length > 0) await upsertEntities(fresh)
  return known
}

export interface L1RecordSyncOptions {
  extract: L1ExtractPort
  model?: string
  signal?: AbortSignal
  budgets?: StageBudgets
}

export interface L1WrittenRecord {
  chapter: CompileChapter
  record: ChapterRecordDraft
  /** L1 关系端点是 `ch{n}:cN`，页面链接需要实体 id。 */
  endpoints: Record<string, { id: string; name: string }>
}

export interface L1RecordSyncResult {
  written: number
  calls: number
  failed: number
  records: L1WrittenRecord[]
}

/**
 * L1 回填：只跑「没记录 / 正文变了 / L1 版本落后 / 上次 partial」的章。
 * 概念清单暂用 L0 产出（core 计数按清单全量），S3 切投影后改吃编译后的归一概念。
 */
export async function syncChapterL1Records(
  bookId: string,
  chapters: CompileChapter[],
  options: L1RecordSyncOptions,
): Promise<L1RecordSyncResult> {
  const result: L1RecordSyncResult = { written: 0, calls: 0, failed: 0, records: [] }
  if (!isDesktop() || chapters.length === 0) return result
  const budgets = options.budgets ?? DEFAULT_STAGE_BUDGETS
  const expectedPrompt = promptVersionFor(
    `${KEYPOINT_PROMPT_VERSION}/${SPAN_RELATION_PROMPT_VERSION}/${VERIFY_PROMPT_VERSION}`,
    budgets,
  )
  const previous = new Map(
    (await listChapterRecords(bookId)).map((record) => [record.chapterId, record]),
  )
  const drafts = buildL0Records({ bookId, chapters })
  const chapterById = new Map(chapters.map((chapter) => [chapter.id, chapter]))
  const pending = drafts.filter((draft) => {
    const prior = previous.get(draft.chapterId)
    if (!prior) return true
    if (prior.sourceHash !== draft.sourceHash) return true
    if (prior.promptVersion !== expectedPrompt) return true
    return prior.status === 'partial' || prior.status === 'stale'
  })
  if (pending.length === 0) return result
  const knownEntities = await ensureRecordEntities(bookId, pending)
  const siblings = chapters.map((chapter) => ({ index: chapter.index, title: chapter.title }))
  for (const draft of pending) {
    if (options.signal?.aborted) break
    const chapter = chapterById.get(draft.chapterId)
    if (!chapter) continue
    const concepts: ConceptCandidate[] = draft.concepts.map((concept, position) => ({
      localId: `ch${chapter.index}:c${position + 1}`,
      name: concept.name,
      type: concept.entityId.startsWith('term:') ? 'term' : 'concept',
      aliases: [],
      definition: '',
      points: [],
      sourceCfis: concept.firstCfi ? [concept.firstCfi] : [],
      confidence: concept.weight,
    }))
    try {
      const outcome = await runChapterL1(
        {
          bookId,
          chapter,
          siblings,
          concepts,
          coreCount: concepts.length,
          recordVersion: draft.recordVersion,
          budgets,
          ...(options.model ? { model: options.model } : {}),
        },
        { extract: options.extract, ...(options.signal ? { signal: options.signal } : {}) },
      )
      result.calls += outcome.calls
      const prepared = toNewChapterRecord(outcome.record, chapters)
      await ensureRecordEntities(bookId, [], prepared.endpoints, knownEntities)
      await upsertChapterRecord(prepared.record)
      result.written += 1
      const endpoints: L1WrittenRecord['endpoints'] = {}
      concepts.forEach((concept, position) => {
        const link = draft.concepts[position]
        if (link) endpoints[concept.localId] = { id: link.entityId, name: link.name }
      })
      result.records.push({ chapter, record: outcome.record, endpoints })
    } catch (error) {
      result.failed += 1
      console.warn('L1 章记录回填失败', draft.chapterId, error)
    }
  }
  return result
}

/**
 * S3：章节页改读记录。只覆盖「有骨架（论点或关键点）」的章，其余保留编译期页面。
 * 写盘路径与编译器一致（版本、锚点 hash、用户手改保护），不绕过冲突暂存。
 */
export async function projectChapterPagesFromRecords(
  bookId: string,
  records: readonly L1WrittenRecord[],
): Promise<number> {
  if (!isDesktop() || records.length === 0) return 0
  const existingPages = new Map((await listWikiPages(bookId)).map((page) => [page.path, page]))
  let written = 0
  for (const { chapter, record, endpoints } of records) {
    const projected = chapterPageFromRecord(
      record,
      { title: chapter.title, index: chapter.index },
      {
        conceptName: (entityId) =>
          record.concepts.find((concept) => concept.entityId === entityId)?.name ?? entityId,
        resolveEndpoint: (localId) => endpoints[localId] ?? null,
      },
    )
    if (!projected) continue
    const path = wikiPath('chapter', chapter.id)
    const existing = existingPages.get(path)
    const previousContent = existing ? await readWikiFile(bookId, path) : null
    const previousBody = previousContent ? parseFrontMatter(previousContent).body : null
    const sourceCfis = [...(projected.input.sourceCfis ?? [])]
    const pageAnchors = anchorsHash(sourceCfis)
    const unchanged =
      existing !== undefined &&
      previousBody !== null &&
      previousBody.trim() === projected.body.trim() &&
      existing.anchorsHash === pageAnchors
    const version = existing ? (unchanged ? existing.version : existing.version + 1) : 1
    const content = assembleWikiPage(
      {
        title: projected.input.title,
        kind: 'chapter',
        sourceCfis,
        version,
        anchorsHash: pageAnchors,
        compiledAt: Date.now(),
        stale: false,
      },
      projected.body,
    )
    const outcome = await writeWikiFile(bookId, path, content, wikiSyncBaseline(existing), true)
    if (outcome === 'skipped-user-edit') continue
    await upsertWikiPage({
      id: existing?.id ?? `${bookId}:${path}`,
      bookId,
      path,
      title: projected.input.title,
      sourceCfis,
      version,
      anchorsHash: pageAnchors,
      compiledAt: Date.now(),
      fileSyncedAt: Date.now(),
      content,
    })
    written += 1
  }
  return written
}

/**
 * S3：非核心概念出模板页。只补没有页的实体——已有编译期模型页保持原样，
 * 避免把 core / 早期模型产物降级成模板。
 */
export async function projectConceptPagesFromRecords(
  bookId: string,
  records: readonly L1WrittenRecord[],
): Promise<{ written: number; existing: number }> {
  if (!isDesktop() || records.length === 0) return { written: 0, existing: 0 }
  const existingPages = new Map((await listWikiPages(bookId)).map((page) => [page.path, page]))
  const pages = conceptPagesFromRecords(
    records.map(({ chapter, record, endpoints }) => ({
      chapter,
      record,
      resolveEndpoint: (localId: string) => endpoints[localId] ?? null,
    })),
  )
  let written = 0
  let existing = 0
  for (const page of pages) {
    const path = wikiPath('concept', page.entityId)
    if (existingPages.has(path)) {
      existing += 1
      continue
    }
    const sourceCfis = [...(page.input.sourceCfis ?? [])]
    const pageAnchors = anchorsHash(sourceCfis)
    const content = assembleWikiPage(
      {
        title: page.name,
        kind: 'concept',
        sourceCfis,
        version: 1,
        anchorsHash: pageAnchors,
        compiledAt: Date.now(),
        stale: false,
      },
      page.body,
    )
    const outcome = await writeWikiFile(bookId, path, content, undefined, true)
    if (outcome === 'skipped-user-edit') continue
    await upsertWikiPage({
      id: `${bookId}:${path}`,
      bookId,
      path,
      title: page.name,
      sourceCfis,
      version: 1,
      anchorsHash: pageAnchors,
      compiledAt: Date.now(),
      fileSyncedAt: Date.now(),
      content,
    })
    written += 1
  }
  return { written, existing }
}

export interface BackfillRecordsOptions {
  bookId: string
  chapters: CompileChapter[]
  extract: L1ExtractPort
  model?: string
  signal?: AbortSignal
}

/**
 * 编译产物落盘后统一回填记录并切换投影。与运行时无关：默认管线与图谱编排共用，
 * 否则页面会在编译阶段被旧正文覆写，记录也只在实验运行时存在。
 */
export async function backfillChapterRecords(
  options: BackfillRecordsOptions,
): Promise<{ records: number; projected: number; conceptPages: number }> {
  const { bookId, chapters } = options
  const result = { records: 0, projected: 0, conceptPages: 0 }
  if (!isDesktop() || chapters.length === 0) return result
  try {
    await syncChapterRecords(bookId, chapters)
  } catch (error) {
    console.warn('章记录回填失败，编译继续', error)
  }
  try {
    const l1 = await syncChapterL1Records(bookId, chapters, {
      extract: options.extract,
      ...(options.model ? { model: options.model } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    })
    result.records = l1.written
    if (l1.written > 0) console.info('L1 章记录回填', l1)
    result.projected = await projectChapterPagesFromRecords(bookId, l1.records)
    result.conceptPages = (await projectConceptPagesFromRecords(bookId, l1.records)).written
    if (result.projected > 0 || result.conceptPages > 0) {
      console.info('页面改读记录', {
        projected: result.projected,
        conceptPages: result.conceptPages,
      })
    }
  } catch (error) {
    console.warn('L1 章记录回填失败，编译继续', error)
  }
  return result
}

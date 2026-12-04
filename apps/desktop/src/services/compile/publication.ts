import {
  readWikiFile,
  listConceptCards,
  listWikiPages,
  writeWikiFile,
  writeWikiIndex,
  writeWikiEntities,
  writeWikiRelations,
  compilePublish,
} from '../../lib/api'
import {
  type CompileDepth,
  type PipelineResult,
  parseFrontMatter,
  assembleWikiPage,
} from '@glossa/knowledge'
import {
  type NewWikiPage,
  type WikiIndexSections,
  type WikiEntityFile,
  type WikiRelationFile,
} from '../../lib/types'
import { events } from '@glossa/core'

function sameList(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false
  return left.every((value, index) => value === right[index])
}

/** 应用上次同步该页文件的时间；旧库没有同步列时退回编译时间。 */
export const wikiSyncBaseline = (
  page?: {
    fileSyncedAt?: number | null
    compiledAt: number | null
  } | null,
): number | null => page?.fileSyncedAt ?? page?.compiledAt ?? null

async function readWikiJson<T>(bookId: string, path: string): Promise<T[]> {
  const raw = await readWikiFile(bookId, path)
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

export async function persistCompileResult(input: {
  bookId: string
  bookTitle: string
  jobId: string
  version: number
  depth: CompileDepth
  result: PipelineResult
  /** 子集编译时保留未重编章节的实体/关系产物。 */
  merge?: boolean
}): Promise<{ written: number; skipped: number }> {
  const { bookId, bookTitle, version, result } = input
  const now = Date.now()

  const entityRecords = result.concepts.map((concept) => ({
    id: concept.entityId,
    canonicalName: concept.name,
    type: concept.type,
    description: concept.definition.trim() === '' ? null : concept.definition,
    aliases: concept.aliases,
    bookId,
    firstCfi: concept.sourceCfis[0] ?? null,
    mergedInto: null,
  }))
  // 被并入的原始实体单独落库，撤销合并时才有实体与来源可恢复。
  const mergedEntityRecords = result.concepts.flatMap((concept) =>
    concept.mergedMembers.map((member) => ({
      id: member.id,
      canonicalName: member.name,
      type: member.type,
      description: member.definition.trim() === '' ? null : member.definition,
      aliases: member.aliases,
      bookId,
      firstCfi: member.sourceCfis[0] ?? null,
      mergedInto: concept.entityId,
    })),
  )

  const priorCards = await listConceptCards(bookId)
  const cardsByEntity = new Map<string, (typeof priorCards)[number]>()
  for (const card of priorCards) {
    const current = cardsByEntity.get(card.entityId)
    if (!current || card.version > current.version) cardsByEntity.set(card.entityId, card)
  }
  const cardRecords = result.concepts.map((concept) => {
    const prior = cardsByEntity.get(concept.entityId)
    const unchanged =
      prior !== undefined &&
      prior.definition === (concept.definition || concept.name) &&
      sameList(prior.points, concept.points) &&
      sameList(prior.sourceCfis, concept.sourceCfis)
    const cardVersion = unchanged ? prior.version : (prior?.version ?? 0) + 1
    return {
      id: `${concept.entityId}@${cardVersion}`,
      entityId: concept.entityId,
      bookId,
      definition: concept.definition || concept.name,
      points: concept.points,
      sourceCfis: concept.sourceCfis,
      version: cardVersion,
    }
  })
  const relationRecords = result.relations.map((relation) => ({
    id: `rel:${relation.srcEntityId}:${relation.dstEntityId}:${relation.type}`,
    srcEntityId: relation.srcEntityId,
    dstEntityId: relation.dstEntityId,
    type: relation.type,
    weight: relation.weight,
    provenanceCfis: relation.provenanceCfis,
    version,
  }))

  const existingPages = new Map((await listWikiPages(bookId)).map((page) => [page.path, page]))
  let written = 0
  let skipped = 0
  // 文件先写、DB 后一次性提交；发布失败时文件领先于指针，重试会按同内容对齐。
  const wikiPages: NewWikiPage[] = []
  const indexSections: WikiIndexSections = {
    chapters: [],
    concepts: [],
    entities: [],
    relations: [],
  }

  for (const page of result.pages) {
    const existing = existingPages.get(page.path)
    const previousContent = existing ? await readWikiFile(bookId, page.path) : null
    const previousBody = previousContent ? parseFrontMatter(previousContent).body : null
    const unchanged =
      existing !== undefined &&
      previousBody !== null &&
      previousBody.trim() === page.body.trim() &&
      existing.anchorsHash === page.anchorsHash
    const pageVersion = existing ? (unchanged ? existing.version : existing.version + 1) : 1
    const content = assembleWikiPage(
      {
        title: page.title,
        kind: page.kind,
        sourceCfis: page.sourceCfis,
        version: pageVersion,
        anchorsHash: page.anchorsHash,
        compiledAt: now,
        stale: false,
      },
      page.body,
    )
    const baseline = wikiSyncBaseline(existing)
    const outcome = await writeWikiFile(bookId, page.path, content, baseline, true)
    if (outcome === 'skipped-user-edit') {
      skipped += 1
    } else {
      written += 1
    }
    wikiPages.push({
      id: existing?.id ?? `${bookId}:${page.path}`,
      bookId,
      path: page.path,
      title: page.title,
      sourceCfis: page.sourceCfis,
      version: outcome === 'skipped-user-edit' && existing ? existing.version : pageVersion,
      anchorsHash: page.anchorsHash,
      compiledAt: now,
      // 跳过用户手改页时磁盘内容未变，同步基线也不能推进，否则下次会覆盖用户版本。
      fileSyncedAt: outcome === 'skipped-user-edit' ? baseline : Date.now(),
      // 跳过用户手改页时磁盘内容未变，索引应保留用户可见的正文。
      content: outcome === 'skipped-user-edit' ? (previousContent ?? content) : content,
    })
    if (page.kind === 'chapter') {
      indexSections.chapters.push({ title: page.title, path: page.path })
    } else if (page.kind === 'concept') {
      indexSections.concepts.push({ title: page.title, path: page.path })
    }
  }

  // 子集编译只生成受影响页，索引必须保留其余既有页面，避免整书条目被裁掉。
  const generatedPaths = new Set(result.pages.map((page) => page.path))
  for (const existing of existingPages.values()) {
    if (generatedPaths.has(existing.path) || existing.path === 'index.md') continue
    const entry = { title: existing.title ?? existing.path, path: existing.path }
    if (existing.path.startsWith('chapters/')) indexSections.chapters.push(entry)
    else if (existing.path.startsWith('concepts/')) indexSections.concepts.push(entry)
    else if (existing.path.startsWith('entities/')) indexSections.entities.push(entry)
    else if (existing.path.startsWith('relations/')) indexSections.relations.push(entry)
  }

  const existingIndex = existingPages.get('index.md')
  const indexBaseline = wikiSyncBaseline(existingIndex)
  const indexOutcome = await writeWikiIndex(bookId, bookTitle, indexSections, indexBaseline, true)
  if (indexOutcome === 'skipped-user-edit') {
    skipped += 1
  } else {
    written += 1
  }
  const indexContent = await readWikiFile(bookId, 'index.md')
  wikiPages.push({
    id: existingIndex?.id ?? `${bookId}:index.md`,
    bookId,
    path: 'index.md',
    title: bookTitle,
    sourceCfis: Array.from(
      new Set([
        ...result.pages.flatMap((page) => page.sourceCfis),
        ...[...existingPages.values()]
          .filter((page) => page.path !== 'index.md')
          .flatMap((page) => page.sourceCfis),
      ]),
    ),
    version: existingIndex ? existingIndex.version + 1 : 1,
    anchorsHash: existingIndex?.anchorsHash ?? null,
    compiledAt: now,
    fileSyncedAt: indexOutcome === 'skipped-user-edit' ? indexBaseline : Date.now(),
    content: indexContent ?? '',
  })

  let entityFiles: WikiEntityFile[] = result.concepts.map((concept) => ({
    id: concept.entityId,
    canonicalName: concept.name,
    type: concept.type,
    aliases: concept.aliases,
    sourceCfis: concept.sourceCfis,
  }))
  let relationFiles: WikiRelationFile[] = result.relations.map((relation) => ({
    srcEntityId: relation.srcEntityId,
    dstEntityId: relation.dstEntityId,
    type: relation.type,
    weight: relation.weight,
    provenanceCfis: relation.provenanceCfis,
  }))
  if (input.merge) {
    const generatedIds = new Set(entityFiles.map((entity) => entity.id))
    const previousEntities = await readWikiJson<WikiEntityFile>(bookId, 'entities.json')
    entityFiles = [
      ...previousEntities.filter((entity) => !generatedIds.has(entity.id)),
      ...entityFiles,
    ]
    const relationKey = (relation: WikiRelationFile): string =>
      `${relation.srcEntityId}\u0000${relation.dstEntityId}\u0000${relation.type}`
    const generatedRelations = new Set(relationFiles.map(relationKey))
    const previousRelations = await readWikiJson<WikiRelationFile>(bookId, 'relations.json')
    relationFiles = [
      ...previousRelations.filter((relation) => !generatedRelations.has(relationKey(relation))),
      ...relationFiles,
    ]
  }
  await writeWikiEntities(bookId, entityFiles)
  await writeWikiRelations(bookId, relationFiles)

  await compilePublish({
    bookId,
    jobId: input.jobId,
    version,
    depth: input.depth,
    entities: [...mergedEntityRecords, ...entityRecords],
    conceptCards: cardRecords,
    relations: relationRecords,
    wikiPages,
    counts: {
      written,
      skipped,
      concepts: result.concepts.length,
      relations: result.relations.length,
      pages: result.pages.length,
    },
  })

  events.emit(
    'wiki.compiled',
    {
      bookId,
      version,
      depth: input.depth,
      written,
      skipped,
      concepts: result.concepts.length,
      relations: result.relations.length,
      pages: result.pages.length,
    },
    { bookId },
  )

  return { written, skipped }
}

import {
  type AssistantToolDeps,
  queryTokens,
  matchScore,
  rankWikiCandidates,
  selectWikiPassages,
  type AssistantWriteDeps,
  type CompileJobView,
} from '@glossa/assistant'
import {
  listChapters,
  listWikiPages,
  listAnnotations,
  readWikiFile,
  chunkContext,
  listEntities,
  listConceptCards,
  listCompileJobs,
} from '../../lib/api'
import { embeddingQueryVector } from '../../lib/embedding'
import {
  listMastery,
  enqueueReview,
  createConceptCard as createLearningConceptCard,
  updateWikiPage as updateLearningWikiPage,
  saveLearningNote,
  startLearningCompile,
} from '../../lib/learning-api'
import { translate } from '../../lib/i18n/catalog.ts'
import { listArtifacts as listSavedArtifacts } from '../../lib/artifacts'
import { type AssistantAskInput } from './contracts.ts'
import { outlineChapters, beyondBound, chapterIndexAtFraction } from './context.ts'
import { hybridSearchBook } from '../retrieval.ts'
import { runAssistantCompile } from './compile.ts'
import { assistantSessionId } from './history.ts'

export async function createAssistantToolDeps(
  input: AssistantAskInput,
): Promise<AssistantToolDeps> {
  const chapters = await listChapters(input.bookId)
  const outline = outlineChapters(chapters, input.bound)
  let wikiPages: Awaited<ReturnType<typeof listWikiPages>> | null = null

  const searchText = async (query: string, limit: number) => {
    const queryVector = await embeddingQueryVector(query)
    const { hits } = await hybridSearchBook({
      bookId: input.bookId,
      query,
      queryVector,
      limit,
      bound: input.bound,
    })
    return hits
      .filter(
        (hit) =>
          typeof hit.chapterIndex === 'number' &&
          Boolean(hit.cfi) &&
          !outline.has(hit.chapterIndex) &&
          !beyondBound(hit.chapterIndex, hit.charStart, input.bound),
      )
      .map((hit) => ({
        cfi: hit.cfi as string,
        chapterId: hit.chapterId ?? '',
        chapterIndex: hit.chapterIndex,
        text: hit.text ?? '',
      }))
  }

  const searchAnnotations = async (query: string, limit: number) => {
    const tokens = queryTokens(query)
    return (
      (await listAnnotations(input.bookId))
        .map((annotation) => ({
          annotation,
          score: matchScore(`${annotation.quote}\n${annotation.note ?? ''}`, tokens),
          chapterIndex: chapterIndexAtFraction(chapters, annotation.fraction),
        }))
        .filter(
          (item) =>
            item.score > 0 &&
            typeof item.chapterIndex === 'number' &&
            !beyondBound(item.chapterIndex, undefined, input.bound),
        )
        // 先按相关度，再按书内位置排序，避免按更新时间返回导致回答里顺序混乱。
        .sort(
          (left, right) =>
            right.score - left.score ||
            (left.chapterIndex as number) - (right.chapterIndex as number) ||
            left.annotation.fraction - right.annotation.fraction ||
            left.annotation.cfi.localeCompare(right.annotation.cfi),
        )
        .slice(0, limit)
        .map(({ annotation, chapterIndex }) => ({
          id: annotation.id,
          cfi: annotation.cfi,
          quote: annotation.quote,
          note: annotation.note ?? undefined,
          chapterIndex,
        }))
    )
  }

  const readWiki = async (path: string) => {
    const content = await readWikiFile(input.bookId, path)
    if (content === null) return null
    if (!wikiPages) wikiPages = await listWikiPages(input.bookId)
    const page = wikiPages.find((entry) => entry.path === path)
    return {
      title: page?.title ?? path,
      path,
      content,
      sourceCfis: page?.sourceCfis ?? [],
    }
  }

  /**
   * wiki 优先召回：标题初筛后只读候选页的正文。
   * 当前章读到一半时整章页可能越界，保守跳过，交给原文检索。
   */
  const searchWiki = async (query: string, limit: number) => {
    if (!wikiPages) wikiPages = await listWikiPages(input.bookId)
    const chapterIndexByTitle = new Map(
      chapters.map((chapter) => [chapter.label.trim().toLowerCase(), chapter.idx]),
    )
    const candidates = rankWikiCandidates(
      wikiPages.map((page) => ({
        path: page.path,
        title: page.title ?? undefined,
        content: '',
        sourceCfis: page.sourceCfis,
        stale: page.stale,
        chapterIndex: chapterIndexByTitle.get((page.title ?? '').trim().toLowerCase()),
      })),
      query,
      Math.max(limit * 2, 6),
    )
    if (candidates.length === 0) return []
    const loaded = await Promise.all(
      candidates.map(async (candidate) => ({
        ...candidate,
        content: (await readWikiFile(input.bookId, candidate.path)) ?? '',
      })),
    )
    const bound = input.bound
    const safe = loaded.filter(
      (page) =>
        !(
          bound &&
          typeof bound.charStart === 'number' &&
          typeof page.chapterIndex === 'number' &&
          page.chapterIndex === bound.chapterIndex
        ),
    )
    return selectWikiPassages(safe, query, {
      limit,
      maxChapterIndex: bound?.chapterIndex,
      maxChars: 1200,
    }).map((passage) => ({ ...passage, bookId: input.bookId }))
  }

  const getContext = async (cfi: string, beforeChars: number, afterChars: number) => {
    const context = await chunkContext(input.bookId, cfi, beforeChars, afterChars)
    if (!context) return null
    if (beyondBound(context.chapterIndex, context.charStart, input.bound)) return null
    return {
      cfi: context.cfi,
      chapterId: context.chapterId ?? '',
      chapterIndex: context.chapterIndex ?? undefined,
      text: context.text,
    }
  }

  const lookupConcept = async (name: string) => {
    const needle = name.trim().toLowerCase()
    const [entities, cards, masteryRows] = await Promise.all([
      listEntities(input.bookId),
      listConceptCards(input.bookId),
      listMastery({ bookId: input.bookId, limit: 1000 }),
    ])
    const masteryByEntity = new Map(masteryRows.map((row) => [row.entityId, row]))
    return entities
      .filter((entity) => {
        const canonical = entity.canonicalName.toLowerCase()
        return canonical.includes(needle) || needle.includes(canonical)
      })
      .slice(0, 8)
      .map((entity) => {
        const card = cards.find((entry) => entry.entityId === entity.id)
        const mastery = masteryByEntity.get(entity.id)
        return {
          id: entity.id,
          canonicalName: entity.canonicalName,
          type: entity.type,
          description: card?.definition,
          sourceCfis: card?.sourceCfis ?? [],
          mastery: {
            value: mastery?.value ?? null,
            confidence: mastery?.confidence ?? 0,
            state: mastery?.state ?? 'untested',
            lowConfidence: mastery?.lowConfidence ?? true,
          },
        }
      })
  }

  // 写工具：来源必须能回到原文且提到该概念；Rust 侧再校验归属并原子写审计。
  const writes: AssistantWriteDeps = {
    enqueueReview: async (entityId, ctx) => {
      const result = await enqueueReview({
        bookId: input.bookId,
        entityId,
        sessionId: input.sessionId ?? null,
        toolCallId: ctx?.toolCallId ?? null,
      })
      return {
        itemId: result.itemId,
        dueAt: result.dueAt,
        alreadyActive: result.alreadyActive,
      }
    },
    createConceptCard: async (payload, ctx) => {
      const entities = await listEntities(input.bookId)
      const entity = entities.find((item) => item.id === payload.entityId)
      if (!entity) throw new Error(translate('该概念不在当前书中，未写入概念卡'))
      const contexts = await Promise.all(
        payload.sourceCfis.map((cfi) => chunkContext(input.bookId, cfi, 0, 0)),
      )
      if (contexts.some((context) => !context)) {
        throw new Error(translate('有来源位置无法解析，未写入概念卡'))
      }
      const resolved = contexts.map((context) => context as NonNullable<typeof context>)
      if (
        resolved.some((context) =>
          beyondBound(context.chapterIndex, context.charStart, input.bound),
        )
      ) {
        throw new Error(translate('来源超出当前阅读位置，未写入概念卡'))
      }
      const needle = entity.canonicalName.trim().toLowerCase()
      if (!resolved.some((context) => context.text.toLowerCase().includes(needle))) {
        throw new Error(translate('来源段落没有提到该概念，未写入概念卡'))
      }
      const result = await createLearningConceptCard({
        bookId: input.bookId,
        entityId: payload.entityId,
        definition: payload.definition,
        points: payload.points,
        sourceCfis: payload.sourceCfis,
        sessionId: input.sessionId ?? null,
        toolCallId: ctx?.toolCallId ?? null,
      })
      return { cardId: result.cardId, version: result.version }
    },
    updateWiki: async (payload, ctx) => {
      const existing = await readWikiFile(input.bookId, payload.path)
      if (existing === null) throw new Error(translate('该知识页不存在，未修改'))
      const result = await updateLearningWikiPage({
        bookId: input.bookId,
        path: payload.path,
        content: payload.content,
        sessionId: input.sessionId ?? null,
        toolCallId: ctx?.toolCallId ?? null,
      })
      return { path: result.path, bytes: result.bytes }
    },
    saveNote: async (payload, ctx) => {
      const context = await chunkContext(input.bookId, payload.cfi, 0, 0)
      if (!context) throw new Error(translate('原文位置无法解析，未保存笔记'))
      if (beyondBound(context.chapterIndex, context.charStart, input.bound)) {
        throw new Error(translate('原文位置超出当前阅读进度，未保存笔记'))
      }
      if (!context.text.includes(payload.quote)) {
        throw new Error(translate('笔记引用的原文不在该位置，未保存笔记'))
      }
      const result = await saveLearningNote({
        bookId: input.bookId,
        cfi: payload.cfi,
        quote: payload.quote,
        note: payload.note,
        chapter: context.chapterId,
        section: context.chapterIndex,
        fraction: 0,
        sessionId: input.sessionId ?? null,
        toolCallId: ctx?.toolCallId ?? null,
      })
      return { annotationId: result.annotationId }
    },
    startCompile: async (chapterIds, ctx) => {
      const scope = chapterIds?.length ? chapterIds : undefined
      // Rust 侧再校验归属与可编译性；这里只把「整书」折算成章节数给对话用。
      const chapterCount = scope?.length ?? chapters.filter((chapter) => !chapter.hiddenFlow).length
      const result = await startLearningCompile({
        bookId: input.bookId,
        chapterIds: scope ?? null,
        sessionId: input.sessionId ?? null,
        toolCallId: ctx?.toolCallId ?? null,
      })
      void runAssistantCompile({
        bookId: input.bookId,
        chapterIds: scope,
        jobId: result.jobId,
        version: result.version,
        chapterCount,
        sessionId: input.sessionId ?? assistantSessionId(input.bookId),
        persist: input.persist !== false,
      })
      return { jobId: result.jobId, version: result.version, chapterCount }
    },
  }

  const compileStatus = async (limit: number): Promise<CompileJobView[]> => {
    const jobs = await listCompileJobs(input.bookId)
    return jobs.slice(0, limit).map((job) => {
      const checkpoint =
        job.checkpoint && typeof job.checkpoint === 'object'
          ? (job.checkpoint as Record<string, unknown>)
          : {}
      const chapterIds = Array.isArray(checkpoint.chapterIds)
        ? checkpoint.chapterIds.filter((id): id is string => typeof id === 'string')
        : []
      const counter = (key: string): number | undefined =>
        typeof checkpoint[key] === 'number' ? (checkpoint[key] as number) : undefined
      const concepts = counter('concepts')
      const relations = counter('relations')
      const needsReview = counter('needsReview')
      const discarded = counter('discarded')
      return {
        jobId: job.id,
        status: job.status,
        stage: job.stage,
        progress: job.progress,
        version: job.version,
        updatedAt: job.updatedAt,
        ...(chapterIds.length > 0 ? { chapterCount: chapterIds.length } : {}),
        ...(job.error ? { error: job.error } : {}),
        ...(concepts !== undefined ? { concepts } : {}),
        ...(relations !== undefined ? { relations } : {}),
        ...(needsReview !== undefined ? { needsReview } : {}),
        ...(discarded !== undefined ? { discarded } : {}),
      }
    })
  }

  /**
   * 已保存产物：读者在当前书可见本书归属与全库（library）归属，
   * 其他书的产物不越界。产物是插件生成材料，不进入原文证据链。
   */
  const artifacts = async (query: string | undefined, limit: number) => {
    const items = await listSavedArtifacts(200)
    const tokens = query ? queryTokens(query) : []
    return items
      .filter(
        (artifact) =>
          artifact.ownerKind === 'library' ||
          (artifact.ownerKind === 'book' && artifact.ownerId === input.bookId),
      )
      .map((artifact) => ({
        artifact,
        score:
          tokens.length === 0 ? 1 : matchScore(`${artifact.title}\n${artifact.fallback}`, tokens),
      }))
      .filter((item) => item.score > 0)
      .sort(
        (left, right) =>
          right.score - left.score || right.artifact.updatedAt - left.artifact.updatedAt,
      )
      .slice(0, limit)
      .map(({ artifact }) => ({
        id: artifact.id,
        title: artifact.title,
        kind: artifact.kind,
        revision: artifact.revision,
        freshness: artifact.freshness,
        updatedAt: artifact.updatedAt,
        text: artifact.fallback,
      }))
  }

  return {
    bookId: input.bookId,
    maxChapterIndex: input.bound?.chapterIndex,
    searchText,
    searchWiki,
    searchAnnotations,
    readWiki,
    getContext,
    lookupConcept,
    compileStatus,
    artifacts,
    writes,
  }
}

/**
 * 出题材料装配：把「当前章节 / 当前选区」变成可定位的原文片段与概念上下文。
 *
 * 只做数据搬运，不判断题目质量；质量门槛在 @glossa/learning 的 provider 里。
 * 章节没有分块索引时回退到本章标注；两样都没有则明确失败，不编造来源。
 */
import {
  chunkContext,
  listAnnotations,
  listChapterRecords,
  listChapters,
  listChunkAnchors,
  listConceptCards,
  listEntities,
} from '../../lib/api'
import { type QuizConceptMaterial, type QuizRecordMaterial, type QuizRunMaterial } from './quiz.ts'
import { translate } from '../../lib/i18n/catalog.ts'
import type { Book } from '../../lib/types'

const MAX_EXCERPTS = 6
const MAX_EXCERPT_CHARS = 1200

interface Excerpt {
  cfi: string
  text: string
}

const clip = (text: string): string => text.trim().slice(0, MAX_EXCERPT_CHARS)

const resolveConcept = (
  entities: Awaited<ReturnType<typeof listEntities>>,
  cards: Awaited<ReturnType<typeof listConceptCards>>,
  chapterCfis: ReadonlySet<string>,
  texts: readonly string[],
): QuizConceptMaterial | null => {
  const scoped = cards.filter((card) => card.sourceCfis.some((cfi) => chapterCfis.has(cfi)))
  const pool = scoped.length > 0 ? scoped : cards
  for (const card of pool) {
    const entity = entities.find((item) => item.id === card.entityId)
    if (!entity) continue
    if (scoped.length === 0 && !texts.some((text) => text.includes(entity.canonicalName))) {
      continue
    }
    return {
      entityId: entity.id,
      name: entity.canonicalName,
      definition: card.definition,
      points: card.points,
      sourceCfis: card.sourceCfis,
    }
  }
  const named = entities.find((entity) => texts.some((text) => text.includes(entity.canonicalName)))
  return named
    ? { entityId: named.id, name: named.canonicalName, definition: '', points: [] }
    : null
}

const evenPicks = <T>(items: readonly T[], count: number): T[] => {
  if (items.length <= count) return [...items]
  const step = items.length / count
  return Array.from({ length: count }, (_, index) => items[Math.floor(index * step)]).filter(
    (item): item is T => item !== undefined,
  )
}

export interface ChapterMaterialInput {
  book: Book
  chapterIndex: number
  chapterLabel?: string | null
  chapterId?: string
}

export class ChapterQuizSourceUnavailable extends Error {
  constructor() {
    super(translate('这一章还没有可定位的正文分块或标注，先在原文划线或读完本章再检验'))
  }
}

export async function buildChapterQuizMaterial(
  input: ChapterMaterialInput,
): Promise<QuizRunMaterial> {
  const [chapters, anchors, entities, cards, annotations, records] = await Promise.all([
    listChapters(input.book.id),
    listChunkAnchors(input.book.id),
    listEntities(input.book.id),
    listConceptCards(input.book.id),
    listAnnotations(input.book.id),
    listChapterRecords(input.book.id).catch(() => []),
  ])
  const chapter = input.chapterId
    ? chapters.find((item) => item.id === input.chapterId && item.idx === input.chapterIndex)
    : (chapters.find((item) => item.idx === input.chapterIndex) ??
      (input.chapterLabel ? chapters.find((item) => item.label === input.chapterLabel) : undefined))
  if (input.chapterId && !chapter) throw new ChapterQuizSourceUnavailable()

  const chapterAnchors = chapter ? anchors.filter((anchor) => anchor.chapterId === chapter.id) : []
  const picked = evenPicks(chapterAnchors, MAX_EXCERPTS)
  const contexts = await Promise.all(
    picked.map((anchor) => chunkContext(input.book.id, anchor.cfi).catch(() => null)),
  )
  const excerpts: Excerpt[] = []
  const seen = new Set<string>()
  for (const context of contexts) {
    const cfi = context?.cfi.trim()
    if (!cfi || !context?.text.trim() || context.chapterId !== chapter?.id || seen.has(cfi))
      continue
    seen.add(cfi)
    excerpts.push({ cfi, text: clip(context.text) })
  }

  if (excerpts.length === 0) {
    const scoped = annotations.filter(
      (annotation) =>
        annotation.section === (chapter?.idx ?? input.chapterIndex) &&
        annotation.cfi.trim() &&
        annotation.quote.trim(),
    )
    for (const annotation of evenPicks(scoped, MAX_EXCERPTS)) {
      const cfi = annotation.cfi.trim()
      if (seen.has(cfi)) continue
      seen.add(cfi)
      excerpts.push({ cfi, text: clip(annotation.quote) })
    }
  }

  if (excerpts.length === 0) {
    throw new ChapterQuizSourceUnavailable()
  }

  const cfis = new Set(excerpts.map((excerpt) => excerpt.cfi))
  return {
    bookId: input.book.id,
    bookTitle: input.book.title,
    chapterId: chapter?.id ?? null,
    chapterTitle: chapter?.label ?? input.chapterLabel ?? translate('当前章节'),
    concept: resolveConcept(
      entities,
      cards,
      cfis,
      excerpts.map((excerpt) => excerpt.text),
    ),
    excerpts,
    record: recordMaterial(records, chapter?.id),
  }
}

/** 只取最新一版的骨架；落库 shape 是 JSON，缺字段按空数组处理。 */
export const recordMaterial = (
  records: Awaited<ReturnType<typeof listChapterRecords>>,
  chapterId?: string,
): QuizRecordMaterial | null => {
  if (!chapterId) return null
  const record = records.find((item) => item.chapterId === chapterId)
  if (!record) return null
  const keyPoints = Array.isArray(record.keyPoints)
    ? (record.keyPoints as Array<{ id?: unknown; text?: unknown; cfi?: unknown }>)
        .filter(
          (item): item is { id: string; text: string; cfi?: string | null } =>
            typeof item?.id === 'string' && typeof item?.text === 'string',
        )
        .map((item) => ({
          id: item.id,
          text: item.text,
          cfi: typeof item.cfi === 'string' ? item.cfi : null,
        }))
    : []
  return {
    id: record.id,
    recordVersion: record.recordVersion,
    status: record.status,
    keyPoints,
  }
}

export interface SelectionMaterialInput {
  book: Book
  quote: string
  cfi: string
  blockText?: string | null
  chapterLabel?: string | null
}

export async function buildSelectionQuizMaterial(
  input: SelectionMaterialInput,
): Promise<QuizRunMaterial> {
  const [context, entities, cards] = await Promise.all([
    chunkContext(input.book.id, input.cfi).catch(() => null),
    listEntities(input.book.id),
    listConceptCards(input.book.id),
  ])
  const text = clip(context?.text || input.blockText || input.quote)
  if (!text) throw new Error(translate('选区没有可用的正文，无法出题'))
  const cfi = context?.cfi ?? input.cfi
  const excerpts = [{ cfi, text }]
  return {
    bookId: input.book.id,
    bookTitle: input.book.title,
    chapterId: context?.chapterId ?? null,
    chapterTitle: input.chapterLabel ?? translate('当前选区'),
    concept: resolveConcept(entities, cards, new Set([cfi]), [text, input.quote]),
    excerpts,
  }
}

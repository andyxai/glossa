/**
 * 记录 → 章节页投影（§3.1、S3）。
 *
 * 页面五节与记录字段一一对应：摘要=thesis、结构=key_points、关键概念=concepts、
 * 概念关系=relations、原文出处=上述 cfi 合集。记录为空（无论点且无关键点）时返回 null，
 * 由调用方回退到既有管线产物，避免骨架缺省时页面变空。
 */
import { renderChapterPage, type ChapterPageInput } from './wiki.ts'
import type { ChapterRecordDraft } from './record.ts'

export interface RecordChapterIdentity {
  title: string
  /** 0 起始的章节序号。 */
  index: number
}

export interface RecordPageOptions {
  conceptName?: (entityId: string) => string
  /** L1 关系端点用 `ch{n}:cN`，页面链接要实体 id；未提供时按端点原样。 */
  resolveEndpoint?: (localId: string) => { id: string; name: string } | null
  sourceLine?: (cfi: string) => string
}

export interface RecordChapterPage {
  input: ChapterPageInput
  body: string
}

export function chapterPageFromRecord(
  record: ChapterRecordDraft,
  chapter: RecordChapterIdentity,
  options: RecordPageOptions = {},
): RecordChapterPage | null {
  if (!record.thesis && record.keyPoints.length === 0) return null
  const endpoint = (localId: string): { id: string; name: string } => {
    const resolved = options.resolveEndpoint?.(localId)
    if (resolved) return resolved
    return { id: localId, name: localId }
  }
  const structure = record.keyPoints.map((keyPoint) => ({
    title: keyPoint.text,
    ...(keyPoint.section || keyPoint.kind
      ? {
          summary: [keyPoint.kind, keyPoint.section].filter(Boolean).join('·'),
        }
      : {}),
  }))
  const concepts = record.concepts.map((concept) => ({
    id: concept.entityId,
    name: options.conceptName?.(concept.entityId) ?? concept.name,
    ...(concept.role === 'core'
      ? {}
      : { summary: concept.role === 'support' ? '支撑概念' : '提及' }),
  }))
  const relations = record.relations.map((relation) => {
    const src = endpoint(relation.srcLocalId)
    const dst = endpoint(relation.dstLocalId)
    return { src: src.id, dst: dst.id, srcName: src.name, dstName: dst.name, type: relation.type }
  })
  const sourceCfis = unique([
    ...(record.thesisCfi ? [record.thesisCfi] : []),
    ...record.keyPoints.flatMap((keyPoint) => (keyPoint.cfi ? [keyPoint.cfi] : [])),
    ...record.concepts.flatMap((concept) => (concept.firstCfi ? [concept.firstCfi] : [])),
    ...record.relations.flatMap((relation) => relation.provenanceCfis),
  ])
  const input: ChapterPageInput = {
    id: record.chapterId,
    index: chapter.index,
    title: chapter.title,
    ...(record.thesis ? { summary: record.thesis } : {}),
    structure,
    concepts,
    relations,
    ...(sourceCfis.length > 0 ? { sourceCfis } : {}),
    ...(options.sourceLine ? { sourceLines: sourceCfis.map(options.sourceLine) } : {}),
  }
  return { input, body: renderChapterPage(input) }
}

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)]
}

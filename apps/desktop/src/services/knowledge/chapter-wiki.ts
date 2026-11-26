import { wikiPath } from '@glossa/knowledge'
import type { ChapterRecord } from '../../lib/api'
import type { Chapter, ConceptCard } from '../../lib/types'

export function chapterForWiki(
  path: string,
  chapters: readonly Chapter[],
  records: readonly ChapterRecord[],
) {
  const matches = chapters.filter(
    (chapter) => !chapter.hiddenFlow && wikiPath('chapter', chapter.id) === path,
  )
  if (matches.length > 1) return {}
  const chapter = matches.length === 1 ? matches[0] : undefined
  const recordMatches = records.filter((item) =>
    chapter ? item.chapterId === chapter.id : wikiPath('chapter', item.chapterId) === path,
  )
  return { chapter, record: recordMatches.length === 1 ? recordMatches[0] : undefined }
}

export function chapterConceptCards<T extends ConceptCard>(
  bookId: string,
  record: ChapterRecord | undefined,
  cards: readonly T[],
): T[] {
  const byEntity = new Map(
    cards.filter((card) => card.bookId === bookId).map((card) => [card.entityId, card]),
  )
  return [...new Set(record?.entities.map((link) => link.entityId))].flatMap((id) => {
    const card = byEntity.get(id)
    return card ? [card] : []
  })
}

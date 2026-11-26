import type { Annotation, Book, ConceptCard, EntitySummary } from '../../lib/types'

export const artifactBook = (
  books: Book[],
  selectedId: string,
  projectBookIds?: string[],
): Book | undefined => {
  const scoped = projectBookIds
    ? projectBookIds.flatMap((id) => books.find((book) => book.id === id) ?? [])
    : books
  return selectedId ? scoped.find((book) => book.id === selectedId) : scoped[0]
}

export async function readArtifactMaterial(
  bookId: string,
  read: {
    listConceptCards(bookId: string): Promise<ConceptCard[]>
    listAnnotations(bookId: string): Promise<Annotation[]>
    listEntities(bookId: string): Promise<EntitySummary[]>
  },
) {
  const [cards, annotations, entities] = await Promise.allSettled([
    read.listConceptCards(bookId),
    read.listAnnotations(bookId),
    read.listEntities(bookId),
  ])
  const names = new Map(
    entities.status === 'fulfilled'
      ? entities.value.map((entity) => [entity.id, entity.canonicalName])
      : [],
  )
  const latest = new Map<string, ConceptCard>()
  if (cards.status === 'fulfilled') {
    for (const card of cards.value) {
      if (card.bookId !== bookId) continue
      const previous = latest.get(card.entityId)
      if (!previous || previous.version < card.version) latest.set(card.entityId, card)
    }
  }
  return {
    bookId,
    topics: [...latest.values()]
      .filter((card) => card.definition.trim() || card.points.some((point) => point.trim()))
      .map((card) => ({
        card,
        name: names.get(card.entityId) || card.definition.trim().slice(0, 60) || card.entityId,
      })),
    annotations:
      annotations.status === 'fulfilled'
        ? annotations.value
            .filter((item) => item.bookId === bookId && (item.quote.trim() || item.note?.trim()))
            .slice(0, 20)
        : [],
    partial: [cards, annotations, entities].some((result) => result.status === 'rejected'),
  }
}

export type ArtifactMaterial = Awaited<ReturnType<typeof readArtifactMaterial>>

export function artifactSources(material: ArtifactMaterial, selectedEntityId: string | null) {
  const topic = material.topics.find(({ card }) => card.entityId === selectedEntityId)
  const card = topic?.card
  const { annotations } = material
  return {
    topic,
    annotations,
    cfi:
      card?.sourceCfis.find((cfi) => cfi.trim()) ??
      annotations.find((item) => item.cfi.trim())?.cfi,
    notes: [
      card
        ? `概念：${card.definition}\n要点：\n${card.points.map((point) => `- ${point}`).join('\n')}`
        : '',
      ...annotations.map((item) => `- ${item.quote}${item.note ? `（笔记：${item.note}）` : ''}`),
    ]
      .filter(Boolean)
      .join('\n'),
  }
}

import type { LearningSession } from './learning-api.ts'
import type { ConceptCard, EntitySummary } from './types.ts'

const legacyPrefix = 'glossa.learning.last.'
const feynmanPrefix = `${legacyPrefix}feynman.`

export const learningDraftKey = (bookId: string, entityId: string) =>
  `${legacyPrefix}${bookId}.${entityId}`

export function readLearningDraftPointer(bookId: string, entityId: string): string | null {
  try {
    return window.localStorage.getItem(learningDraftKey(bookId, entityId))
  } catch {
    return null
  }
}

export function rememberLearningDraft(session: LearningSession) {
  if (!session.bookId || !session.entityId) return
  try {
    const suffix = `${session.bookId}.${session.entityId}`
    window.localStorage.setItem(`${legacyPrefix}${suffix}`, session.id)
    if (session.kind === 'feynman') {
      window.localStorage.setItem(`${feynmanPrefix}${suffix}`, session.id)
    }
  } catch {
    // Storage can be unavailable in private browsing.
  }
}

export function forgetLearningDraft(bookId: string, entityId: string, session: LearningSession) {
  try {
    const storage = window.localStorage
    const legacy = learningDraftKey(bookId, entityId)
    const feynman = `${feynmanPrefix}${bookId}.${entityId}`
    for (const key of [legacy, feynman]) {
      if (storage.getItem(key) === session.id) storage.removeItem(key)
    }
  } catch {
    // Storage can be unavailable in private browsing.
  }
}

interface DraftPointer {
  id: string
  bookId: string
  entityId: string
}

export function listLearningDraftPointers(
  storage: Pick<Storage, 'length' | 'key' | 'getItem'>,
  bookIds: readonly string[],
  entityIds?: ReadonlySet<string>,
): DraftPointer[] {
  const pointers: DraftPointer[] = []
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (!key?.startsWith(legacyPrefix)) continue
      const prefix = key.startsWith(feynmanPrefix) ? feynmanPrefix : legacyPrefix
      const suffix = key.slice(prefix.length)
      const bookId = bookIds.find((id) => suffix.startsWith(`${id}.`))
      if (!bookId) continue
      const entityId = suffix.slice(bookId.length + 1)
      const id = storage.getItem(key)
      if (id && entityId && (!entityIds || entityIds.has(entityId))) {
        pointers.push({ id, bookId, entityId })
      }
    }
  } catch {
    // Keep any readable pointers and never remove a draft on a read failure.
  }
  return pointers
}

export const isRestorableFeynmanDraft = (
  session: LearningSession | null,
  pointer: DraftPointer,
): session is LearningSession =>
  !!session &&
  session.id === pointer.id &&
  session.kind === 'feynman' &&
  session.status !== 'completed' &&
  session.draft.trim() !== '' &&
  session.bookId === pointer.bookId &&
  session.entityId === pointer.entityId

export function learningDraftAfterClose(
  session: LearningSession | null,
  pointer: DraftPointer,
  entityExists: boolean,
): 'done' | 'ready' | 'empty' {
  if (
    !session ||
    session.id !== pointer.id ||
    session.kind !== 'feynman' ||
    session.bookId !== pointer.bookId ||
    session.entityId !== pointer.entityId
  )
    return 'empty'
  if (session.status === 'completed') return 'done'
  return entityExists && isRestorableFeynmanDraft(session, pointer) ? 'ready' : 'empty'
}

export async function readRestorableFeynmanSession(
  pointer: DraftPointer,
  read: {
    getSession(id: string): Promise<LearningSession | null>
    listBooks(): Promise<readonly { id: string }[]>
    listEntities(bookId: string): Promise<EntitySummary[]>
  },
) {
  const [session, books, entities] = await Promise.all([
    read.getSession(pointer.id),
    read.listBooks(),
    read.listEntities(pointer.bookId),
  ])
  return isRestorableFeynmanDraft(session, pointer) &&
    books.some((book) => book.id === pointer.bookId) &&
    entities.some((entity) => entity.id === pointer.entityId)
    ? session
    : null
}

export interface LearningDraft {
  id: string
  bookId: string
  concept: Pick<ConceptCard, 'entityId' | 'definition' | 'points'> & { name: string }
}

export async function findLearningDraft(
  pointers: readonly DraftPointer[],
  read: {
    getSession(id: string): Promise<LearningSession | null>
    listEntities(bookId: string): Promise<EntitySummary[]>
    listConceptCards(bookId: string): Promise<ConceptCard[]>
  },
): Promise<LearningDraft | null> {
  const responses = await Promise.allSettled(
    [...new Set(pointers.map((pointer) => pointer.id))].map((id) => read.getSession(id)),
  )
  const candidates = responses.flatMap((result) => {
    if (result.status === 'rejected') return []
    const session = result.value
    const pointer = pointers.find((entry) => isRestorableFeynmanDraft(session, entry))
    return session && pointer ? [{ session, pointer }] : []
  })
  candidates.sort((left, right) => right.session.updatedAt - left.session.updatedAt)
  const entitiesByBook = new Map<string, Promise<EntitySummary[]>>()
  for (const { pointer } of candidates) {
    const { id, bookId, entityId } = pointer
    let entities = entitiesByBook.get(bookId)
    if (!entities) {
      entities = read.listEntities(bookId).catch(() => [])
      entitiesByBook.set(bookId, entities)
    }
    const entity = (await entities).find((candidate) => candidate.id === entityId)
    if (!entity) continue
    const cards = await read.listConceptCards(bookId).catch(() => [])
    const card = cards.reduce<ConceptCard | undefined>(
      (latest, candidate) =>
        candidate.bookId === bookId &&
        candidate.entityId === entityId &&
        (!latest || candidate.version > latest.version)
          ? candidate
          : latest,
      undefined,
    )
    return {
      id,
      bookId,
      concept: {
        entityId,
        name: entity.canonicalName,
        definition: card?.definition ?? '',
        points: card?.points ?? [],
      },
    }
  }
  return null
}

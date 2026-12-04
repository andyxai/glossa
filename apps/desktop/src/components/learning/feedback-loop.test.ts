import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import type { QuizQuestionRow, RetestItemRow } from '../../lib/learning-api'
import type { Annotation, Book, ConceptCard } from '../../lib/types'
import { artifactBook, artifactSources, readArtifactMaterial } from './artifact-material.ts'
import { retestPractice, type PracticeQuestion } from './retest-practice.ts'

const book = (id: string): Book => ({
  id,
  title: id,
  author: null,
  language: null,
  format: 'epub',
  hasCover: false,
  createdAt: 0,
  lastOpenedAt: null,
  fraction: 0,
  cfi: null,
  projectId: null,
})

const card = (bookId: string, entityId: string, version: number): ConceptCard => ({
  id: `${bookId}/${entityId}/${version}`,
  bookId,
  entityId,
  definition: `definition ${entityId} v${version}`,
  points: ['key point'],
  sourceCfis: [`anchor-${entityId}`],
  version,
  stale: false,
  createdAt: 0,
  updatedAt: 0,
})

const annotation = (bookId: string): Annotation => ({
  id: `ann-${bookId}`,
  bookId,
  cfi: `annotation-${bookId}`,
  section: 0,
  fraction: 0,
  chapter: null,
  quote: 'quote',
  quotePrefix: null,
  quoteSuffix: null,
  kind: 'highlight',
  style: 'highlight',
  color: 'yellow',
  note: 'note',
  anchor: null,
  anchorKind: null,
  createdAt: 0,
  updatedAt: 0,
})

test('artifact material uses project order, the selected book and exact entity IDs', async () => {
  const books = ['outside', 'second', 'first'].map(book)
  assert.equal(artifactBook(books, '', ['first', 'second'])?.id, 'first')
  assert.equal(artifactBook(books, 'second', ['first', 'second'])?.id, 'second')
  assert.equal(artifactBook(books, 'outside', ['first', 'second']), undefined)
  assert.equal(artifactBook(books, '', []), undefined)
  assert.equal(artifactBook(books, '')?.id, 'outside')
  const calls: string[] = []
  const result = await readArtifactMaterial('first', {
    listConceptCards: async (id) => {
      calls.push(`cards:${id}`)
      return [card(id, 'a', 2), card(id, 'a', 1), card(id, 'b', 1), card('outside', 'b', 9)]
    },
    listAnnotations: async (id) => {
      calls.push(`annotations:${id}`)
      return [annotation(id), annotation('outside')]
    },
    listEntities: async (id) => {
      calls.push(`entities:${id}`)
      return ['a', 'b'].map((entityId) => ({
        id: entityId,
        canonicalName: '同名',
        type: 'concept',
      }))
    },
  })
  assert.deepEqual(calls, ['cards:first', 'annotations:first', 'entities:first'])
  assert.deepEqual(
    result.topics.map(({ card, name }) => [card.entityId, card.version, name]),
    [
      ['a', 2, '同名'],
      ['b', 1, '同名'],
    ],
  )
  assert.equal(artifactSources(result, 'a').cfi, 'anchor-a')
  const selected = artifactSources(result, 'b')
  assert.equal(selected.topic?.card.entityId, 'b')
  assert.equal(selected.cfi, 'anchor-b')
  assert.match(selected.notes, /definition b v1/)
  assert.doesNotMatch(selected.notes, /definition a/)
  assert.deepEqual(
    selected.annotations.map((item) => item.bookId),
    ['first'],
  )
})

test('artifact material from one source remains usable when the other source fails', async () => {
  const unavailable = async () => {
    throw new Error('read failed')
  }
  const annotationsOnly = await readArtifactMaterial('book', {
    listConceptCards: unavailable,
    listAnnotations: async (id) => [annotation(id)],
    listEntities: unavailable,
  })
  assert.equal(annotationsOnly.partial, true)
  assert.equal(artifactSources(annotationsOnly, '').cfi, 'annotation-book')
  assert.match(artifactSources(annotationsOnly, '').notes, /quote/)
  const cardsOnly = await readArtifactMaterial('book', {
    listConceptCards: async (id) => [card(id, 'entity', 1)],
    listAnnotations: unavailable,
    listEntities: async () => [],
  })
  assert.equal(cardsOnly.partial, true)
  assert.match(artifactSources(cardsOnly, 'entity').notes, /definition entity/)
})

const choice: PracticeQuestion = {
  id: 'original',
  type: 'single_choice',
  stem: 'Question stem',
  options: ['Choice one', 'Choice two'],
  answerIndex: 1,
  explanation: 'Hidden explanation',
  sourceCfis: ['anchor'],
}
const short: PracticeQuestion = {
  ...choice,
  id: 'short',
  type: 'short_answer',
  options: null,
  answerIndex: null,
  explanation: null,
}

const questionRow = (bookId: string, id: string, sourceCfis: string[]): QuizQuestionRow => ({
  id,
  bookId,
  sourceCfis,
  setId: 'set',
  chapterId: null,
  entityId: null,
  type: 'short_answer',
  stem: 'Question stem',
  options: null,
  answer: null,
  explanation: null,
  rubric: ['Reference point'],
  wikiPageId: null,
  wikiVersion: null,
  status: 'approved',
  createdAt: 0,
  recordId: null,
  recordVersion: null,
  keyPointId: null,
})

test('retests require a valid answer index or a usable exact-question reference', () => {
  assert.equal(retestPractice(null), null)
  assert.equal(retestPractice({ ...choice, answerIndex: 2 }), null)
  assert.equal(retestPractice(short), null)
  assert.equal(retestPractice(short, questionRow('book', 'different', [])), null)
  assert.deepEqual(retestPractice(short, questionRow('book', 'short', [])), {
    kind: 'recall',
    reference: ['Reference point'],
  })
  assert.deepEqual(retestPractice({ ...short, explanation: 'Built-in reference' }), {
    kind: 'recall',
    reference: ['Built-in reference'],
  })
})

test('SSR hides retest answers and self-ratings before recall, while successful results stay readable', async (context) => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../../../', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    esbuild: { jsx: 'automatic' },
    appType: 'custom',
  })
  context.after(() => vite.close())
  const { RetestPracticeCard } = (await vite.ssrLoadModule(
    '/src/components/learning/RetestPracticeCard.tsx',
  )) as typeof import('./RetestPracticeCard.tsx')
  const noop = () => undefined
  const item: RetestItemRow = {
    id: 'retest-id',
    entityId: 'entity',
    name: 'Concept',
    bookId: 'book',
    sourceQuestionId: 'original',
    question: choice,
    lastAnsweredAt: null,
    dueAt: 0,
    streak: 0,
    status: 'open',
    stale: false,
  }
  const render = (props: Partial<Parameters<typeof RetestPracticeCard>[0]> = {}) =>
    renderToStaticMarkup(
      createElement(RetestPracticeCard, {
        item,
        practice: retestPractice(choice),
        loading: false,
        busy: false,
        onReview: noop,
        onAnswer: noop,
        ...props,
      }),
    )
  const unanswered = render()
  assert.match(unanswered, /Original question/)
  assert.match(unanswered, /Choice two/)
  assert.match(unanswered, /disabled="">Submit answer/)
  assert.doesNotMatch(
    unanswered,
    /Hidden explanation|Reference answer|is-answer|>Incorrect<|>Correct</,
  )
  const completed = render({ result: { correct: false, message: 'Saved result' } })
  assert.match(completed, /Reference answer.*Choice two.*Hidden explanation/)
  assert.match(completed, /Incorrect.*Saved result/)
  assert.doesNotMatch(completed, /Submit answer/)
  const recall = render({
    item: { ...item, question: short },
    practice: retestPractice(short, questionRow('book', 'short', [])),
  })
  assert.match(recall, /Show answer/)
  assert.doesNotMatch(recall, /Original question|Reference point|>Incorrect<|>Correct</)
  const unavailable = render({ item: { ...item, question: null }, practice: null })
  assert.match(unavailable, /Go to regular review/)
  assert.doesNotMatch(unavailable, /Submit answer|Show answer|>Incorrect<|>Correct</)

  const invoke = context.mock.fn(
    async (_command: string, { input }: { input: { itemId: string; correct: boolean } }) => ({
      itemId: input.itemId,
      status: 'open',
      streak: 0,
      dueAt: 172800000,
      closed: false,
      mastery: null,
    }),
  )
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  context.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { __TAURI_INTERNALS__: { invoke } },
  })
  const { applyRetest } = (await vite.ssrLoadModule(
    '/src/lib/learning-api.ts',
  )) as typeof import('../../lib/learning-api.ts')
  const result = await applyRetest({ itemId: item.id, correct: false })
  assert.equal(result.dueAt, 172800000)
  assert.equal(invoke.mock.callCount(), 1)
  const [command, args] = invoke.mock.calls[0].arguments
  assert.equal(command, 'learning_retest_apply')
  assert.deepEqual(args, { input: { itemId: item.id, correct: false } })
})

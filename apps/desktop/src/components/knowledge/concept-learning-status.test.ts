import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import type { MasteryListRow, ReviewItemRow } from '../../lib/learning-api.ts'
import { readMasteryPages } from '../../lib/learning-mastery-pages.ts'
import {
  conceptLearningSnapshot,
  conceptLearningStatus,
  KNOWLEDGE_REVIEW_LIMIT,
} from './concept-learning-status.ts'

const mastery = (
  entityId: string,
  state: MasteryListRow['state'],
  value: number | null,
): MasteryListRow => ({
  entityId,
  state,
  value,
  name: 'Same title',
  entityType: 'concept',
  bookId: 'representative',
  confidence: 0.8,
  evidenceCount: 1,
  lastEvidenceAt: null,
  lowConfidence: false,
})

const review = (entityId: string, dueAt: number, bookId = 'book'): ReviewItemRow => ({
  id: entityId,
  entityId,
  dueAt,
  bookId,
  name: 'Same title',
  state: 'Review',
  intervalDays: 1,
  reps: 1,
  lapses: 0,
  paused: false,
  fsrsJson: '{}',
  mastery: null,
  masteryState: 'untested',
  confidence: 0,
})

const ok = <T>(value: T): PromiseFulfilledResult<T> => ({ status: 'fulfilled', value })
const failure: PromiseRejectedResult = { status: 'rejected', reason: 'unavailable' }

test('pages mastery until a short page, keeps book membership in the query, and propagates a rejected page', async () => {
  const calls: Array<number | undefined> = []
  const first = Array.from({ length: 250 }, (_, id) => mastery(String(id), 'weak', 20))
  const result = await readMasteryPages(
    async (query) => {
      assert.equal(query?.bookId, 'book')
      assert.equal(query.limit, 250)
      calls.push(query.offset)
      return query.offset === 0 ? first : [mastery('last', 'solid', 60)]
    },
    { bookId: 'book' },
  )
  assert.deepEqual(calls, [0, 250])
  assert.equal(result.length, 251)
  await assert.rejects(
    readMasteryPages(
      async (query) => {
        if (query?.offset === 0) return first
        throw new Error('failed page')
      },
      { bookId: 'book' },
    ),
    /failed page/,
  )
})

test('gives each entity independent mastery and due dates and does not infer pause from missing rows', ({
  mock,
}) => {
  mock.timers.enable({ apis: ['Date'], now: 10 })
  const rows = [mastery('a', 'untested', null), mastery('b', 'weak', 24)]
  const queue = [
    review('a', 10),
    review('b', 20),
    review('foreign', 0, 'other'),
    { ...review('paused', 0), paused: true },
  ]
  const data = conceptLearningSnapshot(ok(rows), ok(queue), ok(false), 'book')
  assert.equal(conceptLearningStatus(data, 'a', Date.now()).review, 'due')
  assert.equal(conceptLearningStatus(data, 'a', Date.now()).mastery?.value, null)
  assert.deepEqual(conceptLearningStatus(data, 'b', Date.now()), {
    mastery: rows[1],
    review: 'future',
    date: 20,
  })
  mock.timers.tick(10)
  assert.equal(conceptLearningStatus(data, 'b', Date.now()).review, 'due')
  for (const id of ['missing', 'foreign', 'paused']) {
    assert.deepEqual(conceptLearningStatus(data, id, Date.now()), {
      mastery: undefined,
      review: 'inactive',
    })
  }
})

test('reports unknown for missing rows at the limit or failed reads and prioritizes known global pause', () => {
  const rows = Array.from({ length: KNOWLEDGE_REVIEW_LIMIT }, (_, id) => review(String(id), 10))
  const data = conceptLearningSnapshot(failure, ok(rows), ok(false), 'book')
  assert.equal(conceptLearningStatus(data, 'missing', 10).review, 'unavailable')
  assert.deepEqual(conceptLearningStatus(data, '0', 10), {
    mastery: undefined,
    review: 'due',
    date: 10,
  })
  assert.equal(
    conceptLearningStatus(conceptLearningSnapshot(ok([]), failure, ok(false), 'book'), '0', 10)
      .review,
    'unavailable',
  )
  assert.equal(
    conceptLearningStatus(conceptLearningSnapshot(ok([]), ok(rows), failure, 'book'), '0', 10)
      .review,
    'unavailable',
  )
  assert.equal(
    conceptLearningStatus(conceptLearningSnapshot(ok([]), failure, ok(true), 'book'), '0', 10)
      .review,
    'paused',
  )
})

test('resolves wiki by canonical entity path and renders the same read-only strip without a zero for untested', async () => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../../../', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    appType: 'custom',
    esbuild: { jsx: 'automatic' },
  })
  try {
    const { ConceptLearningStatus } = (await vite.ssrLoadModule(
      '/src/components/knowledge/ConceptLearningStatus.tsx',
    )) as typeof import('./ConceptLearningStatus.tsx')
    const { entityIdForWiki } = (await vite.ssrLoadModule(
      '/src/components/knowledge/presentation.ts',
    )) as typeof import('./presentation.ts')
    const { entityWikiPath } = (await vite.ssrLoadModule(
      '/src/services/knowledge/domain.ts',
    )) as typeof import('../../services/knowledge/domain.ts')
    const { setActiveUiLocale } = (await vite.ssrLoadModule(
      '/src/lib/language.ts',
    )) as typeof import('../../lib/language.ts')
    setActiveUiLocale('en')
    const ids = new Set(['a', 'b'])
    const wikiId = entityIdForWiki(entityWikiPath('a'), ids)
    assert.equal(wikiId, 'a')
    assert.equal(entityIdForWiki(entityWikiPath('b'), ids), 'b')
    assert.equal(entityIdForWiki(entityWikiPath('foreign'), ids), undefined)
    assert.equal(entityIdForWiki('chapters/a.md', ids), undefined)
    assert.equal(entityIdForWiki('index.md', ids), undefined)
    assert.equal(entityIdForWiki('a', ids), undefined)
    const snapshot = conceptLearningSnapshot(
      ok([mastery('a', 'untested', 0)]),
      ok([]),
      ok(false),
      'book',
    )
    const card = renderToStaticMarkup(
      createElement(ConceptLearningStatus, { entityId: 'a', snapshot }),
    )
    assert.equal(
      card,
      renderToStaticMarkup(createElement(ConceptLearningStatus, { entityId: wikiId!, snapshot })),
    )
    assert.match(card, /Untested/)
    assert.match(card, /Not in active review/)
    assert.doesNotMatch(card, /Mastery 0|<button/)
    assert.equal(
      renderToStaticMarkup(createElement(ConceptLearningStatus, { entityId: 'a', snapshot: null })),
      '',
    )
  } finally {
    await vite.close()
  }
})

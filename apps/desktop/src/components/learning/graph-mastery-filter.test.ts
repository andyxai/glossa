import assert from 'node:assert/strict'
import test from 'node:test'
import { neighborhoodIds } from '../../services/learning/public.ts'
import type { LearningGraph, LearningGraphNode } from '../../services/learning/public.ts'
import { isBookLearningEvent, learningRefresh } from '../../lib/learning-refresh.ts'
import {
  filterGraphByMastery,
  filterGraphByScope,
  foldGraphByProgress,
  isClusteredMasteryGraph,
} from './graph-mastery-filter.ts'

const node = (
  id: string,
  kind: LearningGraphNode['kind'],
  state: LearningGraphNode['state'],
  bookId = 'A',
  sourceCfi: string | null = null,
): LearningGraphNode => ({
  id,
  kind,
  state,
  bookId,
  sourceCfi,
  label: id,
  mastery: null,
  entityType: 'concept',
  confidence: 0,
  degree: 1,
})

const graph: LearningGraph = {
  nodes: [
    node('bookA', 'book', 'untested'),
    node('bookB', 'book', 'untested', 'B'),
    node('topic', 'topic', 'weak'),
    node('weak', 'concept', 'weak', 'A', 'epubcfi(/6/2!/4)'),
    node('future', 'concept', 'weak', 'A', 'epubcfi(/6/4!/4)'),
    node('solid', 'concept', 'solid', 'A', 'epubcfi(/6/2!/6)'),
    node('external', 'concept', 'weak', 'B'),
    node('indirect', 'topic', 'weak'),
  ],
  edges: [
    ['bookA', 'topic'],
    ['topic', 'weak'],
    ['bookA', 'weak'],
    ['topic', 'future'],
    ['weak', 'solid'],
    ['weak', 'future'],
    ['bookB', 'external'],
    ['topic', 'indirect'],
  ].map(([from, to]) => ({ id: `${from}:${to}`, from, to, kind: 'contains', weight: 1 })),
  clustered: false,
  truncated: false,
  totalConcepts: 4,
}

test('all keeps the original graph, one state retains just direct book and topic context, and empty can reset', () => {
  assert.equal(filterGraphByMastery(graph, 'all'), graph)
  const weak = filterGraphByMastery(graph, 'weak')
  assert.deepEqual(
    weak.nodes.map((row) => row.id),
    ['bookA', 'bookB', 'topic', 'weak', 'future', 'external'],
  )
  assert.ok(
    weak.edges.every(
      ({ from, to }) =>
        weak.nodes.some((row) => row.id === from) && weak.nodes.some((row) => row.id === to),
    ),
  )
  assert.deepEqual(filterGraphByMastery(graph, 'mastered').nodes, [])
  assert.equal(filterGraphByMastery(graph, 'all').nodes.length, 8)
  for (const state of ['untested', 'learning', 'solid', 'mastered'] as const) {
    assert.ok(
      filterGraphByMastery(graph, state).nodes.every(
        (row) => row.kind !== 'concept' || row.state === state,
      ),
    )
  }
})

test('book and domain ranges plus progress folding precede filtering and neighborhood traversal', () => {
  for (const scope of [
    { kind: 'book', id: 'A' },
    { kind: 'domain', id: 'domain', bookIds: ['A'] },
  ] as const) {
    const books = filterGraphByScope(graph, { ...scope, bookIds: ['A'] })
    const { graph: unfolded, foldedCount } = foldGraphByProgress(books, 0, 'A')
    const filtered = filterGraphByMastery(unfolded, 'weak')
    assert.equal(foldedCount, 1)
    assert.deepEqual(
      filtered.nodes.map((row) => row.id),
      ['bookA', 'topic', 'weak'],
    )
    assert.deepEqual(
      neighborhoodIds(filtered.nodes, filtered.edges, 'weak'),
      new Set(['weak', 'topic', 'bookA']),
    )
  }
  assert.deepEqual(filterGraphByScope(graph, { kind: 'domain', id: 'empty' }).nodes, [])
})

test('disables filtering for aggregate clusters and does not interpret a weak topic as a weak concept', () => {
  const cluster = {
    ...graph,
    clustered: true,
    nodes: graph.nodes.filter((row) => row.kind !== 'concept'),
    edges: [],
  }
  assert.equal(isClusteredMasteryGraph(cluster), true)
  assert.equal(filterGraphByMastery(cluster, 'weak'), cluster)
  assert.equal(isClusteredMasteryGraph({ ...cluster, clustered: false }), false)
  assert.deepEqual(filterGraphByMastery({ ...cluster, clustered: false }, 'weak').nodes, [])
})

test('refresh events match the book, shared entity, or missing book and ignore unrelated book events', () => {
  const event = { topic: 'mastery.changed', at: 0, payload: { entityId: 'weak' } }
  const entities = new Set(['weak'])
  for (const bookId of ['A', 'B', null]) {
    assert.equal(isBookLearningEvent({ ...event, bookId }, 'A', entities), true)
  }
  assert.equal(
    isBookLearningEvent({ ...event, bookId: 'B', payload: { entityId: 'outside' } }, 'A', entities),
    false,
  )
})

test('coalesces events, discards stale and disposed requests, and keeps the last successful graph on failure', async ({
  mock,
}) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const pending: Array<{ resolve(value: string): void; reject(error: Error): void }> = []
  let shown = 'previous'
  let error: unknown
  const refresh = learningRefresh(
    () => new Promise<string>((resolve, reject) => pending.push({ resolve, reject })),
    (value) => {
      shown = value
      error = null
    },
    (cause) => {
      error = cause
    },
  )
  const old = refresh.readNow()
  refresh.schedule()
  refresh.schedule()
  mock.timers.tick(99)
  assert.equal(pending.length, 1)
  pending[0].resolve('old response')
  await old
  assert.equal(shown, 'previous')
  mock.timers.tick(1)
  assert.equal(pending.length, 2)
  pending[1].reject(new Error('refresh failed'))
  await Promise.resolve()
  assert.equal(shown, 'previous')
  assert.match(String(error), /refresh failed/)
  const retry = refresh.readNow()
  pending[2].resolve('updated')
  await retry
  assert.equal(shown, 'updated')
  assert.equal(error, null)
  const oldBook = refresh.readNow()
  refresh.schedule()
  refresh.dispose()
  pending[3].resolve('old book')
  await oldBook
  mock.timers.tick(100)
  assert.equal(pending.length, 4)
  assert.equal(shown, 'updated')
})

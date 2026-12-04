import assert from 'node:assert/strict'
import test from 'node:test'
import type { LearningSession, MasteryListRow, ReviewItemRow } from '../../lib/learning-api.ts'
import type { ConceptCard } from '../../lib/types.ts'
import {
  findLearningDraft,
  learningDraftAfterClose,
  listLearningDraftPointers,
  readRestorableFeynmanSession,
} from '../../lib/learning-draft-pointers.ts'
import { describeWorkbench, selectWorkbenchModule } from '../../lib/workbench-modules.ts'
import { firstTodayAction, todayProject, weakestToday } from './today-learning-plan.ts'

const row = (
  entityId: string,
  value: number | null,
  state: MasteryListRow['state'] = 'weak',
): MasteryListRow => ({
  entityId,
  value,
  name: entityId,
  entityType: 'concept',
  bookId: 'representative',
  confidence: 0.8,
  state,
  evidenceCount: 1,
  lastEvidenceAt: null,
  lowConfidence: false,
})

test('starts at the first active project with due reviews, then pending chapters, then any active project', () => {
  const rows = [
    { id: 'archive', status: 'archived', due: 4, pendingChecks: 0 },
    { id: 'first', status: 'active', due: 0, pendingChecks: 0 },
    { id: 'pending', status: 'active', due: 0, pendingChecks: 3 },
    { id: 'due-first', status: 'active', due: 1, pendingChecks: 0 },
    { id: 'due-more', status: 'active', due: 4, pendingChecks: 2 },
  ] as const
  assert.equal(todayProject(rows)?.id, 'due-first')
  assert.equal(todayProject(rows.slice(0, 3))?.id, 'pending')
  assert.equal(todayProject(rows.slice(0, 2))?.id, 'first')
  assert.equal(todayProject(rows.slice(0, 1)), undefined)
})

test('offers exactly the first actionable step and skips unavailable or paused reviews', () => {
  const steps = [
    { id: 'review', status: 'ready' },
    { id: 'weak', status: 'ready' },
    { id: 'draft', status: 'ready' },
  ] as const
  assert.equal(firstTodayAction(steps), 'review')
  assert.equal(
    firstTodayAction([{ id: 'review', status: 'loading' }, ...steps.slice(1)]),
    undefined,
  )
  for (const status of ['done', 'paused', 'empty', 'unavailable'] as const) {
    assert.equal(firstTodayAction([{ id: 'review', status }, ...steps.slice(1)]), 'weak')
  }
  assert.equal(firstTodayAction([{ id: 'weak', status: 'done' }, steps[2]]), 'draft')
  assert.equal(firstTodayAction([{ id: 'draft', status: 'empty' }]), undefined)
})

test('dedupes selected reviews and merged concepts, and intersects entity and book scope', () => {
  const local = {
    bookId: 'B',
    rows: [
      row('merged', 2),
      row('due', 1),
      row('x', 3),
      row('y', 3),
      row('unscored', null),
      row('solid', 0, 'solid'),
    ],
  }
  const duplicate = { bookId: 'C', rows: [row('merged', 2), row('outside', 0)] }
  const entityIds = new Set(['merged', 'due', 'x', 'y', 'unscored', 'solid'])
  const reviewCards = [{ entityId: 'due' }] as ReviewItemRow[]
  assert.equal(weakestToday({ sources: [local, duplicate], entityIds, reviewCards })?.bookId, 'B')
  assert.equal(weakestToday({ sources: [local], entityIds, reviewCards })?.entityId, 'merged')
  assert.equal(weakestToday({ sources: [duplicate], entityIds, reviewCards })?.bookId, 'C')
  assert.equal(
    weakestToday({ sources: [local], entityIds: new Set(['x', 'y']), reviewCards })?.entityId,
    'x',
  )
  assert.equal(weakestToday({ sources: [], entityIds, reviewCards }), null)
  assert.equal(weakestToday({ sources: [local], entityIds, reviewCards: [] })?.entityId, 'due')
})

const session = (id: string, patch: Partial<LearningSession> = {}): LearningSession => ({
  id,
  kind: 'feynman',
  status: 'active',
  bookId: 'B',
  entityId: 'concept',
  draft: 'A saved explanation.',
  createdAt: 0,
  updatedAt: 0,
  completedAt: null,
  promptVersion: 1,
  rubricVersion: 1,
  model: null,
  outputPath: null,
  coverage: {},
  turns: [],
  ...patch,
})

const entity = { id: 'concept', canonicalName: 'Concept', type: 'concept' }

test('reads only matching pointers, dedupes their session reads, and chooses the newest valid local draft', async () => {
  const keys = new Map([
    ['glossa.learning.last.B.concept', 'old'],
    ['glossa.learning.last.feynman.B.concept', 'new'],
    ['glossa.learning.last.feynman.B.deleted', 'deleted'],
    ['glossa.learning.last.B.empty', 'empty'],
    ['glossa.learning.last.B.completed', 'completed'],
    ['glossa.learning.last.B.failed', 'failed'],
    ['glossa.learning.last.B.wrong', 'wrong'],
    ['glossa.learning.last.B.socratic', 'socratic'],
    ['glossa.learning.last.B.missing', 'missing'],
    ['glossa.learning.last.C.concept', 'out-of-book'],
    ['glossa.learning.last.B.outside', 'out-of-domain'],
  ])
  const scope = new Set([
    'concept',
    'deleted',
    'empty',
    'completed',
    'failed',
    'wrong',
    'socratic',
    'missing',
  ])
  const pointers = listLearningDraftPointers(
    {
      length: keys.size,
      key: (index) => [...keys.keys()][index] ?? null,
      getItem: (key) => keys.get(key) ?? null,
    },
    ['B'],
    scope,
  )
  const history = new Map([
    ['old', session('old', { updatedAt: 1 })],
    ['new', session('new', { updatedAt: 2 })],
    ['deleted', session('deleted', { updatedAt: 3, entityId: 'deleted' })],
    ['empty', session('empty', { updatedAt: 4, entityId: 'empty', draft: '  ' })],
    [
      'completed',
      session('completed', { updatedAt: 6, entityId: 'completed', status: 'completed' }),
    ],
    ['wrong', session('wrong', { updatedAt: 7, bookId: 'C', entityId: 'wrong' })],
    ['socratic', session('socratic', { updatedAt: 8, entityId: 'socratic', kind: 'socratic' })],
  ])
  const calls: string[] = []
  const read = {
    getSession: async (id: string) => {
      calls.push(id)
      if (id === 'failed') throw new Error('read failed')
      return history.get(id) ?? null
    },
    listEntities: async () => [entity],
    listConceptCards: async () =>
      [
        { entityId: 'concept', bookId: 'B', version: 1, definition: 'older', points: [] },
        { entityId: 'concept', bookId: 'B', version: 2, definition: 'latest', points: ['point'] },
        { entityId: 'concept', bookId: 'C', version: 3, definition: 'foreign', points: [] },
      ] as ConceptCard[],
  }
  const valid = pointers.find((entry) => entry.id === 'new')!
  assert.deepEqual(await findLearningDraft([...pointers, valid], read), {
    id: 'new',
    bookId: 'B',
    concept: { entityId: 'concept', name: 'Concept', definition: 'latest', points: ['point'] },
  })
  assert.equal(calls.filter((id) => id === 'new').length, 1)
  assert.ok(!calls.some((id) => id.startsWith('out-')))
  assert.equal(
    await findLearningDraft(
      pointers.filter((entry) => !['old', 'new'].includes(entry.id)),
      read,
    ),
    null,
  )
  assert.deepEqual(
    (await findLearningDraft([valid], { ...read, listConceptCards: async () => [] }))?.concept,
    { entityId: 'concept', name: 'Concept', definition: '', points: [] },
  )
})

test('directly restores with reads only, and rejects completed, missing-book, and missing-entity sessions', async () => {
  const pointer = { id: 's', bookId: 'B', entityId: 'concept' }
  const calls: string[] = []
  const read = {
    getSession: async (id: string) => {
      calls.push(`session:${id}`)
      return session(id)
    },
    listBooks: async () => {
      calls.push('books')
      return [{ id: 'B' }]
    },
    listEntities: async (id: string) => {
      calls.push(`entities:${id}`)
      return [entity]
    },
  }
  assert.equal((await readRestorableFeynmanSession(pointer, read))?.draft, 'A saved explanation.')
  assert.deepEqual(calls, ['session:s', 'books', 'entities:B'])
  assert.equal(
    await readRestorableFeynmanSession(pointer, { ...read, listBooks: async () => [] }),
    null,
  )
  assert.equal(
    await readRestorableFeynmanSession(pointer, { ...read, listEntities: async () => [] }),
    null,
  )
  assert.equal(
    await readRestorableFeynmanSession(pointer, {
      ...read,
      getSession: async () => session('s', { status: 'completed' }),
    }),
    null,
  )
})

test('after closing the workbench, only completion of that same explanation finishes the step', () => {
  const pointer = { id: 's', bookId: 'B', entityId: 'concept' }
  assert.equal(learningDraftAfterClose(session('s'), pointer, true), 'ready')
  assert.equal(learningDraftAfterClose(session('s'), pointer, false), 'empty')
  assert.equal(learningDraftAfterClose(session('s', { draft: ' ' }), pointer, true), 'empty')
  assert.equal(
    learningDraftAfterClose(session('s', { status: 'completed' }), pointer, true),
    'done',
  )
  assert.equal(
    learningDraftAfterClose(session('another', { status: 'completed' }), pointer, true),
    'empty',
  )
  assert.equal(learningDraftAfterClose(null, pointer, true), 'empty')
})

test('an enabled third-party frame is still selectable but is no substitute for the built-in draft tool', () => {
  const frame = {
    id: 'extension',
    value: {
      kind: 'frame',
      pluginId: 'p',
      version: '1',
      entry: 'index.html',
      title: 'Extension',
      manifest: {},
    },
  }
  const host = { id: 'builtin', value: { kind: 'host', moduleId: 'builtin', render: () => null } }
  assert.equal(
    describeWorkbench([frame]).some((module) => module.id === host.id && module.kind === 'host'),
    false,
  )
  const modules = describeWorkbench([frame, host])
  assert.equal(selectWorkbenchModule(modules, host.id, null), host.id)
  assert.equal(selectWorkbenchModule(modules, host.id, frame.id), frame.id)
})

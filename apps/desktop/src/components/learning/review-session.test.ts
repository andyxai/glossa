import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { registry } from '@glossa/core'
import { createBuiltinReviewScheduler } from '@glossa/learning'
import type { ReviewApplyInput, ReviewItemRow } from '../../lib/learning-api.ts'
import {
  currentReviewCard,
  interleaveReviewCards,
  scopeReviewQueue,
  startReviewSession,
  writeReviewCard,
} from './review-session.ts'

const card = (id: string, bookId: string | null = id[0], dueAt = 10): ReviewItemRow => ({
  id,
  entityId: id,
  name: id,
  bookId,
  dueAt,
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

test('interleaves from the input head, preserves book order, and treats unassigned cards as one book', () => {
  assert.deepEqual(
    interleaveReviewCards([card('A1'), card('A2'), card('B1'), card('B2')]).map((row) => row.id),
    ['A1', 'B1', 'A2', 'B2'],
  )
  assert.deepEqual(
    interleaveReviewCards([card('N1', null), card('N2', null), card('A1')]).map((row) => row.id),
    ['N1', 'A1', 'N2'],
  )
  const singleBook = [card('A3'), card('A1'), card('A2')]
  assert.deepEqual(interleaveReviewCards(singleBook), singleBook)
})

test('uses one time for due eligibility and truncates before interleaving', ({ mock }) => {
  mock.timers.enable({ apis: ['Date'], now: 10 })
  const rows = [card('A1'), card('A2'), card('A3'), card('B1')]
  assert.deepEqual(startReviewSession(rows, 3, false, Date.now())?.ids, ['A1', 'A2', 'A3'])
  assert.equal(startReviewSession(rows, 3, true, Date.now()), null)
  assert.equal(startReviewSession([], 3, false, Date.now()), null)
  const due = [{ ...card('B1'), paused: true }, card('A1', 'A', 11)]
  assert.equal(startReviewSession(due, 1, false, Date.now()), null)
  mock.timers.tick(1)
  assert.deepEqual(startReviewSession(due, 1, false, Date.now())?.ids, ['A1'])
})

test('rates the frozen current card exactly once, leaves the next card after a short or failed refresh, and skips a paused card', async () => {
  const rows = [card('A1'), card('A2'), card('B1')]
  const session = startReviewSession(rows, 3, false, 10)!
  const pending = { current: false }
  const written: string[] = []
  let finish!: () => void
  const commit = writeReviewCard(session, 'A1', 'rated', pending, (row) => {
    written.push(`rate:${row.id}`)
    return new Promise<void>((resolve) => {
      finish = resolve
    })
  })
  assert.equal(
    await writeReviewCard(session, 'A1', 'rated', pending, async () => assert.fail()),
    null,
  )
  finish()
  const next = (await commit)!
  const shorterQueue = [card('A2')]
  assert.deepEqual(startReviewSession(shorterQueue, 3, false, 10)?.ids, ['A2'])
  await assert.rejects(async () => {
    throw new Error('refresh failed')
  }, /refresh failed/)
  assert.equal(currentReviewCard(next)?.id, 'B1')
  assert.equal(await writeReviewCard(next, 'A1', 'rated', pending, async () => assert.fail()), null)
  const last = (await writeReviewCard(next, 'B1', 'paused', pending, async (row) => {
    written.push(`pause:${row.id}`)
  }))!
  assert.equal(last.reviewed, 1)
  assert.equal(currentReviewCard(last)?.id, 'A2')
  const finished = (await writeReviewCard(last, 'A2', 'rated', pending, async (row) => {
    written.push(`rate:${row.id}`)
  }))!
  assert.equal(finished.reviewed, 2)
  assert.equal(currentReviewCard(finished), null)
  assert.deepEqual(written, ['rate:A1', 'pause:B1', 'rate:A2'])
})

test('failed writes leave a single card available for retry, and scope changes require a fresh snapshot', async () => {
  const rows = [card('A1'), card('B1'), card('N1', null)]
  const session = startReviewSession(rows, 1, false, 10)!
  const pending = { current: false }
  for (const outcome of ['rated', 'paused'] as const) {
    await assert.rejects(
      writeReviewCard(session, 'A1', outcome, pending, async () => {
        throw new Error('write failed')
      }),
      /write failed/,
    )
    assert.equal(pending.current, false)
    assert.equal(currentReviewCard(session)?.id, 'A1')
  }
  const completed = (await writeReviewCard(session, 'A1', 'rated', pending, async () => {}))!
  assert.equal(currentReviewCard(completed), null)
  assert.equal(completed.reviewed, 1)
  const scope = { bookId: '', bookIds: new Set(['A', 'B']), entityIds: new Set(['B1', 'N1']) }
  const filtered = scopeReviewQueue(rows, scope)
  assert.deepEqual(
    filtered.map((row) => row.id),
    ['B1'],
  )
  assert.deepEqual(scopeReviewQueue(rows, { ...scope, bookId: 'A' }), [])
  assert.deepEqual(scopeReviewQueue(rows, { bookId: '', bookIds: new Set() }), [])
  assert.equal(currentReviewCard(startReviewSession(filtered, 1, false, 10))?.id, 'B1')
  assert.equal(currentReviewCard(null), null)
})

test('sends the real scheduler output for only the active card through the existing rating IPC', async ({
  mock,
}) => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../../../', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    ssr: { external: ['@glossa/core', '@glossa/learning'] },
    appType: 'custom',
  })
  const scheduler = createBuiltinReviewScheduler()
  const registration = registry.register({
    slot: 'review.scheduler',
    id: 'review.test',
    contract: 1,
    value: scheduler,
  })
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const invoke = mock.fn(async (_command: string, args: { input: ReviewApplyInput }) => ({
    itemId: args.input.entityId,
    logId: args.input.logId,
    duplicate: false,
    mastery: {
      entityId: args.input.entityId,
      value: 50,
      confidence: 0.8,
      state: 'learning',
      evidenceCount: 1,
      lowConfidence: false,
    },
  }))
  try {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { __TAURI_INTERNALS__: { invoke } },
    })
    const { applyReviewRating } = (await vite.ssrLoadModule(
      '/src/services/learning/review.ts',
    )) as typeof import('../../services/learning/review.ts')
    const now = 1_700_000_000_000
    const session = startReviewSession([card('A1'), card('B1')], 2, false, now)!
    const result = await writeReviewCard(session, 'A1', 'rated', { current: false }, (item) =>
      applyReviewRating(item, 'remembered', now, { predictedConfidence: 0.3 }),
    )
    assert.equal(currentReviewCard(result)?.id, 'B1')
    assert.equal(invoke.mock.callCount(), 1)
    const [command, { input }] = invoke.mock.calls[0].arguments
    const expected = scheduler.schedule({ state: scheduler.create(now), rating: 'remembered', now })
    assert.equal(command, 'learning_review_apply')
    assert.equal(input.entityId, 'A1')
    assert.equal(input.bookId, 'A')
    assert.equal(input.logId, `review:A1:${now}`)
    assert.equal(input.dueAt, expected.card.due)
    assert.equal(input.intervalDays, expected.card.scheduledDays)
    assert.equal(input.predictedConfidence, 0.3)
  } finally {
    registration.dispose()
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    await vite.close()
  }
})

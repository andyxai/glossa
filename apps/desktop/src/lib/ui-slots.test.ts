import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import type { SelectionActionContext } from './ui-slots.ts'

// The reader's browser entry imports extensionless modules. Use its real lookup implementation
// directly so Node can load the slot registry without the reader renderer.
const lookupModule = new URL(
  '../../../../packages/reader/src/lookup/candidates.ts',
  import.meta.url,
)
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === '@glossa/reader' ? lookupModule.href : specifier, context)
  },
})
const { resolveSelectionReviewEntity, selectionActions, selectionReviewRejection } =
  await import('./ui-slots.ts').finally(() => hook.deregister())

const selectionContext: SelectionActionContext = {
  quote: '  原文  ',
  cfi: 'epubcfi(/6/2!/4/2:0)',
  bookId: 'book-1',
  lookup() {},
  ask() {},
  translate() {},
}

test('remember follows quiz and explain and forwards the untouched quote and anchor only on click', () => {
  const remember = test.mock.fn()
  const actions = selectionActions({
    ...selectionContext,
    online: false,
    quiz() {},
    explain() {},
    remember,
  })

  assert.deepEqual(
    actions.slice(-3).map(({ id }) => id),
    ['action.quiz', 'action.explain', 'action.remember'],
  )
  assert.equal(remember.mock.callCount(), 0)
  assert.equal(actions.at(-1)?.disabled, false)
  actions.at(-1)?.onRun()
  assert.equal(remember.mock.callCount(), 1)
  assert.deepEqual(remember.mock.calls[0].arguments, [selectionContext.quote, selectionContext.cfi])
})

test('remember requires a host callback and a nonempty text selection', () => {
  const remember = test.mock.fn()
  for (const context of [
    selectionContext,
    { ...selectionContext, remember, selectionKind: 'region' as const },
    { ...selectionContext, remember, quote: '  ' },
  ]) {
    assert.equal(
      selectionActions(context).some(({ id }) => id === 'action.remember'),
      false,
    )
  }
  assert.equal(remember.mock.callCount(), 0)
})

const entity = (id: string, canonicalName: string) => ({ id, canonicalName, type: 'concept' })
const activeRecall = entity('recall', 'Active Recall')
const spacing = entity('spacing', 'Spacing')

test('review resolves a normalized full name before overlapping concept names', () => {
  assert.equal(
    resolveSelectionReviewEntity(' ＡＣＴＩＶＥ\n recall ', [
      entity('active', 'Active'),
      activeRecall,
    ]),
    activeRecall,
  )
})

test('review resolves a unique named concept within a passage', () => {
  assert.equal(
    resolveSelectionReviewEntity('Try active recall before rereading.', [activeRecall, spacing]),
    activeRecall,
  )
  const spacedPractice = entity('chinese', '间隔重复')
  assert.equal(
    resolveSelectionReviewEntity('我们可以练习间隔重复。', [spacedPractice]),
    spacedPractice,
  )
})

test('review rejects missing, ambiguous and partial-word concept matches', () => {
  assert.equal(resolveSelectionReviewEntity('Active Recall', []), null)
  assert.equal(resolveSelectionReviewEntity('Active Recall', [spacing]), null)
  assert.equal(resolveSelectionReviewEntity('   ', [activeRecall]), null)
  assert.equal(
    resolveSelectionReviewEntity('Try active recall with spacing.', [activeRecall, spacing]),
    null,
  )
  assert.equal(
    resolveSelectionReviewEntity('Active Recall', [activeRecall, entity('other', 'Active Recall')]),
    null,
  )
  assert.equal(resolveSelectionReviewEntity('partial overlap', [entity('art', 'art')]), null)
})

test('review maps only the backend evidence rejection to the evidence guidance', () => {
  assert.equal(
    selectionReviewRejection('掌握度证据不足（置信度低于 0.4），先做一次检验再加入复习'),
    'evidence',
  )
  assert.equal(selectionReviewRejection('该概念不在当前书中'), 'entity')
  assert.equal(selectionReviewRejection('读取概念归属失败：数据库忙'), 'other')
})

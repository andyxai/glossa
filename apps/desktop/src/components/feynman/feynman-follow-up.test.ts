import assert from 'node:assert/strict'
import test from 'node:test'
import { appendFollowUp, lowestCoverageFollowUp } from './feynman-follow-up.ts'

const covered = {
  definition: 80,
  mechanism: 80,
  boundary: 80,
  counterexample: 80,
  connection: 80,
}

test('chooses one actionable question for each possible lowest coverage dimension', () => {
  const dimensions = [
    ['definition', /用一句自己的话/],
    ['mechanism', /为什么成立/],
    ['boundary', /什么条件下不成立/],
    ['counterexample', /举一个.*反例/],
    ['connection', /与.*有什么联系/],
  ] as const

  for (const [dimension, instruction] of dimensions) {
    const followUp = lowestCoverageFollowUp({ ...covered, [dimension]: 30 })
    assert.equal(followUp.dimension, dimension)
    assert.match(followUp.question, instruction)
    assert.match(followUp.question, /\{name\}/)
  }
})

test('breaks ties in rubric order and treats a missing dimension as uncovered', () => {
  assert.equal(
    lowestCoverageFollowUp({ ...covered, mechanism: 25, boundary: 25 }).dimension,
    'mechanism',
  )
  const { connection: _connection, ...olderCoverage } = covered
  assert.equal(lowestCoverageFollowUp(olderCoverage).dimension, 'connection')
})

test('appends the selected question while preserving the existing draft text', () => {
  assert.equal(
    appendFollowUp('  My explanation.\n', 'Why?', 'Follow-up'),
    '  My explanation.\n\nFollow-up\nWhy?\n',
  )
  assert.equal(appendFollowUp('  ', 'Why?', 'Follow-up'), 'Follow-up\nWhy?\n')
})

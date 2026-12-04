import assert from 'node:assert/strict'
import test from 'node:test'
import { finalRating } from '../../services/learning/public.ts'
import { choiceConfidenceFeedback, reviewConfidenceFeedback } from './confidence-feedback.ts'

test('choice confidence distinguishes overestimates, underestimates and ordinary outcomes', () => {
  assert.equal(choiceConfidenceFeedback(0.8, false), 'over')
  assert.equal(choiceConfidenceFeedback(0.35, true), 'under')
  assert.equal(choiceConfidenceFeedback(0.9, true), 'correct')
  assert.equal(choiceConfidenceFeedback(0.6, true), 'correct')
  assert.equal(choiceConfidenceFeedback(0.6, false), 'incorrect')
  assert.equal(choiceConfidenceFeedback(0.3, false), 'incorrect')
})

test('choice confidence requires a recorded prediction', () => {
  assert.equal(choiceConfidenceFeedback(undefined, false), null)
  assert.equal(choiceConfidenceFeedback(null, true), null)
  assert.equal(choiceConfidenceFeedback(Number.NaN, false), null)
})

test('review confidence uses the final rating and treats hazy recall separately', () => {
  assert.equal(reviewConfidenceFeedback(0.9, finalRating('remembered', 'partial')), 'hazy')
  assert.equal(reviewConfidenceFeedback(0.9, finalRating('hazy', 'miss')), 'over')
  assert.equal(reviewConfidenceFeedback(0.3, 'remembered'), 'under')
  assert.equal(reviewConfidenceFeedback(0.6, 'remembered'), 'remembered')
  assert.equal(reviewConfidenceFeedback(0.6, 'forgot'), 'forgot')
  assert.equal(reviewConfidenceFeedback(null, 'hazy'), 'hazy')
  assert.equal(reviewConfidenceFeedback(null, 'remembered'), 'remembered')
})

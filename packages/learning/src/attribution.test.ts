import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ATTRIBUTIONS,
  ATTRIBUTION_LABELS,
  ATTRIBUTION_NOTE_MAX,
  answerIsWrong,
  attributionAllowed,
  checkAttributionNote,
  isAttribution,
  normalizeAttribution,
  ratingIsWrong,
} from './attribution.ts'

test('attribution_enum_has_five_values_and_labels', () => {
  assert.equal(ATTRIBUTIONS.length, 5)
  for (const value of ATTRIBUTIONS) {
    assert.equal(isAttribution(value), true)
    assert.ok(ATTRIBUTION_LABELS[value].length > 0)
  }
  assert.equal(isAttribution('detail_forget'), false)
  assert.equal(isAttribution(''), false)
})

test('attribution_normalizes_legacy_alias_and_rejects_unknown', () => {
  assert.equal(normalizeAttribution('detail_forget'), 'detail_forgotten')
  assert.equal(normalizeAttribution('  guessed '), 'guessed')
  assert.equal(normalizeAttribution(''), null)
  assert.equal(normalizeAttribution('too_hard'), null)
  assert.equal(normalizeAttribution(undefined), null)
})

test('attribution_note_is_optional_and_capped', () => {
  assert.deepEqual(checkAttributionNote('  '), { ok: true, note: null })
  assert.deepEqual(checkAttributionNote('把 A 和 B 混了'), { ok: true, note: '把 A 和 B 混了' })
  const tooLong = 'x'.repeat(ATTRIBUTION_NOTE_MAX + 1)
  assert.equal(checkAttributionNote(tooLong).ok, false)
  assert.equal(checkAttributionNote('a\0b').ok, false)
})

test('wrong_answer_detection_covers_non_full_score', () => {
  assert.equal(answerIsWrong({ correct: false }), true)
  assert.equal(answerIsWrong({ correct: true }), false)
  assert.equal(answerIsWrong({ correct: true, score: 0.8 }), true)
  assert.equal(answerIsWrong({ correct: null, score: 1 }), false)
  assert.equal(answerIsWrong({}), false)
})

test('only_guess_is_allowed_on_correct_answers', () => {
  assert.equal(attributionAllowed(true, 'concept_confusion'), true)
  assert.equal(attributionAllowed(false, 'guessed'), true)
  assert.equal(attributionAllowed(false, 'misread'), false)
  assert.equal(ratingIsWrong('forgot'), true)
  assert.equal(ratingIsWrong('hazy'), false)
  assert.equal(ratingIsWrong('remembered'), false)
})

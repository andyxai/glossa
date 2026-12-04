import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  LOW_CONFIDENCE,
  computeMastery,
  createEvidence,
  decayFactor,
  type EvidenceInput,
} from './model.ts'

const NOW = 1_800_000_000_000
const DAY = 86_400_000

const evidence = (
  overrides: Partial<EvidenceInput> & Pick<EvidenceInput, 'id' | 'kind'>,
): EvidenceInput => ({
  entityId: 'e1',
  confidence: 1,
  createdAt: NOW,
  ...overrides,
})

test('无证据返回 untested，而不是 0 分', () => {
  const result = computeMastery([], NOW)
  assert.equal(result.value, null)
  assert.equal(result.state, 'untested')
  assert.equal(result.evidenceCount, 0)
  assert.equal(result.lowConfidence, true)
})

test('单次正确与单次错误对称落在中值两侧', () => {
  const correct = computeMastery([evidence({ id: 'c1', kind: 'choice_correct' })], NOW)
  const wrong = computeMastery([evidence({ id: 'w1', kind: 'choice_incorrect' })], NOW)
  assert.ok(correct.value !== null && correct.value > 60 && correct.value < 70)
  assert.ok(wrong.value !== null && wrong.value > 30 && wrong.value < 40)
  assert.ok(Math.abs((correct.value ?? 0) - 50 + ((wrong.value ?? 0) - 50)) < 1e-9)
  assert.ok(correct.confidence < LOW_CONFIDENCE)
})

test('证据累积提高分值并逼近上限', () => {
  const once = computeMastery([evidence({ id: 'c1', kind: 'choice_correct' })], NOW)
  const thrice = computeMastery(
    [
      evidence({ id: 'c1', kind: 'choice_correct' }),
      evidence({ id: 'c2', kind: 'choice_correct' }),
      evidence({ id: 'c3', kind: 'choice_correct' }),
    ],
    NOW,
  )
  assert.ok((thrice.value ?? 0) > (once.value ?? 0))
  assert.ok((thrice.confidence ?? 0) > (once.confidence ?? 0))
  assert.equal(thrice.state, 'mastered')
})

test('重复 id 只计一次，幂等', () => {
  const input = [evidence({ id: 'same', kind: 'choice_correct' })]
  const once = computeMastery(input, NOW)
  const twice = computeMastery([...input, ...input], NOW)
  assert.deepEqual(twice, once)
})

test('不同实体的证据不能混算', () => {
  assert.throws(
    () =>
      computeMastery(
        [
          evidence({ id: 'a', kind: 'choice_correct', entityId: 'e1' }),
          evidence({ id: 'b', kind: 'choice_correct', entityId: 'e2' }),
        ],
        NOW,
      ),
    /同一实体/,
  )
})

test('需要极性的证据类型必须显式给出极性', () => {
  assert.throws(() => createEvidence(evidence({ id: 's1', kind: 'short_answer' })), /polarity/)
  const record = createEvidence(evidence({ id: 's1', kind: 'short_answer', polarity: -1 }))
  assert.equal(record.polarity, -1)
  assert.equal(record.weight, 1.5)
})

test('选择类型的极性由类型决定，不接受覆盖', () => {
  assert.throws(
    () => createEvidence(evidence({ id: 'c1', kind: 'choice_correct', polarity: -1 })),
    /极性/,
  )
})

test('半衰期后有效强度减半', () => {
  assert.equal(decayFactor(NOW + 45 * DAY, NOW, 45), 0.5)
  assert.equal(decayFactor(NOW, NOW, 45), 1)
})

test('时间衰减把分值推向中值，不会把错误洗成扎实', () => {
  const wrong = computeMastery([evidence({ id: 'w1', kind: 'choice_incorrect' })], NOW)
  const after30 = computeMastery([evidence({ id: 'w1', kind: 'choice_incorrect' })], NOW + 30 * DAY)
  const after120 = computeMastery(
    [evidence({ id: 'w1', kind: 'choice_incorrect' })],
    NOW + 120 * DAY,
  )
  assert.ok((after30.value ?? 0) > (wrong.value ?? 0))
  assert.ok((after120.value ?? 0) > (after30.value ?? 0))
  assert.ok((after120.value ?? 0) < 50)
  assert.notEqual(after120.state, 'solid')
  assert.ok(after120.confidence < (wrong.confidence ?? 0))
})

test('费曼证据权重高于单次选择', () => {
  const choice = computeMastery([evidence({ id: 'c1', kind: 'choice_correct' })], NOW)
  const feynman = computeMastery([evidence({ id: 'f1', kind: 'feynman', polarity: 1 })], NOW)
  assert.ok((feynman.value ?? 0) > (choice.value ?? 0))
  assert.ok((feynman.confidence ?? 0) > (choice.confidence ?? 0))
})

test('未来时间的证据不参与计算', () => {
  const result = computeMastery(
    [evidence({ id: 'future', kind: 'choice_correct', createdAt: NOW + DAY })],
    NOW,
  )
  assert.equal(result.value, null)
})

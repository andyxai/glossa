import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizePluginSlots } from './plugin-slot-settings.ts'

test('槽位参数保留合法覆盖并按 provider 分组', () => {
  const result = normalizePluginSlots({
    'review.scheduler': {
      order: ['builtin.fsrs'],
      parameters: {
        'builtin.fsrs': { desiredRetention: 0.95, maximumIntervalDays: 180 },
      },
    },
  })
  assert.deepEqual(result['review.scheduler'], {
    order: ['builtin.fsrs'],
    disabled: undefined,
    parameters: {
      'builtin.fsrs': { desiredRetention: 0.95, maximumIntervalDays: 180 },
    },
  })
})

test('槽位参数丢弃未声明键、越界值与未知槽位', () => {
  const result = normalizePluginSlots({
    'review.scheduler': {
      parameters: {
        'builtin.fsrs': { desiredRetention: 1.2, maximumIntervalDays: 365, extra: 1 },
        broken: { desiredRetention: -1 },
      },
    },
    'not.a.slot': {
      parameters: { provider: { anything: true } },
    },
  })
  assert.deepEqual(result['review.scheduler']?.parameters, {
    'builtin.fsrs': { maximumIntervalDays: 365 },
  })
  assert.equal(result['not.a.slot'], undefined)
})

test('只写参数覆盖时不要求 order 或 disabled', () => {
  const result = normalizePluginSlots({
    'review.scheduler': {
      parameters: { 'builtin.fsrs': { maximumIntervalDays: 90 } },
    },
  })
  assert.deepEqual(result['review.scheduler']?.parameters, {
    'builtin.fsrs': { maximumIntervalDays: 90 },
  })
})

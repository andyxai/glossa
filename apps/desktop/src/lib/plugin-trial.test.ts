import assert from 'node:assert/strict'
import test from 'node:test'
import { buildTrialInput } from './plugin-trial.ts'

test('按 required 生成各类型骨架，可选字段不出现', () => {
  const input = buildTrialInput({
    type: 'object',
    properties: {
      term: { type: 'string' },
      limit: { type: 'number' },
      offset: { type: 'integer' },
      exact: { type: 'boolean' },
      tags: { type: 'array' },
      options: { type: 'object' },
      extra: { type: 'string' },
    },
    required: ['term', 'limit', 'offset', 'exact', 'tags', 'options'],
  })
  assert.deepEqual(input, {
    term: '',
    limit: 0,
    offset: 0,
    exact: false,
    tags: [],
    options: {},
  })
  assert.equal('extra' in input, false)
})

test('required 里的未知键与非法项被忽略', () => {
  assert.deepEqual(
    buildTrialInput({
      type: 'object',
      properties: { term: { type: 'string' } },
      required: ['term', 'missing', 42, null],
    }),
    { term: '' },
  )
  assert.deepEqual(buildTrialInput({ type: 'object' }), {})
  assert.deepEqual(buildTrialInput({ type: 'object', required: ['term'] }), {})
})

test('非法 schema 返回空对象', () => {
  for (const schema of [null, undefined, 42, 'schema', [], {}, { properties: [] }]) {
    assert.deepEqual(buildTrialInput(schema), {}, String(schema))
  }
})

test('数组与布尔按类型给空值，未知类型给 null', () => {
  assert.deepEqual(
    buildTrialInput({
      type: 'object',
      properties: {
        tags: { type: 'array' },
        exact: { type: 'boolean' },
        mystery: {},
        anything: { type: 'mystery' },
      },
      required: ['tags', 'exact', 'mystery', 'anything'],
    }),
    { tags: [], exact: false, mystery: null, anything: null },
  )
})

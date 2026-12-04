import test from 'node:test'
import assert from 'node:assert/strict'
import { collectSchemaErrors, validateSchema } from './schema.ts'

const SCHEMA = {
  type: 'object',
  required: ['a', 'b'],
  properties: {
    a: { type: 'string', minLength: 3 },
    b: { type: 'array', maxItems: 1, items: { type: 'number' } },
  },
}

test('collectSchemaErrors 汇总全部叶子错误', () => {
  assert.deepEqual(collectSchemaErrors(SCHEMA, { a: 'x', b: [1, 'two'] }, '$'), [
    '$.a 长度不足',
    '$.b 项数超限',
    '$.b[1] 类型应为 number',
  ])
})

test('collectSchemaErrors 不输出校验器的英文包装错误', () => {
  const errors = collectSchemaErrors(SCHEMA, { a: 'x', b: ['two'] }, '$')
  assert.ok(errors.every((error) => !error.toLowerCase().includes('match schema')))
  assert.ok(errors.every((error) => !error.includes('Property')))
})

test('collectSchemaErrors 通过时返回空数组', () => {
  assert.deepEqual(collectSchemaErrors(SCHEMA, { a: 'abc', b: [1] }, '$'), [])
})

test('collectSchemaErrors 拒绝 array item 的 false schema', () => {
  assert.deepEqual(collectSchemaErrors({ type: 'array', items: false }, [1], '$'), [
    '$[0] 不允许该项',
  ])
})

test('collectSchemaErrors 展开 additionalProperties', () => {
  const schema = {
    type: 'object',
    properties: { a: { type: 'string' } },
    additionalProperties: false,
  }
  assert.deepEqual(collectSchemaErrors(schema, { a: 1, extra: 2 }, '$'), [
    '$.a 类型应为 string',
    '$.extra 包含未声明字段 extra',
  ])
})

test('validateSchema 返回最后一条原因', () => {
  assert.equal(validateSchema(SCHEMA, { a: 'x', b: [1, 'two'] }, '$'), '$.b[1] 类型应为 number')
  assert.equal(validateSchema(SCHEMA, { a: 'abc', b: [1] }, '$'), null)
})

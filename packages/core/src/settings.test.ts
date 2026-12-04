import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveSetting } from './settings.ts'

const normalize = (value: unknown): string => (typeof value === 'string' ? value : 'default')

test('book 覆盖 global', () => {
  const scopes = { global: { mode: 'paginated' }, book: { mode: 'scrolled' } }
  assert.equal(resolveSetting(scopes, 'mode', normalize, { bookId: 'b1' }), 'scrolled')
  assert.equal(resolveSetting(scopes, 'mode', normalize), 'paginated')
})

test('没有单书上下文时不读取 book，缺失键回落默认', () => {
  const scopes = { global: {}, book: { mode: 'scrolled' } }
  assert.equal(resolveSetting(scopes, 'mode', normalize, { bookId: null }), 'default')
  assert.equal(resolveSetting(scopes, 'mode', normalize, { bookId: 'b1' }), 'scrolled')
})

test('单书值非法时交给 normalize 收敛，不越级取全局', () => {
  const scopes = { global: { size: 20 }, book: { size: 'huge' } }
  const number = (value: unknown): number => (typeof value === 'number' ? value : 12)
  assert.equal(resolveSetting(scopes, 'size', number, { bookId: 'b1' }), 12)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { describeDataError } from './error-text.ts'

test('已知底层错误翻成中文并保留原文', () => {
  assert.equal(
    describeDataError(new Error('database is locked')),
    '数据库正被其他操作占用，请稍后重试（database is locked）',
  )
  assert.match(describeDataError(new Error('Failed to fetch')), /连接失败.*Failed to fetch/)
})

test('未知错误原样返回，空错误有兜底', () => {
  assert.equal(describeDataError(new Error('unexpected boom')), 'unexpected boom')
  assert.equal(describeDataError(new Error('')), '未知错误')
  assert.equal(describeDataError('plain text'), 'plain text')
})

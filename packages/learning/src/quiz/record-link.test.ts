import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkQuestionRecord, type ChapterRecordRef } from './record-link.ts'

const record = (patch: Partial<ChapterRecordRef> = {}): ChapterRecordRef => ({
  id: 'c1@3',
  recordVersion: 3,
  status: 'complete',
  keyPoints: [
    { id: 'kp:c1:1', cfi: 'cfi-a' },
    { id: 'kp:c1:2', cfi: 'cfi-b' },
  ],
  ...patch,
})

const question = (patch: Partial<Parameters<typeof checkQuestionRecord>[0]> = {}) => ({
  recordId: 'c1@3',
  recordVersion: 3,
  keyPointId: 'kp:c1:1',
  sourceCfis: ['cfi-a'],
  ...patch,
})

test('记录与关键点都在：题目有效', () => {
  assert.deepEqual(checkQuestionRecord(question(), record()), { ok: true, issue: 'ok' })
})

test('记录被删/换 id：record_missing', () => {
  assert.equal(checkQuestionRecord(question(), null).issue, 'record_missing')
  assert.equal(checkQuestionRecord(question(), record({ id: 'c1@4' })).issue, 'record_missing')
})

test('记录 stale 或预筛跳过：record_stale', () => {
  assert.equal(checkQuestionRecord(question(), record({ status: 'stale' })).issue, 'record_stale')
  assert.equal(checkQuestionRecord(question(), record({ status: 'skipped' })).issue, 'record_stale')
})

test('记录升版本：version_advanced（旧题待复核）', () => {
  assert.equal(
    checkQuestionRecord(question(), record({ recordVersion: 4 })).issue,
    'version_advanced',
  )
  // 版本回退（题比记录新）不给失效信号，交给质量复核。
  assert.equal(checkQuestionRecord(question({ recordVersion: 5 }), record()).issue, 'ok')
})

test('关键点重写：锚点还能对上则保留，否则 key_point_missing', () => {
  const rewritten = record({
    keyPoints: [{ id: 'kp:c1:7', cfi: 'cfi-b' }],
  })
  assert.equal(checkQuestionRecord(question(), rewritten).issue, 'key_point_missing')
  assert.equal(checkQuestionRecord(question({ sourceCfis: ['cfi-b'] }), rewritten).issue, 'ok')
})

test('旧题没有记录 id：保持现状', () => {
  assert.deepEqual(checkQuestionRecord({ sourceCfis: ['cfi-a'] }, null), { ok: true, issue: 'ok' })
})

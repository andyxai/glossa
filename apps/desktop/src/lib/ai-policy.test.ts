import assert from 'node:assert/strict'
import { test } from 'node:test'
import { aiCallPolicy, isLocalAiBaseUrl } from './ai-policy.ts'

test('isLocalAiBaseUrl only accepts loopback HTTP endpoints', () => {
  assert.equal(isLocalAiBaseUrl('http://localhost:11434/v1'), true)
  assert.equal(isLocalAiBaseUrl('http://127.0.0.1/v1'), true)
  assert.equal(isLocalAiBaseUrl(' http://localhost '), true)
  assert.equal(isLocalAiBaseUrl('https://localhost:11434'), false)
  assert.equal(isLocalAiBaseUrl('http://192.168.1.8:11434'), false)
  assert.equal(isLocalAiBaseUrl('http://localhost.example.com'), false)
  assert.equal(isLocalAiBaseUrl(undefined), false)
})

test('local providers get longer total and first-token budgets', () => {
  const cloud = aiCallPolicy('qa', { baseUrl: 'https://api.openai.com/v1' })
  const local = aiCallPolicy('qa', { baseUrl: 'http://localhost:11434/v1' })
  assert.equal(cloud.timeoutMs, 120_000)
  assert.equal(cloud.firstTokenTimeoutMs, 60_000)
  assert.equal(local.timeoutMs, 300_000)
  assert.equal(local.firstTokenTimeoutMs, 180_000)
  assert.ok(local.idleTimeoutMs > cloud.idleTimeoutMs)
  assert.ok(local.idleTimeoutMs < local.timeoutMs)
  // 内容超时显式下发，且不超过总时限。
  assert.equal(cloud.contentTimeoutMs, 120_000)
  assert.equal(local.contentTimeoutMs, 300_000)
})

test('compile and translation carry different thinking defaults', () => {
  assert.equal(aiCallPolicy('compile').thinking, true)
  assert.equal(aiCallPolicy('translate').thinking, false)
  assert.equal(aiCallPolicy('compile', { thinking: false }).thinking, false)
  assert.equal(aiCallPolicy('translate', { thinking: true }).thinking, true)
})

test('compile has the widest budget among desktop tasks', () => {
  const compile = aiCallPolicy('compile', { baseUrl: 'http://127.0.0.1:11434' })
  const grade = aiCallPolicy('grade', { baseUrl: 'http://127.0.0.1:11434' })
  assert.equal(compile.timeoutMs, 600_000)
  assert.equal(grade.timeoutMs, 180_000)
  assert.ok(compile.idleTimeoutMs > grade.idleTimeoutMs)
  // 总时限 600 秒，内容超时仍受 360 秒上限约束，避免失控思考占满总预算。
  assert.equal(compile.contentTimeoutMs, 360_000)
})

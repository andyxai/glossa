import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeModelId, supportsNativeJsonOutput } from './structured-output.ts'

test('本地实测过的模型才开原生 JSON 输出', () => {
  assert.equal(supportsNativeJsonOutput('mimo-v2.6:9b-mxfp8'), true)
  assert.equal(supportsNativeJsonOutput('qwen38-deep:latest'), true)
  assert.equal(supportsNativeJsonOutput('gemma4:26b-mlx'), true)
  assert.equal(supportsNativeJsonOutput('qwen3.8:27b-dflash2-nvfp4'), true)
})

test('未知模型与空值走默认提示词方式', () => {
  assert.equal(supportsNativeJsonOutput('qwen-plus'), false)
  assert.equal(supportsNativeJsonOutput('gpt-4o'), false)
  assert.equal(supportsNativeJsonOutput(''), false)
  assert.equal(supportsNativeJsonOutput(undefined), false)
})

test('模型 id 归一化去掉 :latest 与首尾空白', () => {
  assert.equal(normalizeModelId('  Qwen38-Deep:Latest '), 'qwen38-deep')
  assert.equal(normalizeModelId('qwen38-deep:v2'), 'qwen38-deep:v2')
})

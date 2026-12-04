import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AI_PRESETS,
  endpointOf,
  presetById,
  resolveAiPreset,
  thinkingOffBody,
  thinkingOffProviderOptions,
  transportKind,
} from './presets.ts'

test('预设：显式 id 优先于 kind 与自定义端点', () => {
  const preset = resolveAiPreset({
    preset: 'bailian',
    kind: 'anthropic',
    baseUrl: 'https://example.test/v1',
  })
  assert.equal(preset?.id, 'bailian')
  assert.equal(transportKind({ preset: 'bailian', kind: 'anthropic' }), 'openai')
  assert.equal(
    endpointOf(
      { preset: 'bailian', baseUrl: 'https://proxy.test/v1' },
      () => 'https://fallback.test/v1',
    ),
    'https://proxy.test/v1',
  )
})

test('预设：按端点识别百炼、方舟、Anthropic、Gemini', () => {
  assert.equal(
    resolveAiPreset({ baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' })?.id,
    'bailian',
  )
  assert.equal(resolveAiPreset({ baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' })?.id, 'ark')
  assert.equal(resolveAiPreset({ baseUrl: 'https://api.anthropic.com/v1' })?.id, 'anthropic')
  assert.equal(
    resolveAiPreset({ baseUrl: 'https://generativelanguage.googleapis.com/v1beta' })?.id,
    'gemini',
  )
})

test('预设：本机地址按端口区分 Ollama 与 LM Studio', () => {
  assert.equal(resolveAiPreset({ baseUrl: 'http://127.0.0.1:11434/v1' })?.id, 'ollama')
  assert.equal(resolveAiPreset({ baseUrl: 'http://localhost:1234/v1' })?.id, 'lmstudio')
  // 其它本机端口按 Ollama 兼容处理，保持旧的本地思考关闭行为。
  assert.equal(resolveAiPreset({ baseUrl: 'http://127.0.0.1:8080/v1' })?.id, 'ollama')
})

test('预设：未知端点和默认 OpenAI 端点不下发厂商字段', () => {
  assert.equal(resolveAiPreset({ baseUrl: 'https://example.test/v1' }), undefined)
  assert.equal(resolveAiPreset({ kind: 'openai' }), undefined)
  assert.equal(resolveAiPreset({ kind: 'anthropic' })?.id, 'anthropic')
  assert.equal(resolveAiPreset({ kind: 'gemini' })?.id, 'gemini')
})

test('预设：关闭思考的字段按厂商下发', () => {
  assert.deepEqual(thinkingOffBody(AI_PRESETS.bailian), { enable_thinking: false })
  assert.deepEqual(thinkingOffBody(AI_PRESETS.ark), {
    thinking: { type: 'disabled' },
  })
  assert.deepEqual(thinkingOffBody(AI_PRESETS.ollama), {
    reasoning_effort: 'none',
  })
  assert.deepEqual(thinkingOffProviderOptions(AI_PRESETS.anthropic), {
    anthropic: { thinking: { type: 'disabled' } },
  })
  assert.deepEqual(thinkingOffProviderOptions(AI_PRESETS.gemini), {
    google: { thinkingConfig: { thinkingBudget: 0 } },
  })
  assert.equal(thinkingOffBody(undefined), undefined)
  assert.equal(thinkingOffProviderOptions(undefined), undefined)
})

test('预设：返回副本，调用方修改不会污染预设表', () => {
  const body = thinkingOffBody(AI_PRESETS.bailian)
  assert.ok(body)
  body.enable_thinking = true
  assert.equal(AI_PRESETS.bailian.thinkingOffBody?.enable_thinking, false)
  assert.equal(presetById('nope'), undefined)
})

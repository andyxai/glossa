import test from 'node:test'
import assert from 'node:assert/strict'
import { ChatOpenAI } from '@langchain/openai'
import { ChatAnthropic } from '@langchain/anthropic'
import { ChatGoogleGenerativeAI } from '@langchain/google-genai'
import { createLangChainProvider } from './providers.ts'
import type { AiProviderConfig } from '../gateway.ts'

const runtimeFetch = (async () => new Response('')) as unknown as typeof fetch

const config = (over: Partial<AiProviderConfig>): AiProviderConfig => ({
  id: 'test',
  kind: 'openai',
  model: 'test-model',
  ...over,
})

test('provider 工厂：openai 预设 → ChatOpenAI，关思考走 modelKwargs', () => {
  const provider = createLangChainProvider(config({ kind: 'openai', preset: 'bailian' }), {
    apiKey: 'sk-test',
    thinkingOff: true,
    fetch: runtimeFetch,
  })
  assert.ok(provider instanceof ChatOpenAI)
  const openai = provider as ChatOpenAI & { modelKwargs?: Record<string, unknown> }
  assert.deepEqual(openai.modelKwargs, { enable_thinking: false })
})

test('provider 工厂：ollama 本地 → ChatOpenAI，关思考 reasoning_effort', () => {
  const provider = createLangChainProvider(
    config({ kind: 'openai', preset: 'ollama', noKey: true }),
    { apiKey: null, thinkingOff: true, fetch: runtimeFetch },
  )
  assert.ok(provider instanceof ChatOpenAI)
  const openai = provider as ChatOpenAI & { modelKwargs?: Record<string, unknown> }
  assert.deepEqual(openai.modelKwargs, { reasoning_effort: 'none' })
})

test('provider 工厂：thinkingOff=false 不下发关思考字段', () => {
  const provider = createLangChainProvider(config({ kind: 'openai', preset: 'bailian' }), {
    apiKey: 'sk-test',
    thinkingOff: false,
    fetch: runtimeFetch,
  })
  const openai = provider as ChatOpenAI & { modelKwargs?: Record<string, unknown> }
  assert.deepEqual(openai.modelKwargs ?? {}, {})
})

test('provider 工厂：anthropic → ChatAnthropic，关思考 thinking.disabled', () => {
  const provider = createLangChainProvider(
    config({ kind: 'anthropic', preset: 'anthropic', model: 'claude-test' }),
    { apiKey: 'sk-test', thinkingOff: true, fetch: runtimeFetch },
  )
  assert.ok(provider instanceof ChatAnthropic)
  const anthropic = provider as ChatAnthropic & {
    thinking?: { type?: string }
  }
  assert.equal(anthropic.thinking?.type, 'disabled')
})

test('provider 工厂：gemini → ChatGoogleGenerativeAI，关思考 thinkingBudget=0', () => {
  const provider = createLangChainProvider(
    config({ kind: 'gemini', preset: 'gemini', model: 'gemini-test' }),
    { apiKey: 'sk-test', thinkingOff: true, fetch: runtimeFetch },
  )
  assert.ok(provider instanceof ChatGoogleGenerativeAI)
  const google = provider as ChatGoogleGenerativeAI & {
    thinkingConfig?: { thinkingBudget?: number }
  }
  assert.equal(google.thinkingConfig?.thinkingBudget, 0)
})

test('provider 工厂：未知端点不下发厂商关思考字段', () => {
  const provider = createLangChainProvider(
    config({ kind: 'openai', baseUrl: 'https://unknown.example.com/v1' }),
    { apiKey: 'sk-test', thinkingOff: true, fetch: runtimeFetch },
  )
  const openai = provider as ChatOpenAI & { modelKwargs?: Record<string, unknown> }
  assert.deepEqual(openai.modelKwargs ?? {}, {})
})

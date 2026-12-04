import test from 'node:test'
import assert from 'node:assert/strict'
import { HumanMessage } from '@langchain/core/messages'
import { GlossaChatModel } from './glossa-model.ts'
import type { AiProviderConfig, GatewayRuntime, UsageRecord } from '../../gateway.ts'

//  canned OpenAI 兼容 SSE：两个文本片段 + finish + usage。
const SSE = [
  'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"test-model","choices":[{"index":0,"delta":{"role":"assistant","content":"你好"},"finish_reason":null}]}',
  '',
  'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"test-model","choices":[{"index":0,"delta":{"content":"世界"},"finish_reason":null}]}',
  '',
  'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"test-model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}',
  '',
  'data: [DONE]',
  '',
].join('\n')

const sseFetch = (async () =>
  new Response(SSE, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  })) as unknown as typeof fetch

const config: AiProviderConfig = {
  id: 'test',
  kind: 'openai',
  model: 'test-model',
  baseUrl: 'http://127.0.0.1:11434/v1',
  noKey: true,
}

const makeModel = (usages: UsageRecord[]) => {
  const runtime: GatewayRuntime = {
    fetch: sseFetch,
    getKey: async () => null,
    recordUsage: async (usage) => {
      usages.push(usage)
    },
  }
  return new GlossaChatModel({
    config,
    runtime,
    descriptors: [],
    signal: new AbortController().signal,
    runId: 'run:test',
  })
}

test('GlossaChatModel：包 ChatOpenAI 流式适配文本片段并记账 usage', async () => {
  const usages: UsageRecord[] = []
  const model = makeModel(usages)
  const chunks: string[] = []
  for await (const chunk of await model.stream([new HumanMessage('hi')])) {
    if (chunk.text) chunks.push(chunk.text)
  }
  assert.equal(chunks.join(''), '你好世界')
  assert.equal(usages.length, 1)
  assert.equal(usages[0]?.inputTokens, 5)
  assert.equal(usages[0]?.outputTokens, 2)
  assert.equal(usages[0]?.provider, 'test')
})

test('GlossaChatModel：invoke 聚合文本', async () => {
  const model = makeModel([])
  const result = await model.invoke([new HumanMessage('hi')])
  assert.equal(result.content, '你好世界')
})

test('GlossaChatModel：离线检查抛 GatewayError(offline)', async () => {
  const model = new GlossaChatModel({
    config,
    runtime: {
      fetch: sseFetch,
      getKey: async () => null,
      isOnline: () => false,
    },
    descriptors: [],
    signal: new AbortController().signal,
    runId: 'run:test',
  })
  await assert.rejects(
    () => model.invoke([new HumanMessage('hi')]),
    (error: unknown) => (error as { code?: string }).code === 'offline',
  )
})

test('GlossaChatModel：预算拒绝抛 AgentBudgetError', async () => {
  const model = new GlossaChatModel({
    config,
    runtime: { fetch: sseFetch, getKey: async () => null },
    descriptors: [],
    signal: new AbortController().signal,
    runId: 'run:test',
    budget: { checkRequest: () => ({ allowed: false, code: 'daily_limit' }) },
  })
  await assert.rejects(
    () => model.invoke([new HumanMessage('hi')]),
    (error: unknown) => (error as { name?: string }).name === 'AgentBudgetError',
  )
})

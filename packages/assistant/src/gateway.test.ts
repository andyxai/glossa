import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  GatewayError,
  HttpClientGateway,
  createMockGateway,
  estimateTokens,
  type GatewayCallOutcome,
  type GatewayChunk,
  type GatewayRuntime,
  type UsageRecord,
} from './index.ts'

const encoder = new TextEncoder()

const sseResponse = (parts: string[], status = 200) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts) controller.enqueue(encoder.encode(part))
        controller.close()
      },
    }),
    { status, headers: { 'content-type': 'text/event-stream' } },
  )

const jsonResponse = (status: number, body = '') =>
  new Response(body, { status, headers: { 'content-type': 'application/json' } })

const collect = async (iterable: AsyncIterable<GatewayChunk>) => {
  const chunks: GatewayChunk[] = []
  for await (const chunk of iterable) chunks.push(chunk)
  return chunks
}

const config = {
  id: 'mock-openai',
  kind: 'openai' as const,
  baseUrl: 'https://example.test/v1',
  model: 'mock-model',
}

const runtime = (fetchImpl: typeof fetch, usage: UsageRecord[] = []): GatewayRuntime => ({
  fetch: fetchImpl,
  getKey: async () => 'test-key',
  recordUsage: async (entry) => {
    usage.push(entry)
  },
  timeoutMs: 5000,
  retries: 2,
})

const request = (signal = new AbortController().signal) => ({
  messages: [{ role: 'user' as const, content: '你好' }],
  tools: [],
  signal,
  task: 'qa' as const,
  runId: 'run-1',
})

test('estimateTokens treats CJK and latin differently', () => {
  assert.equal(estimateTokens('你好世界'), 4)
  assert.equal(estimateTokens('abcd'), 1)
  assert.equal(estimateTokens(''), 0)
})

test('openai stream parses split SSE lines and records usage', async () => {
  const usage: UsageRecord[] = []
  const chunks = [
    'data: {"choices":[{"delta":{"content":"你"}}]}\n\ndata: {"choices":[{"delta":{"con',
    'tent":"好"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\n',
    'data: [DONE]\n\n',
  ]
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return sseResponse(chunks)
  }) as typeof fetch

  const gateway = new HttpClientGateway(config, runtime(fetchImpl, usage))
  const result = await collect(gateway.stream(request()))

  assert.deepEqual(
    result.filter((chunk) => chunk.type === 'text').map((chunk) => chunk.text),
    ['你', '好'],
  )
  assert.deepEqual(
    result.find((chunk) => chunk.type === 'usage'),
    { type: 'usage', inputTokens: 10, outputTokens: 2 },
  )
  assert.equal(result.at(-1)?.type, 'done')
  assert.equal(usage.length, 1)
  assert.equal(usage[0].inputTokens, 10)
  assert.equal(usage[0].outputTokens, 2)
  assert.equal(usage[0].costCny, 0)
  const headers = calls[0].init.headers as Record<string, string>
  assert.equal(headers.authorization, 'Bearer test-key')
  assert.equal(calls[0].init.redirect, 'error')
})

test('预算预留随调用结算，成功结算带实际 usage', async () => {
  const usage: UsageRecord[] = []
  const reserved: string[] = []
  const released: string[] = []
  const fetchImpl = (async () =>
    sseResponse([
      'data: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n',
      'data: [DONE]\n\n',
    ])) as typeof fetch
  const rt = runtime(fetchImpl, usage)
  rt.reserveBudget = async (input) => {
    reserved.push(input.task)
    return 'res-1'
  }
  rt.releaseBudget = async (id) => {
    released.push(id)
  }
  const gateway = new HttpClientGateway(config, rt)
  await collect(gateway.stream(request()))
  assert.deepEqual(reserved, ['qa'])
  assert.equal(released.length, 0)
  assert.equal(usage.length, 1)
  assert.equal(usage[0].reservationId, 'res-1')
  assert.equal(usage[0].usageKnown, true)
  assert.equal(usage[0].inputTokens, 7)
})

test('预算申请失败时不发请求也不记账', async () => {
  let called = 0
  const usage: UsageRecord[] = []
  const rt = runtime(
    (async () => {
      called += 1
      return sseResponse([])
    }) as typeof fetch,
    usage,
  )
  rt.reserveBudget = async () => {
    throw new Error('今日模型调用次数已达上限')
  }
  const gateway = new HttpClientGateway(config, rt)
  await assert.rejects(() => collect(gateway.stream(request())), /今日模型调用次数已达上限/)
  assert.equal(called, 0)
  assert.equal(usage.length, 0)
})

test('取消且未产出时释放预留，不落账', async () => {
  const usage: UsageRecord[] = []
  const released: string[] = []
  const controller = new AbortController()
  const rt = runtime((async () => sseResponse([])) as typeof fetch, usage)
  rt.reserveBudget = async () => {
    controller.abort()
    return 'res-2'
  }
  rt.releaseBudget = async (id) => {
    released.push(id)
  }
  const gateway = new HttpClientGateway(config, rt)
  await assert.rejects(() => collect(gateway.stream(request(controller.signal))))
  assert.deepEqual(released, ['res-2'])
  assert.equal(usage.length, 0)
})

test('预留存在但服务未返回 usage 时按 unknown 结算', async () => {
  const usage: UsageRecord[] = []
  const rt = runtime(
    (async () =>
      sseResponse([
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n',
      ])) as typeof fetch,
    usage,
  )
  rt.reserveBudget = async () => 'res-3'
  const gateway = new HttpClientGateway(config, rt)
  await collect(gateway.stream(request()))
  assert.equal(usage.length, 1)
  assert.equal(usage[0].reservationId, 'res-3')
  assert.equal(usage[0].usageKnown, false)
  assert.equal(usage[0].inputTokens, 0)
})

test('每次调用上报结果：成功带耗时，失败带错误码', async () => {
  const outcomes: GatewayCallOutcome[] = []
  const okGateway = new HttpClientGateway(config, {
    ...runtime((async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\n',
        'data: [DONE]\n\n',
      ])) as typeof fetch),
    onCall: (outcome) => outcomes.push(outcome),
  })
  await collect(okGateway.stream(request()))
  assert.equal(outcomes.length, 1)
  assert.equal(outcomes[0].status, 'ok')
  assert.equal(outcomes[0].task, 'qa')
  assert.equal(outcomes[0].runId, 'run-1')
  assert.ok((outcomes[0].durationMs ?? -1) >= 0)
  assert.equal(outcomes[0].inputTokens, 3)
  assert.equal(outcomes[0].outputTokens, 1)

  const failed: GatewayCallOutcome[] = []
  // 400 不会被 SDK 自动重试，能稳定拿到 APICallError → http。
  const badGateway = new HttpClientGateway(config, {
    ...runtime((async () => jsonResponse(400, 'boom')) as typeof fetch),
    onCall: (outcome) => failed.push(outcome),
  })
  await assert.rejects(() => collect(badGateway.stream(request())))
  assert.equal(failed.length, 1)
  assert.equal(failed[0].status, 'error')
  assert.equal(failed[0].errorCode, 'http')
  assert.match(failed[0].errorMessage ?? '', /HTTP 400|boom/)
})

test('本地无 Key 服务不发送鉴权头', async () => {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return sseResponse([
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ])
  }) as typeof fetch
  const gateway = new HttpClientGateway(
    { ...config, noKey: true },
    { ...runtime(fetchImpl), getKey: async () => null },
  )
  await collect(gateway.stream(request()))
  const headers = calls[0].init.headers as Record<string, string>
  assert.equal(headers.authorization, undefined)
})

test('system 消息合并后随请求下发', async () => {
  let body: any = null
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    body = JSON.parse(String(init?.body ?? '{}'))
    return sseResponse([
      'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ])
  }) as typeof fetch
  const gateway = new HttpClientGateway(config, runtime(fetchImpl))
  await collect(
    gateway.stream({
      ...request(),
      messages: [
        { role: 'system', content: '阅读边界' },
        { role: 'system', content: '书页上下文' },
        { role: 'user', content: '你好' },
      ],
    }),
  )
  assert.equal(body.messages[0].role, 'system')
  assert.equal(body.messages[0].content, '阅读边界\n\n书页上下文')
  assert.deepEqual(body.messages[1], { role: 'user', content: '你好' })
})

test('请求声明 jsonMode 时才下发 response_format', async () => {
  const bodies: any[] = []
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')))
    return sseResponse([
      'data: {"choices":[{"delta":{"content":"{}"},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ])
  }) as typeof fetch
  const gateway = new HttpClientGateway(config, runtime(fetchImpl))
  await collect(gateway.stream({ ...request(), jsonMode: true }))
  await collect(gateway.stream(request()))
  assert.deepEqual(bodies[0].response_format, { type: 'json_object' })
  assert.equal(bodies[1].response_format, undefined)
})

test('openai accumulates tool call fragments', async () => {
  const usage: UsageRecord[] = []
  const chunks = [
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1","function":{"name":"search_text","arguments":"{\\"query\\":"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"系统\\"}"}}]}}]}\n\n',
    'data: [DONE]\n\n',
  ]
  const fetchImpl = (async () => sseResponse(chunks)) as typeof fetch
  const gateway = new HttpClientGateway(config, runtime(fetchImpl, usage))
  const result = await collect(gateway.stream(request()))
  const call = result.find((chunk) => chunk.type === 'tool_call')
  assert.ok(call && call.type === 'tool_call')
  assert.equal(call.call.name, 'search_text')
  assert.deepEqual(call.call.arguments, { query: '系统' })
})

test('anthropic 请求把多条 system 合并为单一 system', async () => {
  let body: any = null
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    body = JSON.parse(String(init?.body ?? '{}'))
    return sseResponse([
      'data: {"type":"message_start","message":{"id":"m1","type":"message","role":"assistant","content":[],"model":"mock-model","stop_reason":null,"usage":{"input_tokens":3,"output_tokens":0}}}\n\n',
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
      'data: {"type":"content_block_stop","index":0}\n\n',
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n',
      'data: {"type":"message_stop"}\n\n',
    ])
  }) as typeof fetch
  const gateway = new HttpClientGateway({ ...config, kind: 'anthropic' }, runtime(fetchImpl))
  const result = await collect(
    gateway.stream({
      ...request(),
      tools: [
        {
          name: 'search_text',
          permission: 'read',
          description: '检索',
          parameters: { type: 'object', properties: { query: { type: 'string' } } },
        },
      ],
      messages: [
        { role: 'system', content: '阅读边界' },
        { role: 'system', content: '书页上下文' },
        { role: 'user', content: '你好' },
      ],
    }),
  )
  assert.deepEqual(
    result.filter((chunk) => chunk.type === 'text'),
    [{ type: 'text', text: 'ok' }],
  )
  assert.equal(body.system[0].text, '阅读边界\n\n书页上下文')
  assert.equal(body.messages.length, 1)
  assert.equal(body.tools[0].input_schema.properties.query.type, 'string')
})

test('gemini 请求走 systemInstruction 与 functionDeclarations', async () => {
  let url = ''
  let body: any = null
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    url = String(input)
    body = JSON.parse(String(init?.body ?? '{}'))
    return sseResponse([
      'data: {"candidates":[{"content":{"parts":[{"text":"ok"}],"role":"model"},"finishReason":"STOP"}]}\n\n',
    ])
  }) as typeof fetch
  const gateway = new HttpClientGateway({ ...config, kind: 'gemini' }, runtime(fetchImpl))
  const result = await collect(
    gateway.stream({
      ...request(),
      tools: [
        {
          name: 'search_text',
          permission: 'read',
          description: '检索',
          parameters: { type: 'object', properties: { query: { type: 'string' } } },
        },
      ],
      messages: [
        { role: 'system', content: '阅读边界' },
        { role: 'system', content: '书页上下文' },
        { role: 'user', content: '你好' },
      ],
    }),
  )
  assert.deepEqual(
    result.filter((chunk) => chunk.type === 'text'),
    [{ type: 'text', text: 'ok' }],
  )
  assert.match(url, /mock-model:streamGenerateContent\?alt=sse/)
  assert.equal(body.systemInstruction.parts[0].text, '阅读边界\n\n书页上下文')
  assert.equal(
    body.tools[0].functionDeclarations[0].parametersJsonSchema.properties.query.type,
    'string',
  )
})

test('retries 429 then succeeds', async () => {
  let attempts = 0
  const fetchImpl = (async () => {
    attempts += 1
    if (attempts === 1) return jsonResponse(429, 'rate limited')
    return sseResponse(['data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'])
  }) as typeof fetch
  const gateway = new HttpClientGateway(config, runtime(fetchImpl))
  const result = await collect(gateway.stream(request()))
  assert.equal(attempts, 2)
  assert.ok(result.some((chunk) => chunk.type === 'text' && chunk.text === 'ok'))
})

test('missing key and offline fail without network', async () => {
  let called = 0
  const fetchImpl = (async () => {
    called += 1
    return sseResponse([])
  }) as typeof fetch

  const missing = new HttpClientGateway(config, {
    ...runtime(fetchImpl),
    getKey: async () => null,
  })
  await assert.rejects(
    () => collect(missing.stream(request())),
    (error: unknown) => error instanceof GatewayError && error.code === 'missing_key',
  )

  const offline = new HttpClientGateway(config, {
    ...runtime(fetchImpl),
    isOnline: () => false,
  })
  await assert.rejects(
    () => collect(offline.stream(request())),
    (error: unknown) => error instanceof GatewayError && error.code === 'offline',
  )
  assert.equal(called, 0)
})

test('aborted request stops before fetch', async () => {
  let called = 0
  const fetchImpl = (async () => {
    called += 1
    return sseResponse([])
  }) as typeof fetch
  const controller = new AbortController()
  controller.abort()
  const gateway = new HttpClientGateway(config, runtime(fetchImpl))
  await assert.rejects(
    () => collect(gateway.stream(request(controller.signal))),
    (error: unknown) => error instanceof Error && error.name === 'AbortError',
  )
  assert.equal(called, 0)
})

test('本地服务商关闭思考时下发 reasoning_effort，在线服务商不下发', async () => {
  const bodies: any[] = []
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')))
    return sseResponse([
      'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ])
  }) as typeof fetch

  const local = new HttpClientGateway(
    { ...config, baseUrl: 'http://127.0.0.1:11434/v1' },
    runtime(fetchImpl),
  )
  await collect(local.stream({ ...request(), thinking: false }))
  assert.equal(bodies[0].reasoning_effort, 'none')

  const cloud = new HttpClientGateway(config, runtime(fetchImpl))
  await collect(cloud.stream({ ...request(), thinking: false }))
  assert.equal(bodies[1].reasoning_effort, undefined)

  await collect(local.stream({ ...request(), thinking: true }))
  assert.equal(bodies[2].reasoning_effort, undefined)
})

test('百炼与方舟按预设下发关闭思考字段，未知端点不下发', async () => {
  const bodies: any[] = []
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')))
    return sseResponse([
      'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ])
  }) as typeof fetch

  const bailian = new HttpClientGateway(
    { ...config, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    runtime(fetchImpl),
  )
  await collect(bailian.stream({ ...request(), thinking: false }))
  assert.equal(bodies[0].enable_thinking, false)

  await collect(bailian.stream({ ...request(), thinking: true }))
  assert.equal(bodies[1].enable_thinking, undefined)

  const ark = new HttpClientGateway(
    { ...config, baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' },
    runtime(fetchImpl),
  )
  await collect(ark.stream({ ...request(), thinking: false }))
  assert.deepEqual(bodies[2].thinking, { type: 'disabled' })

  const unknown = new HttpClientGateway(config, runtime(fetchImpl))
  await collect(unknown.stream({ ...request(), thinking: false }))
  assert.equal(bodies[3].enable_thinking, undefined)
  assert.equal(bodies[3].thinking, undefined)
  assert.equal(bodies[3].reasoning_effort, undefined)
})

test('Anthropic 与 Gemini 关闭思考走 providerOptions', async () => {
  const bodies: any[] = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')))
    return String(input).includes('anthropic.com')
      ? sseResponse([
          'data: {"type":"message_start","message":{"id":"m1","type":"message","role":"assistant","content":[],"model":"mock-model","stop_reason":null,"usage":{"input_tokens":3,"output_tokens":0}}}\n\n',
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
          'data: {"type":"content_block_stop","index":0}\n\n',
          'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n',
          'data: {"type":"message_stop"}\n\n',
        ])
      : sseResponse([
          'data: {"candidates":[{"content":{"parts":[{"text":"ok"}],"role":"model"},"finishReason":"STOP"}]}\n\n',
        ])
  }) as typeof fetch

  const anthropic = new HttpClientGateway(
    { ...config, kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' },
    runtime(fetchImpl),
  )
  await collect(anthropic.stream({ ...request(), thinking: false }))
  assert.deepEqual(bodies[0].thinking, { type: 'disabled' })

  const gemini = new HttpClientGateway(
    {
      ...config,
      kind: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    },
    runtime(fetchImpl),
  )
  await collect(gemini.stream({ ...request(), thinking: false }))
  assert.equal(bodies[1].generationConfig?.thinkingConfig?.thinkingBudget, 0)
})

test('首字超时返回 timeout 且提示等待输出', async () => {
  const fetchImpl = (async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start() {
          // 保持连接但不下发任何内容
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    )) as typeof fetch
  const gateway = new HttpClientGateway(config, runtime(fetchImpl))
  await assert.rejects(
    () =>
      collect(
        gateway.stream({
          ...request(),
          firstTokenTimeoutMs: 30,
          idleTimeoutMs: 1000,
          timeoutMs: 1000,
        }),
      ),
    (error: unknown) =>
      error instanceof GatewayError &&
      error.code === 'timeout' &&
      /等待模型首个输出/.test(error.message),
  )
})

test('持续出字后静默超时返回 timeout，思考块也算活跃', async () => {
  const fetchImpl = (async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode('data: {"choices":[{"delta":{"reasoning":"想一下"}}]}\n\n'),
          )
          // 之后保持静默，不关闭流
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    )) as typeof fetch
  const gateway = new HttpClientGateway(config, runtime(fetchImpl))
  await assert.rejects(
    () =>
      collect(
        gateway.stream({
          ...request(),
          firstTokenTimeoutMs: 1000,
          idleTimeoutMs: 40,
          timeoutMs: 1000,
        }),
      ),
    (error: unknown) =>
      error instanceof GatewayError && error.code === 'timeout' && /输出中断/.test(error.message),
  )
})

test('思考增量持续时按内容时限断开，不靠总时限兜底', async () => {
  // v6 实测：思考链一直吐 reasoning，首字与空档计时被反复续命，只有 600 秒总时限能停。
  const fetchImpl = (async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (let index = 0; index < 40; index += 1) {
            setTimeout(() => {
              try {
                controller.enqueue(
                  encoder.encode('data: {"choices":[{"delta":{"reasoning":"再想想"}}]}\n\n'),
                )
              } catch {
                // 计时器触发后流已取消。
              }
            }, index * 5)
          }
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    )) as typeof fetch
  const gateway = new HttpClientGateway(config, runtime(fetchImpl))
  await assert.rejects(
    () =>
      collect(
        gateway.stream({
          ...request(),
          firstTokenTimeoutMs: 5000,
          idleTimeoutMs: 5000,
          contentTimeoutMs: 60,
          timeoutMs: 5000,
        }),
      ),
    (error: unknown) =>
      error instanceof GatewayError &&
      error.code === 'timeout' &&
      /持续思考超过/.test(error.message) &&
      /仍未开始输出内容/.test(error.message),
  )
})

test('思考后按时出字时内容时限不触发', async () => {
  const fetchImpl = (async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode('data: {"choices":[{"delta":{"reasoning":"想一下"}}]}\n\n'),
          )
          setTimeout(() => {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"答"}}]}\n\n'))
            controller.close()
          }, 40)
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    )) as typeof fetch
  const gateway = new HttpClientGateway(config, runtime(fetchImpl))
  const chunks = await collect(
    gateway.stream({
      ...request(),
      firstTokenTimeoutMs: 5000,
      idleTimeoutMs: 5000,
      contentTimeoutMs: 300,
      timeoutMs: 5000,
    }),
  )
  assert.equal(chunks.filter((chunk) => chunk.type === 'text').length, 1)
  assert.equal(chunks.at(-1)?.type, 'done')
})

test('mock gateway replays scripted steps', async () => {
  const gateway = createMockGateway([
    [
      { text: '先查资料' },
      { toolCall: { id: 'c1', name: 'search_text', arguments: { query: '系统' } } },
    ],
    [{ text: '答案' }],
  ])
  const first = await collect(gateway.stream(request()))
  const second = await collect(gateway.stream(request()))
  assert.equal(first.at(-1)?.type, 'done')
  assert.ok(first.some((chunk) => chunk.type === 'tool_call'))
  assert.deepEqual(
    second.filter((chunk) => chunk.type === 'text'),
    [{ type: 'text', text: '答案' }],
  )
  assert.equal(gateway.calls.length, 2)
})

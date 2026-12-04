import test from 'node:test'
import assert from 'node:assert/strict'
import { ToolPipeline } from './tools.ts'
import type { ToolDefinition } from '@glossa/plugin-api'

const context = (overrides: Partial<{ pluginId: string; bookId: string | null }> = {}) => ({
  pluginId: 'test.plugin',
  bookId: 'book-1',
  signal: new AbortController().signal,
  ...overrides,
})

const tool = (overrides: Partial<ToolDefinition> = {}): ToolDefinition => ({
  id: 'test.echo',
  version: '1.0.0',
  description: '回显',
  inputSchema: { type: 'object' },
  permission: 'data:read:library',
  sideEffects: 'none',
  confirmation: 'never',
  timeoutMs: 1000,
  idempotent: true,
  execute: async (input) => ({ ok: true, data: input }),
  ...overrides,
})

test('只读工具直接执行并记录审计', async () => {
  const records: unknown[] = []
  const pipeline = new ToolPipeline({
    checkPermission: () => true,
    audit: (record) => records.push(record),
    now: (() => {
      let value = 0
      return () => (value += 5)
    })(),
  })
  pipeline.register(tool())

  const result = await pipeline.execute('test.echo', { text: 'hi' }, context())
  assert.deepEqual(result, { ok: true, data: { text: 'hi' } })
  assert.equal(records.length, 1)
  const [record] = records as Array<Record<string, unknown> & { inputHash: string }>
  assert.match(record.inputHash, /^[0-9a-f]{64}$/)
  assert.deepEqual(
    { ...record, inputHash: 'hash' },
    {
      pluginId: 'test.plugin',
      resourceId: undefined,
      toolId: 'test.echo',
      permission: 'data:read:library',
      inputHash: 'hash',
      approval: 'unavailable',
      ok: true,
      durationMs: 5,
      errorCode: undefined,
    },
  )
})

test('未配置权限检查时默认拒绝', async () => {
  const pipeline = new ToolPipeline()
  pipeline.register(tool())

  const result = await pipeline.execute('test.echo', {}, context())
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'PERMISSION_DENIED')
})

test('写操作必须获得 allowed-once', async () => {
  let approvals = 0
  const pipeline = new ToolPipeline({
    checkPermission: () => true,
    approve: async () => {
      approvals += 1
      return 'rejected'
    },
  })
  pipeline.register(tool({ sideEffects: 'write', confirmation: 'on-write' }))

  const rejected = await pipeline.execute('test.echo', {}, context())
  assert.equal(rejected.error?.code, 'APPROVAL_REJECTED')

  const allowed = new ToolPipeline({
    checkPermission: () => true,
    approve: async () => 'allowed-once',
  })
  allowed.register(tool({ sideEffects: 'write', confirmation: 'on-write' }))
  assert.equal((await allowed.execute('test.echo', {}, context())).ok, true)
  assert.equal(approvals, 1)
})

test('写操作缺少审批入口时失败关闭', async () => {
  const pipeline = new ToolPipeline({ checkPermission: () => true })
  pipeline.register(tool({ sideEffects: 'write', confirmation: 'on-write' }))

  const result = await pipeline.execute('test.echo', {}, context())
  assert.equal(result.error?.code, 'APPROVAL_REJECTED')
})

test('未知审批结果按拒绝处理', async () => {
  const pipeline = new ToolPipeline({
    checkPermission: () => true,
    approve: async () => 'maybe' as never,
  })
  pipeline.register(tool({ sideEffects: 'write', confirmation: 'always' }))

  const result = await pipeline.execute('test.echo', {}, context())
  assert.equal(result.error?.code, 'APPROVAL_REJECTED')
  assert.match(result.error?.message ?? '', /rejected/)
})

test('超时返回 TIMEOUT 并中止执行', async () => {
  const pipeline = new ToolPipeline({ checkPermission: () => true })
  pipeline.register(
    tool({
      timeoutMs: 5,
      execute: (_input, ctx) =>
        new Promise((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    }),
  )

  const result = await pipeline.execute('test.echo', {}, context())
  assert.equal(result.error?.code, 'TIMEOUT')
})

test('执行器不响应信号时，超时仍按时结束且只审计一次', async () => {
  const records: Array<{ errorCode?: string }> = []
  const pipeline = new ToolPipeline({
    checkPermission: () => true,
    audit: (record) => records.push(record),
  })
  pipeline.register(
    tool({
      timeoutMs: 5,
      execute: () => new Promise(() => {}),
    }),
  )

  const started = Date.now()
  const result = await pipeline.execute('test.echo', {}, context())
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'TIMEOUT')
  assert.ok(Date.now() - started < 500)
  assert.equal(records.length, 1)
  assert.equal(records[0]?.errorCode, 'TIMEOUT')
})

test('超时后的迟到成功不覆写结果，也不二次审计', async () => {
  const records: Array<{ errorCode?: string }> = []
  const pipeline = new ToolPipeline({
    checkPermission: () => true,
    audit: (record) => records.push(record),
  })
  pipeline.register(
    tool({
      timeoutMs: 5,
      execute: () =>
        new Promise((resolve) => {
          setTimeout(() => resolve({ ok: true, data: 'late' }), 40)
        }),
    }),
  )

  const result = await pipeline.execute('test.echo', {}, context())
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'TIMEOUT')
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(records.length, 1)
  assert.equal(records[0]?.errorCode, 'TIMEOUT')
})

test('执行器不响应信号时，外部取消也能及时返回', async () => {
  const controller = new AbortController()
  const pipeline = new ToolPipeline({ checkPermission: () => true })
  pipeline.register(
    tool({
      timeoutMs: 1000,
      execute: () => new Promise(() => {}),
    }),
  )

  const pending = pipeline.execute(
    'test.echo',
    {},
    {
      pluginId: 'test.plugin',
      bookId: null,
      signal: controller.signal,
    },
  )
  controller.abort()
  const result = await pending
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'CANCELLED')
})

test('外部取消返回 CANCELLED', async () => {
  const controller = new AbortController()
  const pipeline = new ToolPipeline({ checkPermission: () => true })
  pipeline.register(
    tool({
      timeoutMs: 1000,
      execute: (_input, ctx) =>
        new Promise((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () => reject(new Error('cancelled')))
        }),
    }),
  )

  const pending = pipeline.execute(
    'test.echo',
    {},
    {
      pluginId: 'test.plugin',
      bookId: null,
      signal: controller.signal,
    },
  )
  controller.abort()
  const result = await pending
  assert.equal(result.error?.code, 'CANCELLED')
})

test('重复工具 id 拒绝注册，disposer 可撤销', () => {
  const pipeline = new ToolPipeline()
  const disposable = pipeline.register(tool())
  assert.throws(() => pipeline.register(tool()), /already registered/)
  disposable.dispose()
  assert.equal(pipeline.get('test.echo'), undefined)
})

test('未知工具返回 NOT_FOUND', async () => {
  const pipeline = new ToolPipeline({ checkPermission: () => true })
  const result = await pipeline.execute('test.missing', {}, context())
  assert.equal(result.error?.code, 'NOT_FOUND')
})

test('入参按 inputSchema 校验，缺失必填字段或类型不符时不执行', async () => {
  let calls = 0
  const pipeline = new ToolPipeline({ checkPermission: () => true })
  pipeline.register(
    tool({
      inputSchema: {
        type: 'object',
        required: ['bookId', 'count'],
        properties: {
          bookId: { type: 'string', minLength: 1 },
          count: { type: 'integer', minimum: 1 },
        },
        additionalProperties: false,
      },
      execute: async () => {
        calls += 1
        return { ok: true, data: null }
      },
    }),
  )

  const missing = await pipeline.execute('test.echo', { bookId: 'b' }, context())
  assert.equal(missing.error?.code, 'INVALID_INPUT')
  assert.match(missing.error?.message ?? '', /count/)

  const wrongType = await pipeline.execute('test.echo', { bookId: 'b', count: '2' }, context())
  assert.equal(wrongType.error?.code, 'INVALID_INPUT')

  const extra = await pipeline.execute(
    'test.echo',
    { bookId: 'b', count: 2, extra: true },
    context(),
  )
  assert.equal(extra.error?.code, 'INVALID_INPUT')

  assert.equal(calls, 0)
  assert.equal((await pipeline.execute('test.echo', { bookId: 'b', count: 2 }, context())).ok, true)
  assert.equal(calls, 1)
})

test('非法入参在审批之前被拒绝', async () => {
  let approvals = 0
  const pipeline = new ToolPipeline({
    checkPermission: () => true,
    approve: async () => {
      approvals += 1
      return 'allowed-once'
    },
  })
  pipeline.register(
    tool({
      sideEffects: 'write',
      confirmation: 'always',
      inputSchema: { type: 'object', required: ['id'] },
    }),
  )

  const result = await pipeline.execute('test.echo', {}, context())
  assert.equal(result.error?.code, 'INVALID_INPUT')
  assert.equal(approvals, 0)
})

test('写错的 schema 在注册期直接失败，标准关键字可注册', () => {
  const pipeline = new ToolPipeline()
  assert.throws(
    () => pipeline.register(tool({ inputSchema: { type: 'object', pattern: '(' } })),
    /unsupported inputSchema: invalid schema pattern/,
  )
  assert.equal(pipeline.get('test.echo'), undefined)
  assert.throws(
    () =>
      pipeline.register(
        tool({
          outputSchema: { type: 'object', properties: { count: { type: 'nope' } } },
        }),
      ),
    /unsupported outputSchema: invalid schema type/,
  )
  assert.equal(pipeline.get('test.echo'), undefined)

  const disposable = pipeline.register(
    tool({ inputSchema: { type: 'object', oneOf: [{ required: ['a'] }] } }),
  )
  assert.ok(pipeline.get('test.echo'))
  disposable.dispose()
})

test('输出按 outputSchema 校验，不符时返回 INTERNAL 且不记成功', async () => {
  const records: Array<{ ok: boolean; errorCode?: string }> = []
  const pipeline = new ToolPipeline({
    checkPermission: () => true,
    audit: (record) => records.push(record),
  })
  pipeline.register(
    tool({
      outputSchema: {
        type: 'object',
        required: ['count'],
        properties: { count: { type: 'integer' } },
        additionalProperties: false,
      },
      execute: async () => ({ ok: true, data: { count: 'two' } }),
    }),
  )

  const result = await pipeline.execute('test.echo', {}, context())
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'INTERNAL')
  assert.match(result.error?.message ?? '', /输出不符合契约/)
  assert.deepEqual(
    { ok: records[0]?.ok, errorCode: records[0]?.errorCode },
    { ok: false, errorCode: 'INTERNAL' },
  )

  pipeline.register(
    tool({
      id: 'test.valid',
      outputSchema: {
        type: 'object',
        required: ['count'],
        properties: { count: { type: 'integer' } },
      },
      execute: async () => ({ ok: true, data: { count: 2 } }),
    }),
  )
  assert.equal((await pipeline.execute('test.valid', {}, context())).ok, true)
})

test('审计带 resourceId 与稳定输入摘要，正文不进入记录', async () => {
  const records: Array<{ resourceId?: string; inputHash: string }> = []
  const pipeline = new ToolPipeline({
    checkPermission: () => true,
    audit: (record) => records.push(record),
  })
  pipeline.register(
    tool({
      resourceId: 'annotation.create',
      execute: async () => ({ ok: true, data: null }),
    }),
  )

  await pipeline.execute('test.echo', { quote: '正文片段', bookId: 'b' }, context())
  await pipeline.execute('test.echo', { bookId: 'b', quote: '正文片段' }, context())
  await pipeline.execute('test.echo', { quote: '另一段', bookId: 'b' }, context())

  assert.equal(records[0]?.resourceId, 'annotation.create')
  assert.match(records[0]?.inputHash ?? '', /^[0-9a-f]{64}$/)
  assert.equal(records[0]?.inputHash, records[1]?.inputHash)
  assert.notEqual(records[0]?.inputHash, records[2]?.inputHash)
  assert.equal(JSON.stringify(records).includes('正文片段'), false)
})

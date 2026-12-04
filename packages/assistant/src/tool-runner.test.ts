import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ToolExecutor } from './events.ts'
import { executeWithLimit } from './tool-runner.ts'

const toolWith = (execute: ToolExecutor['execute']): ToolExecutor => ({
  name: 'probe',
  description: 'probe',
  permission: 'read',
  timeoutMs: 5_000,
  parameters: { type: 'object', properties: {} },
  execute,
})

const signal = () => new AbortController().signal

test('executeWithLimit turns string rejections into Errors', async () => {
  // Tauri invoke 以字符串 reject；直接抛原始字符串会让框架给错误挂 cause 时失败。
  const tool = toolWith(async () => {
    throw '项目不存在'
  })
  await assert.rejects(executeWithLimit(tool, {}, signal()), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.equal(error.message, '项目不存在')
    return true
  })
})

test('executeWithLimit 超时中止子信号', async () => {
  let seen: AbortSignal | undefined
  const tool: ToolExecutor = {
    ...toolWith(() => new Promise(() => {})),
    timeoutMs: 5,
    execute: (_args, context) => {
      seen = context.signal
      return new Promise(() => {})
    },
  }
  await assert.rejects(executeWithLimit(tool, {}, signal()), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.equal(error.name, 'TimeoutError')
    return true
  })
  assert.equal(seen?.aborted, true)
})

test('父信号取消会中止子信号', async () => {
  const parent = new AbortController()
  let seen: AbortSignal | undefined
  const tool: ToolExecutor = {
    ...toolWith(() => new Promise(() => {})),
    timeoutMs: 5_000,
    execute: (_args, context) => {
      seen = context.signal
      return new Promise(() => {})
    },
  }
  const pending = executeWithLimit(tool, {}, parent.signal)
  parent.abort()
  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.equal(error.name, 'AbortError')
    return true
  })
  assert.equal(seen?.aborted, true)
})

test('executeWithLimit keeps Error instances and synchronous throws', async () => {
  const original = new Error('库忙')
  const asyncTool = toolWith(async () => {
    throw original
  })
  await assert.rejects(
    executeWithLimit(asyncTool, {}, signal()),
    (error: unknown) => error === original,
  )

  const syncTool = toolWith(() => {
    throw '同步失败'
  })
  await assert.rejects(executeWithLimit(syncTool, {}, signal()), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.equal(error.message, '同步失败')
    return true
  })
})

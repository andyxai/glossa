import test from 'node:test'
import assert from 'node:assert/strict'
import { ModelRouteError, resolveModelRole } from './router.ts'

test('角色路由：chat.main 使用主模型', () => {
  const resolved = resolveModelRole('chat.main', {
    providerId: 'bailian',
    main: 'qwen-plus',
    fast: 'qwen-turbo',
  })
  assert.deepEqual(resolved, {
    role: 'chat.main',
    providerId: 'bailian',
    model: 'qwen-plus',
  })
})

test('角色路由：chat.fast 未配置时退到 chat.main', () => {
  const resolved = resolveModelRole('chat.fast', {
    providerId: 'bailian',
    main: 'qwen-plus',
  })
  assert.equal(resolved.model, 'qwen-plus')
})

test('角色路由：chat.fast 单独配置时用自己的模型', () => {
  const resolved = resolveModelRole('chat.fast', {
    providerId: 'bailian',
    main: 'qwen-plus',
    fast: 'qwen-turbo',
  })
  assert.equal(resolved.model, 'qwen-turbo')
})

test('角色路由：未配置服务商明确报错', () => {
  assert.throws(
    () => resolveModelRole('chat.main', { main: 'qwen-plus' }),
    (error: unknown) => error instanceof ModelRouteError && error.code === 'not_configured',
  )
  assert.throws(() => resolveModelRole('chat.main', null), ModelRouteError)
})

test('角色路由：未配置模型明确报错，不静默换模型', () => {
  assert.throws(
    () => resolveModelRole('chat.main', { providerId: 'bailian', main: '   ' }),
    (error: unknown) => error instanceof ModelRouteError && error.code === 'missing_model',
  )
  assert.throws(
    () => resolveModelRole('chat.fast', { providerId: 'bailian' }),
    (error: unknown) => error instanceof ModelRouteError && error.code === 'missing_model',
  )
})

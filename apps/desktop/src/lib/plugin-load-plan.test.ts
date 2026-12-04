import assert from 'node:assert/strict'
import test from 'node:test'
import type { PluginManifest } from '@glossa/plugin-api'
import { buildUserPluginLoadPlan, type LoadPlanEntry } from './plugin-load-plan.ts'

const manifest = (id: string, extra: Partial<PluginManifest> = {}): PluginManifest => ({
  id,
  name: id,
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'MIT',
  execution: 'data',
  platforms: ['macos', 'windows', 'linux'],
  permissions: { required: [] },
  ...extra,
})

const entry = (id: string, extra: Partial<PluginManifest> = {}): LoadPlanEntry => ({
  id,
  version: '1.0.0',
  root: `/plugins/${id}/1.0.0`,
  manifest: manifest(id, extra),
  trustTier: 'tofu',
})

const plan = (
  entries: LoadPlanEntry[],
  host: Partial<{
    hostPluginIds: string[]
    hostCapabilities: string[]
  }> = {},
) =>
  buildUserPluginLoadPlan(entries, {
    platform: 'macos',
    hostPluginIds: host.hostPluginIds ?? [],
    hostCapabilities: host.hostCapabilities ?? [],
  })

test('按依赖闭包拓扑排序，依赖先行', () => {
  const result = plan([
    entry('acme.a', { dependencies: { plugins: { 'acme.b': '^1.0.0' } } }),
    entry('acme.b', { dependencies: { plugins: { 'acme.c': '^1.0.0' } } }),
    entry('acme.c'),
  ])
  assert.deepEqual(
    result.order.map((item) => item.id),
    ['acme.c', 'acme.b', 'acme.a'],
  )
  assert.deepEqual(result.skipped, [])
})

test('缺依赖的插件跳过，其余插件继续装载', () => {
  const result = plan([
    entry('acme.a', { dependencies: { plugins: { 'acme.ghost': '^2.0.0' } } }),
    entry('acme.b'),
  ])
  assert.deepEqual(
    result.order.map((item) => item.id),
    ['acme.b'],
  )
  assert.equal(result.skipped.length, 1)
  assert.equal(result.skipped[0].id, 'acme.a')
  assert.equal(result.skipped[0].reason, 'missing-dependency')
  assert.match(result.skipped[0].message, /acme\.ghost/)
})

test('依赖成环的整条链路跳过', () => {
  const result = plan([
    entry('acme.a', { dependencies: { plugins: { 'acme.b': '^1.0.0' } } }),
    entry('acme.b', { dependencies: { plugins: { 'acme.a': '^1.0.0' } } }),
    entry('acme.c'),
  ])
  assert.deepEqual(
    result.order.map((item) => item.id),
    ['acme.c'],
  )
  assert.deepEqual(result.skipped.map((item) => [item.id, item.reason]).sort(), [
    ['acme.a', 'cycle'],
    ['acme.b', 'cycle'],
  ])
})

test('平台不支持的插件跳过', () => {
  const result = plan([entry('acme.win', { platforms: ['windows'] }), entry('acme.mac')])
  assert.deepEqual(
    result.order.map((item) => item.id),
    ['acme.mac'],
  )
  assert.deepEqual(
    result.skipped.map((item) => [item.id, item.reason]),
    [['acme.win', 'platform']],
  )
})

test('依赖宿主内置插件不判为缺失', () => {
  const result = plan(
    [entry('acme.a', { dependencies: { plugins: { 'builtin.lookup': '^1.0.0' } } })],
    { hostPluginIds: ['builtin.lookup'] },
  )
  assert.deepEqual(
    result.order.map((item) => item.id),
    ['acme.a'],
  )
  assert.deepEqual(result.skipped, [])
})

test('能力依赖由宿主声明满足', () => {
  const withHost = plan(
    [entry('acme.a', { dependencies: { capabilities: ['action.lookup@1'] } })],
    { hostCapabilities: ['action.lookup@1'] },
  )
  assert.deepEqual(
    withHost.order.map((item) => item.id),
    ['acme.a'],
  )

  const withoutHost = plan([
    entry('acme.a', { dependencies: { capabilities: ['action.lookup@1'] } }),
  ])
  assert.deepEqual(withoutHost.order, [])
  assert.equal(withoutHost.skipped[0]?.reason, 'missing-dependency')
})

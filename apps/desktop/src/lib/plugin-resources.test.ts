import test from 'node:test'
import assert from 'node:assert/strict'
import { categoryLabel, groupResourcesByCategory } from './plugin-resource-groups.ts'
import type { PluginResource } from './plugins.ts'

const resource = (
  overrides: Partial<PluginResource> & Pick<PluginResource, 'key'>,
): PluginResource => ({
  pluginId: 'com.example.demo',
  resourceId: overrides.key,
  kind: 'provider',
  slot: 'action.lookup',
  slotLabel: '查词',
  label: overrides.key,
  category: 'language.dictionary',
  categories: ['language.dictionary'],
  enabled: true,
  toggleable: true,
  ...overrides,
})

test('按主类别分组并按固定顺序排列', () => {
  const groups = groupResourcesByCategory([
    resource({ key: 'a', category: 'ui.theme', categories: ['ui.theme'] }),
    resource({ key: 'b', category: 'language.dictionary' }),
    resource({ key: 'c', category: 'ui.theme', categories: ['ui.theme'] }),
    resource({ key: 'd', category: 'custom.zone', categories: ['custom.zone'] }),
  ])
  assert.deepEqual(
    groups.map((group) => group.category),
    ['language.dictionary', 'ui.theme', 'custom.zone'],
  )
  assert.deepEqual(
    groups.map((group) => group.items.length),
    [1, 2, 1],
  )
})

test('已知类别给中文标签，未知类别原样返回', () => {
  assert.equal(categoryLabel('language.dictionary'), '语言 · 词典')
  assert.equal(categoryLabel('custom.zone'), 'custom.zone')
})

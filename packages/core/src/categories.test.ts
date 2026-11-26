import test from 'node:test'
import assert from 'node:assert/strict'
import type { PluginManifest } from '@glossa/plugin-api'
import { pluginCategoriesOf, pluginLanguagesOf, slotCategory } from './index.ts'

const manifest = (overrides: Partial<PluginManifest> = {}): PluginManifest => ({
  id: 'com.example.lookup',
  name: '示例查词',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'MIT',
  entry: 'dist/index.js',
  provides: [{ slot: 'action.lookup', id: 'lookup.example', contract: 1 }],
  permissions: { required: ['data:read:content'] },
  ...overrides,
})

test('类别缺省从槽位推导', () => {
  assert.deepEqual(pluginCategoriesOf(manifest()), ['language.dictionary'])
})

test('声明类别与推导类别取并集且去重', () => {
  const categories = pluginCategoriesOf(
    manifest({
      catalog: { categories: ['language.dictionary', 'ui.panel'] },
      provides: [
        { slot: 'action.lookup', id: 'lookup.example', contract: 1 },
        { slot: 'action.quiz', id: 'quiz.example', contract: 1 },
      ],
    }),
  )
  assert.deepEqual(categories, ['language.dictionary', 'ui.panel', 'learning.quiz'])
})

test('UI 主题、面板、命令与工具由贡献推导', () => {
  const categories = pluginCategoriesOf(
    manifest({
      provides: [],
      contributes: {
        themes: [{ id: 'theme.demo', name: '示例', palette: {} }],
        ui: [{ slot: 'settings.sections', id: 'demo.panel', title: '示例' }],
        tools: [
          {
            id: 'demo.count',
            displayName: '计数',
            description: '统计字数',
            whenToUse: ['需要统计字数时'],
          },
        ],
        commands: [{ id: 'demo.command', title: '示例命令' }],
      },
      permissions: { required: [] },
    }),
  )
  assert.deepEqual(categories, ['ui.panel', 'ui.theme', 'tool', 'ui.command'])
})

test('类别不含重复项', () => {
  const categories = pluginCategoriesOf(
    manifest({
      provides: [],
      catalog: { categories: ['tool'] },
      contributes: {
        tools: [
          {
            id: 'demo.count',
            displayName: '计数',
            description: '统计字数',
            whenToUse: ['需要统计字数时'],
          },
        ],
      },
    }),
  )
  assert.deepEqual(categories, ['tool'])
})

test('语言只由提供方声明汇总，归到基础语种并去重', () => {
  const languages = pluginLanguagesOf(
    manifest({
      provides: [
        {
          slot: 'action.lookup',
          id: 'lookup.example',
          contract: 1,
          languages: ['en', 'ja'],
        },
        {
          slot: 'action.quiz',
          id: 'quiz.example',
          contract: 1,
          languages: ['en-US', 'ZH-Hant'],
        },
      ],
    }),
  )
  assert.deepEqual(languages, ['en', 'ja', 'zh'])
})

test('未声明语言时返回空数组（表示与语言无关）', () => {
  assert.deepEqual(pluginLanguagesOf(manifest()), [])
})

test('槽位类别覆盖全部资源类型', () => {
  assert.equal(slotCategory('themes'), 'ui.theme')
  assert.equal(slotCategory('skills'), 'tool')
  assert.equal(slotCategory('action.lookup'), 'language.dictionary')
  assert.equal(slotCategory('settings.sections'), 'ui.panel')
})

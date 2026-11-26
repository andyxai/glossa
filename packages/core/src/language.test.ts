import assert from 'node:assert/strict'
import test from 'node:test'
import {
  languageDefinition,
  languageDirection,
  languageDisplayName,
  languageOf,
  lengthBudget,
  listLanguages,
  promptLanguageName,
  registerBuiltin,
  registerLanguages,
} from './index.ts'

test('内置语言表覆盖出厂语种', () => {
  const tags = listLanguages().map((item) => item.tag)
  assert.deepEqual(tags, [
    'zh-Hans',
    'zh-Hant',
    'en',
    'ja',
    'ko',
    'es',
    'fr',
    'pt',
    'ru',
    'ar',
    'th',
  ])
  assert.deepEqual(lengthBudget('ja', 120), { value: 132, unit: '字' })
  assert.equal(languageDisplayName('es'), 'Español（西班牙语）')
})

test('插件语言参数并入系统语言表，dispose 后撤回', () => {
  const registration = registerLanguages('test.lang-pack', [
    {
      tag: 'he',
      nativeName: 'עברית',
      zhName: '希伯来语',
      enName: 'Hebrew',
      direction: 'rtl',
      length: { unit: '词', ratio: 0.5 },
    },
  ])
  assert.equal(languageDefinition('he')?.zhName, '希伯来语')
  assert.equal(languageDirection('he-IL'), 'rtl')
  assert.deepEqual(languageOf('he').length, { unit: '词', ratio: 0.5 })
  assert.deepEqual(lengthBudget('he', 100), { value: 50, unit: '词' })
  assert.equal(promptLanguageName('he'), '希伯来语（עברית, he）')
  assert.ok(listLanguages().some((item) => item.tag === 'he'))

  registration.dispose()
  assert.equal(languageDefinition('he'), null)
  assert.deepEqual(lengthBudget('he', 100), { value: 100, unit: '字' })
})

test('后注册覆盖先注册，旧 dispose 不误删新值', () => {
  const first = registerLanguages('a', [{ tag: 'he', zhName: '甲' }])
  const second = registerLanguages('b', [{ tag: 'he', zhName: '乙' }])
  assert.equal(languageDefinition('he')?.zhName, '乙')
  first.dispose()
  assert.equal(languageDefinition('he')?.zhName, '乙')
  second.dispose()
  assert.equal(languageDefinition('he'), null)
})

test('内置插件注册同样带入语言参数，dispose 后撤回', () => {
  const disposable = registerBuiltin(
    {
      id: 'builtin.lang-test',
      name: '语言样例',
      type: 'pack',
      version: '1.0.0',
      apiVersion: 1,
      engines: { glossa: '>=0.1 <1' },
      license: 'MIT',
      entry: './dist/index.js',
      provides: [{ slot: 'action.lookup', id: 'lookup.lang-test', contract: 1 }],
      permissions: { required: [] },
      catalog: {
        languages: [{ tag: 'he', zhName: '希伯来语', direction: 'rtl' }],
      },
    },
    [],
  )
  assert.equal(languageDefinition('he')?.zhName, '希伯来语')
  disposable.dispose()
  assert.equal(languageDefinition('he'), null)
})

test('未注册标签按自身补齐，不因缺表崩溃', () => {
  const definition = languageOf('tlh')
  assert.equal(definition.tag, 'tlh')
  assert.equal(definition.direction, 'ltr')
  assert.equal(languageDisplayName('tlh'), 'tlh')
  assert.deepEqual(lengthBudget('tlh', 30), { value: 30, unit: '字' })
})

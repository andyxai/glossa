import test from 'node:test'
import assert from 'node:assert/strict'
import {
  API_VERSION,
  EVENT_TOPICS,
  HOST_VERSION,
  SLOTS,
  UI_SLOTS,
  declaresProvider,
  executionOf,
  isKnownPermission,
  isKnownTopic,
  resolveSlotParameters,
  satisfiesRange,
  slotParameterError,
  supportsPlatform,
  validateManifest,
  type PluginManifest,
} from './index.ts'
import {
  FRAME_CHANNEL,
  FRAME_SPACING_SCALE,
  FRAME_TEXT_SIZE_KEYS,
  isFrameMessage,
  type FrameTheme,
} from './protocol.ts'

const validManifest = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'com.example.lookup',
  name: '示例查词',
  version: '1.2.0',
  apiVersion: API_VERSION,
  engines: { glossa: '>=0.1 <1' },
  license: 'MIT',
  entry: 'dist/index.js',
  provides: [
    {
      slot: 'action.lookup',
      id: 'lookup.example',
      contract: SLOTS['action.lookup'].contractVersion,
    },
  ],
  permissions: {
    required: ['data:read:content'],
    optional: ['storage:plugin'],
  },
  ...overrides,
})

const errorsOf = (input: unknown): string[] => {
  const result = validateManifest(input)
  return result.ok ? [] : result.errors
}

test('接受合法的 manifest', () => {
  const result = validateManifest(validManifest())
  assert.equal(result.ok, true)
})

test('接受声明私有 SQLite 的 manifest', () => {
  const result = validateManifest(
    validManifest({
      permissions: {
        required: ['data:read:content', 'storage:sql'],
        optional: ['storage:plugin'],
      },
      storage: { sqlite: { schemaVersion: 1, quotaMb: 64, backup: true } },
    }),
  )
  assert.equal(result.ok, true)
  assert.equal(isKnownPermission('storage:sql'), true)
})

test('私有 SQLite 必须声明 storage:sql', () => {
  const errors = errorsOf(validManifest({ storage: { sqlite: { schemaVersion: 1 } } }))
  assert.ok(errors.some((error) => error.includes('storage:sql')))
})

test('私有 SQLite 的版本与配额需在范围内', () => {
  const errors = errorsOf(
    validManifest({
      permissions: { required: ['data:read:content', 'storage:sql'] },
      storage: { sqlite: { schemaVersion: 0, quotaMb: 513, backup: 'yes' } },
    }),
  )
  assert.ok(errors.some((error) => error.includes('schemaVersion')))
  assert.ok(errors.some((error) => error.includes('quotaMb')))
  assert.ok(errors.some((error) => error.includes('backup')))
})

test('能力槽位定义保持稳定', () => {
  assert.deepEqual(Object.keys(SLOTS).sort(), [
    'action.ask',
    'action.lookup',
    'action.quiz',
    'document.ocr',
    'export.target',
    'graph.layout',
    'import.provider',
    'knowledge.embedder',
    'knowledge.processor',
    'knowledge.retriever',
    'reader.format',
    'reader.textFlow',
    'review.scheduler',
  ])
  assert.equal(SLOTS['reader.format'].cardinality, 'keyed')
  assert.equal(SLOTS['reader.textFlow'].cardinality, 'single')
  assert.equal(SLOTS['reader.textFlow'].defaultProvider, 'flow.auto')
  assert.equal(SLOTS['action.lookup'].cardinality, 'ordered')
  assert.equal(SLOTS['export.target'].cardinality, 'fanout')
  assert.equal(SLOTS['document.ocr'].defaultProvider, 'ocr.docling')
  assert.equal(SLOTS['knowledge.retriever'].cardinality, 'fanout')
  assert.equal(SLOTS['knowledge.embedder'].cardinality, 'single')
  for (const definition of Object.values(SLOTS)) {
    assert.equal(definition.contractVersion, 1)
  }
})

test('本地 OCR 槽位由宿主内置插件提供', () => {
  const provides = [{ slot: 'document.ocr', id: 'ocr.example', contract: 1 }]
  assert.deepEqual(errorsOf(validManifest({ provides })), [])
  assert.ok(
    errorsOf(validManifest({ provides, execution: 'worker' })).some((error) =>
      error.includes('document.ocr is reserved for builtin plugins'),
    ),
  )
})

test('reader.format 按扩展名分发', () => {
  const dispatch = SLOTS['reader.format'].dispatch
  assert.ok(dispatch)
  assert.equal(dispatch({ extension: '.PDF' }), 'format.pdf')
  assert.equal(dispatch({ fileName: 'book.epub' }), 'format.epub')
  assert.equal(dispatch({ fileName: 'no-extension' }), undefined)
})

test('reader.format 别名扩展名指向共用渲染器', () => {
  const dispatch = SLOTS['reader.format'].dispatch
  assert.ok(dispatch)
  assert.equal(dispatch({ extension: '.md' }), 'format.markdown')
  assert.equal(dispatch({ extension: 'htm' }), 'format.html')
  assert.equal(dispatch({ extension: '.azw' }), 'format.mobi')
  assert.equal(dispatch({ fileName: 'book.azw3' }), 'format.mobi')
  assert.equal(dispatch({ extension: '.fbz' }), 'format.fb2')
})

test('UI 挂载点由内核声明且全部为 list', () => {
  assert.deepEqual(Object.keys(UI_SLOTS).sort(), [
    'command.palette',
    'home.modules',
    'learning.workbench',
    'selection.toolbar',
    'settings.sections',
  ])
  for (const definition of Object.values(UI_SLOTS)) {
    assert.equal(definition.declaredBy, 'core')
    assert.equal(definition.cardinality, 'list')
    assert.ok(definition.mounts.includes('host'))
  }
  assert.deepEqual(UI_SLOTS['settings.sections'].mounts, ['host', 'frame'])
})

test('UI 贡献校验挂载点与条目字段', () => {
  const ui = (item: unknown) => validManifest({ contributes: { ui: [item] } })
  assert.deepEqual(
    errorsOf(ui({ slot: 'home.modules', id: 'home.clock', order: 10, title: '时钟' })),
    [],
  )
  assert.deepEqual(errorsOf(ui({ slot: 'command.palette', id: 'command.demo' })), [])
  assert.ok(
    errorsOf(ui({ slot: 'home.unknown', id: 'home.clock', order: 10, title: '时钟' })).some(
      (error) => error.includes('slot'),
    ),
  )
  assert.ok(
    errorsOf(ui({ slot: 'home.modules', id: 'Bad Id', order: 10, title: '时钟' })).some((error) =>
      error.includes('id'),
    ),
  )
  assert.ok(
    errorsOf(ui({ slot: 'home.modules', id: 'home.clock', order: 'x', title: '时钟' })).some(
      (error) => error.includes('order'),
    ),
  )
  assert.ok(
    errorsOf(ui({ slot: 'home.modules', id: 'home.clock', order: 10, title: '' })).some((error) =>
      error.includes('title'),
    ),
  )
})

test('事件主题只接受已登记主题与域通配', () => {
  assert.ok(EVENT_TOPICS.includes('reading.chapterFinished'))
  assert.equal(isKnownTopic('reading.chapterFinished'), true)
  assert.equal(isKnownTopic('reading.*'), true)
  assert.equal(isKnownTopic('agent.*'), true)
  assert.equal(isKnownTopic('unknown.*'), false)
  assert.equal(isKnownTopic('*'), false)
  assert.equal(isKnownTopic('reading.*.detail'), false)
})

test('拒绝非对象与 id 非法', () => {
  assert.deepEqual(errorsOf(null), ['manifest must be an object'])
  assert.ok(errorsOf(validManifest({ id: 'Com.Example' })).length > 0)
  assert.ok(errorsOf(validManifest({ id: 'com..example' })).length > 0)
  assert.ok(errorsOf(validManifest({ id: '' })).length > 0)
})

test('拒绝 name / version / license 非法', () => {
  assert.ok(errorsOf(validManifest({ name: '' })).length > 0)
  assert.ok(errorsOf(validManifest({ name: 'x'.repeat(81) })).length > 0)
  assert.ok(errorsOf(validManifest({ version: '1.2' })).length > 0)
  assert.ok(errorsOf(validManifest({ version: 'v1.2.0' })).length > 0)
  assert.ok(errorsOf(validManifest({ license: '' })).length > 0)
})

test('拒绝 apiVersion 不是当期值', () => {
  const errors = errorsOf(validManifest({ apiVersion: API_VERSION + 1 }))
  assert.ok(errors.some((error) => error.includes('apiVersion')))
})

test('拒绝 engines 缺失或空串', () => {
  assert.ok(errorsOf(validManifest({ engines: {} })).length > 0)
  assert.ok(errorsOf(validManifest({ engines: { glossa: '' } })).length > 0)
  assert.ok(errorsOf(validManifest({ engines: '>=0.1 <1' })).length > 0)
})

test('拒绝不安全的 entry 路径', () => {
  for (const entry of ['/etc/passwd', '..\\evil.js', '../evil.js', 'a/../../b.js']) {
    assert.ok(errorsOf(validManifest({ entry })).length > 0, entry)
  }
})

test('拒绝 provides 为空、槽位未知、provider id 非法', () => {
  assert.ok(errorsOf(validManifest({ provides: [] })).length > 0)
  assert.ok(errorsOf(validManifest({ provides: 'x' })).length > 0)
  assert.ok(
    errorsOf(
      validManifest({
        provides: [{ slot: 'reader.unknown', id: 'x', contract: 1 }],
      }),
    ).length > 0,
  )
  assert.ok(
    errorsOf(
      validManifest({
        provides: [{ slot: 'reader.format', id: 'Bad Id', contract: 1 }],
      }),
    ).length > 0,
  )
})

test('provider contract 接受 N 与 N-1，拒绝 N+1 与非整数', () => {
  const current = SLOTS['reader.format'].contractVersion
  const withContract = (contract: unknown) =>
    validManifest({
      provides: [{ slot: 'reader.format', id: 'format.example', contract }],
    })

  assert.deepEqual(errorsOf(withContract(current)), [])
  assert.deepEqual(errorsOf(withContract(current - 1)), [])
  assert.ok(errorsOf(withContract(current + 1)).length > 0)
  assert.ok(errorsOf(withContract(1.5)).length > 0)
})

test('拒绝未知权限与重复权限', () => {
  assert.ok(errorsOf(validManifest({ permissions: { required: ['net:everything'] } })).length > 0)
  assert.ok(
    errorsOf(
      validManifest({
        permissions: { required: ['data:read:content', 'data:read:content'] },
      }),
    ).length > 0,
  )
  assert.ok(
    errorsOf(
      validManifest({
        permissions: {
          required: ['storage:plugin'],
          optional: ['storage:plugin'],
        },
      }),
    ).length > 0,
  )
  assert.ok(errorsOf(validManifest({ permissions: { optional: [] } })).length > 0)
})

test('权限语法接受资源与作用域后缀，拒绝未知域', () => {
  assert.equal(isKnownPermission('data:read:content'), true)
  assert.equal(isKnownPermission('data:read:annotations'), true)
  assert.equal(isKnownPermission('storage:plugin@book:123'), true)
  assert.equal(isKnownPermission('net:http@host:example.com'), true)
  assert.equal(isKnownPermission('net:everything'), false)
  assert.equal(isKnownPermission('data:write:content'), false)
})

test('engines.glossa 区间匹配宿主版本', () => {
  assert.deepEqual(errorsOf(validManifest()), [])
  assert.deepEqual(errorsOf(validManifest({ engines: { glossa: '^0.1.0' } })), [])
  assert.deepEqual(errorsOf(validManifest({ engines: { glossa: '0.1.x' } })), [])
  assert.deepEqual(errorsOf(validManifest({ engines: { glossa: '>=0.0.1 <0.2.0' } })), [])
  assert.ok(
    errorsOf(validManifest({ engines: { glossa: '>=1.0.0' } })).some((error) =>
      error.includes('engines.glossa'),
    ),
  )
  assert.ok(errorsOf(validManifest({ engines: { glossa: 'not-a-range' } })).length > 0)
})

test('satisfiesRange 支持常见区间', () => {
  assert.equal(satisfiesRange('>=0.1 <1', HOST_VERSION), true)
  assert.equal(satisfiesRange('~0.1.0', HOST_VERSION), true)
  assert.equal(satisfiesRange('0.2.x || 0.1.x', HOST_VERSION), true)
  assert.equal(satisfiesRange('^0.2.0', HOST_VERSION), false)
  assert.equal(satisfiesRange('not-a-range', HOST_VERSION), false)
})

test('satisfiesRange 遵守 semver 预发布规则', () => {
  assert.equal(satisfiesRange('>=1.0.0', '1.0.0-beta'), false)
  assert.equal(satisfiesRange('>=1.0.0', '1.0.0'), true)
  assert.equal(satisfiesRange('>=1.0.0-beta', '1.0.0-beta.2'), true)
  assert.equal(satisfiesRange('^1.0.0-beta', '1.0.0'), true)
  assert.equal(satisfiesRange('^1.2.3', '1.2.3+build.5'), true)
  assert.equal(satisfiesRange('>=1.0.0', 'v1.0.0'), false)
})

test('预发布宿主不会被正式区间接受', () => {
  assert.deepEqual(errorsOf(validManifest()), [])
  assert.ok(validateManifest(validManifest(), '1.0.0-beta').ok === false)
  assert.equal(
    validateManifest(validManifest({ engines: { glossa: '>=1.0.0-beta' } }), '1.0.0-beta').ok,
    true,
  )
})

test('apiVersion 接受 N 与 N-1，拒绝 N+1 与非整数', () => {
  assert.deepEqual(errorsOf(validManifest({ apiVersion: API_VERSION })), [])
  assert.deepEqual(errorsOf(validManifest({ apiVersion: API_VERSION - 1 })), [])
  assert.ok(errorsOf(validManifest({ apiVersion: API_VERSION + 1 })).length > 0)
  assert.ok(errorsOf(validManifest({ apiVersion: 1.5 })).length > 0)
})

test('包类型与资源声明', () => {
  assert.deepEqual(errorsOf(validManifest({ type: 'pack' })), [])
  assert.ok(errorsOf(validManifest({ type: 'unknown' })).some((error) => error.includes('type')))

  const withResources = validManifest({
    type: 'pack',
    contributes: {
      themes: [{ id: 'theme.paper', name: '纸白', palette: themePalette() }],
    },
    resources: [
      { id: 'lookup.example', kind: 'provider', defaultEnabled: true },
      { id: 'theme.paper', kind: 'contribution', defaultEnabled: false },
    ],
  })
  assert.deepEqual(errorsOf(withResources), [])

  assert.ok(
    errorsOf(
      validManifest({
        resources: [{ id: 'lookup.missing', kind: 'provider' }],
      }),
    ).some((error) => error.includes('declared in provides')),
  )
  assert.ok(
    errorsOf(
      validManifest({
        resources: [{ id: 'lookup.example', kind: 'mystery' }],
      }),
    ).some((error) => error.includes('kind')),
  )
  assert.ok(
    errorsOf(
      validManifest({
        contributes: {
          themes: [{ id: 'theme.paper', name: '纸白', palette: themePalette() }],
        },
        resources: [{ id: 'theme.papper', kind: 'contribution' }],
      }),
    ).some((error) => error.includes('declared in contributes')),
  )
  assert.ok(
    errorsOf(
      validManifest({
        resources: [
          { id: 'lookup.example', kind: 'provider' },
          { id: 'lookup.example', kind: 'provider' },
        ],
      }),
    ).some((error) => error.includes('duplicated')),
  )
})

test('v1.1 分发字段：platforms / execution / dependencies', () => {
  const distributed = validManifest({
    platforms: ['macos', 'windows', 'linux'],
    execution: 'worker',
    dependencies: {
      plugins: { 'com.example.dict': '^2.0.0' },
      capabilities: ['action.lookup@1'],
    },
    package: { name: 'glossa-example' },
  })
  assert.deepEqual(errorsOf(distributed), [])
  const manifest = distributed as unknown as PluginManifest
  assert.equal(executionOf(manifest), 'worker')
  assert.equal(supportsPlatform(manifest, 'macos'), true)
  assert.equal(supportsPlatform(manifest, 'ios'), false)

  assert.ok(
    errorsOf(validManifest({ execution: 'process' })).some((error) => error.includes('execution')),
  )
  assert.deepEqual(errorsOf(validManifest({ platforms: [] })).length > 0, true)
  assert.ok(
    errorsOf(validManifest({ platforms: ['macos', 'plan9'] })).some((error) =>
      error.includes('platform'),
    ),
  )
  assert.ok(
    errorsOf(validManifest({ platforms: ['macos', 'macos'] })).some((error) =>
      error.includes('duplicate'),
    ),
  )
})

test('execution 在安装路径上必须显式声明', () => {
  assert.ok(
    validateManifest(validManifest(), HOST_VERSION, { requireExecution: true }).ok === false,
  )
  assert.ok(
    validateManifest(validManifest({ execution: 'worker' }), HOST_VERSION, {
      requireExecution: true,
    }).ok,
  )
})

test('iframe 必须有自包含 UI 入口，data 不得带代码入口', () => {
  assert.ok(
    errorsOf(validManifest({ execution: 'iframe' })).some((error) => error.includes('ui.entry')),
  )
  assert.deepEqual(
    errorsOf(
      validManifest({
        execution: 'iframe',
        ui: { entry: 'dist/frame.js', styles: 'dist/frame.css' },
      }),
    ),
    [],
  )
  assert.ok(
    errorsOf(validManifest({ execution: 'iframe', ui: { entry: '../frame.js' } })).some((error) =>
      error.includes('ui.entry'),
    ),
  )

  const dataPlugin = {
    id: 'com.example.dict',
    name: '示例词典',
    type: 'pack',
    version: '1.0.0',
    apiVersion: API_VERSION,
    engines: { glossa: '>=0.1 <1' },
    license: 'MIT',
    execution: 'data',
    resources: [{ id: 'dict.example', kind: 'contribution' }],
    contributes: { themes: [{ id: 'dict.example', name: '词典配色', palette: themePalette() }] },
    permissions: { required: [] },
  }
  assert.deepEqual(errorsOf(dataPlugin), [])
  assert.ok(
    errorsOf({ ...dataPlugin, entry: 'dist/index.js' }).some((error) =>
      error.includes('data plugin'),
    ),
  )
  assert.ok(
    errorsOf({ ...dataPlugin, ui: { entry: 'frame.js' } }).some((error) =>
      error.includes('data plugin'),
    ),
  )
  assert.ok(
    errorsOf({
      ...dataPlugin,
      contributes: {
        ...dataPlugin.contributes,
        ui: [{ slot: 'settings.sections', id: 'dict.panel' }],
      },
    }).some((error) => error.includes('contributes.ui')),
  )
  assert.ok(
    errorsOf({
      ...dataPlugin,
      provides: [{ slot: 'action.lookup', id: 'lookup.example', contract: 1 }],
    }).some((error) => error.includes('data plugin')),
  )
})

test('依赖声明校验 pluginId、区间、自依赖与能力契约', () => {
  const withDeps = (dependencies: unknown) => validManifest({ dependencies })
  assert.deepEqual(errorsOf(withDeps({ plugins: { 'com.example.dict': '^1.0.0' } })), [])
  assert.ok(
    errorsOf(withDeps({ plugins: { 'com.example.lookup': '^1.0.0' } })).some((error) =>
      error.includes('itself'),
    ),
  )
  assert.ok(
    errorsOf(withDeps({ plugins: { 'Bad Id': '^1.0.0' } })).some((error) => error.includes('key')),
  )
  assert.ok(
    errorsOf(withDeps({ plugins: { 'com.example.dict': 'latest' } })).some((error) =>
      error.includes('semver range'),
    ),
  )
  assert.deepEqual(errorsOf(withDeps({ capabilities: ['action.lookup@1'] })), [])
  assert.ok(
    errorsOf(withDeps({ capabilities: ['action.unknown@1'] })).some((error) =>
      error.includes('unknown capability'),
    ),
  )
  assert.ok(
    errorsOf(withDeps({ capabilities: ['action.lookup@9'] })).some((error) =>
      error.includes('incompatible'),
    ),
  )
})

test('命令贡献绑定宿主动作白名单', () => {
  const withItems = (items: unknown) => validManifest({ contributes: { commands: items } })
  assert.deepEqual(
    errorsOf(
      withItems([
        {
          id: 'demo.refresh',
          title: '刷新知识库',
          action: 'reader.knowledge',
          hint: '⌘R',
          keywords: ['refresh', '刷新'],
        },
      ]),
    ),
    [],
  )

  assert.ok(
    errorsOf(withItems([{ title: '刷新', action: 'reader.notes' }])).some((error) =>
      error.includes('id'),
    ),
  )
  assert.ok(
    errorsOf(withItems(['demo.refresh'])).some((error) => error.includes('must be an object')),
  )
  assert.ok(
    errorsOf(
      withItems([
        { id: 'demo.refresh', title: '刷新', action: 'reader.notes' },
        { id: 'demo.refresh', title: '刷新', action: 'reader.notes' },
      ]),
    ).some((error) => error.includes('duplicated')),
  )
  assert.ok(
    errorsOf(withItems([{ id: 'demo.refresh', action: 'reader.notes' }])).some((error) =>
      error.includes('title'),
    ),
  )
  assert.ok(
    errorsOf(withItems([{ id: 'demo.refresh', title: '刷新', action: 'reader.eval' }])).some(
      (error) => error.includes('action'),
    ),
  )

  assert.ok(
    errorsOf(
      withItems([
        { id: 'demo.refresh', title: '刷新', action: 'reader.notes', keywords: ['x'.repeat(25)] },
      ]),
    ).some((error) => error.includes('keywords')),
  )
})

test('npm 包名映射与 UI 贡献 mount/entry 规则', () => {
  assert.deepEqual(errorsOf(validManifest({ package: { name: '@scope/foo' } })), [])
  assert.ok(
    errorsOf(validManifest({ package: { name: 'Bad Name' } })).some((error) =>
      error.includes('package.name'),
    ),
  )

  const withUi = (item: unknown) => validManifest({ contributes: { ui: [item] } })
  assert.deepEqual(
    errorsOf(
      withUi({
        slot: 'settings.sections',
        id: 'panel.example',
        mount: 'frame',
        entry: 'dist/frame.js',
      }),
    ),
    [],
  )
  assert.ok(
    errorsOf(withUi({ slot: 'settings.sections', id: 'panel.example', mount: 'frame' })).some(
      (error) => error.includes('entry is required'),
    ),
  )
  assert.ok(
    errorsOf(
      withUi({
        slot: 'settings.sections',
        id: 'panel.example',
        mount: 'host',
        entry: 'dist/frame.js',
      }),
    ).some((error) => error.includes('mount=frame')),
  )
  for (const slot of ['selection.toolbar', 'command.palette', 'home.modules']) {
    assert.ok(
      errorsOf(withUi({ slot, id: 'demo.example', mount: 'frame', entry: 'dist/frame.js' })).some(
        (error) => error.includes('not supported by slot'),
      ),
      `${slot} must reject frame contributions`,
    )
  }
})

const themePalette = (): Record<string, string> => ({
  bg: '#101418',
  surface: '#161c22',
  ink: '#e6eef5',
  inkMuted: '#93a3b2',
  line: 'rgba(230, 238, 245, 0.14)',
  accent: '#5aa9e6',
})

test('纯主题包可只声明贡献项', () => {
  const themePack = {
    id: 'com.example.theme',
    name: '纸张主题',
    type: 'theme',
    version: '1.0.0',
    apiVersion: API_VERSION,
    engines: { glossa: '>=0.1 <1' },
    license: 'MIT',
    entry: 'dist/index.js',
    contributes: { themes: [{ id: 'theme.paper', name: '纸张', palette: themePalette() }] },
    permissions: { required: [] },
  }
  assert.deepEqual(errorsOf(themePack), [])
  assert.ok(
    errorsOf({ ...themePack, contributes: { unknownKind: [] } }).some((error) =>
      error.includes('contribution kind'),
    ),
  )
  assert.ok(errorsOf({ ...themePack, contributes: {} }).length > 0)

  const themeOf = (item: unknown) =>
    errorsOf({
      ...themePack,
      contributes: { themes: [item] },
    })
  assert.ok(
    themeOf({ id: 'theme.paper', palette: themePalette() }).some((error) =>
      error.includes('.name'),
    ),
  )
  assert.ok(
    themeOf({ id: 'theme.paper', name: '纸张' }).some((error) => error.includes('.palette')),
  )
  assert.ok(
    themeOf({
      id: 'theme.paper',
      name: '纸张',
      palette: { ...themePalette(), bg: 'url(https://example.com/a.png)' },
    }).some((error) => error.includes('palette.bg')),
  )
  assert.ok(
    themeOf({
      id: 'theme.paper',
      name: '纸张',
      palette: { ...themePalette(), accent: 'red' },
    }).some((error) => error.includes('palette.accent')),
  )
  assert.deepEqual(
    themeOf({
      id: 'theme.paper',
      name: '纸张',
      dark: true,
      palette: { ...themePalette(), contentBg: '#0a0c0e' },
    }),
    [],
  )
})

const agentManifest = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'com.example.coach',
  name: '学习教练',
  type: 'agent',
  version: '0.1.0',
  apiVersion: API_VERSION,
  engines: { glossa: '>=0.1 <1' },
  license: 'MIT',
  entry: 'dist/index.js',
  contributes: {
    agents: [
      {
        id: 'coach',
        displayName: '学习教练',
        persona: 'prompts/persona.md',
        tools: ['search_text', 'wiki.get'],
        policy: {
          autonomy: 'confirm-writes',
          maxSteps: 8,
          maxTokensPerTurn: 20000,
          maxCostPerTurnUsd: 0.3,
          maxDurationMs: 120000,
          maxRunsPerDay: 50,
        },
        memory: { scopes: ['user', 'book', 'session'], retentionDays: 90 },
      },
    ],
  },
  permissions: { required: ['agent:run'] },
  ...overrides,
})

test('agent 插件可用 contributes.agents 代替 provides', () => {
  assert.deepEqual(errorsOf(agentManifest()), [])
  assert.equal(
    declaresProvider(agentManifest() as unknown as PluginManifest, 'action.ask', 'coach'),
    true,
  )
  assert.equal(
    declaresProvider(agentManifest() as unknown as PluginManifest, 'action.lookup', 'coach'),
    false,
  )
})

test('agent 类型与 contributes.agents 必须成对出现', () => {
  assert.ok(
    errorsOf(agentManifest({ contributes: {} })).some((error) =>
      error.includes('requires at least one contributes.agents'),
    ),
  )
  assert.ok(
    errorsOf(agentManifest({ type: 'capability' })).some((error) =>
      error.includes('only allowed when type=agent'),
    ),
  )
  const missingPermission = agentManifest({
    permissions: { required: ['data:read:content'] },
  })
  assert.ok(errorsOf(missingPermission).some((error) => error.includes('agent:run')))
})

test('agent 声明的工具、策略、记忆与触发都受校验', () => {
  const withAgent = (agent: Record<string, unknown>) =>
    agentManifest({ contributes: { agents: [agent] } })
  const base = {
    id: 'coach',
    displayName: '学习教练',
    tools: ['search_text'],
  }
  assert.ok(
    errorsOf(withAgent({ ...base, id: 'Bad Id' })).some((error) => error.includes('id is invalid')),
  )
  assert.ok(
    errorsOf(withAgent({ ...base, persona: '../secret.md' })).some((error) =>
      error.includes('persona'),
    ),
  )
  assert.ok(
    errorsOf(withAgent({ ...base, persona: 'prompts/persona.txt' })).some((error) =>
      error.includes('persona'),
    ),
  )
  assert.ok(
    errorsOf(withAgent({ ...base, tools: ['bad tool'] })).some((error) =>
      error.includes('invalid tool id'),
    ),
  )
  assert.ok(
    errorsOf(withAgent({ ...base, policy: { autonomy: 'yolo' } })).some((error) =>
      error.includes('autonomy'),
    ),
  )
  assert.ok(
    errorsOf(withAgent({ ...base, policy: { maxSteps: 0 } })).some((error) =>
      error.includes('maxSteps'),
    ),
  )
  assert.ok(
    errorsOf(withAgent({ ...base, memory: { scopes: ['global'] } })).some((error) =>
      error.includes('scope'),
    ),
  )
  assert.ok(
    errorsOf(withAgent({ ...base, triggers: [{ event: 'reading.typo' }] })).some((error) =>
      error.includes('event is unknown'),
    ),
  )
})

test('agent 触发需要后台与事件订阅权限', () => {
  const triggered = agentManifest({
    contributes: {
      agents: [
        {
          id: 'coach',
          displayName: '学习教练',
          triggers: [{ event: 'reading.chapterFinished', cooldownMinutes: 30 }],
        },
      ],
    },
    permissions: { required: ['agent:run'] },
  })
  const errors = errorsOf(triggered)
  assert.ok(errors.some((error) => error.includes('agent:background')))
  assert.ok(errors.some((error) => error.includes('events:subscribe')))
  assert.deepEqual(
    errorsOf({
      ...triggered,
      permissions: { required: ['agent:run', 'agent:background', 'events:subscribe:reading.*'] },
    }),
    [],
  )
})

const lookupTool = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'lookup.ecdict',
  displayName: 'ECDICT 查词',
  description: '查英文单词的释义、音标与例句',
  module: 'reader',
  scope: 'book',
  cost: 'instant',
  sideEffects: 'none',
  dataScopes: ['data:read:content'],
  exposure: 'manual',
  whenToUse: ['用户划选英文单词并想要释义时'],
  whenNotToUse: ['用户要翻译整段文字时'],
  provider: { slot: 'action.lookup', id: 'lookup.ecdict' },
  ...overrides,
})

const toolManifest = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'com.example.lookup',
  name: 'ECDICT 查词',
  version: '1.0.0',
  apiVersion: API_VERSION,
  engines: { glossa: '>=0.1 <1' },
  license: 'MIT',
  execution: 'iframe',
  entry: 'dist/index.js',
  ui: { entry: 'dist/index.html' },
  provides: [
    {
      slot: 'action.lookup',
      id: 'lookup.ecdict',
      contract: SLOTS['action.lookup'].contractVersion,
    },
  ],
  contributes: { tools: [lookupTool()] },
  permissions: { required: ['data:read:content'] },
  ...overrides,
})

test('接受带能力卡片声明的工具', () => {
  assert.deepEqual(errorsOf(toolManifest()), [])
  assert.deepEqual(
    errorsOf(toolManifest({ contributes: { tools: [lookupTool({ provider: undefined })] } })),
    [],
  )
})

test('工具卡片必须带命名空间、适用场景与非空描述', () => {
  const noDot = errorsOf(toolManifest({ contributes: { tools: [lookupTool({ id: 'ecdict' })] } }))
  assert.ok(noDot.some((error) => error.includes('namespaced tool id')))

  const noHints = errorsOf(
    toolManifest({ contributes: { tools: [lookupTool({ whenToUse: [] })] } }),
  )
  assert.ok(noHints.some((error) => error.includes('whenToUse')))

  const longDescription = errorsOf(
    toolManifest({
      contributes: { tools: [lookupTool({ description: 'x'.repeat(201) })] },
    }),
  )
  assert.ok(longDescription.some((error) => error.includes('description')))

  const duplicate = errorsOf(toolManifest({ contributes: { tools: [lookupTool(), lookupTool()] } }))
  assert.ok(duplicate.some((error) => error.includes('duplicated')))
})

test('工具卡片的枚举字段只接受登记值', () => {
  for (const [field, value] of [
    ['module', 'shelf2'],
    ['scope', 'chapter'],
    ['cost', 'very-slow'],
    ['sideEffects', 'delete'],
    ['exposure', 'always'],
  ] as const) {
    const errors = errorsOf(
      toolManifest({ contributes: { tools: [lookupTool({ [field]: value })] } }),
    )
    assert.ok(
      errors.some((error) => error.includes(field)),
      `${field} 应当被拒绝：${errors.join('；')}`,
    )
  }
})

test('数据面声明必须是已声明的权限子集', () => {
  const undeclared = errorsOf(
    toolManifest({ contributes: { tools: [lookupTool({ dataScopes: ['data:read:wiki'] })] } }),
  )
  assert.ok(undeclared.some((error) => error.includes('must be declared in permissions')))

  const unknown = errorsOf(
    toolManifest({
      contributes: { tools: [lookupTool({ dataScopes: ['data:read:everything'] })] },
    }),
  )
  assert.ok(unknown.some((error) => error.includes('unknown permission')))

  assert.deepEqual(
    errorsOf(
      toolManifest({
        contributes: {
          tools: [lookupTool({ dataScopes: ['data:read:content', 'data:read:annotations'] })],
        },
        permissions: { required: ['data:read:content'], optional: ['data:read:annotations'] },
      }),
    ),
    [],
  )
})

test('助手可调用工具可带入参 Schema，非法形状被拒绝', () => {
  const withSchema = toolManifest({
    contributes: {
      tools: [
        lookupTool({
          exposure: 'assistant',
          inputSchema: {
            type: 'object',
            required: ['word'],
            properties: { word: { type: 'string' } },
          },
        }),
      ],
    },
  })
  assert.deepEqual(errorsOf(withSchema), [])

  const notObject = errorsOf(
    toolManifest({ contributes: { tools: [lookupTool({ inputSchema: 'word' })] } }),
  )
  assert.ok(notObject.some((error) => error.includes('inputSchema')))

  const tooLarge = errorsOf(
    toolManifest({
      contributes: {
        tools: [lookupTool({ inputSchema: { type: 'object', description: 'x'.repeat(9000) } })],
      },
    }),
  )
  assert.ok(tooLarge.some((error) => error.includes('8KB')))
})

test('工具的 provider 必须指向已声明的提供方', () => {
  const errors = errorsOf(
    toolManifest({
      contributes: {
        tools: [lookupTool({ provider: { slot: 'action.quiz', id: 'lookup.ecdict' } })],
      },
    }),
  )
  assert.ok(errors.some((error) => error.includes('declared provider')))
})

const skill = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'lookup.define',
  displayName: '查词并解释',
  description: '先查词，再结合上下文解释',
  module: 'reader',
  exposure: 'assistant',
  whenToUse: ['用户想同时看到释义和上下文解释时'],
  whenNotToUse: ['用户只要音标时'],
  tools: ['lookup.ecdict'],
  ...overrides,
})

test('接受引用已声明能力的技能', () => {
  assert.deepEqual(
    errorsOf(toolManifest({ contributes: { tools: [lookupTool()], skills: [skill()] } })),
    [],
  )
})

test('技能必须引用同一清单的能力且 id 唯一', () => {
  const missing = errorsOf(
    toolManifest({
      contributes: { tools: [lookupTool()], skills: [skill({ tools: ['lookup.missing'] })] },
    }),
  )
  assert.ok(missing.some((error) => error.includes('must reference contributes.tools')))

  const empty = errorsOf(
    toolManifest({ contributes: { tools: [lookupTool()], skills: [skill({ tools: [] })] } }),
  )
  assert.ok(empty.some((error) => error.includes('1–8')))

  const duplicate = errorsOf(
    toolManifest({
      contributes: { tools: [lookupTool()], skills: [skill(), skill()] },
    }),
  )
  assert.ok(duplicate.some((error) => error.includes('duplicated')))

  const unknownExposure = errorsOf(
    toolManifest({
      contributes: { tools: [lookupTool()], skills: [skill({ exposure: 'always' })] },
    }),
  )
  assert.ok(unknownExposure.some((error) => error.includes('exposure is unknown')))

  const noHints = errorsOf(
    toolManifest({
      contributes: { tools: [lookupTool()], skills: [skill({ whenToUse: [] })] },
    }),
  )
  assert.ok(noHints.some((error) => error.includes('whenToUse')))
})

test('catalog 类别与 provides.languages 作为归类元数据被接受', () => {
  const result = validateManifest(
    validManifest({
      catalog: {
        categories: ['language.dictionary', 'ui.panel'],
      },
      provides: [
        {
          slot: 'action.lookup',
          id: 'lookup.example',
          contract: SLOTS['action.lookup'].contractVersion,
          languages: ['en', 'ja'],
        },
      ],
    }),
  )
  assert.equal(result.ok, true)
})

test('catalog 类别必须是小写点分、去重且不超过 8 个', () => {
  const bad = errorsOf(validManifest({ catalog: { categories: ['Language.Dictionary'] } }))
  assert.ok(bad.some((error) => error.includes('catalog.categories')))

  const duplicated = errorsOf(validManifest({ catalog: { categories: ['ui.theme', 'ui.theme'] } }))
  assert.ok(duplicated.some((error) => error.includes('duplicate')))

  const tooMany = errorsOf(
    validManifest({
      catalog: { categories: Array.from({ length: 9 }, (_, index) => `x.${index}`) },
    }),
  )
  assert.ok(tooMany.some((error) => error.includes('at most 8')))

  const notArray = errorsOf(validManifest({ catalog: { categories: 'ui.theme' } }))
  assert.ok(notArray.some((error) => error.includes('catalog.categories must be an array')))
})

test('catalog.languages 接受插件传入的语言参数', () => {
  const result = validateManifest(
    validManifest({
      catalog: {
        languages: [
          {
            tag: 'he',
            nativeName: 'עברית',
            zhName: '希伯来语',
            enName: 'Hebrew',
            direction: 'rtl',
            length: { unit: '词', ratio: 0.5 },
          },
        ],
      },
    }),
  )
  assert.equal(result.ok, true)
})

test('catalog.languages 拒绝非法标签、方向、单位与倍率', () => {
  const invalidTag = errorsOf(validManifest({ catalog: { languages: [{ tag: '中文' }] } }))
  assert.ok(invalidTag.some((error) => error.includes('catalog.languages[0].tag')))

  const duplicated = errorsOf(
    validManifest({ catalog: { languages: [{ tag: 'he' }, { tag: 'HE' }] } }),
  )
  assert.ok(duplicated.some((error) => error.includes('duplicated')))

  const badFields = errorsOf(
    validManifest({
      catalog: {
        languages: [{ tag: 'he', direction: 'right', length: { unit: '字节', ratio: 0 } }],
      },
    }),
  )
  assert.ok(badFields.some((error) => error.includes('direction')))
  assert.ok(badFields.some((error) => error.includes('length.unit')))
  assert.ok(badFields.some((error) => error.includes('length.ratio')))

  const notArray = errorsOf(validManifest({ catalog: { languages: { tag: 'he' } } }))
  assert.ok(notArray.some((error) => error.includes('must be an array')))
})

test('provides.languages 拒绝非法语言标签与重复项', () => {
  const invalid = errorsOf(
    validManifest({
      provides: [
        {
          slot: 'action.lookup',
          id: 'lookup.example',
          contract: SLOTS['action.lookup'].contractVersion,
          languages: ['中文'],
        },
      ],
    }),
  )
  assert.ok(invalid.some((error) => error.includes('provides[0].languages')))

  const duplicated = errorsOf(
    validManifest({
      provides: [
        {
          slot: 'action.lookup',
          id: 'lookup.example',
          contract: SLOTS['action.lookup'].contractVersion,
          languages: ['en-US', 'en-us'],
        },
      ],
    }),
  )
  assert.ok(duplicated.some((error) => error.includes('duplicate')))
})

const reviewProvide = (parameters?: Record<string, unknown>) => ({
  slot: 'review.scheduler',
  id: 'review.example',
  contract: SLOTS['review.scheduler'].contractVersion,
  ...(parameters === undefined ? {} : { parameters }),
})

test('provides.parameters 接受系统声明的参数值', () => {
  const result = validateManifest(
    validManifest({
      provides: [reviewProvide({ desiredRetention: 0.85, maximumIntervalDays: 180 })],
    }),
  )
  assert.equal(result.ok, true)
  assert.deepEqual(
    resolveSlotParameters('review.scheduler', {
      desiredRetention: 0.85,
      maximumIntervalDays: 180,
    }),
    { desiredRetention: 0.85, maximumIntervalDays: 180 },
  )
  assert.deepEqual(resolveSlotParameters('review.scheduler'), {
    desiredRetention: 0.9,
    maximumIntervalDays: 365,
  })
  assert.deepEqual(
    resolveSlotParameters(
      'review.scheduler',
      { desiredRetention: 0.85 },
      { desiredRetention: 0.95, maximumIntervalDays: 9999, unknown: 1 },
    ),
    { desiredRetention: 0.95, maximumIntervalDays: 365 },
  )
  assert.deepEqual(resolveSlotParameters('review.scheduler', {}, { desiredRetention: 0.5 }), {
    desiredRetention: 0.9,
    maximumIntervalDays: 365,
  })
  assert.equal(slotParameterError('review.scheduler', 'desiredRetention', 0.95), null)
  assert.ok(slotParameterError('review.scheduler', 'desiredRetention', 1.2))
  assert.ok(slotParameterError('review.scheduler', 'unknown', 1))
})

test('provides.parameters 拒绝未声明键、类型不符与越界值', () => {
  const unknown = errorsOf(validManifest({ provides: [reviewProvide({ retention: 0.85 })] }))
  assert.ok(unknown.some((error) => error.includes('retention is not declared')))

  const wrongType = errorsOf(
    validManifest({ provides: [reviewProvide({ desiredRetention: 'high' })] }),
  )
  assert.ok(wrongType.some((error) => error.includes('must be a number')))

  const outOfRange = errorsOf(
    validManifest({
      provides: [reviewProvide({ desiredRetention: 1, maximumIntervalDays: 3 })],
    }),
  )
  assert.ok(outOfRange.some((error) => error.includes('desiredRetention must be <= 0.99')))
  assert.ok(outOfRange.some((error) => error.includes('maximumIntervalDays must be >= 30')))
})

test('未声明参数的槽位拒绝提供方赋值', () => {
  const errors = errorsOf(
    validManifest({
      provides: [
        {
          slot: 'action.lookup',
          id: 'lookup.example',
          contract: SLOTS['action.lookup'].contractVersion,
          parameters: { maxResults: 5 },
        },
      ],
    }),
  )
  assert.ok(errors.some((error) => error.includes('does not accept parameters')))
})

test('export.target 提供方必须声明静态元数据，其他槽位不允许', () => {
  const valid = validateManifest(
    validManifest({
      provides: [
        {
          slot: 'export.target',
          id: 'export.example',
          contract: 1,
          exportTarget: { label: '示例导出', extension: 'md', binary: false },
        },
      ],
    }),
  )
  assert.equal(valid.ok, true)

  const missing = errorsOf(
    validManifest({
      provides: [{ slot: 'export.target', id: 'export.example', contract: 1 }],
    }),
  )
  assert.ok(missing.some((error) => error.includes('exportTarget is required')))

  const badExtension = errorsOf(
    validManifest({
      provides: [
        {
          slot: 'export.target',
          id: 'export.example',
          contract: 1,
          exportTarget: { extension: 'tar.gz' },
        },
      ],
    }),
  )
  assert.ok(badExtension.some((error) => error.includes('extension must be 1-12')))

  const wrongSlot = errorsOf(
    validManifest({
      provides: [
        {
          slot: 'action.lookup',
          id: 'lookup.example',
          contract: 1,
          exportTarget: { extension: 'md' },
        },
      ],
    }),
  )
  assert.ok(wrongSlot.some((error) => error.includes('only allowed for export.target')))
})

test('knowledge.retriever / knowledge.embedder 提供方可声明', () => {
  assert.deepEqual(
    errorsOf(
      validManifest({
        provides: [
          { slot: 'knowledge.retriever', id: 'retriever.fts', contract: 1 },
          { slot: 'knowledge.embedder', id: 'embedder.onnx', contract: 1 },
        ],
      }),
    ),
    [],
  )
})

const businessModuleManifest = (overrides: Record<string, unknown> = {}) =>
  validManifest({
    type: 'business-module',
    provides: [],
    datasets: [
      {
        id: 'dataset.feynman',
        schemaVersion: 1,
        scope: 'book',
        retention: 'keep',
        exportable: true,
      },
    ],
    contributes: {
      modules: [
        {
          id: 'module.feynman',
          title: '费曼讲解',
          uiSlot: 'learning.workbench',
          datasets: ['dataset.feynman'],
        },
      ],
    },
    permissions: { required: ['data:write:learning'] },
    ...overrides,
  })

test('business-module 插件接受数据集与业务模块声明', () => {
  assert.deepEqual(errorsOf(businessModuleManifest()), [])
})

test('business-module 与 contributes.modules 必须成对出现', () => {
  assert.ok(
    errorsOf(businessModuleManifest({ contributes: {} })).some((error) =>
      error.includes('requires at least one contributes.modules'),
    ),
  )
  assert.ok(
    errorsOf(businessModuleManifest({ type: 'capability' })).some((error) =>
      error.includes('only allowed when type=business-module'),
    ),
  )
})

test('datasets 必须声明 data:write:learning 且字段受校验', () => {
  assert.ok(
    errorsOf(businessModuleManifest({ permissions: { required: [] } })).some((error) =>
      error.includes('datasets require the data:write:learning'),
    ),
  )
  assert.ok(
    errorsOf(
      businessModuleManifest({
        datasets: [{ id: 'dataset.feynman', schemaVersion: 0, scope: 'chapter' }],
      }),
    ).some((error) => error.includes('schemaVersion')),
  )
  assert.ok(
    errorsOf(
      businessModuleManifest({
        datasets: [{ id: 'dataset.feynman', schemaVersion: 1, scope: 'chapter' }],
      }),
    ).some((error) => error.includes('scope')),
  )
  assert.ok(
    errorsOf(
      businessModuleManifest({
        datasets: [
          { id: 'dataset.feynman', schemaVersion: 1, scope: 'book', retention: 'forever' },
        ],
      }),
    ).some((error) => error.includes('retention')),
  )
})

test('业务模块只能引用已声明数据集与合法 UI 挂载点', () => {
  assert.ok(
    errorsOf(
      businessModuleManifest({
        contributes: {
          modules: [{ id: 'module.feynman', title: '费曼', datasets: ['dataset.missing'] }],
        },
      }),
    ).some((error) => error.includes('undeclared dataset')),
  )
  assert.ok(
    errorsOf(
      businessModuleManifest({
        contributes: {
          modules: [{ id: 'module.feynman', title: '费曼', uiSlot: 'reader.toolbar' }],
        },
      }),
    ).some((error) => error.includes('uiSlot is unknown')),
  )
  assert.ok(
    errorsOf(
      businessModuleManifest({
        contributes: {
          modules: [{ id: 'module.feynman', title: '费曼', entry: '../frame.js' }],
        },
      }),
    ).some((error) => error.includes('entry')),
  )
})

// —— FrameTheme 契约：颜色七通道不变，字体/字号/间距为追加通道 ——

const legacyThemeColors = {
  surface: '#fbfaf7',
  surface2: '#f1efe8',
  ink: '#1f2328',
  inkMuted: '#5c6370',
  inkFaint: '#8a919c',
  accent: '#2f6f4f',
  line: '#e2ded3',
}

const extendedTheme: FrameTheme = {
  ...legacyThemeColors,
  fontSans: '-apple-system, "PingFang SC", sans-serif',
  fontSerif: '"Songti SC", "Noto Serif SC", Georgia, serif',
  fontMono: '"JetBrains Mono", "SF Mono", ui-monospace, Menlo, monospace',
  textSizes: {
    xs: '12px',
    sm: '13px',
    base: '14px',
    lg: '16px',
    xl: '20px',
    '2xl': '24px',
    '3xl': '32px',
  },
  spacing: [...FRAME_SPACING_SCALE],
}

const initEnvelope = (theme: FrameTheme): Record<string, unknown> => ({
  channel: FRAME_CHANNEL,
  type: 'init',
  nonce: 'nonce-theme',
  pluginId: 'com.example.theme-probe',
  locale: 'zh-Hans',
  dir: 'ltr',
  theme,
  context: {
    contextId: 'ctx-theme',
    scopeKind: 'library',
    capabilities: [],
    expiresAt: Number.MAX_SAFE_INTEGER,
  },
  capabilities: [],
  tools: [],
  providers: [],
  features: [],
})

test('FrameTheme 字号/间距档位常量与契约一致', () => {
  assert.deepEqual([...FRAME_TEXT_SIZE_KEYS], ['xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl'])
  assert.deepEqual([...FRAME_SPACING_SCALE], [4, 8, 12, 16, 24, 32, 48])
})

test('FrameTheme 新字段存在且随 init 序列化往返不丢失', () => {
  const init = initEnvelope(extendedTheme)
  assert.ok(isFrameMessage(init))
  const parsed = JSON.parse(JSON.stringify(init)) as { theme: FrameTheme }
  assert.deepEqual(parsed.theme, extendedTheme)
  assert.equal(typeof parsed.theme.fontSans, 'string')
  assert.equal(typeof parsed.theme.fontSerif, 'string')
  assert.equal(typeof parsed.theme.fontMono, 'string')
  for (const key of FRAME_TEXT_SIZE_KEYS) {
    assert.match(parsed.theme.textSizes?.[key] ?? '', /^\d+(\.\d+)?px$/)
  }
  assert.deepEqual(parsed.theme.spacing, [4, 8, 12, 16, 24, 32, 48])
})

test('FrameTheme 旧颜色通道不变：仅颜色的旧主题仍合法且往返一致', () => {
  const init = initEnvelope({ ...legacyThemeColors })
  assert.ok(isFrameMessage(init))
  const parsed = JSON.parse(JSON.stringify(init)) as { theme: Record<string, unknown> }
  for (const [key, value] of Object.entries(legacyThemeColors)) {
    assert.equal(parsed.theme[key], value)
  }
  assert.deepEqual(parsed.theme, legacyThemeColors)
  // 追加字段缺省时不引入额外键，旧 frame 只读颜色不受影响。
  assert.equal('fontSans' in parsed.theme, false)
  assert.equal('textSizes' in parsed.theme, false)
  assert.equal('spacing' in parsed.theme, false)
})

test('FrameTheme 扩展主题保留全部旧颜色字段值', () => {
  const parsed = JSON.parse(JSON.stringify(initEnvelope(extendedTheme))) as {
    theme: Record<string, unknown>
  }
  for (const [key, value] of Object.entries(legacyThemeColors)) {
    assert.equal(parsed.theme[key], value)
  }
})

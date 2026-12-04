import assert from 'node:assert/strict'
import test from 'node:test'
import type { ManifestSkill, ManifestTool, PluginManifest } from '@glossa/plugin-api'
import { inspectGitCandidate, inspectInstallCandidate } from './plugin-install-candidate.ts'
import type { InspectedPluginPackage, InstalledPlugin } from './plugin-install-types.ts'
import { setActiveUiLocale } from './language.ts'

setActiveUiLocale('zh-Hans')

const manifest = (extra: Partial<PluginManifest> = {}): PluginManifest => ({
  id: 'acme.notes',
  name: '笔记',
  version: '1.2.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'MIT',
  execution: 'iframe',
  platforms: ['macos', 'windows', 'linux'],
  entry: 'dist/index.js',
  ui: { entry: 'dist/frame.html' },
  provides: [{ slot: 'action.lookup', id: 'acme.lookup', contract: 1 }],
  permissions: { required: [] },
  ...extra,
})

const inspected = (
  value: PluginManifest,
  extra: Partial<InspectedPluginPackage> = {},
): InspectedPluginPackage => ({
  requestId: 'req',
  manifest: value,
  manifestSha256: 'a'.repeat(64),
  packageSha256: 'b'.repeat(64),
  packageBytes: 1024,
  totalBytes: 2048,
  fileCount: 3,
  createdAt: 0,
  trustTier: 'tofu',
  publisher: null,
  ...extra,
})

const installed = (
  id: string,
  version: string,
  extra: Partial<InstalledPlugin> = {},
): InstalledPlugin => ({
  id,
  version,
  previousVersion: null,
  name: id,
  packageName: null,
  execution: 'data',
  platforms: ['macos', 'windows', 'linux'],
  entry: null,
  permissions: { required: [], optional: [] },
  resources: [],
  dependencies: {},
  root: `/plugins/${id}/${version}`,
  source: null,
  installedAt: null,
  trustTier: 'tofu',
  publisher: null,
  error: null,
  ...extra,
})

test('依赖已安装且版本满足时无错误', () => {
  const candidate = inspectInstallCandidate(
    inspected(manifest({ dependencies: { plugins: { 'acme.base': '^1.0.0' } } })),
    [installed('acme.base', '1.4.2')],
  )
  assert.deepEqual(candidate.errors, [])
})

test('依赖缺失或版本不满足时拒绝安装', () => {
  const missing = inspectInstallCandidate(
    inspected(manifest({ dependencies: { plugins: { 'acme.base': '^1.0.0' } } })),
    [],
  )
  assert.equal(missing.errors.length, 1)
  assert.match(missing.errors[0], /缺少依赖 acme\.base \^1\.0\.0/)

  const mismatch = inspectInstallCandidate(
    inspected(manifest({ dependencies: { plugins: { 'acme.base': '^2.0.0' } } })),
    [installed('acme.base', '1.4.2')],
  )
  assert.equal(mismatch.errors.length, 1)
  assert.match(mismatch.errors[0], /依赖 acme\.base 1\.4\.2 不满足 \^2\.0\.0/)
})

test('同 id 已安装时只把新增权限算作提权', () => {
  const previous = installed('acme.notes', '1.0.0')
  previous.permissions = { required: ['storage:plugin'], optional: [] }
  const candidate = inspectInstallCandidate(
    inspected(manifest({ permissions: { required: ['storage:plugin', 'data:read:library'] } })),
    [previous],
  )
  assert.deepEqual(candidate.addedPermissions, ['data:read:library'])
})

test('iframe 缺少 ui.entry、builtin 执行面都被拒绝', () => {
  const iframe = inspectInstallCandidate(inspected(manifest({ ui: undefined })), [])
  assert.ok(iframe.errors.some((error) => /ui\.entry/.test(error)))

  const builtin = inspectInstallCandidate(inspected(manifest({ execution: 'builtin' })), [])
  assert.ok(builtin.errors.some((error) => error.includes('当前平台不允许运行该执行面')))
})

test('同 id 安装时区分升级、降级与同版本重装', () => {
  const upgrade = inspectInstallCandidate(inspected(manifest()), [installed('acme.notes', '1.0.0')])
  assert.equal(upgrade.change, 'upgrade')
  assert.equal(upgrade.previous?.version, '1.0.0')
  assert.deepEqual(upgrade.errors, [])

  const downgrade = inspectInstallCandidate(inspected(manifest()), [
    installed('acme.notes', '2.0.0'),
  ])
  assert.equal(downgrade.change, 'downgrade')
  assert.ok(downgrade.warnings.some((warning) => /降级/.test(warning)))
  assert.deepEqual(downgrade.errors, [])

  const reinstall = inspectInstallCandidate(inspected(manifest()), [
    installed('acme.notes', '1.2.0'),
  ])
  assert.equal(reinstall.change, 'reinstall')
  assert.ok(reinstall.errors.some((error) => /同版本/.test(error)))

  const fresh = inspectInstallCandidate(inspected(manifest()), [])
  assert.equal(fresh.change, 'install')
  assert.equal(fresh.previous, null)
})

test('候选版本破坏已安装依赖方时拒绝安装', () => {
  const dependent = installed('acme.dependent', '1.0.0', {
    dependencies: { plugins: { 'acme.notes': '^1.0.0' } },
  })
  const current = installed('acme.notes', '1.0.0')
  const blocked = inspectInstallCandidate(inspected(manifest({ version: '2.0.0' })), [
    current,
    dependent,
  ])
  assert.equal(blocked.change, 'upgrade')
  assert.ok(
    blocked.errors.some((error) => /acme\.dependent 依赖 acme\.notes \^1\.0\.0/.test(error)),
  )

  const compatible = inspectInstallCandidate(inspected(manifest({ version: '1.5.0' })), [
    current,
    dependent,
  ])
  assert.ok(!compatible.errors.some((error) => /acme\.dependent/.test(error)))
})

test('发布者公钥变化阻止安装，信任降级只告警', () => {
  const previous = installed('acme.notes', '1.0.0', {
    trustTier: 'verified',
    publisher: { keyId: 'key-a', name: 'Acme', fingerprint: 'aa' },
  })
  const changed = inspectInstallCandidate(
    inspected(manifest(), {
      publisher: { keyId: 'key-b', name: 'Acme', fingerprint: 'bb' },
    }),
    [previous],
  )
  assert.ok(changed.errors.some((error) => /发布者公钥已变更/.test(error)))

  const sameKey = inspectInstallCandidate(
    inspected(manifest(), {
      publisher: { keyId: 'key-a', name: 'Acme', fingerprint: 'aa' },
    }),
    [previous],
  )
  assert.ok(!sameKey.errors.some((error) => /发布者公钥/.test(error)))
  assert.ok(sameKey.warnings.some((warning) => /信任等级/.test(warning)))
})

test('Git 候选全新安装标记来源与提交', () => {
  const repo = {
    requestId: 'req-git',
    url: 'https://git.example.com/acme/plugins.git',
    gitRef: 'main',
    commit: 'a'.repeat(40),
    createdAt: 0,
    candidates: [],
    skipped: [],
  }
  const candidate = inspectGitCandidate(
    repo,
    {
      subdir: 'plugins/notes',
      manifest: manifest(),
      manifestSha256: 'c'.repeat(64),
      totalBytes: 2048,
      fileCount: 3,
    },
    [],
  )
  assert.equal(candidate.origin, 'git')
  assert.equal(candidate.change, 'install')
  assert.equal(candidate.git?.commit, 'a'.repeat(40))
  assert.equal(candidate.git?.subdir, 'plugins/notes')
  assert.equal(candidate.inspected.trustTier, 'dev')
  assert.deepEqual(candidate.errors, [])
})

test('Git 同版本新提交允许刷新，同提交拒绝且忽略发布者校验', () => {
  const url = 'https://git.example.com/acme/plugins.git'
  const previous = installed('acme.notes', '1.2.0', {
    trustTier: 'verified',
    publisher: { keyId: 'key-a', name: 'Acme', fingerprint: 'aa' },
    source: { type: 'git', url, ref: 'main', commit: 'b'.repeat(40) },
  })
  const repo = {
    requestId: 'req-git',
    url,
    gitRef: 'main',
    commit: 'c'.repeat(40),
    createdAt: 0,
    candidates: [],
    skipped: [],
  }
  const refresh = inspectGitCandidate(
    repo,
    {
      subdir: '',
      manifest: manifest(),
      manifestSha256: 'd'.repeat(64),
      totalBytes: 2048,
      fileCount: 3,
    },
    [previous],
  )
  assert.equal(refresh.change, 'refresh')
  assert.equal(refresh.previous?.commit, 'b'.repeat(40))
  assert.deepEqual(refresh.errors, [])
  assert.ok(refresh.warnings.some((warning) => /信任等级/.test(warning)))
  assert.ok(!refresh.warnings.some((warning) => /未签名/.test(warning)))

  const same = inspectGitCandidate(
    { ...repo, commit: 'b'.repeat(40) },
    {
      subdir: '',
      manifest: manifest(),
      manifestSha256: 'd'.repeat(64),
      totalBytes: 2048,
      fileCount: 3,
    },
    [previous],
  )
  assert.ok(same.errors.some((error) => /无需重复安装/.test(error)))

  const zipPrevious = installed('acme.notes', '1.2.0', {
    source: { type: 'zip', path: '/tmp/notes.zip' },
  })
  const blocked = inspectGitCandidate(
    repo,
    {
      subdir: '',
      manifest: manifest(),
      manifestSha256: 'd'.repeat(64),
      totalBytes: 2048,
      fileCount: 3,
    },
    [zipPrevious],
  )
  assert.ok(blocked.errors.some((error) => /同版本/.test(error)))
})

test('依赖变化包含新增、调整与移除', () => {
  const previous = installed('acme.notes', '1.0.0', {
    dependencies: { plugins: { 'acme.base': '^1.0.0', 'acme.old': '^1.0.0' } },
  })
  const candidate = inspectInstallCandidate(
    inspected(
      manifest({
        dependencies: { plugins: { 'acme.base': '^2.0.0', 'acme.new': '^1.0.0' } },
      }),
    ),
    [previous, installed('acme.base', '2.1.0'), installed('acme.new', '1.2.0')],
  )
  assert.deepEqual(candidate.dependencyChanges, [
    { id: 'acme.base', from: '^1.0.0', to: '^2.0.0' },
    { id: 'acme.new', from: null, to: '^1.0.0' },
    { id: 'acme.old', from: '^1.0.0', to: null },
  ])
  assert.deepEqual(candidate.errors, [])
})

const toolOf = (value: Record<string, unknown>): ManifestTool =>
  ({
    description: '做点什么',
    whenToUse: ['需要时'],
    ...value,
  }) as unknown as ManifestTool

const skillOf = (value: Record<string, unknown>): ManifestSkill =>
  ({
    description: '一段流程',
    whenToUse: ['需要时'],
    tools: ['lookup.keep'],
    ...value,
  }) as unknown as ManifestSkill

test('首次安装或未提供旧清单时能力差集全空', () => {
  const next = manifest({
    contributes: {
      tools: [toolOf({ id: 'lookup.one', displayName: '查询一', exposure: 'assistant' })],
      skills: [skillOf({ id: 'research.one', displayName: '研究一' })],
    },
  })
  const fresh = inspectInstallCandidate(inspected(next), [])
  assert.deepEqual(fresh.capabilityDiff, {
    addedTools: [],
    removedTools: [],
    assistantTools: [],
    writeTools: [],
    addedSkills: [],
    removedSkills: [],
  })

  // 升级但未提供旧清单：同样不能把全量当新增。
  const upgrade = inspectInstallCandidate(inspected(next), [installed('acme.notes', '1.0.0')])
  assert.deepEqual(upgrade.capabilityDiff, fresh.capabilityDiff)
})

test('升级时汇总工具/技能增删、新开放助手与只读转写入', () => {
  const previousManifest = manifest({
    version: '1.0.0',
    contributes: {
      tools: [
        toolOf({ id: 'lookup.old', displayName: '旧查询' }),
        toolOf({ id: 'lookup.keep', displayName: '保留工具' }),
        toolOf({ id: 'lookup.was-write', displayName: '原本写入', sideEffects: 'write' }),
        toolOf({ id: 'lookup.already-assistant', displayName: '助手已用', exposure: 'assistant' }),
        toolOf({ id: 'lookup.no-name' }),
      ],
      skills: [
        skillOf({ id: 'research.old', displayName: '旧技能' }),
        skillOf({ id: 'research.keep', displayName: '保留技能' }),
      ],
    },
  })
  const next = manifest({
    contributes: {
      tools: [
        toolOf({
          id: 'lookup.keep',
          displayName: '保留工具',
          exposure: 'assistant',
          sideEffects: 'write',
        }),
        toolOf({ id: 'lookup.was-write', displayName: '现在外部写入', sideEffects: 'external' }),
        toolOf({ id: 'lookup.already-assistant', displayName: '助手已用', exposure: 'assistant' }),
        toolOf({ id: 'lookup.new', displayName: '新查询' }),
        toolOf({ id: 'lookup.no-name', displayName: 42 }),
      ],
      skills: [
        skillOf({ id: 'research.keep', displayName: '保留技能' }),
        skillOf({ id: 'research.new', displayName: '新技能' }),
      ],
    },
  })
  const candidate = inspectInstallCandidate(inspected(next), [installed('acme.notes', '1.0.0')], {
    previousManifest,
  })
  assert.deepEqual(candidate.capabilityDiff, {
    addedTools: [{ id: 'lookup.new', name: '新查询' }],
    removedTools: [{ id: 'lookup.old', name: '旧查询' }],
    assistantTools: [{ id: 'lookup.keep', name: '保留工具' }],
    writeTools: [{ id: 'lookup.keep', name: '保留工具' }],
    addedSkills: [{ id: 'research.new', name: '新技能' }],
    removedSkills: [{ id: 'research.old', name: '旧技能' }],
  })
  assert.deepEqual(candidate.addedPermissions, [])
})

test('显示名缺失或非字符串时回退工具/技能 id', () => {
  const previousManifest = manifest({
    version: '1.0.0',
    contributes: {
      tools: [
        toolOf({ id: 'lookup.gone', displayName: null }),
        toolOf({ id: 'lookup.stay', displayName: '留着' }),
      ],
      skills: [skillOf({ id: 'research.gone', displayName: 7 })],
    },
  })
  const next = manifest({
    contributes: {
      tools: [toolOf({ id: 'lookup.stay', displayName: '留着' }), toolOf({ id: 'lookup.fresh' })],
      skills: [skillOf({ id: 'research.fresh' })],
    },
  })
  const candidate = inspectInstallCandidate(inspected(next), [installed('acme.notes', '1.0.0')], {
    previousManifest,
  })
  assert.deepEqual(candidate.capabilityDiff.addedTools, [
    { id: 'lookup.fresh', name: 'lookup.fresh' },
  ])
  assert.deepEqual(candidate.capabilityDiff.removedTools, [
    { id: 'lookup.gone', name: 'lookup.gone' },
  ])
  assert.deepEqual(candidate.capabilityDiff.removedSkills, [
    { id: 'research.gone', name: 'research.gone' },
  ])
})

test('Git 候选透传旧清单计算能力差集', () => {
  const url = 'https://git.example.com/acme/plugins.git'
  const previousManifest = manifest({
    version: '1.0.0',
    contributes: { tools: [toolOf({ id: 'lookup.keep', displayName: '保留工具' })] },
  })
  const repo = {
    requestId: 'req-git',
    url,
    gitRef: 'main',
    commit: 'e'.repeat(40),
    createdAt: 0,
    candidates: [],
    skipped: [],
  }
  const next = manifest({
    contributes: {
      tools: [toolOf({ id: 'lookup.keep', displayName: '保留工具', exposure: 'assistant' })],
    },
  })
  const candidate = inspectGitCandidate(
    repo,
    {
      subdir: '',
      manifest: next,
      manifestSha256: 'f'.repeat(64),
      totalBytes: 1024,
      fileCount: 2,
    },
    [installed('acme.notes', '1.0.0')],
    previousManifest,
  )
  assert.deepEqual(candidate.capabilityDiff.assistantTools, [
    { id: 'lookup.keep', name: '保留工具' },
  ])
})

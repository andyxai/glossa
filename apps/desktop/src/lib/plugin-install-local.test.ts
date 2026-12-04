import assert from 'node:assert/strict'
import test from 'node:test'
import type { PluginManifest } from '@glossa/plugin-api'
import { inspectLocalCandidate } from './plugin-install-candidate.ts'
import type {
  InstalledPlugin,
  LocalPluginCandidate,
  LocalRepoInspection,
} from './plugin-install-types.ts'

const manifest = (extra: Partial<PluginManifest> = {}): PluginManifest => ({
  id: 'acme.local',
  name: '本地插件',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'MIT',
  execution: 'data',
  provides: [],
  contributes: {
    themes: [
      {
        id: 'theme.local',
        name: '本地主题',
        palette: {
          bg: '#ffffff',
          surface: '#f5f5f5',
          ink: '#111111',
          inkMuted: '#666666',
          line: '#dddddd',
          accent: '#3366ff',
        },
      },
    ],
  },
  permissions: { required: [] },
  ...extra,
})

const candidate = (extra: Partial<LocalPluginCandidate> = {}): LocalPluginCandidate => ({
  subdir: 'packs/demo',
  manifest: manifest(),
  manifestSha256: 'a'.repeat(64),
  contentDigest: 'b'.repeat(64),
  totalBytes: 512,
  fileCount: 2,
  ...extra,
})

const repo = (path = '/workspace/plugins'): LocalRepoInspection => ({
  path,
  candidates: [candidate()],
  skipped: [],
})

const installed = (extra: Partial<InstalledPlugin> = {}): InstalledPlugin => ({
  id: 'acme.local',
  version: '1.0.0',
  previousVersion: null,
  name: '本地插件',
  packageName: null,
  execution: 'data',
  platforms: ['macos', 'windows', 'linux'],
  entry: null,
  permissions: { required: [], optional: [] },
  resources: [],
  dependencies: {},
  root: '/workspace/plugins/packs/demo',
  source: {
    type: 'local',
    path: '/workspace/plugins',
    subdir: 'packs/demo',
  },
  contentDigest: 'b'.repeat(64),
  installedAt: null,
  trustTier: 'dev',
  publisher: null,
  error: null,
  ...extra,
})

test('本地候选按目录绑定并标记 dev 信任级', () => {
  const result = inspectLocalCandidate(repo(), candidate(), [])
  assert.equal(result.origin, 'local')
  assert.equal(result.change, 'install')
  assert.deepEqual(result.local, {
    path: '/workspace/plugins',
    subdir: 'packs/demo',
    manifestSha256: 'a'.repeat(64),
    contentDigest: 'b'.repeat(64),
  })
  assert.equal(result.git, null)
  assert.equal(result.inspected.trustTier, 'dev')
  assert.equal(result.inspected.requestId, '')
  assert.deepEqual(result.errors, [])
})

test('同一目录同一摘要拒绝重复安装', () => {
  const result = inspectLocalCandidate(repo(), candidate(), [installed()])
  assert.equal(result.change, 'refresh')
  assert.ok(
    result.errors.some((error) => error.includes('无需重新安装')),
    result.errors.join(' / '),
  )
})

test('同一目录内容变化按同步处理', () => {
  const result = inspectLocalCandidate(repo(), candidate({ contentDigest: 'c'.repeat(64) }), [
    installed(),
  ])
  assert.equal(result.change, 'refresh')
  assert.deepEqual(result.errors, [])
  assert.equal(result.previous?.contentDigest, 'b'.repeat(64))
})

test('同版本从 zip 切到本地要求先卸载，从 Git 切到本地允许同步', () => {
  const fromZip = inspectLocalCandidate(repo(), candidate(), [
    installed({ source: null, contentDigest: null, trustTier: 'tofu' }),
  ])
  assert.equal(fromZip.change, 'reinstall')
  assert.ok(fromZip.errors.some((error) => error.includes('先卸载')))

  const fromGit = inspectLocalCandidate(repo(), candidate(), [
    installed({
      source: {
        type: 'git',
        url: 'https://git.example.com/p.git',
        commit: 'd'.repeat(40),
        subdir: 'packs/demo',
      },
      contentDigest: null,
    }),
  ])
  assert.equal(fromGit.change, 'refresh')
  assert.deepEqual(fromGit.errors, [])
})

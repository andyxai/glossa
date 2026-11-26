import assert from 'node:assert/strict'
import test from 'node:test'
import type { PluginManifest } from '@glossa/plugin-api'
import { groupInstalledGitPlugins, summarizeRepoUpdates } from './plugin-git-updates.ts'
import type {
  GitPluginCandidate,
  GitRepoInspection,
  InstalledPlugin,
} from './plugin-install-types.ts'

const manifest = (id: string, version = '1.0.0'): PluginManifest => ({
  id,
  name: id,
  version,
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'MIT',
  execution: 'iframe',
  platforms: ['macos', 'windows', 'linux'],
  entry: 'dist/index.js',
  ui: { entry: 'dist/frame.html' },
  permissions: { required: [] },
})

const plugin = (id: string, extra: Partial<InstalledPlugin> = {}): InstalledPlugin => ({
  id,
  version: '1.0.0',
  previousVersion: null,
  name: id,
  packageName: null,
  execution: 'iframe',
  platforms: ['macos', 'windows', 'linux'],
  entry: null,
  permissions: { required: [], optional: [] },
  resources: [],
  dependencies: {},
  root: `/plugins/${id}`,
  source: null,
  installedAt: null,
  trustTier: 'dev',
  publisher: null,
  error: null,
  ...extra,
})

const gitPlugin = (
  id: string,
  url: string,
  extra: Partial<InstalledPlugin> = {},
  source: { ref?: string; commit?: string; subdir?: string } = {},
): InstalledPlugin =>
  plugin(id, {
    source: { type: 'git', url, ...source } as InstalledPlugin['source'],
    ...extra,
  })

const candidateOf = (id: string, version = '1.0.0', subdir = ''): GitPluginCandidate => ({
  subdir,
  manifest: manifest(id, version),
  manifestSha256: 'a'.repeat(64),
  totalBytes: 1024,
  fileCount: 2,
})

const repoOf = (
  commit: string,
  candidates: GitPluginCandidate[],
  url = 'https://git.example.com/acme/plugins.git',
): GitRepoInspection => ({
  requestId: 'req-git',
  url,
  gitRef: 'main',
  commit,
  createdAt: 0,
  candidates,
  skipped: [],
})

test('同 url 与 ref 的 Git 插件合并，保持已安装顺序并跳过非 Git 来源', () => {
  const groups = groupInstalledGitPlugins([
    gitPlugin('acme.one', 'https://git.example.com/a.git', {}, { ref: 'main' }),
    plugin('acme.zip', { source: { type: 'zip', path: '/tmp/a.zip' } }),
    gitPlugin('acme.blank', '   ', {}, { ref: 'main' }),
    gitPlugin('acme.two', 'https://git.example.com/a.git', {}, { ref: 'main' }),
  ])
  assert.equal(groups.length, 1)
  assert.equal(groups[0].key, 'https://git.example.com/a.git||main')
  assert.equal(groups[0].url, 'https://git.example.com/a.git')
  assert.equal(groups[0].ref, 'main')
  assert.deepEqual(
    groups[0].plugins.map((item) => item.id),
    ['acme.one', 'acme.two'],
  )
})

test('不同 ref 分开分组，缺失 ref 归一为 HEAD', () => {
  const groups = groupInstalledGitPlugins([
    gitPlugin('acme.main', 'https://git.example.com/a.git', {}, { ref: 'main' }),
    gitPlugin('acme.dev', 'https://git.example.com/a.git', {}, { ref: 'dev' }),
    gitPlugin('acme.head', 'https://git.example.com/a.git'),
    gitPlugin('acme.head-explicit', 'https://git.example.com/a.git', {}, { ref: 'HEAD' }),
    gitPlugin('acme.other', 'https://git.example.com/b.git'),
  ])
  assert.deepEqual(
    groups.map((group) => [group.key, group.ref, group.plugins.map((item) => item.id)]),
    [
      ['https://git.example.com/a.git||main', 'main', ['acme.main']],
      ['https://git.example.com/a.git||dev', 'dev', ['acme.dev']],
      ['https://git.example.com/a.git||HEAD', 'HEAD', ['acme.head', 'acme.head-explicit']],
      ['https://git.example.com/b.git||HEAD', 'HEAD', ['acme.other']],
    ],
  )
})

test('仓库中找不到同 id 候选记为 missing', () => {
  const installed = gitPlugin(
    'acme.notes',
    'https://git.example.com/a.git',
    {},
    { ref: 'main', commit: 'b'.repeat(40) },
  )
  const [group] = groupInstalledGitPlugins([installed])
  const items = summarizeRepoUpdates(
    repoOf('c'.repeat(40), [candidateOf('acme.other')]),
    group,
    () => undefined,
  )
  assert.equal(items.length, 1)
  assert.equal(items[0].plugin.id, 'acme.notes')
  assert.equal(items[0].match, null)
  assert.equal(items[0].candidate, null)
  assert.equal(items[0].state, 'missing')
})

test('提交或版本变化记为 update', () => {
  const byCommit = gitPlugin(
    'acme.notes',
    'https://git.example.com/a.git',
    {},
    { ref: 'main', commit: 'b'.repeat(40) },
  )
  const byVersion = gitPlugin(
    'acme.other',
    'https://git.example.com/a.git',
    { version: '1.0.0' },
    { ref: 'main', commit: 'c'.repeat(40) },
  )
  const [group] = groupInstalledGitPlugins([byCommit, byVersion])
  const repo = repoOf('c'.repeat(40), [
    candidateOf('acme.notes', '1.0.0'),
    candidateOf('acme.other', '1.1.0'),
  ])
  const items = summarizeRepoUpdates(repo, group, () => undefined)
  assert.deepEqual(
    items.map((item) => [item.plugin.id, item.state]),
    [
      ['acme.notes', 'update'],
      ['acme.other', 'update'],
    ],
  )
  assert.equal(items[0].match?.manifest.id, 'acme.notes')
  assert.equal(items[0].candidate?.change, 'refresh')
  assert.equal(items[1].candidate?.change, 'upgrade')
})

test('提交与版本都未变时记为 current，即使候选带无需重复安装错误', () => {
  const installed = gitPlugin(
    'acme.notes',
    'https://git.example.com/a.git',
    {},
    { ref: 'main', commit: 'b'.repeat(40) },
  )
  const [group] = groupInstalledGitPlugins([installed])
  const items = summarizeRepoUpdates(
    repoOf('b'.repeat(40), [candidateOf('acme.notes')]),
    group,
    () => undefined,
  )
  assert.equal(items.length, 1)
  assert.equal(items[0].state, 'current')
  assert.ok(items[0].candidate)
  assert.ok(items[0].candidate.errors.some((error) => /无需重复安装/.test(error)))
})

test('分组内插件顺序与已安装顺序一致', () => {
  const first = gitPlugin('acme.first', 'https://git.example.com/a.git')
  const second = gitPlugin('acme.second', 'https://git.example.com/a.git')
  const third = gitPlugin('acme.third', 'https://git.example.com/a.git')
  const [group] = groupInstalledGitPlugins([first, second, third])
  assert.deepEqual(
    group.plugins.map((item) => item.id),
    ['acme.first', 'acme.second', 'acme.third'],
  )
  const items = summarizeRepoUpdates(repoOf('d'.repeat(40), []), group, () => undefined)
  assert.deepEqual(
    items.map((item) => item.plugin.id),
    ['acme.first', 'acme.second', 'acme.third'],
  )
  assert.ok(items.every((item) => item.state === 'missing'))
})

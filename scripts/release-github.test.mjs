import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { zipSync, strToU8 } from 'fflate'
import { checkPush, init, record, stage, verify } from './release-github.mjs'

const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const readmes = [
  'README.ar.md',
  'README.es.md',
  'README.ja.md',
  'README.ko.md',
  'README.md',
  'README.pt-BR.md',
  'README.zh-CN.md',
  'README.zh-TW.md',
]
const languageLabels = [
  ['README.md', 'en', 'English'],
  ['README.zh-CN.md', 'zh-CN', '简体中文'],
  ['README.zh-TW.md', 'zh-TW', '繁體中文'],
  ['README.ja.md', 'ja', '日本語'],
  ['README.ko.md', 'ko', '한국어'],
  ['README.ar.md', 'ar', 'العربية'],
  ['README.es.md', 'es', 'Español'],
  ['README.pt-BR.md', 'pt-BR', 'Português do Brasil'],
]
const demoAssets = [
  'assets/demo-ai-quiz.webp',
  'assets/demo-ai-setup.webp',
  'assets/demo-ai-translation.webp',
  'assets/demo-japanese.webp',
  'assets/demo-library.webp',
  'assets/demo-reader.webp',
]
const homeFiles = ['.gitignore', ...readmes, ...demoAssets, 'assets/glossa.png']
Object.assign(process.env, {
  GIT_AUTHOR_NAME: 'Glossa test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Glossa test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
})

function setup(t, tag = 'v1.0.0') {
  const parent = mkdtempSync(path.join(tmpdir(), 'glossa-release-test-'))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  const dir = path.join(parent, 'github')
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim()
  init(dir)
  const name = `glossa-${tag}-macos-arm64-dicts-all.dmg`
  const asset = path.join(parent, name)
  const payload = 'installer fixture'
  writeFileSync(asset, payload)
  const manifest = path.join(parent, 'manifest.json')
  writeFileSync(
    manifest,
    JSON.stringify({
      product: 'Glossa',
      version: '1.0.0',
      releaseVersion: tag.slice(1),
      platform: 'macos',
      outcome: 'ok',
      artifacts: [
        { name, kind: 'file', bytes: payload.length, sha256: sha256(payload) },
        { name: 'Glossa.app', kind: 'directory' },
        { name: 'build.log', kind: 'file' },
      ],
    }),
  )
  const notes = path.join(parent, 'notes.md')
  writeFileSync(notes, '## English\n\nReader updates.\n\n## 简体中文\n\n阅读器更新。\n')
  return {
    parent,
    dir,
    git,
    tag,
    asset,
    name,
    notes,
    options: { tag, notes, manifests: [manifest] },
  }
}

test('each phase tags only the release notes and checksums in an independent history', async (t) => {
  const { dir, git, tag, options, name } = setup(t)
  assert.deepEqual(git('ls-tree', '-r', '--name-only', 'HEAD').split('\n'), homeFiles)
  assert.equal(git('rev-list', '--count', 'HEAD'), '1')
  const location = await stage(dir, options)
  assert.equal(location, await verify(dir, tag))
  await assert.rejects(record(dir, { tag }), /对应源码 HTTPS/)
  await record(dir, { tag, source: 'https://downloads.example.invalid/glossa/source.tar.gz' })
  assert.equal(git('rev-list', '--count', 'HEAD'), '2')
  assert.equal(git('rev-parse', `${tag}^{commit}`), git('rev-parse', 'HEAD'))
  assert.deepEqual(git('ls-files').split('\n'), [
    ...homeFiles,
    `releases/${tag}/README.md`,
    `releases/${tag}/SHA256SUMS`,
  ])
  assert.ok(readFileSync(path.join(location, 'SHA256SUMS'), 'utf8').includes(name))
  assert.equal(existsSync(path.join(location, 'build.log')), false)
  assert.doesNotThrow(() =>
    checkPush(dir, `refs/heads/main ${git('rev-parse', 'HEAD')} refs/heads/main 0000\n`),
  )
})

test('all eight README pages offer a local demo, a releases link, and native language names', (t) => {
  const { dir } = setup(t)
  for (const file of readmes) {
    const body = readFileSync(path.join(dir, file), 'utf8')
    const header = body.split('\n## ', 1)[0]
    assert.match(header, /src="assets\/glossa\.png"/)
    assert.match(body, /\]\(https:\/\/github\.com\/andyxai\/glossa\/releases\)/, file)
    assert.match(body, /^npm run demo$/m, file)
    assert.match(body, /http:\/\/127\.0\.0\.1:4173/, file)
    const nav = header.match(/<p align="center" dir="ltr">\n  ([^\n]+)\n/)
    assert.ok(nav)
    const expected = languageLabels.map(([target, locale, label]) => {
      const attributes = `lang="${locale}"${locale === 'ar' ? ' dir="rtl"' : ''}`
      return target === file
        ? `<strong ${attributes}>${label}</strong>`
        : `<a href="${target}" ${attributes}>${label}</a>`
    })
    assert.deepEqual(nav[1].split(' · '), expected)
    for (const asset of demoAssets) assert.ok(body.includes(asset), `${file}: ${asset}`)
    const aiGuide = body
      .split('\n## ')
      .find((section) => section.includes('assets/demo-ai-setup.webp'))
    assert.ok(aiGuide, file)
    assert.match(aiGuide, /Ollama/)
    assert.match(aiGuide, /Codex/)
    assert.match(body, /```mermaid\nflowchart LR/)
    if (file === 'README.md') assert.doesNotMatch(body.replace(nav[1], ''), /\p{Script=Han}/u)
  }
  for (const asset of demoAssets) {
    assert.equal(readFileSync(path.join(dir, asset)).toString('ascii', 8, 12), 'WEBP')
  }
})

test('staging fails on a damaged package and verification rejects extra files', async (t) => {
  const { dir, asset, options, tag } = setup(t)
  const payload = readFileSync(asset)
  writeFileSync(asset, 'malformed')
  await assert.rejects(stage(dir, options), /构建产物与清单不一致/)
  assert.equal(existsSync(path.join(dir, 'artifacts', tag)), false)
  writeFileSync(asset, payload)
  const location = await stage(dir, options)
  writeFileSync(path.join(location, 'unlisted.log'), 'debug log')
  await assert.rejects(verify(dir, tag), /包含未列入/)
})

test('a Chrome ZIP is checked for its manifest version and unexpected files', async (t) => {
  const { parent, dir, tag, options } = setup(t)
  const chrome = path.join(parent, 'glossa-v1.0.0-chrome.zip')
  const valid = {
    'manifest.json': strToU8(
      JSON.stringify({ manifest_version: 3, version: '1.0.0', name: 'Glossa' }),
    ),
    'index.html': strToU8('<body></body>'),
    'background.js': strToU8('// Service worker'),
  }
  writeFileSync(chrome, zipSync({ ...valid, 'src/main.ts': strToU8('source') }))
  await assert.rejects(stage(dir, { ...options, chrome }), /未允许的文件/)
  writeFileSync(chrome, zipSync(valid))
  await stage(dir, { ...options, chrome })
  await verify(dir, tag)
})

test('local builds and source files in any ancestor are blocked from the publication history', async (t) => {
  const { dir, tag, git, options } = setup(t, 'v1.0.0-local.qa')
  await stage(dir, options)
  await assert.rejects(record(dir, { tag }), /本机验证包/)
  writeFileSync(path.join(dir, 'source.ts'), '// accidentally staged')
  git('add', '-f', 'source.ts')
  git('commit', '-m', 'Accidental private change')
  git('rm', 'source.ts')
  git('commit', '-m', 'Remove private change from checkout')
  assert.throws(
    () => checkPush(dir, `refs/heads/main ${git('rev-parse', 'HEAD')} refs/heads/main 0000\n`),
    /白名单以外的文件：source.ts/,
  )
})

test('the default branch accepts exact entries from a reviewed source snapshot', (t) => {
  const { dir, git } = setup(t)
  git('checkout', '-b', 'source/1.0.0')
  writeFileSync(path.join(dir, 'package.json'), '{"name":"glossa"}\n')
  git('add', '-f', 'package.json')
  git('commit', '-m', 'Reviewed source')
  const snapshot = git('rev-parse', 'HEAD')
  git('update-ref', 'refs/remotes/origin/source/1.0.0', snapshot)
  git('checkout', 'main')
  git('merge', '--ff-only', snapshot)
  const push = () =>
    checkPush(dir, `refs/heads/main ${git('rev-parse', 'HEAD')} refs/heads/main 0000\n`)
  assert.doesNotThrow(push)
  writeFileSync(path.join(dir, 'package.json'), '{"name":"unreviewed-change"}\n')
  git('commit', '-am', 'Modify the reviewed file')
  assert.throws(push, /白名单以外的文件：package.json/)
})

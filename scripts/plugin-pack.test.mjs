import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

test('plugin packaging enforces localization and supports explicit legacy repackaging', (context) => {
  const root = mkdtempSync(join(tmpdir(), 'glossa-plugin-pack-'))
  context.after(() => rmSync(root, { recursive: true, force: true }))

  const source = join(root, 'plugin')
  const output = join(root, 'plugin.zip')
  const script = fileURLToPath(new URL('./plugin-pack.mjs', import.meta.url))
  mkdirSync(source)
  const manifest = {
    id: 'example.release-test',
    name: 'Release test',
    version: '1.0.0',
    apiVersion: 1,
    execution: 'data',
  }
  const writeManifest = (i18n) =>
    writeFileSync(join(source, 'manifest.json'), JSON.stringify({ ...manifest, i18n }))
  const pack = (...args) =>
    spawnSync(process.execPath, [script, source, '--out', output, ...args], { encoding: 'utf8' })

  writeManifest(undefined)
  const missing = pack()
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /manifest\.i18n is required/)
  assert.equal(existsSync(output), false)

  const legacy = pack('--legacy-i18n')
  assert.equal(legacy.status, 0, legacy.stderr)
  assert.equal(existsSync(output), true)
  rmSync(output)

  const en = { 'plugin.name': manifest.name, 'panel.ready': 'Welcome, {name}' }
  writeManifest({ version: 1, messages: { en, 'zh-Hans': { 'panel.ready': '你好，{user}' } } })
  const malformed = pack('--legacy-i18n')
  assert.equal(malformed.status, 1)
  assert.match(malformed.stderr, /same parameters as its English message/)
  assert.equal(existsSync(output), false)

  writeManifest({ version: 1, messages: { en, 'zh-Hans': { 'panel.ready': '你好，{name}' } } })
  const localized = pack()
  assert.equal(localized.status, 0, localized.stderr)
  assert.equal(existsSync(output), true)
})

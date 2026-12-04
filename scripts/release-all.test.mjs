import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glossa-build-plan-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (const file of ['release-all.mjs', 'lib/android-bundles.mjs', 'lib/release-content.mjs']) {
    const target = path.join(root, 'scripts', file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(new URL(file, import.meta.url), target)
  }
  fs.mkdirSync(path.join(root, 'apps/desktop/src-tauri'), { recursive: true })
  const version = JSON.stringify({ version: '0.1.4' })
  fs.writeFileSync(path.join(root, 'package.json'), version)
  fs.writeFileSync(path.join(root, 'apps/desktop/src-tauri/tauri.conf.json'), version)
  fs.writeFileSync(
    path.join(root, 'scripts/set-version.mjs'),
    `
    if (!process.argv.includes('--dry-run')) throw new Error('Unexpected version change')
  `,
  )
  const run = (...args) =>
    spawnSync(process.execPath, ['scripts/release-all.mjs', '--dry-run', ...args], {
      cwd: root,
      encoding: 'utf8',
    })
  return { root, run }
}

test('preview selects one common patch version without changing project files', (t) => {
  const { root, run } = fixture(t)
  const result = run('--release-id', 'local.test')
  assert.equal(result.status, 0, result.stderr)
  const plan = JSON.parse(result.stdout)
  assert.equal(plan.version, '0.1.5')
  assert.equal(plan.releaseVersion, '0.1.5-local.test')
  assert.equal(plan.jobs.length, process.platform === 'win32' ? 1 : 2)
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version, '0.1.4')
  assert.equal(fs.existsSync(path.join(root, 'releases')), false)
})

test(
  'Android preview reserves a code above previous builds and supports retrying the same version',
  {
    skip: process.platform === 'win32',
  },
  (t) => {
    const { root, run } = fixture(t)
    fs.mkdirSync(path.join(root, 'releases/0.1.3-local.old/android/1099'), { recursive: true })
    const result = run('0.1.4', '--platforms', 'android')
    assert.equal(result.status, 0, result.stderr)
    const plan = JSON.parse(result.stdout)
    assert.equal(plan.versionCode, 1100)
    assert.equal(plan.jobs[0].platform, 'android')
    assert.ok(plan.jobs[0].args.includes('1100'))
    const lower = run('0.1.4', '--platforms', 'android', '--android-version-code', '1099')
    assert.equal(lower.status, 1)
    assert.match(lower.stderr, /必须高于本机归档的 1099/)
  },
)

test('preview rejects platforms that require another host', (t) => {
  const { run } = fixture(t)
  const result = run('--platforms', process.platform === 'win32' ? 'macos' : 'windows')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /跨主机/)
})

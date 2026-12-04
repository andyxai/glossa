import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  expectedAndroidCertificate,
  verifyAndroidDistributionSigner,
} from './lib/android-bundles.mjs'

const certificate = 'ab'.repeat(32)

function releaseFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glossa-release-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (const file of [
    'apps/desktop/platform-profiles.json',
    'apps/desktop/src-tauri/tauri.conf.json',
    'package.json',
    'scripts/lib/android-bundles.mjs',
    'scripts/lib/android-profile.mjs',
    'scripts/lib/release-content.mjs',
    'scripts/release.mjs',
  ]) {
    const output = path.join(root, file)
    fs.mkdirSync(path.dirname(output), { recursive: true })
    fs.copyFileSync(new URL(`../${file}`, import.meta.url), output)
  }
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '--quiet')
  git('add', '.')
  git(
    '-c',
    'commit.gpgsign=false',
    '-c',
    'user.name=Release test',
    '-c',
    'user.email=fixture@example.test',
    'commit',
    '--quiet',
    '-m',
    'Fixture',
  )

  const dryRun = (...args) =>
    spawnSync(process.execPath, ['scripts/release.mjs', '--dry-run', ...args], {
      cwd: root,
      encoding: 'utf8',
    })
  return { root, commit: git('rev-parse', 'HEAD'), dryRun }
}

const distributionOptions = (...extra) => [
  '--platform',
  'android',
  '--android-package',
  'direct',
  '--release-id',
  'rc.1',
  '--distribution',
  '--android-version-code',
  '1001',
  '--previous-android-version-code',
  '1000',
  '--expected-android-certificate-sha256',
  certificate,
  ...extra,
]

test('Android distribution dry run checks a clean commit and accepts explicit first release code', (t) => {
  const { root, commit, dryRun } = releaseFixture(t)
  for (const previousVersionCode of [1000, 0]) {
    const result = dryRun(
      ...distributionOptions('--previous-android-version-code', String(previousVersionCode)),
    )
    assert.equal(result.status, 0, result.stderr)
    const plan = JSON.parse(result.stdout)
    assert.equal(plan.versionCode, 1001)
    assert.match(plan.downloads[0], /-rc\.1-android-direct-arm64-v8a-vc1001-dicts-all\.apk$/)
    assert.deepEqual(plan.distribution, {
      previousVersionCode,
      certificateSha256: certificate,
      sourceRevision: commit,
    })
  }
  assert.equal(fs.existsSync(path.join(root, 'releases')), false)
})

test('Android distribution rejects dirty source, while existing packaging still allows it', (t) => {
  const { root, dryRun } = releaseFixture(t)
  fs.writeFileSync(path.join(root, 'untracked.txt'), '')
  const distribution = dryRun(...distributionOptions())
  assert.equal(distribution.status, 1)
  assert.match(distribution.stderr, /要求工作树干净/)

  for (const releaseId of [null, 'local.test', 'rc.1']) {
    const existing = dryRun(
      '--platform',
      'android',
      '--android-package',
      'direct',
      ...(releaseId ? ['--release-id', releaseId] : []),
    )
    assert.equal(existing.status, 0, existing.stderr)
    const plan = JSON.parse(existing.stdout)
    assert.equal(plan.releaseVersion, releaseId ? `${plan.version}-${releaseId}` : plan.version)
    assert.equal(plan.distribution, undefined)
  }
  assert.equal(fs.existsSync(path.join(root, 'releases')), false)
})

test('Android distribution rejects reused bundles, unordered version codes and missing preflight inputs', (t) => {
  const { dryRun } = releaseFixture(t)
  for (const [options, message] of [
    [distributionOptions('--skip-build'), /必须从当前提交构建/],
    [distributionOptions('--previous-android-version-code', '1001'), /必须大于上一版本/],
    [distributionOptions('--expected-android-certificate-sha256', 'abc'), /SHA-256 证书指纹/],
    [['--platform', 'android', '--distribution', '--android-version-code', '1001'], /需要显式提供/],
    [['--platform', 'macos', '--distribution'], /目前仅支持 Android/],
  ]) {
    const result = dryRun(...options)
    assert.equal(result.status, 1)
    assert.match(result.stderr, message)
  }
})

test('Android distribution requires the built artifact signer to match the provided fingerprint', () => {
  const expected = expectedAndroidCertificate(` ${Array(32).fill('AB').join(':')}\n`)
  assert.equal(expected, certificate)
  assert.doesNotThrow(() => verifyAndroidDistributionSigner(certificate.toUpperCase(), expected))
  assert.throws(() => verifyAndroidDistributionSigner('cd'.repeat(32), expected), /分发指纹不一致/)
  assert.throws(() => verifyAndroidDistributionSigner(undefined, expected), /分发指纹不一致/)
})

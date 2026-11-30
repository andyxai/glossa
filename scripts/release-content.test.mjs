import assert from 'node:assert/strict'
import test from 'node:test'
import {
  androidContents,
  dictionaryFiles,
  packageResources,
  releaseArtifactName,
  releaseVersionOf,
  sameEntries,
} from './lib/release-content.mjs'

test('dictionary selection retains all resources outside the dictionary set', () => {
  const resources = ['resources/dicts/*', 'resources/licenses/*', 'resources/needed']
  assert.deepEqual(packageResources(resources, 'all'), resources)
  assert.deepEqual(packageResources(resources, 'none'), resources.slice(1))
  assert.deepEqual(packageResources(resources, 'en'), [
    'resources/dicts/wordnet.sqlite3',
    ...resources.slice(1),
  ])
  assert.deepEqual(dictionaryFiles('zh'), ['cedict.sqlite3'])
  assert.throws(() => dictionaryFiles('missing'), /--dictionaries/)
})

test('Android inventory groups compressed bytes and reports every packaged ABI', () => {
  const listing = [
    'Archive:  sample.aab',
    '-rw-r--r--  0.0 unx   30 b-   15 defN 81-Jan-01 01:01 base/lib/arm64-v8a/libglossa_lib.so',
    '-rw-r--r--  0.0 unx   22 b-   11 defN 81-Jan-01 01:01 base/lib/x86/libglossa_lib.so',
    '-rw-r--r--  0.0 unx   24 b-   12 defN 81-Jan-01 01:01 base/assets/resources/dicts/cedict.sqlite3',
    '-rw-r--r--  0.0 unx    8 b-    4 defN 81-Jan-01 01:01 base/assets/example with spaces',
  ].join('\n')
  const info = androidContents(listing)
  assert.deepEqual(info, {
    architectures: ['arm64-v8a', 'x86'],
    dictionaries: ['cedict.sqlite3'],
    bytesByGroup: { 'native/arm64-v8a': 15, 'native/x86': 11, dictionaries: 12, other: 4 },
  })
  assert.equal(sameEntries(info.architectures, ['arm64-v8a']), false)
  assert.equal(sameEntries(info.architectures, ['x86', 'arm64-v8a']), true)
})

test('release identities keep the numeric app version separate from candidate and local builds', () => {
  assert.equal(releaseVersionOf('0.1.0'), '0.1.0')
  assert.equal(releaseVersionOf('0.1.0', 'rc.2'), '0.1.0-rc.2')
  assert.equal(releaseVersionOf('0.1.0', 'local.20261130.icons'), '0.1.0-local.20261130.icons')
  assert.throws(() => releaseVersionOf('0.1.0-rc.2'), /X.Y.Z/)
  for (const invalid of ['rc.0', 'Rc.1', 'local. test', 'local../escape', 'local.foo/bar', '']) {
    assert.throws(() => releaseVersionOf('0.1.0', invalid), /--release-id/)
  }
})

test('attachment names identify platform, architecture, words bundled and Android versionCode', () => {
  const mac = {
    releaseVersion: '0.1.0',
    platform: 'macos',
    macos: true,
    dictionaries: 'all',
    architectures: ['arm64', 'x86_64'],
  }
  assert.equal(releaseArtifactName(mac, '.dmg'), 'glossa-v0.1.0-macos-universal-dicts-all.dmg')
  assert.equal(releaseArtifactName(mac, '.app'), null)
  const android = {
    releaseVersion: '0.1.0-rc.1',
    platform: 'android',
    android: true,
    dictionaries: 'none',
    versionCode: 1061,
  }
  assert.equal(
    releaseArtifactName({ ...android, architectures: ['arm64-v8a'] }, '.apk'),
    'glossa-v0.1.0-rc.1-android-direct-arm64-v8a-vc1061-dicts-none.apk',
  )
  assert.equal(
    releaseArtifactName({ ...android, architectures: ['arm64-v8a', 'x86_64'] }, '.aab'),
    'glossa-v0.1.0-rc.1-android-play-multi-abi-vc1061-dicts-none.aab',
  )
})

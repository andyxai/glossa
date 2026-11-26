import assert from 'node:assert/strict'
import test from 'node:test'
import {
  androidContents,
  dictionaryFiles,
  packageResources,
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

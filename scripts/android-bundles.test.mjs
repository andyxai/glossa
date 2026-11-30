import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  expectedAndroidVersion,
  inspectAndroidBundle,
  parseAndroidManifest,
} from './lib/android-bundles.mjs'

const xml =
  '<manifest android:versionName="1.4.2" package="com.glossa.reader" android:versionCode="1004002"><uses-sdk android:minSdkVersion="26" android:targetSdkVersion="37" /></manifest>'
const android = {
  applicationId: 'com.glossa.reader',
  versionName: '1.4.2',
  versionCode: 1004002,
  minSdkVersion: 26,
}

test('Android release checks the manifest and Tauri version code', () => {
  assert.deepEqual(parseAndroidManifest(xml), android)
  assert.equal(
    parseAndroidManifest(xml.replace('android:minSdkVersion="26" ', '')).minSdkVersion,
    null,
  )
  assert.equal(parseAndroidManifest('<manifest package="test" />'), null)
  assert.equal(expectedAndroidVersion({ version: '1.4.2' }), android.versionCode)
  assert.equal(
    expectedAndroidVersion({ version: '1.4.2', bundle: { android: { versionCode: 42 } } }),
    42,
  )
  assert.equal(expectedAndroidVersion({ version: '1.4.2' }, '43'), 43)
  assert.throws(() => expectedAndroidVersion({ version: '1.4.2' }, '-1'), /versionCode/)
  for (const invalid of ['1e3', '0x10', ' 1000', '2.0']) {
    assert.throws(() => expectedAndroidVersion({ version: '1.4.2' }, invalid), /versionCode/)
  }
})

test('a successful jarsigner status cannot pass an unsigned Android bundle', () => {
  const inspect = (output) =>
    inspectAndroidBundle((_program, args) => {
      if (args.includes('-verify')) return { ok: true, out: output }
      return { ok: true, out: args.includes('dump') ? xml : '' }
    }, '/tmp/sample.aab')
  assert.deepEqual(inspect('jar is unsigned.'), {
    metadata: android,
    valid: true,
    signature: 'unsigned',
  })
  assert.deepEqual(inspect('jar verified.'), {
    metadata: android,
    valid: true,
    signature: 'verified',
  })
  assert.equal(
    inspect('jar verified.\nThis jar contains unsigned entries.').signature,
    'unverified',
  )
})

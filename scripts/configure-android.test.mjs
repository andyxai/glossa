import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  androidDataExtractionRules,
  configureAndroidGradle,
  configureAndroidLauncher,
  configureAndroidManifest,
  syncAndroidIcons,
} from './configure-android.mjs'

const generated = `plugins {}

android {
    compileSdk = 37
    defaultConfig {
        minSdk = 24
    }
    buildTypes {
        getByName("debug") { isDebuggable = true }
        getByName("release") {
            isMinifyEnabled = false
        }
    }
}
`

test('Android overlay updates the generated SDK floor and applies signing only to release', () => {
  const result = configureAndroidGradle(generated, 26)
  assert.match(result, /\bminSdk = 26\b/)
  assert.match(result, /android \{\n.*\n\s+bundle \{\n\s+language \{\n\s+enableSplit = false/)
  assert.match(result, /getByName\("release"\) \{\n[^]*signingConfig = it\n[^]*isMinifyEnabled/)
  assert.match(result, /getByName\("debug"\) \{ isDebuggable = true \}/)
  assert.equal(configureAndroidGradle(result, 26), result)
})

test('Android overlay rejects an unsupported generated template', () => {
  assert.throws(() => configureAndroidGradle('plugins {}', 26), /模板已变化/)
  assert.throws(() => configureAndroidGradle(generated, undefined), /minSdkVersion/)
})

test('Android manifest overlay sets backup rules and the Glossa launcher icon', () => {
  const source = `<manifest>
    <application android:allowBackup="true" android:fullBackupContent='@xml/original'
        android:dataExtractionRules = "@xml/original" android:label="@string/app_name"
        android:icon="@drawable/default_icon" android:roundIcon='@drawable/default_round'>
    </application>
</manifest>`
  const result = configureAndroidManifest(source)
  assert.match(result, /android:allowBackup="false"/)
  assert.match(result, /android:fullBackupContent="false"/)
  assert.match(result, /android:dataExtractionRules="@xml\/glossa_data_extraction_rules"/)
  assert.match(result, /android:supportsRtl="true"/)
  assert.match(result, /android:label="@string\/app_name"/)
  assert.match(result, /android:icon="@mipmap\/ic_launcher"/)
  assert.match(result, /android:roundIcon="@mipmap\/ic_launcher"/)
  assert.doesNotMatch(result, /@xml\/original|allowBackup="true"|@drawable\/default_/)
  assert.equal(configureAndroidManifest(result), result)
  assert.throws(() => configureAndroidManifest('<manifest />'), /模板已变化/)
})

test('Android manifest overlay keeps the mobile launcher and removes the template TV entries', () => {
  const source = `<manifest>
    <!-- AndroidTV support -->
    <uses-feature android:name="android.software.leanback" android:required="false" />
    <uses-feature android:name="android.hardware.camera" android:required="false" />
    <application>
        <activity android:name=".MainActivity">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
                <!-- AndroidTV support -->
                <category android:name="android.intent.category.LEANBACK_LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>`
  const result = configureAndroidManifest(source)
  assert.doesNotMatch(result, /AndroidTV|leanback|LEANBACK_LAUNCHER/)
  assert.match(result, /android\.hardware\.camera/)
  assert.match(result, /android\.intent\.action\.MAIN/)
  assert.match(result, /android\.intent\.category\.LAUNCHER/)
  assert.equal(configureAndroidManifest(result), result)
})

test('Android overlay refreshes launcher artwork in an existing generated project', (t) => {
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), 'glossa-android-icons-'))
  t.after(() => fs.rmSync(resources, { recursive: true }))
  const tauri = path.resolve(import.meta.dirname, '../apps/desktop/src-tauri')
  const legacy = 'mipmap-mdpi/ic_launcher.png'
  const existingIcon = path.join(resources, legacy)
  fs.mkdirSync(path.dirname(existingIcon))
  fs.writeFileSync(existingIcon, 'default template icon')
  const unrelated = path.join(resources, 'values/strings.xml')
  fs.mkdirSync(path.dirname(unrelated))
  fs.writeFileSync(unrelated, '<resources/>')

  syncAndroidIcons(tauri, resources)
  for (const file of [
    legacy,
    'mipmap-mdpi/ic_launcher_foreground.png',
    'mipmap-mdpi/ic_launcher_monochrome.png',
    'mipmap-anydpi-v26/ic_launcher.xml',
    'values/ic_launcher_background.xml',
  ]) {
    assert.deepEqual(
      fs.readFileSync(path.join(resources, file)),
      fs.readFileSync(path.join(tauri, 'icons/android', file)),
    )
  }
  assert.equal(fs.readFileSync(unrelated, 'utf8'), '<resources/>')
})

test('Android launches through MainActivity while the WebView activity is private', () => {
  const source = `<manifest><application>
        <activity android:name=".MainActivity" android:launchMode="singleTask"
            android:configChanges="orientation|screenSize" android:exported="true">
            <intent-filter><category android:name="android.intent.category.LAUNCHER" /></intent-filter>
        </activity>
    </application></manifest>`
  const result = configureAndroidLauncher(source)
  assert.match(result, /android:name="\.MainActivity"[^>]*android:exported="true">/)
  assert.match(
    result,
    /android:name="\.ReaderActivity"[^>]*android:configChanges="orientation\|screenSize"[^>]*android:exported="false"/,
  )
  assert.equal(result.match(/android.intent.category.LAUNCHER/g)?.length, 1)
  assert.equal(configureAndroidLauncher(result), result)
})

test('Android cloud backup and device transfer both exclude app storage', () => {
  const source = androidDataExtractionRules()
  for (const method of ['cloud-backup', 'device-transfer']) {
    const rules = source.split(`<${method}>`)[1].split(`</${method}>`)[0]
    assert.deepEqual(
      Array.from(rules.matchAll(/<exclude domain="([^"]+)" path="\."/g), (match) => match[1]),
      [
        'root',
        'file',
        'database',
        'sharedpref',
        'external',
        'device_root',
        'device_file',
        'device_database',
        'device_sharedpref',
      ],
    )
  }
})

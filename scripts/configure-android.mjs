import fs from 'node:fs'
import path from 'node:path'

const MARKERS = {
  bundle: ['// BEGIN GLOSSA ANDROID BUNDLE', '// END GLOSSA ANDROID BUNDLE'],
  release: ['// BEGIN GLOSSA ANDROID SIGNING', '// END GLOSSA ANDROID SIGNING'],
}

const SIGNING_PROPERTIES = 'GLOSSA_ANDROID_SIGNING_PROPERTIES'
const BACKUP_RULES = 'glossa_data_extraction_rules'
const BACKUP_DOMAINS = [
  'root',
  'file',
  'database',
  'sharedpref',
  'external',
  'device_root',
  'device_file',
  'device_database',
  'device_sharedpref',
]

export function androidDataExtractionRules() {
  const exclusions = BACKUP_DOMAINS.map(
    (domain) => `        <exclude domain="${domain}" path="." />`,
  )
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<data-extraction-rules>',
    '    <cloud-backup>',
    ...exclusions,
    '    </cloud-backup>',
    '    <device-transfer>',
    ...exclusions,
    '    </device-transfer>',
    '</data-extraction-rules>',
    '',
  ].join('\n')
}

export function configureAndroidManifest(source) {
  const application = /<application\b[^>]*>/
  if (!application.test(source)) {
    throw new Error('Tauri 的 Android Manifest 模板已变化，找不到 application 元素。')
  }
  // Tauri's generated template includes an Android TV launcher by default.
  const mobileManifest = source
    .replace(/^[ \t]*<!-- AndroidTV support -->[ \t]*\r?\n/gm, '')
    .replace(
      /^[ \t]*<(?:uses-feature|category)\b(?=[^>]*\bandroid:name\s*=\s*["']android\.(?:software\.leanback|intent\.category\.LEANBACK_LAUNCHER)["'])[^>]*\/>[ \t]*\r?\n/gm,
      '',
    )
  return mobileManifest.replace(application, (tag) => {
    const attributes = [
      'android:allowBackup="false"',
      'android:fullBackupContent="false"',
      `android:dataExtractionRules="@xml/${BACKUP_RULES}"`,
      'android:supportsRtl="true"',
      'android:icon="@mipmap/ic_launcher"',
      'android:roundIcon="@mipmap/ic_launcher"',
    ]
    const original = tag.replace(
      /\s+android:(?:allowBackup|fullBackupContent|dataExtractionRules|supportsRtl|icon|roundIcon)\s*=\s*(?:"[^"]*"|'[^']*')/g,
      '',
    )
    return original.replace(
      '<application',
      `<application\n        ${attributes.join('\n        ')}`,
    )
  })
}

export function configureAndroidLauncher(source) {
  if (source.includes('android:name=".ReaderActivity"')) return source

  const main = /(<activity\b(?=[^>]*\bandroid:name="\.MainActivity")[^>]*>)[\s\S]*?<\/activity>/
  if (!main.test(source)) {
    throw new Error('Tauri 的 Android Manifest 模板已变化，找不到 MainActivity。')
  }
  return source.replace(main, (launcher, attributes) => {
    const reader = attributes
      .replace('android:name=".MainActivity"', 'android:name=".ReaderActivity"')
      .replace(/\s+android:exported="[^"]*"/, '')
      .replace(/>$/, '\n            android:exported="false" />')
    return `${launcher}\n        ${reader}`
  })
}

const bundleSettings = `    bundle {
        language {
            enableSplit = false
        }
    }
    val uploadPropertiesFile = providers.environmentVariable("${SIGNING_PROPERTIES}").orNull?.let { file(it) }
    if (uploadPropertiesFile != null) {
        val upload = Properties().apply { uploadPropertiesFile.inputStream().use { load(it) } }
        fun uploadProperty(name: String) = upload.getProperty(name)?.takeUnless { it.isBlank() }
            ?: throw GradleException("Missing Android upload signing property: $name")
        signingConfigs.create("glossaUpload") {
            storeFile = uploadPropertiesFile.parentFile.resolve(uploadProperty("storeFile"))
            storePassword = uploadProperty("storePassword")
            keyAlias = uploadProperty("keyAlias")
            keyPassword = uploadProperty("keyPassword")
        }
    }`

const releaseSigning = `            signingConfigs.findByName("glossaUpload")?.let {
                signingConfig = it
            }`

function insertBlock(source, anchor, [start, end], body, indent) {
  const begin = source.indexOf(start)
  const finish = source.indexOf(end)
  if (begin !== -1 || finish !== -1) {
    if (begin === -1 || finish < begin) throw new Error(`Android Gradle 标记不完整：${start}`)
    const lineStart = source.lastIndexOf('\n', begin) + 1
    const markerEnd = finish + end.length
    const nextLine = source.indexOf('\n', markerEnd)
    source = source.slice(0, lineStart) + source.slice(nextLine === -1 ? markerEnd : nextLine + 1)
  }
  if (!source.includes(anchor))
    throw new Error('Tauri 的 Android Gradle 模板已变化，找不到配置位置。')
  return source.replace(anchor, `${anchor}\n${indent}${start}\n${body}\n${indent}${end}`)
}

export function configureAndroidGradle(source, minSdkVersion) {
  if (!Number.isSafeInteger(minSdkVersion) || minSdkVersion <= 0) {
    throw new Error('Tauri 配置的 Android minSdkVersion 必须是正整数。')
  }
  const minimum = /^([ \t]*minSdk[ \t]*=[ \t]*)\d+([ \t]*)$/m
  if (!minimum.test(source)) {
    throw new Error('Tauri 的 Android Gradle 模板已变化，找不到 minSdk。')
  }
  const configured = source.replace(
    minimum,
    (_, prefix, suffix) => `${prefix}${minSdkVersion}${suffix}`,
  )
  return insertBlock(
    insertBlock(configured, '\nandroid {', MARKERS.bundle, bundleSettings, '    '),
    '        getByName("release") {',
    MARKERS.release,
    releaseSigning,
    '            ',
  )
}

export function syncAndroidIcons(tauri, resources) {
  fs.cpSync(path.join(tauri, 'icons/android'), resources, { recursive: true })
}

function updateGeneratedProject() {
  const tauri = path.resolve(import.meta.dirname, '../apps/desktop/src-tauri')
  const app = path.join(tauri, 'gen/android/app')
  const gradle = path.join(app, 'build.gradle.kts')
  const manifest = path.join(app, 'src/main/AndroidManifest.xml')
  if (!fs.existsSync(gradle) || !fs.existsSync(manifest)) {
    throw new Error('请先运行 npm run tauri:android:init -w @glossa/desktop。')
  }
  const signing = process.env[SIGNING_PROPERTIES]
  if (
    signing &&
    (!path.isAbsolute(signing) || !fs.statSync(signing, { throwIfNoEntry: false })?.isFile())
  ) {
    throw new Error(`${SIGNING_PROPERTIES} 必须是存在的签名配置文件绝对路径。`)
  }
  const gradleSource = fs.readFileSync(gradle, 'utf8')
  const manifestSource = fs.readFileSync(manifest, 'utf8')
  const config = JSON.parse(fs.readFileSync(path.join(tauri, 'tauri.conf.json'), 'utf8'))
  const gradleResult = configureAndroidGradle(gradleSource, config.bundle?.android?.minSdkVersion)
  const manifestResult = configureAndroidLauncher(configureAndroidManifest(manifestSource))
  const rules = path.join(app, 'src/main/res/xml', `${BACKUP_RULES}.xml`)
  const rulesResult = androidDataExtractionRules()
  fs.mkdirSync(path.dirname(rules), { recursive: true })
  if (!fs.existsSync(rules) || fs.readFileSync(rules, 'utf8') !== rulesResult) {
    fs.writeFileSync(rules, rulesResult)
  }
  if (manifestResult !== manifestSource) fs.writeFileSync(manifest, manifestResult)
  if (gradleResult !== gradleSource) fs.writeFileSync(gradle, gradleResult)
  fs.cpSync(path.join(tauri, 'android-launcher'), path.join(app, 'src/main'), { recursive: true })
  syncAndroidIcons(tauri, path.join(app, 'src/main/res'))
}

if (import.meta.main) updateGeneratedProject()

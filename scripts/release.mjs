#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import profiles from '../apps/desktop/platform-profiles.json' with { type: 'json' }
import { inspectAndroidProfile } from './lib/android-profile.mjs'
import {
  androidOutputFolders,
  auditAndroidBundle,
  expectedAndroidCertificate,
  expectedAndroidVersion,
  inspectAndroidApk,
  inspectAndroidBundle,
  verifyAndroidDistributionSigner,
} from './lib/android-bundles.mjs'
import {
  androidAbis,
  androidContents,
  dictionaryFiles,
  macArchitectures,
  macContents,
  packageResources,
  releaseArtifactName,
  releaseVersionOf,
  sameEntries,
} from './lib/release-content.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const desktop = path.join(root, 'apps/desktop')
const tauri = path.join(desktop, 'src-tauri')
const conf = JSON.parse(fs.readFileSync(path.join(tauri, 'tauri.conf.json'), 'utf8'))
const { productName: product, version, identifier } = conf
const host = { darwin: 'macos', win32: 'windows', linux: 'linux' }[process.platform]
const platforms = {
  macos: { dirs: ['macos'], extensions: ['.app'] },
  windows: { dirs: ['msi', 'nsis'], extensions: ['.msi', '.exe'] },
  linux: { dirs: ['deb', 'rpm', 'appimage'], extensions: ['.deb', '.rpm', '.appimage'] },
  android: { dirs: androidOutputFolders, extensions: ['.apk', '.aab'] },
}
const MiB = 1024 ** 2
const relative = (file) => path.relative(root, file)
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const readdir = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
const treeBytes = (file) => {
  if (!fs.existsSync(file)) return 0
  const stat = fs.lstatSync(file)
  return stat.isDirectory()
    ? readdir(file).reduce((total, name) => total + treeBytes(path.join(file, name)), 0)
    : stat.size
}

function run(cmd, args, cwd = root) {
  const result = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
    maxBuffer: 64 * MiB,
  })
  return {
    ok: result.status === 0 && !result.error,
    status: result.status,
    out: `${result.stdout ?? ''}${result.stderr ?? ''}${result.error?.message ?? ''}`,
  }
}

function requireOk(result, message) {
  if (!result.ok) throw new Error(`${message}\n${result.out}`)
  return result.out
}

function readCleanDistributionRevision() {
  const head = requireOk(run('git', ['rev-parse', '--verify', 'HEAD']), '无法确认分发构建提交')
  const status = requireOk(
    run('git', ['status', '--porcelain', '--untracked-files=all']),
    '无法确认分发构建工作树状态',
  )
  if (status.trim()) throw new Error('Android 分发构建要求工作树干净')
  return head.trim()
}

function planRelease() {
  const { values: flags } = parseArgs({
    options: {
      help: { type: 'boolean' },
      platform: { type: 'string' },
      'release-id': { type: 'string' },
      distribution: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      'android-package': { type: 'string' },
      'android-debug': { type: 'boolean' },
      'android-version-code': { type: 'string' },
      'previous-android-version-code': { type: 'string' },
      'expected-android-certificate-sha256': { type: 'string' },
      'android-target': { type: 'string' },
      'macos-target': { type: 'string' },
      dictionaries: { type: 'string', default: 'all' },
      'max-size-mib': { type: 'string' },
      'skip-build': { type: 'boolean' },
      'bundle-source': { type: 'string' },
      force: { type: 'boolean' },
    },
  })
  if (flags.help) {
    console.log(`用法：npm run release -- [选项]
  --platform macos|android|windows|linux
  --release-id rc.N|local.<构建标识>
  --distribution（仅 Android，需显式提供两代版本编号和预期签名证书指纹）
  --dry-run
  --macos-target aarch64-apple-darwin|x86_64-apple-darwin|universal-apple-darwin
  --android-package all|direct|play
  --android-debug（本地签名 APK，仅 direct）
  --android-version-code <编号> [--previous-android-version-code <编号>]
  --expected-android-certificate-sha256 <指纹>
  --android-target aarch64|armv7|i686|x86_64
  --dictionaries all|en|zh|none
  --max-size-mib <MiB>
  --skip-build [--bundle-source <已有产物目录>]
  --force`)
    return null
  }
  const rootVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
  if (version !== rootVersion) throw new Error('Tauri 应用版本与根 package.json 不一致')
  const releaseVersion = releaseVersionOf(version, flags['release-id'])
  const platform = flags.platform ?? host
  if (!Object.hasOwn(platforms, platform)) throw new Error(`不支持的平台 ${platform}`)
  const android = platform === 'android'
  const macos = platform === 'macos'
  if (flags.distribution && !android) throw new Error('--distribution 目前仅支持 Android')
  if (flags.distribution && flags['release-id']?.startsWith('local.')) {
    throw new Error('--distribution 使用正式或候选版本标识')
  }
  if (flags.distribution && flags['skip-build']) {
    throw new Error('--distribution 必须从当前提交构建')
  }
  if (!flags.distribution && flags['expected-android-certificate-sha256'] !== undefined) {
    throw new Error('--expected-android-certificate-sha256 需要 --distribution')
  }
  if (!android && Object.keys(flags).some((key) => key.includes('android'))) {
    throw new Error('Android 参数需要 --platform android')
  }
  if (flags['macos-target'] && !macos) throw new Error('--macos-target 需要 --platform macos')
  if (flags['bundle-source'] && !flags['skip-build']) {
    throw new Error('--bundle-source 需要 --skip-build')
  }
  const dictionaries = flags.dictionaries
  const expectedDictionaries = dictionaryFiles(dictionaries)
  if (!macos && !android && dictionaries !== 'all')
    throw new Error('词典选配仅支持 macOS 和 Android')
  const sizeLimit = flags['max-size-mib'] === undefined ? null : Number(flags['max-size-mib'])
  if (sizeLimit !== null && (!Number.isFinite(sizeLimit) || sizeLimit <= 0)) {
    throw new Error('--max-size-mib 必须为正数')
  }

  const profile = android ? 'android' : 'desktop'
  const script = android ? 'tauri:android:build' : 'tauri:build'
  const buildArgs = ['run', script]
  const bundle = {}
  const requested = []
  let architectures = null
  let versionCode = null
  let distribution = null
  let output = path.join(tauri, 'target/release/bundle')
  const variant = [platform]
  const source = flags['bundle-source'] ? path.resolve(flags['bundle-source']) : null
  if (dictionaries !== 'all')
    bundle.resources = packageResources(conf.bundle.resources, dictionaries)

  if (android) {
    const current = flags['android-version-code']
    const previous = flags['previous-android-version-code']
    if (flags.distribution && (current === undefined || previous === undefined)) {
      throw new Error(
        '--distribution 需要显式提供 --android-version-code 和 --previous-android-version-code',
      )
    }
    versionCode = expectedAndroidVersion(conf, current)
    const previousVersionCode =
      previous === undefined
        ? null
        : flags.distribution && previous === '0'
          ? 0
          : expectedAndroidVersion(conf, previous)
    if (previousVersionCode !== null && versionCode <= previousVersionCode) {
      throw new Error('Android versionCode 必须大于上一版本')
    }
    if (flags.distribution) {
      distribution = {
        previousVersionCode,
        certificateSha256: expectedAndroidCertificate(flags['expected-android-certificate-sha256']),
      }
    }
    const mode = flags['android-package'] ?? 'all'
    if (!['all', 'play', 'direct'].includes(mode))
      throw new Error('--android-package 支持 all、play、direct')
    if (
      flags['android-debug'] &&
      (mode !== 'direct' || !flags['release-id']?.startsWith('local.') || flags['skip-build'])
    ) {
      throw new Error('--android-debug 需要 local.<标识> 和新构建的 direct APK')
    }
    const target = flags['android-target'] ?? (mode === 'direct' ? 'aarch64' : null)
    if (target && !Object.hasOwn(androidAbis, target))
      throw new Error(`不支持的 Android 架构 ${target}`)
    if (mode === 'play' && target) throw new Error('Play 发布保留设备架构，请去掉 --android-target')
    architectures = target ? [androidAbis[target]] : Object.values(androidAbis)
    if (mode !== 'play') requested.push('.apk')
    if (mode !== 'direct') requested.push('.aab')
    buildArgs.push('--', '--ci', ...requested.map((ext) => `--${ext.slice(1)}`))
    if (flags['android-debug']) buildArgs.push('--debug')
    if (target) buildArgs.push('--target', target)
    bundle.android = { versionCode }
    output = path.join(tauri, 'gen/android/app/build/outputs')
    if (flags['android-debug']) output = path.join(output, 'apk/universal/debug')
    variant.push(String(versionCode), target ? `${mode}-${androidAbis[target]}` : mode)
  } else if (macos) {
    const explicit = flags['macos-target']
    const target =
      explicit ?? (process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin')
    if (!Object.hasOwn(macArchitectures, target)) throw new Error(`不支持的 macOS target ${target}`)
    architectures = macArchitectures[target]
    buildArgs.push('--', '--bundles', 'app')
    if (explicit) {
      buildArgs.push('--target', target)
      output = path.join(tauri, 'target', target, 'release/bundle')
    }
    requested.push('.app')
    variant.push(architectures.length === 2 ? 'universal' : architectures[0])
  }
  if (macos || android) variant.push(`dicts-${dictionaries}`)
  if (Object.keys(bundle).length) buildArgs.push('--config', JSON.stringify({ bundle }))
  return {
    platform,
    android,
    macos,
    profile,
    releaseVersion,
    distribution,
    dryRun: Boolean(flags['dry-run']),
    architectures,
    dictionaries,
    expectedDictionaries,
    versionCode,
    buildArgs,
    requested,
    output: source ?? output,
    outputRoot: Boolean(flags['android-debug']),
    source,
    sizeLimit,
    skipBuild: Boolean(flags['skip-build']),
    force: Boolean(flags.force),
    releaseDir: path.join(root, 'releases', releaseVersion, ...variant),
  }
}

function collect(plan, startedAt) {
  const spec = platforms[plan.platform]
  const dirs =
    plan.source || plan.outputRoot
      ? [plan.output]
      : spec.dirs.map((dir) => path.join(plan.output, dir))
  const files = dirs.flatMap((dir) => readdir(dir).map((name) => path.join(dir, name)))
  const artifacts = files.filter((file) => {
    const ext = path.extname(file).toLowerCase()
    if (!spec.extensions.includes(ext)) return false
    if (plan.requested.length && !plan.requested.includes(ext)) return false
    const dated = ext === '.app' ? macExecutable(file) : file
    return plan.skipBuild || fs.statSync(dated).mtimeMs >= startedAt - 2000
  })
  for (const ext of plan.requested) {
    if (artifacts.filter((file) => path.extname(file).toLowerCase() === ext).length !== 1) {
      throw new Error(`需要恰好一个 ${ext}，请检查构建日志或 --bundle-source`)
    }
  }
  if (!artifacts.length) throw new Error('构建未产出安装包')
  return artifacts
}

function macExecutable(app) {
  const plist = path.join(app, 'Contents/Info.plist')
  const name = requireOk(
    run('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleExecutable', plist]),
    '无法读取 macOS 应用入口',
  ).trim()
  return path.join(app, 'Contents/MacOS', name)
}

function verifyMacApp(file, plan) {
  requireOk(run('codesign', ['--verify', '--deep', '--strict', file]), 'macOS 签名完整性校验失败')
  const executable = macExecutable(file)
  const architectures = requireOk(run('lipo', ['-archs', executable]), '无法读取 Mac 架构')
    .trim()
    .split(/\s+/)
  if (!sameEntries(architectures, plan.architectures))
    throw new Error(`Mac 架构不符：${architectures}`)
  const contents = macContents(file, executable, treeBytes, readdir)
  if (!sameEntries(contents.dictionaries, plan.expectedDictionaries))
    throw new Error('Mac 离线词典与打包选项不符')
  const signing = requireOk(run('codesign', ['-dv', '--verbose=2', file]), '无法读取 Mac 签名')
  const plist = path.join(file, 'Contents/Info.plist')
  for (const [key, value] of [
    ['CFBundleIdentifier', identifier],
    ['CFBundleShortVersionString', version],
  ]) {
    if (
      requireOk(
        run('/usr/libexec/PlistBuddy', ['-c', `Print ${key}`, plist]),
        `无法读取 ${key}`,
      ).trim() !== value
    ) {
      throw new Error(`Mac 的 ${key} 与项目配置不符`)
    }
  }
  return {
    architectures,
    ...contents,
    signature: /Signature=adhoc/.test(signing)
      ? 'adhoc'
      : (signing.match(/Authority=(.+)/)?.[1] ?? 'signed'),
    signatureVerified: true,
    sha256Of: path.relative(file, executable),
    sha256: sha256(executable),
  }
}

function withMountedImage(image, mount, options, action) {
  requireOk(
    run('hdiutil', ['attach', '-nobrowse', '-mountpoint', mount, ...options, image]),
    '挂载 DMG 失败',
  )
  try {
    action()
  } finally {
    requireOk(run('hdiutil', ['detach', mount]), '卸载 DMG 失败')
  }
}

function createMacImage(app, dmg, stage) {
  const contents = path.join(app, 'Contents')
  const iconFile = requireOk(
    run('/usr/libexec/PlistBuddy', [
      '-c',
      'Print CFBundleIconFile',
      path.join(contents, 'Info.plist'),
    ]),
    '无法读取 macOS 应用图标',
  ).trim()
  const icon = path.join(contents, 'Resources', iconFile)
  const work = fs.mkdtempSync(path.join(stage, '.dmg-work-'))
  const source = path.join(work, 'source')
  const mount = path.join(work, 'mount')
  const writable = path.join(work, 'writable.dmg')
  const volumeIcon = '.VolumeIcon.icns'

  fs.mkdirSync(source)
  fs.mkdirSync(mount)
  fs.cpSync(app, path.join(source, path.basename(app)), { recursive: true, verbatimSymlinks: true })
  fs.symlinkSync('/Applications', path.join(source, 'Applications'))
  fs.copyFileSync(icon, path.join(source, volumeIcon))
  requireOk(
    run('hdiutil', [
      'create',
      '-srcfolder',
      source,
      '-volname',
      product,
      '-format',
      'UDRW',
      writable,
    ]),
    '创建 DMG 失败',
  )
  // Finder 的自定义卷图标标志需要写到映像的卷根目录。
  withMountedImage(writable, mount, [], () => {
    requireOk(run('SetFile', ['-a', 'C', mount]), '设置 DMG 卷图标失败')
  })
  requireOk(run('hdiutil', ['convert', writable, '-format', 'UDZO', '-o', dmg]), '压缩 DMG 失败')
  requireOk(run('hdiutil', ['verify', dmg]), 'DMG 映像校验失败')
  withMountedImage(dmg, mount, ['-readonly', '-noverify'], () => {
    const custom = requireOk(run('GetFileInfo', ['-aC', mount]), '无法检查 DMG 卷图标').trim()
    if (custom !== '1' || sha256(path.join(mount, volumeIcon)) !== sha256(icon)) {
      throw new Error('DMG 卷图标校验失败')
    }
  })

  // 给 Finder 中的 DMG 文件本身设置图标，卷图标则保存在映像数据中。
  const setFileIcon = `
    ObjC.import('AppKit')
    function run(argv) {
      const icon = $.NSImage.alloc.initWithContentsOfFile(argv[0])
      if (!$.NSWorkspace.sharedWorkspace.setIconForFileOptions(icon, argv[1], 0)) {
        throw new Error('NSWorkspace.setIcon failed')
      }
    }
  `
  requireOk(
    run('osascript', ['-l', 'JavaScript', '-e', setFileIcon, icon, dmg]),
    '设置 DMG 文件图标失败',
  )
  fs.rmSync(work, { recursive: true, force: true })
}

function androidTool(name) {
  const tools =
    process.env.GLOSSA_ANDROID_BUILD_TOOLS ??
    path.join(process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? '', 'build-tools')
  const versions = readdir(tools)
    .filter((entry) => /^\d+\.\d+\.\d+$/.test(entry))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
  for (const dir of [tools, ...versions.map((v) => path.join(tools, v))]) {
    const file = path.join(
      dir,
      process.platform === 'win32' ? `${name}.${name === 'apksigner' ? 'bat' : 'exe'}` : name,
    )
    if (fs.existsSync(file)) return path.resolve(file)
  }
  return name
}

async function verifyAndroid(file, plan) {
  const listing = requireOk(run('unzip', ['-Z', '-l', file]), '无法读取 Android 安装包内容')
  const contents = androidContents(listing)
  if (!sameEntries(contents.architectures, plan.architectures))
    throw new Error(`Android 架构不符：${contents.architectures}`)
  if (!sameEntries(contents.dictionaries, plan.expectedDictionaries))
    throw new Error('Android 离线词典与打包选项不符')
  const profile = await inspectAndroidProfile(file)
  if (!profile.verified || profile.forbiddenEntries.length || profile.forbiddenNative.length) {
    throw new Error(`Android 构建配置校验失败：${JSON.stringify(profile)}`)
  }
  const bundle = file.endsWith('.aab')
  const android = bundle
    ? inspectAndroidBundle(run, file)
    : { metadata: inspectAndroidApk(run, file) }
  const meta = android.metadata
  if (
    meta?.applicationId !== identifier ||
    meta.versionCode !== plan.versionCode ||
    meta.versionName !== version ||
    meta.minSdkVersion !== conf.bundle.android.minSdkVersion
  )
    throw new Error(`Android 包名、版本或 minSdk 与配置不符：${JSON.stringify(meta)}`)
  if (bundle) {
    if (!android.valid || android.signature !== 'verified')
      throw new Error('AAB 未通过 bundletool 或签名校验')
    Object.assign(android, auditAndroidBundle(run, file))
    if (android.certificateSha256?.length !== 64 || android.pageAlignment !== '16 KiB') {
      throw new Error('AAB 缺少签名证书指纹或 16 KB 分包对齐配置')
    }
  } else {
    android.signature = 'verified'
    const cert = requireOk(
      run(androidTool('apksigner'), ['verify', '--print-certs', file]),
      'APK 签名校验失败',
    )
    android.certificateSha256 = cert.match(/certificate SHA-256 digest: ([0-9a-f]+)/i)?.[1]
    if (android.certificateSha256?.length !== 64) throw new Error('APK 签名缺少证书 SHA-256')
    requireOk(run(androidTool('zipalign'), ['-c', '-P', '16', '4', file]), 'APK 16 KB 对齐校验失败')
    android.zipAlignment = '16 KiB'
  }
  if (plan.distribution) {
    verifyAndroidDistributionSigner(android.certificateSha256, plan.distribution.certificateSha256)
  }
  return { ...contents, android, androidProfile: profile }
}

async function packageRelease(plan, stage, sourceRevision) {
  if (!plan.skipBuild) {
    const missing = plan.expectedDictionaries.filter((name) => {
      const info = fs.statSync(path.join(tauri, 'resources', 'dicts', name), {
        throwIfNoEntry: false,
      })
      return !info?.isFile() || !info.size
    })
    if (missing.length) {
      throw new Error(
        `缺少内置词典 ${missing.join('、')}。从已校验的源数据运行 npm run dicts:build 后重试。`,
      )
    }
  }
  if (plan.outputRoot) fs.rmSync(path.join(plan.output, 'app-universal-debug.apk'), { force: true })
  const startedAt = Date.now()
  const log = path.join(stage, 'build.log')
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const npmScript = process.env.npm_execpath
  const result = plan.skipBuild
    ? { ok: true, status: 0, out: '复用已有构建产物\n' }
    : npmScript
      ? run(process.execPath, [npmScript, ...plan.buildArgs], desktop)
      : run(npm, plan.buildArgs, desktop)
  fs.writeFileSync(log, result.out)
  if (!result.ok) throw new Error(`构建失败（exit ${result.status}）。详见 ${relative(log)}`)
  const artifacts = []
  for (const file of collect(plan, startedAt)) {
    const ext = path.extname(file).toLowerCase()
    const name = releaseArtifactName(plan, ext) ?? path.basename(file)
    const dest = path.join(stage, name)
    fs.cpSync(file, dest, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true })
    const metadata = plan.android
      ? await verifyAndroid(dest, plan)
      : plan.macos
        ? verifyMacApp(dest, plan)
        : {}
    artifacts.push({
      name,
      kind: ext === '.app' ? 'directory' : 'file',
      bytes: treeBytes(dest),
      sha256: metadata.sha256 ?? sha256(dest),
      ...metadata,
    })
    if (plan.macos) {
      const dmgName = releaseArtifactName(plan, '.dmg')
      const dmg = path.join(stage, dmgName)
      createMacImage(dest, dmg, stage)
      artifacts.push({ name: dmgName, kind: 'file', bytes: treeBytes(dmg), sha256: sha256(dmg) })
    }
  }

  const downloads = artifacts.filter(({ kind }) => kind === 'file')
  if (plan.android && new Set(downloads.map((item) => item.android.certificateSha256)).size !== 1) {
    throw new Error('APK 与 AAB 的签名证书不一致')
  }
  if (plan.sizeLimit !== null) {
    const excess = downloads.find(({ bytes }) => bytes > plan.sizeLimit * MiB)
    if (excess)
      throw new Error(
        `${excess.name} 为 ${(excess.bytes / MiB).toFixed(1)} MiB，超过 ${plan.sizeLimit} MiB`,
      )
  }
  if (sourceRevision && readCleanDistributionRevision() !== sourceRevision) {
    throw new Error('Android 分发构建期间提交已变更，请重试')
  }
  const gitHead = sourceRevision ?? (run('git', ['rev-parse', 'HEAD']).out.trim() || null)
  const gitDirty = sourceRevision ? null : run('git', ['status', '--porcelain'])
  const manifest = {
    product,
    version,
    releaseVersion: plan.releaseVersion,
    platform: plan.platform,
    versionCode: plan.versionCode,
    outcome: 'ok',
    builtAt: new Date().toISOString(),
    commit: plan.skipBuild ? null : gitHead,
    commitDirty: sourceRevision
      ? false
      : plan.skipBuild || !gitDirty.ok
        ? null
        : !!gitDirty.out.trim(),
    buildCommand: plan.skipBuild ? null : ['npm', ...plan.buildArgs],
    skippedBuild: plan.skipBuild,
    profile: plan.profile,
    features: plan.skipBuild ? null : profiles[plan.profile].cargoFeatures.join(','),
    architectures: plan.architectures,
    dictionaries: plan.dictionaries,
    maxSizeMiB: plan.sizeLimit,
    artifacts,
    sourceBundleDir: relative(plan.output),
    ...(plan.distribution && {
      distribution: {
        ...plan.distribution,
        sourceRevisionVerified: true,
        certificateVerified: true,
      },
    }),
  }
  fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  fs.writeFileSync(
    path.join(stage, 'SHA256SUMS'),
    downloads.map(({ sha256, name }) => `${sha256}  ${name}\n`).join(''),
  )
  return artifacts
}

async function main() {
  const plan = planRelease()
  if (!plan) return
  const sourceRevision = plan.distribution ? readCleanDistributionRevision() : null
  if (plan.dryRun) {
    const extensions = plan.macos ? ['.dmg'] : plan.requested
    console.log(
      JSON.stringify(
        {
          version,
          releaseVersion: plan.releaseVersion,
          platform: plan.platform,
          versionCode: plan.versionCode,
          directory: relative(plan.releaseDir),
          downloads: extensions.map((ext) => releaseArtifactName(plan, ext)).filter(Boolean),
          buildCommand: plan.skipBuild ? null : ['npm', ...plan.buildArgs],
          ...(plan.distribution && { distribution: { ...plan.distribution, sourceRevision } }),
        },
        null,
        2,
      ),
    )
    return
  }
  const releases = path.join(root, 'releases')
  fs.mkdirSync(releases, { recursive: true })
  const lock = path.join(releases, '.packaging.lock')
  try {
    fs.writeFileSync(lock, `${process.pid}\n`, { flag: 'wx' })
  } catch (error) {
    if (error.code === 'EEXIST')
      throw new Error(`已有打包锁 ${relative(lock)}，请核对其中记录的进程`)
    throw error
  }
  let stage
  try {
    const exists = fs.existsSync(plan.releaseDir)
    if (exists && !plan.force)
      throw new Error(`${relative(plan.releaseDir)} 已有产物，使用 --force 替换`)
    const parent = path.dirname(plan.releaseDir)
    fs.mkdirSync(parent, { recursive: true })
    stage = fs.mkdtempSync(path.join(parent, '.packaging-'))
    console.log(`release: ${plan.platform} → ${relative(stage)}`)
    const artifacts = await packageRelease(plan, stage, sourceRevision)
    const backup = exists ? `${stage}.previous` : null
    if (backup) fs.renameSync(plan.releaseDir, backup)
    try {
      fs.renameSync(stage, plan.releaseDir)
    } catch (error) {
      if (backup) fs.renameSync(backup, plan.releaseDir)
      throw error
    }
    stage = null
    if (backup) {
      const previous = path.join(parent, `.previous-${path.basename(plan.releaseDir)}`)
      try {
        fs.rmSync(previous, { recursive: true, force: true })
        fs.renameSync(backup, previous)
        console.log(`  上一份产物：${relative(previous)}`)
      } catch {
        console.log(`  上一份产物：${relative(backup)}`)
      }
    }
    console.log(`release: ${relative(plan.releaseDir)}`)
    for (const item of artifacts) {
      console.log(`  ${item.name}  ${(item.bytes / MiB).toFixed(1)} MiB`)
    }
  } catch (error) {
    if (stage) {
      for (const entry of readdir(stage)) {
        if (entry !== 'build.log')
          fs.rmSync(path.join(stage, entry), { recursive: true, force: true })
      }
      fs.writeFileSync(
        path.join(stage, 'failure.json'),
        JSON.stringify(
          { platform: plan.platform, outcome: 'failed', message: error.message },
          null,
          2,
        ) + '\n',
      )
      console.error(`release: 构建记录保留在 ${relative(stage)}`)
    }
    throw error
  } finally {
    fs.unlinkSync(lock)
  }
}

await main().catch((error) => {
  console.error(`release: ${error.message}`)
  process.exitCode = 1
})

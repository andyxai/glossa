#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { expectedAndroidVersion } from './lib/android-bundles.mjs'
import { appVersionPattern, releaseVersionOf } from './lib/release-content.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const releases = path.join(root, 'releases')
const host = { darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform]
const androidSupported = host === 'macos' || host === 'linux'
const env = { ...process.env }
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))
const directories = (directory) =>
  fs.existsSync(directory)
    ? fs
        .readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map(({ name }) => name)
    : []

function run(args, quiet = false) {
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    env,
    stdio: quiet ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  })
  if (result.error) throw result.error
  if (result.status !== 0)
    throw new Error(`${args[0]} 执行失败（${result.signal ?? result.status}）`)
}

function prepareToolchain(platforms) {
  const rust = spawnSync('rustup', ['which', 'cargo'], { encoding: 'utf8', env })
  if (rust.status === 0)
    env.PATH = `${path.dirname(rust.stdout.trim())}${path.delimiter}${env.PATH}`
  if (spawnSync('cargo', ['--version'], { env }).status !== 0)
    throw new Error('请先安装 Rust 工具链')
  if (!platforms.includes('android')) return

  const sdk =
    env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT ?? path.join(os.homedir(), 'Library/Android/sdk')
  env.ANDROID_HOME = sdk
  env.NDK_HOME ??= path.join(sdk, 'ndk/29.0.14206865')
  if (!fs.existsSync(path.join(env.NDK_HOME, 'source.properties')))
    throw new Error(`找不到 Android NDK。请设置 NDK_HOME，或安装 ${env.NDK_HOME}`)
  if (!env.JAVA_HOME && host === 'macos') {
    const java = spawnSync('/usr/libexec/java_home', ['-v', '17'], { encoding: 'utf8' })
    const brew = process.arch === 'arm64' ? '/opt/homebrew' : '/usr/local'
    env.JAVA_HOME =
      java.status === 0
        ? java.stdout.trim()
        : path.join(brew, 'opt/openjdk@17/libexec/openjdk.jdk/Contents/Home')
  }
  if (env.JAVA_HOME) env.PATH = `${path.join(env.JAVA_HOME, 'bin')}${path.delimiter}${env.PATH}`
  if (spawnSync('java', ['-version'], { env }).status !== 0)
    throw new Error('请安装 Android 构建所需的 JDK 17')
  env.CARGO_PROFILE_DEV_DEBUG ??= '0'
  env.CARGO_PROFILE_DEV_STRIP ??= 'symbols'
}

function planBuild(version, current, flags) {
  if (!host) throw new Error(`不支持的构建主机 ${process.platform}`)
  const platforms = (flags.platforms ?? (androidSupported ? `${host},android` : host)).split(',')
  if (
    new Set(platforms).size !== platforms.length ||
    platforms.some((platform) => platform !== host && !(platform === 'android' && androidSupported))
  )
    throw new Error(
      `${host} 主机支持 ${host}${androidSupported ? '、android' : ''}。跨主机请运行 GitHub Actions 多平台构建。`,
    )
  if (!platforms.includes('android') && flags['android-version-code'] !== undefined)
    throw new Error('--android-version-code 需要选择 Android')

  const releaseId = flags['release-id'] ?? 'local.build'
  const releaseVersion = releaseVersionOf(version, releaseId)
  let versionCode = null
  if (platforms.includes('android')) {
    if (!env.GLOSSA_ANDROID_SIGNING_PROPERTIES && !releaseId.startsWith('local.'))
      throw new Error('Android 未配置分发签名，请使用 local.<标识> 构建测试 APK')
    const config = readJson('apps/desktop/src-tauri/tauri.conf.json')
    const previous = Math.max(
      0,
      ...directories(releases).flatMap((name) =>
        directories(path.join(releases, name, 'android'))
          .filter((code) => /^[1-9]\d*$/.test(code))
          .map(Number),
      ),
    )
    const minimum = expectedAndroidVersion({ ...config, version })
    versionCode = expectedAndroidVersion(
      config,
      flags['android-version-code'] ?? Math.max(minimum, previous + 1),
    )
    if (versionCode <= previous)
      throw new Error(`Android versionCode 必须高于本机归档的 ${previous}`)
  }
  const jobs = platforms.map((platform) => ({
    platform,
    args: [
      'scripts/release.mjs',
      '--platform',
      platform,
      '--release-id',
      releaseId,
      ...(platform === 'android'
        ? [
            '--android-package',
            'direct',
            '--android-version-code',
            String(versionCode),
            ...(env.GLOSSA_ANDROID_SIGNING_PROPERTIES ? [] : ['--android-debug']),
          ]
        : []),
    ],
  }))
  return { current, version, releaseVersion, versionCode, jobs }
}

function main() {
  const { values: flags, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      platforms: { type: 'string' },
      'release-id': { type: 'string' },
      'android-version-code': { type: 'string' },
    },
  })
  const usage =
    'npm run release:all -- [X.Y.Z|patch] [--platforms macos,android] [--release-id local.标识] [--android-version-code N] [--dry-run]'
  if (flags.help) return console.log(usage)
  if (positionals.length > 1) throw new Error(usage)
  const { version: current } = readJson('package.json')
  if (!appVersionPattern.test(current)) throw new Error('当前应用版本必须为 X.Y.Z')
  const [requested = 'patch'] = positionals
  const [major, minor, patch] = current.split('.')
  const version = requested === 'patch' ? `${major}.${minor}.${BigInt(patch) + 1n}` : requested
  const plan = planBuild(version, current, flags)
  const versionArgs = ['scripts/set-version.mjs', version]
  if (current !== version) run([...versionArgs, '--dry-run'], true)
  if (flags['dry-run']) return console.log(JSON.stringify(plan, null, 2))

  fs.mkdirSync(releases, { recursive: true })
  const lock = path.join(releases, '.build-matrix.lock')
  fs.writeFileSync(lock, `${process.pid}\n`, { flag: 'wx' })
  try {
    if (readJson('package.json').version !== current) throw new Error('应用版本已变化，请重新运行')
    prepareToolchain(plan.jobs.map(({ platform }) => platform))
    run(['scripts/dicts/fetch.mjs'])
    run(['scripts/dicts/build.mjs'])
    run(['scripts/dicts/check.mjs'])
    if (current !== version) run(versionArgs)
    const failed = []
    for (const { platform, args } of plan.jobs) {
      if (readJson('package.json').version !== version) throw new Error('打包期间应用版本已变化')
      try {
        if (
          platform === 'android' &&
          !fs.existsSync(path.join(root, 'apps/desktop/src-tauri/gen/android/gradlew'))
        ) {
          run([env.npm_execpath, 'run', 'tauri:android:init', '-w', '@glossa/desktop'])
        }
        run(args)
      } catch (error) {
        failed.push(platform)
        console.error(`${platform}：${error.message}`)
      }
    }
    if (failed.length)
      throw new Error(
        `部分平台构建失败。使用版本 ${version} 和 --platforms ${failed.join(',')} 重试。`,
      )
    console.log(`安装包已归档到 ${path.join(releases, plan.releaseVersion)}`)
  } finally {
    fs.unlinkSync(lock)
  }
}

try {
  main()
} catch (error) {
  console.error(`release:all: ${error.message}`)
  process.exitCode = 1
}

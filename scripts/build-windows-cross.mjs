#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import profiles from '../apps/desktop/platform-profiles.json' with { type: 'json' }
import { dictionaryFiles, packageResources, sameEntries } from './lib/release-content.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const desktop = path.join(root, 'apps/desktop')
const tauriRoot = path.join(desktop, 'src-tauri')
const workspace = '@glossa/desktop'
const target = 'x86_64-pc-windows-gnullvm'
const onnxVersion = '1.31.0'

const onnxFiles = [
  [
    'runtimes/win-x64/native/onnxruntime.dll',
    'onnxruntime.dll',
    '0c42dc4e278f0968fdf9ebf1b1e54a74c657a9942e70803e453c91993451cf4c',
  ],
  [
    'runtimes/win-x64/native/onnxruntime.lib',
    null,
    '8022d994b1abb84d4b8b25e37937dfa921ef1e2a2ebba66f5a9af1f8433fa05c',
  ],
  [
    'runtimes/win-x64/native/onnxruntime_providers_shared.dll',
    'onnxruntime_providers_shared.dll',
    'e45d471ea2a842b268c51291b96d53568b0dae10807f43d1fb7dc0eb84e83723',
  ],
  [
    'LICENSE',
    'resources/licenses/ONNX-Runtime-LICENSE.txt',
    'c250d6278f0b47a6439fb7592b08b58a55eb9f535aa49a1db63211c3f982b674',
  ],
  [
    'ThirdPartyNotices.txt',
    'resources/licenses/ONNX-Runtime-ThirdPartyNotices.txt',
    'c53a76501ef60db6f865f20599f220761201ac4057683acefdab37d861b86622',
  ],
]

const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const json = (file) => JSON.parse(readFileSync(file, 'utf8'))

function run(command, args, { env = process.env, capture = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    env,
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} ${args[0]} 失败（${result.signal ?? result.status}）`)
  }
  return result.stdout
}

function findTool(name) {
  const executable = run('which', [name], { capture: true }).toString().trim()
  return realpathSync(executable)
}

function verifyX64PE(file, data) {
  const offset = data.length >= 64 ? data.readUInt32LE(0x3c) : 0
  if (
    data[0] !== 0x4d ||
    data[1] !== 0x5a ||
    offset < 64 ||
    offset + 6 > data.length ||
    data.readUInt32LE(offset) !== 0x4550 ||
    data.readUInt16LE(offset + 4) !== 0x8664
  ) {
    throw new Error(`${file} 不是有效的 x64 PE 文件`)
  }
}

function verifyPayload(payload, expected) {
  return Array.from(expected, ([relative, source]) => {
    const data = readFileSync(path.join(payload, relative))
    if (data.length === 0 || !data.equals(readFileSync(source))) {
      throw new Error(`安装包中的 ${relative} 与构建输入不一致`)
    }
    if (/\.(exe|dll)$/i.test(relative)) verifyX64PE(relative, data)
    return { path: relative, bytes: data.length, sha256: sha256(data) }
  })
}

function build(
  {
    'llvm-mingw': llvmPath,
    'llvm-windres': windresPath,
    'onnx-runtime': onnxPath,
    output,
    dictionaries,
  },
  scratch,
) {
  const expectedDictionaries = dictionaryFiles(dictionaries)
  const llvm = path.resolve(llvmPath)
  const onnxPackage = path.resolve(onnxPath)
  const dest = path.resolve(output)
  if (existsSync(dest)) throw new Error(`输出目录已经存在：${dest}`)
  const nsis = findTool('makensis')
  const sevenZip = findTool('7zz')
  const nsisDir = process.env.NSISDIR || path.resolve(path.dirname(nsis), '../share/nsis')
  accessSync(path.join(nsisDir, 'Stubs'), constants.R_OK)
  const rustc = run('rustup', ['which', 'rustc'], { capture: true }).toString().trim()
  const rustBin = path.dirname(rustc)
  const llvmBin = path.join(llvm, 'bin')
  const compiler = path.join(llvmBin, 'x86_64-w64-mingw32-clang')
  accessSync(compiler, constants.X_OK)

  const wrapperDir = path.join(scratch, 'bin')
  const linkerDir = path.join(scratch, 'onnx-link')
  const stage = path.join(scratch, 'bundle-resources')
  const cargoTarget = path.join(scratch, 'target')
  for (const dir of [wrapperDir, linkerDir, stage]) mkdirSync(dir)
  // Tauri may set NSISDIR itself. Restore the stub path next to the selected compiler.
  writeFileSync(
    path.join(wrapperDir, 'makensis'),
    '#!/bin/sh\nexport NSISDIR="$GLOSSA_CROSS_NSIS_DIR"\nexec "$GLOSSA_CROSS_NSIS" "$@"\n',
    { mode: 0o755 },
  )
  const windres = windresPath && path.resolve(windresPath)
  if (windres) {
    accessSync(windres, constants.X_OK)
    writeFileSync(
      path.join(wrapperDir, 'x86_64-w64-mingw32-windres'),
      '#!/bin/sh\nexec "$GLOSSA_CROSS_WINDRES" --target=pe-x86-64 --preprocessor="$CC_x86_64_pc_windows_gnullvm" --preprocessor-arg=-E --preprocessor-arg=-xc "$@"\n',
      { mode: 0o755 },
    )
  }
  const env = {
    ...process.env,
    PATH: [wrapperDir, llvmBin, rustBin, process.env.PATH].join(path.delimiter),
    RUSTC: rustc,
    CARGO_TARGET_DIR: cargoTarget,
    CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_LINKER: compiler,
    CC_x86_64_pc_windows_gnullvm: compiler,
    CXX_x86_64_pc_windows_gnullvm: `${compiler}++`,
    AR_x86_64_pc_windows_gnullvm: path.join(llvmBin, 'llvm-ar'),
    GLOSSA_CROSS_NSIS: nsis,
    GLOSSA_CROSS_NSIS_DIR: nsisDir,
    ...(windres ? { GLOSSA_CROSS_WINDRES: windres } : {}),
    ORT_LIB_PATH: linkerDir,
    ORT_PREFER_DYNAMIC_LINK: '1',
  }
  const expected = new Map()
  for (const [entry, relative, digest] of onnxFiles) {
    const data = run('unzip', ['-p', onnxPackage, entry], { capture: true })
    if (sha256(data) !== digest) throw new Error(`ONNX Runtime ${onnxVersion} 校验失败：${entry}`)
    if (relative) {
      const source = path.join(stage, path.basename(relative))
      writeFileSync(source, data)
      expected.set(relative, source)
    } else {
      writeFileSync(path.join(linkerDir, 'libonnxruntime.dll.a'), data)
    }
  }

  const { version, productName, identifier } = json(path.join(tauriRoot, 'tauri.conf.json'))
  const features = profiles.desktop.cargoFeatures.join(',')

  // Keep the real runtime DLLs away from Cargo's link directory and resource-copy step.
  run(
    'npm',
    [
      'run',
      'tauri:build',
      '-w',
      workspace,
      '--',
      '--target',
      target,
      '--no-bundle',
      '--ci',
      '--',
      '--locked',
    ],
    { env },
  )
  const release = path.join(cargoTarget, target, 'release')
  const buildDirs = path.join(release, 'build')
  const loaders = readdirSync(buildDirs, { recursive: true })
    .map((entry) => entry.split(path.sep).join('/'))
    .filter(
      (entry) =>
        /^webview2-com-sys[/-]/.test(entry) && entry.endsWith('/out/x64/WebView2Loader.dll'),
    )
    .map((entry) => path.join(buildDirs, entry))
  if (loaders.length !== 1) throw new Error('无法定位本次构建的 x64 WebView2Loader.dll')
  expected.set('WebView2Loader.dll', loaders[0])
  expected.set('libunwind.dll', path.join(llvm, 'x86_64-w64-mingw32/bin/libunwind.dll'))
  expected.set('resources/licenses/LLVM-Runtime-LICENSE.txt', path.join(llvm, 'LICENSE.TXT'))

  const resources = packageResources(
    json(path.join(tauriRoot, 'tauri.conf.json')).bundle.resources,
    dictionaries,
  )
  const resourceMap = Object.fromEntries(
    resources.map((pattern) => [
      pattern,
      pattern.endsWith('/*') ? `${path.dirname(pattern)}/` : pattern,
    ]),
  )
  for (const [relative, source] of expected) resourceMap[source] = relative
  const config = path.join(scratch, 'bundle.json')
  writeFileSync(config, JSON.stringify({ bundle: { resources: resourceMap } }))
  run(
    'npm',
    [
      'run',
      'tauri',
      '-w',
      workspace,
      '--',
      'bundle',
      '--target',
      target,
      '--features',
      features,
      '--bundles',
      'nsis',
      '--no-sign',
      '--no-binary-patching',
      '--ci',
      '--config',
      config,
    ],
    { env },
  )

  const installerName = `${productName}_${version}_x64-setup.exe`
  const installer = path.join(release, 'bundle/nsis', installerName)
  const listing = run(sevenZip, ['t', installer], { capture: true }).toString()
  if (!/Type = Nsis/i.test(listing)) throw new Error('输出文件不是可解包的 NSIS 安装包')
  const payload = path.join(scratch, 'payload')
  run(sevenZip, ['x', '-y', `-o${payload}`, installer], { capture: true })

  expected.set('glossa.exe', path.join(release, 'glossa.exe'))
  const dictionaryDir = path.join(payload, 'resources/dicts')
  const bundledDictionaries = existsSync(dictionaryDir)
    ? readdirSync(dictionaryDir).filter((file) => file.endsWith('.sqlite3'))
    : []
  if (!sameEntries(bundledDictionaries, expectedDictionaries)) {
    throw new Error('Windows 离线词典与打包选项不符')
  }
  for (const dictionary of expectedDictionaries) {
    const relative = `resources/dicts/${dictionary}`
    expected.set(relative, path.join(tauriRoot, relative))
  }
  const files = verifyPayload(payload, expected)
  const digest = sha256(readFileSync(installer))
  const manifest = {
    identifier,
    version,
    target,
    dictionaries,
    features: features.split(','),
    onnxVersion,
    installer: { name: installerName, sha256: digest },
    files,
  }

  mkdirSync(path.dirname(dest), { recursive: true })
  const stagedOutput = mkdtempSync(path.join(path.dirname(dest), '.glossa-windows-'))
  try {
    copyFileSync(installer, path.join(stagedOutput, installerName))
    writeFileSync(
      path.join(stagedOutput, 'manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n',
    )
    writeFileSync(path.join(stagedOutput, 'nsis-verify.txt'), listing)
    writeFileSync(path.join(stagedOutput, 'SHA256SUMS'), `${digest}  ${installerName}\n`)
    renameSync(stagedOutput, dest)
  } finally {
    rmSync(stagedOutput, { recursive: true, force: true })
  }
  console.log(`Windows x64 测试包及校验记录已生成：${dest}`)
}

const usage =
  '用法：node scripts/build-windows-cross.mjs --llvm-mingw <工具链目录> --onnx-runtime <官方 nupkg 文件> --output <新目录> [--dictionaries all|en|zh|none] [--llvm-windres <可执行文件>]'
const { values } = parseArgs({
  options: {
    'llvm-mingw': { type: 'string' },
    'llvm-windres': { type: 'string' },
    'onnx-runtime': { type: 'string' },
    output: { type: 'string' },
    dictionaries: { type: 'string', default: 'all' },
    help: { type: 'boolean' },
  },
})
if (values.help) {
  console.log(usage)
} else if (!values['llvm-mingw'] || !values['onnx-runtime'] || !values.output) {
  console.error(usage)
  process.exitCode = 1
} else {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'glossa-windows-cross-'))
  try {
    build(values, scratch)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

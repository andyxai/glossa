import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { appVersionPattern } from './lib/release-content.mjs'

const root = path.resolve(import.meta.dirname, '..')
const dependencyFields = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
]

function planVersion(version) {
  const originals = new Map()
  const pending = new Map()
  const read = (file) => {
    if (!originals.has(file)) originals.set(file, fs.readFileSync(path.join(root, file), 'utf8'))
    return originals.get(file)
  }
  const readJson = (file) => JSON.parse(read(file))
  const write = (file, after) => {
    const before = originals.has(file) || fs.existsSync(path.join(root, file)) ? read(file) : null
    if (before !== after) pending.set(file, { before, after })
  }
  const writeJson = (file, value) => write(file, JSON.stringify(value, null, 2) + '\n')
  const rootPackage = readJson('package.json')
  const current = rootPackage.version
  if (!appVersionPattern.test(current)) throw new Error('当前应用版本必须是 X.Y.Z')
  const previousParts = current.split('.').map(BigInt)
  const nextParts = version.split('.').map(BigInt)
  const changedPart = nextParts.findIndex((part, i) => part !== previousParts[i])
  if (changedPart < 0 || nextParts[changedPart] < previousParts[changedPart])
    throw new Error(`新版本必须大于当前版本 ${current}`)

  const directories = rootPackage.workspaces.flatMap((pattern) => {
    const parent = pattern.replace(/\/\*$/, '')
    return fs
      .readdirSync(path.join(root, parent), { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() && fs.existsSync(path.join(root, parent, entry.name, 'package.json')),
      )
      .map((entry) => `${parent}/${entry.name}`)
  })
  const packages = new Map([
    ['', rootPackage],
    ...directories.map((dir) => [dir, readJson(`${dir}/package.json`)]),
  ])
  const names = new Set(directories.map((dir) => packages.get(dir).name))
  const lock = readJson('package-lock.json')

  const bump = (value, label) => {
    if (value?.version !== current) throw new Error(`${label} 的版本与根 package.json 不一致`)
    value.version = version
    for (const field of dependencyFields) {
      for (const [name, range] of Object.entries(value[field] ?? {})) {
        if (!names.has(name)) continue
        if (range === current) value[field][name] = version
        else if (field === 'dependencies')
          throw new Error(`${label} 的内部依赖 ${name} 应为 ${current}`)
      }
    }
  }

  bump(lock, 'package-lock.json')
  for (const [dir, pkg] of packages) {
    const file = dir ? `${dir}/package.json` : 'package.json'
    bump(pkg, file)
    bump(lock.packages[dir], `package-lock.json (${dir || 'root'})`)
    writeJson(file, pkg)
  }
  writeJson('package-lock.json', lock)

  const tauriFile = 'apps/desktop/src-tauri/tauri.conf.json'
  const tauri = readJson(tauriFile)
  bump(tauri, tauriFile)
  writeJson(tauriFile, tauri)

  for (const [file, pattern] of [
    [
      'apps/desktop/src-tauri/Cargo.toml',
      /(^\[package\]\s+name = "glossa"\s+version = ")([^"]+)(")/m,
    ],
    [
      'apps/desktop/src-tauri/Cargo.lock',
      /(\[\[package\]\]\nname = "glossa"\nversion = ")([^"]+)(")/,
    ],
    ['packages/plugin-api/src/manifest.ts', /(^export const HOST_VERSION = ')([^']+)(')/m],
  ]) {
    const content = read(file)
    if (pattern.exec(content)?.[2] !== current)
      throw new Error(`${file} 的版本与根 package.json 不一致`)
    write(
      file,
      content.replace(pattern, (_, prefix, _current, suffix) => prefix + version + suffix),
    )
  }

  const schema = /pub const SCHEMA_VERSION: i64 = (\d+);/.exec(
    read('apps/desktop/src-tauri/src/db.rs'),
  )?.[1]
  if (!schema) throw new Error('无法读取数据库 schema 版本')
  const notes = `docs/releases/v${version}.md`
  if (fs.existsSync(path.join(root, notes))) {
    const content = read(notes)
    if (
      /^version:\s*(\S+)/m.exec(content)?.[1] !== version ||
      /^schema:\s*(\d+)/m.exec(content)?.[1] !== schema
    )
      throw new Error(`${notes} 的 version 或 schema 与源码不一致`)
  } else {
    write(
      notes,
      `---\nversion: ${version}\nschema: ${schema}\n---\n\n# Glossa ${version} 版本说明\n\n发布状态为候选。\n\n## 变更\n\n## 平台验收\n\n## 数据迁移与已知问题\n`,
    )
  }

  const readme = read('README.md')
  const versionLine = readme
    .split('\n')
    .find((line) => line.startsWith(`当前版本为 **${current}**`))
  if (versionLine) {
    write(
      'README.md',
      readme.replace(
        versionLine,
        versionLine
          .replace(`**${current}**`, `**${version}**`)
          .replace(`docs/releases/v${current}.md`, notes),
      ),
    )
  }
  return { current, pending }
}

function replaceFile(target, content, isNew = false) {
  const temp = fs.mkdtempSync(path.join(path.dirname(target), '.glossa-version-'))
  try {
    const file = path.join(temp, 'version')
    const mode = isNew ? 0o666 : fs.statSync(target).mode & 0o777
    fs.writeFileSync(file, content, { mode })
    if (isNew) fs.linkSync(file, target)
    else fs.renameSync(file, target)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

function main() {
  const { values, positionals } = parseArgs({
    options: { 'dry-run': { type: 'boolean' } },
    allowPositionals: true,
  })
  if (positionals.length !== 1 || !appVersionPattern.test(positionals[0]))
    throw new Error('用法为 npm run version:set -- X.Y.Z [--dry-run]')
  const [version] = positionals
  const { current, pending } = planVersion(version)
  if (!values['dry-run']) {
    const written = []
    try {
      for (const [file, change] of pending) {
        const target = path.join(root, file)
        const before = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null
        if (before !== change.before) throw new Error(`${file} 在更新期间被其他操作修改`)
        replaceFile(target, change.after, before === null)
        written.push([target, change])
      }
    } catch (error) {
      for (const [target, { before, after }] of written.reverse()) {
        if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== after) continue
        if (before === null) fs.unlinkSync(target)
        else replaceFile(target, before)
      }
      throw error
    }
  }
  console.log(`version: ${current} → ${version}${values['dry-run'] ? ' (dry run)' : ''}`)
  for (const file of pending.keys()) console.log(`  ${file}`)
}

try {
  main()
} catch (error) {
  console.error(`version: ${error.message}`)
  process.exitCode = 1
}

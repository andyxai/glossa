#!/usr/bin/env node
// 校验仓内版本、目录和 Markdown 链接。
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

const root = path.resolve(import.meta.dirname, '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const json = (file) => JSON.parse(read(file))
const errors = []
const expect = (ok, message) => {
  if (!ok) errors.push(message)
}
const git = (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' })
const gitRoot = git(['rev-parse', '--show-toplevel'])
if (gitRoot.status === 0 && fs.realpathSync(gitRoot.stdout.trim()) === fs.realpathSync(root)) {
  const index = git(['ls-files', '-z'])
  expect(index.status === 0, 'Git 索引读取失败')
  const artifact =
    /(?:^|\/)runs\/|^releases\/|\.app\/|\.(?:apk|aab|apks|idsig|dmg|app\.zip|msi|exe|deb|rpm|appimage|iso|qcow2|ipsw)$/i
  const releaseMetadata = /^releases\/v\d+\.\d+\.\d+(?:-rc\.\d+)?\/(README\.md|SHA256SUMS)$/
  for (const file of index.stdout?.split('\0') ?? []) {
    expect(
      !artifact.test(file) || releaseMetadata.test(file),
      `Git 索引包含运行证据或打包产物：${file}`,
    )
  }
}
const manifest = json('package.json')
const version = manifest.version
const workspaces = manifest.workspaces.flatMap((pattern) => {
  const parent = pattern.replace(/\/\*$/, '')
  return fs
    .readdirSync(path.join(root, parent), { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() && fs.existsSync(path.join(root, parent, entry.name, 'package.json')),
    )
    .map((entry) => `${parent}/${entry.name}`)
})
const workspaceNames = new Set(workspaces.map((dir) => json(`${dir}/package.json`).name))
const lock = json('package-lock.json')
for (const dir of ['', ...workspaces]) {
  const file = dir ? `${dir}/package.json` : 'package.json'
  const pkg = json(file)
  expect(pkg.version === version, `${file}: version 必须与根版本 ${version} 一致`)
  expect(
    lock.packages[dir]?.version === pkg.version,
    `package-lock.json: ${dir || '根包'} 版本未同步`,
  )
  for (const [name, range] of Object.entries(pkg.dependencies ?? {})) {
    if (workspaceNames.has(name)) expect(range === version, `${file}: ${name} 版本应为 ${version}`)
  }
  if (dir)
    expect(
      pkg.scripts?.test === 'node --test "src/**/*.test.ts"',
      `${file}: test 应使用 Node 24 支持的 glob 发现 src/ 测试`,
    )
}
const cargoVersion = /^version\s*=\s*"([^"]+)"/m.exec(
  read('apps/desktop/src-tauri/Cargo.toml'),
)?.[1]
expect(cargoVersion === version, 'Cargo.toml: 应用版本未同步')
expect(
  /name = "glossa"\nversion = "([^"]+)"/.exec(read('apps/desktop/src-tauri/Cargo.lock'))?.[1] ===
    version,
  'Cargo.lock: 应用版本未同步',
)
expect(
  /export const HOST_VERSION = '([^']+)'/.exec(read('packages/plugin-api/src/manifest.ts'))?.[1] ===
    version,
  'plugin-api: HOST_VERSION 未同步',
)
expect(
  json('apps/desktop/src-tauri/tauri.conf.json').version === version,
  'tauri.conf.json: 应用版本未同步',
)
const release = read(`docs/releases/v${version}.md`)
expect(/^version:\s*(\S+)/m.exec(release)?.[1] === version, '定版文档: version 未同步')
const schema = /pub const SCHEMA_VERSION: i64 = (\d+);/.exec(
  read('apps/desktop/src-tauri/src/db.rs'),
)?.[1]
expect(/^schema:\s*(\d+)/m.exec(release)?.[1] === schema, `定版文档: schema 应为 ${schema}`)

const require = createRequire(path.join(root, 'apps/desktop/package.json'))
const markdown = require('markdown-it')()
const excluded = new Set(['node_modules', 'dist', 'target', 'vendor', 'out', '.git', 'runs'])
const excludedRoot = new Set(['releases', 'github', 'artifacts', 'source'])
const walk = (dir) =>
  fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = path.posix.join(dir, entry.name)
    if (entry.isDirectory())
      return excluded.has(entry.name) || excludedRoot.has(file) ? [] : walk(file)
    return entry.name.endsWith('.md') ? [file] : []
  })
const docs = walk('')
const anchorCache = new Map()
const anchorsOf = (file) => {
  if (anchorCache.has(file)) return anchorCache.get(file)
  const source = fs.readFileSync(file, 'utf8')
  const anchors = new Set(
    [...source.matchAll(/\b(?:id|name)=["']([^"']+)["']/g)].map((match) => match[1]),
  )
  if (file.endsWith('.md')) {
    const tokens = markdown.parse(source, {})
    const counts = new Map()
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type !== 'heading_open') continue
      const content = (tokens[i + 1]?.children ?? [])
        .filter((token) => token.type === 'text' || token.type === 'code_inline')
        .map((token) => token.content)
        .join('')
      const slug = content
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}_\-\s]/gu, '')
        .replace(/\s/g, '-')
      const count = counts.get(slug) ?? 0
      anchors.add(count ? `${slug}-${count}` : slug)
      counts.set(slug, count + 1)
    }
  }
  anchorCache.set(file, anchors)
  return anchors
}
let links = 0
const inspect = (tokens, file) => {
  for (const token of tokens) {
    if (token.children) inspect(token.children, file)
    const href =
      token.type === 'link_open'
        ? token.attrGet('href')
        : token.type === 'image'
          ? token.attrGet('src')
          : null
    if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) continue
    const target = decodeURIComponent(href.split(/[?#]/)[0])
    links++
    const resolved = target ? path.resolve(root, path.dirname(file), target) : path.join(root, file)
    expect(
      resolved === root || resolved.startsWith(`${root}${path.sep}`),
      `${file}: 相对链接越出文档边界 → ${href}`,
    )
    expect(fs.existsSync(resolved), `${file}: 链接目标不存在 → ${href}`)
    const anchor = href.includes('#') ? decodeURIComponent(href.split('#')[1]) : ''
    if (anchor && fs.existsSync(resolved) && /\.(md|html)$/.test(resolved)) {
      expect(anchorsOf(resolved).has(anchor), `${file}: 标题或 HTML 锚点不存在 → ${href}`)
    }
  }
}
for (const file of docs) inspect(markdown.parse(read(file), {}), file)
if (errors.length) {
  console.error(
    `仓库检查失败（${errors.length}）：\n${errors.map((item) => `  - ${item}`).join('\n')}`,
  )
  process.exitCode = 1
} else {
  console.log(
    `仓库检查通过：${workspaces.length} 个 workspace，版本 ${version}，schema ${schema}，${docs.length} 份 Markdown / ${links} 条本地文件链接与锚点。`,
  )
}

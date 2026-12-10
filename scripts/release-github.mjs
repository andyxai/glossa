#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { unzipSync } from 'fflate'
import { releaseVersionOf } from './lib/release-content.mjs'

const root = path.resolve(import.meta.dirname, '..')
const remote = 'git@github.com:andyxai/glossa.git'
const githubUrl = 'https://github.com/andyxai/glossa'
const shaPattern = /^[a-f0-9]{64}$/
const filePattern = /^[\w][\w.-]{0,199}$/
const installerExtensions = {
  macos: ['.dmg'],
  android: ['.apk'],
  windows: ['.exe', '.msi'],
  linux: ['.deb', '.rpm', '.appimage'],
}
const downloadableExtensions = new Set([...Object.values(installerExtensions).flat(), '.zip'])
const chromeAsset =
  /^(?:(?:assets|icons|pdfjs)\/[\w./@-]+|_locales\/[\w-]+\/messages\.json|(?:LICENSE[\w.-]*|NOTICE|manifest\.json|index\.html|background\.js))$/
const readmes = [
  'README.md',
  'README.zh-CN.md',
  'README.zh-TW.md',
  'README.ja.md',
  'README.ko.md',
  'README.ar.md',
  'README.es.md',
  'README.pt-BR.md',
]
const readmeAssets = [
  'assets/glossa.png',
  'assets/demo-ai-quiz.webp',
  'assets/demo-ai-setup.webp',
  'assets/demo-ai-translation.webp',
  'assets/demo-reader.webp',
  'assets/demo-japanese.webp',
  'assets/demo-library.webp',
]
const trackedFiles = new Set(['.gitignore', ...readmes, ...readmeAssets])
const gitIgnore = `/*
!/.gitignore
${readmes.map((file) => `!/${file}`).join('\n')}
!/assets/
/assets/*
${readmeAssets.map((file) => `!/${file}`).join('\n')}
!/releases/
/releases/*
!/releases/*/
/releases/*/*
!/releases/*/README.md
!/releases/*/SHA256SUMS
`
const repoEnvironment = [
  'GIT_DIR',
  'GIT_COMMON_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
]

function git(dir, args) {
  const env = { ...process.env }
  for (const key of repoEnvironment) delete env[key]
  const result = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env })
  if (result.status !== 0)
    throw new Error(result.stderr?.trim() || result.error?.message || args.join(' '))
  return result.stdout
}

function tagVersion(tag) {
  const match = /^v(\d+\.\d+\.\d+)(?:-(.+))?$/.exec(tag ?? '')
  if (!match || `v${releaseVersionOf(match[1], match[2])}` !== tag)
    throw new Error('请指定 vX.Y.Z、vX.Y.Z-rc.N 或 vX.Y.Z-local.<标识>')
  return {
    version: match[1],
    releaseVersion: tag.slice(1),
    local: !!match[2]?.startsWith('local.'),
  }
}

function assertRepo(dir) {
  if (!lstatSync(path.join(dir, '.git'), { throwIfNoEntry: false })?.isDirectory())
    throw new Error('请先用 release:github -- init 创建独立发布仓库')
  if (realpathSync(git(dir, ['rev-parse', '--show-toplevel']).trim()) !== realpathSync(dir))
    throw new Error('发布目录必须是独立 Git 仓库的根目录')
}

export function syncReadmes(dir) {
  assertRepo(dir)
  const source = path.join(root, 'docs/releases/github')
  mkdirSync(path.join(dir, 'assets'), { recursive: true })
  for (const file of [...readmes, ...readmeAssets]) {
    copyFileSync(path.join(source, file), path.join(dir, file))
  }
  if (!existsSync(path.join(dir, 'package.json'))) {
    writeFileSync(path.join(dir, '.gitignore'), gitIgnore)
  }
}

export function init(dir) {
  mkdirSync(dir, { recursive: true })
  if (readdirSync(dir).length) return assertRepo(dir)
  git(dir, ['init', '--initial-branch=main'])
  syncReadmes(dir)
  git(dir, ['remote', 'add', '-t', 'main', 'origin', remote])
  git(dir, ['config', '--local', 'core.hooksPath', '.git/hooks'])
  writeFileSync(
    path.join(dir, '.git/hooks/pre-push'),
    '#!/bin/sh\nexec node "$(git rev-parse --show-toplevel)/../scripts/release-github.mjs" check-push\n',
    { mode: 0o755 },
  )
  git(dir, ['add', '--', ...trackedFiles])
  git(dir, ['commit', '-m', 'Initialize Glossa download repository'])
}

function validateChromePackage(file, version) {
  const blob = unzipSync(readFileSync(file), {
    filter({ name }) {
      if (
        !chromeAsset.test(name) ||
        name.split('/').some((part) => part === '..') ||
        name.endsWith('.map')
      )
        throw new Error(`Chrome 安装包包含未允许的文件：${name}`)
      return name === 'manifest.json' || name === 'index.html' || name === 'background.js'
    },
  })
  const manifest = JSON.parse(new TextDecoder().decode(blob['manifest.json']))
  if (
    manifest.manifest_version !== 3 ||
    manifest.name !== 'Glossa' ||
    manifest.version !== version ||
    !blob['background.js']?.length ||
    !blob['index.html']?.length
  )
    throw new Error('Chrome 安装包的内容与版本不符')
}

async function hashFile(file) {
  const stat = lstatSync(file)
  if (!stat.isFile() || !stat.size || stat.size >= 2 * 1024 ** 3)
    throw new Error(`附件必须为小于 2 GiB 的普通文件：${file}`)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return { bytes: stat.size, sha256: hash.digest('hex') }
}

export async function stage(dir, { tag, notes, manifests, chrome }) {
  assertRepo(dir)
  const { version, releaseVersion, local } = tagVersion(tag)
  const body = readFileSync(notes, 'utf8').trim()
  if (!body) throw new Error('请填写面向用户的发布说明')
  const assets = new Map()
  const add = (name, entry) => {
    if (!filePattern.test(name) || assets.has(name)) throw new Error(`附件名称无效或重复：${name}`)
    assets.set(name, entry)
  }
  for (const file of manifests) {
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    if (
      manifest.product !== 'Glossa' ||
      manifest.outcome !== 'ok' ||
      manifest.releaseVersion !== releaseVersion ||
      manifest.version !== version ||
      !Object.hasOwn(installerExtensions, manifest.platform)
    )
      throw new Error(`构建清单与发布标签不匹配：${file}`)
    for (const item of manifest.artifacts) {
      if (item.kind !== 'file') continue
      const extension = path.extname(item.name).toLowerCase()
      if (!installerExtensions[manifest.platform].includes(extension)) continue
      if (!shaPattern.test(item.sha256) || !Number.isSafeInteger(item.bytes))
        throw new Error(`构建清单缺少 SHA-256 或字节数：${item.name}`)
      add(item.name, { file: path.join(path.dirname(file), item.name), expected: item })
    }
  }
  if (chrome) {
    const name = path.basename(chrome)
    if (name !== `glossa-v${version}-chrome.zip` && name !== `glossa-${tag}-chrome.zip`)
      throw new Error('Chrome 包名必须与发布版本一致')
    add(name, { file: chrome })
  }
  if (!assets.size) throw new Error('没有可交付的安装包')
  const parent = path.join(dir, 'artifacts')
  mkdirSync(parent, { recursive: true })
  const target = path.join(parent, tag)
  if (existsSync(target)) throw new Error(`该版本已备料：${target}`)
  const temp = mkdtempSync(path.join(parent, '.staging-'))
  try {
    const checksums = []
    for (const [name, { file, expected }] of [...assets].sort(([a], [b]) =>
      a.localeCompare(b, 'en'),
    )) {
      if (!lstatSync(file).isFile()) throw new Error(`附件不是普通文件：${file}`)
      const dest = path.join(temp, name)
      copyFileSync(file, dest)
      const { bytes, sha256 } = await hashFile(dest)
      if (expected && (bytes !== expected.bytes || sha256 !== expected.sha256))
        throw new Error(`构建产物与清单不一致：${name}`)
      if (path.extname(name) === '.zip') validateChromePackage(dest, version)
      checksums.push(`${sha256}  ${name}`)
    }
    writeFileSync(path.join(temp, 'SHA256SUMS'), checksums.join('\n') + '\n')
    writeFileSync(
      path.join(temp, 'README.md'),
      `# Glossa ${tag}\n\n${local ? '**Local QA only.**\n\n' : ''}${body}\n`,
    )
    renameSync(temp, target)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  return target
}

export async function verify(dir, tag) {
  assertRepo(dir)
  tagVersion(tag)
  const folder = path.join(dir, 'artifacts', tag)
  if (!lstatSync(path.join(folder, 'README.md')).isFile()) throw new Error('版记不是普通文件')
  const sums = readFileSync(path.join(folder, 'SHA256SUMS'), 'utf8').trim().split('\n')
  const files = new Set(['README.md', 'SHA256SUMS'])
  for (const line of sums) {
    const [sha256, name, extra] = line.split('  ')
    if (
      extra !== undefined ||
      !shaPattern.test(sha256) ||
      !filePattern.test(name ?? '') ||
      !downloadableExtensions.has(path.extname(name).toLowerCase()) ||
      files.has(name)
    )
      throw new Error(`校验清单有无效条目：${line}`)
    files.add(name)
    if ((await hashFile(path.join(folder, name))).sha256 !== sha256)
      throw new Error(`附件 SHA-256 不符：${name}`)
  }
  if (readdirSync(folder).some((name) => !files.has(name)))
    throw new Error('附件目录包含未列入校验清单的文件')
  return folder
}

export async function record(dir, { tag, source }) {
  if (tagVersion(tag).local) throw new Error('本机验证包只保存在 artifacts/，不能创建发布提交')
  const folder = await verify(dir, tag)
  const link = URL.parse(source ?? '')
  if (
    !link ||
    link.protocol !== 'https:' ||
    link.username ||
    link.password ||
    link.search ||
    link.hash
  )
    throw new Error('请提供收件人可访问且不含凭据的对应源码 HTTPS 地址')
  if (
    git(dir, ['status', '--porcelain']).trim() ||
    git(dir, ['branch', '--show-current']).trim() !== 'main'
  )
    throw new Error('发布仓库须位于干净的 main 分支')
  const recordDir = path.join(dir, 'releases', tag)
  const existingTag = git(dir, ['tag', '--list', tag]).trim()
  if (existsSync(recordDir) || existingTag) throw new Error(`已有发布记录：${tag}`)
  mkdirSync(recordDir, { recursive: true })
  writeFileSync(
    path.join(recordDir, 'README.md'),
    readFileSync(path.join(folder, 'README.md'), 'utf8') +
      `\n[Corresponding source](${link.href})\n\n[Downloads](${githubUrl}/releases/tag/${tag})\n`,
  )
  copyFileSync(path.join(folder, 'SHA256SUMS'), path.join(recordDir, 'SHA256SUMS'))
  const relative = `releases/${tag}`
  git(dir, ['add', '--', `${relative}/README.md`, `${relative}/SHA256SUMS`])
  git(dir, ['commit', '-m', `Record Glossa ${tag}`])
  git(dir, ['tag', '-a', tag, '-m', `Glossa ${tag}`])
}

function allowedFile(name) {
  if (trackedFiles.has(name)) return true
  const match = /^releases\/([^/]+)\/(README\.md|SHA256SUMS)$/.exec(name)
  if (!match) return false
  return !tagVersion(match[1]).local
}

function treeEntries(dir, commit) {
  return git(dir, ['ls-tree', '-rz', '--full-tree', commit]).split('\0').filter(Boolean)
}

function reviewedSourceEntries(dir) {
  const refs = git(dir, ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/source/'])
    .split('\n')
    .filter((ref) => /^refs\/remotes\/origin\/source\/\d+\.\d+\.\d+$/.test(ref))
  const entries = new Set()
  if (refs.length === 0) return entries
  for (const commit of git(dir, ['rev-list', ...refs])
    .trim()
    .split('\n')) {
    for (const entry of treeEntries(dir, commit)) {
      if (/^100(?:644|755) blob /.test(entry)) entries.add(entry)
    }
  }
  return entries
}

export function checkPush(dir, input) {
  assertRepo(dir)
  const commits = new Set()
  for (const line of input.trim().split(/\n/).filter(Boolean)) {
    const [, oid, remoteRef] = line.split(' ')
    if (/^0+$/.test(oid)) throw new Error('发布流程不删除远端引用')
    if (remoteRef !== 'refs/heads/main') {
      if (!remoteRef.startsWith('refs/tags/') || tagVersion(remoteRef.slice(10)).local)
        throw new Error(`发布仓库只推送 main 与正式或候选标签：${remoteRef}`)
    }
    for (const commit of git(dir, ['rev-list', oid]).trim().split('\n')) commits.add(commit)
  }
  const sourceEntries = reviewedSourceEntries(dir)
  for (const commit of commits) {
    for (const entry of treeEntries(dir, commit)) {
      if (sourceEntries.has(entry)) continue
      const [metadata, name] = entry.split('\t')
      if (!metadata.startsWith('100644 blob ') || !allowedFile(name))
        throw new Error(`发布历史包含白名单以外的文件：${name}`)
    }
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  const dir = path.join(root, 'github')
  const { values } = parseArgs({
    args,
    options: {
      tag: { type: 'string' },
      notes: { type: 'string' },
      manifest: { type: 'string', multiple: true, default: [] },
      chrome: { type: 'string' },
      source: { type: 'string' },
    },
  })
  switch (command) {
    case 'init':
      init(dir)
      console.log(dir)
      break
    case 'readmes':
      syncReadmes(dir)
      console.log(dir)
      break
    case 'stage':
      console.log(await stage(dir, { ...values, manifests: values.manifest }))
      break
    case 'verify':
      console.log(await verify(dir, values.tag))
      break
    case 'record':
      await record(dir, values)
      break
    case 'check-push':
      if (realpathSync(process.cwd()) !== realpathSync(dir)) throw new Error('发布钩子运行目录错误')
      checkPush(dir, readFileSync(0, 'utf8'))
      break
    default:
      throw new Error(
        'npm run release:github -- init|readmes|stage|verify|record [--tag vX.Y.Z] [--notes 文件] [--manifest 构建清单] [--chrome 扩展包] [--source 对应源码 URL]',
      )
  }
}

if (import.meta.main) {
  await main().catch((error) => {
    console.error(`release:github: ${error.message}`)
    process.exitCode = 1
  })
}

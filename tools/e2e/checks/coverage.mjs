#!/usr/bin/env node
/**
 * mock 覆盖守卫：前端 invoke 的每条命令都必须在 tools/e2e/mock.js 有处理器。
 *
 * 背景：UI 走查里出现的「mock 未实现命令：xxx」会让人误判成产品缺陷。
 * 命令清单直接从前端源码与 mock 源码提取，不维护手写列表，避免再次漂移。
 *
 * 用法：node tools/e2e/checks/coverage.mjs
 * 退出码：0 全覆盖 / 1 有缺口
 */
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../../..')
const SRC = path.join(REPO, 'apps/desktop/src')
const MOCK = path.join(REPO, 'tools/e2e/mock.js')

const walk = async (dir) => {
  const entries = await readdir(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...(await walk(full)))
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) files.push(full)
  }
  return files
}

const frontendCommands = new Set()
for (const file of await walk(SRC)) {
  const source = await readFile(file, 'utf8')
  const pattern = /invoke(?:<[^>]*>)?\(\s*['"]([a-zA-Z0-9_:|-]+)['"]/g
  for (const match of source.matchAll(pattern)) frontendCommands.add(match[1])
}

const mockSource = await readFile(MOCK, 'utf8')
const mockCommands = new Set()
// 处理器都以 4 空格缩进、函数值开头；对象数据字段是 `{` / `[` / 字面量，不会命中。
const handlerPattern = /^ {4}'?([a-zA-Z_][a-zA-Z0-9_:|-]*)'?:\s*\(/gm
for (const match of mockSource.matchAll(handlerPattern)) mockCommands.add(match[1])

const missing = [...frontendCommands].filter((command) => !mockCommands.has(command)).sort()
const extra = [...mockCommands].filter((command) => !frontendCommands.has(command)).sort()

console.log(`前端 invoke 命令：${frontendCommands.size}`)
console.log(`mock 处理器：${mockCommands.size}`)
if (extra.length > 0) console.log(`mock 额外处理器（前端未直接调用）：${extra.join(', ')}`)

if (missing.length > 0) {
  console.error(`缺少 ${missing.length} 条 mock 处理器：`)
  for (const command of missing) console.error(`  - ${command}`)
  process.exit(1)
}
console.log('mock 覆盖完整：前端命令均有处理器')

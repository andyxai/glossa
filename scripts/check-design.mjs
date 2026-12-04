#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { RULES, checkDesign, nextBaseline, parseAllowlist } from './lib/design-rules.mjs'

const root = path.resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const update = args.includes('--update-baseline')
const force = args.includes('--force')

const allowlistPath = path.join(root, 'scripts', 'design-allowlist.json')
const baselinePath = path.join(root, 'scripts', 'design-baseline.json')
const allowlist = parseAllowlist(JSON.parse(fs.readFileSync(allowlistPath, 'utf8')))
const baseline = fs.existsSync(baselinePath)
  ? JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
  : null

const result = checkDesign(root, { allowlist, baseline: baseline ?? { version: 1, files: {} } })
const ruleTotals = {}
for (const file of Object.keys(result.counts))
  for (const rule of Object.keys(result.counts[file]))
    ruleTotals[rule] = (ruleTotals[rule] ?? 0) + result.counts[file][rule]
const summary = RULES.filter((rule) => ruleTotals[rule]).map(
  (rule) => `${rule}×${ruleTotals[rule]}`,
)

if (update) {
  const outcome = nextBaseline(result.counts, baseline, { force })
  if (!outcome.ok) {
    console.error(
      '基线拒绝更新：以下「文件×规则」计数增加（基线只减不增；确需增加请显式 --force）：\n' +
        outcome.increases
          .map((item) => `  - ${item.file} ${item.rule}: ${item.from} → ${item.to}`)
          .join('\n'),
    )
    process.exitCode = 1
  } else {
    fs.writeFileSync(baselinePath, JSON.stringify(outcome.baseline, null, 2) + '\n')
    const total = Object.values(ruleTotals).reduce((sum, n) => sum + n, 0)
    console.log(
      `设计基线已更新：${result.files} 个文件、${Object.keys(result.counts).length} 个文件存在存量违例，共 ${total} 处（${summary.join('、') || '无'}）。` +
        (force && outcome.increases.length
          ? ` --force 放行 ${outcome.increases.length} 组计数增加。`
          : ''),
    )
  }
} else if (result.gate.exceeded.length) {
  const exceededKeys = new Set(result.gate.exceeded.map((item) => `${item.file}\u0000${item.rule}`))
  const lines = result.violations
    .filter((item) => exceededKeys.has(`${item.file}\u0000${item.rule}`))
    .map((item) => `  - ${item.file}:${item.line}: ${item.rule}: ${item.content}`)
  console.error(
    '设计标准检查失败（超出豁免基线的增量违例）：\n' +
      lines.join('\n') +
      '\n超基线「文件×规则」：\n' +
      result.gate.exceeded
        .map((item) => `  - ${item.file} ${item.rule}: 当前 ${item.current} > 基线 ${item.allowed}`)
        .join('\n'),
  )
  process.exitCode = 1
} else {
  console.log(
    `设计标准检查通过：${result.files} 个文件、${RULES.length} 条规则、全局 token ${result.globalTokens} 个；基线内存量违例 ${result.gate.within} 处（${summary.join('、') || '无'}）。`,
  )
}

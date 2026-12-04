#!/usr/bin/env node
/**
 * UI 指标基线：把「这一次跑得怎么样」和仓库里记的底线比，防止静默退化。
 *
 * 用法：
 *   node tools/e2e/checks/metrics-baseline.mjs             # 比对最新一次 run
 *   node tools/e2e/checks/metrics-baseline.mjs --dir <run> # 比对指定目录
 *   node tools/e2e/checks/metrics-baseline.mjs --update    # 用最新一次结果重写基线
 *
 * 退出码：0 达标；1 退化或数据不完整（CI 可直接用）。
 * 说明：注入缺陷模式（--inject-bug）的失败是预期的，不参与基线比对。
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../..')
const baselinePath = join(here, 'metrics-baseline.json')
const runsRoot = resolve(repoRoot, 'runs/ui-checks')

const args = process.argv.slice(2)
const update = args.includes('--update')
const dirIndex = args.indexOf('--dir')
const explicitDir = dirIndex >= 0 ? resolve(args[dirIndex + 1]) : null

const latestRun = () => {
  if (explicitDir) return explicitDir
  if (!existsSync(runsRoot)) return null
  const dirs = readdirSync(runsRoot)
    .filter((name) => /^\d{8}-\d{6}$/.test(name))
    .map((name) => ({ name, path: join(runsRoot, name) }))
    .filter((item) => statSync(item.path).isDirectory() && existsSync(join(item.path, 'metrics.json')))
    .sort((a, b) => a.name.localeCompare(b.name))
  return dirs.length ? dirs[dirs.length - 1].path : null
}

const runDir = latestRun()
if (!runDir) {
  console.error('✗ 找不到任何 metrics.json，先跑 node tools/e2e/checks/run.mjs')
  process.exit(1)
}

const metrics = JSON.parse(readFileSync(join(runDir, 'metrics.json'), 'utf8'))
if (metrics.injectBug) {
  console.error('✗ 这是 --inject-bug 的注入跑，失败是预期行为，不参与基线比对')
  process.exit(1)
}

const summary = metrics.summary || {}
const current = {
  scenarios: summary.total ?? 0,
  assertions: summary.checks ?? 0,
  failures: summary.failed ?? 0,
  hardFailures: summary.hardFailures ?? 0,
  softFailures: summary.softFailures ?? 0,
  stepFailures: summary.stepFailures ?? 0,
  pageErrors: summary.pageErrors ?? 0,
  viewports: metrics.viewports || [],
}

const warnings = []
for (const scenario of metrics.scenarios || []) {
  for (const check of scenario.checks || []) {
    if (check.soft && !check.ok) warnings.push(`${scenario.name}:${check.id}`)
  }
}
current.warnings = warnings

if (update) {
  const baseline = {
    updatedAt: new Date().toISOString(),
    source: runDir.split('/').pop(),
    ...current,
    knownWarnings: warnings,
  }
  writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`)
  console.log(`✓ 基线已更新：${baselinePath}`)
  console.log(`  场景 ${current.scenarios} / 断言 ${current.assertions} / 软警告 ${current.softFailures}`)
  process.exit(0)
}

if (!existsSync(baselinePath)) {
  console.error(`✗ 缺少基线文件：${baselinePath}，先跑一次 --update`)
  process.exit(1)
}
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))

const problems = []
const compare = (label, value, expected, mode) => {
  if (mode === 'min' && value < expected) problems.push(`${label}：${value} < 底线 ${expected}`)
  if (mode === 'max' && value > expected) problems.push(`${label}：${value} > 上限 ${expected}`)
}

compare('场景数', current.scenarios, baseline.scenarios, 'min')
compare('断言数', current.assertions, baseline.assertions, 'min')
compare('失败场景', current.failures, 0, 'max')
compare('硬失败', current.hardFailures, 0, 'max')
compare('软失败', current.softFailures, baseline.softFailures ?? 0, 'max')
compare('步骤失败', current.stepFailures, 0, 'max')
compare('页面报错', current.pageErrors, 0, 'max')

const missingViewports = (baseline.viewports || []).filter((item) => !current.viewports.includes(item))
if (missingViewports.length) problems.push(`视口缺失：${missingViewports.join('、')}`)

console.log(`基线：场景 ${baseline.scenarios} / 断言 ${baseline.assertions}（${baseline.updatedAt?.slice(0, 10) || '未记日期'}）`)
console.log(`本次：场景 ${current.scenarios} / 断言 ${current.assertions} / 失败 ${current.failures} / 软警告 ${current.softFailures}`)
if (warnings.length) console.log(`软警告：${warnings.join('、')}`)

if (problems.length) {
  console.error('✗ 指标退化：')
  for (const item of problems) console.error(`  - ${item}`)
  process.exit(1)
}

console.log('✓ 指标未低于基线')

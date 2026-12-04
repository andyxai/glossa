import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { readExport } from './export-reader.mjs'
import {
  computeTraceMetrics,
  diagnoseTrace,
  findCandidates as findCoreCandidates,
  clusterFailures as clusterCoreFailures,
  adjacentToolPairs as adjacentCorePairs,
  buildProposals as buildCoreProposals,
  rejectedHashes as rejectedCoreHashes,
  summaryMarkdown,
} from '../../packages/assistant/src/observability/trace-analysis.ts'

// Diagnose 确定性、不用模型（assistant-trace-and-evolution.md §8.3）。
// Propose 只限配置面（§8.4）：提示规则/工具描述/上下文策略/路由超时/工具合并。
// 分析逻辑在 packages/assistant 的纯函数里；这里只补 Node 文件与 sha256 绑定。

export { summaryMarkdown }

const shaProposal = (face, hypothesis) =>
  createHash('sha256').update(`${face}|${hypothesis}`).digest('hex').slice(0, 16)

export const computeMetrics = computeTraceMetrics

export function clusterFailures(runs, events) {
  return clusterCoreFailures(runs, events)
}

export function adjacentToolPairs(runs, events) {
  return adjacentCorePairs(runs, events)
}

export function findCandidates(metrics, deltas) {
  return findCoreCandidates(metrics, deltas)
}

export function rejectedHashes(decisionsPath) {
  if (!existsSync(decisionsPath)) return new Set()
  return rejectedCoreHashes(readFileSync(decisionsPath, 'utf8'))
}

export function buildProposals(candidates, rejected) {
  return buildCoreProposals(candidates, rejected, shaProposal)
}

export function diagnose({ runs, events, feedback }, baseline, decisionsPath) {
  return diagnoseTrace(
    { runs, events, feedback },
    baseline,
    rejectedHashes(decisionsPath),
    shaProposal,
  )
}

function main() {
  const [exportPath, baselinePath, outDir = 'tools/evolve/out'] = process.argv.slice(2)
  if (!exportPath) {
    console.error('usage: node diagnose.mjs <trace-export.jsonl> [baseline.json] [outDir]')
    process.exit(1)
  }
  const data = readExport(exportPath)
  const baseline =
    baselinePath && existsSync(baselinePath)
      ? JSON.parse(readFileSync(baselinePath, 'utf8'))
      : null
  const result = diagnose(data, baseline, 'docs/evolution/DECISIONS.md')
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, 'diagnosis.json'), JSON.stringify(result, null, 2))
  writeFileSync(join(outDir, 'diagnosis.md'), summaryMarkdown(result))
  console.log(summaryMarkdown(result))
}

if (import.meta.url === `file://${process.argv[1]}`) main()

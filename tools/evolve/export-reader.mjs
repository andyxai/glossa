import { readFileSync } from 'node:fs'
import {
  groupEventsByRun,
  parseTraceExport,
} from '../../packages/assistant/src/observability/trace-analysis.ts'

export { groupEventsByRun, parseTraceExport as parseExport }

// 读 trace-export JSONL（assistant-trace-and-evolution.md §6.2）。
// 解析与归一化在 packages/assistant 的纯函数里；这里只负责读文件。
export function readExport(path) {
  return parseTraceExport(readFileSync(path, 'utf8'))
}

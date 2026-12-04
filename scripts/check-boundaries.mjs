#!/usr/bin/env node
import path from 'node:path'
import { checkBoundaries } from './lib/boundaries.mjs'

const result = checkBoundaries(path.resolve(import.meta.dirname, '..'))
if (result.violations.length) {
  console.error('架构边界检查失败：\n' + result.violations.map((item) => '  - ' + item).join('\n'))
  process.exitCode = 1
} else {
  console.log(
    `架构边界检查通过：${result.files} 个文件、${result.edges} 条依赖、${result.services} 个服务；公开入口、分层方向与运行时依赖无环。`,
  )
}

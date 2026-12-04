#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const manifestPath = path.join(here, 'manifest.json')
const cacheDir = path.join(here, 'cache')
const outputDir = path.resolve(here, '../../apps/desktop/src-tauri/resources/dicts')

const sha256 = async (file) => {
  const hash = createHash('sha256')
  hash.update(await readFile(file))
  return hash.digest('hex')
}

const main = async () => {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  const problems = []

  for (const dictionary of manifest.dictionaries) {
    if (!dictionary.sha256) {
      problems.push(`${dictionary.archive} 未固定 sha256，请运行 npm run dicts:fetch`)
      continue
    }
    const archivePath = path.join(cacheDir, dictionary.archive)
    try {
      const digest = await sha256(archivePath)
      if (digest !== dictionary.sha256) {
        problems.push(`${dictionary.archive} sha256 不匹配`)
      }
    } catch {
      problems.push(`${dictionary.archive} 不存在，请运行 npm run dicts:fetch`)
    }

    const builtPath = path.join(outputDir, dictionary.output)
    try {
      const info = await stat(builtPath)
      if (info.size === 0) problems.push(`${dictionary.output} 为空，请运行 npm run dicts:build`)
    } catch {
      problems.push(`${dictionary.output} 不存在，请运行 npm run dicts:build`)
    }
  }

  if (problems.length > 0) {
    for (const problem of problems) console.error(`- ${problem}`)
    process.exitCode = 1
    return
  }
  console.log('内置词典数据校验通过')
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})

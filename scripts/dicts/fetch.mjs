#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { finished } from 'node:stream/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const manifestPath = path.join(here, 'manifest.json')
const cacheDir = path.join(here, 'cache')

const sha256 = async (file) => {
  const hash = createHash('sha256')
  hash.update(await readFile(file))
  return hash.digest('hex')
}

const download = async (url, target) => {
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok || !response.body) {
    throw new Error(`下载失败 ${response.status} ${response.statusText}：${url}`)
  }
  const temp = `${target}.part`
  await finished(Readable.fromWeb(response.body).pipe(createWriteStream(temp)))
  await rename(temp, target)
}

const main = async () => {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  await mkdir(cacheDir, { recursive: true })
  let pinned = false

  for (const dictionary of manifest.dictionaries) {
    const target = path.join(cacheDir, dictionary.archive)
    let exists = false
    try {
      const info = await stat(target)
      exists = info.size > 0
    } catch {
      exists = false
    }

    if (!exists) {
      console.log(`下载 ${dictionary.title} …`)
      try {
        await download(dictionary.url, target)
      } catch (error) {
        await rm(target, { force: true })
        throw error
      }
    }

    const digest = await sha256(target)
    if (dictionary.sha256 && dictionary.sha256 !== digest) {
      throw new Error(`${dictionary.archive} 校验失败：期望 ${dictionary.sha256}，实际 ${digest}`)
    }
    if (!dictionary.sha256) {
      dictionary.sha256 = digest
      pinned = true
      console.log(`固定 ${dictionary.archive} sha256=${digest}`)
    }
    console.log(`就绪 ${dictionary.archive} (${digest.slice(0, 12)}…)`)
  }

  if (pinned) {
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})

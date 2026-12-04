import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { validateManifest } from './manifest.ts'

const sampleDir = fileURLToPath(new URL('../../../examples/sdk-sample/', import.meta.url))
const entry = `${sampleDir}src/main.ts`

test('样板 manifest 通过宿主校验', async () => {
  const raw = await readFile(`${sampleDir}manifest.json`, 'utf8')
  const result = validateManifest(JSON.parse(raw))
  assert.deepEqual(result.ok ? [] : result.errors, [])
})

test('样板只依赖 SDK 子入口，打包结果不含仓库内部模块', async () => {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    metafile: true,
    format: 'iife',
    platform: 'browser',
    logLevel: 'silent',
  })
  assert.ok(result.outputFiles[0].contents.length > 0)
  const inputs = Object.keys(result.metafile.inputs).map((path) =>
    resolve(process.cwd(), path).replaceAll('\\', '/'),
  )
  const sdkClient = fileURLToPath(new URL('./client.ts', import.meta.url)).replaceAll('\\', '/')
  assert.ok(inputs.includes(sdkClient), `打包未引入 SDK client：${inputs.join(', ')}`)
  assert.ok(
    inputs.every((path) => !path.includes('/apps/') && !path.includes('/packages/core/')),
    `样板引入了仓库内部模块：${inputs.join(', ')}`,
  )
})

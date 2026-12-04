import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { inspectAndroidProfile } from './lib/android-profile.mjs'

test('Android package inspection rejects desktop assets and CLI in any ABI', async () => {
  const arm = 'base/lib/arm64-v8a/libglossa_lib.so'
  const x64 = 'base/lib/x86_64/libglossa_lib.so'
  const model = 'base/assets/models/embed.onnx'
  const output = new Map([
    ['-Z1', [Buffer.from([arm, x64, model].join('\n'))]],
    [arm, [Buffer.from('\0ai_status\0')]],
    [x64, [Buffer.from('\0ai_status\0ai_cli_'), Buffer.from('run\0')]],
  ])
  const inspect = () =>
    inspectAndroidProfile('app.aab', async function* ([option, _archive, entry]) {
      const chunks = output.get(entry ?? option)
      if (!chunks) throw new Error('unzip failed')
      yield* chunks
    })
  assert.deepEqual(await inspect(), {
    verified: true,
    forbiddenEntries: [model],
    forbiddenNative: [`${x64}: ai_cli_run`],
  })
  output.set('-Z1', [Buffer.from(arm)])
  assert.deepEqual(await inspect(), { verified: true, forbiddenEntries: [], forbiddenNative: [] })
  output.delete(arm)
  assert.equal((await inspect()).verified, false)
  output.set('-Z1', [Buffer.from('base/assets/app.js')])
  assert.equal((await inspect()).verified, false)
})

test('Android build cannot override profile features from the command line', () => {
  const script = fileURLToPath(new URL('tauri-profile.mjs', import.meta.url))
  const result = spawnSync(
    process.execPath,
    [script, 'android', 'build', '--features=desktop-cli'],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(result.status, 1)
  assert.match(result.stderr, /platform-profiles\.json/)
})

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import profiles from '../apps/desktop/platform-profiles.json' with { type: 'json' }
import { dictionaryFiles } from './lib/release-content.mjs'

const [profileName, action, ...args] = process.argv.slice(2)
const profile = Object.hasOwn(profiles, profileName) ? profiles[profileName] : undefined
const cargoAction = action === 'test' || action === 'check'
if (
  !profile ||
  (!cargoAction && !['dev', 'build'].includes(action)) ||
  (cargoAction && profileName !== 'desktop')
) {
  throw new Error(
    '用法：node scripts/tauri-profile.mjs desktop|android dev|build，或 desktop check|test',
  )
}
const separator = args.indexOf('--')
const buildArgs = separator < 0 ? args : args.slice(0, separator)
if (
  buildArgs.some((arg) =>
    /^(?:--(?:features|all-features|no-default-features)(?:=|$)|-F)/.test(arg),
  )
) {
  throw new Error('Cargo features 由 apps/desktop/platform-profiles.json 管理')
}

const desktop = fileURLToPath(new URL('../apps/desktop/', import.meta.url))
const env = { ...process.env, GLOSSA_BUILD_PROFILE: profileName, VITE_GLOSSA_PLATFORM: profileName }
const execute = (cmd, argv, cwd = desktop) => {
  const result = spawnSync(cmd, argv, { cwd, env, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
const features = ['--features', profile.cargoFeatures.join(',')]
if (cargoAction) {
  execute(
    'cargo',
    [action, '--locked', ...features, ...args],
    fileURLToPath(new URL('../apps/desktop/src-tauri/', import.meta.url)),
  )
} else {
  if (profileName === 'android') {
    // The Android release library only needs its dynamic symbols at runtime.
    if (action === 'build') env.CARGO_PROFILE_RELEASE_STRIP ??= 'symbols'
    execute(process.execPath, [fileURLToPath(new URL('configure-android.mjs', import.meta.url))])
    // Tauri copies selected resources into the generated Android project. Drop any
    // previous bundled dictionaries so changing the resource selection takes effect.
    const dicts = new URL(
      '../apps/desktop/src-tauri/gen/android/app/src/main/assets/resources/dicts/',
      import.meta.url,
    )
    for (const file of dictionaryFiles('all')) {
      fs.rmSync(new URL(file, dicts), { force: true })
    }
  }
  const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
  const cli = require.resolve('@tauri-apps/cli/tauri.js')
  execute(process.execPath, [
    cli,
    ...(profileName === 'android' ? ['android'] : []),
    action,
    ...features,
    ...args,
  ])
}

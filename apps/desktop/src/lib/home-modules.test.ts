import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { validateManifest, type PluginManifest } from '@glossa/plugin-api'

const source = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '../components/home/modules.tsx'),
  'utf8',
)

test('书房内置模块的 ui 贡献 id 满足清单契约', () => {
  const ids = [...source.matchAll(/^ {4}id: '([^']+)',$/gm)].map((match) => match[1])
  assert.ok(ids.length >= 8)
  const manifest: PluginManifest = {
    id: 'builtin.home',
    name: '书房模块',
    type: 'capability',
    version: '1.0.0',
    apiVersion: 1,
    engines: { glossa: '>=0.1 <1' },
    license: 'AGPL-3.0-only',
    entry: './builtin/home-modules.js',
    contributes: { ui: ids.map((id) => ({ slot: 'home.modules', id })) },
    permissions: { required: ['data:read:library'] },
  }
  const result = validateManifest(manifest)
  assert.ok(result.ok, result.ok ? '' : result.errors.join('; '))
})

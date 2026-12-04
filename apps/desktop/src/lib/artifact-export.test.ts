import assert from 'node:assert/strict'
import test from 'node:test'
import { artifactExportExtension, renderArtifactExport } from './artifact-export.ts'
import type { Artifact } from './artifacts.ts'
import { setActiveUiLocale } from './language.ts'

setActiveUiLocale('zh-Hans')

const artifact = (overrides: Partial<Artifact> = {}): Artifact => ({
  id: 'artifact-1',
  kind: 'example.compare-table',
  title: '书 A 与书 B 对照',
  ownerKind: 'book',
  ownerId: 'book-1',
  revision: '2',
  contentSchemaId: 'example.compare-table',
  contentSchemaVersion: 1,
  content: { rows: [] },
  fallbackMediaType: 'text/markdown',
  fallback: '# 对照\n\n- 观点一',
  provenance: {},
  publication: 'published',
  freshness: 'current',
  pluginId: 'com.example.compare',
  proposalId: 'proposal-1',
  createdAt: Date.UTC(2026, 10, 18, 3, 4, 5),
  updatedAt: Date.UTC(2026, 10, 18, 3, 4, 5),
  ...overrides,
})

test('artifact export keeps provenance headers and fallback body', () => {
  const text = renderArtifactExport(artifact())
  const [title, , origin, owner] = text.split('\n')
  assert.equal(title, '# 书 A 与书 B 对照')
  assert.equal(origin, '> example.compare-table · com.example.compare · v2')
  assert.equal(
    owner,
    `> book · book-1 · ${new Date(Date.UTC(2026, 10, 18, 3, 4, 5)).toISOString()}`,
  )
  assert.ok(text.endsWith('# 对照\n\n- 观点一'))
  assert.ok(!text.includes('来源已更新'))
})

test('artifact export marks stale sources and library ownership', () => {
  const text = renderArtifactExport(
    artifact({
      freshness: 'stale',
      ownerKind: 'library',
      ownerId: null,
      fallbackMediaType: 'text/plain',
    }),
  )
  assert.ok(text.includes('> library · '))
  assert.ok(text.includes('来源已更新，内容可能过期'))
})

test('artifact export extension follows fallback media type', () => {
  assert.equal(artifactExportExtension('text/markdown'), 'md')
  assert.equal(artifactExportExtension('text/plain'), 'txt')
})

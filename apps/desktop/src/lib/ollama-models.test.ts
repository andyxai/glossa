import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GB, formatModelSize, pickLocalModel, recommendModel } from './ollama-models.ts'

test('recommends the largest model that fits memory and disk', () => {
  assert.equal(recommendModel(48 * GB, 300 * GB)?.id, 'qwen3:30b-a3b')
  assert.equal(recommendModel(32 * GB, 300 * GB)?.id, 'qwen3:14b')
  assert.equal(recommendModel(16 * GB, 300 * GB)?.id, 'qwen3:8b')
  assert.equal(recommendModel(8 * GB, 300 * GB)?.id, 'qwen3:1.7b')
})

test('falls back to a smaller model when disk is tight', () => {
  assert.equal(recommendModel(48 * GB, 10 * GB)?.id, 'qwen3:8b')
  assert.equal(recommendModel(48 * GB, 4 * GB)?.id, 'qwen3:4b')
  assert.equal(recommendModel(48 * GB, 1 * GB), null)
})

test('recommends nothing below the minimum memory tier', () => {
  assert.equal(recommendModel(4 * GB, 300 * GB), null)
})

test('formats model sizes in GB and MB', () => {
  assert.equal(formatModelSize(18.56 * GB), '18.6 GB')
  assert.equal(formatModelSize(1.36 * GB), '1.4 GB')
  assert.equal(formatModelSize(520_000_000), '520 MB')
  assert.equal(formatModelSize(0), '未知大小')
})

test('reuses the largest installed model before recommending a download', () => {
  const choice = pickLocalModel({ totalMemoryBytes: 64 * GB, freeDiskBytes: 300 * GB }, [
    { name: 'mimo-v2.6:9b', size: 11.2 * GB, capabilities: ['completion'] },
    { name: 'qwen3.8:27b', size: 19.4 * GB, capabilities: ['completion'] },
    { name: 'embed', size: 0.3 * GB, capabilities: ['embedding'] },
  ])
  assert.equal(choice?.id, 'qwen3.8:27b')
  assert.equal(choice?.installed, true)
  assert.equal(choice?.label, 'qwen3.8:27b')
})

test('keeps catalog labels when the installed model is in the catalog', () => {
  const choice = pickLocalModel({ totalMemoryBytes: 32 * GB, freeDiskBytes: 300 * GB }, [
    { name: 'qwen3:8b', size: 5.23 * GB, capabilities: ['completion'] },
  ])
  assert.equal(choice?.id, 'qwen3:8b')
  assert.equal(choice?.label, 'Qwen3 8B')
  assert.equal(choice?.installed, true)
})

test('recommends a catalog download on a fresh machine', () => {
  const choice = pickLocalModel({ totalMemoryBytes: 64 * GB, freeDiskBytes: 300 * GB }, [])
  assert.equal(choice?.id, 'qwen3:30b-a3b')
  assert.equal(choice?.installed, false)
})

test('ignores installed models too large for memory', () => {
  const choice = pickLocalModel({ totalMemoryBytes: 16 * GB, freeDiskBytes: 300 * GB }, [
    { name: 'huge:70b', size: 40 * GB, capabilities: ['completion'] },
  ])
  assert.equal(choice?.id, 'qwen3:8b')
  assert.equal(choice?.installed, false)
})

test('falls back to any installed model when nothing fits the catalog', () => {
  const choice = pickLocalModel({ totalMemoryBytes: 4 * GB, freeDiskBytes: 300 * GB }, [
    { name: 'tiny:local', size: 1 * GB, capabilities: ['completion'] },
  ])
  assert.equal(choice?.id, 'tiny:local')
  assert.equal(choice?.installed, true)
})

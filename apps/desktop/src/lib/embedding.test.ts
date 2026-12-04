import assert from 'node:assert/strict'
import test from 'node:test'
import {
  EMBEDDING_CONSENT_VERSION,
  OLLAMA_EMBEDDING_MODEL,
  ONNX_EMBEDDING_MODEL_ID,
  ONNX_EMBEDDING_MODEL_VERSION,
  formatBytes,
} from './embedding.ts'

test('embedding constants match the shipped model specs', () => {
  assert.equal(ONNX_EMBEDDING_MODEL_ID, 'multilingual-e5-small')
  assert.equal(ONNX_EMBEDDING_MODEL_VERSION, 'multilingual-e5-small@1.0.0')
  assert.equal(OLLAMA_EMBEDDING_MODEL, 'embeddinggemma-2:270m-nvfp4-text')
  assert.equal(EMBEDDING_CONSENT_VERSION, 1)
})

test('formats model sizes for the settings copy', () => {
  assert.equal(formatBytes(0), '0 MB')
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB')
  assert.equal(formatBytes(118_308_185 + 17_082_730), '129 MB')
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MAX_EXPORT_BYTES,
  assertBinarySize,
  decodeBase64,
  encodeBase64,
  isBinaryTarget,
  renderExportPayload,
  type ExportTarget,
} from './contract.ts'

const base = {
  id: 'test.target',
  label: 'Test',
  extension: 'bin',
} as const

test('纯文本 target 走原路径，不要求 renderBinary', async () => {
  const target: ExportTarget = {
    ...base,
    extension: 'md',
    render: async (bookId) => `book:${bookId ?? 'all'}`,
    count: (content) => (typeof content === 'string' ? content.length : 0),
  }
  assert.equal(isBinaryTarget(target), false)
  const payload = await renderExportPayload(target, null)
  assert.deepEqual(payload, { kind: 'text', content: 'book:all' })
})

test('文本 target 可返回精确条数与跳过行数', async () => {
  const target: ExportTarget = {
    ...base,
    extension: 'csv',
    render: async () => 'unused',
    renderWithCount: async () => ({ content: 'Highlight\n', count: 2, skipped: 1 }),
  }
  const payload = await renderExportPayload(target, 'book-1')
  assert.deepEqual(payload, {
    kind: 'text',
    content: 'Highlight\n',
    count: 2,
    skipped: 1,
  })
})

test('二进制 target 返回 Uint8Array，count 收到字节', async () => {
  const bytes = new Uint8Array(70_000)
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = index % 251
  let counted: string | Uint8Array | null = null
  const target: ExportTarget = {
    ...base,
    binary: true,
    render: async () => '',
    renderBinary: async () => bytes,
    count: (content) => {
      counted = content
      return content instanceof Uint8Array ? content.byteLength : -1
    },
  }
  assert.equal(isBinaryTarget(target), true)
  const payload = await renderExportPayload(target, 'book-1')
  assert.equal(payload.kind, 'binary')
  if (payload.kind !== 'binary') throw new Error('expected binary payload')
  assert.equal(payload.content, bytes)
  assert.equal(target.count?.(payload.content), 70_000)
  assert.equal(counted, bytes)
})

test('encodeBase64 分块编码与 Buffer 解码一致', () => {
  const bytes = new Uint8Array(70_000)
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = (index * 7) % 256
  const encoded = encodeBase64(bytes)
  const decoded = Buffer.from(encoded, 'base64')
  assert.equal(decoded.byteLength, bytes.byteLength)
  assert.deepEqual(decoded, Buffer.from(bytes))
  assert.equal(encodeBase64(new Uint8Array()), '')
})

test('decodeBase64 与 encodeBase64 往返一致，并输出 Uint8Array', () => {
  const bytes = new Uint8Array([0, 1, 2, 127, 128, 255])
  const decoded = decodeBase64(encodeBase64(bytes))
  assert.ok(decoded instanceof Uint8Array)
  assert.deepEqual(decoded, bytes)
  assert.equal(decodeBase64('').length, 0)
})

test('二进制 target 可同时返回条目数，payload 原样带出', async () => {
  const bytes = new Uint8Array([1, 2, 3])
  const target: ExportTarget = {
    ...base,
    binary: true,
    render: async () => '',
    renderBinary: async () => ({ bytes, count: 7 }),
  }
  const payload = await renderExportPayload(target, null)
  assert.equal(payload.kind, 'binary')
  if (payload.kind !== 'binary') throw new Error('expected binary payload')
  assert.equal(payload.content, bytes)
  assert.equal(payload.count, 7)
})

test('binary target 缺少 renderBinary 时明确报错', async () => {
  const target = {
    ...base,
    binary: true,
    render: async () => 'fallback',
  } as ExportTarget
  await assert.rejects(renderExportPayload(target, null), /renderBinary/)
})

test('renderBinary 返回非 Uint8Array 时拒绝', async () => {
  const target = {
    ...base,
    binary: true,
    render: async () => '',
    renderBinary: async () => 'not bytes' as unknown as Uint8Array,
  } as ExportTarget
  await assert.rejects(renderExportPayload(target, null), /Uint8Array/)
})

test('超限检查同时给出 MiB 上限', () => {
  assert.doesNotThrow(() => assertBinarySize(new Uint8Array(4), 4))
  assert.throws(() => assertBinarySize(new Uint8Array(5), 4), /0 MiB/)
  assert.equal(MAX_EXPORT_BYTES, 64 * 1024 * 1024)
})

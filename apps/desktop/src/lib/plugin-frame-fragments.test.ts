import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  chunkMessage,
  createFrameReassembler,
  FRAME_CHUNK_CHARS,
  FRAME_CHUNK_FEATURE,
  FRAME_CHUNK_TIMEOUT_MS,
  FRAME_CHUNK_TYPE,
  MAX_FRAME_CHUNK_CHARS,
  MAX_FRAME_CHUNKS,
  parseFrameFeatures,
  shouldChunkMessage,
  supportsFrameChunk,
} from './plugin-frame-fragments.ts'
import { MAX_FRAME_MESSAGE_CHARS } from './plugin-frame-limits.ts'

const bigText = (chars: number): string => '译'.repeat(chars)

const messageOf = (text: string) => ({
  channel: 'glossa.frame/v1',
  type: 'tool.result',
  nonce: 'nonce-1',
  id: 'tool-1',
  ok: true,
  result: { text },
})

/** 按给定顺序把分片喂进重组器，返回最后一次的结果。 */
const feed = (
  reassembler: ReturnType<typeof createFrameReassembler>,
  frames: ReturnType<typeof chunkMessage>,
  order: number[] = frames.map((_, index) => index),
) => {
  let outcome = reassembler.accept(frames[order[0]])
  for (const index of order.slice(1)) {
    outcome = reassembler.accept(frames[index])
  }
  return outcome
}

test('超过 256KB 的 tool.result 分片后能按原文重组', () => {
  const original = messageOf(bigText(300 * 1024))
  const serialized = JSON.stringify(original)
  assert.ok(serialized.length > MAX_FRAME_MESSAGE_CHARS)

  const frames = chunkMessage(serialized, 'transfer-1')
  assert.ok(frames.length > 1)
  for (const frame of frames) {
    assert.deepStrictEqual(Object.keys(frame).sort(), [
      'chunk',
      'index',
      'total',
      'transferId',
      'type',
    ])
    assert.equal(frame.type, FRAME_CHUNK_TYPE)
    assert.equal(frame.transferId, 'transfer-1')
    assert.equal(frame.total, frames.length)
    assert.ok(frame.chunk.length <= FRAME_CHUNK_CHARS)
  }
  assert.equal(frames.map((frame) => frame.index).join(','), frames.map((_, i) => i).join(','))
  assert.equal(frames.map((frame) => frame.chunk).join(''), serialized)

  const reassembler = createFrameReassembler()
  const outcome = feed(reassembler, frames)
  assert.equal(outcome.status, 'complete')
  if (outcome.status !== 'complete') return
  assert.equal(outcome.transferId, 'transfer-1')
  assert.equal(outcome.payload, serialized)
  assert.deepStrictEqual(JSON.parse(outcome.payload), original)
  assert.equal(reassembler.pending(), 0)
})

test('乱序到达的分片按 index 重组', () => {
  const text = bigText(FRAME_CHUNK_CHARS * 2)
  const serialized = JSON.stringify(messageOf(text))
  const frames = chunkMessage(serialized, 'transfer-2')
  assert.equal(frames.length, 3)

  const reassembler = createFrameReassembler()
  const first = reassembler.accept(frames[2])
  assert.equal(first.status, 'pending')
  assert.equal(reassembler.accept(frames[0]).status, 'pending')
  const outcome = reassembler.accept(frames[1])
  assert.equal(outcome.status, 'complete')
  if (outcome.status !== 'complete') return
  assert.deepStrictEqual(JSON.parse(outcome.payload), messageOf(text))
  assert.equal(reassembler.pending(), 0)
})

test('缺片超时后清理未完成传输', () => {
  let clock = 1_000
  const reassembler = createFrameReassembler({ now: () => clock })
  const serialized = JSON.stringify(messageOf(bigText(FRAME_CHUNK_CHARS * 2)))
  const frames = chunkMessage(serialized, 'transfer-3')
  assert.equal(frames.length, 3)

  assert.equal(reassembler.accept(frames[0]).status, 'pending')
  assert.equal(reassembler.accept(frames[1]).status, 'pending')
  assert.equal(reassembler.pending(), 1)

  clock += FRAME_CHUNK_TIMEOUT_MS - 1
  assert.deepStrictEqual(reassembler.sweep(), [])
  assert.equal(reassembler.pending(), 1)

  clock += 2
  assert.deepStrictEqual(reassembler.sweep(), ['transfer-3'])
  assert.equal(reassembler.pending(), 0)

  // 超时后迟到的分片会开一条新的未完成传输，而不是拼出错误结果。
  const late = reassembler.accept(frames[2])
  assert.equal(late.status, 'pending')
  assert.equal(reassembler.pending(), 1)
})

test('重复分片：内容相同忽略，内容不同报错并丢弃传输', () => {
  const serialized = JSON.stringify(messageOf(bigText(FRAME_CHUNK_CHARS)))
  const frames = chunkMessage(serialized, 'transfer-4')
  assert.equal(frames.length, 2)

  const reassembler = createFrameReassembler()
  assert.equal(reassembler.accept(frames[0]).status, 'pending')
  assert.equal(reassembler.accept(frames[0]).status, 'duplicate')
  assert.equal(reassembler.pending(), 1)

  const conflict = reassembler.accept({ ...frames[0], chunk: `${frames[0].chunk}tampered` })
  assert.equal(conflict.status, 'error')
  if (conflict.status !== 'error') return
  assert.equal(conflict.reason, 'conflict')
  assert.equal(reassembler.pending(), 0)

  // 冲突后传输已丢弃，补齐剩下的分片不会拼出结果。
  const after = reassembler.accept(frames[1])
  assert.equal(after.status, 'pending')
})

test('分片总长度超过上限时报错并清理', () => {
  const reassembler = createFrameReassembler({ maxChars: 200 })
  const frames = chunkMessage('x'.repeat(300), 'transfer-5', 60)
  assert.equal(frames.length, 5)

  const outcomes = frames.slice(0, 4).map((frame) => reassembler.accept(frame))
  assert.deepStrictEqual(
    outcomes.map((outcome) => outcome.status),
    ['pending', 'pending', 'pending', 'error'],
  )
  const last = outcomes[3]
  assert.equal(last.status, 'error')
  if (last.status !== 'error') return
  assert.equal(last.reason, 'too-large')
  assert.equal(reassembler.pending(), 0)
})

test('畸形分片按协议错误返回', () => {
  const reassembler = createFrameReassembler()
  const base = { type: FRAME_CHUNK_TYPE, transferId: 't', index: 0, total: 1, chunk: '{}' }
  const cases: unknown[] = [
    null,
    [],
    { ...base, type: 'frame.other' },
    { ...base, transferId: '' },
    { ...base, index: -1 },
    { ...base, index: 1, total: 1 },
    { ...base, total: 0 },
    { ...base, total: MAX_FRAME_CHUNKS + 1 },
    { ...base, chunk: 42 },
  ]
  for (const frame of cases) {
    const outcome = reassembler.accept(frame)
    assert.equal(outcome.status, 'error', JSON.stringify(frame))
    if (outcome.status !== 'error') continue
    assert.equal(outcome.reason, 'malformed')
  }
  assert.equal(reassembler.pending(), 0)
})

test('并发未完成传输超过上限时拒绝新传输', () => {
  const reassembler = createFrameReassembler({ maxPending: 1 })
  const serialized = JSON.stringify(messageOf(bigText(FRAME_CHUNK_CHARS)))
  const first = chunkMessage(serialized, 'transfer-a')
  const second = chunkMessage(serialized, 'transfer-b')
  assert.equal(reassembler.accept(first[0]).status, 'pending')
  const overflow = reassembler.accept(second[0])
  assert.equal(overflow.status, 'error')
  if (overflow.status !== 'error') return
  assert.equal(overflow.reason, 'overflow')
  assert.equal(reassembler.pending(), 1)
  assert.equal(reassembler.accept(first[1]).status, 'complete')
})

test('只有对端声明 chunk 且超过上限才分片', () => {
  const oversized = 'x'.repeat(MAX_FRAME_MESSAGE_CHARS + 1)
  const within = 'x'.repeat(MAX_FRAME_MESSAGE_CHARS)

  assert.equal(supportsFrameChunk([FRAME_CHUNK_FEATURE]), true)
  assert.equal(supportsFrameChunk(['other', FRAME_CHUNK_FEATURE]), true)
  assert.equal(supportsFrameChunk(undefined), false)
  assert.equal(supportsFrameChunk(null), false)
  assert.equal(supportsFrameChunk([]), false)
  assert.equal(supportsFrameChunk(['other']), false)
  assert.equal(supportsFrameChunk('chunk'), false)

  assert.equal(shouldChunkMessage(oversized, MAX_FRAME_MESSAGE_CHARS, [FRAME_CHUNK_FEATURE]), true)
  // 老插件没有声明：超限消息保持原样，仍由接收方按原上限拒绝。
  assert.equal(shouldChunkMessage(oversized, MAX_FRAME_MESSAGE_CHARS, undefined), false)
  assert.equal(shouldChunkMessage(oversized, MAX_FRAME_MESSAGE_CHARS, []), false)
  // 未超过上限不分片。
  assert.equal(shouldChunkMessage(within, MAX_FRAME_MESSAGE_CHARS, [FRAME_CHUNK_FEATURE]), false)
  // 超过重组总上限时分片没有意义。
  assert.equal(
    shouldChunkMessage('x'.repeat(MAX_FRAME_CHUNK_CHARS + 1), MAX_FRAME_MESSAGE_CHARS, [
      FRAME_CHUNK_FEATURE,
    ]),
    false,
  )
})

test('reset 与 clear 丢弃未完成传输', () => {
  const serialized = JSON.stringify(messageOf(bigText(FRAME_CHUNK_CHARS * 2)))
  const frames = chunkMessage(serialized, 'transfer-6')
  const reassembler = createFrameReassembler()
  reassembler.accept(frames[0])
  reassembler.clear('transfer-6')
  assert.equal(reassembler.pending(), 0)

  reassembler.accept(frames[0])
  reassembler.accept({ ...frames[1], transferId: 'transfer-7' })
  assert.equal(reassembler.pending(), 2)
  reassembler.reset()
  assert.equal(reassembler.pending(), 0)
})

test('能力声明只接受非空字符串并去重', () => {
  assert.deepStrictEqual(parseFrameFeatures(['chunk', 'chunk', '', 42, null]), ['chunk'])
  assert.deepStrictEqual(parseFrameFeatures(undefined), [])
  assert.deepStrictEqual(parseFrameFeatures({ 0: 'chunk' }), [])
})

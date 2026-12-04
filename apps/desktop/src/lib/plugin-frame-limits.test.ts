import { strictEqual } from 'node:assert'
import { test } from 'node:test'
import {
  frameMessageLimit,
  MAX_FRAME_EXPORT_CHARS,
  MAX_FRAME_MESSAGE_CHARS,
} from './plugin-frame-limits.ts'

test('只有导出结果放宽帧消息上限', () => {
  strictEqual(frameMessageLimit('provider.result', 'export.target'), MAX_FRAME_EXPORT_CHARS)
  strictEqual(frameMessageLimit('provider.result', 'action.lookup'), MAX_FRAME_MESSAGE_CHARS)
  strictEqual(frameMessageLimit('request', 'export.target'), MAX_FRAME_MESSAGE_CHARS)
  strictEqual(frameMessageLimit(undefined, undefined), MAX_FRAME_MESSAGE_CHARS)
})

test('导出上限按 base64 膨胀留出信封余量', () => {
  strictEqual(MAX_FRAME_MESSAGE_CHARS, 256 * 1024)
  strictEqual(MAX_FRAME_EXPORT_CHARS >= Math.ceil((64 * 1024 * 1024 * 4) / 3), true)
})

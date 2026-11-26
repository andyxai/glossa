import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createPdfAnchorLocator,
  createTxtAnchorLocator,
  normalizeNodeText,
  pdfPageOfAnchor,
} from './anchors.ts'
import { normalizeChapterText } from './chapters.ts'

test('normalizeNodeText 与章节正文归一化同口径', () => {
  const raw = '  甲\r\n乙\u00a0丙\u0000\n'
  const normalized = normalizeNodeText(raw)
  assert.equal(normalized.text, '  甲\n乙 丙\n')
  assert.equal(normalizeChapterText(raw), normalized.text.trim())
  assert.deepEqual(normalized.rawIndexes, [0, 1, 2, 4, 5, 6, 7, 9])
})

test('TXT 锚点落到章节内万分比位置', () => {
  const anchorAt = createTxtAnchorLocator([100, 250])
  assert.equal(anchorAt(0, 0), 'txt::0::0')
  assert.equal(anchorAt(0, 50), 'txt::0::5000')
  assert.equal(anchorAt(1, 25), 'txt::1::1000')
  assert.equal(anchorAt(1, 9999), 'txt::1::10000')
  assert.equal(anchorAt(9, 10), 'txt::9::0')
})

test('PDF 锚点可往返解析为页索引', () => {
  const anchorAt = createPdfAnchorLocator()
  assert.equal(anchorAt(4, 0), 'pdf::4')
  assert.equal(pdfPageOfAnchor('pdf::4'), 4)
  assert.equal(pdfPageOfAnchor('pdf::4::0-100-200-300'), null)
  assert.equal(pdfPageOfAnchor('txt::1::0'), null)
})

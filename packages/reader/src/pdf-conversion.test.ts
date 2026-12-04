import assert from 'node:assert/strict'
import test from 'node:test'
import { pdfPagesToMarkdown } from './pdf-conversion.ts'

const line = (text: string, y: number) => ({ text, x: 72, y, end: 300, size: 12 })

test('reflows Chinese paragraphs, skips repeating margins, and preserves a chapter after a missing text layer', () => {
  const page = (lines: ReturnType<typeof line>[]) => ({
    height: 800,
    lines: [line('Running header', 18), ...lines, line('Page 1', 785)],
  })
  const result = pdfPagesToMarkdown(
    [
      page([line('第一段跨行', 120), line('接续正文。', 136), line('第二段。', 180)]),
      { height: 800, lines: [] },
      page([line('1. numbered-looking text', 120)]),
      page([line('Last page.', 120)]),
    ],
    new Map([[1, '第二章']]),
  )
  assert.equal(result.pagesWithoutText, 1)
  assert.equal(
    result.markdown,
    '第一段跨行接续正文。\n\n第二段。\n\n# 第二章\n\n1\\. numbered-looking text\n\nLast page.\n',
  )
})

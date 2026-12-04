import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  extractEpubChapters,
  extractPdfChapters,
  extractTxtChapters,
  normalizeChapterText,
} from './chapters.ts'
import { previewTxt } from './txt.ts'

test('TXT preview localizes generated labels and preserves original headings', () => {
  const buffer = (text: string) => new TextEncoder().encode(text).buffer
  const chapterLabels = {
    body: '본문',
    preface: '머리말',
    section: (number: number) => `제${number}절`,
  }
  assert.deepEqual(previewTxt(buffer('Text'), { chapterLabels }).chapters, ['본문'])
  assert.deepEqual(
    previewTxt(buffer('Text\fMore'), { splitRule: 'formfeed', chapterLabels }).chapters,
    ['제1절', '제2절'],
  )
  assert.deepEqual(
    previewTxt(buffer('Prefatory text\n第一章 正文\nParagraph\n第二章 原文\nMore text'), {
      chapterLabels,
    }).chapters,
    ['머리말', '第一章 正文', '第二章 原文'],
  )
  assert.deepEqual(previewTxt(buffer('Text')).chapters, ['正文'])
})

test('normalizeChapterText 统一换行与空白', () => {
  assert.equal(normalizeChapterText('a\r\nb\r\n\r\nc\u00a0d\u0000'), 'a\nb\n\nc d')
  assert.equal(normalizeChapterText(undefined), '')
})

test('extractEpubChapters 保留节序号、TOC 标签与隐藏流', async () => {
  const book = {
    toc: [{ label: '第二章', href: 'ch2.xhtml' }],
    resolveHref: (href: string) => ({ index: href === 'ch2.xhtml' ? 1 : 0 }),
    sections: [
      {
        id: 'ch1.xhtml',
        linear: 'no',
        createDocument: async () => ({ body: { textContent: '封面' } }),
      },
      {
        id: 'ch2.xhtml',
        linear: 'yes',
        createDocument: async () => ({ body: { textContent: '正文 内容' } }),
      },
      {
        id: 'ch3.xhtml',
        createDocument: async () => {
          throw new Error('坏节')
        },
      },
    ],
  }

  const chapters = await extractEpubChapters(book)
  assert.deepEqual(
    chapters.map(({ idx, label, href, text, hiddenFlow }) => ({
      idx,
      label,
      href,
      text,
      hiddenFlow,
    })),
    [
      { idx: 0, label: '第 1 节', href: 'ch1.xhtml', text: '封面', hiddenFlow: true },
      { idx: 1, label: '第二章', href: 'ch2.xhtml', text: '正文 内容', hiddenFlow: false },
      { idx: 2, label: '第 3 节', href: 'ch3.xhtml', text: '', hiddenFlow: false },
    ],
  )
})

test('extractTxtChapters 按顺序编号', () => {
  const chapters = extractTxtChapters([
    { label: '一', href: '0', body: '第一段\n第二段' },
    { label: '二', href: '1', body: '内容' },
  ])
  assert.equal(chapters[0].idx, 0)
  assert.equal(chapters[1].idx, 1)
  assert.equal(chapters[0].text, '第一段\n第二段')
})

test('extractPdfChapters 遇到坏页仍保留页码', async () => {
  const book = { pdf: { numPages: 3 } }
  const chapters = await extractPdfChapters(book, async (index) => {
    if (index === 1) throw new Error('无文本层')
    return `第${index + 1}页`
  })
  assert.deepEqual(
    chapters.map((chapter) => chapter.idx),
    [0, 1, 2],
  )
  assert.deepEqual(
    chapters.map((chapter) => chapter.text),
    ['第1页', '', '第3页'],
  )
  assert.equal(chapters[2].href, 'page:3')
})

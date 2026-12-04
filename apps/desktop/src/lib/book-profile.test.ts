import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MIN_KNOWLEDGE_CHARS,
  applyTextProbe,
  deriveCapabilities,
  mergeProfile,
  originFor,
  profileFor,
  type BookOrigin,
} from './book-profile.ts'

const capsFor = (origin: BookOrigin, format?: string) =>
  deriveCapabilities(profileFor(origin), origin, {
    textChars: MIN_KNOWLEDGE_CHARS,
    format,
  })

/** 转成 EPUB 后由 foliate 提供 profile，origin 仍记原格式。 */
const convertedCapsFor = (origin: BookOrigin) =>
  deriveCapabilities(profileFor('epub'), origin, {
    textChars: MIN_KNOWLEDGE_CHARS,
    format: 'epub',
  })

test('native formats fall back to their own origin', () => {
  assert.equal(originFor('epub'), 'epub')
  assert.equal(originFor('pdf'), 'pdf')
  assert.equal(originFor('txt'), 'txt')
  assert.equal(originFor('md'), 'markdown')
  assert.equal(originFor('markdown'), 'markdown')
  assert.equal(originFor('html'), 'html')
  assert.equal(originFor('htm'), 'html')
  assert.equal(originFor('docx'), 'docx')
  assert.equal(originFor('pdf', 'image-book'), 'image-book')
  assert.equal(originFor('epub', 'docx'), 'docx')
  assert.equal(originFor('epub', 'markdown-folder'), 'markdown-folder')
  assert.equal(originFor('epub', 'unknown'), 'epub')
  assert.equal(originFor('epub', null), 'epub')
})

test('reflow text books share reading actions', () => {
  for (const origin of ['epub', 'markdown', 'markdown-folder', 'html', 'docx'] as const) {
    const caps = capsFor(origin)
    assert.equal(caps.zoom, false, `${origin} zoom`)
    assert.equal(caps.search, true, `${origin} search`)
    assert.equal(caps.textSelection, true, `${origin} textSelection`)
    assert.equal(caps.regionSelection, false, `${origin} regionSelection`)
    assert.equal(caps.pageNote, false, `${origin} pageNote`)
    assert.equal(caps.chapterCheck, true, `${origin} chapterCheck`)
    assert.equal(caps.knowledge, true, `${origin} knowledge`)
    assert.equal(caps.stablePage, 'computed', `${origin} stablePage`)
    assert.equal(caps.skipChapterExtraction, false, `${origin} skipChapterExtraction`)
  }
})

test('long-tail foliate formats map to their origins', () => {
  assert.equal(originFor('mobi'), 'mobi')
  assert.equal(originFor('azw'), 'mobi')
  assert.equal(originFor('azw3'), 'mobi')
  assert.equal(originFor('fb2'), 'fb2')
  assert.equal(originFor('fbz'), 'fb2')
  assert.equal(originFor('cbz'), 'cbz')
})

test('mobi and fb2 share reflow text book capabilities', () => {
  for (const [origin, format] of [
    ['mobi', 'mobi'],
    ['mobi', 'azw3'],
    ['fb2', 'fb2'],
    ['fb2', 'fbz'],
  ] as const) {
    const caps = capsFor(origin, format)
    assert.equal(caps.typography, true, `${format} typography`)
    assert.equal(caps.columns, true, `${format} columns`)
    assert.equal(caps.flow, true, `${format} flow`)
    assert.equal(caps.customCss, true, `${format} customCss`)
    assert.equal(caps.search, true, `${format} search`)
    assert.equal(caps.chapterCheck, true, `${format} chapterCheck`)
    assert.equal(caps.knowledge, true, `${format} knowledge`)
    assert.equal(caps.zoom, false, `${format} zoom`)
  }
})

test('cbz is a fixed read-only comic book', () => {
  const caps = capsFor('cbz')
  assert.equal(caps.typography, false)
  assert.equal(caps.search, false)
  assert.equal(caps.textSelection, false)
  assert.equal(caps.regionSelection, false)
  assert.equal(caps.pageNote, false)
  assert.equal(caps.zoom, false)
  assert.equal(caps.pageJump, false)
  assert.equal(caps.chapterCheck, false)
  assert.equal(caps.knowledge, false)
  assert.equal(caps.stablePage, 'page')
  assert.equal(caps.skipChapterExtraction, true)
})

test('native documents keep author styles and drop epub-only layout switches', () => {
  const markdown = capsFor('markdown', 'md')
  assert.equal(markdown.typography, true)
  assert.equal(markdown.columns, false)
  assert.equal(markdown.flow, false)
  assert.equal(markdown.customCss, false)

  for (const [origin, format] of [
    ['html', 'html'],
    ['docx', 'docx'],
  ] as const) {
    const caps = capsFor(origin, format)
    assert.equal(caps.typography, false, `${format} typography`)
    assert.equal(caps.columns, false, `${format} columns`)
    assert.equal(caps.flow, false, `${format} flow`)
    assert.equal(caps.customCss, false, `${format} customCss`)
    assert.equal(caps.search, true, `${format} search`)
  }
})

test('converted epub regains full epub layout capabilities', () => {
  for (const origin of ['markdown', 'html', 'docx'] as const) {
    const caps = convertedCapsFor(origin)
    assert.equal(caps.typography, true, `${origin} typography`)
    assert.equal(caps.columns, true, `${origin} columns`)
    assert.equal(caps.flow, true, `${origin} flow`)
    assert.equal(caps.customCss, true, `${origin} customCss`)
  }
})

test('txt keeps typography but drops epub-only layout switches', () => {
  const caps = capsFor('txt')
  assert.equal(caps.typography, true)
  assert.equal(caps.columns, false)
  assert.equal(caps.flow, false)
  assert.equal(caps.customCss, false)
  assert.equal(caps.chapterCheck, true)
})

test('text pdf enables zoom, region annotations and page numbers', () => {
  const caps = capsFor('pdf')
  assert.equal(caps.typography, false)
  assert.equal(caps.zoom, true)
  assert.equal(caps.spread, true)
  assert.equal(caps.pageJump, true)
  assert.equal(caps.search, true)
  assert.equal(caps.lookup, true)
  assert.equal(caps.regionSelection, true)
  assert.equal(caps.pageNote, true)
  assert.equal(caps.chapterCheck, false)
  assert.equal(caps.stablePage, 'page')
})

test('image book keeps only reading and annotation actions', () => {
  const caps = capsFor('image-book')
  assert.equal(caps.search, false)
  assert.equal(caps.textSelection, false)
  assert.equal(caps.lookup, false)
  assert.equal(caps.translate, false)
  assert.equal(caps.ask, false)
  assert.equal(caps.quiz, false)
  assert.equal(caps.explain, false)
  assert.equal(caps.chapterCheck, false)
  assert.equal(caps.knowledge, false)
  assert.equal(caps.assistantBookScope, false)
  assert.equal(caps.regionSelection, true)
  assert.equal(caps.pageNote, true)
  assert.equal(caps.zoom, true)
  assert.equal(caps.pageJump, true)
  assert.equal(caps.skipChapterExtraction, true)
})

test('partial text pdf keeps actions but warns through capability value', () => {
  const profile = applyTextProbe(profileFor('pdf'), 'pdf', 'partial')
  const caps = deriveCapabilities(profile, 'pdf')
  assert.equal(caps.search, true)
  assert.equal(caps.lookup, true)
  assert.equal(caps.chapterCheck, false)
})

test('probe cannot re-enable text on image book', () => {
  const profile = applyTextProbe(profileFor('image-book'), 'image-book', 'full')
  assert.equal(profile.text, 'none')
})

test('image origin overrides an optimistic pdf provider profile', () => {
  const merged = mergeProfile(profileFor('pdf'), 'image-book')
  assert.equal(merged.text, 'none')
  assert.equal(merged.selection, 'region')
  assert.equal(merged.toc, false)
})

test('knowledge requires enough extracted text when size is known', () => {
  const profile = profileFor('epub')
  const short = deriveCapabilities(profile, 'epub', { textChars: MIN_KNOWLEDGE_CHARS - 1 })
  assert.equal(short.knowledge, false)
  assert.equal(short.assistantBookScope, false)
  const enough = deriveCapabilities(profile, 'epub', { textChars: MIN_KNOWLEDGE_CHARS })
  assert.equal(enough.knowledge, true)
  assert.equal(enough.assistantBookScope, true)
})

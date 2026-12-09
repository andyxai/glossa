import assert from 'node:assert/strict'
import test from 'node:test'
import {
  orderVerticalPage,
  orderedOcrBlocks,
  prepareReviewedBlocks,
  readOcrPages,
  resolveCrop,
  type OcrBlock,
} from './ocr-review.ts'

const ref = ($ref: string) => ({ $ref })
const region = (page_no: number, b: number, t: number, l = 10, r = 50) => ({
  page_no,
  bbox: { l, r, b, t, coord_origin: 'BOTTOMLEFT' },
})

test('normalized OCR batches retain original page numbers and original-page crop coordinates', () => {
  const caption: OcrBlock = {
    id: '3:paddle:1',
    kind: 'caption',
    text: '图一',
    level: 0,
    region: [0.1, 0.75, 0.3, 0.8],
  }
  const picture: OcrBlock = {
    id: '3:paddle:0',
    kind: 'picture',
    text: '',
    level: 0,
    region: [0.1, 0.3, 0.8, 0.7],
  }
  const pages = readOcrPages(
    { schema_name: 'GlossaOcrPagesV1', pages: { 3: { blocks: [picture, caption] } } },
    4,
  )
  assert.deepEqual(pages[2], { number: 3, blocks: [picture, caption] })
  assert.deepEqual(pages[0], { number: 1, blocks: [] })
  assert.deepEqual(pages[3], { number: 4, blocks: [] })
})

test('Docling pages retain source order, digitized text slices and linked captions', () => {
  const pages = readOcrPages(
    {
      pages: { 1: { size: { width: 100, height: 200 } }, 2: { size: { width: 100, height: 200 } } },
      body: {
        self_ref: '#/body',
        children: [
          ref('#/page-number'),
          ref('#/heading'),
          ref('#/picture'),
          ref('#/caption'),
          ref('#/paragraph'),
        ],
      },
      texts: [
        {
          self_ref: '#/page-number',
          label: 'page_header',
          text: '-3-',
          prov: [region(1, 185, 195)],
        },
        {
          self_ref: '#/heading',
          label: 'section_header',
          text: '第一章',
          level: 2,
          prov: [region(1, 160, 180)],
        },
        { self_ref: '#/caption', label: 'text', text: '图一', prov: [region(1, 75, 85)] },
        {
          self_ref: '#/paragraph',
          label: 'text',
          text: '🌿甲乙',
          prov: [
            { ...region(1, 40, 60), charspan: [0, 2] },
            { ...region(2, 160, 180), charspan: [2, 3] },
          ],
        },
      ],
      pictures: [
        {
          self_ref: '#/picture',
          label: 'picture',
          captions: [ref('#/caption')],
          prov: [region(1, 90, 130)],
        },
      ],
    },
    2,
  )

  const [pageNumber, heading, figure, caption, paragraph] = pages[0].blocks
  assert.equal(pageNumber.excluded, true)
  assert.deepEqual(orderedOcrBlocks(pages[0]), [heading, figure, caption, paragraph])
  assert.deepEqual(
    orderedOcrBlocks({ ...pages[0], blocks: [{ ...pageNumber, excluded: false }, heading] }),
    [{ ...pageNumber, excluded: false }, heading],
  )
  assert.equal(heading.level, 2)
  assert.deepEqual(
    figure.region?.map((value) => Math.round(value * 100)),
    [10, 35, 50, 55],
  )
  assert.equal(caption.captionOf, figure.id)
  assert.equal(caption.kind, 'caption')
  assert.equal(paragraph.text, '🌿甲')
  assert.equal(pages[1].blocks[0].text, '乙')

  assert.deepEqual(
    orderedOcrBlocks({ ...pages[0], blocks: [caption, heading, figure, paragraph] }),
    [heading, figure, caption, paragraph],
  )
  assert.deepEqual(
    orderedOcrBlocks({ ...pages[0], blocks: [{ ...figure, excluded: true }, caption] }),
    [caption],
  )
})

test('crop edits stay on the source page without producing a zero-area image', () => {
  assert.deepEqual(resolveCrop(-1, 0.5, 2, -1), [0, 0.5, 1, 0.505])
  assert.deepEqual(resolveCrop(1, 1, 1, 1), [0.995, 0.995, 1, 1])
})

test('vertical reading order keeps headings and places right-column text before the left', () => {
  const heading: OcrBlock = { id: 'h', kind: 'heading', text: '序', level: 1, region: null }
  const left: OcrBlock = {
    id: 'l',
    kind: 'paragraph',
    text: '左欄',
    level: 0,
    region: [0.3, 0.2, 0.35, 0.8],
  }
  const right: OcrBlock = {
    id: 'r',
    kind: 'paragraph',
    text: '右欄',
    level: 0,
    region: [0.8, 0.2, 0.85, 0.8],
  }
  assert.deepEqual(orderVerticalPage({ number: 3, blocks: [heading, left, right] }).blocks, [
    heading,
    right,
    left,
  ])
})

test('export joins a corrected paragraph across pages without inserting CJK whitespace', async () => {
  const one: OcrBlock = { id: 'one', kind: 'paragraph', text: '跨頁', level: 0, region: null }
  const two: OcrBlock = { ...one, id: 'two', text: '文字', joinPrevious: true }
  const blocks = await prepareReviewedBlocks(
    [
      { number: 1, blocks: [one] },
      { number: 2, blocks: [two] },
    ],
    async () => '',
    (kind) => kind,
  )
  assert.deepEqual(blocks, [{ kind: 'text', text: '跨頁文字', level: 0 }])
})

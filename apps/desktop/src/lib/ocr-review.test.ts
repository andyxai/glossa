import assert from 'node:assert/strict'
import test from 'node:test'
import { orderedOcrBlocks, readOcrPages, resolveCrop } from './ocr-review.ts'

const ref = ($ref: string) => ({ $ref })
const region = (page_no: number, b: number, t: number, l = 10, r = 50) => ({
  page_no,
  bbox: { l, r, b, t, coord_origin: 'BOTTOMLEFT' },
})

test('Docling pages retain source order, digitized text slices and linked captions', () => {
  const pages = readOcrPages(
    {
      pages: { 1: { size: { width: 100, height: 200 } }, 2: { size: { width: 100, height: 200 } } },
      body: {
        self_ref: '#/body',
        children: [ref('#/heading'), ref('#/picture'), ref('#/caption'), ref('#/paragraph')],
      },
      texts: [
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

  const [heading, figure, caption, paragraph] = pages[0].blocks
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

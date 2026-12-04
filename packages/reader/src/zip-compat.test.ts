import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { zipSync } from 'fflate'

test('reads a ZIP book on runtimes that lack the native raw DEFLATE codec', async () => {
  Object.assign(globalThis, {
    HTMLElement: class {},
    customElements: { define() {} },
    NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4, SHOW_CDATA_SECTION: 8 },
    DecompressionStream: class {
      constructor() {
        throw new TypeError('Unsupported compression format: deflate-raw')
      }
    },
  })

  const { makeBook } = await import('../vendor/foliate-js/view.js')
  const cover = randomBytes(140 * 1024)
  const archive = zipSync({ '01.png': cover }, { level: 6 })
  assert.ok(archive.byteLength > 2 * 65536)

  const book = await makeBook(new File([archive], 'offline-sample.cbz'))
  const decoded = await book.getCover()
  assert.deepEqual(Buffer.from(await decoded.arrayBuffer()), cover)
})

import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

const MAX_RANGE_BYTES = 1024 * 1024
const MAX_PREVIEW_BYTES = 12 * MAX_RANGE_BYTES

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

export async function renderPdfThumbnail(
  length: number,
  read: (offset: number, length: number) => Promise<ArrayBuffer>,
  signal: AbortSignal,
): Promise<Blob | null> {
  if (length <= 0 || signal.aborted) return null
  const transport = new pdfjs.PDFDataRangeTransport(length, new Uint8Array(), true)
  const assets = new URL('pdfjs/', document.baseURI)
  let remaining = MAX_PREVIEW_BYTES
  let stopReading = () => {}
  let stopped = false
  transport.requestDataRange = (start, end) => {
    remaining -= end - start
    if (remaining < 0 || start < 0 || end > length || end <= start || stopped) {
      stopReading()
      return
    }
    void (async () => {
      const result = new Uint8Array(end - start)
      for (let offset = start; offset < end && !stopped; offset += MAX_RANGE_BYTES) {
        const count = Math.min(MAX_RANGE_BYTES, end - offset)
        const chunk = await read(offset, count)
        if (chunk.byteLength !== count) throw new Error('Incomplete PDF thumbnail range')
        result.set(new Uint8Array(chunk), offset - start)
      }
      if (!stopped) transport.onDataRange(start, result)
    })().catch(() => stopReading())
  }
  const job = pdfjs.getDocument({
    range: transport,
    cMapUrl: new URL('cmaps/', assets).href,
    standardFontDataUrl: new URL('standard_fonts/', assets).href,
    disableStream: true,
    disableAutoFetch: true,
    isEvalSupported: false,
    maxImageSize: 16_000_000,
  })
  let cleanup: Promise<void> | undefined
  stopReading = () => {
    stopped = true
    cleanup ??= job.destroy().catch(() => undefined)
  }
  signal.addEventListener('abort', stopReading, { once: true })
  const timeout = window.setTimeout(stopReading, 10_000)
  try {
    const pdf = await job.promise
    const page = await pdf.getPage(1)
    const full = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: 320 / Math.max(full.width, full.height) })
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.ceil(viewport.width))
    canvas.height = Math.max(1, Math.ceil(viewport.height))
    const canvasContext = canvas.getContext('2d')
    if (!canvasContext || stopped) return null
    await page.render({ canvas, canvasContext, viewport }).promise
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82))
  } catch {
    return null
  } finally {
    window.clearTimeout(timeout)
    signal.removeEventListener('abort', stopReading)
    stopReading()
    await cleanup
  }
}

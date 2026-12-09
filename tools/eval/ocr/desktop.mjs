import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const run = process.env.GLOSSA_OCR_DESKTOP_RUN
if (!run) throw new Error('Set GLOSSA_OCR_DESKTOP_RUN to the OCR evaluation folder')
const paddle = process.env.GLOSSA_OCR_DESKTOP_ENGINE === 'paddleocr-vl'
const diagramAdvice = process.env.GLOSSA_OCR_DIAGRAM_ADVICE

const customSamples = path.join(run, 'desktop-samples.json')
const usesCustomSamples = existsSync(customSamples)
const names = usesCustomSamples
  ? JSON.parse(readFileSync(customSamples, 'utf8')).map(({ name }) => name)
  : ['english-photo', 'chinese-photo', 'photocopy', 'two-column', 'mixed-layer']
const locale = { locale: 'zh-Hans', settings: { global: { 'ai.onboarding': true } } }
const viewport = { width: 1280, height: 900 }
const fromLibrary = [
  { clickText: { selector: '.app-nav-item', text: '书库' } },
  { waitFor: '.book-card-open' },
]
const correction = '人工校对标记'
const save = (format) => [
  { clickText: { selector: '.dialog-actions button', text: `另存为 ${format}` } },
  { waitFor: '.export-dialog-path' },
]

const fixPhotocopyCaption = [
  { clickText: { selector: '.ocr-blocks button', text: '插图' } },
  { clickText: { selector: '.ocr-review-inspector button', text: '排除内容' } },
  { clickText: { selector: '.ocr-blocks button', text: '上午测量记录' } },
  { assert: [{ id: 'OCR-PHOTOCOPY-CAPTION', kind: 'custom', code: `(() => {
    const kind = document.querySelector('.ocr-block-editor select:has(option[value=caption])')
    kind.value = 'caption'
    kind.dispatchEvent(new Event('change', { bubbles: true }))
    return { ok: true, detail: '排除重叠的多余裁切，将识别文字标为图注' }
  })()` }] },
  { waitFor: '.ocr-block-editor select:has(option[value=""])' },
  { assert: [{ id: 'OCR-PHOTOCOPY-ATTACH', kind: 'custom', code: `(() => {
    const association = document.querySelector('.ocr-block-editor select:has(option[value=""])')
    const table = [...association.options].find(option => option.textContent.includes('表格'))
    association.value = table.value
    association.dispatchEvent(new Event('change', { bubbles: true }))
    return { ok: true, detail: '将低清样本中识别出的图注挂回表格' }
  })()` }] },
]

function reviewScenario(name) {
  const base = path.join(run, 'desktop-previews', name)
  const layout = JSON.parse(readFileSync(`${base}.json`, 'utf8'))
  const previews = usesCustomSamples ? Object.keys(layout.pages).slice(1).flatMap((number) => [
    { assert: [{ id: `OCR-CORPUS-PAGE-${number}`, kind: 'custom', code: `(() => {
      const select = document.querySelector('.ocr-review-selectors select')
      select.value = ${JSON.stringify(number)}
      select.dispatchEvent(new Event('change', { bubbles: true }))
      return { ok: true }
    })()` }] },
    { waitFor: { expr: `document.querySelector('.ocr-source-page img[alt="原始第 ${number} 页"]')?.naturalWidth > 0` } },
    { screenshot: `original-and-review-${number}` },
  ]) : []
  return {
    name: `ocr-desktop-${name}`,
    title: `原生识别结果的桌面校对与另存 ${name}`,
    viewport,
    seed: {
      ...locale,
      books: [{ title: name, format: 'pdf', bytes: readFileSync(`${base}.pdf`, 'base64') }],
      ...(paddle ? { paddleOcrLayout: layout } : { ocrLayout: layout }),
      ...(diagramAdvice ? { diagramStatus: { advice: diagramAdvice, recommendedHardware: true, appleSilicon: true, memoryGib: 32, videoMemoryGib: null } } : {}),
    },
    steps: [
      ...fromLibrary,
      { click: '.card-menu-trigger' },
      { clickText: { selector: '.card-menu-item', text: '转换并另存…' } },
      { assert: [{ id: 'OCR-CORPUS-MODE', kind: 'custom', code: `(() => {
        const method = document.querySelector('.edit-field select:has(option[value=ocr])')
        method.value = 'ocr'
        method.dispatchEvent(new Event('change', { bubbles: true }))
        window.__GLOSSA_DEBUG__.dialog.savePath = '/mock/ocr.epub'
        return { ok: true }
      })()` }] },
      ...(paddle ? [{ assert: [{ id: 'OCR-PADDLE-ENGINE', kind: 'custom', code: `(() => {
        const engine = document.querySelector('.edit-field select:has(option[value=paddleocr-vl])')
        engine.value = 'paddleocr-vl'
        engine.dispatchEvent(new Event('change', { bubbles: true }))
        return { ok: engine.value === 'paddleocr-vl' }
      })()` }] }] : []),
      { clickText: { selector: '.dialog-actions button', text: '识别并预览' } },
      { waitFor: { expr: 'document.querySelector(".ocr-source-page img")?.naturalWidth > 0' } },
      ...(usesCustomSamples ? [] : [
        ...(name === 'photocopy' ? fixPhotocopyCaption : []),
        { clickText: { selector: '.ocr-review-inspector button', text: '添加文字' } },
        { fill: { selector: '.ocr-block-editor textarea', value: correction } },
      ]),
      { screenshot: 'original-and-review' },
      ...previews,
      ...(diagramAdvice ? [
        { waitFor: { expr: `document.querySelector('#ocr-diagram-hint')?.textContent.includes(${JSON.stringify(diagramAdvice === 'unavailable' ? '权重就绪后即可勾选' : diagramAdvice === 'caution' ? '可能较慢' : '可以勾选')})` } },
        { assert: [{ id: 'OCR-EPUB-SVG-DEFAULT', kind: 'custom', code: `(() => {
          const checkbox = document.querySelector('.ocr-diagram-option input')
          return { ok: !checkbox.checked && checkbox.disabled === ${diagramAdvice === 'unavailable'} }
        })()` }] },
        ...(diagramAdvice === 'recommended' ? [{ click: '.ocr-diagram-option input' }] : []),
      ] : []),
      ...save('EPUB'),
      { clickText: { selector: '.dialog-button', text: '继续校对' } },
      { assert: [{ id: 'OCR-CORPUS-SWITCH', kind: 'custom', code: `(() => {
        const format = document.querySelector('.ocr-review-toolbar select:has(option[value=md])')
        format.value = 'md'
        format.dispatchEvent(new Event('change', { bubbles: true }))
        window.__GLOSSA_DEBUG__.dialog.savePath = '/mock/ocr.md'
        return { ok: true }
      })()` }] },
      ...save('Markdown'),
    ],
    checks: [{ id: 'OCR-CORPUS-PAYLOAD', kind: 'custom', code: `(() => {
      const { files, books } = window.__GLOSSA_DEBUG__
      const epub = files['/mock/ocr.epub']
      const markdown = files['/mock/ocr.md']
      const blocks = epub.blocks
      const detail = JSON.stringify(blocks)
      const photocopyCaption = blocks.findIndex(block => block.text?.includes('上午测量记录'))
      const photocopyFixed = ${usesCustomSamples || name !== 'photocopy'} || (blocks[photocopyCaption - 1]?.alt === '表格'
        && blocks.filter(block => block.kind === 'image').length === 2)
      const expectedContent = ${usesCustomSamples}
        ? blocks.some(block => block.kind === 'text' && block.text.trim())
        : blocks.some(block => block.text === ${JSON.stringify(correction)}) && blocks.some(block => block.kind === 'image')
      const vectorized = ${diagramAdvice === 'recommended'}
      const expectedDiagramExport = Boolean(epub.vectorized) === vectorized
        && (!vectorized || epub.blocks.some(block => block.diagram === true))
        && markdown.blocks.every(block => !block.diagram)
      const comparable = JSON.stringify(blocks.map(({ diagram, ...block }) => block))
      const ok = epub.target === 'epub' && markdown.target === 'md' && books().length === 1
        && expectedContent && blocks.every(block => block.kind !== 'image' || block.jpeg.startsWith('/9j/'))
        && comparable === JSON.stringify(markdown.blocks) && photocopyFixed && expectedDiagramExport
      return { ok, detail: ok ? detail : '校对内容、原页裁图或双格式输出不完整' }
    })()` }],
  }
}

function readerScenario(epub) {
  const heading = 'A page with two text sources'
  const searchable = 'This header is stored as searchable text.'
  return {
    name: 'ocr-desktop-epub-reader',
    title: '重新打开原生 OCR EPUB 并验证搜索、字号、目录跳转和文字选择',
    viewport,
    seed: { ...locale, books: [{ title: 'OCR 阅读验收', format: 'epub', bytes: readFileSync(epub, 'base64') }] },
    steps: [
      ...fromLibrary,
      { click: '.book-card-open' },
      { waitForDom: { kind: 'domText', expect: { includes: correction, minChars: 10 } } },
      { waitFor: '[aria-label="书内搜索"]:enabled' },
      { click: '[aria-label="书内搜索"]' },
      { waitFor: '.search-input' },
      { fill: { selector: '.search-input', value: searchable } },
      { waitFor: '.search-hit-text' },
      { assert: [{ id: 'OCR-EPUB-SEARCH', kind: 'text', selector: '.search-hit-text', expect: { includes: searchable } }] },
      { press: { key: 'Escape' } },
      { click: '[aria-label="阅读设置"]' },
      { assert: [{ id: 'OCR-EPUB-SET-FONT', kind: 'custom', code: `(() => {
        const range = document.querySelector('input[aria-label="字号"]')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(range, '25')
        range.dispatchEvent(new Event('input', { bubbles: true }))
        return { ok: true }
      })()` }] },
      { waitForDom: { kind: 'domStyle', expect: { includes: 'font-size: 25px !important' } } },
      { click: '.reading-settings-close' },
      { click: '[aria-label="目录"]' },
      { waitFor: { selector: '.toc-item', min: 3 } },
      { clickText: { selector: '.toc-item', text: heading } },
      { waitForDom: { kind: 'domText', expect: { includes: heading, minChars: 10 } } },
      { assert: [{ id: 'OCR-EPUB-SELECT', kind: 'custom', code: `(() => {
        const doc = document.querySelector('foliate-view').renderer.getContents().find(({ doc }) =>
          doc.body.textContent.includes(${JSON.stringify(searchable)})).doc
        const paragraph = [...doc.querySelectorAll('p')].find(node => node.textContent === ${JSON.stringify(searchable)})
        const range = doc.createRange()
        range.selectNodeContents(paragraph)
        const selected = doc.getSelection()
        selected.removeAllRanges()
        selected.addRange(range)
        doc.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
        return { ok: selected.toString() === ${JSON.stringify(searchable)}, detail: selected.toString() }
      })()` }] },
      { waitFor: '.annotation-toolbar' },
      { screenshot: 'selection-on-ocr-text' },
    ],
    checks: [
      { id: 'OCR-EPUB-TEXT', kind: 'domText', expect: { includes: searchable, minChars: 30 } },
      { id: 'OCR-EPUB-SELECTION-TOOLS', kind: 'count', selector: '.annotation-toolbar' },
    ],
  }
}

export const scenarios = names.map(reviewScenario)
const readerBook = path.join(run, 'desktop-exports', 'mixed-layer', 'mixed-layer.epub')
if (existsSync(readerBook)) scenarios.push(readerScenario(readerBook))

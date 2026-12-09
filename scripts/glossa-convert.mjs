import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  isOcrCrop,
  orderedOcrBlocks,
  orderVerticalPage,
  prepareReviewedBlocks,
  readOcrPages,
} from '../apps/desktop/src/lib/ocr-review.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const renderer = join(root, 'scripts', 'glossa-convert-pdf.py')
const executable = process.platform === 'win32' ? 'glossa-convert-core.exe' : 'glossa-convert-core'
const defaultCore = join(root, 'apps', 'desktop', 'src-tauri', 'target', 'debug', executable)
const formats = ['epub', 'pdf', 'md']
const batchSize = 12
const paddleDirectory = join(homedir(), '.glossa', 'paddleocr-vl')
const paddleVenv = join(paddleDirectory, 'venv')
const paddlePython = join(
  paddleVenv,
  ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']),
)

const help = `Usage: node scripts/glossa-convert.mjs [options] <PDF or image directory>

  --output <directory>     Output directory (required for conversion)
  --formats <epub,pdf,md>  Comma-separated formats (default: all three)
  --pages <first-last>     Process a source-page range and suffix the output names
  --title <title>          Publication title (default: input name)
  --language <tag>         Publication language (default: und)
  --ocr-engine <engine>    docling (default) or paddleocr-vl
  --model-size <size>      RapidOCR PP-OCRv6 tiny, small or medium (default: small)
  --setup-paddleocr       Install the PaddleOCR-VL runtime with uv
  --rtl                    Reorder detected vertical Chinese columns right to left
  --review-only            Save the editable OCR draft and skip publication
  --doctor                 Check the local conversion dependencies
  --dry-run                List planned outputs without processing content
  --json                   Emit JSON progress to stderr and a JSON result to stdout
  --python <executable>    Python with pypdfium2 and Pillow
  --core <executable>      Path to the built glossa-convert-core binary
`

function run(file, args, input) {
  return new Promise((resolveCall, rejectCall) => {
    const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const stdout = []
    const stderr = []
    child.stdout.on('data', (bytes) => stdout.push(bytes))
    child.stderr.on('data', (bytes) => stderr.push(bytes))
    child.on('error', rejectCall)
    child.stdin.on('error', (error) => {
      if (error.code !== 'EPIPE') rejectCall(error)
    })
    child.on('close', (code, signal) => {
      if (code === 0) {
        resolveCall(Buffer.concat(stdout).toString('utf8'))
      } else {
        const detail = Buffer.concat(stderr).toString('utf8').trim()
        rejectCall(new Error(detail || `${basename(file)} exited with ${code ?? signal}`))
      }
    })
    child.stdin.end(input === undefined ? undefined : JSON.stringify(input))
  })
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function writeJson(path, value) {
  const pending = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(pending, JSON.stringify(value), { flag: 'wx' })
    await rename(pending, path)
  } finally {
    await rm(pending, { force: true })
  }
}

async function fingerprint(path) {
  const digest = createHash('sha256')
  for await (const bytes of createReadStream(path)) digest.update(bytes)
  return digest.digest('hex')
}

function parsePages(value, total) {
  if (value === undefined) return [1, total]
  const match = /^(\d+)(?:-(\d+))?$/.exec(value)
  if (!match) throw new Error('Use a page number or a range such as 1-10')
  const first = Number(match[1])
  const last = Number(match[2] ?? match[1])
  if (first < 1 || last < first || last > total)
    throw new Error(`Page range must be within 1-${total}`)
  return [first, last]
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      output: { type: 'string' },
      formats: { type: 'string' },
      pages: { type: 'string' },
      title: { type: 'string' },
      language: { type: 'string' },
      python: { type: 'string' },
      'model-size': { type: 'string' },
      'ocr-engine': { type: 'string' },
      'setup-paddleocr': { type: 'boolean' },
      core: { type: 'string' },
      rtl: { type: 'boolean' },
      json: { type: 'boolean' },
      'review-only': { type: 'boolean' },
      doctor: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    process.stdout.write(help)
    return
  }
  const callCore = async (request) => JSON.parse(await run(values.core ?? defaultCore, [], request))
  if (values['setup-paddleocr']) {
    console.error('Installing the local PaddleOCR-VL runtime…')
    console.log(JSON.stringify(await callCore({ task: 'setup_paddleocr' })))
    return
  }
  const targets = values.formats?.split(',') ?? formats
  const engine = values['ocr-engine'] ?? 'docling'
  if (!['docling', 'paddleocr-vl'].includes(engine))
    throw new Error('Choose docling or paddleocr-vl for --ocr-engine')
  if (engine !== 'docling' && values['model-size'])
    throw new Error('--model-size applies to Docling + RapidOCR')
  const modelSize = values['model-size'] ?? 'small'
  if (!['tiny', 'small', 'medium'].includes(modelSize))
    throw new Error('Choose tiny, small, or medium')
  if (
    targets.some((target) => !formats.includes(target)) ||
    targets.length !== new Set(targets).size
  ) {
    throw new Error('Choose one or more of epub,pdf,md without duplicates')
  }
  const python =
    values.python ??
    process.env.GLOSSA_OCR_PYTHON ??
    (engine === 'paddleocr-vl'
      ? (process.env.GLOSSA_PADDLEOCR_PYTHON ?? paddlePython)
      : process.platform === 'win32'
        ? 'python'
        : 'python3')
  const needsPdf = targets.includes('pdf') && !values['review-only']
  async function check() {
    const dependencies = await callCore({ task: 'doctor', engine })
    let pdfRenderer = true
    try {
      await run(python, ['-c', 'import PIL, pypdfium2'])
    } catch {
      pdfRenderer = false
    }
    const ocrReady = engine === 'docling' ? dependencies.docling : dependencies.paddleocrVl
    const ready = ocrReady && pdfRenderer && (!needsPdf || dependencies.calibre)
    return { ...dependencies, engine, ocrReady, pdfRenderer, ready }
  }
  if (values.doctor) {
    const checks = await check()
    console.log(JSON.stringify(checks))
    if (!checks.ready) process.exitCode = 1
    return
  }
  if (positionals.length !== 1 || !values.output) throw new Error(help)
  const input = resolve(positionals[0])
  const directory = resolve(values.output)
  const inputInfo = await stat(input)
  const photos = inputInfo.isDirectory()
  if (!photos && (!inputInfo.isFile() || extname(input).toLowerCase() !== '.pdf')) {
    throw new Error('Supply a PDF file or a directory of page images')
  }
  const title = values.title || basename(input, photos ? '' : extname(input))
  const stem =
    Array.from(title.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ').trim())
      .slice(0, 70)
      .join('')
      .replace(/[. ]+$/, '') || 'book'
  const outputStem = values.pages ? `${stem}-pages-${values.pages}` : stem
  const plannedPaths = targets.map((format) => join(directory, `${outputStem}.${format}`))
  if (values['dry-run']) {
    if (values.pages) parsePages(values.pages, Number.MAX_SAFE_INTEGER)
    console.log(
      JSON.stringify({
        input,
        photos,
        engine,
        ...(engine === 'docling' ? { modelSize } : {}),
        pages: values.pages ?? 'all',
        paths: plannedPaths,
      }),
    )
    return
  }
  const dependencies = await check()
  if (!dependencies.pdfRenderer || (needsPdf && !dependencies.calibre))
    throw new Error(`Required dependencies are missing: ${JSON.stringify(dependencies)}`)
  const cacheProfile = engine === 'docling' ? modelSize : dependencies.ocrCacheKey
  if (!cacheProfile)
    throw new Error(dependencies.ocrError ?? 'PaddleOCR-VL configuration is unavailable')
  await mkdir(directory, { recursive: true })
  const staging = photos ? await mkdtemp(join(tmpdir(), 'glossa-photos-')) : null
  if (staging) {
    const relativeOutput = directory.startsWith(input + (process.platform === 'win32' ? '\\' : '/'))
    if (relativeOutput || directory === input) {
      await rm(staging, { recursive: true, force: true })
      throw new Error('Choose an output directory outside the photo directory')
    }
  }
  try {
    const source = staging ? join(staging, 'source.pdf') : input
    const total = staging
      ? (await callCore({ task: 'photos', source: input, destination: source, title })).pages
      : JSON.parse(await run(python, [renderer, 'count', source]))
    if (!Number.isInteger(total) || total < 1) throw new Error('The input has no pages')
    const [first, last] = parsePages(values.pages, total)
    const sourceId = await fingerprint(source)
    const cache = join(directory, '.glossa-ocr', sourceId, cacheProfile)
    await mkdir(cache, { recursive: true })
    const draft = join(cache, `review-${first}-${last}${values.rtl ? '-rtl' : ''}.json`)
    let review = await readJson(draft)
    if (!review) {
      const pages = []
      for (let start = first; start <= last; start += batchSize) {
        const end = Math.min(start + batchSize - 1, last)
        const checkpoint = join(
          cache,
          `${engine === 'docling' ? 'docling-v1' : 'pages'}-${start}-${end}.json`,
        )
        let layout = await readJson(checkpoint)
        const cached = Boolean(layout)
        if (!layout) {
          if (!dependencies.ocrReady)
            throw new Error(
              dependencies.ocrError ?? 'Install Docling to recognize the uncached pages',
            )
          layout = await callCore({
            task: 'recognize',
            source,
            first: start,
            last: end,
            model_size: modelSize,
            engine,
            cache_key: dependencies.ocrCacheKey,
          })
          await writeJson(checkpoint, layout)
        }
        pages.push(...readOcrPages(layout, total).slice(start - 1, end))
        const progress = { done: end - first + 1, total: last - first + 1, cached }
        process.stderr.write(
          values.json
            ? JSON.stringify(progress) + '\n'
            : `OCR ${progress.done}/${progress.total}\n`,
        )
      }
      review = { pages: values.rtl ? pages.map(orderVerticalPage) : pages }
      await writeJson(draft, review)
    }
    const selectedPages = new Set(review.pages.map((page) => page.number))
    if (
      review.pages.length !== last - first + 1 ||
      selectedPages.size !== review.pages.length ||
      [...selectedPages].some((page) => !Number.isInteger(page) || page < first || page > last)
    ) {
      throw new Error(`Invalid source page numbers in ${draft}`)
    }
    const needsReview = review.pages
      .filter(
        (page) =>
          !orderedOcrBlocks(page).some(
            (block) => block.text.trim() || (isOcrCrop(block.kind) && block.region),
          ),
      )
      .map((page) => page.number)
    if (values['review-only']) {
      console.log(JSON.stringify({ draft, needsReview, paths: [] }))
      return
    }
    const regions = review.pages.flatMap((page) =>
      orderedOcrBlocks(page)
        .filter((block) => isOcrCrop(block.kind) && block.region)
        .map((block) => [page.number, block.region]),
    )
    const keys = regions.map((region) => JSON.stringify(region))
    const rendered = keys.length
      ? JSON.parse(await run(python, [renderer, 'crops', source], regions))
      : []
    const images = new Map(keys.map((key, index) => [key, rendered[index]]))
    const blocks = await prepareReviewedBlocks(
      review.pages,
      async (page, region) => {
        const image = images.get(JSON.stringify([page, region]))
        if (!image) throw new Error(`Missing image crop for page ${page}`)
        return image
      },
      (kind) => kind,
    )
    const result = await callCore({
      task: 'export',
      directory,
      stem: outputStem,
      id: sourceId,
      title,
      language: values.language,
      targets,
      blocks,
    })
    console.log(JSON.stringify({ ...result, draft, needsReview }))
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true })
  }
}

await main().catch((error) => {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
})

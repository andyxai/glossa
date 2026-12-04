import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const root = resolve(import.meta.dirname, '../../..')
const extension = resolve(root, 'apps/chrome/dist')
const evidence = resolve(root, 'runs/qa/chrome-extension')
const fixtures = resolve(root, 'tools/e2e/out')
const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const exe = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? macChrome : 'google-chrome')
await mkdir(evidence, { recursive: true })
const profile = await mkdtemp(join(tmpdir(), 'glossa-chrome-'))
const protocolErrors = []
const browserArgs = [
  '--headless=new',
  '--no-first-run',
  '--disable-background-networking',
  '--no-default-browser-check',
  '--remote-debugging-pipe',
  '--enable-unsafe-extension-debugging',
  '--user-data-dir=' + profile,
  'about:blank',
]

async function start() {
  const browser = spawn(exe, browserArgs, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  const pending = new Map()
  const events = []
  let id = 0
  let buffer = ''
  browser.stdio[4].setEncoding('utf8').on('data', (chunk) => {
    buffer += chunk
    let end
    while ((end = buffer.indexOf('\0')) >= 0) {
      const reply = JSON.parse(buffer.slice(0, end))
      buffer = buffer.slice(end + 1)
      if (reply.id) {
        pending.get(reply.id)?.(reply)
        pending.delete(reply.id)
      } else {
        events.push(reply)
      }
    }
  })
  await new Promise((resolve, reject) => {
    browser.once('spawn', resolve)
    browser.once('error', reject)
  })
  const done = new Promise((resolve) => browser.once('exit', resolve))
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const seq = ++id
      const timeout = setTimeout(() => {
        pending.delete(seq)
        reject(new Error('CDP timeout: ' + method))
      }, 12000)
      pending.set(seq, (reply) => {
        clearTimeout(timeout)
        if (reply.error) reject(new Error(method + ': ' + reply.error.message))
        else resolve(reply.result)
      })
      browser.stdio[3].write(JSON.stringify({ id: seq, method, params, sessionId }) + '\0')
    })
  return {
    send,
    events,
    async stop() {
      await send('Browser.close').catch(() => browser.kill())
      await done
    },
  }
}

async function until(task, label) {
  for (let tries = 0; tries < 90; tries++) {
    const result = await task()
    if (result) return result
    await delay(100)
  }
  throw new Error('Timed out: ' + label)
}

let browser
try {
  browser = await start()
  const version = await browser.send('Browser.getVersion')
  console.log(version.product)
  const { id } = await browser.send('Extensions.loadUnpacked', { path: extension })
  const base = 'chrome-extension://' + id + '/index.html'
  const worker = await until(async () => {
    const { targetInfos } = await browser.send('Target.getTargets')
    return targetInfos.find(
      (target) => target.type === 'service_worker' && target.url.endsWith(id + '/background.js'),
    )
  }, 'extension background worker')
  const { sessionId: workerSession } = await browser.send('Target.attachToTarget', {
    targetId: worker.targetId,
    flatten: true,
  })
  await until(async () => {
    const handler = await browser.send(
      'Runtime.evaluate',
      { expression: 'globalThis.chrome?.action?.onClicked.hasListeners()', returnByValue: true },
      workerSession,
    )
    return handler.result.value
  }, 'extension action listener')
  const { targetId } = await browser.send('Target.createTarget', {
    url: 'about:blank',
    forTab: true,
  })
  await browser.send('Extensions.triggerAction', { id, targetId })

  async function attach(targetId) {
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true })
    const send = (method, params) => browser.send(method, params, sessionId)
    const js = async (expression) => {
      const result = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      })
      if (result.exceptionDetails)
        throw new Error(result.exceptionDetails.exception?.description ?? expression)
      return result.result.value
    }
    const wait = (expression, label) => until(() => js(expression), label ?? expression)
    const click = (selector) => js(`document.querySelector(${JSON.stringify(selector)}).click()`)
    const textButton = (label) =>
      js(
        `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)}).click()`,
      )
    await Promise.all([
      send('Runtime.enable'),
      send('Page.enable'),
      send('Network.enable'),
      send('Log.enable'),
    ])
    return { send, js, wait, click, textButton, sessionId }
  }

  async function targetFor(url) {
    return until(async () => {
      const { targetInfos } = await browser.send('Target.getTargets')
      return targetInfos.find((target) => target.type === 'page' && target.url === url)
    }, url)
  }

  const target = await targetFor(base)
  console.log('PASS toolbar action opens extension tab')
  let tab = await attach(target.targetId)
  const checkLanguage = (locale) =>
    tab.wait(
      `document.documentElement?.lang === ${JSON.stringify(locale)} && Boolean(document.querySelector('h1'))`,
      'language ' + locale,
    )
  await tab.wait("Boolean(document.querySelector('h1'))")
  const auto = await tab.js(
    '[document.documentElement.lang, chrome.i18n.getUILanguage(), document.querySelector("h1").textContent]',
  )
  assert.equal(await tab.js("chrome.i18n.getMessage('description')"), auto[2] + ' · EPUB / PDF')
  console.log('Initial browser language', auto)
  const switchLanguage = async (locale) => {
    await tab.js(
      `(() => { const select = document.querySelector('select'); select.value = ${JSON.stringify(locale)}; select.dispatchEvent(new Event('change', {bubbles:true})); })()`,
    )
  }
  const labels = new Set()
  for (const locale of ['zh-Hans', 'zh-Hant', 'en', 'ja', 'ko', 'ar', 'es', 'pt-BR']) {
    await switchLanguage(locale)
    await checkLanguage(locale)
    const actual = await tab.js(
      `[document.documentElement.dir, document.querySelector('h1').textContent, document.querySelector('.import-control').textContent.trim()]`,
    )
    assert.equal(actual[0], locale === 'ar' ? 'rtl' : 'ltr')
    assert.ok(!labels.has(actual[2]), 'import label should be translated for ' + locale)
    labels.add(actual[2])
    if (locale === 'ar') {
      await tab.send('Emulation.setDeviceMetricsOverride', {
        width: 720,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      })
      assert.ok(await tab.js('document.documentElement.scrollWidth === 720'))
    }
  }
  await tab.send('Emulation.clearDeviceMetricsOverride')
  await switchLanguage('ar')
  await checkLanguage('ar')
  await tab.send('Page.reload', {})
  await checkLanguage('ar')
  await switchLanguage('system')
  await checkLanguage(auto[0])
  await switchLanguage('en')
  await checkLanguage('en')
  console.log('PASS eight languages, RTL, automatic browser language and preference after reload')

  await tab.send('Network.emulateNetworkConditions', {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  })
  assert.equal(await tab.js('navigator.onLine'), false)
  const { root } = await tab.send('DOM.getDocument', { depth: 1 })
  const { nodeId } = await tab.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: 'input[type=file]',
  })
  await tab.send('DOM.setFileInputFiles', {
    nodeId,
    files: ['test.epub', 'text.pdf', 'scan.pdf', 'test.txt'].map((name) => join(fixtures, name)),
  })
  await tab.wait("document.querySelectorAll('.book').length === 3")
  assert.match(await tab.js("document.querySelector('[role=alert]').innerText"), /test\.txt/)
  console.log('PASS offline multiple import and unsupported file feedback')

  const contents = `document.querySelector('foliate-view')?.renderer?.getContents?.() ?? []`
  const visible = `(${contents}).map(({doc}) => doc.body.innerText).join(' ')`
  const waitReader = () =>
    tab.wait(
      "!document.querySelector('.reader-footer button:last-child')?.disabled && Boolean(document.querySelector('foliate-view'))",
    )
  const location = () => tab.js("document.querySelector('foliate-view')?.lastLocation?.cfi")
  await tab.click('.book-link.epub')
  await waitReader()
  await tab.wait(`${visible}.trim().length > 100`, 'EPUB rendered text')
  await tab.wait(
    `(${contents}).every(({doc}) => doc.defaultView.frameElement.sandbox.value === 'allow-same-origin')`,
  )
  await switchLanguage('ar')
  await checkLanguage('ar')
  assert.ok(
    await tab.js(
      `[...document.querySelectorAll('.reader button')].every(button => /[\u0600-\u06ff]/.test(button.textContent))`,
    ),
  )
  await switchLanguage('en')
  await checkLanguage('en')
  assert.ok(
    await tab.js(
      `[...document.querySelectorAll('.reader button')].every(button => !/[\u3400-\u9fff]/.test(button.textContent))`,
    ),
  )
  const first = await location()
  await tab.textButton('Next page')
  await tab.wait(
    `document.querySelector('foliate-view')?.lastLocation?.cfi !== ${JSON.stringify(first)}`,
  )
  const saved = await location()
  await tab.textButton('Bookmarks')
  await tab.textButton('Add bookmark here')
  await tab.wait("document.querySelectorAll('.bookmark-list li').length === 1")
  await tab.textButton('Previous page')
  await tab.wait(
    `document.querySelector('foliate-view')?.lastLocation?.cfi !== ${JSON.stringify(saved)}`,
  )
  await tab.click('.bookmark-list li button')
  await tab.wait(
    `document.querySelector('foliate-view')?.lastLocation?.cfi === ${JSON.stringify(saved)}`,
    'bookmark jump',
  )
  await tab.textButton('Contents')
  await tab.wait("Boolean(document.querySelector('.contents button'))")
  await tab.textButton('Contents')
  const readingUrl = await tab.js('location.href')
  await writeFile(
    join(evidence, 'epub.png'),
    Buffer.from((await tab.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
  )
  await tab.send('Page.reload')
  await waitReader()
  await tab.wait(
    `document.querySelector('foliate-view')?.lastLocation?.cfi === ${JSON.stringify(saved)}`,
    'EPUB restored after reload',
  )
  console.log('PASS offline EPUB render, page turn, contents, bookmarks, and reload restore')

  await tab.textButton('Back to library')
  await tab.wait("document.querySelectorAll('.book-link.pdf').length === 2")
  const pdfHref = await tab.js(
    "[...document.querySelectorAll('.book-link.pdf')].find(a => a.innerText.includes('text')).getAttribute('href')",
  )
  await tab.click(`a[href="${pdfHref}"]`)
  await waitReader()
  await tab.wait(
    `(${contents}).some(({doc}) => doc.querySelector('#canvas canvas')?.width > 0)`,
    'PDF canvas',
  )
  const hasText = await tab.wait(
    `(${contents}).some(({doc}) => doc.querySelector('.textLayer')?.innerText.trim().length > 10)`,
    'PDF text',
  )
  assert.ok(hasText)
  const pdfFirst = await location()
  await tab.textButton('Next page')
  await tab.wait(
    `document.querySelector('foliate-view')?.lastLocation?.cfi !== ${JSON.stringify(pdfFirst)}`,
  )
  const pdfSaved = await location()
  await tab.textButton('Bookmarks')
  await tab.textButton('Add bookmark here')
  await tab.wait("document.querySelectorAll('.bookmark-list li').length === 1")
  await tab.send('Page.reload')
  await waitReader()
  await tab.wait(
    `document.querySelector('foliate-view')?.lastLocation?.cfi === ${JSON.stringify(pdfSaved)}`,
    'PDF restored after reload',
  )
  await tab.wait(
    `(${contents}).some(({doc}) => {
    const canvas = doc.querySelector('#canvas canvas')
    if (!canvas?.width || !canvas.height || doc.defaultView.frameElement.sandbox.value !== 'allow-same-origin') return false
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    return pixels.some((pixel, index) => index % 4 === 2 && pixel < 100 && pixels[index + 1] > 0)
  })`,
    'restored PDF canvas paints visible content',
  )
  await writeFile(
    join(evidence, 'pdf.png'),
    Buffer.from((await tab.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
  )
  assert.ok(
    browser.events.some(
      (event) =>
        event.method === 'Network.requestWillBeSent' &&
        event.params.request.url.includes('pdf.worker.min'),
    ),
  )
  await tab.textButton('Back to library')
  const scanHref = await tab.wait(
    "[...document.querySelectorAll('.book-link.pdf')].find(a => a.innerText.includes('scan'))?.getAttribute('href')",
  )
  await tab.click(`a[href="${scanHref}"]`)
  await waitReader()
  await tab.wait(
    `(${contents}).some(({doc}) => doc.querySelector('#canvas canvas')?.width > 0)`,
    'scanned PDF canvas',
  )
  console.log('PASS offline text PDF worker, scanned PDF, page turn, bookmark and resume')
  assert.equal(await tab.js('navigator.onLine'), false)
  const remote = browser.events.filter(
    (event) =>
      event.sessionId === tab.sessionId &&
      event.method === 'Network.requestWillBeSent' &&
      /^https?:/.test(event.params.request.url),
  )
  assert.deepEqual(
    remote.map((event) => event.params.request.url),
    [],
  )
  protocolErrors.push(
    ...browser.events.filter(
      (event) =>
        event.sessionId === tab.sessionId &&
        (event.method === 'Runtime.exceptionThrown' ||
          (event.method === 'Log.entryAdded' && event.params.entry.level === 'error')),
    ),
  )
  assert.deepEqual(protocolErrors, [])
  await browser.stop()
  browser = await start()
  const installed = await browser.send('Extensions.getExtensions')
  // DevTools may load the unpacked extension for a single session.
  if (!installed.extensions.some((extension) => extension.id === id && extension.enabled)) {
    const loaded = await browser.send('Extensions.loadUnpacked', { path: extension })
    assert.equal(loaded.id, id)
  }
  const reopened = await browser.send('Target.createTarget', { url: readingUrl })
  tab = await attach(reopened.targetId)
  await checkLanguage('en')
  await waitReader()
  await tab.wait(
    `document.querySelector('foliate-view')?.lastLocation?.cfi === ${JSON.stringify(saved)}`,
    'resume after browser restart',
  )
  await tab.textButton('Bookmarks')
  await tab.wait("document.querySelectorAll('.bookmark-list li').length === 1")
  await tab.textButton('Delete bookmark')
  await tab.wait("document.querySelectorAll('.bookmark-list li').length === 0")
  console.log('PASS durable bookmarks and progress after browser restart')
  console.log('PASS no external HTTP requests or browser errors during offline reading')
} catch (error) {
  console.error(error)
  console.error(
    browser?.events
      .filter((e) => /exceptionThrown|entryAdded|consoleAPICalled/.test(e.method))
      .slice(-12),
  )
  process.exitCode = 1
} finally {
  await browser?.stop()
  await rm(profile, { recursive: true, force: true })
}

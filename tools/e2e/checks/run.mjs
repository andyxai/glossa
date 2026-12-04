#!/usr/bin/env node
/**
 * UI 断言运行器：零依赖 Node + Chrome DevTools Protocol。
 *
 * 它回答一个问题：这些界面在真实布局下，该显示的文字是不是真的显示出来了、
 * 该被看见的按钮是不是真的在视野内、交互之后状态是不是真的变了。
 * 类型检查与单测都拦不住这类缺陷（2026-11-09 项目设置对话框书名整列消失即为例）。
 *
 * 用法：
 *   python3 tools/e2e/build-site.py                       # 先构建带 mock 的站点
 *   node tools/e2e/checks/run.mjs                         # 跑全部场景
 *   node tools/e2e/checks/run.mjs --only=project-dialog   # 只跑一个
 *   node tools/e2e/checks/run.mjs --inject-bug            # 注入旧缺陷，验证断言能抓到
 *   node tools/e2e/checks/run.mjs --headed --keep         # 有头调试、保留截图目录
 *
 * 产物：<仓库根>/runs/ui-checks/<YYYYMMDD-HHMMSS>/（metrics.json + 截图）
 * 退出码：0 通过 / 1 有断言失败 / 2 环境不具备（未构建站点、找不到 Chrome）
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { scenarios } from './scenarios.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const E2E_DIR = path.resolve(HERE, '..')
const REPO = path.resolve(E2E_DIR, '../..')
const SITE_DIR = path.join(E2E_DIR, 'out/site')
const RUNS_DIR = path.join(REPO, 'runs/ui-checks')

const args = process.argv.slice(2)
const hasFlag = (name) => args.includes(`--${name}`)
const option = (name) => {
  const hit = args.find((item) => item.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : null
}

const ONLY = (option('only') || '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean)
const INJECT_BUG = hasFlag('inject-bug')
const HEADED = hasFlag('headed')
const KEEP = hasFlag('keep')
const OUT_DIR = option('out')
const SCENARIO_MODULE = option('scenario-module')

/**
 * 复刻 2026-11-09 的缺陷：`.pd-field input` 把 100% 宽漏给了书单里的复选框，
 * 书名被挤成 0 宽。用它验证断言不是空转。
 */
const BUG_CSS = `
.pd-field input, .pd-field textarea, .pd-field select { width: 100%; }
.pd-book-option input { flex: initial; margin: 3px 3px 3px 4px; }
`

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.ico': 'image/x-icon',
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
]

/** 页面内断言库：只读 DOM，不碰应用状态。 */
const PAGE_HELPERS = `
(() => {
  if (window.__uiChecks) return

  const textOf = (el) => (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim()
  const rectOf = (el) => el.getBoundingClientRect()
  const describe = (el) => (el.className && typeof el.className === 'string' ? '.' + el.className.split(/\\s+/)[0] : el.tagName.toLowerCase())

  const parseColor = (value) => {
    const match = /^rgba?\\(([^)]+)\\)$/.exec(value || '')
    if (!match) return null
    const parts = match[1].split(/[ ,/]+/).filter(Boolean).map(Number)
    if (parts.length < 3) return null
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 }
  }
  const backgroundOf = (el) => {
    // 半透明底色必须自底向上合成：直接把 rgba 的 r/g/b 当实色会算出假对比度
    // （danger-soft 是 8% 红叠白底，实际 #faefee，当成纯红 #c4362f 会误报 1.17:1）。
    const layers = []
    let node = el
    while (node && node.nodeType === 1) {
      const bg = parseColor(getComputedStyle(node).backgroundColor)
      if (bg && bg.a > 0) {
        layers.push(bg)
        if (bg.a >= 1) break
      }
      node = node.parentElement
    }
    let out = { r: 255, g: 255, b: 255, a: 1 }
    for (let index = layers.length - 1; index >= 0; index -= 1) {
      const layer = layers[index]
      out = {
        r: layer.r * layer.a + out.r * (1 - layer.a),
        g: layer.g * layer.a + out.g * (1 - layer.a),
        b: layer.b * layer.a + out.b * (1 - layer.a),
        a: 1,
      }
    }
    return out
  }
  const luminance = (color) => {
    const channel = (value) => {
      const c = value / 255
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
    }
    return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b)
  }
  const contrastOf = (fg, bg) => {
    const a = luminance(fg) + 0.05
    const b = luminance(bg) + 0.05
    return Math.round((a > b ? a / b : b / a) * 100) / 100
  }

  window.__uiChecks = (spec) => {
    const results = []
    for (const check of spec) {
      const id = check.id
      const expect = check.expect || {}
      const push = (ok, detail) => results.push({ id, kind: check.kind, ok, detail, soft: Boolean(check.soft) })
      try {
        const els = check.selector ? Array.from(document.querySelectorAll(check.selector)) : []

        if (check.kind === 'count') {
          const min = expect.min === undefined ? 1 : expect.min
          const max = expect.max
          const ok = els.length >= min && (max === undefined || els.length <= max)
          push(ok, els.length + ' 个（要求 ' + min + (max === undefined ? '+' : '~' + max) + '）')
        } else if (check.kind === 'text') {
          if (els.length === 0) {
            push(false, '没有匹配元素：' + check.selector)
          } else {
            const minChars = expect.minChars === undefined ? 1 : expect.minChars
            const includes = expect.includes
            const bad = els.find((el) => {
              const value = textOf(el)
              if (value.length < minChars) return true
              if (includes && value.indexOf(includes) === -1) return true
              return false
            })
            push(
              !bad,
              bad
                ? '文本不满足（含 ' + describe(bad) + '）：' + JSON.stringify(textOf(bad).slice(0, 40))
                : els.length + ' 处文本正常',
            )
          }
        } else if (check.kind === 'noZeroWidth') {
          const bad = els.filter((el) => textOf(el).length > 0 && rectOf(el).width < 1)
          push(
            els.length > 0 && bad.length === 0,
            els.length === 0
              ? '没有匹配元素：' + check.selector
              : bad.length
                ? bad.length + '/' + els.length + ' 个元素文字宽度为 0：' + JSON.stringify(textOf(bad[0]).slice(0, 20))
                : '文字宽度正常',
          )
        } else if (check.kind === 'notClipped') {
          const bad = els.filter((el) => textOf(el).length > 0 && el.scrollWidth > el.clientWidth + 1)
          push(
            els.length > 0 && bad.length === 0,
            els.length === 0
              ? '没有匹配元素：' + check.selector
              : bad.length
                ? bad.length + ' 个文字被裁切：' + JSON.stringify(textOf(bad[0]).slice(0, 30))
                : '文字完整可见',
          )
        } else if (check.kind === 'noOverflow') {
          const bad = els.filter((el) => el.scrollWidth > el.clientWidth + 1)
          push(
            els.length > 0 && bad.length === 0,
            els.length === 0
              ? '没有匹配元素：' + check.selector
              : bad.length
                ? bad.length + ' 个容器横向溢出（' + describe(bad[0]) + ' ' + bad[0].scrollWidth + '>' + bad[0].clientWidth + '）'
                : '无横向溢出',
          )
        } else if (check.kind === 'contained') {
          const hosts = Array.from(document.querySelectorAll(check.container))
          const problems = []
          for (const host of hosts) {
            const box = rectOf(host)
            for (const el of host.querySelectorAll(check.selector)) {
              const rect = rectOf(el)
              if (rect.width === 0 && rect.height === 0) continue
              if (rect.left < box.left - 1 || rect.right > box.right + 1) {
                problems.push(describe(el) + ' 越界（' + Math.round(rect.left) + '~' + Math.round(rect.right) + ' / 容器 ' + Math.round(box.left) + '~' + Math.round(box.right) + '）')
                break
              }
            }
          }
          push(
            hosts.length > 0 && problems.length === 0,
            hosts.length === 0 ? '容器不存在：' + check.container : problems.length ? problems.join('；') : '子元素都在容器内',
          )
        } else if (check.kind === 'order') {
          const rows = Array.from(document.querySelectorAll(check.selector))
          const problems = []
          rows.forEach((row, index) => {
            const first = row.querySelector(check.before)
            const second = row.querySelector(check.after)
            if (!first || !second) {
              problems.push('第 ' + (index + 1) + ' 行缺少节点')
              return
            }
            if (rectOf(first).left >= rectOf(second).left) {
              problems.push('第 ' + (index + 1) + ' 行 ' + check.before + ' 不在 ' + check.after + ' 左侧')
            }
          })
          push(rows.length > 0 && problems.length === 0, rows.length === 0 ? '没有匹配行：' + check.selector : problems.length ? problems.slice(0, 3).join('；') : '顺序正常')
        } else if (check.kind === 'clickable') {
          const bad = els.filter((el) => {
            const rect = rectOf(el)
            if (rect.width < 1 || rect.height < 1) return true
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
            return !hit || !(hit === el || el.contains(hit))
          })
          push(
            els.length > 0 && bad.length === 0,
            els.length === 0
              ? '没有匹配元素：' + check.selector
              : bad.length
                ? bad.length + '/' + els.length + ' 个元素被遮挡或不可点：' + describe(bad[0])
                : '中心点可命中自身',
          )
        } else if (check.kind === 'contrast') {
          const min = expect.min === undefined ? 4.5 : expect.min
          const bad = []
          for (const el of els) {
            if (textOf(el).length === 0) continue
            const fg = parseColor(getComputedStyle(el).color)
            if (!fg) continue
            const ratio = contrastOf(fg, backgroundOf(el))
            if (ratio < min) bad.push(ratio + ':1 ' + JSON.stringify(textOf(el).slice(0, 16)))
          }
          push(els.length > 0 && bad.length === 0, els.length === 0 ? '没有匹配元素' : bad.length ? '对比度不足：' + bad.slice(0, 3).join('；') : '对比度达标（>=' + min + ':1）')
        } else if (check.kind === 'pageNoOverflow') {
          const width = document.documentElement.scrollWidth
          push(width <= window.innerWidth + 1, '页面宽 ' + width + ' / 视口 ' + window.innerWidth)
        } else if (check.kind === 'custom') {
          const value = new Function('return (' + check.code + ')')()
          push(Boolean(value && value.ok), value && value.detail ? value.detail : '自定义断言')
        } else {
          push(false, '未知断言类型：' + check.kind)
        }
      } catch (error) {
        push(false, '断言异常：' + (error && error.message ? error.message : String(error)))
      }
    }
    return results
  }
})()
`

/** 每个场景导航前注入：清状态、写夹具、按需注入缺陷样式。 */
const seedSource = (scenario) => {
  const bugInjection = `(() => {
  const css = ${JSON.stringify(BUG_CSS)}
  const attach = () => {
    if (!document.head) {
      setTimeout(attach, 0)
      return
    }
    const style = document.createElement('style')
    style.setAttribute('data-injected-bug', 'true')
    style.textContent = css
    document.head.appendChild(style)
  }
  attach()
})()`
  return [
    `try { localStorage.clear() } catch (error) {}`,
    `window.__GLOSSA_SEED__ = ${JSON.stringify(scenario.seed || {})}`,
    ...(INJECT_BUG ? [bugInjection] : []),
    PAGE_HELPERS,
  ].join(';\n')
}

const startServer = async (root) => {
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url || '/', 'http://127.0.0.1')
      let relative = decodeURIComponent(url.pathname)
      if (relative === '/' || relative === '') relative = '/index.html'
      let file = path.join(root, relative)
      if (!file.startsWith(root)) {
        response.writeHead(403)
        response.end('forbidden')
        return
      }
      let data
      try {
        data = await readFile(file)
      } catch {
        file = path.join(root, 'index.html')
        data = await readFile(file)
      }
      response.writeHead(200, {
        'content-type': MIME[path.extname(file)] || 'application/octet-stream',
        'cache-control': 'no-store',
      })
      response.end(data)
    } catch (error) {
      response.writeHead(500)
      response.end(String(error))
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, port: server.address().port }
}

const findChrome = async () => {
  const candidates = [process.env.CHROME_PATH, ...CHROME_CANDIDATES].filter(Boolean)
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      /* 下一个候选 */
    }
  }
  throw new Error('没找到 Chrome / Chromium；可用 CHROME_PATH=/path/to/chrome 指定')
}

const waitForDevToolsPort = async (userDataDir, timeout = 20000) => {
  const file = path.join(userDataDir, 'DevToolsActivePort')
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeout) {
    try {
      const raw = await readFile(file, 'utf8')
      const [portLine, pathLine] = raw.split('\n').map((item) => item.trim())
      const port = Number(portLine)
      if (port > 0 && pathLine) return { port, browserPath: pathLine }
    } catch {
      /* 还没写出来 */
    }
    await sleep(80)
  }
  throw new Error('Chrome 没有在 20s 内写出 DevToolsActivePort')
}

class Cdp {
  constructor(socket) {
    this.socket = socket
    this.seq = 0
    this.pending = new Map()
    this.listeners = new Map()
  }

  static async connect(url) {
    const socket = new WebSocket(url)
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', () => reject(new Error('DevTools WebSocket 连接失败')), { once: true })
    })
    const client = new Cdp(socket)
    socket.addEventListener('message', (event) => {
      let message
      try {
        message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data))
      } catch {
        return
      }
      if (message.id && client.pending.has(message.id)) {
        const entry = client.pending.get(message.id)
        client.pending.delete(message.id)
        if (message.error) {
          entry.reject(new Error(`${entry.method}: ${message.error.message}`))
        } else {
          entry.resolve(message.result || {})
        }
        return
      }
      if (message.method) {
        const key = message.sessionId || 'browser'
        for (const listener of client.listeners.get(key) || []) listener(message)
      }
    })
    return client
  }

  watch(sessionId, listener) {
    const list = this.listeners.get(sessionId) || []
    list.push(listener)
    this.listeners.set(sessionId, list)
  }

  send(method, params = {}, sessionId) {
    const id = (this.seq += 1)
    const payload = { id, method, params }
    if (sessionId) payload.sessionId = sessionId
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method })
      this.socket.send(JSON.stringify(payload))
      setTimeout(() => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        reject(new Error(`${method}: 30s 未返回`))
      }, 30000)
    })
  }

  close() {
    try {
      this.socket.close()
    } catch {
      /* 已关闭 */
    }
  }
}

const evaluate = async (cdp, sessionId, expression) => {
  const { result, exceptionDetails } = await cdp.send(
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true, userGesture: true },
    sessionId,
  )
  if (exceptionDetails) {
    const detail = exceptionDetails.exception?.description || exceptionDetails.text || '页面脚本异常'
    throw new Error(detail)
  }
  return result?.value
}

/** 截图前把有限动画推到终态，避免过渡半程截出两层叠加的残影。 */
const settleAnimations = async (cdp, sessionId) => {
  await evaluate(
    cdp,
    sessionId,
    `(async () => {
      for (const animation of document.getAnimations()) {
        try { animation.finish() } catch { /* 无限动画无法 finish */ }
      }
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      return true
    })()`,
  )
}

const waitForExpression = async (cdp, sessionId, expression, timeout, label) => {
  const startedAt = Date.now()
  let lastError = null
  while (Date.now() - startedAt < timeout) {
    try {
      if (await evaluate(cdp, sessionId, `(async () => Boolean(await (${expression})))()`)) return true
    } catch (error) {
      lastError = error
    }
    await sleep(80)
  }
  throw new Error(`等待超时（${timeout}ms）：${label}${lastError ? `；最后错误：${lastError.message}` : ''}`)
}

/**
 * 阅读器正文在 foliate-view 的 closed shadow DOM 里，页面脚本拿不到 shadowRoot，
 * 但 CDP 的 DOM.getDocument({pierce:true}) 能穿透。这两类断言（domText / domTypography）
 * 就是为了让「书到底开没开、正文排成什么样」变成可测量的，而不是只看工具条。
 */
const walkDom = (node, visit) => {
  if (!node) return
  visit(node)
  for (const children of [node.children, node.shadowRoots]) {
    for (const child of children || []) walkDom(child, visit)
  }
  if (node.contentDocument) walkDom(node.contentDocument, visit)
}

const nodeText = (node) => {
  let out = ''
  const walk = (item) => {
    if (!item) return
    // 样式表文本不是正文，混进来会把 CSS 当成内容（rd-07 的详情曾以 ":host { display:block" 开头）。
    if (item.nodeType === 1 && /^(STYLE|SCRIPT|HEAD|META|LINK)$/i.test(item.nodeName)) return
    if (item.nodeType === 3 && item.nodeValue) out += item.nodeValue
    for (const list of [item.children, item.shadowRoots]) {
      for (const child of list || []) walk(child)
    }
    if (item.contentDocument) walk(item.contentDocument)
  }
  walk(node)
  return out.replace(/\s+/g, ' ').trim()
}

const collectFrames = (node) => {
  const frames = []
  walkDom(node, (item) => {
    if (item.nodeType === 1 && item.nodeName === 'IFRAME' && item.contentDocument) frames.push(item)
  })
  return frames
}

const findInDom = (root, predicate) => {
  let hit = null
  walkDom(root, (node) => {
    if (!hit && predicate(node)) hit = node
  })
  return hit
}

const domCheck = async (cdp, sessionId, check) => {
  const push = (ok, detail) => ({ id: check.id, kind: check.kind, ok, detail, soft: Boolean(check.soft) })
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true }, sessionId)
  const tag = String(check.tag || 'foliate-view').toUpperCase()
  const host = check.host ? String(check.host).replace(/^\./, '') : null
  const target = host
    ? findInDom(root, (node) => {
        if (node.nodeType !== 1) return false
        const attrs = node.attributes || []
        for (let i = 0; i < attrs.length; i += 2) {
          if (attrs[i] === 'class' && String(attrs[i + 1]).split(/\s+/).includes(host)) return true
        }
        return false
      })
    : findInDom(root, (node) => node.nodeType === 1 && node.nodeName === tag)
  if (!target) return push(false, host ? `找不到 .${host}` : `找不到 <${tag.toLowerCase()}>`)

  // domCount：数穿透 shadow DOM 后的元素个数（PDF 每页 canvas、脚注层等）。
  // count 指定要数的标签；缺省与 tag 相同。tag 只用来定位宿主（默认 foliate-view）。
  if (check.kind === 'domCount') {
    const want = String(check.count || check.tag || '').toUpperCase()
    let count = 0
    walkDom(target, (node) => {
      if (node.nodeType === 1 && String(node.nodeName).toUpperCase() === want) count += 1
    })
    const min = (check.expect && check.expect.min) || 1
    const max = check.expect && check.expect.max
    const ok = count >= min && (max === undefined || count <= max)
    return push(ok, `${want.toLowerCase()} ${count} 个${max === undefined ? `（下限 ${min}）` : `（期望 ${min}–${max}）`}`)
  }

  // domAttr：设置最终落在闭合影子 DOM 里分页器的属性上（animated / page-turn），
  // 穿透读属性才算验到「设置 → 引擎」的接线，而不是只看面板高亮。
  if (check.kind === 'domAttr') {
    const want = String(check.node || 'foliate-paginator').toUpperCase()
    const found = findInDom(target, (node) => node.nodeType === 1 && String(node.nodeName).toUpperCase() === want)
    if (!found) return push(false, `<${tag.toLowerCase()}> 内找不到 <${want.toLowerCase()}>`)
    const attrs = {}
    const list = found.attributes || []
    for (let i = 0; i < list.length; i += 2) attrs[list[i]] = list[i + 1]
    const name = check.expect && check.expect.attr
    if (!name) return push(false, 'domAttr 缺少 expect.attr')
    const present = Object.prototype.hasOwnProperty.call(attrs, name)
    const summary = Object.entries(attrs).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(' ') || '（无属性）'
    if (check.expect.absent) {
      return present ? push(false, `${name} 不应存在；实际 ${summary}`) : push(true, `${name} 不存在；${summary}`)
    }
    if (!present) return push(false, `缺少属性 ${name}；实际 ${summary}`)
    if (check.expect.value !== undefined && attrs[name] !== check.expect.value) {
      return push(false, `${name}=${JSON.stringify(attrs[name])}，期望 ${JSON.stringify(check.expect.value)}；${summary}`)
    }
    return push(true, `${name}=${JSON.stringify(attrs[name])}；${summary}`)
  }

  // domStyle：方向/字体这类设置最终以 <style> 写进书内文档，量注入结果才算验到。
  if (check.kind === 'domStyle') {
    const styles = []
    walkDom(target, (node) => {
      if (node.nodeType === 1 && String(node.nodeName).toUpperCase() === 'STYLE') styles.push(node)
    })
    if (styles.length === 0) return push(false, '正文文档里没有 <style>')
    const css = styles
      .map((style) => {
        let text = ''
        walkDom(style, (node) => {
          if (node.nodeType === 3 && node.nodeValue) text += node.nodeValue
        })
        return text
      })
      .join('\n')
      .replace(/\s+/g, ' ')
    const need = check.expect && check.expect.includes
    const bad = check.expect && check.expect.notIncludes
    if (need && !css.includes(need)) return push(false, `注入样式缺少「${need}」：${css.slice(-160)}`)
    if (bad && css.includes(bad)) return push(false, `注入样式意外包含「${bad}」`)
    return push(true, `样式 ${styles.length} 段、${css.length} 字符${need ? '，含「' + need + '」' : ''}`)
  }

  if (check.kind === 'domText') {    const text = nodeText(target)
    const min = (check.expect && check.expect.minChars) || 100
    const bad = check.expect && check.expect.notIncludes
    const need = check.expect && check.expect.includes
    if (bad && text.includes(bad)) return push(false, `正文出现「${bad}」`)
    if (need && !text.includes(need)) return push(false, `正文缺少「${need}」：${text.slice(0, 40)}`)
    return text.length >= min
      ? push(true, `正文 ${text.length} 字：${text.slice(0, 24)}`)
      : push(false, `正文只有 ${text.length} 字，疑似未渲染`)
  }

  if (check.kind === 'domSpread') {
    const frames = collectFrames(target)
    if (frames.length >= 2) {
      const counts = frames.map((frame) => nodeText(frame.contentDocument).replace(/\s+/g, '').length)
      const max = Math.max(...counts)
      const min = Math.min(...counts)
      return min > max * 0.15
        ? push(true, `两页字数 ${counts.join(' / ')}，比例正常`)
        : push(false, `跨页失衡：两页字数 ${counts.join(' / ') }，短页不足长页的 15%`)
    }
    // 单 iframe + CSS 分栏：用段落的内容四联盒按 x 聚成列，量各列占了多少行高。
    const paragraphs = []
    walkDom(target, (node) => {
      if (node.nodeType === 1 && String(node.nodeName).toUpperCase() === 'P' && nodeText(node)) paragraphs.push(node)
    })
    const columns = new Map()
    for (const node of paragraphs) {
      let quads = []
      try {
        const res = await cdp.send('DOM.getContentQuads', { nodeId: node.nodeId }, sessionId)
        quads = res.quads || []
      } catch (error) { quads = [] }
      for (const quad of quads) {
        const xs = [quad[0], quad[2], quad[4], quad[6]]
        const ys = [quad[1], quad[3], quad[5], quad[7]]
        const key = Math.round(Math.min(...xs) / 80) * 80
        const height = Math.max(...ys) - Math.min(...ys)
        columns.set(key, (columns.get(key) || 0) + height)
      }
    }
    if (columns.size < 2) return push(true, `单栏排版（${columns.size} 列），跳过跨页平衡`)
    const heights = [...columns.entries()].sort((a, b) => a[0] - b[0]).map(([, h]) => Math.round(h))
    const max = Math.max(...heights)
    const min = Math.min(...heights)
    return min > max * 0.15
      ? push(true, `两栏高度 ${heights.join(' / ')}px，比例正常`)
      : push(false, `跨栏失衡：两栏高度 ${heights.join(' / ')}px，短栏不足长栏的 15%（翻页后只剩一两行的寡妇段）`)
  }

  // domTypography：量正文段落的硬指标，审美判断仍交给人工看截图。
  let para = findInDom(target, (node) => {
    if (node.nodeType !== 1 || String(node.nodeName).toUpperCase() !== String(check.paragraph || 'p').toUpperCase()) return false
    return nodeText(node).length > 10
  })
  if (!para && collectFrames(target).length > 0) {
    for (const frame of collectFrames(target)) {
      para = findInDom(frame.contentDocument, (node) => {
        if (node.nodeType !== 1 || String(node.nodeName).toUpperCase() !== String(check.paragraph || 'p').toUpperCase()) return false
        return nodeText(node).length > 10
      })
      if (para) break
    }
  }
  if (!para) {
    const tags = {}
    const lens = []
    walkDom(target, (node) => {
      if (node.nodeType === 1 && node.nodeName) tags[node.nodeName] = (tags[node.nodeName] || 0) + 1
      if (node.nodeType === 1 && node.nodeName === 'P') lens.push(nodeText(node).length)
    })
    const summary = Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, count]) => name.toLowerCase() + '×' + count).join(',')
    return push(false, '正文里找不到段落；DOM 标签：' + summary + '；p 文本长度：' + lens.join('/'))
  }
  await cdp.send('CSS.enable', {}, sessionId).catch(() => {})
  const { computedStyle } = await cdp.send('CSS.getComputedStyleForNode', { nodeId: para.nodeId }, sessionId)
  const value = (name) => (computedStyle.find((item) => item.name === name) || {}).value || ''
  const size = parseFloat(value('font-size'))
  const rawLine = value('line-height')
  const line = rawLine === 'normal' || !rawLine ? size * 1.2 : parseFloat(rawLine)
  let width = 0
  try {
    const { model } = await cdp.send('DOM.getBoxModel', { nodeId: para.nodeId }, sessionId)
    width = model.width
  } catch (error) {
    width = 0
  }
  if (!Number.isFinite(size) || size <= 0) return push(false, `读不到字号（${value('font-size')}）`)
  const ratio = line / size
  const chars = width > 0 ? Math.round(width / size) : 0
  const problems = []
  if (!(size >= 12 && size <= 24)) problems.push(`字号 ${size}px 超出 12-24`)
  if (!(ratio >= 1.3 && ratio <= 2.4)) problems.push(`行高比 ${ratio.toFixed(2)} 超出 1.3-2.4`)
  if (chars > 0 && (chars < 16 || chars > 55)) problems.push(`每行约 ${chars} 字，超出 16-55`)
  if (problems.length > 0) return push(false, problems.join('；'))
  return push(true, `字号 ${size}px，行高 ${line.toFixed(1)}px（${ratio.toFixed(2)} 倍），段宽 ${width > 0 ? Math.round(width) + 'px ≈ ' + chars + ' 字/行' : '未取到'}，段间距 ${value('margin-bottom')}，首行缩进 ${value('text-indent')}`)
}


const runScenario = async (context, scenario, index) => {
  const { cdp, baseUrl, outDir } = context
  const startedAt = Date.now()
  const viewport = scenario.viewport || { width: 1280, height: 900 }
  const label = scenario.name
  const checks = []
  const errors = []
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
  cdp.watch(sessionId, (message) => {
    if (message.method === 'Runtime.exceptionThrown') {
      const detail = message.params?.exceptionDetails
      errors.push(detail?.exception?.description || detail?.text || '未捕获异常')
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
      const text = (message.params.args || [])
        .map((arg) => arg.value ?? arg.description ?? '')
        .filter(Boolean)
        .join(' ')
      if (text) errors.push(`console.error: ${text}`)
    }
  })

  const record = (results) => {
    for (const item of results) checks.push(item)
  }

  const runChecks = async (spec, stage) => {
    if (!spec || spec.length === 0) return
    const domKinds = new Set(['domText', 'domTypography', 'domSpread', 'domStyle', 'domCount', 'domAttr'])
    const pageSpec = spec.filter((check) => !domKinds.has(check.kind))
    if (pageSpec.length > 0) {
      const results = await evaluate(cdp, sessionId, `window.__uiChecks(${JSON.stringify(pageSpec)})`)
      record((results || []).map((item) => ({ ...item, stage })))
    }
    for (const check of spec.filter((item) => domKinds.has(item.kind))) {
      try {
        record([{ ...(await domCheck(cdp, sessionId, check)), stage }])
      } catch (error) {
        record([{ id: check.id, kind: check.kind, ok: false, soft: Boolean(check.soft), detail: '断言异常：' + (error && error.message ? error.message : String(error)), stage }])
      }
    }
  }

  let failure = null
  try {
    await cdp.send('Page.enable', {}, sessionId)
    await cdp.send('Runtime.enable', {}, sessionId)
    await cdp.send('DOM.enable', {}, sessionId)
    if (scenario.userAgent) {
      await cdp.send('Emulation.setUserAgentOverride', { userAgent: scenario.userAgent }, sessionId)
    }
    await cdp.send(
      'Emulation.setDeviceMetricsOverride',
      { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false },
      sessionId,
    )
    if (scenario.touch) {
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true }, sessionId)
    }
    const script = await cdp.send(
      'Page.addScriptToEvaluateOnNewDocument',
      { source: seedSource(scenario) },
      sessionId,
    )
    await cdp.send('Page.navigate', { url: `${baseUrl}` }, sessionId)
    await waitForExpression(cdp, sessionId, `document.readyState === 'complete'`, 20000, '页面加载')

    const readyExpression = scenario.ready || `document.querySelectorAll('.app-nav-item').length > 0`
    await waitForExpression(cdp, sessionId, readyExpression, 20000, '应用就绪')

    for (const step of scenario.steps || []) {
      if (step.waitFor) {
        const spec = typeof step.waitFor === 'string' ? { selector: step.waitFor } : step.waitFor
        if (spec.selector) {
          const min = spec.min === undefined ? 1 : spec.min
          await waitForExpression(
            cdp,
            sessionId,
            `document.querySelectorAll(${JSON.stringify(spec.selector)}).length >= ${min}`,
            spec.timeout || 15000,
            `等待 ${spec.selector} >= ${min}`,
          )
        } else if (spec.expr) {
          await waitForExpression(cdp, sessionId, spec.expr, spec.timeout || 15000, spec.label || spec.expr)
        }
      } else if (step.click) {
        const selector = step.click
        await evaluate(
          cdp,
          sessionId,
          `(() => {
            const el = document.querySelector(${JSON.stringify(selector)})
            if (!el) throw new Error('找不到可点击元素：${selector}')
            el.scrollIntoView({ block: 'center' })
            el.click()
            return true
          })()`,
        )
      } else if (step.waitForDom) {
        const timeout = step.waitForDom.timeout ?? 3000
        const deadline = Date.now() + timeout
        let result
        do {
          result = await domCheck(cdp, sessionId, step.waitForDom)
          if (result.ok) break
          await sleep(80)
        } while (Date.now() < deadline)
        if (!result.ok) throw new Error(`等待 DOM 超时：${result.detail}`)
      } else if (step.clickText) {
        const { selector, text } = step.clickText
        const outcome = await evaluate(
          cdp,
          sessionId,
          `(() => {
            const nodes = Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
            const wanted = ${JSON.stringify(text)}
            const el = nodes.find((node) => ((node.innerText || node.textContent || '').trim()).includes(wanted))
            if (!el) throw new Error('找不到文本为「' + wanted + '」的元素，候选 ' + nodes.length + ' 个')
            el.scrollIntoView({ block: 'center' })
            el.click()
            return true
          })()`,
        )
        if (!outcome) throw new Error(`点击失败：${selector} 含「${text}」`)
      } else if (step.touchSwipe) {
        const { selector, direction } = step.touchSwipe
        await settleAnimations(cdp, sessionId)
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true }, sessionId)
        const { x, top, bottom } = await evaluate(cdp, sessionId, `(() => {
          const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
          return {
            x: Math.round(rect.left + rect.width / 2),
            top: Math.round(rect.top + rect.height * 0.18),
            bottom: Math.round(rect.top + rect.height * 0.82),
          }
        })()`)
        const [start, end] = direction === 'up' ? [bottom, top] : [top, bottom]
        const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: y === undefined ? [] : [{ x, y }],
        }, sessionId)
        await touch('touchStart', start)
        for (let move = 1; move <= 8; move += 1) {
          await touch('touchMove', Math.round(start + ((end - start) * move) / 8))
          await sleep(24)
        }
        await touch('touchEnd')
        await sleep(250)
      } else if (step.hover) {
        const { selector, text } = typeof step.hover === 'string' ? { selector: step.hover } : step.hover
        await settleAnimations(cdp, sessionId)
        // 先移开鼠标，让上个悬停浮层退出，再等目标中心可命中。
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 }, sessionId)
        const pointFor = `(() => {
          const wanted = ${JSON.stringify(text)}
          const el = Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
            .find((node) => wanted === undefined || node.innerText.trim() === wanted)
          if (!el) return null
          el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
          const rect = el.getBoundingClientRect()
          const x = rect.left + rect.width / 2
          const y = rect.top + rect.height / 2
          return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null
        })()`
        await waitForExpression(cdp, sessionId, pointFor, 1500, `可悬停目标 ${selector} ${text || ''}`)
        const point = await evaluate(cdp, sessionId, pointFor)
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point }, sessionId)
      } else if (step.clickDom) {
        // 点击闭合影子 DOM（foliate-view 的正文 iframe）里的节点：
        // 先穿透取节点与盒模型，再按屏幕坐标派发真实鼠标事件。
        const { tag = 'a', attr = 'id', value } = step.clickDom
        const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true }, sessionId)
        const target = findInDom(root, (node) => {
          // iframe 里的节点名可能保持小写（a / aside），统一大写比较。
          if (node.nodeType !== 1 || String(node.nodeName).toUpperCase() !== String(tag).toUpperCase()) return false
          const attrs = node.attributes || []
          for (let i = 0; i < attrs.length; i += 2) {
            if (attrs[i] === attr && attrs[i + 1] === value) return true
          }
          return false
        })
        if (!target || !target.nodeId) {
          const seen = []
          const tags = {}
          const hints = []
          let total = 0
          walkDom(root, (node) => {
            total += 1
            if (node.nodeType !== 1) return
            tags[node.nodeName] = (tags[node.nodeName] || 0) + 1
            const attrs = node.attributes || []
            const flat = attrs.join(' ')
            if (hints.length < 8 && /ref1|fn1|noteref/.test(flat)) hints.push(`${node.nodeName} ${flat}`)
            if (seen.length < 6 && node.nodeName === String(tag).toUpperCase()) {
              const pairs = []
              for (let i = 0; i < attrs.length; i += 2) pairs.push(`${attrs[i]}=${attrs[i + 1]}`)
              seen.push(pairs.join(' '))
            }
          })
          const all = Object.entries(tags).sort((a, b) => b[1] - a[1]).map(([name, count]) => `${name}:${count}`).join(' ')
          throw new Error(
            `影子 DOM 中找不到 <${tag} ${attr}="${value}">；同类节点 ${seen.length} 个：${seen.join(' | ') || '无'}；节点 ${total} 个，标签分布 ${all}；线索 ${hints.join(' | ') || '无'}`,
          )
        }
        const { model } = await cdp.send('DOM.getBoxModel', { nodeId: target.nodeId }, sessionId)
        const quad = model.border
        const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4
        const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4
        for (const type of ['mousePressed', 'mouseReleased']) {
          await cdp.send(
            'Input.dispatchMouseEvent',
            { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 },
            sessionId,
          )
        }
      } else if (step.fill) {
        const { selector, value } = step.fill
        await evaluate(
          cdp,
          sessionId,
          `(() => {
            const el = document.querySelector(${JSON.stringify(selector)})
            if (!el) throw new Error('找不到输入框：${selector}')
            const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
            Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)})
            el.dispatchEvent(new Event('input', { bubbles: true }))
            return true
          })()`,
        )
      } else if (step.press) {
        const { key, code } = step.press
        await evaluate(
          cdp,
          sessionId,
          `(() => {
            const target = document.activeElement || document.body
            target.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, code: ${JSON.stringify(code || key)}, bubbles: true }))
            window.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true }))
            return true
          })()`,
        )
      } else if (step.sleep) {
        await sleep(step.sleep)
      } else if (step.assert) {
        await runChecks(step.assert, step.stage || 'step')
      } else if (step.screenshot) {
        await settleAnimations(cdp, sessionId)
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId)
        await writeFile(path.join(outDir, `${String(index).padStart(2, '0')}-${label}-${step.screenshot}.png`), Buffer.from(shot.data, 'base64'))
      } else {
        throw new Error(`未知步骤：${JSON.stringify(step)}`)
      }
    }

    await runChecks(scenario.checks, 'final')

    await settleAnimations(cdp, sessionId)
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId)
    await writeFile(path.join(outDir, `${String(index).padStart(2, '0')}-${label}.png`), Buffer.from(shot.data, 'base64'))
    await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier }, sessionId)
  } catch (error) {
    failure = error.message
  } finally {
    try {
      await cdp.send('Target.closeTarget', { targetId })
    } catch {
      /* 页面可能已崩溃 */
    }
  }

  const hardFailures = checks.filter((item) => !item.ok && !item.soft)
  const softFailures = checks.filter((item) => !item.ok && item.soft)
  return {
    name: label,
    title: scenario.title || label,
    viewport,
    passed: !failure && hardFailures.length === 0 && errors.length === 0,
    failure,
    checks,
    hardFailures: hardFailures.length,
    softFailures: softFailures.length,
    errors,
    durationMs: Date.now() - startedAt,
    screenshot: `${String(index).padStart(2, '0')}-${label}.png`,
  }
}

/** 构建产物是否比源码旧：旧了就是在拿旧代码做断言。 */
const staleWarning = async () => {
  const indexFile = path.join(SITE_DIR, 'index.html')
  try {
    const indexStat = await stat(indexFile)
    const srcRoot = path.join(REPO, 'apps/desktop/src')
    let newest = 0
    let newestFile = ''
    const walk = async (dir) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          await walk(full)
        } else if (/\.(tsx?|css|html)$/.test(entry.name)) {
          const info = await stat(full)
          if (info.mtimeMs > newest) {
            newest = info.mtimeMs
            newestFile = full
          }
        }
      }
    }
    await walk(srcRoot)
    if (newest > indexStat.mtimeMs) {
      return `站点产物比源码旧（最新源码 ${path.relative(REPO, newestFile)}），请先跑 python3 tools/e2e/build-site.py`
    }
    return null
  } catch {
    return null
  }
}

const main = async () => {
  try {
    await access(path.join(SITE_DIR, 'index.html'), constants.R_OK)
  } catch {
    console.error('缺少 tools/e2e/out/site/index.html；先跑 python3 tools/e2e/build-site.py')
    process.exit(2)
  }

  const available = SCENARIO_MODULE
    ? (await import(pathToFileURL(path.resolve(SCENARIO_MODULE)).href)).scenarios
    : scenarios
  const selected = ONLY.length > 0 ? available.filter((item) => ONLY.includes(item.name)) : available
  if (selected.length === 0) {
    console.error(`没有匹配的场景：${ONLY.join(', ')}；可用：${available.map((item) => item.name).join(', ')}`)
    process.exit(2)
  }

  const stale = await staleWarning()
  if (stale) console.warn(`! ${stale}`)

  const stamp = new Date()
  const folderName =
    OUT_DIR ||
    `${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, '0')}${String(stamp.getDate()).padStart(2, '0')}-${String(stamp.getHours()).padStart(2, '0')}${String(stamp.getMinutes()).padStart(2, '0')}${String(stamp.getSeconds()).padStart(2, '0')}`
  const outDir = path.isAbsolute(folderName) ? folderName : path.join(RUNS_DIR, folderName)
  await mkdir(outDir, { recursive: true })

  const { server, port } = await startServer(SITE_DIR)
  const baseUrl = `http://127.0.0.1:${port}/`
  let chromePath
  try {
    chromePath = await findChrome()
  } catch (error) {
    server.close()
    console.error(error.message)
    process.exit(2)
  }

  const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'glossa-ui-'))
  const chromeArgs = [
    `--remote-debugging-port=0`,
    `--user-data-dir=${userDataDir}`,
    '--remote-allow-origins=*',
    '--lang=zh-CN',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    // Keep sandboxed same-site frames in the inspected CDP target for DOM assertions.
    '--disable-features=IsolateSandboxedIframes',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--font-render-hinting=none',
    'about:blank',
  ]
  if (!HEADED) chromeArgs.unshift('--headless=new')
  const chrome = spawn(chromePath, chromeArgs, { stdio: 'ignore' })

  let cdp = null
  let results = []
  try {
    const debugPort = await waitForDevToolsPort(userDataDir)
    cdp = await Cdp.connect(`ws://127.0.0.1:${debugPort.port}${debugPort.browserPath}`)
    for (let index = 0; index < selected.length; index += 1) {
      const scenario = selected[index]
      if (!scenario.viewport) scenario.viewport = { width: 1280, height: 900 }
      console.log(`- ${scenario.name} @ ${scenario.viewport.width}x${scenario.viewport.height}`)
      const result = await runScenario({ cdp, baseUrl, outDir }, scenario, index + 1)
      results.push(result)
      const mark = result.passed ? 'PASS' : 'FAIL'
      console.log(`  ${mark} ${result.durationMs}ms 断言 ${result.checks.length} 条${result.hardFailures ? `，失败 ${result.hardFailures}` : ''}`)
      if (result.failure) console.log(`  步骤失败：${result.failure}`)
      for (const item of result.checks.filter((check) => !check.ok)) {
        console.log(`  ${item.soft ? 'WARN' : 'FAIL'} ${item.id} ${item.detail}`)
      }
      if (result.errors.length > 0) {
        for (const text of result.errors.slice(0, 3)) console.log(`  ERROR ${text.split('\n')[0]}`)
      }
    }
  } finally {
    if (cdp) cdp.close()
    chrome.kill('SIGKILL')
    server.close()
    if (!KEEP) {
      await sleep(200)
      try {
        await rm(userDataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
      } catch {
        /* Chrome 释放临时目录稍慢，不影响结果 */
      }
    }
  }

  const summary = {
    total: results.length,
    passed: results.filter((item) => item.passed).length,
    failed: results.filter((item) => !item.passed).length,
    checks: results.reduce((sum, item) => sum + item.checks.length, 0),
    hardFailures: results.reduce((sum, item) => sum + item.hardFailures, 0),
    softFailures: results.reduce((sum, item) => sum + item.softFailures, 0),
    // 步骤异常与页面报错不会产生断言记录，必须单列，否则「失败 0」会掩盖装置挂掉。
    stepFailures: results.filter((item) => item.failure).length,
    pageErrors: results.reduce((sum, item) => sum + item.errors.length, 0),
  }
  const metrics = {
    startedAt: new Date().toISOString(),
    injectBug: INJECT_BUG,
    site: path.relative(REPO, SITE_DIR),
    stale,
    viewports: [...new Set(results.map((item) => `${item.viewport.width}x${item.viewport.height}`))],
    summary,
    scenarios: results,
  }
  await writeFile(path.join(outDir, 'metrics.json'), JSON.stringify(metrics, null, 2))

  console.log('')
  console.log(`场景 ${summary.passed}/${summary.total} 通过，断言 ${summary.checks} 条，失败 ${summary.hardFailures}，警告 ${summary.softFailures}，步骤失败 ${summary.stepFailures}，页面报错 ${summary.pageErrors}`)
  if (summary.checks === 0) {
    console.error('装置故障：没有执行任何断言。先检查站点构建、mock 注入与页面加载，不要把这次结果当成“没有问题”。')
    process.exit(1)
  }
  console.log(`证据：${outDir}`)
  process.exit(summary.failed > 0 ? 1 : 0)
}

main().catch((error) => {
  console.error(error.stack || error.message)
  process.exit(2)
})

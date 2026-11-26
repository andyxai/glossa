const CHANNEL = 'glossa.frame/v1'
const REQUEST_TIMEOUT = 30_000

let nonce = null
let seq = 0
let booted = false
const pending = new Map()
const output = document.getElementById('output')

const write = (text) => {
  output.textContent = text
  window.requestAnimationFrame(() => {
    send({ type: 'request', nonce, id: `resize-${++seq}`, method: 'ui.resize', params: { height: document.documentElement.scrollHeight } })
  })
}

const send = (message) => {
  parent.postMessage({ channel: CHANNEL, ...message }, '*')
}

const request = (method, params) =>
  new Promise((resolve, reject) => {
    const id = `req-${++seq}`
    pending.set(id, { resolve, reject })
    send({ type: 'request', nonce, id, method, params })
    window.setTimeout(() => {
      if (pending.delete(id)) reject(new Error('宿主请求超时'))
    }, REQUEST_TIMEOUT)
  })

const callCap = (cap, target, payload) =>
  request('capability.call', {
    id: `cap-${++seq}`,
    cap,
    ...(target === undefined ? {} : { target }),
    ...(payload === undefined ? {} : { payload }),
  })

let bookId = null
const currentBook = async () => {
  if (bookId) return bookId
  const books = await callCap('library.list')
  const first = Array.isArray(books) ? books[0] : null
  if (!first || typeof first.id !== 'string') throw new Error('书架为空，找不到可查询的书')
  bookId = first.id
  return bookId
}

const summarize = (rows) => (Array.isArray(rows) ? rows.slice(0, 5) : [])

const tools = {
  'hello.count-chars': (input) => {
    const text = typeof input?.text === 'string' ? input.text : ''
    if (!text.trim()) {
      return { ok: false, error: { code: 'INVALID_INPUT', message: 'text 不能为空' } }
    }
    return { ok: true, result: { chars: [...text.replace(/\s+/g, '')].length } }
  },
}

const GLOSSARY = {
  serendipity: {
    headword: 'serendipity',
    body: '意外发现美好事物的运气；由 Horace Walpole 造词。',
  },
  epiphany: {
    headword: 'epiphany',
    body: '顿悟；突然理解某个重要事实的瞬间。',
  },
}

const providers = {
  'hello.dictionary': {
    lookup: (input) => {
      const term = typeof input?.term === 'string' ? input.term.trim() : ''
      if (!term) {
        return { ok: false, error: { code: 'INVALID_INPUT', message: 'term 不能为空' } }
      }
      const entry = GLOSSARY[term.toLowerCase()]
      return {
        ok: true,
        result: {
          term,
          results: entry
            ? [{ headword: entry.headword, body: entry.body, source: '示例词典' }]
            : [],
        },
      }
    },
  },
  'hello.markdown': {
    render: async (input) => {
      const single = typeof input?.bookId === 'string' ? input.bookId : ''
      const books = single
        ? [{ id: single }]
        : await request('capability.call', { id: `cap-${++seq}`, cap: 'library.list' })
      const titles = new Map()
      const rows = []
      for (const book of Array.isArray(books) ? books : []) {
        if (!book || typeof book.id !== 'string') continue
        titles.set(book.id, typeof book.title === 'string' ? book.title : book.id)
        const list = await request('capability.call', {
          id: `cap-${++seq}`,
          cap: 'annotations.list',
          target: book.id,
        })
        if (Array.isArray(list)) rows.push(...list)
      }
      const lines = ['# 示例标注', '', `共 ${rows.length} 条。`]
      for (const [index, item] of rows.entries()) {
        const quote = typeof item?.quote === 'string' ? item.quote : ''
        const note = typeof item?.note === 'string' ? item.note : ''
        const title = titles.get(item?.bookId) ?? item?.bookId ?? ''
        lines.push('', `## ${index + 1}. ${quote}`)
        if (title) lines.push('', `— ${title}`)
        if (note) lines.push('', `> ${note}`)
      }
      return {
        ok: true,
        result: { content: `${lines.join('\n')}\n`, count: rows.length, skipped: 0 },
      }
    },
  },
  'hello.quiz': {
    generate: (input) => {
      const excerpts = Array.isArray(input?.excerpts) ? input.excerpts : []
      const cfi = excerpts
        .map((item) => (item && typeof item.cfi === 'string' ? item.cfi.trim() : ''))
        .find((value) => value.length > 0)
      if (!cfi) {
        return { ok: false, error: { code: 'INVALID_INPUT', message: '缺少可定位的出题材料' } }
      }
      const count = Number.isInteger(input?.count) ? input.count : 1
      const includeSummary = input?.includeSummary === true
      const shortCount = Math.max(1, includeSummary ? count - 1 : count)
      const questions = []
      for (let index = 0; index < shortCount; index += 1) {
        questions.push({
          type: 'short_answer',
          stem: `请说明第 ${index + 1} 段材料的关键主张`,
          rubric: ['指出主张', '说明依据'],
          sourceCfis: [cfi],
        })
      }
      if (includeSummary) {
        questions.push({
          type: 'summary',
          stem: '用两三句话总结本章的核心论证',
          rubric: ['覆盖主旨', '给出结论'],
          sourceCfis: [cfi],
        })
      }
      return { ok: true, result: { questions: questions.slice(0, 10) } }
    },
  },
}

/** 宿主在助手调用能力时下发；这里必须按声明 id 应答，成败都要回 `tool.result`。 */
const runTool = (message) => {
  const handler = tools[message.tool]
  let reply
  if (!handler) {
    reply = { ok: false, error: { code: 'NOT_FOUND', message: `未知能力：${message.tool}` } }
  } else {
    try {
      reply = handler(message.input || {})
    } catch (error) {
      reply = { ok: false, error: { code: 'INTERNAL', message: error.message } }
    }
  }
  send({ type: 'tool.result', nonce, id: message.id, ...reply })
}

/** 宿主查词时按「槽位 + provider + 方法」下发；应答走 `provider.result`。 */
const runProvider = async (message) => {
  const handler = providers[message.provider]?.[message.method]
  let reply
  if (!handler) {
    reply = {
      ok: false,
      error: { code: 'NOT_FOUND', message: `未知 provider 方法：${message.provider}/${message.method}` },
    }
  } else {
    try {
      reply = await handler(message.input || {})
    } catch (error) {
      reply = { ok: false, error: { code: 'INTERNAL', message: error.message } }
    }
  }
  send({ type: 'provider.result', nonce, id: message.id, ...reply })
}

/** 宿主主题 → frame 内 CSS 变量。颜色七通道之外还有字体/字号/间距通道；
 *  旧宿主缺省新字段时保留 frame.html 里的兜底默认（见开发指南 §5.8）。 */
const TEXT_SIZE_KEYS = ['xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl']

const applyTheme = (theme) => {
  if (!theme) return
  const root = document.documentElement.style
  const set = (name, value) => {
    if (typeof value === 'string' && value) root.setProperty(name, value)
  }
  set('--surface', theme.surface)
  set('--surface-2', theme.surface2)
  set('--ink', theme.ink)
  set('--ink-muted', theme.inkMuted)
  set('--ink-faint', theme.inkFaint)
  set('--accent', theme.accent)
  set('--line', theme.line)
  set('--sans', theme.fontSans)
  set('--serif', theme.fontSerif)
  set('--mono', theme.fontMono)
  if (theme.textSizes && typeof theme.textSizes === 'object') {
    for (const key of TEXT_SIZE_KEYS) set(`--text-${key}`, theme.textSizes[key])
  }
  if (Array.isArray(theme.spacing)) {
    theme.spacing.forEach((value, index) => {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        root.setProperty(`--space-${index + 1}`, `${value}px`)
      }
    })
  }
}

window.addEventListener('message', (event) => {
  if (event.source !== parent) return
  const data = event.data
  if (!data || data.channel !== CHANNEL) return
  if (data.type === 'init') {
    nonce = data.nonce
    applyTheme(data.theme)
    if (!booted) {
      booted = true
      write(`已连接宿主。可用能力：${(data.capabilities || []).join('、') || '无'}`)
    }
    return
  }
  if (data.type === 'tool.call' && data.nonce === nonce) {
    runTool(data)
    return
  }
  if (data.type === 'provider.call' && data.nonce === nonce) {
    void runProvider(data)
    return
  }
  if (data.type === 'event' && data.nonce === nonce && data.event === 'theme.changed') {
    applyTheme(data.payload)
    return
  }
  if (data.type === 'event' && data.nonce === nonce) {
    write(`收到事件 ${data.event}\n${JSON.stringify(data.payload, null, 2)}`)
    return
  }
  if (data.type === 'response' && data.nonce === nonce) {
    const entry = pending.get(data.id)
    if (!entry) return
    pending.delete(data.id)
    if (data.ok) entry.resolve(data.result)
    else entry.reject(new Error((data.error && data.error.message) || '请求失败'))
  }
})

document.getElementById('count').addEventListener('click', async () => {
  try {
    const count = await request('storage.get', { key: 'count' })
    write(`插件存储里的 count = ${count === null || count === undefined ? 0 : count}`)
  } catch (error) {
    write(`读取失败：${error.message}`)
  }
})

document.getElementById('increment').addEventListener('click', async () => {
  try {
    const current = await request('storage.get', { key: 'count' })
    const next = (typeof current === 'number' ? current : 0) + 1
    await request('storage.set', { key: 'count', value: next })
    write(`已写入 count = ${next}`)
  } catch (error) {
    write(`写入失败：${error.message}`)
  }
})

const bind = (id, run) => {
  document.getElementById(id).addEventListener('click', async () => {
    try {
      write(await run())
    } catch (error) {
      write(`能力调用失败：${error.message}`)
    }
  })
}

bind('books', async () => {
  const list = summarize(await callCap('library.list'))
  return list.length === 0 ? '书架为空。' : list.map((book) => `${book.title}（${book.format}）`).join('\n')
})

bind('annotations', async () => {
  const rows = summarize(await callCap('annotations.list', await currentBook()))
  return rows.length === 0
    ? '这本书还没有标注。'
    : rows.map((row) => `「${row.quote}」${row.note ? ` — ${row.note}` : ''}`).join('\n')
})

bind('notes', async () => {
  const rows = summarize(await callCap('notes.list', await currentBook(), { limit: 5 }))
  return rows.length === 0
    ? '还没有概念笔记。'
    : rows.map((row) => `${row.definition ?? '(无定义)'}${row.truncated ? '…' : ''}`).join('\n')
})

bind('wiki', async () => {
  const rows = summarize(await callCap('wiki.list', await currentBook(), { limit: 5 }))
  return rows.length === 0 ? '还没有编译 Wiki。' : rows.map((row) => row.title).join('\n')
})

bind('entities', async () => {
  const rows = summarize(await callCap('entities.list', await currentBook(), { limit: 5 }))
  return rows.length === 0
    ? '还没有抽取实体。'
    : rows.map((row) => `${row.name}（${row.type}）`).join('\n')
})

bind('mastery', async () => {
  const rows = summarize(await callCap('mastery.list', undefined, { limit: 5 }))
  return rows.length === 0
    ? '还没有掌握度记录。'
    : rows.map((row) => `${row.name}：${row.state} ${Math.round(row.value * 100)}%`).join('\n')
})

bind('review', async () => {
  const rows = summarize(await callCap('review.list', undefined, { limit: 5 }))
  return rows.length === 0
    ? '复习队列为空。'
    : rows.map((row) => `${row.name}（第 ${row.reps} 次）`).join('\n')
})

document.getElementById('subscribe').addEventListener('click', async () => {
  try {
    const reply = await request('events.subscribe', {
      topics: ['reading.opened', 'reading.chapterFinished', 'annotation.created', 'wiki.compiled'],
    })
    const topics = Array.isArray(reply?.topics) ? reply.topics : []
    write(`已订阅：${topics.join('、')}\n打开书籍、读完一章、添加标注或编译知识后会在这里显示事件。`)
  } catch (error) {
    write(`订阅失败：${error.message}`)
  }
})

send({ type: 'ready' })

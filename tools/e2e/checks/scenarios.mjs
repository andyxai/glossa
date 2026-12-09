/**
 * UI 断言场景：每个场景 = 视口 + 夹具 + 操作步骤 + 断言。
 * 断言 ID 与 docs/iterations/TEST-PLAN.md §5 的编号对应，失败时能直接回查验收卡。
 */

import { readFileSync } from 'node:fs'

const helloFrame = JSON.parse(readFileSync(new URL('../../../extensions/plugins/hello-frame/manifest.json', import.meta.url), 'utf8'))

const BOOKS = [
  { title: '测试之书', author: '测试作者', format: 'epub' },
  { title: '星图笔记', author: '测试作者', format: 'txt' },
  { title: 'PDF 测试册', author: null, format: 'pdf' },
  { title: '认知科学与学习', author: '王五', format: 'epub' },
]

const OCR_LAYOUT = (() => {
  const ref = ($ref) => ({ $ref })
  const prov = (page_no, l, b, r, t) => [{ page_no, bbox: { l, b, r, t, coord_origin: 'BOTTOMLEFT' } }]
  return {
    pages: { 1: { size: { width: 612, height: 792 } }, 2: { size: { width: 612, height: 792 } } },
    body: { self_ref: '#/body', children: ['#/texts/0', '#/pictures/0', '#/texts/2'].map(ref) },
    texts: [
      { self_ref: '#/texts/0', label: 'section_header', text: '识别的章节', level: 1, prov: prov(1, 50, 655, 250, 702) },
      { self_ref: '#/texts/1', label: 'caption', text: '原始图注', prov: prov(1, 50, 335, 200, 353) },
      { self_ref: '#/texts/2', label: 'text', text: '原始第二页的正文', prov: prov(2, 50, 610, 420, 640) },
    ],
    pictures: [{ self_ref: '#/pictures/0', label: 'picture', children: [ref('#/texts/1')], captions: [ref('#/texts/1')], prov: prov(1, 50, 370, 390, 620) }],
  }
})()

const PROJECT = {
  id: 'project-1',
  title: '认知科学入门',
  goal: '能讲清工作记忆、组块与认知负荷。',
  books: [
    { bookId: 'seed-1', role: 'core' },
    { bookId: 'seed-4', role: 'reference' },
  ],
}

/** 书签夹具：面板一打开就有内容，不依赖「定位就绪后点添加」的时序。 */
const BOOKMARKS = [
  {
    bookId: 'seed-1',
    cfi: 'epubcfi(/6/4!/4/2/2[c1])',
    fraction: 0.15,
    chapter: '第一章 夜读',
    label: '月光的段落',
  },
]

/**
 * 知识库/助手要求正文 ≥ MIN_KNOWLEDGE_CHARS(2000)。
 * 原夹具书只有两百多字，这两个入口按产品设计会被禁用——之前书根本没打开，反而掩盖了这一点。
 * 这里造一本三千字以上的长文，让需要正文档位的面板能真正被打开。
 */
const LONG_TEXT = Array.from({ length: 12 }, (_, index) =>
  `第 ${index + 1} 段。学习不是把信息搬进脑子，而是让新旧知识发生连接。` +
  '工作记忆容量有限，组块能把零散信息压缩成可操作的单元；' +
  '间隔复习让记忆在遗忘曲线的下坡处被重新拉起，交错练习则迫使大脑每次都重新选择策略。' +
  '把这些机制放进真实的阅读与讲述里，比反复重读更能留下可迁移的理解。' +
  '理解了机制之后，还要能用自己的话讲给别人听，讲不通的地方就是下一次复习的起点。',
).join('\n\n')
const LONG_BOOK = {
  title: '长文练习册',
  author: '测试作者',
  format: 'txt',
  bytes: Buffer.from(LONG_TEXT, 'utf8').toString('base64'),
}


/** 语言与首启状态固定下来，场景只断言业务界面。 */
const locale = {
  locale: 'zh-Hans',
  settings: { global: { 'ai.onboarding': true } },
}

const composerTypographyCheck = (id) => ({
  id,
  kind: 'custom',
  code: `(() => {
    const panel = document.querySelector('.assistant-composer')
    const fields = ['textarea', '.assistant-source-row select', '.assistant-source-row button',
      '.assistant-send', '.assistant-hint'].map(selector => panel?.querySelector(selector))
    if (fields.some(element => !element)) return { ok: false, detail: '助手输入区缺少控件' }
    const styles = fields.map(element => getComputedStyle(element))
    const fontSize = styles[0].fontSize
    const fontFamily = styles[0].fontFamily
    const [select, manage, send] = fields.slice(1, 4).map(element => element.getBoundingClientRect())
    const controlHeight = matchMedia('(pointer: coarse)').matches ? 44 : 36
    const ok = styles.every(style => style.fontSize === fontSize && style.fontFamily === fontFamily)
      && styles[1].appearance === 'none'
      && Math.abs(select.height - manage.height) <= 1
      && Math.abs(select.height - send.height) <= 1
      && Math.abs(select.top - manage.top) <= 1 && Math.abs(select.top - send.top) <= 1
      && select.height >= controlHeight
    return { ok, detail: styles.map(style => style.fontSize).join(' / ')
      + '；控件高度 ' + [select.height, manage.height, send.height].join(' / ') }
  })()`,
})

const CHAPTER_SOURCE = 'cfi://seed-1/ch1/0'
const CHAPTER_POINT = '组块的作用是把零散信息整理为可处理的单元。'
const CHAPTER_EXCERPT = '第 1 段。学习不是把信息搬进脑子，而是让新旧知识发生连接。'
const CHAPTER_WIKI = {
  id: 'seed-1-wiki-ch1',
  bookId: 'seed-1',
  path: 'chapters/seed-1-ch1.md',
  title: '学习与记忆 · 章节总结',
  content: '# 学习与记忆\n\n' + CHAPTER_POINT,
  sourceCfis: [CHAPTER_SOURCE],
}
const CONCEPT_WIKI = {
  id: 'seed-1-wiki-wm-by-id',
  bookId: 'seed-1',
  path: 'concepts/seed-1-wm.md',
  title: '工作记忆 · 概念详情',
  content: '# 工作记忆\n\n## 要点\n\n容量约为 4 个组块。',
}
const ORIGINAL_DEFINITION = '在短时间内保持并操作少量信息的有限容量系统。'
const EXPLANATION = '工作记忆让你暂时记住手头正在处理的信息。'
const ANALOGY = '工作记忆像一张只能摊开几张纸的桌子。'
const ANALOGY_BOUNDARY = '桌面面积固定，组块却能改变可以处理的信息量。'
const FIRST_ANSWER = '压缩成可操作的单元'
const QUIZ_RATIONALE = '原文说组块能把零散信息压缩成可操作的单元。'
const CHAPTER_QUIZ = {
  questions: [
    {
      type: 'summary',
      stem: '用一句话总结本章对学习的解释。',
      rubric: ['学习让新旧知识发生连接', '组块能整理零散信息'],
      sourceCfis: [CHAPTER_SOURCE],
    },
    {
      type: 'single_choice',
      stem: '根据原文，组块如何整理零散信息？',
      options: ['逐条记录细节', FIRST_ANSWER, '扩大记忆总容量', '消除旧知识的影响'],
      answerIndex: 1,
      explanation: QUIZ_RATIONALE,
      sourceCfis: [CHAPTER_SOURCE],
    },
    {
      type: 'single_choice',
      stem: '原文怎样描述工作记忆的容量？',
      options: ['不受限制', '等于信息的字数', '容量有限', '无法处理组块'],
      answerIndex: 2,
      explanation: '原文开头指出工作记忆容量有限。',
      sourceCfis: [CHAPTER_SOURCE],
    },
  ],
}
const knowledgePracticeSeed = (wikiPages, aiResponses) => ({
  ...locale,
  books: [LONG_BOOK],
  wikiPages,
  aiResponses,
  settings: {
    global: {
      ...locale.settings.global,
      'ai.providers': {
        e2e: { kind: 'openai', model: 'mock', baseUrl: 'https://glossa-e2e.invalid/v1', noKey: true },
      },
    },
  },
})

const chapterPractice = 'section[aria-label="章节自测"]'
const chapterEntry = `${chapterPractice} > .knowledge-sources .knowledge-chip`
const recallInput = `${chapterPractice} textarea[aria-label="用一句话写下本章要点"]`
const conceptDetail = '.knowledge-page-view'
const conceptAidButton = `${conceptDetail} .knowledge-chip`
const conceptOrigin = `${conceptDetail} [aria-label="原文出处"] button`
const originalQuote = `${conceptDetail} > .knowledge-note`
const originalDefinition = `${conceptDetail} > .knowledge-concept-def`

const openKnowledgeWikiSteps = [
  { clickText: { selector: '.app-nav-item', text: '书库' } },
  { waitFor: '.book-card-open' },
  { click: '.book-card-open' },
  { waitFor: '.reader-bar [aria-label="知识库"]:not([disabled])' },
  { click: '.reader-bar [aria-label="知识库"]' },
  { waitFor: '#knowledge-tab-wiki' },
  { click: '#knowledge-tab-wiki' },
  { waitFor: '.knowledge-page-link:not([disabled])' },
]

const openWikiPageSteps = (title, target) => [
  { clickText: { selector: '.knowledge-page-link:not([disabled])', text: title } },
  { waitFor: target },
]

// N10–N17 是设计文档编号。运行时提示使用 React 生成的 ID，以控件的 aria-describedby 为准。
const featureHintSteps = (id, selector, text, message) => {
  const tooltipFor = `(() => {
    const wanted = ${JSON.stringify(text)}
    const trigger = Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
      .find((node) => node.matches(':hover') && (wanted === undefined || node.innerText.trim() === wanted))
    const ids = trigger?.getAttribute('aria-describedby')?.split(/\\s+/) || []
    return ids.map((value) => document.getElementById(value))
      .find((node) => node?.matches('[role="tooltip"]') && node.checkVisibility())
  })()`
  return [
    { hover: { selector, text } },
    { waitFor: { expr: tooltipFor, label: `${id} ${text || '回忆输入'}的提示`, timeout: 2500 } },
    {
      stage: '悬停提示',
      assert: [{
        id,
        kind: 'custom',
        code: `(() => {
          const text = ${tooltipFor}?.innerText.trim() || ''
          return { ok: text === ${JSON.stringify(message)}, detail: text || '悬停控件未关联可见的提示' }
        })()`,
      }],
    },
  ]
}

const mockAiCheck = (id, count, includes = '') => ({
  id,
  kind: 'custom',
  code: `(() => {
    const requests = window.__GLOSSA_DEBUG__.aiRequests
    const last = requests.at(-1)?.messages.find((item) => item.role === 'user')?.content || ''
    const matches = !${JSON.stringify(includes)} || last.includes(${JSON.stringify(includes)})
    return { ok: requests.length === ${count} && matches, detail: 'mock 模型请求 ' + requests.length + ' 次，材料' + (matches ? '符合预期' : '缺少预期内容') }
  })()`,
})

/**
 * 通用扫查断言：不依赖具体页面字段，任何界面都能跑。
 * 用来把 TEST-PLAN §5 的「盒非零 / 无遮挡 / 无溢出」铺到原方案未覆盖的界面。
 */
const sweepChecks = (prefix) => [
  { id: `${prefix}-U1`, kind: 'pageNoOverflow' },
  {
    id: `${prefix}-U2`,
    kind: 'custom',
    code: `(() => {
      const VIS = { visibilityProperty: true, opacityProperty: true }
      const bad = []
      let seen = 0
      for (const el of document.querySelectorAll('h1,h2,h3,h4,p,span,button,label,td,th,li,a,time,option')) {
        if (el.checkVisibility && !el.checkVisibility(VIS)) continue
        if (el.children.length > 0) continue
        const text = (el.innerText || el.textContent || '').trim()
        if (!text) continue
        seen += 1
        const r = el.getBoundingClientRect()
        if (r.width <= 0 || r.height <= 0) {
          bad.push(el.tagName + ':' + text.slice(0, 12))
        }
      }
      return { ok: bad.length === 0, detail: bad.length ? '零尺寸文本 ' + bad.length + '/' + seen + ' 处：' + bad.slice(0, 3).join('；') : '叶子文本 ' + seen + ' 处盒尺寸正常' }
    })()`,
  },
  {
    id: `${prefix}-U3`,
    kind: 'custom',
    code: `(() => {
      const VIS = { visibilityProperty: true, opacityProperty: true }
      const visible = (el) => !el.checkVisibility || el.checkVisibility(VIS)
      const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(visible)
      const topDialog = dialogs.length ? dialogs[dialogs.length - 1] : null
      const bad = []
      let seen = 0
      let behindModal = 0
      let clipped = 0
      // 可滚动容器会把内容裁在可视区外：中心点落在裁切区之外的按钮，
      // 滚动后才可点，不算「被别的元素挡住」。
      const clippedByScroll = (el, cx, cy) => {
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          const cs = getComputedStyle(p)
          const clipsX = /(auto|scroll|hidden|clip)/.test(cs.overflowX)
          const clipsY = /(auto|scroll|hidden|clip)/.test(cs.overflowY)
          if (!clipsX && !clipsY) continue
          const pr = p.getBoundingClientRect()
          if (cx < pr.left + 1 || cx > pr.right - 1 || cy < pr.top + 1 || cy > pr.bottom - 1) return true
        }
        return false
      }
      for (const el of document.querySelectorAll('button,[role="button"],a[href]')) {
        if (!visible(el)) continue
        if (el.disabled) continue
        const r = el.getBoundingClientRect()
        if (r.width <= 0 || r.height <= 0) continue
        const cx = r.left + r.width / 2
        const cy = r.top + r.height / 2
        if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) continue
        if (clippedByScroll(el, cx, cy)) { clipped += 1; continue }
        seen += 1
        const hit = document.elementFromPoint(cx, cy)
        if (!hit) { bad.push('无命中:' + (el.innerText || el.className).toString().slice(0, 12)); continue }
        if (el === hit || el.contains(hit) || hit.contains(el)) continue
        // 模态打开时，被模态层盖住的底层按钮属预期遮挡，不算缺陷。
        const hitDialog = hit.closest ? hit.closest('[role="dialog"]') : null
        const hitCls = typeof hit.className === 'string' ? hit.className : ''
        if (topDialog && !topDialog.contains(el) && (hitDialog === topDialog || hit.contains(topDialog) || /backdrop|overlay|mask|scrim/.test(hitCls))) {
          behindModal += 1
          continue
        }
        // 全屏遮罩按钮的中心点通常在内容面板下面，这是遮罩的正常形态（点击面板外区域仍命中它）。
        const ownCls = typeof el.className === 'string' ? el.className : ''
        if (/backdrop|overlay|mask|scrim/.test(ownCls)) { behindModal += 1; continue }
        bad.push((el.innerText || el.getAttribute('aria-label') || el.className || el.tagName).toString().trim().slice(0, 16))
      }
      return { ok: bad.length === 0, detail: bad.length ? '被遮挡按钮 ' + bad.length + '/' + seen + ' 个：' + bad.slice(0, 3).join('；') : '可见按钮 ' + seen + ' 个均可点' + (behindModal ? '（模态后 ' + behindModal + ' 个已排除）' : '') + (clipped ? '（滚动区外 ' + clipped + ' 个已排除）' : '') }
    })()`,
  },
  {
    id: `${prefix}-U4`,
    kind: 'custom',
    code: `(() => {
      const VIS = { visibilityProperty: true, opacityProperty: true }
      const scrollableAncestor = (el) => {
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          const cs = getComputedStyle(p)
          if (/(auto|scroll)/.test(cs.overflowX) && p.scrollWidth > p.clientWidth + 1) return true
        }
        return false
      }
      const bad = []
      for (const el of document.querySelectorAll('body *')) {
        if (el.checkVisibility && !el.checkVisibility(VIS)) continue
        const r = el.getBoundingClientRect()
        if (r.width <= 0 || r.height <= 0) continue
        if (r.right > window.innerWidth + 2 || r.left < -2) {
          // 可横滚容器里的元素滚动后可达，不算越界缺陷。
          if (scrollableAncestor(el)) continue
          const cls = typeof el.className === 'string' ? el.className : ''
          bad.push(el.tagName + '.' + cls.slice(0, 24))
        }
      }
      return { ok: bad.length === 0, detail: bad.length ? '越界元素 ' + bad.length + ' 个：' + bad.slice(0, 3).join('；') : '无元素越出视口（可横滚容器已排除）' }
    })()`,
  },
]

/** 截断断言：长文本允许省略，但必须让用户看出「还有内容」（省略号或 line-clamp），不能硬裁切。 */
const truncationCheck = (id, selector) => ({
  id,
  kind: 'custom',
  code: `(() => {
    const els = Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
    if (els.length === 0) return { ok: false, detail: '没有匹配元素' }
    const bad = []
    for (const el of els) {
      if (el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1) continue
      const cs = getComputedStyle(el)
      const ellipsis = cs.textOverflow === 'ellipsis'
      const clamp = cs.webkitLineClamp && cs.webkitLineClamp !== 'none'
      if (!ellipsis && !clamp) bad.push((el.innerText || '').trim().slice(0, 16))
    }
    return { ok: bad.length === 0, detail: bad.length ? '硬裁切无省略提示 ' + bad.length + ' 处：' + bad.join('；') : '超长文本均有省略号或行数截断提示' }
  })()`,
})

const openSettingsSteps = [
  { waitFor: '.app-nav-item' },
  { clickText: { selector: '.app-nav-item', text: '书库' } },
  { waitFor: '[aria-label="设置"]' },
  { click: '[aria-label="设置"]' },
  { waitFor: '.settings-page' },
]

const settingsSectionSteps = (title, advanced = false) => {
  const selector = advanced
    ? '#settings-nav-advanced .settings-nav-subitem'
    : '.settings-nav > .settings-nav-item:not(.settings-nav-group)'
  return [
    ...(advanced ? [
      { clickText: { selector: '.settings-nav-group[aria-expanded="false"]', text: '高级' } },
      { waitFor: selector },
    ] : []),
    { clickText: { selector, text: title } },
  ]
}

const SETTINGS_SECTIONS = [
  { title: '语义检索', advanced: true },
  { title: '语言与翻译' },
  { title: '阅读' },
  { title: 'AI 与模型' },
  { title: '插件' },
  { title: '观测与评测', advanced: true },
]

const settingsSweepScenarios = SETTINGS_SECTIONS.map(({ title, advanced }, index) => ({
  name: `settings-sweep-${index + 1}`,
  title: `设置分区「${title}」：文字可见、按钮可点、不越界`,
  viewport: { width: 1280, height: 900 },
  seed: { ...locale, books: BOOKS },
  steps: [
    ...openSettingsSteps,
    ...settingsSectionSteps(title, advanced),
    { sleep: 250 },
  ],
  checks: [
    {
      id: `SET-SW${index + 1}-01`,
      kind: 'custom',
      code: `(() => {
        const nav = document.querySelector('.settings-nav-item.is-active')
        const head = document.querySelector('.settings-main h2')
        if (!nav || !head) return { ok: false, detail: '缺少当前分区或标题' }
        const a = (nav.innerText || '').trim()
        const b = (head.innerText || '').trim()
        const expected = ${JSON.stringify(title)}
        return { ok: a === expected && b === expected, detail: '导航：' + a + ' / 标题：' + b }
      })()`,
    },
    ...sweepChecks(`SET-SW${index + 1}`),
  ],
}))

/** 进入观测与评测分区的公共步骤。 */
const obsSteps = [
  ...openSettingsSteps,
  ...settingsSectionSteps('观测与评测', true),
  { waitFor: '.obs-tabs' },
  // 设置页有 180ms 入场动画（opacity 0→1）；不等动画结束，可见性判定会把模态漏掉。
  { sleep: 260 },
]

const TXT_IMPORT_DIALOG = '.ui-dialog-panel[role="dialog"]:has(.txt-import-fields)'
const DOCUMENT_IMPORT_DIALOG = '.ui-dialog-panel[role="dialog"]:has(.doc-import-modes)'
const IMAGE_IMPORT_DIALOG = '.ui-dialog-panel[role="dialog"]:has(.image-book-title)'
const CLOUD_IMPORT_DIALOG = '.ui-dialog-panel[role="dialog"][aria-labelledby="cloud-import-title"]'
const RESTORE_IMPORT_DIALOG = '.ui-dialog-panel[role="dialog"]:has(.reader-import-files)'
const PROJECT_DIALOG = '.ui-dialog-panel[role="dialog"][aria-labelledby="pd-title"]'

const openCloudImportSteps = [
  { click: 'button[aria-label="更多操作"]' },
  { waitFor: '.header-menu [role="menuitem"]' },
  { clickText: { selector: '.header-menu [role="menuitem"]', text: '从网盘导入' } },
  { waitFor: CLOUD_IMPORT_DIALOG },
]

/**
 * 错误态断言（F3）：后端报错时面板必须给出原因，且不能把失败伪装成「暂无数据」空态。
 * emptyPattern 是各 tab 的空态文案正则源码。
 */
const obsErrorChecks = (prefix, emptyPattern) => [
  {
    id: `${prefix}-01`,
    kind: 'custom',
    code: `(() => {
      const pane = document.querySelector('.obs-pane')
      if (!pane) return { ok: false, detail: '没有观测面板' }
      // 去掉下拉框：状态筛选里的「失败」选项不是错误提示，会让原因判定假通过。
      const clone = pane.cloneNode(true)
      clone.querySelectorAll('select').forEach((node) => node.remove())
      const text = (clone.textContent || '').trim()
      const hasReason = /database is locked|失败|错误|无法|重试/.test(text)
      return { ok: hasReason, detail: hasReason ? '有失败原因文案' : '加载失败但界面无任何原因文案，面板正文：' + text.slice(0, 60) }
    })()`,
  },
  {
    id: `${prefix}-02`,
    kind: 'custom',
    code: `(() => {
      const notes = [...document.querySelectorAll('.obs-note')].map((node) => (node.innerText || '').trim())
      const hit = notes.find((text) => new RegExp(${JSON.stringify(emptyPattern)}).test(text))
      return { ok: !hit, detail: hit ? '空态文案：' + hit : '无误导性空态文案' }
    })()`,
  },
  {
    id: `${prefix}-03`,
    kind: 'custom',
    code: `(() => {
      const counts = [...document.querySelectorAll('.obs-count')].map((node) => (node.innerText || '').trim())
      const hit = counts.find((text) => /^共 0 条$|^就绪 0 /.test(text))
      return { ok: !hit, detail: hit ? '失败时仍显示零计数：' + hit : '失败时不显示零计数' }
    })()`,
  },
]

const bookRowChecks = (prefix, rowSelector) => [
  { id: `${prefix}-01`, kind: 'count', selector: rowSelector, expect: { min: 4 } },
  { id: `${prefix}-02`, kind: 'text', selector: '.book-meta h3', expect: { minChars: 2 } },
  { id: `${prefix}-03`, kind: 'noZeroWidth', selector: '.book-meta h3' },
  { id: `${prefix}-04`, kind: 'notClipped', selector: '.book-meta h3' },
  { id: `${prefix}-05`, kind: 'noOverflow', selector: '.book-card' },
  { id: `${prefix}-06`, kind: 'noZeroWidth', selector: '.book-meta p span:first-child' },
]

/**
 * 翻页动画：五种方案逐个切换。夹具书每章一页，翻页必然跨章节，
 * 正好覆盖快照叠层路径。断言分三层：
 * 1) domAttr 穿透闭合影子 DOM 读分页器的 animated / page-turn（设置真的接到引擎）；
 * 2) 翻页后进度变化、正文仍在（动画没把翻页弄丢）；
 * 3) 动画结束后快照 iframe 已移除（domCount 回到 1，无叠层残留）。
 * 卷曲额外在动画中段断言快照存在并截图，证明折页真的在渲染。
 */
const PAGE_TURN_CASES = [
  { chip: '淡化', mode: 'fade', turn: '下一页' },
  { chip: '覆盖', mode: 'cover', turn: '下一页' },
  { chip: '仿真卷曲', mode: 'curl', turn: '下一页' },
  { chip: '无动画', mode: 'none', turn: '上一页' },
  { chip: '滑动', mode: 'slide', turn: '上一页' },
]
const pageTurnSteps = PAGE_TURN_CASES.flatMap(({ chip, mode, turn }, index) => {
  const no = String(index + 1).padStart(2, '0')
  const overlay = mode === 'fade' || mode === 'cover' || mode === 'curl'
  const steps = [
    { clickText: { selector: '.reading-settings-chips.turns button', text: chip } },
    { sleep: 250 },
    {
      assert: [
        { id: `PT-${no}-ANIMATED`, kind: 'domAttr', node: 'foliate-paginator', expect: { attr: 'animated', absent: mode === 'none' } },
        {
          id: `PT-${no}-MODE`,
          kind: 'domAttr',
          node: 'foliate-paginator',
          expect: overlay ? { attr: 'page-turn', value: mode } : { attr: 'page-turn', absent: true },
        },
      ],
    },
    { click: '.reading-settings-close' },
    { sleep: 200 },
    {
      assert: [{
        id: `PT-${no}-BEFORE`,
        kind: 'custom',
        code: `(() => {
          const el = document.querySelector('.reader-percent')
          window.__ptBefore = el ? (el.innerText || '').trim() : null
          return { ok: !!el, detail: '翻页前进度 ' + window.__ptBefore }
        })()`,
      }],
    },
    { click: `[aria-label="${turn}"]` },
  ]
  if (mode === 'curl') {
    steps.push(
      { sleep: 150 },
      { assert: [{ id: 'PT-03-LIVE', kind: 'domCount', count: 'iframe', expect: { min: 2 } }] },
      { screenshot: 'curl-mid' },
      { sleep: 800 },
    )
  } else {
    steps.push({ sleep: 800 })
  }
  steps.push(
    {
      assert: [
        {
          id: `PT-${no}-MOVED`,
          kind: 'custom',
          code: `(() => {
            const el = document.querySelector('.reader-percent')
            const now = el ? (el.innerText || '').trim() : null
            return { ok: !!now && now !== window.__ptBefore, detail: '进度 ' + window.__ptBefore + ' → ' + now }
          })()`,
        },
        { id: `PT-${no}-CLEAN`, kind: 'domCount', count: 'iframe', expect: { min: 1, max: 1 } },
        // 夹具第三/四章只有几十个字，正文存在性按 20 字下限断言
        { id: `PT-${no}-TEXT`, kind: 'domText', expect: { minChars: 20, notIncludes: '打开失败' } },
      ],
    },
    { click: '[aria-label="阅读设置"]' },
    { waitFor: '.reading-settings-panel' },
    { sleep: 200 },
  )
  return steps
})

export const scenarios = [
  {
    name: 'cloud-import-restore-book',
    title: '网盘导入发现原书已在回收站时恢复原书',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS, bookmarks: BOOKMARKS },
    steps: [
      {
        assert: [{
          id: 'LIB-CLOUD-TRASH-SETUP',
          kind: 'custom',
          code: `(() => {
            const invoke = window.__TAURI_INTERNALS__.invoke
            window.__GLOSSA_DEBUG__.state.trashed['seed-1'] = Date.now()
            window.__TAURI_INTERNALS__.invoke = (command, args, options) => {
              if (command !== 'cloud_import_start') return invoke(command, args, options)
              const job = { id: 'cloud-trash-qa', provider: 'direct', stage: 'resolving',
                message: '正在解析链接', fileName: '测试之书.epub', downloaded: 0, total: null,
                bookId: null, bookTitle: null, error: null }
              setTimeout(() => window.__GLOSSA_DEBUG__.emit('cloud-import-progress', {
                ...job, stage: 'error', error: 'book_in_trash:seed-1',
              }), 60)
              return Promise.resolve(job)
            }
            const hidden = !window.__GLOSSA_DEBUG__.books().some(book => book.id === 'seed-1')
            return { ok: hidden, detail: '模拟原书在回收站，网盘导入任务会收到内容哈希重复' }
          })()`,
        }],
      },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      ...openCloudImportSteps,
      { fill: { selector: `${CLOUD_IMPORT_DIALOG} .cloud-import-textarea`, value: 'https://example.com/book.epub' } },
      { waitFor: `${CLOUD_IMPORT_DIALOG} .cloud-import-detected` },
      { waitFor: `${CLOUD_IMPORT_DIALOG} .cloud-import-actions .cloud-import-btn.primary:enabled` },
      { clickText: { selector: `${CLOUD_IMPORT_DIALOG} .cloud-import-actions .cloud-import-btn.primary`, text: '导入这本书' } },
      { waitFor: RESTORE_IMPORT_DIALOG },
      {
        assert: [
          { id: 'LIB-CLOUD-TRASH-TITLE', kind: 'text', selector: `${RESTORE_IMPORT_DIALOG} .ui-panel-header-title`, expect: { includes: '导入的书籍已在回收站' } },
          { id: 'LIB-CLOUD-TRASH-FILE', kind: 'text', selector: `${RESTORE_IMPORT_DIALOG} .reader-import-files li`, expect: { includes: '测试之书.epub' } },
        ],
      },
      { clickText: { selector: `${RESTORE_IMPORT_DIALOG} .dialog-actions button`, text: '恢复书籍' } },
      { waitFor: { expr: `document.querySelector('.notice-banner')?.textContent.includes('已从回收站恢复书籍')` } },
    ],
    checks: [{
      id: 'LIB-CLOUD-TRASH-01',
      kind: 'custom',
      code: `(() => {
        const restored = window.__GLOSSA_DEBUG__.books().filter(book => book.id === 'seed-1')
        const bookmarks = window.__GLOSSA_DEBUG__.state.bookmarks
        return { ok: restored.length === 1 && bookmarks.some(bookmark => bookmark.bookId === 'seed-1'),
          detail: '恢复了同一书籍 ID 和原书签' }
      })()`,
    }],
  },
  {
    name: 'desktop-reader-tools',
    title: '桌面划词：复制问题打开目标、从词典返回原书',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: '.book-card-open' },
      { click: '.book-card-open' },
      { waitFor: { expr: `Boolean(document.querySelector('.reader [aria-label="快速添加书签"]:enabled'))` } },
      {
        assert: [{
          id: 'RD-EXTERNAL-SETUP',
          kind: 'custom',
          code: `(() => {
            const view = document.querySelector('foliate-view')
            if (!view) return { ok: false, detail: '阅读器尚未加载' }
            const calls = window.readerToolsChecks = { urls: [], clipboard: '' }
            const invoke = window.__TAURI_INTERNALS__.invoke
            window.__TAURI_INTERNALS__.invoke = (command, args, options) => {
              if (command === 'open_reader_search') calls.urls.push(args.url)
              return invoke(command, args, options)
            }
            Object.defineProperty(navigator, 'clipboard', {
              configurable: true,
              value: { writeText: async (text) => { calls.clipboard = text } },
            })
            view.dispatchEvent(new CustomEvent('glossa-text-selection', {
              detail: { quote: 'studio', cfi: 'epubcfi(/6/2!/4/2/2)',
                rect: new DOMRect(300, 260, 100, 25), fraction: 0, section: 0 },
            }))
            return { ok: true, detail: '已模拟单词选区' }
          })()`,
        }],
      },
      { clickText: { selector: '.annotation-action', text: '更多操作' } },
      { clickText: { selector: '.annotation-action', text: '去其他 App 提问' } },
      { clickText: { selector: '.dialog-actions button', text: '复制并打开' } },
      { waitFor: { expr: `window.readerToolsChecks.urls.length === 1` } },
      { clickText: { selector: '.dialog-actions button', text: '关闭' } },
      { clickText: { selector: '.annotation-action', text: '更多操作' } },
      { clickText: { selector: '.annotation-action', text: '用其他词典打开' } },
      {
        assert: [{
          id: 'RD-EXTERNAL-DICTIONARY',
          kind: 'custom',
          code: `(() => {
            const select = document.querySelector('.reader-tools-fields select')
            if (!select) return { ok: false, detail: '没有词典选择器' }
            select.value = 'wiktionary'
            select.dispatchEvent(new Event('change', { bubbles: true }))
            return { ok: true, detail: '已选择维基词典' }
          })()`,
        }],
      },
      { clickText: { selector: '.dialog-actions button', text: '打开词典' } },
      { waitFor: { expr: `window.readerToolsChecks.urls.length === 2` } },
      { clickText: { selector: '.dialog-actions button', text: '关闭' } },
    ],
    checks: [{
      id: 'RD-EXTERNAL-01',
      kind: 'custom',
      code: `(() => {
        const { urls, clipboard } = window.readerToolsChecks
        const [ask, dictionary] = urls.map((value) => new URL(value))
        const ok = clipboard === '请解释这段文字的意思，并指出关键词。\\n\\nstudio'
          && ask.href === 'https://chatgpt.com/'
          && dictionary.hostname.endsWith('.wiktionary.org')
          && dictionary.searchParams.get('search') === 'studio'
          && Boolean(document.querySelector('.reader foliate-view'))
        return { ok, detail: ok ? '问题仅进入剪贴板，词条交给词典，阅读器保留原书' : '载荷或返回状态不一致' }
      })()`,
    }],
  },
  {
    name: 'android-reader-app-target',
    title: 'Android 划词选定本机 AI，卸载后可重新选择，并逐层返回',
    viewport: { width: 360, height: 640 },
    userAgent: 'Mozilla/5.0 (Linux; Android 17) AppleWebKit/537.36 Mobile Safari/537.36',
    seed: { ...locale, books: BOOKS },
    steps: [
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: '.book-card-open' },
      { click: '.book-card-open' },
      { waitFor: { expr: `Boolean(document.querySelector('.reader foliate-view')?.renderer)` } },
      { assert: [{ id: 'RD-APP-SETUP', kind: 'custom', code: `(() => {
        const view = document.querySelector('foliate-view')
        if (!view) return { ok: false, detail: '阅读器尚未加载' }
        const calls = window.readerAppCalls = []
        window.installedReaderApps = ['doubao', 'chatgpt', 'grok']
        const invoke = window.__TAURI_INTERNALS__.invoke
        window.__TAURI_INTERNALS__.invoke = (command, args, options) => {
          if (command === 'installed_reader_ask_apps') return Promise.resolve(window.installedReaderApps)
          if (command === 'share_reader_question') {
            calls.push(args)
            return Promise.resolve(null)
          }
          return invoke(command, args, options)
        }
        window.selectReaderPassage = () => view.dispatchEvent(new CustomEvent('glossa-text-selection', {
          detail: { quote: 'studio', cfi: 'epubcfi(/6/2!/4/2/2)',
            rect: new DOMRect(120, 250, 100, 25), fraction: 0, section: 0 },
        }))
        window.selectReaderPassage()
        return { ok: true, detail: '已模拟划词' }
      })()` }] },
      { waitFor: { expr: `(() => {
        if (document.querySelector('.annotation-toolbar')) return true
        window.selectReaderPassage()
        return false
      })()` } },
      { clickText: { selector: '.annotation-primary-actions button', text: '问外部 AI' } },
      { waitFor: '.reader-ask-apps input[value="doubao"]:enabled' },
      { assert: [{ id: 'RD-APP-NARROW', kind: 'custom', code: `(() => {
        const header = document.querySelector('.reader-bar')
        const panel = document.querySelector('.reader-ask-dialog')
        const footer = panel.querySelector('.dialog-actions').getBoundingClientRect()
        const visible = footer.bottom <= panel.getBoundingClientRect().bottom
        const ok = visible && header.scrollWidth <= header.clientWidth
        return { ok, detail: '窄屏时阅读工具栏不溢出，提问确认按钮始终可见' }
      })()` }] },
      { assert: [{ id: 'RD-APP-PREVIEW', kind: 'custom', code: `(() => {
        const choices = [...document.querySelectorAll('.reader-ask-apps input')]
        const missing = choices.filter(({ disabled }) => disabled).map(({ value }) => value)
        const ok = choices.map(({ value }) => value).join(',') === 'doubao,qianwen,chatgpt,grok,system'
          && missing.join(',') === 'qianwen' && choices.every(({ checked }) => !checked)
          && window.readerAppCalls.length === 0
        return { ok, detail: '仅开放已安装的 AI 和系统分享菜单，等待用户明确选择' }
      })()` }] },
      { click: '.reader-ask-apps input[value="doubao"]' },
      { clickText: { selector: '.dialog-actions button', text: '打开提问应用' } },
      { waitFor: { expr: `window.readerAppCalls.length === 1 && !document.querySelector('.reader-tools-fields')` } },
      { assert: [{ id: 'RD-APP-REOPEN', kind: 'custom', code: `(() => {
        window.selectReaderPassage()
        return { ok: true, detail: '再次划词' }
      })()` }] },
      { waitFor: { expr: `(() => {
        if (document.querySelector('.annotation-toolbar')) return true
        window.selectReaderPassage()
        return false
      })()` } },
      { clickText: { selector: '.annotation-primary-actions button', text: '问外部 AI' } },
      { waitFor: { expr: `document.querySelector('.reader-ask-default strong')?.textContent === '豆包'` } },
      { assert: [{ id: 'RD-APP-UNINSTALL', kind: 'custom', code: `(() => {
        window.installedReaderApps = ['chatgpt', 'grok']
        window.dispatchEvent(new Event('focus'))
        return { ok: true, detail: '模拟从系统设置卸载后回到应用' }
      })()` }] },
      { waitFor: '.reader-ask-apps input[value="doubao"]:disabled' },
      { assert: [{ id: 'RD-APP-BACK-DIALOG', kind: 'custom', code: `({
        ok: window.__glossaAndroidBack?.() === true
          && Boolean(document.querySelector('.reader')), detail: '外部提问弹窗响应 Android 返回'
      })` }] },
      { waitFor: { expr: `!document.querySelector('.reader-tools-fields')` } },
      { assert: [{ id: 'RD-APP-BACK-SELECTION', kind: 'custom', code: `({
        ok: window.__glossaAndroidBack?.() === true, detail: '第二次返回取消划词'
      })` }] },
      { waitFor: { expr: `Boolean(document.querySelector('.reader')) && !document.querySelector('.annotation-toolbar')` } },
      { assert: [{ id: 'RD-APP-BACK-READER', kind: 'custom', code: `({
        ok: window.__glossaAndroidBack?.() === true, detail: '第三次返回关闭阅读器'
      })` }] },
      { waitFor: '.book-card-open' },
      { assert: [{ id: 'RD-APP-BACK-LIBRARY', kind: 'custom', code: `({
        ok: window.__glossaAndroidBack?.() === true, detail: '书库返回此前访问的首页'
      })` }] },
      { waitFor: { expr: `document.querySelector('.app-nav-item[aria-current="page"]')?.textContent.trim() === '首页'` } },
    ],
    checks: [{ id: 'RD-APP-PAYLOAD', kind: 'custom', code: `(() => {
      const [request] = window.readerAppCalls
      return { ok: request.target === 'doubao' && request.text.endsWith('\\n\\nstudio')
        && window.readerAppCalls.length === 1, detail: '只在确认后把问题和选文发给配置的目标' }
    })()` }],
  },
  ...['desktop', 'android'].map((platform) => ({
    name: `${platform}-folder-import`,
    title: '从导入菜单扫描目录，按封面勾选并导入',
    viewport: platform === 'android' ? { width: 320, height: 568 } : { width: 1280, height: 900 },
    userAgent: platform === 'android'
      ? 'Mozilla/5.0 (Linux; Android 17) AppleWebKit/537.36 Mobile Safari/537.36'
      : undefined,
    seed: { ...locale, books: BOOKS },
    steps: [
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { assert: [{ id: 'LIB-SCAN-SETUP', kind: 'custom', code: `(() => {
        const path = '/mock/Reports/folder-scan.pdf'
        const other = '/mock/Reports/other.pdf'
        const extra = ${platform === 'android'} ? Array.from({ length: 14 }, (_, index) =>
          '/mock/Reports/nested/extra-' + (index + 1) + '.pdf') : []
        const files = [other, ...extra, path]
        const pdf = Uint8Array.from(atob(window.__GLOSSA_FIXTURES__.pdf), (char) => char.charCodeAt(0))
        for (const file of files) window.__GLOSSA_DEBUG__.mockFiles[file] = pdf
        const folder = { id: 'downloads', name: 'Downloads', available: true, pending: 0, excluded: [], location: '/mock/Downloads' }
        let authorized = ${platform !== 'android'}
        const calls = window.readerFolderCalls = []
        const invoke = window.__TAURI_INTERNALS__.invoke
        window.__TAURI_INTERNALS__.invoke = (command, args, options) => {
          calls.push([command, args])
          if (command === 'list_reader_folders') return Promise.resolve({ folders: authorized ? [{ ...folder, preset: ${platform === 'android'} ? null : 'downloads' }] : [] })
          if (command === 'pick_reader_folder') {
            authorized = true
            return Promise.resolve(folder)
          }
          if (command === 'scan_reader_folder') return Promise.resolve({
            status: 'ok', visited: files.length + 1, ignored: 1, limited: false,
            selection: { id: 'scan-one', files: files.map((file) => ({
              name: file.split('/').at(-1), supported: true,
              relativePath: file.slice('/mock/'.length), sizeBytes: pdf.length,
            })) },
          })
          if (command === 'read_reader_scan_preview') {
            const { offset, length } = args.range
            return Promise.resolve(pdf.slice(offset, offset + length).buffer)
          }
          if (command === 'stage_reader_books') return Promise.resolve({
            paths: args.selectedIndexes.map(index => files[index]), failures: [],
          })
          return invoke(command, args, options)
        }
        return { ok: true, detail: '已准备扫描和导入结果' }
      })()` }] },
      { click: '.app-header-import' },
      { clickText: { selector: '.header-menu [role="menuitem"]', text: '扫描指定文件夹' } },
      ...(platform === 'android' ? [
        { assert: [{ id: 'LIB-SCAN-RECOMMENDED', kind: 'text', selector: '.reader-scan-settings select option[value=""]', expect: { includes: '下载文件夹 · 推荐' } }] },
        { clickText: { selector: '.reader-scan-settings button', text: '选择下载目录' } },
      ] : []),
      { waitFor: { expr: `Boolean(document.querySelector('.dialog-body select option[value="downloads"]'))` } },
      { assert: [{ id: 'LIB-SCAN-PRESET', kind: 'custom', code: `(() => {
        const select = document.querySelector('.dialog-body select')
        select.value = 'downloads'
        select.dispatchEvent(new Event('change', { bubbles: true }))
        return { ok: ${platform === 'android'}
          ? window.readerFolderCalls.some(([command, args]) => command === 'pick_reader_folder' && args.downloads === true)
          : select.selectedOptions[0].textContent === '下载文件夹', detail: '扫描从下载目录开始' }
      })()` }] },
      { assert: [{ id: 'LIB-SCAN-FORMATS', kind: 'custom', code: `(() => {
        const checked = [...document.querySelectorAll('.reader-scan-formats input:checked')].map(input => input.parentElement.textContent.trim())
        document.querySelector('.reader-scan-formats label:nth-child(3) input').click()
        return { ok: checked.join(',') === 'PDF,EPUB', detail: '旧目录默认只勾选 PDF 和 EPUB' }
      })()` }] },
      { clickText: { selector: '.dialog-actions button', text: '开始扫描' } },
      { waitFor: { expr: `document.querySelector('.reader-scan-card .book-cover img')?.naturalWidth > 0` } },
      { assert: [{ id: 'LIB-SCAN-PREVIEW', kind: 'custom', code: `(() => ({
        ok: document.querySelector('.reader-scan-card:last-child .reader-scan-file-path').textContent === 'Reports/folder-scan.pdf'
          && document.querySelector('.reader-scan-file-size').textContent.endsWith(' KB')
          && window.readerFolderCalls.some(([cmd, args]) => cmd === 'scan_reader_folder' && args.sourceId === 'downloads' && args.formats.join(',') === 'pdf,epub,txt')
          && window.readerFolderCalls.some(([cmd, args]) => cmd === 'read_reader_scan_preview' && args.batchId === 'scan-one' && args.range.length > 0)
          && !window.readerFolderCalls.some(([cmd]) => cmd === 'stage_reader_books')
          && (${platform === 'android'} || document.querySelector('.reader-scan-results').getBoundingClientRect().height >= window.innerHeight * 0.5)
          && document.querySelector('.reader-scan-results').getBoundingClientRect().right <= window.innerWidth
          && document.querySelector('.reader-scan-actions .primary').disabled
          && document.querySelector('.reader-scan-actions .primary').getBoundingClientRect().bottom <= window.innerHeight,
        detail: '按块读取 PDF 渲染真实封面，勾选的格式传给扫描入口，尚未导入',
      }))()` }] },
      ...(platform === 'android' ? [
        { assert: [{ id: 'LIB-SCAN-PHONE-ROW', kind: 'custom', code: `(() => {
          const shelf = document.querySelector('.reader-scan-results').getBoundingClientRect()
          const [first, second] = [...document.querySelectorAll('.reader-scan-card')].map(card => card.getBoundingClientRect())
          return {
            ok: Math.abs(first.top - second.top) < 1 && second.right <= shelf.right
              && first.bottom <= shelf.bottom && second.bottom <= shelf.bottom,
            detail: '320px 窄屏第一行应完整显示两本书及文件名'
          }
        })()` }] },
        { click: '.reader-scan-settings-details summary' },
        { assert: [{ id: 'LIB-SCAN-PHONE-RESCAN', kind: 'custom', code: `({
          ok: [...document.querySelectorAll('.reader-scan-settings-details[open] button')]
            .some(button => button.textContent.trim() === '开始扫描' && !button.disabled),
          detail: '展开扫描设置后可以重新扫描'
        })` }] },
        { click: '.reader-scan-settings-details summary' },
        ...Array.from({ length: 10 }, () => ({ touchSwipe: { selector: '.reader-scan-results', direction: 'up' } })),
        { assert: [{ id: 'LIB-SCAN-PHONE-SWIPE', kind: 'custom', code: `(() => {
          const shelf = document.querySelector('.reader-scan-results')
          const last = shelf.lastElementChild.getBoundingClientRect()
          const bounds = shelf.getBoundingClientRect()
          return {
            ok: shelf.scrollTop > 0 && last.top >= bounds.top && last.bottom <= bounds.bottom
              && !shelf.querySelector('.reader-scan-card-check:checked'),
            detail: '实际触摸滚动到最后一项，滑动过程不勾选文件'
          }
        })()` }] },
        { click: '.reader-scan-card:last-child .reader-scan-card-check' },
      ] : [
        { click: '.reader-scan-selection input' },
        { click: '.reader-scan-card:first-child .reader-scan-card-check' },
      ]),
      { assert: [{ id: 'LIB-SCAN-SELECTION', kind: 'custom', code: `(() => ({
        ok: document.querySelectorAll('.reader-scan-card-check:checked').length === 1
          && document.querySelector('.reader-scan-selection input').indeterminate
          && document.querySelector('.reader-scan-selection [role="status"]').textContent === '已选 1 项',
        detail: '全选后可取消单本，确认前显示已选数量',
      }))()` }] },
      { screenshot: 'scan-shelf' },
      { clickText: { selector: '.dialog-actions button', text: '导入选中' } },
      { waitFor: { expr: `window.__GLOSSA_DEBUG__.books().some(book => book.title === 'folder-scan')` } },
    ],
    checks: [{ id: 'LIB-SCAN-IMPORT', kind: 'custom', code: `(() => ({
      ok: window.readerFolderCalls.some(([cmd, args]) => cmd === 'stage_reader_books' && args.batchId === 'scan-one' && args.selectedIndexes.join(',') === '${platform === 'android' ? 15 : 1}')
        && !window.__GLOSSA_DEBUG__.books().some(book => book.title === 'other')
        && (${platform === 'android'} || Boolean(document.querySelector('.library-content'))),
      detail: '导入了预览批次',
    }))()` }],
  })),
  {
    name: 'library-book-conversion',
    title: 'PDF 转 Markdown 并另存，保留原书',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: [BOOKS[2]] },
    steps: [
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: '.card-menu-trigger' },
      { click: '.card-menu-trigger' },
      { clickText: { selector: '.card-menu-item', text: '转换并另存…' } },
      { assert: [{ id: 'LIB-CONVERSION-TARGET', kind: 'custom', code: `(() => {
        const select = document.querySelector('.edit-field select')
        const modes = Array.from(select.options, option => option.value).join(',')
        select.value = 'md'
        select.dispatchEvent(new Event('change', { bubbles: true }))
        window.__GLOSSA_DEBUG__.dialog.savePath = '/mock/converted.md'
        return { ok: modes === 'epub,md', detail: 'PDF 有 EPUB 与 Markdown 两种目标' }
      })()` }] },
      { clickText: { selector: '.dialog-actions button', text: '选择保存位置' } },
      { waitFor: '.export-dialog-path' },
    ],
    checks: [{ id: 'LIB-CONVERSION-SAVE', kind: 'custom', code: `(() => {
      const debug = window.__GLOSSA_DEBUG__
      const markdown = debug.files['/mock/converted.md']
      return {
        ok: markdown?.includes('Glossa page 1') && markdown?.includes('Glossa page 6')
          && debug.books().length === 1 && debug.books()[0].format === 'pdf'
          && document.querySelector('.export-dialog-path')?.textContent.trim() === '/mock/converted.md',
        detail: 'PDF.js 正文写入所选路径，书库保留原 PDF',
      }
    })()` }],
  },
  ...[['zh-CN', 'modelscope'], ['en-US', 'huggingface']].map(([systemLocale, hub]) => ({
    name: 'ocr-model-setup-' + hub,
    title: '扫描件首次识别前从默认模型站准备本机环境',
    viewport: { width: 1280, height: 900 },
    seed: {
      ...locale, systemLocale, books: [{ ...BOOKS[2], fixture: 'scan' }], ocrNeedsSetup: true,
      settings: { global: { ...locale.settings.global, 'ui.locale': 'zh-Hans' } },
    },
    steps: [
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { click: '.card-menu-trigger' },
      { clickText: { selector: '.card-menu-item', text: '转换并另存…' } },
      { assert: [{ id: 'OCR-ENABLE-' + hub, kind: 'custom', code: `(() => {
        const select = document.querySelector('.edit-field select:has(option[value=ocr])')
        select.value = 'ocr'
        select.dispatchEvent(new Event('change', { bubbles: true }))
        return { ok: select.value === 'ocr' }
      })()` }] },
      { waitFor: '.edit-field select:has(option[value=modelscope])' },
      { assert: [{ id: 'OCR-HUB-' + hub, kind: 'custom', code: `(() => {
        const select = document.querySelector('.edit-field select:has(option[value=modelscope])')
        return { ok: select.value === '${hub}', detail: select.value }
      })()` }] },
      { clickText: { selector: '.dialog-actions .primary', text: '下载 OCR 模型' } },
      { waitFor: { expr: "document.querySelector('.dialog-actions .primary')?.textContent === '识别并预览'" } },
    ],
    checks: [{ id: 'OCR-PREPARED-' + hub, kind: 'custom', code: `(() => {
      const source = window.__GLOSSA_DEBUG__.dialog.ocrPrepared?.docling
      return { ok: source === '${hub}', detail: source }
    })()` }],
  })),
  {
    name: 'library-ocr-review',
    title: '扫描 PDF 对照原页校对，按调整后的页序和裁切另存 Markdown',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: [{ ...BOOKS[2], fixture: 'scan' }], ocrLayout: OCR_LAYOUT },
    steps: [
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: '.card-menu-trigger' },
      { click: '.card-menu-trigger' },
      { clickText: { selector: '.card-menu-item', text: '转换并另存…' } },
      { assert: [{ id: 'OCR-METHOD', kind: 'custom', code: `(() => {
        const target = document.querySelector('.edit-field select:has(option[value=md])')
        const method = document.querySelector('.edit-field select:has(option[value=ocr])')
        for (const [select, value] of [[target, 'md'], [method, 'ocr']]) {
          select.value = value
          select.dispatchEvent(new Event('change', { bubbles: true }))
        }
        window.__GLOSSA_DEBUG__.dialog.savePath = '/mock/ocr-edited.md'
        return { ok: true, detail: '选择 Markdown 和 OCR' }
      })()` }] },
      { waitFor: '.dialog-actions .primary:not([disabled])' },
      { clickText: { selector: '.dialog-actions button', text: '识别并预览' } },
      { waitFor: { expr: 'document.querySelector(".ocr-source-page img")?.naturalWidth > 0' } },
      { assert: [{ id: 'OCR-SOURCE-PIXELS', kind: 'custom', code: `(() => {
        const image = document.querySelector('.ocr-source-page img')
        const canvas = document.createElement('canvas')
        canvas.width = image.naturalWidth
        canvas.height = image.naturalHeight
        const context = canvas.getContext('2d')
        context.drawImage(image, 0, 0)
        const [r, g, b] = context.getImageData(canvas.width * .2, canvas.height * .35, 1, 1).data
        return { ok: g > r + 30 && g > b + 30, detail: '原页预览显示来源扫描件中的彩色区域' }
      })()` }] },
      { fill: { selector: '.ocr-block-editor textarea', value: '校正后的章节' } },
      { clickText: { selector: '.ocr-blocks button', text: '插图' } },
      { assert: [{ id: 'OCR-CROP-EDIT', kind: 'custom', code: `(() => {
        const width = Array.from(document.querySelectorAll('.ocr-crop-fields label')).find(label => label.textContent.includes('宽度')).querySelector('input')
        width.focus()
        width.value = '20'
        width.blur()
        return { ok: true, detail: '将原页裁切框宽度设为 20%' }
      })()` }] },
      { waitFor: { expr: 'Math.abs(parseFloat(document.querySelector(".ocr-source-box.is-selected").style.width) - 20) < 0.01' } },
      { screenshot: 'review-source-and-crop' },
      { assert: [{ id: 'OCR-CHANGE-PAGE', kind: 'custom', code: `(() => {
        const pages = document.querySelector('.ocr-review-toolbar select')
        pages.value = '2'
        pages.dispatchEvent(new Event('change', { bubbles: true }))
        return { ok: true, detail: '切换到原始第二页' }
      })()` }] },
      { clickText: { selector: '.ocr-review-toolbar button', text: '上移此页' } },
      { clickText: { selector: '.dialog-actions button', text: '另存为 Markdown' } },
      { waitFor: '.export-dialog-path' },
      { waitFor: { expr: `(async () => {
        const crop = window.__GLOSSA_DEBUG__.files['/mock/ocr-edited.md'].blocks[2]
        const image = new Image()
        image.src = 'data:image/jpeg;base64,' + crop.jpeg
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = image.naturalWidth
        canvas.height = image.naturalHeight
        const context = canvas.getContext('2d')
        context.drawImage(image, 0, 0)
        const [r, g, b] = context.getImageData(canvas.width * .85, canvas.height * .5, 1, 1).data
        return Math.abs(canvas.width / canvas.height - .4896) < .01 && g > r + 30 && g > b + 30
      })()`, label: '导出 JPEG 的比例和像素与编辑后的原页裁切一致' } },
      { clickText: { selector: '.dialog-button', text: '继续校对' } },
      { clickText: { selector: '.dialog-actions button', text: '返回' } },
      { clickText: { selector: '.dialog-actions button', text: '识别并预览' } },
      { waitFor: { expr: `document.querySelector('.ocr-block-editor textarea')?.value === '校正后的章节'` } },
      { assert: [{ id: 'OCR-CHANGE-FORMAT', kind: 'custom', code: `(() => {
        const target = document.querySelector('.ocr-review-toolbar select:has(option[value=epub])')
        target.value = 'epub'
        target.dispatchEvent(new Event('change', { bubbles: true }))
        window.__GLOSSA_DEBUG__.dialog.savePath = '/mock/ocr-edited.epub'
        return { ok: true, detail: '切换 EPUB 并沿用本次校对结果' }
      })()` }] },
      { clickText: { selector: '.dialog-actions button', text: '另存为 EPUB' } },
      { waitFor: '.export-dialog-path' },
      { clickText: { selector: '.dialog-button', text: '继续校对' } },
      { assert: [{ id: 'OCR-ALL-FORMATS', kind: 'custom', code: `(() => {
        const target = document.querySelector('.ocr-review-toolbar select:has(option[value=all])')
        target.value = 'all'
        target.dispatchEvent(new Event('change', { bubbles: true }))
        window.__GLOSSA_DEBUG__.dialog.openPath = '/mock/ocr-bundle'
        return { ok: true, detail: '一次导出三种格式' }
      })()` }] },
      { clickText: { selector: '.dialog-actions button', text: '选择输出目录' } },
      { waitFor: '.export-dialog-path' },
    ],
    checks: [{ id: 'OCR-EXPORT-REVIEWED', kind: 'custom', code: `(() => {
      const debug = window.__GLOSSA_DEBUG__
      const reviewed = debug.files['/mock/ocr-edited.md']
      const epub = debug.files['/mock/ocr-edited.epub']
      const bundle = Object.entries(debug.files).filter(([path]) => path.startsWith('/mock/ocr-bundle/'))
      const blocks = reviewed?.blocks || []
      return {
        ok: reviewed?.target === 'md' && blocks[0]?.text === '原始第二页的正文'
          && blocks[1]?.text === '校正后的章节' && blocks[1].level === 1
          && blocks[2]?.kind === 'image' && blocks[2].jpeg.startsWith('/9j/')
          && blocks[3]?.text === '原始图注' && debug.books().length === 1
          && epub?.target === 'epub' && JSON.stringify(epub.blocks) === JSON.stringify(blocks)
          && bundle.length === 3 && bundle.every(([, item]) => JSON.stringify(item.blocks) === JSON.stringify(blocks)),
        detail: '重开后保留校对，三种格式沿用同一份正文、裁图和图注顺序',
      }
    })()` }],
  },
  {
    name: 'library-grid',
    title: '书库网格视图：书名与作者都渲染出来',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
    ],
    checks: [
      ...bookRowChecks('LIB-GRID', '.book-card'),
      { id: 'LIB-GRID-07', kind: 'pageNoOverflow' },
      { id: 'LIB-GRID-08', kind: 'clickable', selector: '.book-card-open' },
      { id: 'LIB-GRID-09', kind: 'contrast', selector: '.book-meta h3', soft: true },
      { id: 'LIB-GRID-10', kind: 'count', selector: '.cover-fallback.is-detailed', expect: { min: 4 } },
      { id: 'LIB-GRID-11', kind: 'text', selector: '.cover-fallback-title', expect: { minChars: 2 } },
      { id: 'LIB-GRID-12', kind: 'notClipped', selector: '.cover-fallback-title' },
    ],
  },
  {
    name: 'library-list',
    title: '书库列表视图：书名、作者不被挤压',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 1 } },
      { click: '[aria-label="列表视图"]' },
      { waitFor: { selector: '.book-row', min: 4 } },
    ],
    checks: [
      { id: 'LIB-LIST-01', kind: 'count', selector: '.book-row', expect: { min: 4 } },
      { id: 'LIB-LIST-02', kind: 'text', selector: '.book-row-title', expect: { minChars: 2 } },
      { id: 'LIB-LIST-03', kind: 'noZeroWidth', selector: '.book-row-title' },
      { id: 'LIB-LIST-04', kind: 'notClipped', selector: '.book-row-title' },
      { id: 'LIB-LIST-05', kind: 'text', selector: '.book-row-author' },
      { id: 'LIB-LIST-06', kind: 'noOverflow', selector: '.book-row' },
      { id: 'LIB-LIST-07', kind: 'pageNoOverflow' },
    ],
  },
  {
    name: 'library-empty',
    title: '空书库：空态文案与入口可见（390 宽）',
    viewport: { width: 390, height: 844 },
    seed: { locale: 'zh-Hans', books: [] },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: '.library-state.empty' },
    ],
    checks: [
      { id: 'LIB-EMPTY-01', kind: 'count', selector: '.library-state.empty', expect: { min: 1, max: 1 } },
      { id: 'LIB-EMPTY-02', kind: 'text', selector: '.library-state.empty h2', expect: { includes: '书库还是空的' } },
      { id: 'LIB-EMPTY-03', kind: 'text', selector: '.library-state.empty p', expect: { minChars: 10 } },
      { id: 'LIB-EMPTY-04', kind: 'count', selector: '.library-state.empty button.primary-button', expect: { min: 1 } },
      { id: 'LIB-EMPTY-05', kind: 'noZeroWidth', selector: '.library-state.empty h2' },
      { id: 'LIB-EMPTY-06', kind: 'pageNoOverflow' },
      { id: 'LIB-EMPTY-FIRST-RUN', kind: 'count', selector: '.ai-onboarding-layer', expect: { min: 0, max: 0 } },
    ],
  },
  {
    // 导入是书库唯一的数据入口，之前只验静态列表：编码/分章预览、确认按钮、
    // 落库后自动打开新书，整条链没有人点过。
    name: 'library-import-txt',
    title: 'TXT 导入：预览可读、确认后落库并打开新书',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
      {
        // 文件选择器走 Tauri dialog：mock 返回什么路径就导入什么。
        assert: [
          {
            id: 'IMP-TXT-STEP-01',
            kind: 'custom',
            code: `(() => {
              const debug = window.__GLOSSA_DEBUG__
              debug.dialog.openPath = '/mock/import.txt'
              const ready = !!debug.mockFiles['/mock/import.txt']
              return { ok: ready, detail: ready ? '选择器指向 /mock/import.txt' : 'mock 文件系统缺样例' }
            })()`,
          },
        ],
      },
      { clickText: { selector: '.primary-button', text: '导入书籍' } },
      { clickText: { selector: '.header-menu [role="menuitem"]', text: '选择书籍文件' } },
      { waitFor: `${TXT_IMPORT_DIALOG} .txt-import-sample pre` },
      {
        assert: [
          {
            id: 'IMP-TXT-STEP-02',
            kind: 'custom',
            code: `(() => {
              const dialog = document.querySelector(${JSON.stringify(TXT_IMPORT_DIALOG)})
              const selects = dialog.querySelectorAll('.txt-import-field select').length
              const sample = (dialog.querySelector('.txt-import-sample pre')?.innerText || '').trim()
              const confirm = dialog.querySelector('.dialog-actions .dialog-button.primary')
              const errors = dialog.querySelectorAll('.dialog-error').length
              const okConfirm = !!confirm && !confirm.disabled
              return {
                ok: selects === 2 && sample.length >= 10 && okConfirm && errors === 0,
                detail: '下拉 ' + selects + ' 个，预览 ' + sample.length + ' 字，确认按钮' + (okConfirm ? '可用' : '不可用') + '，错误块 ' + errors,
              }
            })()`,
          },
        ],
      },
      { screenshot: 'txt-preview' },
      { click: `${TXT_IMPORT_DIALOG} .dialog-actions .dialog-button.primary` },
      { waitFor: '.reader-bar', timeout: 10000 },
      { sleep: 800 },
    ],
    checks: [
      { id: 'IMP-TXT-01', kind: 'count', selector: TXT_IMPORT_DIALOG, expect: { min: 0, max: 0 } },
      { id: 'IMP-TXT-02', kind: 'count', selector: '.reader-bar', expect: { min: 1, max: 1 } },
      {
        id: 'IMP-TXT-03',
        kind: 'custom',
        code: `(() => {
          const title = (document.querySelector('.reader-title')?.innerText || '').trim()
          const hit = title.includes('import')
          return { ok: hit, detail: hit ? '已打开新书：' + title.slice(0, 40) : '阅读器标题不含新书：' + title.slice(0, 40) }
        })()`,
      },
      { id: 'IMP-TXT-04', kind: 'count', selector: '[role="alert"]', expect: { min: 0, max: 0 } },
      ...sweepChecks('IMP-TXT'),
    ],
  },
  {
    name: 'library-import-result-language',
    title: '混拖文档、TXT 和图片后，导入结果随界面语言切换',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: '.book-card' },
      { waitFor: { expr: `window.__GLOSSA_DEBUG__.listeners().includes('tauri://drag-drop')` } },
      {
        assert: [{
          id: 'IMP-RESULT-FIXTURE',
          kind: 'custom',
          code: `(() => {
            const debug = window.__GLOSSA_DEBUG__
            const paths = ['/mock/import.txt', '/mock/import.docx', '/mock/cover.png']
            const ready = paths.every(path => Boolean(debug.mockFiles[path]?.length))
            const delivered = ready && debug.emit('tauri://drag-drop', { paths, position: { x: 20, y: 20 } })
            return { ok: delivered > 0, detail: '混拖文档、TXT 和图片，接收者 ' + delivered }
          })()`,
        }],
      },
      { waitFor: `${DOCUMENT_IMPORT_DIALOG} .dialog-actions .dialog-button.primary:enabled` },
      { assert: [{ id: 'IMP-RESULT-DOCUMENT', kind: 'text', selector: `${DOCUMENT_IMPORT_DIALOG} .doc-import-files li`, expect: { includes: 'import.docx' } }] },
      { clickText: { selector: `${DOCUMENT_IMPORT_DIALOG} .dialog-actions .dialog-button.primary`, text: '原样导入' } },
      { waitFor: `${TXT_IMPORT_DIALOG} .txt-import-sample pre` },
      { clickText: { selector: `${TXT_IMPORT_DIALOG} .dialog-actions .dialog-button`, text: '跳过' } },
      { waitFor: `${IMAGE_IMPORT_DIALOG} .image-book-list li` },
      { assert: [{ id: 'IMP-RESULT-IMAGE', kind: 'text', selector: `${IMAGE_IMPORT_DIALOG} .image-book-name`, expect: { includes: 'cover.png' } }] },
      { clickText: { selector: `${IMAGE_IMPORT_DIALOG} .dialog-actions .dialog-button`, text: '取消' } },
      { waitFor: { expr: `document.querySelector('.error-banner')?.textContent.includes('import.txt：已跳过')` } },
      { waitFor: { expr: `document.querySelector('.notice-banner')?.textContent.includes('1 本未导入')` } },
      {
        assert: [
          { id: 'IMP-RESULT-IMPORTED', kind: 'text', selector: '.notice-banner', expect: { includes: '已导入 1 本' } },
          { id: 'IMP-RESULT-STAY', kind: 'count', selector: '.reader-bar, .ui-dialog-panel[role="dialog"]', expect: { min: 0, max: 0 } },
        ],
      },
      { click: 'button[aria-label="设置"]' },
      { waitFor: '.settings-page' },
      ...settingsSectionSteps('语言与翻译'),
      { waitFor: '.settings-main select[aria-label="应用界面语言"]' },
      {
        assert: [{
          id: 'IMP-RESULT-SWITCH',
          kind: 'custom',
          code: `(() => {
            const select = document.querySelector('.settings-main select[aria-label="应用界面语言"]')
            select.value = 'en'
            select.dispatchEvent(new Event('change', { bubbles: true }))
            return { ok: true, detail: '切换到英语' }
          })()`,
        }],
      },
      { waitFor: { expr: `document.documentElement.lang === 'en'` } },
      { click: '.settings-topbar .icon-button' },
    ],
    checks: [
      { id: 'IMP-RESULT-DETAIL', kind: 'text', selector: '.error-banner', expect: { includes: 'import.txt：Skipped' } },
      { id: 'IMP-RESULT-TOTAL', kind: 'text', selector: '.notice-banner', expect: { includes: '1 not imported.' } },
    ],
  },
  {
    // 文档导入多一步「原样 / 转 EPUB」选择，默认走原样；选错会静默变化排版，
    // 所以这里验证两个模式都渲染、确认后确实打开书。
    name: 'library-import-doc',
    title: '文档导入：两种打开方式可见，确认后落库并打开',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
      {
        assert: [
          {
            id: 'IMP-DOC-STEP-01',
            kind: 'custom',
            code: `(() => {
              const debug = window.__GLOSSA_DEBUG__
              debug.dialog.openPath = '/mock/import.docx'
              const ready = !!debug.mockFiles['/mock/import.docx']
              return { ok: ready, detail: ready ? '选择器指向 /mock/import.docx' : 'mock 文件系统缺样例' }
            })()`,
          },
        ],
      },
      { clickText: { selector: '.primary-button', text: '导入书籍' } },
      { clickText: { selector: '.header-menu [role="menuitem"]', text: '选择书籍文件' } },
      { waitFor: `${DOCUMENT_IMPORT_DIALOG} .doc-import-mode` },
      {
        assert: [
          {
            id: 'IMP-DOC-STEP-02',
            kind: 'custom',
            code: `(() => {
              const dialog = document.querySelector(${JSON.stringify(DOCUMENT_IMPORT_DIALOG)})
              const modes = Array.from(dialog.querySelectorAll('.doc-import-mode')).map((el) => (el.innerText || '').trim())
              const selected = dialog.querySelector('[role="radiogroup"] input:checked')?.value
              const confirm = dialog.querySelector('.dialog-actions .dialog-button.primary')
              const okConfirm = !!confirm && !confirm.disabled
              return {
                ok: modes.length === 2 && modes[0].includes('原样阅读') && modes[1].includes('转成 EPUB') && selected === 'native' && okConfirm,
                detail: '打开方式 ' + modes.length + ' 个（' + modes.map((text) => text.slice(0, 10)).join('/') + '），默认 ' + selected + '，确认按钮' + (okConfirm ? '可用' : '不可用'),
              }
            })()`,
          },
        ],
      },
      { screenshot: 'doc-modes' },
      { clickText: { selector: `${DOCUMENT_IMPORT_DIALOG} .dialog-actions .dialog-button.primary`, text: '原样导入' } },
      { waitFor: '.reader-bar', timeout: 10000 },
      { sleep: 800 },
    ],
    checks: [
      { id: 'IMP-DOC-01', kind: 'count', selector: DOCUMENT_IMPORT_DIALOG, expect: { min: 0, max: 0 } },
      { id: 'IMP-DOC-02', kind: 'count', selector: '.reader-bar', expect: { min: 1, max: 1 } },
      {
        id: 'IMP-DOC-03',
        kind: 'custom',
        code: `(() => {
          const title = (document.querySelector('.reader-title')?.innerText || '').trim()
          const hit = title.includes('import')
          return { ok: hit, detail: hit ? '已打开新书：' + title.slice(0, 40) : '阅读器标题不含新书：' + title.slice(0, 40) }
        })()`,
      },
      { id: 'IMP-DOC-04', kind: 'count', selector: '[role="alert"]', expect: { min: 0, max: 0 } },
      ...sweepChecks('IMP-DOC'),
    ],
  },
  {
    // 图片书是另一条导入链：多选图片 → 排序/删除 → 合成 PDF 入库。
    // 这里验「选择器 → 预览列表 → 确认 → 打开」，缩略图同时验证 asset 协议。
    name: 'library-import-image',
    title: '图片书导入：页数/缩略图/书名可见，确认后打开',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
      {
        assert: [
          {
            id: 'IMP-IMG-STEP-01',
            kind: 'custom',
            code: `(() => {
              const debug = window.__GLOSSA_DEBUG__
              debug.dialog.openPath = '/mock/cover.png'
              const ready = !!debug.mockFiles['/mock/cover.png']
              return { ok: ready, detail: ready ? '选择器指向 /mock/cover.png' : 'mock 文件系统缺样例' }
            })()`,
          },
        ],
      },
      { click: '[aria-label="更多操作"]' },
      { waitFor: '.header-menu', timeout: 5000 },
      { clickText: { selector: '.header-menu-item', text: '导入图片书' } },
      { waitFor: { expr: `(() => {
        const thumb = document.querySelector(${JSON.stringify(`${IMAGE_IMPORT_DIALOG} .image-book-thumb img`)})
        return Boolean(thumb?.complete && thumb.naturalWidth > 0)
      })()`, label: '图片书缩略图加载完成' } },
      {
        assert: [
          {
            id: 'IMP-IMG-STEP-02',
            kind: 'custom',
            code: `(() => {
              const dialog = document.querySelector(${JSON.stringify(IMAGE_IMPORT_DIALOG)})
              const title = dialog.querySelector('.image-book-title input')
              const count = (dialog.querySelector('.image-book-count')?.innerText || '').trim()
              const thumb = dialog.querySelector('.image-book-thumb img')
              const confirm = dialog.querySelector('.dialog-actions .dialog-button.primary')
              const okTitle = !!title && (title.value || '').trim().length > 0
              const okThumb = !!thumb && thumb.complete && thumb.naturalWidth > 0
              const okConfirm = !!confirm && !confirm.disabled
              return {
                ok: count === '1 页' && dialog.querySelectorAll('.image-book-list li').length === 1 && okTitle && okThumb && okConfirm,
                detail: '页数 ' + count + '，书名「' + (title?.value || '') + '」，缩略图' + (okThumb ? '已加载' : '未加载') + '，确认按钮' + (okConfirm ? '可用' : '不可用'),
              }
            })()`,
          },
        ],
      },
      { screenshot: 'image-preview' },
      { click: `${IMAGE_IMPORT_DIALOG} .dialog-actions .dialog-button.primary` },
      { waitFor: '.reader-bar', timeout: 10000 },
      { sleep: 800 },
    ],
    checks: [
      { id: 'IMP-IMG-01', kind: 'count', selector: IMAGE_IMPORT_DIALOG, expect: { min: 0, max: 0 } },
      { id: 'IMP-IMG-02', kind: 'count', selector: '.reader-bar', expect: { min: 1, max: 1 } },
      {
        id: 'IMP-IMG-03',
        kind: 'custom',
        code: `(() => {
          const title = (document.querySelector('.reader-title')?.innerText || '').trim()
          return { ok: title.includes('cover'), detail: title.includes('cover') ? '已打开图片书：' + title.slice(0, 30) : '阅读器标题不含图片书：' + title.slice(0, 30) }
        })()`,
      },
      { id: 'IMP-IMG-04', kind: 'count', selector: '[role="alert"]', expect: { min: 0, max: 0 } },
      ...sweepChecks('IMP-IMG'),
    ],
  },
  {
    name: 'library-image-capture-order',
    title: '图片阅读项目按拍摄时间预览，并按手动调整后的页序导入',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { assert: [{ id: 'IMP-IMG-ORDER-SETUP', kind: 'custom', code: `(() => {
        const debug = window.__GLOSSA_DEBUG__
        const paths = ['/mock/IMG_10.jpg', '/mock/Screenshot 2026-12-04 060000.png', '/mock/IMG_9.jpg']
        for (const path of paths) debug.mockFiles[path] = debug.mockFiles['/mock/cover.png']
        debug.dialog.openPath = paths
        const invoke = window.__TAURI_INTERNALS__.invoke
        window.__TAURI_INTERNALS__.invoke = (command, args, options) => {
          if (command === 'stat_image_files') {
            window.captureMetadataRead = true
            return Promise.resolve([
              { path: paths[0], modified: 0, capturedAt: '2026-12-04T05:00:00' },
              { path: paths[1], modified: 0 },
              { path: paths[2], modified: 0, capturedAt: '2026-12-04T07:00:00' },
            ])
          }
          if (command === 'import_image_book') window.importedImageOrder = args.paths
          return invoke(command, args, options)
        }
        return { ok: true, detail: '准备相机照片和带时间的截图' }
      })()` }] },
      { click: '[aria-label="更多操作"]' },
      { waitFor: '.header-menu' },
      { clickText: { selector: '.header-menu-item', text: '导入图片书' } },
      { waitFor: { expr: `window.captureMetadataRead && Array.from(document.querySelectorAll('.image-book-sort-option:enabled')).some(button => button.textContent.includes('按拍摄时间排序'))` } },
      { clickText: { selector: '.image-book-sort-option', text: '按拍摄时间排序' } },
      { waitFor: { expr: `Array.from(document.querySelectorAll('.image-book-name'), item => item.textContent.trim()).join('|') === 'IMG_10.jpg|Screenshot 2026-12-04 060000.png|IMG_9.jpg'` } },
      { click: '[aria-label="上移 IMG_9.jpg"]' },
      { click: `${IMAGE_IMPORT_DIALOG} .dialog-actions .dialog-button.primary` },
      { waitFor: '.reader-bar' },
    ],
    checks: [{ id: 'IMP-IMG-ORDER-PRESERVED', kind: 'custom', code: `(() => ({
      ok: window.importedImageOrder?.join('|') === '/mock/IMG_10.jpg|/mock/IMG_9.jpg|/mock/Screenshot 2026-12-04 060000.png',
      detail: '按确认后的顺序传入图片书生成器',
    }))()` }],
  },
  {
    name: 'library-image-ocr',
    title: '导入照片后进入 OCR 校对并另存 EPUB',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: [], ocrLayout: OCR_LAYOUT },
    steps: [
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { assert: [{ id: 'IMP-IMG-OCR-SETUP', kind: 'custom', code: `(() => {
        const debug = window.__GLOSSA_DEBUG__
        debug.dialog.openPath = ['/mock/cover.png', '/mock/cover-2.png']
        debug.mockFiles['/mock/cover-2.png'] = debug.mockFiles['/mock/cover.png']
        debug.dialog.savePath = '/mock/image-ocr.epub'
        return { ok: true, detail: '选择两张原图和 EPUB 另存路径' }
      })()` }] },
      { click: '[aria-label="更多操作"]' },
      { clickText: { selector: '.header-menu-item', text: '导入图片书' } },
      { waitFor: { selector: '.image-book-list li', min: 2 } },
      { clickText: { selector: `${IMAGE_IMPORT_DIALOG} .dialog-actions button`, text: '导入并识别…' } },
      { waitFor: { expr: 'document.querySelector(".edit-field select:has(option[value=ocr])")?.value === "ocr"' } },
      { waitFor: '.dialog-actions .primary:not([disabled])' },
      { clickText: { selector: '.dialog-actions button', text: '识别并预览' } },
      { waitFor: { expr: 'document.querySelector(".ocr-source-page img")?.naturalWidth > 0' } },
      { clickText: { selector: '.dialog-actions button', text: '另存为 EPUB' } },
      { waitFor: '.export-dialog-path' },
    ],
    checks: [{ id: 'IMP-IMG-OCR-SOURCE-PRESERVED', kind: 'custom', code: `(() => {
      const debug = window.__GLOSSA_DEBUG__
      const output = debug.files['/mock/image-ocr.epub']
      return {
        ok: debug.books().length === 1 && debug.books()[0].id === output?.id && output.target === 'epub'
          && output.blocks.some(block => block.level === 1) && output.blocks.some(block => block.kind === 'image')
          && debug.mockFiles['/mock/cover.png'].length === debug.mockFiles['/mock/cover-2.png'].length,
        detail: '导出图文 EPUB 后，图片书和两张来源图仍保留',
      }
    })()` }],
  },
  {
    // 网盘导入是「更多操作」里的另一个入口，依赖插件槽位；这里先守住
    // 对话框本身能打开、输入区与关闭按钮可用，不依赖具体网盘插件是否安装。
    name: 'library-cloud-import',
    title: '网盘导入：对话框、链接输入与关闭可用',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
      ...openCloudImportSteps,
      { sleep: 300 },
    ],
    checks: [
      { id: 'CLOUD-01', kind: 'count', selector: CLOUD_IMPORT_DIALOG, expect: { min: 1, max: 1 } },
      { id: 'CLOUD-02', kind: 'text', selector: `${CLOUD_IMPORT_DIALOG} #cloud-import-title`, expect: { includes: '从网盘导入' } },
      { id: 'CLOUD-03', kind: 'clickable', selector: `${CLOUD_IMPORT_DIALOG} .cloud-import-textarea` },
      { id: 'CLOUD-04', kind: 'clickable', selector: `${CLOUD_IMPORT_DIALOG} [aria-label="关闭网盘导入"]` },
      { id: 'CLOUD-05', kind: 'noOverflow', selector: CLOUD_IMPORT_DIALOG },
      {
        // 底部「关闭」曾被长说明挤成竖排两行（8px 宽），按钮高度会明显超过单行。
        id: 'CLOUD-06',
        kind: 'custom',
        code: `(() => {
          const el = document.querySelector(${JSON.stringify(`${CLOUD_IMPORT_DIALOG} .cloud-import-foot .cloud-import-btn`)})
          if (!el) return { ok: false, detail: '没有底部关闭按钮' }
          const r = el.getBoundingClientRect()
          return {
            ok: r.height > 0 && r.height <= 48,
            detail: '底部按钮 ' + Math.round(r.width) + 'x' + Math.round(r.height) + '：' + (r.height <= 48 ? '单行' : '文字换行'),
          }
        })()`,
      },
      ...sweepChecks('CLOUD'),
    ],
  },
  {
    name: 'learning-overview',
    title: '学习总览：项目卡的书名、目标、进度可见',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS, projects: [PROJECT] },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '学习' } },
      { waitFor: { selector: '.pv-card', min: 1 } },
    ],
    checks: [
      { id: 'PV-01', kind: 'count', selector: '.pv-card', expect: { min: 1 } },
      { id: 'PV-02', kind: 'text', selector: '.pv-card h3', expect: { includes: '认知科学入门' } },
      { id: 'PV-03', kind: 'noZeroWidth', selector: '.pv-card h3' },
      { id: 'PV-04', kind: 'notClipped', selector: '.pv-card h3' },
      { id: 'PV-05', kind: 'text', selector: '.pv-goal', expect: { minChars: 6 } },
      { id: 'PV-06', kind: 'count', selector: '.pv-spine', expect: { min: 2 } },
      { id: 'PV-07', kind: 'text', selector: '.pv-card-foot .pv-next' },
      { id: 'PV-08', kind: 'noOverflow', selector: '.pv-card' },
      { id: 'PV-09', kind: 'pageNoOverflow' },
      { id: 'PV-WRONG-COUNT', kind: 'text', selector: '.pv-today-title', expect: { includes: '1 道错题' } },
    ],
  },
  {
    name: 'project-create-dialog',
    title: '新建项目对话框：书单每行书名可见、可选中',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '学习' } },
      { waitFor: '.pv-head-actions .pv-primary' },
      { clickText: { selector: '.pv-head-actions .pv-primary', text: '新建项目' } },
      { waitFor: PROJECT_DIALOG },
      {
        assert: [
          { id: 'PD-01', kind: 'text', selector: `${PROJECT_DIALOG} #pd-title`, expect: { includes: '给这轮学习一个目标' } },
          { id: 'PD-02', kind: 'count', selector: `${PROJECT_DIALOG} .pd-book-option`, expect: { min: 4 } },
          { id: 'PD-03', kind: 'text', selector: `${PROJECT_DIALOG} .pd-book-option .pd-book-title`, expect: { minChars: 2 } },
          { id: 'PD-04', kind: 'noZeroWidth', selector: `${PROJECT_DIALOG} .pd-book-option .pd-book-title` },
          { id: 'PD-05', kind: 'notClipped', selector: `${PROJECT_DIALOG} .pd-book-option .pd-book-title` },
          { id: 'PD-06', kind: 'noOverflow', selector: `${PROJECT_DIALOG} .pd-book-option` },
          { id: 'PD-07', kind: 'contained', container: `${PROJECT_DIALOG} .pd-book-list`, selector: '.pd-book-option .pd-book-title' },
          { id: 'PD-08', kind: 'contained', container: `${PROJECT_DIALOG} .pd-book-list`, selector: '.pd-book-option .pd-book-meta' },
          {
            id: 'PD-09',
            kind: 'order',
            selector: `${PROJECT_DIALOG} .pd-book-option`,
            before: 'input[type="checkbox"]',
            after: '.pd-book-title',
          },
          { id: 'PD-10', kind: 'noOverflow', selector: PROJECT_DIALOG },
          { id: 'PD-11', kind: 'pageNoOverflow' },
          { id: 'PD-18', kind: 'clickable', selector: `${PROJECT_DIALOG} .pd-foot button` },
          { id: 'PD-19', kind: 'clickable', selector: `${PROJECT_DIALOG} .pd-book-option` },
          { id: 'PD-20', kind: 'contrast', selector: `${PROJECT_DIALOG} .pd-book-option .pd-book-title`, soft: true },
        ],
        stage: '对话框打开后',
      },
      { clickText: { selector: `${PROJECT_DIALOG} .pd-book-option`, text: '星图笔记' } },
      { waitFor: `${PROJECT_DIALOG} .pd-selected` },
      {
        assert: [
          { id: 'PD-12', kind: 'count', selector: `${PROJECT_DIALOG} .pd-selected li`, expect: { min: 1, max: 1 } },
          { id: 'PD-13', kind: 'text', selector: `${PROJECT_DIALOG} .pd-selected .pd-book-title`, expect: { includes: '星图笔记' } },
          { id: 'PD-14', kind: 'noZeroWidth', selector: `${PROJECT_DIALOG} .pd-selected .pd-book-title` },
          {
            id: 'PD-15',
            kind: 'custom',
            code: `(() => {
              const input = document.querySelector(${JSON.stringify(`${PROJECT_DIALOG} .pd-field > input`)})
              if (!input) return { ok: false, detail: '名称输入框不存在' }
              const value = input.value.trim()
              return { ok: value === '星图笔记', detail: '名称自动填充：' + JSON.stringify(value) }
            })()`,
          },
        ],
        stage: '选中一本书后',
      },
      { clickText: { selector: `${PROJECT_DIALOG} .pd-book-option`, text: '星图笔记' } },
      {
        assert: [
          { id: 'PD-16', kind: 'count', selector: `${PROJECT_DIALOG} .pd-selected li`, expect: { min: 0, max: 0 } },
          { id: 'PD-17', kind: 'count', selector: `${PROJECT_DIALOG} .pd-book-option.is-checked`, expect: { min: 0, max: 0 } },
        ],
        stage: '取消选中后',
      },
    ],
    checks: [],
  },
  {
    name: 'project-edit-dialog',
    title: '调整目标与书单：已选书单与书库列表都可读',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS, projects: [PROJECT] },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '学习' } },
      { waitFor: { selector: '.pv-card', min: 1 } },
      { clickText: { selector: '.pv-card .pv-secondary', text: '继续' } },
      { waitFor: '.pw-actions' },
      { clickText: { selector: '.pw-actions .pv-secondary', text: '项目设置' } },
      { waitFor: PROJECT_DIALOG },
    ],
    checks: [
      { id: 'PD-EDIT-01', kind: 'text', selector: `${PROJECT_DIALOG} #pd-title`, expect: { includes: '调整目标与书单' } },
      { id: 'PD-EDIT-02', kind: 'count', selector: `${PROJECT_DIALOG} .pd-selected li`, expect: { min: 2, max: 2 } },
      { id: 'PD-EDIT-03', kind: 'text', selector: `${PROJECT_DIALOG} .pd-selected li:first-child .pd-book-title`, expect: { includes: '测试之书' } },
      { id: 'PD-EDIT-04', kind: 'noZeroWidth', selector: `${PROJECT_DIALOG} .pd-selected .pd-book-title` },
      { id: 'PD-EDIT-05', kind: 'noOverflow', selector: `${PROJECT_DIALOG} .pd-selected li` },
      { id: 'PD-EDIT-06', kind: 'text', selector: `${PROJECT_DIALOG} .pd-book-option .pd-book-title`, expect: { minChars: 2 } },
      { id: 'PD-EDIT-07', kind: 'noZeroWidth', selector: `${PROJECT_DIALOG} .pd-book-option .pd-book-title` },
      { id: 'PD-EDIT-08', kind: 'noOverflow', selector: `${PROJECT_DIALOG} .pd-book-option` },
      { id: 'PD-EDIT-09', kind: 'count', selector: `${PROJECT_DIALOG} .pd-manage`, expect: { min: 1 } },
      { id: 'PD-EDIT-10', kind: 'pageNoOverflow' },
    ],
  },
  {
    name: 'project-dialog-narrow',
    title: '新建项目对话框（390 宽）：书名不被挤掉',
    viewport: { width: 390, height: 844 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '学习' } },
      { waitFor: '.pv-head-actions .pv-primary' },
      { clickText: { selector: '.pv-head-actions .pv-primary', text: '新建项目' } },
      { waitFor: PROJECT_DIALOG },
    ],
    checks: [
      { id: 'PD-M-01', kind: 'count', selector: `${PROJECT_DIALOG} .pd-book-option`, expect: { min: 4 } },
      { id: 'PD-M-02', kind: 'text', selector: `${PROJECT_DIALOG} .pd-book-option .pd-book-title`, expect: { minChars: 2 } },
      { id: 'PD-M-03', kind: 'noZeroWidth', selector: `${PROJECT_DIALOG} .pd-book-option .pd-book-title` },
      { id: 'PD-M-04', kind: 'noOverflow', selector: `${PROJECT_DIALOG} .pd-book-option` },
      { id: 'PD-M-05', kind: 'contained', container: PROJECT_DIALOG, selector: `${PROJECT_DIALOG} .pd-foot button` },
      { id: 'PD-M-06', kind: 'pageNoOverflow' },
    ],
  },
  {
    name: 'project-dialog-tablet',
    title: '新建项目对话框（768 宽）：三档布局中间档同样不丢书名',
    viewport: { width: 768, height: 1024 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '学习' } },
      { waitFor: '.pv-head-actions .pv-primary' },
      { clickText: { selector: '.pv-head-actions .pv-primary', text: '新建项目' } },
      { waitFor: PROJECT_DIALOG },
    ],
    checks: [
      { id: 'PD-T-01', kind: 'count', selector: `${PROJECT_DIALOG} .pd-book-option`, expect: { min: 4 } },
      { id: 'PD-T-02', kind: 'text', selector: `${PROJECT_DIALOG} .pd-book-option .pd-book-title`, expect: { minChars: 2 } },
      { id: 'PD-T-03', kind: 'noZeroWidth', selector: `${PROJECT_DIALOG} .pd-book-option .pd-book-title` },
      { id: 'PD-T-04', kind: 'noOverflow', selector: `${PROJECT_DIALOG} .pd-book-option` },
      { id: 'PD-T-05', kind: 'contained', container: `${PROJECT_DIALOG} .pd-book-list`, selector: '.pd-book-option .pd-book-title' },
      { id: 'PD-T-06', kind: 'clickable', selector: `${PROJECT_DIALOG} .pd-book-option` },
      { id: 'PD-T-07', kind: 'pageNoOverflow' },
    ],
  },
  {
    name: 'settings-page',
    title: '整页设置：分区导航与标题一致、文字可读',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: '[aria-label="设置"]' },
      { click: '[aria-label="设置"]' },
      { waitFor: '.settings-page' },
      { click: '.settings-nav-item:nth-child(2)' },
      { sleep: 120 },
    ],
    checks: [
      { id: 'SET-01', kind: 'count', selector: '.settings-nav-item', expect: { min: 5 } },
      { id: 'SET-02', kind: 'text', selector: '.settings-nav-item', expect: { minChars: 2 } },
      { id: 'SET-03', kind: 'noZeroWidth', selector: '.settings-nav-item' },
      { id: 'SET-04', kind: 'text', selector: '.settings-main h2', expect: { minChars: 2 } },
      {
        id: 'SET-05',
        kind: 'custom',
        code: `(() => {
          const nav = document.querySelector('.settings-nav-item.is-active')
          const head = document.querySelector('.settings-main h2')
          if (!nav || !head) return { ok: false, detail: '缺少当前分区或标题' }
          const a = (nav.innerText || '').trim()
          const b = (head.innerText || '').trim()
          return { ok: a.length > 0 && a === b, detail: '导航：' + a + ' / 标题：' + b }
        })()`,
      },
      { id: 'SET-06', kind: 'pageNoOverflow' },
    ],
  },

  // ==== 2026-11-14 扩查：原方案只覆盖书库/学习总览/项目对话框/设置语言分区 ====
  ...settingsSweepScenarios,
  {
    name: 'settings-language-localized-output',
    title: '语言设置随英语与韩语切换，目标语言使用自己的名称',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, locale: 'en' },
    steps: [
      { click: 'button[aria-label="Settings"]' },
      { waitFor: '.settings-page' },
      { clickText: { selector: '.settings-nav-item', text: 'Language' } },
      { waitFor: '.settings-main select[aria-label="App interface language"]' },
      {
        assert: [{
          id: 'SET-OUTPUT-LANGUAGE-EN',
          kind: 'custom',
          code: `(() => {
            const ui = document.querySelector('.settings-main select[aria-label="App interface language"]')
            const output = ui.closest('.settings-ai').querySelector('option[value=auto]').closest('select')
            const auto = output.querySelector('option[value=auto]')?.textContent
            const english = output.querySelector('option[value=en]')?.textContent
            ui.value = 'ko'
            ui.dispatchEvent(new Event('change', { bubbles: true }))
            return { ok: auto === 'Same as app language (English)' && english === 'English', detail: JSON.stringify({ auto, english }) }
          })()`,
        }],
      },
      { waitFor: { expr: `document.documentElement.lang === 'ko'` } },
      { waitFor: { expr: `window.__TAURI_INTERNALS__.invoke('get_settings', { bookId: null }).then(({ global }) => global['ui.locale'] === 'ko')` } },
    ],
    checks: [{
      id: 'SET-OUTPUT-LANGUAGE-KO',
      kind: 'custom',
      code: `(() => {
        const ui = document.querySelector('.settings-main select[aria-label="앱 화면 언어"]')
        const auto = ui?.closest('.settings-ai').querySelector('option[value=auto]')?.textContent
        return { ok: ui?.getAttribute('aria-label') === '앱 화면 언어' && auto === '앱 화면 언어 사용 (한국어)', detail: auto }
      })()`,
    }],
  },
  ...['desktop', 'android'].map((platform) => ({
    name: `dictionary-empty-${platform}`,
    title: `词典管理空态提供 ${platform} 可执行的查词路径`,
    viewport: platform === 'android' ? { width: 412, height: 900 } : { width: 1280, height: 900 },
    userAgent: platform === 'android'
      ? 'Mozilla/5.0 (Linux; Android 17) AppleWebKit/537.36 Mobile Safari/537.36'
      : undefined,
    seed: { ...locale, books: BOOKS },
    steps: [
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: 'button[aria-label="更多操作"]' },
      { assert: [{
        id: 'DICT-EMPTY-PROBE',
        kind: 'custom',
        code: `(() => {
          const tauri = window.__TAURI_INTERNALS__
          const invoke = tauri.invoke
          tauri.invoke = (command, ...args) => command === 'list_dictionaries'
            ? Promise.resolve([])
            : invoke(command, ...args)
          return { ok: true }
        })()`,
      }] },
      { click: 'button[aria-label="更多操作"]' },
      { waitFor: '.header-menu [role="menuitem"]' },
      { clickText: { selector: '.header-menu [role="menuitem"]', text: '词典管理' } },
      { waitFor: '.dictionary-empty' },
    ],
    checks: [{
      id: 'DICT-EMPTY-HELP',
      kind: 'custom',
      code: `(() => {
        const text = document.querySelector('.dictionary-empty').textContent
        const canImport = Boolean(document.querySelector('.dictionary-actions .primary-button'))
        return { ok: !text.includes('npm')
          && (${platform === 'android'}
            ? !canImport && text.includes('用其他词典打开')
            : canImport && text.includes('.ifo')), detail: text }
      })()`,
    }],
  })),
  {
    name: 'settings-language-persistence',
    title: '界面语言保存失败可重试，连续切换保留最后一次选择',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, locale: 'en' },
    steps: [
      { click: 'button[aria-label="Settings"]' },
      { waitFor: '.settings-page' },
      { clickText: { selector: '.settings-nav-item', text: 'Language' } },
      { waitFor: '.settings-main select[aria-label="App interface language"]' },
      { assert: [{
        id: 'SET-LOCALE-FAILURE-PROBE',
        kind: 'custom',
        code: `(() => {
          const tauri = window.__TAURI_INTERNALS__
          const invoke = tauri.invoke
          const writes = []
          window.__localeWrites = writes
          tauri.invoke = (command, args, ...rest) => {
            if (command === 'set_setting' && args?.key === 'ui.locale') {
              writes.push(args.value)
              if (writes.length === 1) return Promise.reject(new Error('injected save failure'))
              if (args.value === 'ja') {
                return new Promise(resolve => {
                  window.__finishOldLocaleSave = () => resolve(invoke(command, args, ...rest))
                })
              }
            }
            return invoke(command, args, ...rest)
          }
          window.__pickUiLocale = (value) => {
            const select = document.querySelector('.settings-main select:has(option[value=system])')
            select.value = value
            select.dispatchEvent(new Event('change', { bubbles: true }))
          }
          window.__pickUiLocale('en')
          return { ok: true }
        })()`,
      }] },
      { waitFor: { expr: "document.querySelector('.settings-ai-block [role=alert]')?.textContent.includes('Could not save the interface language')" } },
      { clickText: { selector: '.settings-ai-block button', text: 'Retry' } },
      { waitFor: { expr: `window.__TAURI_INTERNALS__.invoke('get_settings', { bookId: null }).then(({ global }) => global['ui.locale'] === 'en')` } },
      { assert: [{
        id: 'SET-LOCALE-RETRY',
        kind: 'custom',
        code: `(() => {
          const ok = window.__localeWrites.join(',') === 'en,en'
            && !document.querySelector('.settings-ai-block [role=alert]')
          window.__pickUiLocale('ja')
          return { ok, detail: window.__localeWrites.join(',') }
        })()`,
      }] },
      { waitFor: { expr: "Boolean(window.__finishOldLocaleSave) && document.documentElement.lang === 'ja'" } },
      { assert: [{
        id: 'SET-LOCALE-CHANGE-WHILE-SAVING',
        kind: 'custom',
        code: `(() => {
          window.__pickUiLocale('ko')
          return { ok: true }
        })()`,
      }] },
      { waitFor: { expr: "document.documentElement.lang === 'ko'" } },
      { assert: [{
        id: 'SET-LOCALE-SERIAL-SAVE',
        kind: 'custom',
        code: `(() => {
          const detail = window.__localeWrites.join(',')
          window.__finishOldLocaleSave()
          return { ok: detail === 'en,en,ja', detail }
        })()`,
      }] },
      { waitFor: { expr: `window.__TAURI_INTERNALS__.invoke('get_settings', { bookId: null }).then(({ global }) => global['ui.locale'] === 'ko')` } },
    ],
    checks: [{
      id: 'SET-LOCALE-LAST-WINS',
      kind: 'custom',
      code: `(() => {
        const detail = window.__localeWrites.join(',')
        return { ok: detail === 'en,en,ja,ko'
          && document.documentElement.lang === 'ko'
          && !document.querySelector('.settings-ai-block [role=alert]'), detail }
      })()`,
    }],
  },
  {
    name: 'plugin-live-localization',
    title: '插件本地化：英文启动，保持面板状态，切换简中、阿拉伯语和英文回退',
    viewport: { width: 1280, height: 900 },
    seed: {
      ...locale,
      locale: 'en-US',
      plugins: [{ ...helloFrame, manifest: helloFrame }],
    },
    steps: [
      { click: 'button[aria-label="Settings"]' },
      { waitFor: '.settings-page' },
      { waitFor: { expr: "Array.from(document.querySelectorAll('.settings-nav-item')).some(node => node.textContent.trim() === 'Sandbox demo')" } },
      { clickText: { selector: '.settings-nav-item', text: 'Sandbox demo' } },
      { waitForDom: { kind: 'domText', host: 'plugin-frame-body', expect: { includes: 'Connected to host.', notIncludes: '你好' } } },
      { clickDom: { tag: 'button', value: 'increment' } },
      { waitForDom: { kind: 'domText', host: 'plugin-frame-body', expect: { includes: 'Count saved: 1' } } },
      { assert: [{
        id: 'PLG-I18N-EN',
        kind: 'custom',
        code: `(() => {
          const frame = document.querySelector('.plugin-frame-body')
          window.__localeTestFrame = frame
          window.__GLOSSA_SEED__.locale = 'zh-CN'
          window.dispatchEvent(new Event('languagechange'))
          const ok = document.documentElement.lang === 'en' && frame.title === 'Sandbox demo'
          return { ok, detail: frame.title }
        })()`,
      }] },
      { waitForDom: { kind: 'domText', host: 'plugin-frame-body', expect: { minChars: 20, includes: '已保存计数：1', notIncludes: 'Count saved' } } },
      { waitFor: { expr: "document.querySelector('.plugin-frame-title')?.textContent === '沙箱演示'" } },
      { assert: [{
        id: 'PLG-I18N-ZH',
        kind: 'custom',
        code: `(() => {
          const ok = document.documentElement.lang === 'zh-Hans'
            && window.__localeTestFrame === document.querySelector('.plugin-frame-body')
          window.__GLOSSA_SEED__.locale = 'ar-EG'
          window.dispatchEvent(new Event('languagechange'))
          return { ok, detail: document.documentElement.lang }
        })()`,
      }] },
      { waitForDom: { kind: 'domText', host: 'plugin-frame-body', expect: { minChars: 20, includes: 'حُفظ العدّاد: ١' } } },
      { assert: [
        { id: 'PLG-I18N-AR-DIR', kind: 'domAttr', host: 'plugin-frame-body', node: 'html', expect: { attr: 'dir', value: 'rtl' } },
      ] },
      { assert: [
        {
          id: 'PLG-I18N-AR',
          kind: 'custom',
          code: `(() => {
            const ok = document.documentElement.dir === 'rtl'
              && window.__localeTestFrame === document.querySelector('.plugin-frame-body')
            window.__GLOSSA_SEED__.locale = 'pt-BR'
            window.dispatchEvent(new Event('languagechange'))
            return { ok, detail: document.documentElement.lang }
          })()`,
        },
      ] },
      { waitForDom: { kind: 'domText', host: 'plugin-frame-body', expect: { includes: 'Count saved: 1', notIncludes: '已保存计数' } } },
      { waitFor: { expr: "document.querySelector('.plugin-frame-title')?.textContent === 'Sandbox demo'" } },
    ],
    checks: [
      { id: 'PLG-I18N-FALLBACK-DIR', kind: 'domAttr', host: 'plugin-frame-body', node: 'html', expect: { attr: 'dir', value: 'ltr' } },
      {
        id: 'PLG-I18N-FALLBACK',
        kind: 'custom',
        code: `(() => ({
          ok: document.documentElement.lang === 'pt-BR'
            && document.querySelector('.plugin-frame-body') === window.__localeTestFrame,
          detail: document.documentElement.lang,
        }))()`,
      },
    ],
  },
  {
    name: 'settings-plugins',
    title: '设置 › 插件：已安装插件可见、可操作',
    viewport: { width: 1280, height: 900 },
    seed: {
      ...locale,
      books: BOOKS,
      plugins: [{ id: 'demo.plugin', name: '示例插件', version: '1.0.0' }],
    },
    steps: [
      ...openSettingsSteps,
      ...settingsSectionSteps('插件'),
      { waitFor: '.settings-plugin-row' },
      { sleep: 260 },
      { screenshot: 'settings-plugins' },
    ],
    checks: [
      { id: 'PLG-01', kind: 'count', selector: '.settings-plugin-row', expect: { min: 1 } },
      { id: 'PLG-02', kind: 'text', selector: '.settings-plugin-meta strong', expect: { includes: '示例插件' } },
      { id: 'PLG-03', kind: 'text', selector: '.settings-plugin-meta', expect: { includes: 'demo.plugin' } },
      { id: 'PLG-04', kind: 'text', selector: '.settings-plugin-row .dialog-button.danger', expect: { includes: '卸载' } },
      { id: 'PLG-05', kind: 'clickable', selector: '.settings-plugin-row .dialog-button.danger' },
      { id: 'PLG-06', kind: 'pageNoOverflow' },
    ],
  },
  {
    name: 'settings-rerank',
    title: '设置 › 语义检索：重排模型可下载、可删除，状态跟着变',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      ...openSettingsSteps,
      ...settingsSectionSteps('语义检索', true),
      { waitFor: '.settings-ai-rerank' },
      { sleep: 260 },
      { click: '.settings-ai-rerank .settings-embedding-consent input' },
      {
        assert: [
          {
            id: 'RR-STEP-01',
            kind: 'custom',
            code: `(() => {
              const box = document.querySelector('.settings-ai-rerank .settings-embedding-consent input')
              return { ok: Boolean(box && box.checked), detail: '同意勾选：' + (box ? box.checked : '未找到') }
            })()`,
          },
        ],
      },
      { click: '.settings-ai-rerank .dialog-button.primary' },
      {
        waitFor: {
          expr: `(() => { const el = document.querySelector('.settings-ai-rerank'); return Boolean(el && /已就绪/.test(el.innerText || '')) })()`,
          label: '重排模型下载完成、状态变已就绪',
        },
      },
      { screenshot: 'settings-rerank-installed' },
      { click: '.settings-ai-rerank .ai-remove' },
      {
        waitFor: {
          expr: `(() => { const el = document.querySelector('.settings-ai-rerank'); return Boolean(el && /确认删除/.test(el.innerText || '')) })()`,
          label: '出现删除确认',
        },
      },
      { clickText: { selector: '.settings-ai-rerank .dialog-button', text: '确认删除' } },
      {
        waitFor: {
          expr: `(() => { const el = document.querySelector('.settings-ai-rerank'); return Boolean(el && /同意并下载重排模型/.test(el.innerText || '')) })()`,
          label: '删除后回到未安装',
        },
      },
      { screenshot: 'settings-rerank-removed' },
    ],
    checks: [
      { id: 'RR-01', kind: 'text', selector: '.settings-ai-rerank h4', expect: { includes: '本地重排' } },
      { id: 'RR-02', kind: 'text', selector: '.settings-ai-rerank', expect: { includes: 'bge-reranker-base' } },
      { id: 'RR-03', kind: 'clickable', selector: '.settings-ai-rerank .settings-embedding-consent input' },
      { id: 'RR-04', kind: 'text', selector: '.settings-ai-rerank', expect: { includes: '未安装' } },
      { id: 'RR-05', kind: 'noOverflow', selector: '.settings-ai-rerank' },
    ],
  },
  {
    name: 'obs-trace',
    title: '观测与评测·运行 trace：类型、状态、耗时、时间、错误文案都渲染',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [...obsSteps, { waitFor: { selector: '.obs-trace', min: 3 } }],
    checks: [
      { id: 'OBS-TR-01', kind: 'count', selector: '.obs-trace', expect: { min: 3 } },
      { id: 'OBS-TR-02', kind: 'text', selector: '.obs-trace-kind', expect: { minChars: 2 } },
      { id: 'OBS-TR-03', kind: 'noZeroWidth', selector: '.obs-trace-kind' },
      { id: 'OBS-TR-04', kind: 'text', selector: '.obs-trace-status', expect: { minChars: 2 } },
      { id: 'OBS-TR-05', kind: 'text', selector: '.obs-trace-time', expect: { minChars: 4 } },
      { id: 'OBS-TR-06', kind: 'text', selector: '.obs-trace-duration', expect: { includes: 'ms' } },
      { id: 'OBS-TR-07', kind: 'text', selector: '.obs-trace-tags', expect: { minChars: 3 } },
      { id: 'OBS-TR-08', kind: 'noOverflow', selector: '.obs-trace' },
      { id: 'OBS-TR-09', kind: 'contained', container: '.obs-traces', selector: '.obs-trace' },
      { id: 'OBS-TR-10', kind: 'text', selector: '.obs-count', expect: { includes: '3' } },
      {
        id: 'OBS-TR-11',
        kind: 'custom',
        code: `(() => {
          const failed = document.querySelector('.obs-trace-error-message')
          if (!failed) return { ok: false, detail: '失败 trace 没有错误文案节点' }
          const text = (failed.innerText || '').trim()
          return { ok: text.length > 3, detail: '错误文案：' + text.slice(0, 30) }
        })()`,
      },
      { id: 'OBS-TR-12', kind: 'contrast', selector: '.obs-trace-tags' },
      {
        // 类名撞车探针：失败卡片（article.obs-trace-error）不能套上错误文案
        // （.obs-trace-error-message）的 12px 字号与内边距。
        id: 'OBS-TR-13',
        kind: 'custom',
        code: `(() => {
          const card = document.querySelector('article.obs-trace-error')
          const message = document.querySelector('.obs-trace-error-message')
          if (!card || !message) return { ok: false, detail: '未同时找到卡片与文案节点' }
          const ok = document.querySelector('.obs-trace-ok')
          if (!ok) return { ok: false, detail: '没有成功卡片作对照' }
          const cs = getComputedStyle(card)
          const os = getComputedStyle(ok)
          const same = cs.fontSize === os.fontSize && cs.paddingTop === os.paddingTop
          return {
            ok: same,
            detail: same
              ? '失败卡片与成功卡片排版一致'
              : '类名撞车：失败卡片字号 ' + cs.fontSize + '/内边距 ' + cs.paddingTop + '，成功卡片 ' + os.fontSize + '/' + os.paddingTop + '（文案样式被套到整张卡片）',
          }
        })()`,
      },
      ...sweepChecks('OBS-TR'),
    ],
  },
  {
    name: 'obs-eval',
    title: '观测与评测·检索评测：表单字段与案例行可见',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      ...obsSteps,
      { clickText: { selector: '.obs-tab', text: '检索评测' } },
      { sleep: 250 },
    ],
    checks: [
      { id: 'OBS-EV-01', kind: 'count', selector: '.obs-case', expect: { min: 1 } },
      { id: 'OBS-EV-02', kind: 'text', selector: '.obs-case-index', expect: { minChars: 1 } },
      { id: 'OBS-EV-03', kind: 'noZeroWidth', selector: '.obs-field' },
      { id: 'OBS-EV-04', kind: 'noOverflow', selector: '.obs-case' },
      { id: 'OBS-EV-05', kind: 'clickable', selector: '.obs-btn' },
      ...sweepChecks('OBS-EV'),
    ],
  },
  {
    name: 'obs-assistant',
    title: '观测与评测·助手时间线：run 行字段可见',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      ...obsSteps,
      { clickText: { selector: '.obs-tab', text: '助手时间线' } },
      { sleep: 300 },
    ],
    checks: [...sweepChecks('OBS-AS')],
  },
  {
    name: 'obs-narrow',
    title: '观测与评测 390 宽：tab 与 trace 行不破版',
    viewport: { width: 390, height: 844 },
    seed: { ...locale, books: BOOKS },
    steps: [...obsSteps, { waitFor: { selector: '.obs-trace', min: 3 } }],
    checks: [
      { id: 'OBS-NW-01', kind: 'noOverflow', selector: '.obs-trace' },
      { id: 'OBS-NW-02', kind: 'noOverflow', selector: '.obs-tabs' },
      { id: 'OBS-NW-03', kind: 'notClipped', selector: '.obs-tab' },
      ...sweepChecks('OBS-NW'),
    ],
  },
  {
    name: 'obs-trace-error-state',
    title: '错误态探针：trace 加载失败时界面必须给出原因（F3）',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS, failCommands: ['runtime_trace_list'], failMessage: 'database is locked' },
    steps: [...obsSteps, { sleep: 400 }],
    checks: obsErrorChecks('OBS-ERR', '暂无运行 trace'),
  },
  {
    name: 'obs-eval-error-state',
    title: '错误态探针：评测记录加载失败时界面必须给出原因（F3）',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS, failCommands: ['eval_run_list'], failMessage: 'database is locked' },
    steps: [
      ...obsSteps,
      { clickText: { selector: '.obs-tab', text: '检索评测' } },
      { sleep: 400 },
    ],
    checks: obsErrorChecks('OBS-EVERR', '暂无评测记录'),
  },
  {
    name: 'obs-assistant-error-state',
    title: '错误态探针：助手时间线加载失败时界面必须给出原因（F3）',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS, failCommands: ['assistant_trace_list'], failMessage: 'database is locked' },
    steps: [
      ...obsSteps,
      { clickText: { selector: '.obs-tab', text: '助手时间线' } },
      { sleep: 400 },
    ],
    checks: obsErrorChecks('OBS-ASERR', '暂无助手运行记录'),
  },
  {
    name: 'reader-open',
    title: '阅读器：打开书后工具条、进度、正文可见（原方案零覆盖）',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar' },
      { sleep: 600 },
    ],
    checks: [
      { id: 'RD-01', kind: 'count', selector: '.reader-bar', expect: { min: 1 } },
      { id: 'RD-02', kind: 'noZeroWidth', selector: '.reader-percent' },
      { id: 'RD-03', kind: 'text', selector: '.reader-percent', expect: { minChars: 1 } },
      { id: 'RD-04', kind: 'noOverflow', selector: '.reader-bar' },
      { id: 'RD-05', kind: 'clickable', selector: '[aria-label="知识库"]' },
      // 问助手按钮是否出现取决于「正文是否够长 + 是否配置了模型」；
      // 夹具书只有一千多字，按钮按产品设计隐藏，所以这里改测常驻的笔记按钮。
      { id: 'RD-06', kind: 'clickable', selector: '[aria-label="笔记"]' },
      {
        // 原 RD-01..06 只验工具条，书没打开也能全绿；这条用 CDP 穿透 foliate-view 的
        // closed shadow DOM 读正文，确保「打开成功」被真的验到。
        id: 'RD-07',
        kind: 'domText',
        tag: 'foliate-view',
        expect: { minChars: 100, notIncludes: '打开失败' },
      },
      {
        // 排版只测硬指标（字号/行高/每行字数），审美判断留给人工看截图。
        id: 'RD-08',
        kind: 'domTypography',
        tag: 'foliate-view',
        paragraph: 'p',
      },
      {
        // 双页对开时右页只剩一两行（寡妇行）属于排版异常；量两页字数比。
        id: 'RD-09',
        kind: 'domSpread',
        tag: 'foliate-view',
        soft: true,
      },
      ...sweepChecks('RD'),
    ],
  },
  {
    name: 'reader-arabic-labels',
    title: '阿语首页、书库和阅读模式使用对应文案',
    viewport: { width: 390, height: 844 },
    seed: { ...locale, locale: 'ar', books: [BOOKS[0]] },
    steps: [
      { waitFor: '.home-module h2' },
      {
        assert: [
          {
            id: 'RD-AR-01',
            kind: 'count',
            selector: '.home-module[aria-label="آخر الكتب المفتوحة"]',
            expect: { min: 1, max: 1 },
          },
        ],
      },
      { clickText: { selector: '.app-nav-item', text: 'المكتبة' } },
      { waitFor: '.book-card-open' },
      {
        assert: [
          { id: 'RD-AR-03', kind: 'count', selector: '.library button[aria-label="البحث في المكتبة"]', expect: { min: 1, max: 1 } },
          { id: 'RD-AR-04', kind: 'custom', code: `({
            ok: [...document.querySelectorAll('.library button.toolbar-chip')].some(button => button.textContent === 'قصص مصوّرة'),
            detail: '书库的 CBZ 筛选显示阿语漫画名称'
          })` },
        ],
      },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar button[aria-label="التبديل إلى التمرير العمودي المستمر"]' },
      { click: '.reader-bar button[aria-label="التبديل إلى التمرير العمودي المستمر"]' },
    ],
    checks: [
      {
        id: 'RD-AR-02',
        kind: 'count',
        selector: '.reader-bar button[aria-label="التبديل إلى التقليب الأفقي للصفحات"]',
        expect: { min: 1, max: 1 },
      },
    ],
  },
  {
    // 手机宽度下的阅读器：工具条是否挤爆、正文是否真的渲染、字号行距是否可读。
    // 390 宽是项目内已定的手机排版基准（见移动端走查记录）。
    name: 'reader-mobile',
    title: '阅读器 390 宽：工具条不越界、正文可读（原方案零覆盖）',
    viewport: { width: 390, height: 844 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 1 } },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar' },
      { sleep: 600 },
    ],
    checks: [
      { id: 'RDM-01', kind: 'count', selector: '.reader-bar', expect: { min: 1 } },
      { id: 'RDM-02', kind: 'noOverflow', selector: '.reader-bar' },
      { id: 'RDM-03', kind: 'pageNoOverflow' },
      // 手机上还看不看得到进度：1280 下 reader-bar 有百分比，390 下截图里没有。
      {
        id: 'RDM-06',
        kind: 'custom',
        code: `(() => {
          const percent = document.querySelector('.reader-percent')
          if (!percent) return { ok: false, detail: '手机阅读器没有进度百分比节点 .reader-percent' }
          const visible = percent.checkVisibility ? percent.checkVisibility({ visibilityProperty: true, opacityProperty: true }) : true
          const rect = percent.getBoundingClientRect()
          return visible && rect.width > 0
            ? { ok: true, detail: '进度可见：' + (percent.innerText || '').trim() + '，宽 ' + Math.round(rect.width) + 'px' }
            : { ok: false, detail: '进度节点存在但不可见（' + Math.round(rect.width) + '×' + Math.round(rect.height) + '）' }
        })()`,
      },
      { id: 'RDM-04', kind: 'domText', tag: 'foliate-view', expect: { minChars: 100, notIncludes: '打开失败' } },
      { id: 'RDM-05', kind: 'domTypography', tag: 'foliate-view', paragraph: 'p' },
      ...sweepChecks('RDM'),
    ],
  },
  {
    // 翻页是阅读器最核心的动作，但之前只验到「工具条在」。这里记录翻页前的进度，
    // 点「下一页」后要求进度或正文状态真的发生变化。
    name: 'reader-pagination',
    title: '阅读器翻页：下一页可点，进度随之变化',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar' },
      { sleep: 600 },
      {
        assert: [
          {
            id: 'PG-STEP-01',
            kind: 'custom',
            code: `(() => {
              const el = document.querySelector('.reader-percent')
              window.__glossaPercentBefore = el ? (el.innerText || '').trim() : null
              return { ok: !!el, detail: el ? '翻页前进度 ' + window.__glossaPercentBefore : '没有进度节点' }
            })()`,
          },
        ],
      },
      { click: '[aria-label="下一页"]' },
      { sleep: 700 },
    ],
    checks: [
      { id: 'PG-01', kind: 'count', selector: '.reader-percent', expect: { min: 1 } },
      { id: 'PG-02', kind: 'clickable', selector: '[aria-label="下一页"]' },
      {
        id: 'PG-03',
        kind: 'custom',
        code: `(() => {
          const el = document.querySelector('.reader-percent')
          const now = el ? (el.innerText || '').trim() : null
          const before = window.__glossaPercentBefore
          if (!now) return { ok: false, detail: '翻页后进度节点消失' }
          return { ok: now !== before, detail: '进度 ' + before + ' → ' + now }
        })()`,
      },
      { id: 'PG-04', kind: 'domText', tag: 'foliate-view', expect: { minChars: 100, notIncludes: '打开失败' } },
      ...sweepChecks('PG'),
    ],
  },
  {
    name: 'reader-offline-saved-translation',
    title: '阅读器断网重开后恢复已保存的整章译文',
    viewport: { width: 1280, height: 900 },
    seed: {
      ...locale,
      books: [BOOKS[0]],
      // 首章含 1 个标题和 12 段正文，模型按 4 段一批返回。
      aiResponses: [4, 4, 4, 1].map((size) => Array(size).fill('This translation was saved on the device.')),
      settings: {
        global: {
          ...locale.settings.global,
          'translate.target': 'en',
          'ai.providers': {
            e2e: { kind: 'openai', model: 'mock', baseUrl: 'https://glossa-e2e.invalid/v1', noKey: true },
          },
        },
      },
    },
    steps: [
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: '.book-card-open' },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar' },
      { waitForDom: { kind: 'domText', tag: 'foliate-view', expect: { includes: '夜晚的风穿过窗棂' } } },
      { waitFor: { expr: "document.querySelector('foliate-view')?.lastLocation?.cfi && !document.querySelector('.reader-overlay')" } },
      { waitFor: '.reader-bar [aria-label="整章翻译"]:not([disabled])' },
      { click: '.reader-bar [aria-label="整章翻译"]' },
      { clickText: { selector: '.reader-translate-menu [role="menuitem"]', text: '翻译本章' } },
      { waitFor: '.reader-translation-banner:not(.is-running), .reader-toast' },
      {
        assert: [{
          id: 'RDO-00', kind: 'custom',
          code: `(() => {
            const banner = document.querySelector('.reader-translation-banner')
            const toast = document.querySelector('.reader-toast')
            return { ok: banner?.classList.contains('is-done'), detail: (banner ?? toast)?.textContent }
          })()`,
        }],
      },
      { waitForDom: { kind: 'domText', tag: 'foliate-view', expect: { includes: 'This translation was saved on the device.' } } },
      { waitFor: '.reader-bar [aria-label="整章翻译"]:not([disabled])' },
      { click: '.reader-bar-left .ghost-button' },
      { waitFor: '.book-card-open' },
      {
        assert: [{
          id: 'RDO-01', kind: 'custom',
          code: `(() => {
            Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
            window.dispatchEvent(new Event('offline'))
            const count = window.__GLOSSA_DEBUG__.aiRequests.length
            return { ok: count === 4 && navigator.onLine === false, detail: '断网前模型调用次数：' + count }
          })()`,
        }],
      },
      { click: '.book-card-open' },
      { waitFor: { expr: "document.querySelector('foliate-view')?.lastLocation?.cfi && !document.querySelector('.reader-overlay')" } },
      { click: '.reader-bar [aria-label="目录"]' },
      { waitFor: '.toc-item' },
      { clickText: { selector: '.toc-item', text: '第一章 夜读' } },
      { waitForDom: { kind: 'domText', tag: 'foliate-view', expect: { includes: 'This translation was saved on the device.' } } },
    ],
    checks: [
      { id: 'RDO-02', kind: 'domText', tag: 'foliate-view', expect: { includes: '本机缓存' } },
      {
        id: 'RDO-03', kind: 'custom',
        code: `(() => {
          const count = window.__GLOSSA_DEBUG__.aiRequests.length
          return { ok: count === 4, detail: '断网重开后的模型调用总次数：' + count }
        })()`,
      },
    ],
  },
  {
    name: 'reader-page-turn',
    title: '翻页动画：五种方案可切换、属性接线正确、翻页有效且快照无残留',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar' },
      { sleep: 600 },
      {
        assert: [
          { id: 'PT-00-ANIMATED', kind: 'domAttr', node: 'foliate-paginator', expect: { attr: 'animated', value: '' } },
          { id: 'PT-00-MODE', kind: 'domAttr', node: 'foliate-paginator', expect: { attr: 'page-turn', absent: true } },
        ],
      },
      { click: '[aria-label="阅读设置"]' },
      { waitFor: '.reading-settings-panel' },
      { sleep: 300 },
      {
        assert: [{
          id: 'PT-00-PANEL',
          kind: 'custom',
          code: `(() => {
            const chips = Array.from(document.querySelectorAll('.reading-settings-chips.turns button'))
            const pressed = chips.filter((chip) => chip.getAttribute('aria-pressed') === 'true')
            const heading = Array.from(document.querySelectorAll('.reading-settings-section h3')).find((h) => h.textContent === '翻页动画')
            const ok = chips.length === 5 && pressed.length === 1 && pressed[0].textContent.includes('滑动') && Boolean(heading)
            return { ok, detail: '方案 ' + chips.length + ' 个，默认选中 ' + (pressed[0] ? pressed[0].textContent.trim() : '无') + '，分区标题 ' + Boolean(heading) }
          })()`,
        }],
      },
      ...pageTurnSteps,
      { click: '.reading-settings-close' },
      { sleep: 300 },
    ],
    checks: [
      { id: 'PT-90-TEXT', kind: 'domText', tag: 'foliate-view', expect: { minChars: 100, notIncludes: '打开失败' } },
      { id: 'PT-91-CLEAN', kind: 'domCount', count: 'iframe', expect: { min: 1, max: 1 } },
      ...sweepChecks('PT'),
    ],
  },
  {
    // 目录是阅读器最常用的二级导航，之前零断言：面板能否打开、条目是否有字、
    // 点一条后能否收起并留在正文，全靠手点。
    name: 'reader-toc',
    title: '阅读器目录：条目不空、可跳转、跳转后面板收起',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar' },
      { sleep: 600 },
      { click: '[aria-label="目录"]' },
      { waitFor: '.toc-panel' },
      { sleep: 300 },
    ],
    checks: [
      { id: 'TOC-01', kind: 'count', selector: '.toc-panel', expect: { min: 1 } },
      { id: 'TOC-02', kind: 'count', selector: '.toc-item', expect: { min: 1 } },
      { id: 'TOC-03', kind: 'text', selector: '.toc-item', expect: { minChars: 2 } },
      { id: 'TOC-04', kind: 'noOverflow', selector: '.toc-panel' },
      { id: 'TOC-05', kind: 'clickable', selector: '.toc-item' },
      { id: 'TOC-06', kind: 'domText', tag: 'foliate-view', expect: { minChars: 100, notIncludes: '打开失败' } },
      ...sweepChecks('TOC'),
    ],
  },
  {
    name: 'android-reader-toc-scroll',
    title: 'Android 长目录支持来回触摸滚动并打开末尾章节',
    viewport: { width: 360, height: 640 },
    userAgent: 'Mozilla/5.0 (Linux; Android 17) AppleWebKit/537.36 Mobile Safari/537.36',
    seed: { ...locale, books: [{ title: 'Glossa Long Contents QA', format: 'epub', fixture: 'longToc' }] },
    steps: [
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: '.book-card-open' },
      { click: '.book-card-open' },
      { waitForDom: { kind: 'domText', tag: 'foliate-view', expect: { includes: 'QA Chapter 01' } } },
      { click: '.reader-bar [aria-label="目录"]' },
      { waitFor: { selector: '.toc-item', min: 51 } },
      { touchSwipe: { selector: '.toc-scroll', direction: 'up' } },
      { assert: [{
        id: 'TOC-TOUCH-UP', kind: 'custom', code: `(() => {
          const list = document.querySelector('.toc-scroll')
          window.firstTocScroll = list.scrollTop
          return { ok: list.scrollTop > 100, detail: '目录已滚动 ' + list.scrollTop + ' px' }
        })()`,
      }, {
        id: 'TOC-KEEP-PAGE', kind: 'domText', tag: 'foliate-view', expect: { includes: 'QA Chapter 01' },
      }] },
      { touchSwipe: { selector: '.toc-scroll', direction: 'down' } },
      { assert: [{
        id: 'TOC-TOUCH-DOWN', kind: 'custom', code: `({
          ok: document.querySelector('.toc-scroll').scrollTop < window.firstTocScroll,
          detail: '向下划动时返回前面的目录条目'
        })`,
      }] },
      ...Array.from({ length: 6 }, () => ({ touchSwipe: { selector: '.toc-scroll', direction: 'up' } })),
      { assert: [{
        id: 'TOC-TOUCH-LAST', kind: 'custom', code: `(() => {
          const list = document.querySelector('.toc-scroll')
          const last = list.querySelector('.toc-list > li:last-child li:last-child .toc-item')
          const end = list.getBoundingClientRect()
          const row = last?.getBoundingClientRect()
          const ok = last?.textContent === 'Entry 48' && row.top >= end.top && row.bottom <= end.bottom
          return { ok, detail: '触摸滑动后最后一项完整可见' }
        })()`,
      }] },
      { clickText: { selector: '.toc-item', text: 'Entry 48' } },
      { waitForDom: { kind: 'domText', tag: 'foliate-view', expect: { includes: 'QA Chapter 48' } } },
      { click: '.reader-bar [aria-label="阅读设置"]' },
      { waitFor: '.reading-settings-body' },
      { touchSwipe: { selector: '.reading-settings-body', direction: 'up' } },
      { assert: [{
        id: 'TOC-TOUCH-SETTINGS', kind: 'custom', code: `(() => {
          const settings = document.querySelector('.reading-settings-body')
          return {
            ok: settings.scrollTop > 100,
            detail: '阅读设置滚动 ' + settings.scrollTop + ' px，区域 ' + settings.clientHeight + '/' + settings.scrollHeight
          }
        })()`,
      }] },
    ],
    checks: [
      { id: 'TOC-TOUCH-CLOSE', kind: 'count', selector: '.toc-panel', expect: { min: 0, max: 0 } },
    ],
  },
  {
    // 书签面板：列表内容读取、空态与错误态是三条不同路径，这里验「有数据」这条。
    name: 'reader-bookmarks',
    title: '阅读器书签：面板可读、条目有标签、可关闭',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS, bookmarks: BOOKMARKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar' },
      { sleep: 600 },
      { click: '[aria-label="书签"]' },
      { waitFor: '.bookmarks-panel' },
      { waitFor: { selector: '.bookmark-item', min: 1 } },
      { sleep: 300 },
    ],
    checks: [
      { id: 'BKM-01', kind: 'count', selector: '.bookmarks-panel', expect: { min: 1 } },
      { id: 'BKM-02', kind: 'count', selector: '.bookmark-item', expect: { min: 1 } },
      { id: 'BKM-03', kind: 'text', selector: '.bookmark-label', expect: { minChars: 2 } },
      { id: 'BKM-04', kind: 'noOverflow', selector: '.bookmarks-panel' },
      { id: 'BKM-05', kind: 'clickable', selector: '.bookmark-item' },
      ...sweepChecks('BKM'),
    ],
  },
  {
    // 书内搜索走 foliate 的全文索引，是最容易「看起来有按钮、实际搜不出东西」的路径。
    name: 'reader-search',
    title: '书内搜索：输入关键词后出现命中，关闭后回到正文',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar' },
      { sleep: 600 },
      { click: '[aria-label="书内搜索"]' },
      { waitFor: '.search-panel' },
      { fill: { selector: '.search-input', value: '月光' } },
      { waitFor: { selector: '.search-hit-text', min: 1, timeout: 10000 } },
      { sleep: 300 },
    ],
    checks: [
      { id: 'SRCH-01', kind: 'count', selector: '.search-panel', expect: { min: 1 } },
      { id: 'SRCH-02', kind: 'count', selector: '.search-hit-text', expect: { min: 1 } },
      { id: 'SRCH-03', kind: 'text', selector: '.search-hit-text', expect: { minChars: 4, includes: '月光' } },
      { id: 'SRCH-04', kind: 'noOverflow', selector: '.search-panel' },
      { id: 'SRCH-05', kind: 'domText', tag: 'foliate-view', expect: { minChars: 100, notIncludes: '打开失败' } },
      ...sweepChecks('SRCH'),
    ],
  },
  ...[
    {
      name: 'reader-translation-setup',
      width: 1280,
      language: 'ja',
      message: 'Set up an online provider or a local model in AI & models.',
      destination: 'AI & models',
    },
    {
      name: 'reader-translation-target',
      width: 768,
      language: 'en',
      message: 'The source and target languages match.',
      destination: 'Language & translation',
    },
    {
      name: 'reader-translation-missing-key',
      width: 1280,
      language: 'ja',
      needsKey: true,
      message: 'No API key is set for the AI service.',
      destination: 'AI & models',
    },
    {
      name: 'reader-translation-android-setup',
      width: 720,
      language: 'ja',
      android: true,
      message: 'Set up an online provider and API key in Settings',
      destination: 'AI & models',
    },
  ].map(({ name, width, language, needsKey, android, message, destination }) => ({
    name,
    title: '阅读器翻译入口提供悬停提示和可操作的设置提示',
    viewport: { width, height: 900 },
    ...(android
      ? { userAgent: 'Mozilla/5.0 (Linux; Android 17) AppleWebKit/537.36 Mobile Safari/537.36', touch: true }
      : {}),
    seed: {
      locale: 'en',
      books: [{ ...BOOKS[0], language }],
      settings: {
        global: {
          'ai.onboarding': true,
          'translate.target': 'en',
          ...(needsKey
            ? { 'ai.providers': { demo: { kind: 'openai', model: 'demo', baseUrl: 'https://glossa-e2e.invalid/v1' } } }
            : {}),
        },
      },
    },
    steps: [
      { clickText: { selector: '.app-nav-item', text: 'Library' } },
      { waitFor: '.book-card-open' },
      { click: '.book-card-open' },
      { waitFor: { expr: "document.querySelector('foliate-view')?.lastLocation?.cfi && !document.querySelector('.reader-overlay')" } },
      ...(android
        ? [{ waitFor: '.reader-bar [aria-label="More actions"]' }]
        : [{ waitFor: '.reader-bar [aria-label="Translate chapter"]:not(:disabled)' }]),
      ...(name === 'reader-translation-setup'
        ? [
            ...featureHintSteps('TRANSLATE-THEME', '.reader-bar [aria-label="Switch to nighttime theme"]', undefined, 'Switch to nighttime theme'),
            ...featureHintSteps('TRANSLATE-HOVER', '.reader-bar [aria-label="Translate chapter"]', undefined, 'Chapter / full-book translation'),
          ]
        : []),
      ...(android
        ? [
            { click: '.reader-bar [aria-label="More actions"]' },
            { clickText: { selector: '[role="menuitem"]', text: 'Translate this chapter' } },
          ]
        : [{ click: '.reader-bar [aria-label="Translate chapter"]' }]),
      ...(needsKey
        ? [
            { waitFor: '.reader-translate-item' },
            { click: '.reader-translate-item' },
          ]
        : []),
      { waitFor: { expr: `Array.from(document.querySelectorAll('[role="dialog"]')).some(dialog => dialog.textContent.includes(${JSON.stringify(message)}))` } },
      { clickText: { selector: '.dialog-actions button', text: destination } },
      { waitFor: '.settings-main h2' },
    ],
    checks: [
      { id: 'TRANSLATE-SETTINGS', kind: 'text', selector: '.settings-main h2', expect: { includes: destination } },
    ],
  })),
  {
    // 阅读设置面板：字号、行距、对齐、分栏都在这里，之前一个断言都没有。
    name: 'reader-settings',
    title: '阅读设置：分区与选项可见，关闭后回正文',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar' },
      { sleep: 600 },
      { click: '[aria-label="阅读设置"]' },
      { waitFor: '.reading-settings-panel' },
      { sleep: 300 },
    ],
    checks: [
      { id: 'RSET-01', kind: 'count', selector: '.reading-settings-panel', expect: { min: 1 } },
      { id: 'RSET-02', kind: 'count', selector: '.reading-settings-section', expect: { min: 3 } },
      { id: 'RSET-03', kind: 'count', selector: '.reading-settings-chip', expect: { min: 3 } },
      { id: 'RSET-04', kind: 'text', selector: '.reading-settings-chip', expect: { minChars: 1 } },
      { id: 'RSET-05', kind: 'noOverflow', selector: '.reading-settings-panel' },
      { id: 'RSET-06', kind: 'clickable', selector: '.reading-settings-close' },
      ...sweepChecks('RSET'),
    ],
  },
  {
    name: 'reader-settings-narrow-pt-br',
    title: '窄屏巴葡阅读设置：页码选择器完整显示',
    viewport: { width: 360, height: 740 },
    seed: { ...locale, locale: 'pt-BR', books: BOOKS },
    steps: [
      { clickText: { selector: '.app-nav-item', text: 'Biblioteca' } },
      { waitFor: '.book-card-open' },
      { click: '.book-card-open' },
      { waitFor: '.reader [aria-label="Configurações de leitura"]' },
      { click: '.reader [aria-label="Configurações de leitura"]' },
      { waitFor: '.reading-settings-panel select' },
    ],
    checks: [{
      id: 'RSET-PTBR-01',
      kind: 'custom',
      code: `(() => {
        const select = document.querySelector('.reading-settings-panel select')
        const row = select.closest('label')
        const control = select.getBoundingClientRect()
        const bounds = row.getBoundingClientRect()
        const label = select.selectedOptions[0]?.textContent
        const font = getComputedStyle(select)
        const ctx = document.createElement('canvas').getContext('2d')
        ctx.font = font.fontSize + ' ' + font.fontFamily
        const reserved = parseFloat(font.paddingLeft) + parseFloat(font.paddingRight) + 24
        const textFits = ctx.measureText(label).width <= control.width - reserved
        const ok = label === 'Número da página e progresso' && textFits
          && control.left >= bounds.left - 1 && control.right <= bounds.right + 1
        return { ok, detail: label + '，文字可完整显示 ' + textFits + '，选择器宽 ' + Math.round(control.width) + 'px' }
      })()`,
    }],
  },
  {
    name: 'reader-settings-scope',
    title: '单书阅读设置：等待保存、恢复全局、重开后继续继承',
    viewport: { width: 390, height: 844 },
    seed: {
      ...locale, locale: 'pt-BR', books: BOOKS,
      settings: {
        global: { ...locale.settings.global, 'reader.typography': { fontSize: 17 } },
        'seed-1': { 'plugins.slots': { 'action.lookup': { order: ['lookup.builtin'] } } },
      },
    },
    steps: [
      { clickText: { selector: '.app-nav-item', text: 'Biblioteca' } },
      { waitFor: '.book-card-open' },
      { click: '.book-card-open' },
      { click: '.reader [aria-label="Configurações de leitura"]' },
      { waitFor: { expr: `Boolean([...document.querySelectorAll('.reading-settings-scope')].find(b => b.textContent === 'Configurar apenas este livro' && !b.disabled))` } },
      { assert: [{
        id: 'RSET-SCOPE-01', kind: 'custom',
        code: `(() => {
          const invoke = window.__TAURI_INTERNALS__.invoke
          const test = window.readerScopeTest = { calls: 0 }
          window.__TAURI_INTERNALS__.invoke = async (command, args, options) => {
            if (command === 'set_reader_settings_scope') {
              test.calls++
              if (args.overrides) await new Promise(resolve => { test.release = resolve })
            }
            return invoke(command, args, options)
          }
          return { ok: !document.querySelector('.reading-settings-badge'), detail: '其他插件槽位不影响阅读设置作用域' }
        })()`,
      }] },
      { clickText: { selector: '.reading-settings-scope', text: 'Configurar apenas este livro' } },
      { waitFor: { expr: `Boolean(window.readerScopeTest.release && document.querySelector('.reading-settings-scope:disabled'))` } },
      { assert: [{
        id: 'RSET-SCOPE-02', kind: 'custom',
        code: `(() => {
          const button = document.querySelector('.reading-settings-scope:disabled')
          button.click()
          button.click()
          const ok = window.readerScopeTest.calls === 1 && !document.querySelector('.reading-settings-badge')
          window.readerScopeTest.release()
          return { ok, detail: '保存期间连续点击只提交一次，已提交作用域尚未变化' }
        })()`,
      }] },
      { waitFor: { expr: `document.querySelector('.reader-toast')?.textContent.includes('apenas a este livro') && !document.querySelector('.reading-settings-scope:disabled')` } },
      { assert: [{
        id: 'RSET-SCOPE-04', kind: 'custom',
        code: `(() => {
          const message = document.querySelector('.reader-toast')
          const button = [...document.querySelectorAll('.reading-settings-scope')]
            .find(item => item.textContent === 'Usar configurações globais')
          const noticeRect = message.getBoundingClientRect()
          const { x, y, width, height } = button.getBoundingClientRect()
          const hit = document.elementFromPoint(x + width / 2, y + height / 2)
          return { ok: noticeRect.bottom <= y && button.contains(hit), detail: '窄屏提示可见时，恢复按钮不被覆盖且可命中' }
        })()`,
      }] },
      { click: '.reading-settings-chips.fonts button:last-child' },
      { clickText: { selector: '.reading-settings-scope', text: 'Usar configurações globais' } },
      { waitFor: { expr: `document.querySelector('.reader-toast')?.textContent.includes('restauradas') && !document.querySelector('.reading-settings-scope:disabled')` } },
      { click: '.reading-settings-close' },
      { click: '.reader-bar-left > button:first-child' },
      { waitFor: '.book-card-open' },
      { click: '.book-card-open[aria-label="Abrir “测试之书”"]' },
      { click: '.reader [aria-label="Configurações de leitura"]' },
      { waitFor: { expr: `[...document.querySelectorAll('.reading-settings-scope')].some(b => b.textContent === 'Configurar apenas este livro' && !b.disabled)` } },
    ],
    checks: [{
      id: 'RSET-SCOPE-03', kind: 'custom',
      code: `(() => {
        const settings = window.__GLOSSA_DEBUG__.state.settings
        const book = settings['seed-1']
        const slots = book['plugins.slots']
        const ok = !document.querySelector('.reading-settings-badge') && window.readerScopeTest.calls === 2
          && !book['reader.typography'] && !book['reader.mode'] && !slots['reader.textFlow']
          && slots['action.lookup'].order[0] === 'lookup.builtin' && settings.global['reader.typography'].fontSize === 17
        return { ok, detail: '重开原书后仍继承全局设置，延迟写入未复活单书配置，查词槽位保留' }
      })()`,
    }],
  },
  {
    // 命令面板是所有二级功能的总入口：能开、能过滤、回车真的执行、Esc 能关，
    // 这四条之前一条断言都没有。
    name: 'reader-command-palette',
    title: '命令面板：可打开、可过滤、回车执行、Esc 关闭',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar' },
      { sleep: 600 },
      { click: '[aria-label="命令面板"]' },
      { waitFor: '.command-palette' },
      { sleep: 250 },
      {
        assert: [
          {
            id: 'PAL-STEP-01',
            kind: 'custom',
            code: `(() => {
              const items = Array.from(document.querySelectorAll('.command-item'))
              window.__paletteAll = items.length
              const empty = items.filter((el) => !(el.innerText || '').trim()).length
              return { ok: items.length >= 5 && empty === 0, detail: '全部命令 ' + items.length + ' 条，空条目 ' + empty }
            })()`,
          },
        ],
      },
      { fill: { selector: '.command-input', value: '设置' } },
      { sleep: 250 },
      {
        assert: [
          {
            id: 'PAL-STEP-02',
            kind: 'custom',
            code: `(() => {
              const texts = Array.from(document.querySelectorAll('.command-item')).map((el) => (el.innerText || '').trim())
              window.__paletteFiltered = texts.length
              const off = texts.filter((text) => !text.includes('设置'))
              return {
                ok: texts.length > 0 && texts.length < window.__paletteAll && off.length === 0,
                detail: '过滤后 ' + texts.length + '/' + window.__paletteAll + ' 条：' + texts.slice(0, 3).join('；'),
              }
            })()`,
          },
        ],
      },
      { screenshot: 'filtered' },
      { press: { key: 'Escape' } },
      { sleep: 250 },
      {
        assert: [
          {
            id: 'PAL-STEP-03',
            kind: 'custom',
            code: `(() => {
              const open = document.querySelectorAll('.command-palette').length
              return { ok: open === 0, detail: open === 0 ? 'Esc 关闭了面板' : 'Esc 后面板仍在' }
            })()`,
          },
        ],
      },
      { click: '[aria-label="命令面板"]' },
      { waitFor: '.command-palette' },
      { fill: { selector: '.command-input', value: '设置' } },
      { sleep: 250 },
      { press: { key: 'Enter' } },
      { waitFor: '.reading-settings-panel', timeout: 5000 },
      { sleep: 300 },
    ],
    checks: [
      { id: 'PAL-01', kind: 'count', selector: '.command-palette', expect: { min: 0, max: 0 } },
      { id: 'PAL-02', kind: 'count', selector: '.reading-settings-panel', expect: { min: 1 } },
      {
        id: 'PAL-03',
        kind: 'custom',
        code: `(() => {
          const all = window.__paletteAll || 0
          const filtered = window.__paletteFiltered || 0
          return {
            ok: filtered > 0 && filtered < all,
            detail: '过滤前 ' + all + ' 条，输入「设置」后 ' + filtered + ' 条',
          }
        })()`,
      },
      ...sweepChecks('PAL'),
    ],
  },
  {
    // 脚注是本轮新解锁的能力：clickDom 穿透 foliate-view 的闭合影子 DOM，
    // 按坐标点击第四章正文里的 noteref，验证弹层确实渲染出脚注正文。
    name: 'reader-footnote',
    title: '脚注：正文内链接可点，弹出脚注正文且可关闭',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar' },
      { sleep: 600 },
      { click: '[aria-label="目录"]' },
      { waitFor: '.toc-panel' },
      { clickText: { selector: '.toc-item', text: '第四章' } },
      { sleep: 900 },
      {
        assert: [
          {
            id: 'FN-STEP-01',
            kind: 'domText',
            tag: 'foliate-view',
            expect: { minChars: 10, includes: '这一页用于验证脚注' },
          },
        ],
      },
      { clickDom: { tag: 'a', attr: 'id', value: 'ref1' } },
      { waitFor: '.footnote-layer', timeout: 5000 },
      { sleep: 400 },
    ],
    checks: [
      { id: 'FN-01', kind: 'count', selector: '.footnote-layer', expect: { min: 1, max: 1 } },
      { id: 'FN-02', kind: 'count', selector: '.footnote-host.is-open', expect: { min: 1, max: 1 } },
      { id: 'FN-03', kind: 'domText', host: '.footnote-host', expect: { minChars: 10, includes: '抵达不是终点' } },
      { id: 'FN-04', kind: 'clickable', selector: '.footnote-close' },
      { id: 'FN-05', kind: 'noOverflow', selector: '.footnote-shell' },
      { id: 'FN-06', kind: 'domText', tag: 'foliate-view', expect: { minChars: 20, notIncludes: '打开失败' } },
      ...sweepChecks('FN'),
    ],
  },
  {
    name: 'knowledge-panel',
    title: '知识面板：tab 与正文可见（原方案零覆盖）',
    viewport: { width: 1280, height: 900 },
    // 知识库要求正文 ≥2000 字，用长文书才能打开面板。
    seed: { ...locale, books: [LONG_BOOK] },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 1 } },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar' },
      { sleep: 400 },
      { click: '[aria-label="知识库"]' },
      { waitFor: '.knowledge-tabs' },
      { sleep: 400 },
    ],
    checks: [
      { id: 'KN-01', kind: 'count', selector: '.knowledge-tab', expect: { min: 3 } },
      { id: 'KN-02', kind: 'text', selector: '.knowledge-tab', expect: { minChars: 2 } },
      { id: 'KN-03', kind: 'noZeroWidth', selector: '.knowledge-tab' },
      { id: 'KN-04', kind: 'noOverflow', selector: '.knowledge-tabs' },
      ...sweepChecks('KN'),
    ],
  },
  {
    name: 'assistant-panel',
    title: '阅读助手：右侧常驻、正文可以翻页、收起后保留草稿',
    viewport: { width: 1280, height: 900 },
    // 书内问助手同样要求正文 ≥2000 字。
    seed: { ...locale, books: [LONG_BOOK] },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 1 } },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar' },
      { sleep: 400 },
      { click: '[aria-label="问助手"]' },
      { waitFor: '.assistant-panel' },
      { waitFor: '.assistant-source-row select' },
      { waitFor: '.reader-turn.next' },
      { assert: [{ id: 'AS-DOCK', kind: 'custom', code: `(() => {
        const panel = document.querySelector('.assistant-panel')
        const book = document.querySelector('.reader-host').getBoundingClientRect()
        const sidebar = panel.getBoundingClientRect()
        const progress = document.querySelector('.reader-percent')
        window.__assistantPageBefore = progress.textContent
        document.querySelector('.reader-turn.next').focus()
        return {
          ok: book.width > 0 && Math.abs(sidebar.left - book.right) <= 1 &&
            Math.abs(sidebar.right - innerWidth) <= 1 &&
            !panel.hasAttribute('aria-modal') && !document.querySelector('.assistant-backdrop'),
          detail: '正文右边界 ' + book.right + '，助手范围 ' + sidebar.left + '–' + sidebar.right,
        }
      })()` }] },
      { press: { key: 'PageDown' } },
      { waitFor: { expr: "document.querySelector('.reader-percent')?.textContent !== window.__assistantPageBefore" } },
      { fill: { selector: '.assistant-composer textarea', value: '翻页后继续讨论这一段' } },
      { click: '.assistant-panel [aria-label="收起助手"]' },
      { waitFor: '.assistant-layer[hidden]' },
      { assert: [{ id: 'AS-COLLAPSE', kind: 'custom', code: `(() => {
        const toggle = document.querySelector('.reader-bar [aria-label="展开助手"]')
        const host = document.querySelector('.reader-host')
        return {
          ok: Math.abs(host.getBoundingClientRect().width - innerWidth) <= 1 &&
            toggle?.getAttribute('aria-expanded') === 'false' && document.activeElement === toggle,
          detail: '收起后正文宽度 ' + host.getBoundingClientRect().width,
        }
      })()` }] },
      { click: '.reader-bar [aria-label="展开助手"]' },
      { waitFor: { expr: "document.querySelector('.assistant-layer')?.hidden === false" } },
      { assert: [{ id: 'AS-DRAFT', kind: 'custom', code: `(() => {
        const draft = document.querySelector('.assistant-composer textarea').value
        return { ok: draft === '翻页后继续讨论这一段', detail: draft }
      })()` }] },
      { click: '.reader-bar [aria-label="目录"]' },
      { waitFor: '.toc-panel' },
      { click: '.toc-assistant' },
      { waitFor: { expr: "document.querySelector('.assistant-composer textarea')?.value.includes('的要点')" } },
    ],
    checks: [
      { id: 'AS-01', kind: 'count', selector: '.assistant-panel', expect: { min: 1 } },
      { id: 'AS-02', kind: 'count', selector: '.assistant-composer', expect: { min: 1 } },
      { id: 'AS-03', kind: 'noOverflow', selector: '.assistant-panel' },
      composerTypographyCheck('AS-COMPOSER-TYPOGRAPHY'),
      ...sweepChecks('AS'),
    ],
  },
  {
    name: 'settings-local-model-tabs',
    title: '本地与远程服务分开，支持安装与配置 Unsloth Studio',
    viewport: { width: 1280, height: 900 },
    seed: {
      ...locale,
      settings: { global: {
        ...locale.settings.global,
        'ai.providers': {
          cloud: { kind: 'openai', model: 'cloud-model', baseUrl: 'https://example.net/v1' },
          lab: { kind: 'openai', model: 'local-model', baseUrl: 'http://127.0.0.1:1234/v1', noKey: true },
        },
      } },
    },
    steps: [
      ...openSettingsSteps,
      ...settingsSectionSteps('AI 与模型'),
      { waitFor: '.ai-model-tabs' },
      { assert: [{ id: 'AI-TABS-REMOTE', kind: 'custom', code: `(() => {
        const pane = document.querySelector('.ai-model-pane')
        return { ok: pane.textContent.includes('cloud-model') && !pane.textContent.includes('local-model') }
      })()` }] },
      { clickText: { selector: '.ai-model-tabs button', text: '本地模型' } },
      { screenshot: 'local-catalog' },
      { clickText: { selector: '.ai-provider-summary', text: 'lab' } },
      { clickText: { selector: '.ai-make-default', text: '设为默认' } },
      { assert: [{ id: 'AI-TABS-DEFAULT-BEFORE-SAVE', kind: 'custom', code: `(() => {
        const qa = document.querySelector('select[aria-label="助手问答"]').closest('label')
        return { ok: qa.querySelector('.ai-source-effective').textContent.includes('cloud · cloud-model')
          && document.querySelector('.ai-make-default').getAttribute('aria-pressed') === 'true'
          && document.querySelector('.ai-save-status').textContent === '有未保存的更改'
          && !document.querySelector('.ai-model-pane .ai-provider-default') }
      })()` }] },
      { clickText: { selector: '.ai-settings-footer button', text: '保存 AI 设置' } },
      { waitFor: { expr: "document.querySelector('.ai-model-pane .ai-provider-default')?.textContent === '当前默认'" } },
      { waitFor: { expr: "document.querySelector('select[aria-label=\"助手问答\"]')?.closest('label')?.querySelector('.ai-source-effective')?.textContent.includes('lab · local-model')" } },
      { clickText: { selector: '.ai-provider-summary', text: 'lab' } },
      { waitFor: { expr: "Array.from(document.querySelectorAll('.ai-runner-card button')).some(btn => btn.textContent === '安装 Unsloth')" } },
      { clickText: { selector: '.ai-runner-card button', text: '安装 Unsloth' } },
      { waitFor: { expr: "Array.from(document.querySelectorAll('.ai-runner-card button')).some(btn => btn.textContent === '打开 Unsloth Studio')" } },
      { clickText: { selector: '.ai-runner-card button', text: '打开 Unsloth Studio' } },
      { clickText: { selector: '.ai-runner-card button', text: '配置 Unsloth' } },
      { waitFor: '.ai-provider-new[open]' },
    ],
    checks: [{ id: 'AI-TABS-LOCAL', kind: 'custom', code: `(() => {
      const pane = document.querySelector('.ai-model-pane')
      const add = pane.querySelector('.ai-provider-new')
      return {
        ok: !pane.textContent.includes('cloud-model') && pane.textContent.includes('local-model')
          && add.querySelector('select').value === 'unsloth'
          && Array.from(add.querySelectorAll('input')).some(input => input.value === 'http://127.0.0.1:8888/v1')
          && window.__GLOSSA_DEBUG__.dialog.unslothRunning === true,
      }
    })()` }],
  },
  {
    name: 'reader-ai-settings-flow',
    title: '紧凑阅读窗口：打开 AI 设置、查看服务商、保存任务来源并回到助手',
    viewport: { width: 860, height: 900 },
    seed: {
      ...locale,
      books: [LONG_BOOK],
      settings: {
        global: {
          ...locale.settings.global,
          'ai.providers': { e2e: { kind: 'openai', model: 'mock-model', noKey: true } },
        },
      },
    },
    steps: [
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: '.book-card-open' },
      { click: '.book-card-open' },
      { waitFor: '.reader-turn.next' },
      { click: '.reader-bar [aria-label="问助手"]' },
      { waitFor: '.assistant-source-row select' },
      { assert: [
        composerTypographyCheck('AIS-COMPOSER'),
        { id: 'AIS-READER-TITLE', kind: 'noZeroWidth', selector: '.reader-title strong' },
      ] },
      { click: '.assistant-source-row [aria-label="AI 与模型"]' },
      { waitFor: '.settings-section-panel:not([hidden]) .ai-settings-page' },
      { assert: [{ id: 'AIS-HIERARCHY', kind: 'custom', code: `(() => {
        const page = document.querySelector('.settings-section-panel:not([hidden]) .ai-settings-page')
        const first = page.querySelector('section')
        const open = page.querySelectorAll('details[open]')
        const controls = Array.from(first.querySelectorAll('select'), element => getComputedStyle(element))
        const rows = Array.from(page.querySelectorAll('.ai-task-list .ai-task-row'))
        const rowControls = rows.map(row => row.querySelector('select').getBoundingClientRect())
        const models = page.querySelector('.ai-model-settings')
        const save = page.querySelector('.ai-settings-footer button').getBoundingClientRect()
        return {
          ok: first.querySelector('h3').textContent === '任务默认来源' && controls.length === 4
            && controls.every(style => style.fontSize === getComputedStyle(page).fontSize && style.appearance === 'none')
            && rows.length === 3 && rowControls.every(rect => rect.x === rowControls[0].x && rect.width === rowControls[0].width)
            && models.contains(page.querySelector('.ai-model-tabs'))
            && models.getBoundingClientRect().top > first.getBoundingClientRect().bottom
            && open.length === 0 && save.bottom <= innerHeight,
          detail: '默认选项 ' + controls.length + ' 个；展开详情 ' + open.length + ' 个；保存按钮底边 ' + save.bottom,
        }
      })()` }] },
      { screenshot: 'ai-defaults' },
      { clickText: { selector: '.ai-provider-summary', text: 'e2e' } },
      { waitFor: '.ai-provider[open]:not(.ai-provider-new) .ai-field input' },
      { fill: { selector: '.ai-provider[open] input[list], .ai-provider[open] input[placeholder="例如 gpt-4o-mini"]', value: '' } },
      { clickText: { selector: '.ai-settings-footer button', text: '保存 AI 设置' } },
      { waitFor: { expr: "document.querySelector('.ai-settings-footer [role=alert]')?.textContent.includes('请检查服务商 e2e')" } },
      { fill: { selector: '.ai-provider[open] input[list], .ai-provider[open] input[placeholder="例如 gpt-4o-mini"]', value: 'mock-model' } },
      { assert: [{ id: 'AIS-CHANGE-SOURCE', kind: 'custom', code: `(() => {
        const select = document.querySelector('.ai-settings-page select[aria-label="助手问答"]')
        select.value = 'cli:codex'
        select.dispatchEvent(new Event('change', { bubbles: true }))
        return { ok: select.value === 'cli:codex', detail: select.value }
      })()` }] },
      { waitFor: { expr: "document.querySelector('select[aria-label=\"助手问答\"]')?.closest('label')?.querySelector('.ai-source-effective')?.textContent.includes('e2e · mock-model')" } },
      { clickText: { selector: '.ai-settings-footer button', text: '保存 AI 设置' } },
      { waitFor: { expr: "document.querySelector('.ai-settings-footer [role=status]')?.textContent.includes('AI 设置已保存')" } },
      { waitFor: { expr: "document.querySelector('select[aria-label=\"助手问答\"]')?.closest('label')?.querySelector('.ai-source-effective')?.textContent === '当前使用：Codex'" } },
      { clickText: { selector: '.ai-provider-summary', text: 'e2e' } },
      { waitFor: { expr: "!document.querySelector('.ai-provider[open]:not(.ai-provider-new)')" } },
      { screenshot: 'effective-source' },
      { click: '.settings-topbar [aria-label="返回"]' },
      { waitFor: { expr: "document.querySelector('.assistant-source-row select')?.value === 'cli:codex'" } },
    ],
    checks: [
      { id: 'AIS-RETURN', kind: 'count', selector: '.assistant-layer--docked:not([hidden])', expect: { min: 1 } },
      ...sweepChecks('AIS'),
    ],
  },
  {
    name: 'settings-ai-compact',
    title: '窄屏 AI 设置按行堆叠，长模型名完整显示',
    viewport: { width: 420, height: 780 },
    seed: {
      ...locale,
      settings: { global: {
        ...locale.settings.global,
        'ui.theme': 'dark',
        'ai.providers': {
          ollama: { kind: 'openai', model: 'local-model-with-a-long-name-and-a-quantization-tag:latest', baseUrl: 'http://127.0.0.1:11434/v1', noKey: true },
        },
      } },
    },
    steps: [
      ...openSettingsSteps,
      ...settingsSectionSteps('AI 与模型'),
      { waitFor: '.ai-task-row' },
    ],
    checks: [
      { id: 'AI-COMPACT-ROWS', kind: 'custom', code: `(() => {
        const page = document.querySelector('.ai-settings-page')
        const rows = Array.from(page.querySelectorAll('.ai-task-row'))
        const aligned = rows.every(row => {
          const label = row.querySelector('.ai-task-info').getBoundingClientRect()
          const control = row.querySelector('select').getBoundingClientRect()
          return control.top >= label.bottom && Math.abs(control.left - label.left) < 1
            && Math.abs(control.width - label.width) < 1
        })
        const tabs = page.querySelector('.ai-model-tabs')
        const save = page.querySelector('.ai-settings-footer button').getBoundingClientRect()
        return { ok: aligned && tabs.querySelector('[aria-selected="true"]').textContent === '本地模型'
          && page.scrollWidth <= page.clientWidth && save.bottom <= innerHeight }
      })()` },
      { id: 'AI-COMPACT-LONG-SOURCE', kind: 'noOverflow', selector: '.ai-task-settings' },
    ],
  },
  {
    name: 'assistant-android-composer',
    title: 'Android 英文建议、在线模型配置提示及软键盘后的发送区域',
    viewport: { width: 412, height: 900 },
    touch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 17) AppleWebKit/537.36 Mobile Safari/537.36',
    seed: {
      ...locale,
      locale: 'en',
      books: [LONG_BOOK],
      settings: { global: { ...locale.settings.global, 'ui.locale': 'en' } },
    },
    steps: [
      { clickText: { selector: '.app-nav-item', text: 'Library' } },
      { waitFor: '.book-card-open' },
      { click: '.book-card-open' },
      { waitFor: '[aria-label="Ask assistant"]' },
      { click: '[aria-label="Ask assistant"]' },
      { waitFor: '.assistant-source-row select' },
      { assert: [composerTypographyCheck('AS-AND-COMPOSER-TYPOGRAPHY')] },
      { clickText: { selector: '.assistant-suggestion', text: 'What are the core concepts of this book?' } },
      { assert: [{ id: 'AS-AND-03', kind: 'custom', code: `(() => {
        const input = document.querySelector('.assistant-composer textarea')
        return { ok: input.value === 'What are the core concepts of this book?', detail: input.value }
      })()` }] },
      { assert: [{ id: 'AS-AND-VIEWPORT', kind: 'custom', code: `(() => {
        const viewport = window.visualViewport
        Object.defineProperty(viewport, 'height', { configurable: true, value: 520 })
        viewport.dispatchEvent(new Event('resize'))
        const bottom = document.querySelector('.assistant-send').getBoundingClientRect().bottom
        delete viewport.height
        viewport.dispatchEvent(new Event('resize'))
        return { ok: bottom <= 520, detail: 'send button bottom ' + bottom }
      })()` }] },
      { click: '.assistant-send' },
      { waitFor: { expr: "document.querySelector('.assistant-panel')?.textContent.includes('Set up an online provider')" } },
    ],
    checks: [
      { id: 'AS-AND-04', kind: 'custom', code: `(() => {
        const panel = document.querySelector('.assistant-panel')
        const text = panel.textContent
        return { ok: text.includes('Settings → AI & models') && !text.includes('Local models can use'), detail: text }
      })()` },
    ],
  },
  {
    name: 'assistant-android-profile',
    title: 'Android AI 仅列出在线来源，发送前预览，保留应用内只读工具',
    viewport: { width: 412, height: 900 },
    userAgent: 'Mozilla/5.0 (Linux; Android 17) AppleWebKit/537.36 Mobile Safari/537.36',
    seed: {
      ...locale,
      books: [LONG_BOOK],
      aiResponses: [
        { toolCall: { name: 'search_text', arguments: JSON.stringify({ query: '组块' }) } },
        '示例回答来自本机原文检索。',
      ],
      settings: {
        global: {
          ...locale.settings.global,
          'ai.providers': {
            e2e: { kind: 'openai', model: 'mock-online', baseUrl: 'https://glossa-e2e.invalid/v1', noKey: true },
            'ollama-local': { kind: 'openai', model: 'desktop-only', baseUrl: 'http://127.0.0.1:11434/v1', noKey: true },
          },
          'ai.assistant': { providerId: 'ollama-local', sources: { qa: 'provider:e2e', translate: 'cli:codex' } },
        },
      },
    },
    steps: [
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: '.book-card-open' },
      { click: '.book-card-open' },
      { waitFor: '[aria-label="问助手"]' },
      { click: '[aria-label="问助手"]' },
      { waitFor: '.assistant-panel select[aria-label="本轮使用"] option[value="provider:e2e"]' },
      { fill: { selector: '.assistant-composer textarea', value: '原文怎样解释组块？' } },
      { clickText: { selector: '.assistant-send', text: '预览发送' } },
      { waitFor: '.assistant-send-preview' },
      { assert: [{ id: 'AS-AND-01', kind: 'custom', code: `(() => {
        const select = document.querySelector('.assistant-panel select[aria-label="本轮使用"]')
        const offered = Array.from(select.options, (option) => option.value)
        const requests = window.__GLOSSA_DEBUG__.aiRequests.length
        return { ok: select.value === 'provider:e2e' && offered.join('|') === '|provider:e2e' && requests === 0, detail: offered.join('|') + ' / ' + requests }
      })()` }] },
      { clickText: { selector: 'button', text: '确认发送' } },
      { waitFor: { expr: "document.querySelector('.assistant-panel')?.textContent.includes('示例回答来自本机原文检索。')" } },
      { waitFor: { expr: "document.querySelector('.assistant-panel')?.textContent.includes('部分陈述未标注出处。')" } },
      { click: '.assistant-panel button[aria-label="关闭助手"]' },
      { waitFor: { expr: "!document.querySelector('.assistant-panel')" } },
      { click: '[aria-label="问助手"]' },
      { waitFor: { expr: "document.querySelector('.assistant-panel .assistant-tool-warning')?.textContent.includes('部分陈述未标注出处。')" } },
    ],
    checks: [{ id: 'AS-AND-02', kind: 'custom', code: `(() => {
      const [first, second] = window.__GLOSSA_DEBUG__.aiRequests
      const names = (first?.tools || []).map((item) => item.function.name).sort()
      const expected = ['book_chapters', 'get_context', 'library_books', 'lookup_concept', 'read_wiki', 'search_annotations', 'search_text']
      const toolResult = second?.messages?.find((message) => message.role === 'tool')
      return { ok: first?.model === 'mock-online' && names.join() === expected.join() && Boolean(toolResult?.content), detail: names.join() + ' / ' + Boolean(toolResult?.content) }
    })()` }, {
      id: 'AS-AND-CITATION-ASSESSMENT',
      kind: 'text',
      selector: '.assistant-tool-warning',
      expect: { includes: '部分陈述未标注出处。' },
    }],
  },
  {
    name: 'android-library-compact',
    title: 'Android 窄屏顶栏保持两行；书库筛选折叠并显示启用数量',
    viewport: { width: 320, height: 680 },
    userAgent: 'Mozilla/5.0 (Linux; Android 17) AppleWebKit/537.36 Mobile Safari/537.36',
    seed: { ...locale, books: BOOKS },
    steps: [
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: '.library-filter-toggle' },
      { assert: [
        { id: 'LIB-AND-01', kind: 'contained', selector: '.app-header-actions', container: '.app-header-inner' },
        { id: 'LIB-AND-02', kind: 'custom', code: `(() => {
          const brand = document.querySelector('.app-brand').getBoundingClientRect()
          const actions = document.querySelector('.app-header-actions').getBoundingClientRect()
          const panel = document.querySelector('.library-filter-options')
          const book = document.querySelector('.book-card-open')?.getBoundingClientRect()
          return {
            ok: Math.abs((brand.top + brand.bottom) / 2 - (actions.top + actions.bottom) / 2) <= 1 &&
              panel.hidden && book?.top < innerHeight / 2,
            detail: 'first book top ' + book?.top
          }
        })()` },
      ] },
      { click: '.library-filter-toggle' },
      { clickText: { selector: '.library-filter-options .toolbar-chip', text: 'PDF' } },
      { click: '.library-filter-toggle' },
      { waitFor: { selector: '.book-card-open', min: 1 } },
    ],
    checks: [
      { id: 'LIB-AND-03', kind: 'text', selector: '.library-filter-count', expect: { includes: '1' } },
      { id: 'LIB-AND-04', kind: 'count', selector: '.book-card-open', expect: { min: 1, max: 1 } },
      { id: 'LIB-AND-05', kind: 'pageNoOverflow' },
    ],
  },
  {
    name: 'android-home-empty',
    title: 'Android 首页空库聚焦首次导入，布局编辑仍可从菜单进入',
    viewport: { width: 360, height: 720 },
    userAgent: 'Mozilla/5.0 (Linux; Android 17) AppleWebKit/537.36 Mobile Safari/537.36',
    seed: { ...locale, books: [] },
    steps: [
      { waitFor: '.home-shell-android' },
      { assert: [
        { id: 'HOME-AND-01', kind: 'count', selector: '.home-pages .home-empty', expect: { min: 1, max: 1 } },
        { id: 'HOME-AND-02', kind: 'count', selector: '.home-toolbar', expect: { min: 0, max: 0 } },
      ] },
      { click: '.app-header-actions [aria-label="更多操作"]' },
      { clickText: { selector: '.header-menu-item', text: '编辑布局' } },
    ],
    checks: [
      { id: 'HOME-AND-03', kind: 'count', selector: '.home-shell.is-editing .home-edit-toggle', expect: { min: 1 } },
    ],
  },
  {
    name: 'library-edge-data',
    title: '边界数据：80 字书名、无作者、特殊字符不撑破行（D9）',
    viewport: { width: 1280, height: 900 },
    seed: {
      ...locale,
      books: [
        { title: '认知科学视野下的刻意练习与间隔重复方法论及其在长期记忆巩固中的应用研究综述', author: '测试作者', format: 'epub' },
        { title: '无作者之书', author: null, format: 'epub' },
        { title: '<script>alert(1)</script> & "引号" \'单引号\'', author: '作者<br>换行', format: 'epub' },
        { title: 'A'.repeat(120), author: 'B'.repeat(80), format: 'epub' },
      ],
    },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
    ],
    checks: [
      { id: 'LIB-EDGE-01', kind: 'count', selector: '.book-card', expect: { min: 4 } },
      { id: 'LIB-EDGE-02', kind: 'text', selector: '.book-meta h3', expect: { minChars: 2 } },
      { id: 'LIB-EDGE-03', kind: 'noZeroWidth', selector: '.book-meta h3' },
      truncationCheck('LIB-EDGE-04', '.book-meta h3'),
      { id: 'LIB-EDGE-05', kind: 'noOverflow', selector: '.book-card' },
      { id: 'LIB-EDGE-06', kind: 'noZeroWidth', selector: '.book-meta p span:first-child' },
      { id: 'LIB-EDGE-07', kind: 'contained', container: '.book-card', selector: '.book-meta h3' },
      { id: 'LIB-EDGE-08', kind: 'pageNoOverflow' },
      {
        id: 'LIB-EDGE-09',
        kind: 'custom',
        code: `(() => {
          const html = document.querySelector('.book-meta')?.innerHTML || ''
          const injected = /<script|<br\\s*\\/?>|alert\\(1\\)/i.test(html)
          return { ok: !injected, detail: injected ? '特殊字符被当作 HTML 注入' : '特殊字符按纯文本渲染' }
        })()`,
      },
      ...sweepChecks('LIB-EDGE'),
    ],
  },
  {
    name: 'library-edge-list',
    title: '边界数据·列表视图：长书名与长作者不撑破行（D9）',
    viewport: { width: 1280, height: 900 },
    seed: {
      ...locale,
      books: [
        { title: '认知科学视野下的刻意练习与间隔重复方法论及其在长期记忆巩固中的应用研究综述', author: '测试作者', format: 'epub' },
        { title: '无作者之书', author: null, format: 'epub' },
        { title: 'A'.repeat(120), author: 'B'.repeat(80), format: 'epub' },
      ],
    },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 3 } },
      { click: '[aria-label="列表视图"]' },
      { waitFor: { selector: '.book-row', min: 3 } },
    ],
    checks: [
      { id: 'LIB-EDGL-01', kind: 'noOverflow', selector: '.book-row' },
      truncationCheck('LIB-EDGL-02', '.book-row-title'),
      { id: 'LIB-EDGL-03', kind: 'contained', container: '.book-row', selector: '.book-row-title' },
      { id: 'LIB-EDGL-04', kind: 'pageNoOverflow' },
      ...sweepChecks('LIB-EDGL'),
    ],
  },
  {
    name: 'library-narrow',
    title: '书库 390 宽：工具条按钮不越界、可点（D10）',
    viewport: { width: 390, height: 844 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
    ],
    checks: [
      { id: 'LIB-NW-01', kind: 'noOverflow', selector: '.library-toolbar' },
      {
        id: 'LIB-NW-02',
        kind: 'custom',
        code: `(() => {
          const els = Array.from(document.querySelectorAll('.toolbar-chip'))
          if (els.length === 0) return { ok: false, detail: '没有工具条按钮' }
          // scrollIntoView 会挪动滚动容器；断言截图在检查之后拍，不还原就会把滚动后的状态当成排版缺陷。
          const scrollers = new Set()
          for (const el of els) {
            let node = el.parentElement
            while (node) {
              if (node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1) scrollers.add(node)
              node = node.parentElement
            }
          }
          const saved = [[null, window.scrollX, window.scrollY]]
          for (const node of scrollers) saved.push([node, node.scrollLeft, node.scrollTop])
          const bad = []
          for (const el of els) {
            el.scrollIntoView({ block: 'nearest', inline: 'center' })
            const r = el.getBoundingClientRect()
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
            if (!hit || (hit !== el && !el.contains(hit))) bad.push((el.innerText || '').trim().slice(0, 10))
          }
          for (const [node, left, top] of saved) {
            if (!node) window.scrollTo(left, top)
            else { node.scrollLeft = left; node.scrollTop = top }
          }
          return { ok: bad.length === 0, detail: bad.length ? '滚动后仍不可点 ' + bad.length + ' 个：' + bad.join('；') : els.length + ' 个按钮滚动后均可点' }
        })()`,
      },
      {
        id: 'LIB-NW-03',
        kind: 'noOverflow',
        selector: '.book-card',
      },
      {
        // 排版偏好：长筛选条不应单行横滑（首屏看不全），记为警告而非硬失败。
        id: 'LIB-NW-04',
        kind: 'custom',
        soft: true,
        code: `(() => {
          const groups = Array.from(document.querySelectorAll('.toolbar-group'))
          const sliding = groups.filter((g) => g.scrollWidth > g.clientWidth + 1)
          if (sliding.length === 0) return { ok: true, detail: '筛选条无横滑' }
          const hidden = sliding.map((g) => {
            const chips = Array.from(g.querySelectorAll('.toolbar-chip'))
            const off = chips.filter((c) => c.getBoundingClientRect().right > window.innerWidth + 2)
            return off.map((c) => (c.innerText || '').trim()).join('/')
          }).filter(Boolean).join('；')
          return { ok: false, detail: '筛选条单行横滑 ' + sliding.length + ' 组，首屏不可见：' + hidden }
        })()`,
      },
      ...sweepChecks('LIB-NW'),
    ],
  },
  {
    // 方向设置是 builtin.text-flow 插件的可选项：面板上有入口不代表正文真的换轴，
    // 以前只验过面板能开，这次量注入到书内文档的 writing-mode / direction。
    name: 'reader-text-flow-vertical',
    title: '文字排版：切到竖排后正文真的写成竖排',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar' },
      { sleep: 600 },
      { click: '[aria-label="阅读设置"]' },
      { waitFor: '.reading-settings-panel' },
      { sleep: 300 },
      {
        assert: [
          {
            id: 'FLOW-STEP-01',
            kind: 'custom',
            code: `(() => {
              const group = document.querySelector('[aria-label="书写方向"]')
              const chips = group ? Array.from(group.querySelectorAll('.reading-settings-chip')).map((el) => (el.innerText || '').trim()) : []
              window.__flowChips = chips
              return { ok: chips.length >= 2 && chips.some((text) => text.includes('竖排')), detail: '方向选项：' + chips.join(' / ') }
            })()`,
          },
        ],
      },
      { clickText: { selector: '.reading-settings-chip', text: '竖排（右起）' } },
      { sleep: 1200 },
      {
        assert: [
          {
            id: 'FLOW-STEP-02',
            kind: 'custom',
            code: `(() => {
              const group = document.querySelector('[aria-label="书写方向"]')
              const pressed = group ? Array.from(group.querySelectorAll('.reading-settings-chip')).filter((el) => el.getAttribute('aria-pressed') === 'true').map((el) => (el.innerText || '').trim()) : []
              const note = (group?.parentElement.querySelector('.reading-settings-note')?.innerText || '').trim()
              return { ok: pressed.length === 1 && pressed[0].includes('竖排') && note.includes('竖排为右起排版'), detail: '选中：' + pressed.join('/') + '；提示：' + note.slice(0, 24) }
            })()`,
          },
        ],
      },
      { screenshot: 'vertical' },
    ],
    checks: [
      { id: 'FLOW-01', kind: 'count', selector: '.reading-settings-chip', expect: { min: 2 } },
      {
        id: 'FLOW-02',
        kind: 'custom',
        code: `(() => {
          const chips = window.__flowChips || []
          return { ok: chips.some((text) => text.includes('竖排')), detail: '方向选项 ' + chips.length + ' 个：' + chips.join(' / ') }
        })()`,
      },
      { id: 'FLOW-03', kind: 'domStyle', tag: 'foliate-view', expect: { includes: 'writing-mode: vertical-rl !important' } },
      { id: 'FLOW-04', kind: 'domText', tag: 'foliate-view', expect: { minChars: 100 } },
      { id: 'FLOW-05', kind: 'noOverflow', selector: '.reading-settings-panel' },
      { id: 'FLOW-06', kind: 'clickable', selector: '.reading-settings-close' },
      {
        // 方向选项曾各自占满一行（容器缺列数），四个选项把面板撑到近一屏高。
        id: 'FLOW-07',
        kind: 'custom',
        code: `(() => {
          const group = document.querySelector('[aria-label="书写方向"]')
          const chips = group ? Array.from(group.querySelectorAll('.reading-settings-chip')) : []
          const rows = new Set(chips.map((el) => Math.round(el.getBoundingClientRect().top)))
          const height = group ? Math.round(group.getBoundingClientRect().height) : 0
          return { ok: chips.length >= 2 && rows.size <= Math.ceil(chips.length / 2) + 1, detail: chips.length + ' 个选项占 ' + rows.size + ' 行、高 ' + height + 'px' }
        })()`,
      },
    ],
  },
  {
    // 右起横排是另一条 CSS 分支：writing-mode 回横排 + direction: rtl。
    name: 'reader-text-flow-rtl',
    title: '文字排版：切到右起横排后正文写成 rtl',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: BOOKS },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 4 } },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar' },
      { sleep: 600 },
      { click: '[aria-label="阅读设置"]' },
      { waitFor: '.reading-settings-panel' },
      { sleep: 300 },
      { clickText: { selector: '.reading-settings-chip', text: '横排（右起）' } },
      { sleep: 1200 },
      {
        assert: [
          {
            id: 'RTL-STEP-01',
            kind: 'custom',
            code: `(() => {
              const group = document.querySelector('[aria-label="书写方向"]')
              const pressed = group ? Array.from(group.querySelectorAll('.reading-settings-chip')).filter((el) => el.getAttribute('aria-pressed') === 'true').map((el) => (el.innerText || '').trim()) : []
              return { ok: pressed.length === 1 && pressed[0].includes('右起') && pressed[0].includes('横排'), detail: '选中：' + pressed.join('/') }
            })()`,
          },
        ],
      },
      { screenshot: 'rtl' },
    ],
    checks: [
      { id: 'RTL-01', kind: 'domStyle', tag: 'foliate-view', expect: { includes: 'direction: rtl !important', notIncludes: 'writing-mode: vertical-rl' } },
      { id: 'RTL-02', kind: 'domText', tag: 'foliate-view', expect: { minChars: 100 } },
      { id: 'RTL-03', kind: 'noOverflow', selector: '.reading-settings-panel' },
    ],
  },
  {
    // PDF 固定版式走另一条渲染链（pdf.js），此前没有任何场景打开过 PDF 书。
    name: 'reader-pdf-spread',
    title: 'PDF：单页/双页切换生效且不报错',
    viewport: { width: 1280, height: 900 },
    seed: { ...locale, books: [{ title: 'PDF 测试册', author: null, format: 'pdf' }] },
    steps: [
      { waitFor: '.app-nav-item' },
      { clickText: { selector: '.app-nav-item', text: '书库' } },
      { waitFor: { selector: '.book-card', min: 1 } },
      { click: '.book-card-open' },
      { waitFor: '.reader-bar', timeout: 8000 },
      { waitFor: '.pdf-toolbar', timeout: 8000 },
      { sleep: 800 },
      { screenshot: 'pdf-open' },
      {
        assert: [
          {
            id: 'PDF-STEP-01',
            kind: 'custom',
            code: `(() => {
              const buttons = Array.from(document.querySelectorAll('.pdf-toolbar-button'))
              const labels = buttons.map((el) => el.getAttribute('aria-label') || '').filter(Boolean)
              window.__pdfButtons = labels
              return { ok: labels.includes('双页显示') && labels.includes('单页显示'), detail: '工具条按钮：' + labels.join(' / ') }
            })()`,
          },
        ],
      },
      { click: '[aria-label="双页显示"]' },
      { sleep: 1200 },
      {
        assert: [
          {
            id: 'PDF-STEP-02',
            kind: 'custom',
            code: `(() => {
              const button = document.querySelector('[aria-label="双页显示"]')
              const toast = (document.querySelector('.reader-toast')?.innerText || '').trim()
              return { ok: button?.getAttribute('aria-pressed') === 'true' && !toast.includes('失败'), detail: '双页按钮 pressed=' + button?.getAttribute('aria-pressed') + '；提示：' + (toast || '无') }
            })()`,
          },
        ],
      },
      { screenshot: 'pdf-double' },
      { click: '[aria-label="下一页"]' },
      { sleep: 1200 },
      {
        assert: [
          {
            id: 'PDF-STEP-03',
            kind: 'custom',
            code: `(() => {
              const input = document.querySelector('.pdf-toolbar input')
              const page = input ? String(input.value) : ''
              return { ok: page !== '' && page !== '1', detail: '翻页后页码：' + (page || '未读到') }
            })()`,
          },
        ],
      },
      { screenshot: 'pdf-double-next' },
    ],
    checks: [
      { id: 'PDF-01', kind: 'count', selector: '.pdf-toolbar', expect: { min: 1 } },
      { id: 'PDF-02', kind: 'count', selector: '.pdf-toolbar-button', expect: { min: 3 } },
      { id: 'PDF-03', kind: 'clickable', selector: '[aria-label="单页显示"]' },
      { id: 'PDF-04', kind: 'clickable', selector: '[aria-label="双页显示"]' },
      { id: 'PDF-05', kind: 'custom', code: `(() => { const toast = (document.querySelector('.reader-toast')?.innerText || '').trim(); return { ok: !toast.includes('失败'), detail: toast || '无错误提示' } })()` },
      { id: 'PDF-06', kind: 'noOverflow', selector: '.pdf-toolbar' },
      {
        // 双页在固定版式里由 renderer.spread 决定（UI 的 double → auto），
        // 页数不一定生成两个 iframe，所以量 renderer 状态比数节点可靠。
        id: 'PDF-07',
        kind: 'custom',
        code: `(() => {
          const view = document.querySelector('foliate-view')
          const renderer = view && view.renderer
          const spread = renderer && (renderer.spread || renderer.getAttribute('spread'))
          return { ok: spread === 'auto' || spread === 'double', detail: 'renderer.spread=' + spread }
        })()`,
      },
    ],
  },
  {
    name: 'knowledge-chapter-practice',
    title: '章节知识页依次进入回忆、概念卡和自测',
    viewport: { width: 1280, height: 900 },
    seed: {
      ...knowledgePracticeSeed([CHAPTER_WIKI], [CHAPTER_QUIZ]),
      chapterRecords: [{
        id: 'seed-1-record-ch1',
        bookId: 'seed-1',
        chapterId: 'seed-1-ch1',
        recordVersion: 1,
        status: 'complete',
        keyPoints: [{ id: 'recall', text: CHAPTER_POINT, cfi: CHAPTER_SOURCE }],
        entities: ['seed-1:wm', 'seed-1:wm', 'seed-1:sr'].map((entityId) => ({
          entityId, role: 'core', weight: 1,
        })),
      }],
    },
    steps: [
      ...openKnowledgeWikiSteps,
      ...openWikiPageSteps(CHAPTER_WIKI.title, chapterPractice),
      {
        stage: '章节知识页',
        assert: [
          {
            id: 'CP-01',
            kind: 'custom',
            code: `(() => {
              const entries = [...document.querySelectorAll(${JSON.stringify(chapterEntry)})]
              const labels = entries.map((button) => button.innerText.trim())
              return {
                ok: labels.join(' / ') === '先用一句话回忆 / 看本章概念 / 自测本章'
                  && entries.every((button) => button.checkVisibility() && !button.disabled),
                detail: labels.join(' / '),
              }
            })()`,
          },
          { id: 'CP-02', kind: 'count', selector: `${chapterPractice} [hidden]`, expect: { min: 2, max: 2 } },
        ],
      },
      ...featureHintSteps('N10', chapterEntry, '先用一句话回忆', '打开回忆区，用自己的话写下本章要点。'),
      { clickText: { selector: chapterEntry, text: '先用一句话回忆' } },
      { waitFor: `${recallInput}:focus` },
      {
        stage: '主动回忆',
        assert: [{ id: 'CP-03', kind: 'clickable', selector: `${recallInput}:focus` }],
      },
      ...featureHintSteps('N11', recallInput, undefined, '写一句本章要点，方便接着核对概念。'),
      ...featureHintSteps('N12', chapterEntry, '看本章概念', '展开本章有概念卡的内容，核对定义和出处。'),
      { clickText: { selector: chapterEntry, text: '看本章概念' } },
      { waitFor: `${chapterPractice} .knowledge-concept` },
      {
        stage: '核对概念',
        assert: [
          { id: 'CP-04', kind: 'count', selector: `${chapterPractice} .knowledge-concept`, expect: { min: 1, max: 1 } },
          { id: 'CP-05', kind: 'text', selector: `${chapterPractice} .knowledge-concept-head strong`, expect: { includes: '工作记忆' } },
        ],
      },
      ...featureHintSteps('N13', chapterEntry, '自测本章', '用本章原文或标注出题，检验你的理解。'),
      {
        stage: '主动自测前',
        assert: [
          mockAiCheck('CP-06', 0),
          { id: 'CP-07', kind: 'count', selector: '.quiz-panel', expect: { min: 0, max: 0 } },
        ],
      },
      { clickText: { selector: chapterEntry, text: '自测本章' } },
      { waitFor: '.quiz-panel .quiz-stem' },
      {
        stage: '先完成或跳过总结',
        assert: [
          { id: 'CP-08', kind: 'count', selector: '.knowledge-panel', expect: { min: 0, max: 0 } },
          { id: 'CP-09', kind: 'text', selector: '.quiz-panel .quiz-kicker', expect: { includes: '章末关卡' } },
          { id: 'CP-10', kind: 'text', selector: '.quiz-panel .quiz-stem', expect: { includes: CHAPTER_QUIZ.questions[0].stem } },
          { id: 'CP-11', kind: 'count', selector: '.quiz-progress .quiz-dot:disabled', expect: { min: 2, max: 2 } },
          { id: 'CP-12', kind: 'count', selector: '.quiz-options, .quiz-explanation', expect: { min: 0, max: 0 } },
          mockAiCheck('CP-13', 1, CHAPTER_POINT),
        ],
      },
      { clickText: { selector: '.quiz-nav button', text: '跳过总结' } },
      { waitFor: '.quiz-options [role="radio"]' },
      { clickText: { selector: '.quiz-options [role="radio"]', text: FIRST_ANSWER } },
      {
        stage: '已选择待提交',
        assert: [
          { id: 'CP-14', kind: 'text', selector: '.quiz-options [aria-checked="true"]', expect: { includes: FIRST_ANSWER } },
          { id: 'CP-15', kind: 'count', selector: '.quiz-explanation', expect: { min: 0, max: 0 } },
        ],
      },
      { clickText: { selector: '.quiz-options .quiz-primary', text: '提交答案' } },
      { waitFor: '.quiz-explanation' },
    ],
    checks: [
      { id: 'CP-16', kind: 'text', selector: '.quiz-explanation', expect: { includes: QUIZ_RATIONALE } },
      { id: 'CP-17', kind: 'text', selector: '.quiz-option.is-correct', expect: { includes: FIRST_ANSWER } },
    ],
  },
  {
    name: 'knowledge-chapter-practice-fallback',
    title: '无编译记录且缺材料时回原文或前往编译',
    viewport: { width: 1280, height: 900 },
    seed: {
      ...knowledgePracticeSeed([{ ...CHAPTER_WIKI, sourceCfis: [] }], []),
      noChunkAnchors: ['seed-1-ch1'],
    },
    steps: [
      ...openKnowledgeWikiSteps,
      ...openWikiPageSteps(CHAPTER_WIKI.title, `${chapterEntry}:not(:disabled)`),
      { clickText: { selector: chapterEntry, text: '自测本章' } },
      { waitFor: `${chapterPractice} > [role="status"]` },
      {
        stage: '本章无材料',
        assert: [
          { id: 'CF-01', kind: 'text', selector: `${chapterPractice} > [role="status"]`, expect: { includes: '本章缺少带出处的练习材料。' } },
          { id: 'CF-02', kind: 'count', selector: '.quiz-panel', expect: { min: 0, max: 0 } },
          mockAiCheck('CF-03', 0),
        ],
      },
      ...featureHintSteps('N14', chapterEntry, '回本章原文', '回到本章原文，可以划出要练的内容。'),
      ...featureHintSteps('N15', chapterEntry, '前往编译', '前往编译设置，可以预览要整理的章节。'),
      { clickText: { selector: chapterEntry, text: '前往编译' } },
      { waitFor: '.knowledge-overview .knowledge-card:focus' },
      {
        stage: '进入编译设置',
        assert: [
          { id: 'CF-04', kind: 'text', selector: '.knowledge-overview .knowledge-card:focus h3', expect: { includes: '编译' } },
          mockAiCheck('CF-05', 0),
        ],
      },
      { click: '#knowledge-tab-wiki' },
      { clickText: { selector: chapterEntry, text: '自测本章' } },
      { waitFor: `${chapterPractice} > [role="status"]` },
      { clickText: { selector: chapterEntry, text: '回本章原文' } },
      { waitFor: { expr: '!document.querySelector(".knowledge-panel") && document.querySelector(".reader-bar")', label: '返回阅读器' } },
    ],
    checks: [
      { id: 'CF-06', kind: 'count', selector: '.knowledge-panel, .quiz-panel', expect: { min: 0, max: 0 } },
      mockAiCheck('CF-07', 0),
    ],
  },
  {
    name: 'knowledge-chapter-practice-uncompiled',
    title: '旧章节页没有编译记录时用可定位的原文出题',
    viewport: { width: 1280, height: 900 },
    seed: knowledgePracticeSeed([CHAPTER_WIKI], [CHAPTER_QUIZ]),
    steps: [
      ...openKnowledgeWikiSteps,
      ...openWikiPageSteps(CHAPTER_WIKI.title, chapterPractice),
      { clickText: { selector: chapterEntry, text: '看本章概念' } },
      { waitFor: `${chapterPractice} .knowledge-note` },
      {
        stage: '旧页无概念记录',
        assert: [
          { id: 'CU-01', kind: 'text', selector: `${chapterPractice} .knowledge-note`, expect: { includes: '本章还没有可查看的概念卡。' } },
        ],
      },
      { clickText: { selector: chapterEntry, text: '自测本章' } },
      { waitFor: '.quiz-panel .quiz-stem' },
    ],
    checks: [
      { id: 'CU-02', kind: 'text', selector: '.quiz-panel .quiz-stem', expect: { includes: CHAPTER_QUIZ.questions[0].stem } },
      mockAiCheck('CU-03', 1, CHAPTER_EXCERPT),
    ],
  },
  {
    name: 'knowledge-concept-aid',
    title: '概念详情先展示定义和出处，主动请求解释与类比，失败可重试',
    viewport: { width: 1280, height: 900 },
    seed: knowledgePracticeSeed([CONCEPT_WIKI], [
      { text: EXPLANATION },
      { text: ANALOGY },
      { text: ANALOGY, boundary: ANALOGY_BOUNDARY },
    ]),
    steps: [
      ...openKnowledgeWikiSteps,
      ...openWikiPageSteps(CONCEPT_WIKI.title, originalQuote),
      {
        stage: '请求前的概念详情',
        assert: [
          { id: 'CA-01', kind: 'text', selector: originalDefinition, expect: { includes: ORIGINAL_DEFINITION } },
          { id: 'CA-02', kind: 'text', selector: conceptOrigin, expect: { includes: '跳回原文' } },
          { id: 'CA-03', kind: 'text', selector: originalQuote, expect: { includes: '原文摘录：' + CHAPTER_EXCERPT } },
          { id: 'CA-04', kind: 'count', selector: `${conceptDetail} [role="status"]`, expect: { min: 0, max: 0 } },
        ],
      },
      ...featureHintSteps('N16', conceptAidButton, '一句话解释', '用一句通俗的话重述定义，帮你理解概念。'),
      ...featureHintSteps('N17', conceptAidButton, '看个类比', '用日常例子说明概念，并指出类比的边界。'),
      { stage: '主动请求前', assert: [mockAiCheck('CA-05', 0)] },
      { clickText: { selector: conceptAidButton, text: '一句话解释' } },
      { waitFor: `${conceptDetail} div[role="status"] .knowledge-concept-def` },
      {
        stage: '模拟解释',
        assert: [
          { id: 'CA-06', kind: 'text', selector: `${conceptDetail} div[role="status"] .knowledge-concept-def`, expect: { includes: EXPLANATION } },
          { id: 'CA-07', kind: 'text', selector: `${conceptDetail} div[role="status"] .knowledge-note`, expect: { includes: 'AI 根据概念卡和可用出处生成' } },
          mockAiCheck('CA-08', 1, ORIGINAL_DEFINITION),
        ],
      },
      { clickText: { selector: conceptAidButton, text: '看个类比' } },
      { waitFor: `${conceptDetail} [role="alert"]` },
      {
        stage: '模拟类比缺少适用边界',
        assert: [
          { id: 'CA-09', kind: 'text', selector: `${conceptDetail} [role="alert"]`, expect: { includes: '未能生成可用的解释，请重试。' } },
          { id: 'CA-10', kind: 'text', selector: originalDefinition, expect: { includes: ORIGINAL_DEFINITION } },
          { id: 'CA-11', kind: 'text', selector: conceptOrigin, expect: { includes: '跳回原文' } },
          { id: 'CA-12', kind: 'count', selector: `${conceptDetail} div[role="status"] .knowledge-concept-def`, expect: { min: 1, max: 1 } },
          mockAiCheck('CA-13', 2),
        ],
      },
      { clickText: { selector: conceptAidButton, text: '看个类比' } },
      { waitFor: { selector: `${conceptDetail} div[role="status"] .knowledge-concept-def`, min: 2 } },
    ],
    checks: [
      { id: 'CA-14', kind: 'count', selector: `${conceptDetail} [role="alert"]`, expect: { min: 0, max: 0 } },
      { id: 'CA-15', kind: 'text', selector: `${conceptDetail} div[role="status"]:last-child .knowledge-concept-def`, expect: { includes: ANALOGY } },
      { id: 'CA-16', kind: 'text', selector: `${conceptDetail} div[role="status"]:last-child > .knowledge-note:first-child`, expect: { includes: 'AI 根据概念卡和可用出处生成' } },
      { id: 'CA-17', kind: 'text', selector: `${conceptDetail} div[role="status"]:last-child > .knowledge-note:last-child`, expect: { includes: '适用边界：' + ANALOGY_BOUNDARY } },
      mockAiCheck('CA-18', 3, 'cfi://seed-1/ch1'),
    ],
  },
]

(() => {
  const decode = (value) => {
    const raw = atob(value)
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i)
    return bytes
  }

  const FIXTURES = window.__GLOSSA_FIXTURES__ || {}
  const FILES = {
    'epub-1': decode(FIXTURES.epub || ''),
    'txt-1': decode(FIXTURES.txt || ''),
    'pdf-1': decode(FIXTURES.pdf || ''),
    'pdf-scan': decode(FIXTURES.scan || ''),
  }

  // 模拟文件系统：导入/封面选择返回的路径 → 字节
  const mockFiles = {
    '/mock/import.txt': FILES['txt-1'],
    '/mock/import-gbk.txt': decode(FIXTURES.gbk || ''),
    '/mock/import.epub': FILES['epub-1'],
    // 文档导入只把路径交给 import_document，不在前端读字节；给个占位即可。
    '/mock/import.docx': new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
    '/mock/cover.png': decode(FIXTURES.cover || ''),
  }
  const MIME_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }
  const toBase64 = (bytes) => {
    let raw = ''
    for (let i = 0; i < bytes.length; i += 1) raw += String.fromCharCode(bytes[i])
    return btoa(raw)
  }
  const extOf = (path) => (/\.([a-z0-9]+)$/i.exec(path || '')?.[1] || '').toLowerCase()

  const STORAGE = 'glossa.e2e.v1'
  const persisted = (() => {
    try {
      return JSON.parse(localStorage.getItem(STORAGE)) || {}
    } catch {
      return {}
    }
  })()
  const state = {
    progress: persisted.progress || {},
    bookmarks: persisted.bookmarks || [],
    savedPassages: persisted.savedPassages || [],
    shelfFlags: persisted.shelfFlags || {},
    trashed: persisted.trashed || {},
    annotations: persisted.annotations || [],
    settings: persisted.settings || {},
    dictionaries: persisted.dictionaries || [
      {
        id: 'builtin.wordnet',
        name: 'WordNet 3.0',
        source: 'Princeton WordNet 3.0（WordNet License）',
        lang: 'en',
        entryCount: 147806,
        priority: 0,
        builtin: true,
        path: 'wordnet.sqlite3',
        createdAt: Date.now(),
      },
      {
        id: 'builtin.cedict',
        name: 'CC-CEDICT',
        source: 'CC-CEDICT（CC BY-SA 4.0）',
        lang: 'zh',
        entryCount: 198579,
        priority: 1,
        builtin: true,
        path: 'cedict.sqlite3',
        createdAt: Date.now(),
      },
    ],
    lookupHistory: persisted.lookupHistory || [],
    backups: persisted.backups || {},
    covers: persisted.covers || {},
    projects: persisted.projects || [],
  }
  const files = {}
  const dialog = { savePath: null, openPath: null }
  const MOCK_ENTRIES = {
    hello: 'int. 你好；喂\nn. 表示问候的招呼语',
    world: 'n. 世界；地球；世人',
    study: 'n. 学习；研究；书房\nv. 学习；研究',
    go: 'v. 去；走；进行\nn. 尝试',
    book: 'n. 书；书籍\nv. 预订',
    学习: '拼音：xue2 xi2\n释义：to learn; to study',
    世界: '拼音：shi4 jie4\n释义：world',
    读书: '拼音：du2 shu1\n释义：to read a book；to study',
    月光: '拼音：yue4 guang1\n释义：moonlight；月亮的光',
    夜晚: '拼音：ye4 wan3\n释义：night；夜里',
    记忆: '拼音：ji4 yi4\n释义：memory；对过去事物的印象',
    风: '拼音：feng1\n释义：wind；空气的流动',
    书: '拼音：shu1\n释义：book；装订成册的文字读物',
    讲: '拼音：jiang3\n释义：to speak；说，讲述',
    照得: '拼音：zhao4 de5\n释义：shines on；照射到',
    星河: '拼音：xing1 he2\n释义：galaxy；银河，星群',
    glossa: 'n. Glossa；本应用的名称',
    page: 'n. 页；页面\nv. 翻页',
  }
  const MOCK_LANG = { 学习: 'zh', 世界: 'zh', 读书: 'zh', 月光: 'zh', 夜晚: 'zh', 记忆: 'zh', 风: 'zh', 书: 'zh', 讲: 'zh', 照得: 'zh', 星河: 'zh' }
  const save = () => {
    try {
      localStorage.setItem(STORAGE, JSON.stringify(state))
    } catch {
      /* ignore quota */
    }
  }

  const now = Date.now()
  let books = [
    {
      id: 'epub-1',
      title: '测试之书',
      author: '测试作者',
      language: 'zh-CN',
      format: 'epub',
      hasCover: false,
      createdAt: now,
      lastOpenedAt: null,
      fraction: 0,
      cfi: null,
    },
    {
      id: 'txt-1',
      title: '星图笔记',
      author: '测试作者',
      language: 'zh-CN',
      format: 'txt',
      hasCover: false,
      createdAt: now,
      lastOpenedAt: null,
      fraction: 0,
      cfi: null,
    },
    {
      id: 'pdf-1',
      title: 'PDF 测试册',
      author: null,
      language: 'zh-CN',
      format: 'pdf',
      hasCover: false,
      createdAt: now,
      lastOpenedAt: null,
      fraction: 0,
      cfi: null,
    },
    {
      id: 'pdf-scan',
      title: '扫描件样例',
      author: null,
      language: 'zh-CN',
      format: 'pdf',
      hasCover: false,
      createdAt: now,
      lastOpenedAt: null,
      fraction: 0,
      cfi: null,
    },
  ]

  // 夹具注入口：harness 在页面脚本之前写 window.__GLOSSA_SEED__，用于空书库、指定项目等场景。
  const SEED = window.__GLOSSA_SEED__ || {}
  const aiRequests = []
  if (Array.isArray(SEED.aiResponses)) {
    const localFetch = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const url = new URL(input.url ?? input, window.location.href)
      if (url.origin === window.location.origin) return localFetch(input, init)
      if (url.href !== 'https://glossa-e2e.invalid/v1/chat/completions') {
        throw new Error(`mock 拒绝外部请求：${url.origin}`)
      }
      const index = aiRequests.length
      aiRequests.push(JSON.parse(init.body))
      if (index >= SEED.aiResponses.length) throw new Error('mock 缺少模型响应夹具')
      const fixture = SEED.aiResponses[index]
      const toolCall = fixture?.toolCall
      const content = typeof fixture === 'string' ? fixture : JSON.stringify(fixture)
      const split = Math.ceil(content.length / 2)
      const deltas = toolCall
        ? [{ tool_calls: [{ index: 0, id: `mock-tool-${index}`, type: 'function', function: toolCall }] }]
        : [content.slice(0, split), content.slice(split)].map((part) => ({ content: part }))
      const frames = deltas.map((delta) =>
        `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`,
      )
      return new Response(`${frames.join('')}data: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      })
    }
  }
  if (Array.isArray(SEED.books)) {
    const base = {
      language: 'zh-CN',
      format: 'epub',
      hasCover: false,
      createdAt: now,
      lastOpenedAt: null,
      fraction: 0,
      cfi: null,
    }
    books = SEED.books.map((book, index) => {
      const row = { ...base, id: `seed-${index + 1}`, author: null, ...book }
      // 种子书必须把真实字节挂到自己的 id 下：否则 get_book_file 抛「找不到书籍文件」，
      // 阅读器永远只渲染失败页，RD-* 断言就变成假绿（只验到工具条，没验到正文）。
      const fixtureKey = book.fixture ?? (row.format === 'pdf' ? 'pdf' : row.format === 'txt' ? 'txt' : 'epub')
      const bytes = book.bytes || FIXTURES[fixtureKey]
      if (bytes) FILES[row.id] = typeof bytes === 'string' ? decode(bytes) : bytes
      return row
    })
  }

  const withProgress = (inTrash = false) =>
    books.filter((book) => Boolean(state.trashed[book.id]) === inTrash).map((book) => {
      const progress = state.progress[book.id]
      return {
        ...book,
        ...(progress ? { fraction: progress.fraction ?? 0, cfi: progress.cfi ?? null } : {}),
        ...state.shelfFlags[book.id],
      }
    })

  const emptyMastery = () => ({ untested: 0, weak: 0, learning: 0, solid: 0, mastered: 0 })

  const projectBookRow = (entry, index) => {
    const book = books.find((item) => item.id === entry.bookId) || {}
    return {
      bookId: entry.bookId,
      title: book.title || entry.bookId,
      author: book.author ?? null,
      format: book.format || 'epub',
      role: entry.role === 'reference' ? 'reference' : 'core',
      position: index,
      fraction: book.fraction ?? 0,
      chapterCount: 0,
      readChapters: 0,
      conceptCount: 0,
      solidPlus: 0,
      due: 0,
      pendingChecks: 0,
      nextChapterId: null,
      nextChapterLabel: null,
    }
  }

  const buildProject = (input) => {
    const stamp = Date.now()
    const entries = (input.books || []).map((entry) =>
      typeof entry === 'string' ? { bookId: entry, role: 'core' } : entry,
    )
    const rows = entries.map(projectBookRow)
    return {
      id: input.id || `project-${stamp.toString(36)}`,
      title: input.title || '',
      goal: input.goal || '',
      kind: rows.length > 1 ? 'multi' : 'single',
      status: input.status || 'active',
      domainId: input.domainId ?? null,
      domainName: null,
      createdAt: input.createdAt ?? stamp,
      updatedAt: stamp,
      bookCount: rows.length,
      chapterCount: 0,
      readChapters: 0,
      conceptCount: 0,
      solidPlus: 0,
      due: 0,
      pendingChecks: 0,
      mastery: emptyMastery(),
      books: rows,
    }
  }

  if (Array.isArray(SEED.projects)) {
    state.projects = SEED.projects.map((project) => buildProject(project))
  }

  if (SEED.settings && typeof SEED.settings === 'object') {
    for (const [scope, bucket] of Object.entries(SEED.settings)) {
      state.settings[scope] = { ...(state.settings[scope] || {}), ...bucket }
    }
  }

  // 书签夹具有时比「打开面板后现场添加」稳定：定位未就绪时添加按钮是禁用的。
  if (Array.isArray(SEED.bookmarks)) {
    state.bookmarks = SEED.bookmarks.map((item, index) => ({
      id: item.id || `bm-seed-${index + 1}`,
      bookId: item.bookId || 'seed-1',
      cfi: item.cfi || null,
      fraction: item.fraction ?? 0.2,
      chapter: item.chapter ?? null,
      label: item.label || '',
      createdAt: item.createdAt ?? now,
    }))
  }

  let annotationSeq = 0
  const nextId = (prefix) =>
    `${prefix}-${Date.now().toString(36)}-${(annotationSeq += 1).toString(36)}`

  // ---------- 知识 / 学习 / 助手 / 运行时：内存数据面 ----------
  // 说明：这些数据不写 localStorage，刷新页面后由夹具重新生成；书库、标注等
  // 早期状态仍走 state + save()。目的是让每个真实命令都有可解释的返回，
  // 而不是用兜底空值把界面蒙过去。
  const CHAPTER_TITLES = ['第一章 记忆的入口', '第二章 组块与负荷', '第三章 迁移与练习']
  const chapterTextOf = (book, index) => {
    const label = CHAPTER_TITLES[index] || `第 ${index + 1} 章`
    return [
      label,
      '',
      `这是《${book.title}》的示例正文。记忆不是一次写入，而是反复提取与重建的过程。`,
      '',
      '工作记忆容量有限，组块能降低认知负荷；间隔重复把复习推到快要忘记的时候。',
      '',
      '迁移要求练习跨越情境，把概念从原文里抽出来。',
    ].join('\n')
  }

  const ENTITY_TEMPLATES = [
    {
      key: 'wm',
      name: '工作记忆',
      type: 'concept',
      aliases: ['working memory'],
      definition: '在短时间内保持并操作少量信息的有限容量系统。',
      points: ['容量约为 4 个组块', '负责信息的暂存与加工'],
      state: 'learning',
      value: 0.45,
      confidence: 0.6,
    },
    {
      key: 'chunk',
      name: '组块',
      type: 'concept',
      aliases: ['chunking'],
      definition: '把多个离散信息合并成一个有意义的整体，以降低记忆负担。',
      points: ['依赖既有知识', '可显著提高工作记忆的有效容量'],
      state: 'solid',
      value: 0.82,
      confidence: 0.8,
    },
    {
      key: 'load',
      name: '认知负荷',
      type: 'theory',
      aliases: ['cognitive load'],
      definition: '学习任务对工作记忆造成的负担，分为内在、外在和相关负荷。',
      points: ['外在负荷应尽量降低', '相关负荷有助于图式建构'],
      state: 'weak',
      value: 0.25,
      confidence: 0.5,
    },
    {
      key: 'sr',
      name: '间隔重复',
      type: 'concept',
      aliases: ['spaced repetition'],
      definition: '把复习分散到逐渐拉长的时间间隔，以对抗遗忘曲线。',
      points: ['在快要遗忘时复习收益最高', '间隔随掌握度动态调整'],
      state: 'mastered',
      value: 0.93,
      confidence: 0.9,
    },
    {
      key: 'transfer',
      name: '迁移',
      type: 'term',
      aliases: ['transfer'],
      definition: '把在一个情境中学到的知识应用到另一个情境的能力。',
      points: ['需要跨越情境练习', '抽象出结构比记住例子更重要'],
      state: 'untested',
      value: null,
      confidence: 0,
    },
  ]

  const model = {
    chapters: {},
    wiki: {},
    pendingWiki: {},
    wikiVersions: {},
    wikiEdits: {},
    entities: {},
    relations: {},
    cards: {},
    compileJobs: [],
    compileCache: {},
    compileUnits: {},
    domains: [],
    domainBooks: {},
    domainConcepts: {},
    domainTopics: {},
    domainPages: {},
    domainJobs: [],
    domainReviews: {},
    changes: {},
    conflicts: [],
    conceptNotes: [],
    mastery: {},
    evidence: [],
    review: [],
    quizzes: {},
    attempts: {},
    answers: [],
    retests: [],
    sessions: {},
    sessionTurns: {},
    reports: [],
    chapterChecks: {},
    assistantSessions: {},
    assistantMessages: {},
    assistantModes: {},
    assistantEpisodes: {},
    assistantMemories: {},
    consolidationJobs: {},
    chapterRecords: Object.fromEntries((SEED.chapterRecords || []).map((record) => [record.chapterId, record])),
    scopeSnapshots: {},
    compileEvents: SEED.compileEvents || [],
    aiKeys: {},
    aiLedger: [],
    checkpoints: {},
    checkpointWrites: {},
    plugins: [],
    pluginStorage: {},
    pluginTables: {},
    translationCache: {},
    translationStatus: {},
    readingProjects: [],
    projectNodes: [],
    documents: {},
    imageBooks: {},
    embedding: {
      provider: 'onnx',
      model: null,
      enabled: false,
      consent: 0,
      installed: false,
      downloading: false,
      indexing: false,
      ollamaRunning: false,
      ollamaModels: [],
    },
    rerank: {
      consent: 0,
      installed: false,
      downloading: false,
    },
    cloudJobs: {},
    cloudSources: [],
    revision: 1,
  }

  // 已安装插件种子：浏览器 mock 拿不到桌面壳的插件目录，靠夹具让插件管理界面能渲染。
  if (Array.isArray(SEED.plugins)) {
    model.plugins = SEED.plugins.map((item) => ({
      id: String(item.id),
      version: item.version || '1.0.0',
      previousVersion: null,
      name: item.name || String(item.id),
      packageName: null,
      execution: item.execution || 'sandbox',
      platforms: item.platforms || ['desktop'],
      entry: item.entry || 'index.js',
      permissions: { required: [], optional: [], ...item.permissions },
      resources: [],
      root: `/mock/plugins/${item.id}`,
      source: null,
      installedAt: item.installedAt || new Date().toISOString(),
      trustTier: item.trustTier || 'local',
      error: null,
    }))
  }

  const seededPluginManifests = new Map((SEED.plugins || []).filter((item) => item.manifest).map((item) => [item.id, item.manifest]))

  const bump = () => {
    model.revision += 1
  }

  const resetModel = () => {
    model.chapters = {}
    model.wiki = {}
    model.pendingWiki = {}
    model.wikiVersions = {}
    model.wikiEdits = {}
    model.entities = {}
    model.relations = {}
    model.cards = {}
    model.compileJobs = []
    model.compileCache = {}
    model.compileUnits = {}
    model.domains = []
    model.domainBooks = {}
    model.domainConcepts = {}
    model.domainTopics = {}
    model.domainPages = {}
    model.domainJobs = []
    model.domainReviews = {}
    model.changes = {}
    model.conflicts = []
    model.conceptNotes = []
    model.mastery = {}
    model.evidence = []
    model.review = []
    model.quizzes = {}
    model.attempts = {}
    model.answers = []
    model.retests = []
    model.sessions = {}
    model.sessionTurns = {}
    model.reports = []
    model.chapterChecks = {}
    model.assistantSessions = {}
    model.assistantMessages = {}
    model.assistantModes = {}
    model.assistantEpisodes = {}
    model.assistantMemories = {}
    model.consolidationJobs = {}
    model.chapterRecords = {}
    model.scopeSnapshots = {}
    model.compileEvents = []
    model.aiKeys = {}
    model.aiLedger = []
    model.checkpoints = {}
    model.checkpointWrites = {}
    model.plugins = []
    model.pluginStorage = {}
    model.pluginTables = {}
    model.translationCache = {}
    model.translationStatus = {}
    model.readingProjects = []
    model.projectNodes = []
    model.documents = {}
    model.imageBooks = {}
    model.cloudJobs = {}
    model.cloudSources = []
    model.embedding = {
      provider: 'onnx',
      model: null,
      enabled: false,
      consent: 0,
      installed: false,
      downloading: false,
      indexing: false,
      ollamaRunning: false,
      ollamaModels: [],
    }
    model.rerank = { consent: 0, installed: false, downloading: false }
    model.revision = 1
  }

  const bookById = (id) => books.find((book) => book.id === id) || null

  const chapterRow = (chapter) => {
    const { text, ...rest } = chapter
    return rest
  }

  const ensureChapters = (bookId) => {
    const book = bookById(bookId)
    if (!book) return []
    if (!model.chapters[bookId]) {
      const count = ['md', 'docx', 'doc'].includes(book.format) ? 1 : 3
      model.chapters[bookId] = Array.from({ length: count }, (_, idx) => {
        const text = chapterTextOf(book, idx)
        return {
          id: `${bookId}-ch${idx + 1}`,
          bookId,
          idx,
          label: CHAPTER_TITLES[idx] || `第 ${idx + 1} 章`,
          href: `chapter-${idx + 1}.xhtml`,
          charStart: 0,
          charCount: text.length,
          hiddenFlow: false,
          extractVersion: 1,
          textHash: `hash-${bookId}-${idx}`,
          text,
        }
      })
    }
    return model.chapters[bookId]
  }

  const wikiPageSeed = (book) => [
    {
      id: `${book.id}-wiki-index`,
      path: 'index.md',
      title: `${book.title} · 索引`,
      content: [
        `# ${book.title} · 索引`,
        '',
        `作者：${book.author || '未知'}`,
        '',
        '## 章节',
        '',
        ...CHAPTER_TITLES.map((label) => `- ${label}`),
        '',
        '## 概念',
        '',
        ...ENTITY_TEMPLATES.map((item) => `- [${item.name}](concepts/${item.name}.md)`),
      ].join('\n'),
    },
    ...ENTITY_TEMPLATES.slice(0, 3).map((item) => ({
      id: `${book.id}-wiki-${item.key}`,
      path: `concepts/${item.name}.md`,
      title: item.name,
      content: [
        `# ${item.name}`,
        '',
        item.definition,
        '',
        '## 要点',
        '',
        ...item.points.map((point) => `- ${point}`),
        '',
        '## 出处',
        '',
        `${book.title} · ${CHAPTER_TITLES[0]}`,
      ].join('\n'),
    })),
  ]

  const ensureWiki = (bookId) => {
    const book = bookById(bookId)
    if (!book) return []
    if (!model.wiki[bookId]) {
      const seededPages = (SEED.wikiPages || []).filter((page) => page.bookId === bookId)
      model.wiki[bookId] = [...wikiPageSeed(book), ...seededPages].map((page) => ({
        bookId,
        sourceCfis: [`cfi://${bookId}/ch1`],
        version: 1,
        anchorsHash: `anchors-${bookId}`,
        compiledAt: Date.now(),
        stale: false,
        updatedAt: Date.now(),
        fileSyncedAt: Date.now(),
        ...page,
      }))
    }
    return model.wiki[bookId]
  }

  const entityIdOf = (bookId, key) => `${bookId}:${key}`

  const ensureEntities = (bookId) => {
    const book = bookById(bookId)
    if (!book) return []
    if (!model.entities[bookId]) {
      model.entities[bookId] = ENTITY_TEMPLATES.map((item) => ({
        id: entityIdOf(bookId, item.key),
        canonicalName: item.name,
        name: item.name,
        type: item.type,
        entityType: item.type,
        description: item.definition,
        aliases: item.aliases,
        bookId,
        firstCfi: `cfi://${bookId}/ch1`,
        mergedInto: null,
      }))
      model.relations[bookId] = [
        { src: 'wm', dst: 'chunk', type: 'depends_on', weight: 0.9 },
        { src: 'load', dst: 'wm', type: 'affects', weight: 0.8 },
        { src: 'sr', dst: 'transfer', type: 'supports', weight: 0.7 },
        { src: 'chunk', dst: 'transfer', type: 'supports', weight: 0.6 },
      ].map((item, index) => ({
        id: `${bookId}:rel${index + 1}`,
        from: entityIdOf(bookId, item.src),
        to: entityIdOf(bookId, item.dst),
        kind: item.type,
        type: item.type,
        weight: item.weight,
        provenanceCfis: [`cfi://${bookId}/ch1`],
      }))
      model.cards[bookId] = ENTITY_TEMPLATES.slice(0, 3).map((item, index) => ({
        id: `${bookId}:card${index + 1}`,
        entityId: entityIdOf(bookId, item.key),
        entityName: item.name,
        bookId,
        bookTitle: book.title,
        definition: item.definition,
        points: item.points,
        sourceCfis: [`cfi://${bookId}/ch1`],
        version: 1,
        stale: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }))
    }
    return model.entities[bookId]
  }

  const masteryRowOf = (entity) => {
    if (!model.mastery[entity.id]) {
      const template = ENTITY_TEMPLATES.find((item) => entity.id.endsWith(`:${item.key}`))
      const value = template ? template.value : null
      model.mastery[entity.id] = {
        entityId: entity.id,
        value,
        confidence: template ? template.confidence : 0,
        state: template ? template.state : 'untested',
        evidenceCount: value === null ? 0 : 2,
        lastEvidenceAt: value === null ? null : Date.now() - 86_400_000,
        modelVersion: 1,
        lowConfidence: value === null,
      }
    }
    return model.mastery[entity.id]
  }

  const allEntities = () => {
    withProgress().forEach((book) => ensureEntities(book.id))
    return Object.values(model.entities).flat()
  }

  const findEntity = (entityId) =>
    allEntities().find((entity) => entity.id === entityId) || null

  const masteryStateOf = (row) => {
    if (row.value === null) return 'untested'
    if (row.value >= 0.85) return 'mastered'
    if (row.value >= 0.7) return 'solid'
    if (row.value >= 0.4) return 'learning'
    return 'weak'
  }

  const ensureReview = (bookId) => {
    const book = bookById(bookId)
    if (!book) return []
    if (!model.review.some((item) => item.bookId === bookId)) {
      const entities = ensureEntities(bookId)
      const weak = entities.filter((entity) => {
        const row = masteryRowOf(entity)
        return row.state !== 'untested' && row.state !== 'mastered'
      })
      for (const entity of weak.slice(0, 2)) {
        const row = masteryRowOf(entity)
        model.review.push({
          id: `review-${entity.id}`,
          entityId: entity.id,
          name: entity.name,
          bookId,
          state: 'review',
          dueAt: Date.now() - 3_600_000,
          intervalDays: 2,
          reps: 2,
          lapses: 0,
          paused: false,
          fsrsJson: '{}',
          mastery: row.value,
          masteryState: row.state,
          confidence: row.confidence,
        })
      }
    }
    return model.review.filter((item) => item.bookId === bookId)
  }

  const quizQuestionsOf = (bookId) => {
    if (!model.quizzes[bookId]) {
      const entities = ensureEntities(bookId)
      model.quizzes[bookId] = [
        {
          id: `${bookId}:q1`,
          setId: `${bookId}:quiz`,
          bookId,
          chapterId: `${bookId}-ch1`,
          entityId: entities[0]?.id ?? null,
          type: 'single_choice',
          stem: '工作记忆的容量通常被描述为多少个组块？',
          options: ['1 个', '4 个', '9 个', '无限'],
          answer: { answerIndex: 1 },
          explanation: '经典估计约为 4 个组块，而不是早期认为的 7±2。',
          rubric: null,
          sourceCfis: [`cfi://${bookId}/ch1`],
          wikiPageId: null,
          wikiVersion: null,
          status: 'approved',
          createdAt: Date.now(),
        },
        {
          id: `${bookId}:q2`,
          setId: `${bookId}:quiz`,
          bookId,
          chapterId: `${bookId}-ch1`,
          entityId: entities[1]?.id ?? null,
          type: 'short_answer',
          stem: '用自己的话说明组块为什么能降低认知负荷。',
          options: null,
          answer: null,
          explanation: null,
          rubric: ['提到把多个信息合并为一个整体', '提到依赖既有知识'],
          sourceCfis: [`cfi://${bookId}/ch1`],
          wikiPageId: null,
          wikiVersion: null,
          status: 'approved',
          createdAt: Date.now(),
        },
      ]
    }
    return model.quizzes[bookId]
  }

  const seedWrongAnswer = (bookId) => {
    if (!model.answers.some((item) => item.bookId === bookId && !item.correct)) {
      const question = quizQuestionsOf(bookId)[0]
      const entity = findEntity(question.entityId)
      model.answers.push({
        id: `${bookId}:wrong1`,
        attemptId: `${bookId}:attempt-seed`,
        questionId: question.id,
        entityId: question.entityId,
        bookId,
        stem: question.stem,
        response: { answerIndex: 0 },
        correct: false,
        score: 0,
        confidence: 0.4,
        answeredAt: Date.now() - 7_200_000,
        attribution: null,
        attributionNote: null,
        retestId: null,
        entityName: entity?.name ?? '工作记忆',
      })
    }
  }

  const seedRetest = (bookId) => {
    if (!model.retests.some((item) => item.bookId === bookId)) {
      const wrong = model.answers.find((item) => item.bookId === bookId && !item.correct)
      const question = quizQuestionsOf(bookId)[0]
      model.retests.push({
        id: `${bookId}:retest1`,
        entityId: question.entityId,
        name: findEntity(question.entityId)?.name ?? '工作记忆',
        bookId,
        sourceQuestionId: question.id,
        question: {
          id: `${question.id}-retest`,
          type: question.type,
          stem: '再想一次：工作记忆的容量通常被描述为多少个组块？',
          options: question.options,
          answerIndex: question.answer?.answerIndex ?? null,
          explanation: question.explanation,
          sourceCfis: question.sourceCfis,
        },
        dueAt: Date.now() - 1_800_000,
        streak: 0,
        status: 'open',
        stale: false,
        lastAnsweredAt: null,
        wrongAnswerId: wrong?.id ?? null,
      })
    }
    return model.retests.filter((item) => item.bookId === bookId)
  }

  const refreshMastery = (entityId) => {
    const entity = findEntity(entityId)
    if (!entity) throw new Error('概念不存在')
    const row = model.mastery[entityId]
    return row || masteryRowOf(entity)
  }

  const searchableWiki = (bookId) =>
    ensureWiki(bookId).map((page) => ({
      path: page.path,
      title: page.title || page.path,
      content: page.content,
      bookId,
      stale: page.stale,
    }))

  const snippetAround = (text, query) => {
    const index = text.toLowerCase().indexOf(query.toLowerCase())
    if (index < 0) return text.slice(0, 80)
    const start = Math.max(0, index - 20)
    return `${start > 0 ? '…' : ''}${text.slice(start, start + 100)}`.replace(/\s+/g, ' ')
  }

  const domainRowOf = (domain) => {
    const booksOfDomain = model.domainBooks[domain.id] || []
    return {
      ...domain,
      bookCount: booksOfDomain.length,
      coreBookCount: booksOfDomain.filter((item) => item.role === 'core').length,
      topicCount: (model.domainTopics[domain.id] || []).length,
      pageCount: (model.domainPages[domain.id] || []).length,
      stalePageCount: (model.domainPages[domain.id] || []).filter((page) => page.stale).length,
    }
  }

  const ensureAssistantSession = (input) => {
    const existing = model.assistantSessions[input.id]
    if (existing) return existing
    const session = {
      id: input.id,
      scope: input.scope || 'library',
      bookId: input.bookId ?? null,
      title: input.title ?? null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    model.assistantSessions[session.id] = session
    model.assistantMessages[session.id] = []
    return session
  }

  const publicDocument = (book) => model.documents[book.id] || null

  const handlers = {
    list_books: () => withProgress(),
    set_book_shelf_flag: ({ id, flag, enabled }) => {
      if (!books.some((book) => book.id === id)) throw new Error('book_not_found')
      if (flag !== 'favorite' && flag !== 'readLater') throw new Error('invalid_flag')
      state.shelfFlags[id] = { ...state.shelfFlags[id], [flag]: enabled }
      save()
    },
    save_reader_passage: ({ input }) => {
      const quote = input.quote.trim()
      if (!quote || !input.cfi) throw new Error('invalid_passage')
      if (!books.some((book) => book.id === input.bookId)) throw new Error('book_not_found')
      if (state.savedPassages.some((item) => item.bookId === input.bookId && item.cfi === input.cfi && item.quote === quote))
        return
      state.savedPassages.unshift({ ...input, quote, id: nextId('passage'), createdAt: Date.now() })
      save()
    },
    list_saved_passages: () => state.savedPassages.filter((row) => !state.trashed[row.bookId]),
    remove_saved_passage: ({ id }) => {
      state.savedPassages = state.savedPassages.filter((item) => item.id !== id)
      save()
    },
    import_book: ({ path }) => {
      const bytes = mockFiles[path]
      if (!bytes) throw new Error('无法读取文件')
      const ext = extOf(path)
      if (!['epub', 'txt', 'pdf'].includes(ext)) throw new Error('暂不支持该格式')
      const existing = books.find((book) => book.importPath === path)
      if (existing && state.trashed[existing.id]) throw new Error(`book_in_trash:${existing.id}`)
      if (existing) return existing
      const id = nextId('import')
      FILES[id] = bytes
      const title = (path.split('/').pop() || '导入的书').replace(/\.[^.]+$/, '')
      const book = {
        id,
        importPath: path,
        title,
        author: null,
        language: 'zh-CN',
        format: ext,
        hasCover: false,
        createdAt: Date.now(),
        lastOpenedAt: null,
        fraction: 0,
        cfi: null,
      }
      books.push(book)
      return book
    },
    read_file_prefix: ({ path, maxBytes }) => {
      const bytes = mockFiles[path]
      if (!bytes) throw new Error('无法读取文件')
      return bytes.slice(0, Math.max(1, maxBytes ?? 64 * 1024)).buffer
    },
    set_cover: ({ id, path }) => {
      const book = books.find((item) => item.id === id)
      if (!book) throw new Error('书籍不存在')
      if (!mockFiles[path]) throw new Error('无法读取封面')
      state.covers[id] = path
      book.hasCover = true
      save()
      return book
    },
    render_annotations: ({ bookId, format }) => {
      const selected = state.annotations.filter((item) => !bookId || item.bookId === bookId)
      if (format === 'json') {
        return JSON.stringify({
          app: 'glossa',
          type: 'annotations',
          version: 1,
          exportedAt: Date.now(),
          books: withProgress().filter((book) =>
            selected.some((item) => item.bookId === book.id),
          ),
          annotations: selected,
        })
      }
      const lines = [`# Glossa 标注导出`, '', `- 标注数：${selected.length}`, '']
      for (const item of selected) {
        lines.push(`## ${item.chapter || '未分章'}`, '', `> ${item.quote}`, '')
        if (item.note) lines.push(`**批注：** ${item.note}`, '')
      }
      return lines.join('\n')
    },
    write_text_file: ({ path, content }) => {
      files[path] = content
      return null
    },
    get_book_file: ({ id }) => {
      if (state.trashed[id]) throw new Error('book_not_found')
      const file = FILES[id]
      if (!file) throw new Error('找不到书籍文件')
      return file.slice().buffer
    },
    get_cover: ({ id }) => {
      const path = state.covers[id]
      const bytes = path ? mockFiles[path] : null
      if (!bytes) return null
      return `data:${MIME_BY_EXT[extOf(path)] || 'image/png'};base64,${toBase64(bytes)}`
    },
    get_progress: ({ id }) => state.progress[id] || null,
    save_progress: ({ id, cfi, fraction }) => {
      state.progress[id] = { cfi: cfi ?? null, fraction: fraction ?? 0 }
      save()
      return null
    },
    list_bookmarks: ({ bookId }) => state.bookmarks.filter((item) => item.bookId === bookId),
    add_bookmark: (input) => {
      const bookmark = {
        id: nextId('bm'),
        bookId: input.bookId,
        cfi: input.cfi,
        fraction: input.fraction ?? 0,
        chapter: input.chapter ?? null,
        label: input.label ?? '',
        createdAt: Date.now(),
      }
      state.bookmarks.push(bookmark)
      save()
      return bookmark
    },
    rename_bookmark: ({ id, label }) => {
      const bookmark = state.bookmarks.find((item) => item.id === id)
      if (bookmark) bookmark.label = label
      save()
      return null
    },
    delete_bookmark: ({ id }) => {
      state.bookmarks = state.bookmarks.filter((item) => item.id !== id)
      save()
      return null
    },
    list_annotations: ({ bookId }) =>
      state.annotations.filter((item) => item.bookId === bookId),
    add_annotation: (input) => {
      const stamp = Date.now()
      const annotation = {
        id: nextId('ann'),
        bookId: input.bookId,
        cfi: input.cfi,
        section: input.section ?? 0,
        fraction: input.fraction ?? 0,
        chapter: input.chapter ?? null,
        quote: input.quote,
        quotePrefix: input.quotePrefix ?? null,
        quoteSuffix: input.quoteSuffix ?? null,
        kind: input.kind || 'highlight',
        style: input.style || 'highlight',
        color: input.color || 'yellow',
        note: input.note ?? null,
        anchor: input.anchor ?? null,
        anchorKind: input.anchorKind ?? null,
        createdAt: stamp,
        updatedAt: stamp,
      }
      state.annotations.push(annotation)
      save()
      return annotation
    },
    update_annotation: ({ id, style, color, note }) => {
      const annotation = state.annotations.find((item) => item.id === id)
      if (!annotation) throw new Error('标注不存在')
      annotation.style = style
      annotation.color = color
      annotation.note = note ?? null
      annotation.updatedAt = Date.now()
      save()
      return null
    },
    delete_annotation: ({ id }) => {
      state.annotations = state.annotations.filter((item) => item.id !== id)
      save()
      return null
    },
    export_annotations: ({ bookId, format, path }) => {
      const selected = state.annotations.filter(
        (item) => !bookId || item.bookId === bookId,
      )
      if (format === 'json') {
        files[path] = JSON.stringify({
          app: 'glossa',
          type: 'annotations',
          version: 1,
          exportedAt: Date.now(),
          books: withProgress().filter((book) =>
            selected.some((item) => item.bookId === book.id),
          ),
          annotations: selected,
        })
      } else {
        files[path] = selected
          .map((item) => `${item.chapter || ''}\n> ${item.quote}\n${item.note || ''}`)
          .join('\n\n')
      }
      return selected.length
    },
    import_annotations: ({ path }) => {
      const raw = files[path]
      if (!raw) throw new Error('文件不存在')
      const payload = JSON.parse(raw)
      const items = Array.isArray(payload) ? payload : payload.annotations || []
      let imported = 0
      let skipped = 0
      const missing = new Set()
      for (const item of items) {
        if (!item || typeof item.id !== 'string' || typeof item.bookId !== 'string') {
          skipped += 1
          continue
        }
        if (!books.some((book) => book.id === item.bookId)) {
          missing.add(item.bookId)
          skipped += 1
          continue
        }
        if (state.annotations.some((existing) => existing.id === item.id)) {
          skipped += 1
          continue
        }
        state.annotations.push({
          ...item,
          anchor: item.anchor ?? null,
          anchorKind: item.anchorKind ?? null,
          note: item.note ?? null,
          createdAt: item.createdAt ?? Date.now(),
          updatedAt: item.updatedAt ?? Date.now(),
        })
        imported += 1
      }
      save()
      return { imported, skipped, missingBooks: missing.size }
    },
    create_backup: ({ path }) => {
      const snapshot = {
        progress: JSON.parse(JSON.stringify(state.progress)),
        bookmarks: JSON.parse(JSON.stringify(state.bookmarks)),
        annotations: JSON.parse(JSON.stringify(state.annotations)),
        savedPassages: JSON.parse(JSON.stringify(state.savedPassages)),
        shelfFlags: JSON.parse(JSON.stringify(state.shelfFlags)),
        trashed: { ...state.trashed },
        settings: JSON.parse(JSON.stringify(state.settings)),
      }
      const summary = {
        formatVersion: 1,
        appVersion: '0.1.0',
        schemaVersion: 6,
        createdAt: Date.now(),
        fileCount: 1 + Object.keys(files).length,
        totalBytes: Object.values(files).reduce(
          (total, file) => total + (file ? file.byteLength : 0),
          0,
        ),
        bookCount: books.length,
        annotationCount: state.annotations.length,
        bookmarkCount: state.bookmarks.length,
      }
      state.backups[path] = { snapshot, summary }
      save()
      return summary
    },
    inspect_backup: ({ path }) => {
      const backup = state.backups[path]
      if (!backup) throw new Error('备份文件不存在或已损坏')
      return backup.summary
    },
    restore_backup: ({ path }) => {
      const backup = state.backups[path]
      if (!backup) throw new Error('备份文件不存在或已损坏')
      state.progress = JSON.parse(JSON.stringify(backup.snapshot.progress))
      state.bookmarks = JSON.parse(JSON.stringify(backup.snapshot.bookmarks))
      state.annotations = JSON.parse(JSON.stringify(backup.snapshot.annotations))
      state.savedPassages = JSON.parse(JSON.stringify(backup.snapshot.savedPassages || []))
      state.shelfFlags = JSON.parse(JSON.stringify(backup.snapshot.shelfFlags || {}))
      state.trashed = { ...backup.snapshot.trashed }
      state.settings = JSON.parse(JSON.stringify(backup.snapshot.settings))
      save()
      return backup.summary
    },
    'plugin:dialog|save': () => dialog.savePath,
    'plugin:dialog|open': () => dialog.openPath,
    update_book: ({ id, title, author, language }) => {
      const book = books.find((item) => item.id === id)
      if (book) {
        book.title = title
        book.author = author
        book.language = language
      }
      return book
    },
    delete_book: ({ id }) => {
      if (!books.some((book) => book.id === id)) throw new Error('book_not_found')
      state.trashed[id] ||= Date.now()
      save()
      return null
    },
    list_trashed_books: () => withProgress(true).map((book) => ({
      ...book, trashedAt: state.trashed[book.id],
    })),
    restore_trashed_book: ({ id }) => {
      if (!FILES[id]) throw new Error('book_file_missing')
      delete state.trashed[id]
      save()
      return withProgress().find((book) => book.id === id)
    },
    permanently_delete_trashed_book: ({ id }) => {
      if (!state.trashed[id]) throw new Error('book_not_in_trash')
      delete state.trashed[id]
      delete state.progress[id]
      delete state.covers[id]
      delete FILES[id]
      books = books.filter((book) => book.id !== id)
      state.bookmarks = state.bookmarks.filter((item) => item.bookId !== id)
      state.annotations = state.annotations.filter((item) => item.bookId !== id)
      state.savedPassages = state.savedPassages.filter((item) => item.bookId !== id)
      delete state.shelfFlags[id]
      save()
      return null
    },
    get_settings: ({ bookId }) => ({
      global: state.settings.global || {},
      book: bookId ? state.settings[bookId] || {} : {},
    }),
    set_setting: ({ key, scope, value }) => {
      const bucket = state.settings[scope] || {}
      bucket[key] = value
      state.settings[scope] = bucket
      save()
      return null
    },
    delete_setting: ({ key, scope }) => {
      const bucket = state.settings[scope]
      if (bucket) delete bucket[key]
      save()
      return null
    },
    set_reader_settings_scope: ({ bookId, overrides }) => {
      if (!books.some((book) => book.id === bookId)) throw new Error('书籍不存在')
      const book = { ...state.settings[bookId] }
      const slots = { ...book['plugins.slots'] }
      if (overrides) {
        book['reader.typography'] = overrides.typography
        book['reader.mode'] = overrides.mode
        slots['reader.textFlow'] = { order: [overrides.textFlowId] }
      } else {
        delete book['reader.typography']
        delete book['reader.mode']
        delete slots['reader.textFlow']
      }
      if (Object.keys(slots).length > 0) book['plugins.slots'] = slots
      else delete book['plugins.slots']
      state.settings[bookId] = book
      save()
      return { global: state.settings.global || {}, book }
    },
    list_dictionaries: () => [...state.dictionaries].sort((a, b) => a.priority - b.priority),
    available_dictionary_packages: () => [],
    install_dictionary_package: () => {
      throw new Error('dictionary-package-unavailable')
    },
    cancel_dictionary_package: () => false,
    set_dictionary_priority: ({ ids }) => {
      ids.forEach((id, index) => {
        const dictionary = state.dictionaries.find((item) => item.id === id)
        if (dictionary) dictionary.priority = index
      })
      save()
      return null
    },
    delete_dictionary: ({ id }) => {
      const dictionary = state.dictionaries.find((item) => item.id === id)
      if (!dictionary) throw new Error('词典不存在')
      if (dictionary.builtin) throw new Error('内置词典不可删除')
      state.dictionaries = state.dictionaries.filter((item) => item.id !== id)
      save()
      return null
    },
    import_dictionary: () => {
      throw new Error('mock 环境不导入词典')
    },
    lookup: ({ candidates, lang, prefix, bookId }) => {
      const term = candidates?.[0]?.trim() || ''
      const results = []
      for (const candidate of candidates || []) {
        const key = candidate.trim().toLowerCase()
        for (const dictionary of state.dictionaries) {
          if (lang && dictionary.lang !== lang) continue
          for (const [headword, body] of Object.entries(MOCK_ENTRIES)) {
            if (dictionary.lang !== (MOCK_LANG[headword] || 'en')) continue
            const matches = prefix
              ? headword.toLowerCase().startsWith(key)
              : headword.toLowerCase() === key
            if (!matches) continue
            results.push({
              headword,
              body,
              source: dictionary.source,
              dictId: dictionary.id,
              dictName: dictionary.name,
            })
          }
          if (results.length > 0) break
        }
        if (results.length > 0) break
      }
      if (results.length > 0 && term) {
        state.lookupHistory.unshift({
          id: Date.now(),
          term,
          bookId: bookId ?? null,
          createdAt: Date.now(),
        })
        state.lookupHistory = state.lookupHistory.slice(0, 200)
        save()
      }
      return { term, results, missing: results.length === 0 }
    },
    list_lookup_history: ({ limit }) =>
      state.lookupHistory.slice(0, Math.min(Math.max(limit ?? 20, 1), 50)),
    clear_lookup_history: () => {
      state.lookupHistory = []
      save()
      return null
    },
    // 启动链路：插件列表、阅读项目（文件夹项目）、性能打点
    plugin_list_installed: () => [],
    system_locale: () => SEED.systemLocale ?? SEED.locale ?? null,
    open_reader_search: () => null,
    installed_reader_ask_apps: () => [],
    share_reader_question: () => null,
    pick_reader_books: () => null,
    list_reader_folders: () => ({ folders: [] }),
    refresh_reader_folders: () => ({ folders: [] }),
    pick_reader_folder: () => null,
    forget_reader_folder: () => null,
    scan_reader_folder: () => ({ status: 'permission' }),
    cancel_reader_scan: () => null,
    read_reader_scan_preview: () => { throw new Error('invalid_batch') },
    stage_reader_books: () => ({ paths: [], failures: [] }),
    release_reader_books: () => null,
    apply_reading_window: () => null,
    open_reader_chatgpt_app: () => null,
    list_reader_voices: () => ({ status: 'ok', voices: [{ id: 'en-fixture', language: 'en-US', network: false }] }),
    speak_reader_text: () => ({ status: 'completed' }),
    stop_reader_speech: () => null,
    install_reader_voice: () => null,
    lookup_reader_text: () => null,
    release_backup_preview: () => null,
    list_projects: () => [],
    list_project_nodes: () => [],
    list_book_origins: () => ({}),
    cloud_book_sources: () => [],
    log_perf: () => null,
    // 学习页与项目设置对话框
    domain_list: () => [],
    learning_quiz_wrong_list: () => [],
    learning_projects_list: ({ includeArchived }) =>
      (state.projects || []).filter(
        (project) => includeArchived || project.status === 'active',
      ),
    learning_project_activity: () => [],
    learning_project_get: ({ projectId }) =>
      (state.projects || []).find((project) => project.id === projectId) ?? null,
    learning_project_create: ({ input }) => {
      const project = buildProject(input)
      state.projects = [project, ...(state.projects || [])]
      save()
      return project
    },
    learning_project_update: ({ input }) => {
      const project = (state.projects || []).find((item) => item.id === input.id)
      if (!project) throw new Error('项目不存在')
      project.title = input.title
      project.goal = input.goal ?? ''
      project.domainId = input.domainId ?? null
      project.status = input.status || project.status
      project.updatedAt = Date.now()
      project.revision = String(Number(project.revision || '1') + 1)
      save()
      return project
    },
    learning_project_books_set: ({ input }) => {
      const project = (state.projects || []).find((item) => item.id === input.projectId)
      if (!project) throw new Error('项目不存在')
      project.books = (input.books || []).map(projectBookRow)
      project.bookCount = project.books.length
      project.kind = project.books.length > 1 ? 'multi' : 'single'
      project.revision = String(Number(project.revision || '1') + 1)
      project.updatedAt = Date.now()
      save()
      return project
    },
    learning_project_delete: ({ projectId }) => {
      state.projects = (state.projects || []).filter((item) => item.id !== projectId)
      save()
      return null
    },
    project_scope_create: ({ projectId, bookIds, boundChapterIndex }) => {
      const project = state.projects.find((item) => item.id === projectId)
      if (!project) throw new Error('PROJECT_NOT_FOUND: 项目不存在')
      if (project.status === 'archived') throw new Error('PROJECT_ARCHIVED: 项目已归档')
      const members = project.books.map((book) => book.bookId)
      if (bookIds?.some((id) => !members.includes(id))) throw new Error('SCOPE_DENIED: 书籍不属于项目')
      const selected = bookIds ?? members
      if (!selected.length) throw new Error('SCOPE_EMPTY: 范围为空')
      const snapshot = {
        snapshotId: nextId('scope'), kind: 'project', projectId,
        projectRevision: String(project.revision || '1'),
        boundChapterIndex: boundChapterIndex ?? null,
        digest: nextId('digest'), createdAt: Date.now(),
        projectExists: true, archived: false, stale: false,
        books: selected.map((id) => ({ bookId: id, title: bookById(id)?.title || id, sourceRevision: `mock-${id}` })),
      }
      model.scopeSnapshots[snapshot.snapshotId] = snapshot
      return { ...snapshot }
    },
    project_scope_get: ({ snapshotId }) => {
      const snapshot = model.scopeSnapshots[snapshotId]
      if (!snapshot) return null
      const project = state.projects.find((item) => item.id === snapshot.projectId)
      return {
        ...snapshot, projectExists: Boolean(project), archived: project?.status === 'archived',
        stale: !project || String(project.revision || '1') !== snapshot.projectRevision,
      }
    },
    project_scope_assert_current: ({ snapshotId }) => {
      const snapshot = handlers.project_scope_get({ snapshotId })
      if (!snapshot || !snapshot.projectExists) throw new Error('PROJECT_NOT_FOUND')
      if (snapshot.archived) throw new Error('PROJECT_ARCHIVED')
      if (snapshot.stale) throw new Error('SCOPE_CHANGED')
      return snapshot
    },
    'plugin:event|listen': ({ event, handler }) => {
      const list = eventListeners.get(event) || []
      list.push(handler)
      eventListeners.set(event, list)
      return handler
    },
    'plugin:event|unlisten': ({ event, eventId }) => {
      const list = eventListeners.get(event) || []
      eventListeners.set(
        event,
        list.filter((id) => id !== eventId),
      )
      return null
    },
  }

  // ---------- 内容 / 导入 / 章节 / 分块 ----------
  const createMockBook = (title, format, extra = {}) => {
    const id = extra.id || nextId('import')
    const book = {
      id,
      title,
      author: extra.author ?? null,
      language: 'zh-CN',
      format,
      hasCover: false,
      createdAt: Date.now(),
      lastOpenedAt: null,
      fraction: 0,
      cfi: null,
      projectId: extra.projectId ?? null,
    }
    books.push(book)
    FILES[id] = extra.bytes || FILES['txt-1']
    return book
  }

  const chapterById = (chapterId) => {
    for (const list of Object.values(model.chapters)) {
      const hit = list.find((chapter) => chapter.id === chapterId)
      if (hit) return hit
    }
    return null
  }

  const chunkTextsOf = (bookId) =>
    ensureChapters(bookId).flatMap((chapter) =>
      chapter.text.split(/\n+/).filter((line) => line.length > 0).map((text, ordinal) => ({
        chapter,
        ordinal,
        text,
      })),
    )

  const ocrDrafts = new Map()
  Object.assign(handlers, {
    import_document: ({ path, mode }) => {
      const ext = extOf(path)
      const base = (path.split('/').pop() || '导入的文档').replace(/\.[^.]+$/, '')
      // epub 模式在后端会把文档/目录转成 EPUB；原生模式保留原格式。
      // 目录路径没有扩展名，原生模式下按 Markdown 目录处理（阅读器走 render_document）。
      const format = mode === 'epub' ? 'epub' : ext || 'markdown'
      const book = createMockBook(base, format, {
        author: '测试作者',
        bytes: mode === 'epub' ? FILES['epub-1'] : undefined,
      })
      model.documents[book.id] = {
        title: book.title,
        author: book.author,
        language: 'zh-CN',
        html: `<h1>${book.title}</h1><p>这是一份由 mock 解析的文档正文，用来验证导入与阅读链路。</p><p>${
          mode === 'epub' ? '已按 EPUB 模式转换。' : '原生模式渲染。'
        }</p>`,
        css: 'body{font-family:serif;line-height:1.8}',
        degraded: ext === 'docx' ? ['图片未解析'] : [],
      }
      return book
    },
    render_document: ({ id }) => {
      const book = bookById(id)
      if (!book) throw new Error('书籍不存在')
      const doc = model.documents[id]
      if (doc) return doc
      return {
        title: book.title,
        author: book.author,
        language: book.language,
        html: `<h1>${book.title}</h1><p>${chapterTextOf(book, 0)}</p>`,
        css: '',
        degraded: [],
      }
    },
    convert_book_to_epub: ({ id }) => {
      const book = bookById(id)
      if (!book) throw new Error('书籍不存在')
      book.format = 'epub'
      return book
    },
    convert_book_to_file: ({ id, path, target, pdfMarkdown }) => {
      const book = bookById(id)
      if (!book || state.trashed[id]) throw new Error('书籍不存在')
      if (!['epub', 'md', 'pdf'].includes(target) || book.format === target) {
        throw new Error('请选择不同的目标格式')
      }
      if (book.format === 'pdf' && !pdfMarkdown?.trim()) throw new Error('PDF 里没有可读的文字层')
      if (!path?.startsWith('/') || !path.toLowerCase().endsWith(`.${target}`)) {
        throw new Error('请选择有效的另存位置')
      }
      if (Object.hasOwn(files, path)) throw new Error('该位置已有同名文件，请选择新的文件名')
      files[path] = target === 'md' ? pdfMarkdown ?? chapterTextOf(book, 0) : FILES[`${target}-1`]
      return path
    },
    check_paddleocr_runtime: () => null,
    install_paddleocr_runtime: () => null,
    ocr_setup_status: ({ engine }) => ({
      runtimeReady: !SEED.ocrNeedsSetup || Boolean(dialog.ocrPrepared?.[engine]),
      modelsReady: !SEED.ocrNeedsSetup || Boolean(dialog.ocrPrepared?.[engine]),
      modelBytes: 562000000,
    }),
    prepare_ocr: ({ engine, source }) => {
      dialog.ocrPrepared = { ...dialog.ocrPrepared, [engine]: source }
      return null
    },
    diagram_vectorization_status: () => SEED.diagramStatus ?? {
      advice: 'unavailable', recommendedHardware: false, appleSilicon: false, memoryGib: null, videoMemoryGib: null,
    },
    recognize_book_pages: ({ id, engine = 'docling' }) => {
      const book = bookById(id)
      if (!book || state.trashed[id] || book.format !== 'pdf') throw new Error('请选择扫描 PDF 或图片书')
      const layout = engine === 'paddleocr-vl' ? SEED.paddleOcrLayout : SEED.ocrLayout
      if (!layout) throw new Error('未提供 OCR 测试样本')
      return layout
    },
    cancel_book_recognition: () => null,
    load_ocr_review: ({ id, engine = 'docling' }) => ocrDrafts.get(`${id}/${engine}`) ?? null,
    save_ocr_review: ({ id, review, engine = 'docling' }) => {
      ocrDrafts.set(`${id}/${engine}`, structuredClone(review))
      return null
    },
    save_recognized_book: ({ id, path, target, blocks }) => {
      const book = bookById(id)
      if (!book || state.trashed[id] || book.format !== 'pdf') throw new Error('请选择扫描 PDF 或图片书')
      if (!['epub', 'md', 'pdf'].includes(target) || !path?.endsWith(`.${target}`)) throw new Error('请选择有效的另存位置')
      if (Object.hasOwn(files, path)) throw new Error('该位置已有同名文件，请选择新的文件名')
      if (!blocks?.length) throw new Error('请保留至少一段文字或一张图片')
      files[path] = { id, target, blocks }
      return path
    },
    save_recognized_formats: ({ id, directory, stem, targets, blocks }) =>
      targets.map((target) =>
        handlers.save_recognized_book({ id, path: `${directory}/${stem}.${target}`, target, blocks }),
      ),
    save_vectorized_epub: ({ id, path, blocks }) => {
      handlers.save_recognized_book({ id, path, target: 'epub', blocks })
      const converted = blocks.filter((block) => block.kind === 'image' && block.diagram).length
      files[path].vectorized = true
      return { path, converted, kept: 0 }
    },
    list_image_files: ({ path }) => [
      { path: `${path}/page-001.png`, modified: Date.now() - 3000 },
      { path: `${path}/page-002.png`, modified: Date.now() - 2000 },
    ],
    stat_image_files: ({ paths }) =>
      (paths || []).map((path) => ({ path, modified: Date.now() })),
    import_image_book: ({ paths, title }) => {
      // 真实实现把图片合成为 PDF 入库，book.format 是 pdf；返回 images 会让阅读器拒绝打开。
      const book = createMockBook(title || '图片书样例', 'pdf', {
        bytes: FILES['pdf-1'],
      })
      book.hasCover = true
      state.covers[book.id] = '/mock/cover.png'
      model.imageBooks[book.id] = {
        version: 1,
        created_at: Date.now(),
        page_count: (paths || []).length || 2,
        sources: (paths || ['/mock/cover.png']).map((path, index) => ({
          name: path.split('/').pop() || `page-${index + 1}.png`,
          sha256: `sha-${index + 1}`,
          bytes: 1024,
        })),
      }
      save()
      return book
    },
    read_image_thumbnail: () => mockFiles['/mock/cover.png'].slice().buffer,
    get_image_book_info: ({ id }) => model.imageBooks[id] || null,
    list_markdown_files: ({ path }) =>
      path === '/mock/manuscript'
        ? ['/mock/manuscript/00-前言.md', '/mock/manuscript/01-正文.md']
        : [],
    scan_project_folder: ({ path }) => ({
      scanId: `scan-${Date.now().toString(36)}`,
      rootPath: path,
      title: (path.split('/').pop() || '阅读项目').replace(/\.[^.]+$/, ''),
      kind: 'folder',
      entries: [
        { kind: 'book', name: '测试之书.epub', relativePath: '测试之书.epub', bookCount: 1 },
        { kind: 'folder', name: '资料', relativePath: '资料', bookCount: 1, children: [
          { kind: 'book', name: '星图笔记.txt', relativePath: '资料/星图笔记.txt', bookCount: 1 },
        ] },
      ],
      bookCount: 2,
      skipped: [{ name: '坏文件.xyz', reason: '暂不支持该格式' }],
    }),
    import_project: ({ path }) => {
      const title = (path.split('/').pop() || '阅读项目').replace(/\.[^.]+$/, '')
      const project = {
        id: nextId('project'),
        title,
        createdAt: Date.now(),
        kind: 'folder',
        sourcePath: path,
        bookCount: 2,
      }
      const first = createMockBook(`${title} · 上册`, 'epub', { projectId: project.id })
      const second = createMockBook(`${title} · 下册`, 'pdf', { projectId: project.id })
      model.readingProjects = [project, ...model.readingProjects]
      model.projectNodes = [
        { id: `${project.id}-n1`, projectId: project.id, parentId: null, kind: 'book', name: first.title, relativePath: first.title, bookId: first.id, position: 0 },
        { id: `${project.id}-n2`, projectId: project.id, parentId: null, kind: 'folder', name: '资料', relativePath: '资料', bookId: null, position: 1 },
        { id: `${project.id}-n3`, projectId: project.id, parentId: `${project.id}-n2`, kind: 'book', name: second.title, relativePath: `资料/${second.title}`, bookId: second.id, position: 0 },
      ]
      return {
        project,
        books: [first, second],
        skipped: [{ name: '坏文件.xyz', reason: '暂不支持该格式' }],
      }
    },
    list_projects: () => model.readingProjects.map((project) => ({
      ...project, bookCount: books.filter((book) => book.projectId === project.id && !state.trashed[book.id]).length,
    })).filter((project) => project.bookCount > 0),
    list_project_nodes: ({ projectId }) =>
      model.projectNodes.filter((node) => node.projectId === projectId && !state.trashed[node.bookId]),
    delete_project: ({ projectId }) => {
      for (const book of books.filter((item) => item.projectId === projectId)) {
        state.trashed[book.id] ||= Date.now()
      }
      save()
      return null
    },
    get_book_origin: () => null,
    replace_chapters: ({ bookId, extractVersion, chapters }) => {
      const book = bookById(bookId)
      if (!book) throw new Error('书籍不存在')
      model.chapters[bookId] = (chapters || []).map((chapter, index) => {
        const text = chapter.text || ''
        return {
          id: `${bookId}-ch${index + 1}`,
          bookId,
          idx: chapter.idx ?? index,
          label: chapter.label || `第 ${index + 1} 章`,
          href: chapter.href || `chapter-${index + 1}.xhtml`,
          charStart: 0,
          charCount: text.length,
          hiddenFlow: chapter.hiddenFlow ?? false,
          extractVersion: extractVersion ?? 1,
          textHash: `hash-${bookId}-${index}`,
          text,
        }
      })
      if (model.chapters[bookId].length === 0) ensureChapters(bookId)
      bump()
      return model.chapters[bookId].length
    },
    list_chapters: ({ bookId }) => ensureChapters(bookId).map(chapterRow),
    upsert_chapter_record: ({ record }) => {
      const row = { ...record, entities: record.entities || [], updatedAt: Date.now() }
      model.chapterRecords[record.chapterId] = row
      return row
    },
    get_chapter_record: ({ chapterId }) => model.chapterRecords[chapterId] ?? null,
    list_chapter_records: ({ bookId }) => Object.values(model.chapterRecords).filter((row) => row.bookId === bookId),
    mark_chapter_record_stale: ({ chapterId }) => {
      const row = model.chapterRecords[chapterId]
      if (!row) return 0
      row.status = 'stale'
      return 1
    },
    chapter_text: ({ chapterId }) => {
      const chapter = chapterById(chapterId)
      return chapter ? chapter.text : null
    },
    search_chapters: ({ bookId, query, limit }) => {
      const term = (query || '').trim().toLowerCase()
      if (!term) return []
      return ensureChapters(bookId)
        .filter((chapter) => chapter.text.toLowerCase().includes(term) || chapter.label.toLowerCase().includes(term))
        .slice(0, limit ?? 20)
        .map((chapter) => ({
          chapterId: chapter.id,
          idx: chapter.idx,
          label: chapter.label,
          charStart: Math.max(0, chapter.text.toLowerCase().indexOf(term)),
          snippet: snippetAround(chapter.text, term),
        }))
    },
    replace_chunks: ({ chunks }) => (chunks || []).length,
    upsert_chunk_vectors: ({ vectors }) => (vectors || []).length,
    list_chunk_anchors: ({ bookId }) =>
      ensureChapters(bookId)
        .filter((chapter) => !SEED.noChunkAnchors?.includes(chapter.id))
        .flatMap((chapter) => [
          { chapterId: chapter.id, cfi: `cfi://${bookId}/ch${chapter.idx + 1}/0`, charStart: 0, charEnd: 40 },
          { chapterId: chapter.id, cfi: `cfi://${bookId}/ch${chapter.idx + 1}/1`, charStart: 41, charEnd: 90 },
        ]),
    chunk_context: ({ bookId, cfi, before, after }) => {
      const chapters = ensureChapters(bookId)
      const chapter = chapters[0]
      if (!chapter) return null
      return {
        chunkId: `${chapter.id}-c1`,
        chapterId: chapter.id,
        chapterIndex: chapter.idx,
        cfi: cfi || `cfi://${bookId}/ch1/0`,
        charStart: 0,
        charEnd: Math.min(chapter.text.length, (before ?? 0) + 120 + (after ?? 0)),
        text: chapter.text.slice(0, 120),
      }
    },
    chunk_index_status: ({ bookId }) => {
      const count = chunkTextsOf(bookId).length
      return {
        chunkCount: count,
        indexedCount: count,
        splitVersion: 1,
        modelVersion: 'multilingual-e5-small@1.0.0',
      }
    },
    search_chunks_fts: ({ bookId, query, limit }) => {
      const term = (query || '').toLowerCase()
      const hits = []
      for (const chunk of chunkTextsOf(bookId)) {
        if (term && !chunk.text.toLowerCase().includes(term)) continue
        hits.push({
          chunkId: `${chunk.chapter.id}-c${chunk.ordinal}`,
          chapterId: chunk.chapter.id,
          chapterIndex: chunk.chapter.idx,
          charStart: 0,
          charEnd: chunk.text.length,
          cfi: `cfi://${bookId}/ch${chunk.chapter.idx + 1}/${chunk.ordinal}`,
          score: term ? 0.9 : 0.5,
          snippet: chunk.text,
        })
        if (hits.length >= (limit ?? 10)) break
      }
      return hits
    },
    search_chunks_vector: (input) => handlers.search_chunks_fts({ ...input, query: '' }),
    chunks_by_ids: ({ chunkIds }) => books.flatMap((book) => chunkTextsOf(book.id).flatMap((chunk) => {
      const chunkId = `${chunk.chapter.id}-c${chunk.ordinal}`
      return chunkIds.includes(chunkId) ? [{
        chunkId, bookId: book.id, chapterId: chunk.chapter.id, chapterIndex: chunk.chapter.idx,
        charStart: 0, charEnd: chunk.text.length,
        cfi: `cfi://${book.id}/ch${chunk.chapter.idx + 1}/${chunk.ordinal}`, text: chunk.text,
      }] : []
    })),
    compile_events_list: ({ jobId }) => model.compileEvents.filter((row) => row.jobId === jobId),
    search_library: ({ query, limit }) => {
      const term = (query || '').trim().toLowerCase()
      if (!term) return []
      const hits = []
      for (const book of withProgress()) {
        if (book.title.toLowerCase().includes(term)) {
          hits.push({
            kind: 'book', bookId: book.id, bookTitle: book.title, title: book.title,
            snippet: book.author ? `${book.title} · ${book.author}` : book.title,
            cfi: null, chapterId: null, path: null, score: 1, stablePage: null,
          })
        }
        for (const chapter of ensureChapters(book.id)) {
          if (!chapter.text.toLowerCase().includes(term) && !chapter.label.toLowerCase().includes(term)) continue
          hits.push({
            kind: 'chapter', bookId: book.id, bookTitle: book.title, title: chapter.label,
            snippet: snippetAround(chapter.text, term), cfi: `cfi://${book.id}/ch${chapter.idx + 1}`,
            chapterId: chapter.id, path: null, score: 0.9, stablePage: null,
          })
        }
        for (const page of ensureWiki(book.id)) {
          if (!page.content.toLowerCase().includes(term)) continue
          hits.push({
            kind: 'wiki', bookId: book.id, bookTitle: book.title, title: page.title || page.path,
            snippet: snippetAround(page.content, term), cfi: null, chapterId: null,
            path: page.path, score: 0.8, stablePage: null,
          })
        }
      }
      for (const note of state.annotations) {
        if (state.trashed[note.bookId]) continue
        if (!note.quote.toLowerCase().includes(term) && !(note.note || '').toLowerCase().includes(term)) continue
        const book = bookById(note.bookId)
        hits.push({
          kind: note.note ? 'note' : 'annotation', bookId: note.bookId, bookTitle: book?.title || '',
          title: note.chapter || '标注', snippet: note.note || note.quote, cfi: note.cfi,
          chapterId: null, path: null, score: 0.7, stablePage: null,
        })
      }
      return hits.sort((a, b) => b.score - a.score).slice(0, limit ?? 30)
    },
    search_index_health: () => {
      const chapters = Object.values(model.chapters).reduce((sum, list) => sum + list.length, 0)
      return {
        ok: true, chapters, indexedChapters: chapters,
        chunks: chapters * 2, indexedChunks: chapters * 2, detail: null,
      }
    },
    rebuild_search_index: () => handlers.search_index_health(),
    write_binary_file: ({ path, dataBase64 }) => {
      const raw = atob(dataBase64 || '')
      const bytes = new Uint8Array(raw.length)
      for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index)
      mockFiles[path] = bytes
      return null
    },
    export_stats: ({ bookId }) => {
      const selected = state.annotations.filter((item) => !bookId || item.bookId === bookId)
      return {
        books: new Set(selected.map((item) => item.bookId)).size,
        annotations: selected.length,
        withNotes: selected.filter((item) => item.note).length,
        from: selected.length ? Math.min(...selected.map((item) => item.createdAt)) : null,
        to: selected.length ? Math.max(...selected.map((item) => item.createdAt)) : null,
      }
    },
    render_export: ({ bookId, format }) => {
      const selected = state.annotations.filter((item) => !bookId || item.bookId === bookId)
      if (format === 'anki') {
        return {
          content: selected.map((item) => `${item.quote}\t${item.note || ''}`).join('\n'),
          count: selected.length,
          skipped: 0,
        }
      }
      return {
        content: selected.map((item) => `- ${item.quote}${item.note ? `（${item.note}）` : ''}`).join('\n'),
        count: selected.length,
        skipped: 0,
      }
    },
    reveal_export_file: () => null,
    reveal_data_folder: () => null,
    list_licenses: () => [
      { title: 'AGPL-3.0', body: 'Glossa 以 GNU Affero 通用公共许可证第 3 版发布。' },
      { title: 'React', body: 'MIT License' },
      { title: 'Tauri', body: 'MIT License' },
    ],
  })

  // ---------- Wiki / 编译 / 实体 ----------
  const publicWikiPage = (page) => {
    const { content, ...rest } = page
    return rest
  }

  Object.assign(handlers, {
    upsert_wiki_page: ({ page }) => {
      const list = ensureWiki(page.bookId)
      const index = list.findIndex((item) => item.path === page.path)
      const row = {
        ...page,
        content: page.content || '',
        version: page.version ?? 1,
        stale: false,
        updatedAt: Date.now(),
        fileSyncedAt: Date.now(),
      }
      if (index >= 0) list[index] = row
      else list.push(row)
      return publicWikiPage(row)
    },
    list_wiki_pages: ({ bookId }) => ensureWiki(bookId).map(publicWikiPage),
    list_wiki_edits: ({ bookId }) => ensureWiki(bookId).slice(0, 2).map((page) => page.path),
    get_wiki_page: ({ bookId, path }) =>
      ensureWiki(bookId).find((page) => page.path === path) ?? null,
    mark_wiki_stale: ({ bookId, paths }) => {
      let count = 0
      for (const page of ensureWiki(bookId)) {
        if ((paths || []).includes(page.path)) {
          page.stale = true
          count += 1
        }
      }
      return count
    },
    write_wiki_file: ({ bookId, path, content }) => {
      const page = ensureWiki(bookId).find((item) => item.path === path)
      if (page) {
        page.content = content
        page.fileSyncedAt = Date.now()
        page.updatedAt = Date.now()
        page.stale = false
      }
      return 'written'
    },
    read_wiki_file: ({ bookId, path }) =>
      ensureWiki(bookId).find((page) => page.path === path)?.content ?? null,
    list_pending_wiki: () => [],
    read_pending_wiki: () => null,
    clear_pending_wiki: () => true,
    write_compile_raw: ({ bookId }) => `books/${bookId}/compile/raw.md`,
    list_wiki_versions: ({ bookId, path }) => {
      const key = `${bookId}:${path}`
      if (!model.wikiVersions[key]) {
        model.wikiVersions[key] = [
          { id: `${key}:v1`, size: 1024, savedAt: Date.now() - 60_000 },
        ]
      }
      return model.wikiVersions[key]
    },
    restore_wiki_version: () => null,
    write_wiki_index: () => 'written',
    write_wiki_entities: ({ entities }) => (entities || []).length,
    write_wiki_relations: ({ relations }) => (relations || []).length,
    cleanup_wiki_files: () => 0,
    create_compile_job: ({ job }) => {
      const row = {
        ...job,
        id: job.id || nextId('compile'),
        status: job.status || 'queued',
        stage: job.stage || 'extract',
        progress: 0,
        costActual: null,
        checkpoint: null,
        error: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      model.compileJobs = [row, ...model.compileJobs]
      return row
    },
    update_compile_job: ({ id, update }) => {
      const job = model.compileJobs.find((item) => item.id === id)
      if (!job) throw new Error('编译任务不存在')
      Object.assign(job, update || {}, { updatedAt: Date.now() })
      return job
    },
    get_compile_job: ({ id }) => model.compileJobs.find((item) => item.id === id) ?? null,
    list_compile_jobs: ({ bookId }) =>
      model.compileJobs.filter((item) => !bookId || item.bookId === bookId),
    compile_cache_read: ({ jobId, key }) => model.compileCache[`${jobId}:${key}`] ?? null,
    compile_cache_write: ({ jobId, key, content }) => {
      model.compileCache[`${jobId}:${key}`] = content
      return null
    },
    compile_cache_clear: ({ jobId }) => {
      for (const key of Object.keys(model.compileCache)) {
        if (key.startsWith(`${jobId}:`)) delete model.compileCache[key]
      }
      return null
    },
    compile_unit_read: ({ runId, unitId }) => model.compileUnits[`${runId}:${unitId}`] ?? null,
    compile_unit_write: ({ runId, unitId, content }) => {
      model.compileUnits[`${runId}:${unitId}`] = content
      return null
    },
    compile_unit_clear: ({ runId }) => {
      for (const key of Object.keys(model.compileUnits)) {
        if (key.startsWith(`${runId}:`)) delete model.compileUnits[key]
      }
      return null
    },
    compile_publish: ({ input }) => (input?.pages || input?.wikiPages || []).length,
    upsert_entities: ({ entities }) => {
      for (const entity of entities || []) {
        const list = model.entities[entity.bookId] || (model.entities[entity.bookId] = [])
        const index = list.findIndex((item) => item.id === entity.id)
        const row = {
          ...entity,
          name: entity.canonicalName,
          entityType: entity.type,
          firstCfi: entity.firstCfi ?? null,
          mergedInto: entity.mergedInto ?? null,
        }
        if (index >= 0) list[index] = row
        else list.push(row)
      }
      return (entities || []).length
    },
    upsert_relations: ({ relations }) => {
      const list = (model.relations.__all__ = model.relations.__all__ || [])
      for (const relation of relations || []) {
        const index = list.findIndex((item) => item.id === relation.id)
        if (index >= 0) list[index] = relation
        else list.push(relation)
      }
      return (relations || []).length
    },
    upsert_concept_cards: ({ cards }) => {
      for (const card of cards || []) {
        const list = model.cards[card.bookId] || (model.cards[card.bookId] = [])
        const index = list.findIndex((item) => item.id === card.id)
        const row = {
          ...card,
          entityName: findEntity(card.entityId)?.name ?? card.entityId,
          bookTitle: bookById(card.bookId)?.title ?? '',
          stale: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        }
        if (index >= 0) list[index] = row
        else list.push(row)
      }
      return (cards || []).length
    },
    list_entities: ({ bookId }) =>
      ensureEntities(bookId).map((entity) => ({
        id: entity.id,
        canonicalName: entity.canonicalName,
        type: entity.type,
      })),
    list_merged_entities: ({ bookId }) =>
      ensureEntities(bookId)
        .filter((entity) => entity.mergedInto)
        .map((entity) => ({
          id: entity.id,
          canonicalName: entity.canonicalName,
          type: entity.type,
          mergedInto: entity.mergedInto,
          mergedIntoName: findEntity(entity.mergedInto)?.name ?? entity.mergedInto,
        })),
    undo_entity_merge: ({ bookId, id }) => {
      const entity = ensureEntities(bookId).find((item) => item.id === id)
      if (!entity) return false
      entity.mergedInto = null
      return true
    },
    list_concept_cards: ({ bookId }) => model.cards[bookId] || [],
    list_cross_book_concept_cards: () =>
      Object.values(model.cards).flat(),
    concept_note_get: ({ entityId, bookId }) =>
      model.conceptNotes.find((item) => item.entityId === entityId && item.bookId === bookId) ?? null,
    concept_note_set: ({ entityId, bookId, definition, example }) => {
      const row = {
        entityId,
        bookId,
        definition: definition ?? null,
        example: example ?? null,
        updatedAt: Date.now(),
      }
      const index = model.conceptNotes.findIndex(
        (item) => item.entityId === entityId && item.bookId === bookId,
      )
      if (index >= 0) model.conceptNotes[index] = row
      else model.conceptNotes.push(row)
      return row
    },
    concept_note_delete: ({ entityId, bookId }) => {
      model.conceptNotes = model.conceptNotes.filter(
        (item) => !(item.entityId === entityId && item.bookId === bookId),
      )
      return null
    },
    concept_note_list: ({ bookId }) =>
      model.conceptNotes.filter((item) => item.bookId === bookId),
  })

  // ---------- 知识检索 / 领域 ----------
  const knowledgeHits = (scope, ownerId, query, limit) => {
    const term = (query || '').trim().toLowerCase()
    if (!term) return []
    const hits = []
    const push = (page, bookId, domainId) => {
      if (!page.content.toLowerCase().includes(term) && !(page.title || '').toLowerCase().includes(term)) return
      hits.push({
        path: page.path,
        title: page.title || page.path,
        snippet: snippetAround(page.content, term),
        bookId,
        domainId,
        stale: Boolean(page.stale),
        notIndexed: false,
      })
    }
    if (scope === 'book') {
      for (const page of ensureWiki(ownerId)) push(page, ownerId, null)
    } else if (scope === 'domain') {
      for (const page of model.domainPages[ownerId] || []) push(page, null, ownerId)
      for (const row of model.domainBooks[ownerId] || []) {
        for (const page of ensureWiki(row.bookId)) push(page, row.bookId, ownerId)
      }
    } else {
      for (const book of withProgress()) {
        for (const page of ensureWiki(book.id)) push(page, book.id, null)
      }
      for (const pages of Object.values(model.domainPages)) {
        for (const page of pages) push(page, null, page.domainId)
      }
    }
    return hits.slice(0, limit ?? 20)
  }

  const pageRow = (page, scope, ownerId) => ({
    path: page.path,
    title: page.title || page.path,
    content: page.content,
    anchors: [],
    stale: Boolean(page.stale),
    truncated: false,
    originalChars: page.content.length,
    folded: false,
    scope,
    ownerId,
  })

  Object.assign(handlers, {
    knowledge_search: ({ scope, ownerId, query, limit }) =>
      knowledgeHits(scope, ownerId, query, limit),
    knowledge_page_read: ({ scope, ownerId, path }) => {
      if (scope === 'domain') {
        const page = (model.domainPages[ownerId] || []).find((item) => item.path === path)
        if (page) return pageRow(page, scope, ownerId)
      }
      const bookIds = scope === 'book' ? [ownerId] : withProgress().map((book) => book.id)
      for (const bookId of bookIds) {
        const page = ensureWiki(bookId).find((item) => item.path === path)
        if (page) return pageRow(page, scope, bookId)
      }
      throw new Error('知识页不存在')
    },
    knowledge_lookup: ({ candidates, bookId, limit }) => {
      const term = (candidates?.[0] || '').trim()
      const entries = []
      for (const entity of allEntities()) {
        if (term && !entity.name.includes(term) && !entity.aliases.some((alias) => alias.includes(term))) continue
        const book = bookById(entity.bookId)
        const card = (model.cards[entity.bookId] || []).find((item) => item.entityId === entity.id)
        entries.push({
          entityId: entity.id,
          canonicalName: entity.canonicalName,
          type: entity.type,
          aliases: entity.aliases,
          definition: card?.definition ?? entity.description ?? '',
          points: card?.points ?? [],
          bookId: entity.bookId,
          bookTitle: book?.title ?? '',
          cardVersion: card?.version,
          sourceCfis: card?.sourceCfis ?? [],
          wikiPath: `concepts/${entity.name}.md`,
          stale: false,
          match: entity.name === term ? 'exact' : 'contains',
        })
        if (entries.length >= (limit ?? 6)) break
      }
      return {
        term,
        entries,
        currentBookCompiled: bookId ? ensureWiki(bookId).length > 0 : false,
      }
    },
    domain_create: ({ name, description, rulesJson }) => {
      let rules = {}
      try {
        rules = rulesJson ? JSON.parse(rulesJson) : {}
      } catch {
        rules = {}
      }
      const domain = {
        id: `domain-${Date.now().toString(36)}`,
        name,
        description: description || '',
        rules,
        rulesVersion: 1,
        status: 'active',
        createdBy: 'user',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      model.domains.push(domain)
      model.domainBooks[domain.id] = []
      model.domainConcepts[domain.id] = []
      model.domainTopics[domain.id] = []
      model.domainPages[domain.id] = []
      return domainRowOf(domain)
    },
    domain_list: ({ includeArchived }) =>
      model.domains
        .filter((domain) => includeArchived || domain.status === 'active')
        .map(domainRowOf),
    domain_get: ({ domainId }) => {
      const domain = model.domains.find((item) => item.id === domainId)
      if (!domain) throw new Error('领域不存在')
      return domainRowOf(domain)
    },
    domain_rules_update: ({ domainId, rulesJson }) => {
      const domain = model.domains.find((item) => item.id === domainId)
      if (!domain) throw new Error('领域不存在')
      try {
        domain.rules = rulesJson ? JSON.parse(rulesJson) : {}
      } catch {
        throw new Error('规则 JSON 无法解析')
      }
      domain.rulesVersion += 1
      domain.updatedAt = Date.now()
      return domainRowOf(domain)
    },
    domain_archive: ({ domainId, archived }) => {
      const domain = model.domains.find((item) => item.id === domainId)
      if (!domain) throw new Error('领域不存在')
      domain.status = archived ? 'archived' : 'active'
      domain.updatedAt = Date.now()
      return domainRowOf(domain)
    },
    domain_delete: ({ domainId }) => {
      model.domains = model.domains.filter((item) => item.id !== domainId)
      delete model.domainBooks[domainId]
      delete model.domainConcepts[domainId]
      delete model.domainTopics[domainId]
      delete model.domainPages[domainId]
      return null
    },
    domain_book_add: ({ domainId, bookId, role, weight }) => {
      const book = bookById(bookId)
      if (!book) throw new Error('书籍不存在')
      const list = model.domainBooks[domainId] || (model.domainBooks[domainId] = [])
      const row = { bookId, title: book.title, role: role || 'core', weight: weight ?? 1 }
      const index = list.findIndex((item) => item.bookId === bookId)
      if (index >= 0) list[index] = row
      else list.push(row)
      return row
    },
    domain_book_remove: ({ domainId, bookId }) => {
      model.domainBooks[domainId] = (model.domainBooks[domainId] || []).filter(
        (item) => item.bookId !== bookId,
      )
      return null
    },
    domain_book_list: ({ domainId }) => model.domainBooks[domainId] || [],
    domain_concept_set: ({ domainId, entityId, mode, note }) => {
      const entity = findEntity(entityId)
      const list = model.domainConcepts[domainId] || (model.domainConcepts[domainId] = [])
      const row = {
        entityId,
        entityName: entity?.name ?? entityId,
        mode,
        note: note ?? null,
      }
      const index = list.findIndex((item) => item.entityId === entityId)
      if (index >= 0) list[index] = row
      else list.push(row)
      return row
    },
    domain_concept_remove: ({ domainId, entityId }) => {
      model.domainConcepts[domainId] = (model.domainConcepts[domainId] || []).filter(
        (item) => item.entityId !== entityId,
      )
      return null
    },
    domain_concept_list: ({ domainId }) => model.domainConcepts[domainId] || [],
    domain_topic_list: ({ domainId }) => model.domainTopics[domainId] || [],
    domain_page_list: ({ domainId }) => model.domainPages[domainId] || [],
    domain_page_get: ({ domainId, path }) => {
      const page = (model.domainPages[domainId] || []).find((item) => item.path === path)
      if (!page) throw new Error('领域页不存在')
      return page
    },
    domain_job_create: ({ input }) => {
      const job = {
        id: `djob-${Date.now().toString(36)}`,
        domainId: input.domainId,
        status: input.status || 'queued',
        stage: input.stage || 'plan',
        progress: 0,
        warnings: [],
        error: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      model.domainJobs.push(job)
      return job
    },
    domain_job_list: ({ domainId }) =>
      model.domainJobs.filter((job) => job.domainId === domainId),
    domain_job_update: ({ id, update }) => {
      const job = model.domainJobs.find((item) => item.id === id)
      if (!job) throw new Error('领域任务不存在')
      Object.assign(job, update || {}, {
        warnings: update?.warnings ?? job.warnings,
        updatedAt: Date.now(),
      })
      return job
    },
    domain_compile_snapshot: ({ domainId }) => {
      const domain = model.domains.find((item) => item.id === domainId)
      if (!domain) throw new Error('领域不存在')
      const books = model.domainBooks[domainId] || []
      const entities = books.flatMap((row) => ensureEntities(row.bookId))
      const pinned = (model.domainConcepts[domainId] || [])
        .filter((item) => item.mode === 'pin')
        .map((item) => item.entityId)
      const excluded = (model.domainConcepts[domainId] || [])
        .filter((item) => item.mode === 'exclude')
        .map((item) => item.entityId)
      return {
        domain: {
          id: domain.id,
          name: domain.name,
          description: domain.description,
          rules: domain.rules,
          pinnedEntityIds: pinned,
          excludedEntityIds: excluded,
        },
        books: books.map((row) => ({
          id: row.bookId,
          title: row.title,
          role: row.role,
          weight: row.weight,
          wikiVersion: 1,
        })),
        entities: entities.map((entity) => ({
          id: entity.id,
          name: entity.name,
          type: entity.type,
          bookIds: [entity.bookId],
          importance: 0.8,
          mode: pinned.includes(entity.id) ? 'pin' : excluded.includes(entity.id) ? 'exclude' : null,
        })),
        relations: entities.flatMap((entity) =>
          (model.relations[entity.bookId] || []).filter((relation) => relation.from === entity.id),
        ),
        previousTopics: model.domainTopics[domainId] || [],
        evidence: entities.slice(0, 3).map((entity) => ({
          id: `evidence-${entity.id}`,
          entityId: entity.id,
          bookId: entity.bookId,
          definition: entity.description || '',
          points: (model.cards[entity.bookId] || []).find((card) => card.entityId === entity.id)?.points || [],
        })),
      }
    },
    domain_compile_commit: ({ input }) => {
      const domainId = input.domainId
      const topics = (input.topics || []).map((topic, index) => ({
        id: `topic-${domainId}-${index + 1}`,
        slug: topic.slug,
        title: topic.title,
        summary: topic.summary,
        entityIds: topic.entityIds,
        bookIds: topic.bookIds,
        weight: topic.weight ?? 1,
        version: 1,
      }))
      model.domainTopics[domainId] = topics
      const pages = (input.pages || []).map((page, index) => ({
        id: `dpage-${domainId}-${index + 1}`,
        domainId,
        path: page.path,
        kind: page.kind,
        title: page.title ?? null,
        content: page.content,
        version: 1,
        stale: false,
        updatedAt: Date.now(),
      }))
      model.domainPages[domainId] = pages
      const job = model.domainJobs.find((item) => item.id === input.jobId)
      if (job) {
        job.status = 'completed'
        job.progress = 100
        job.updatedAt = Date.now()
      }
      return { topics, pages, removedPages: 0, job: job || null }
    },
    domain_mastery_view: ({ domainId }) => {
      const books = model.domainBooks[domainId] || []
      const entities = books.flatMap((row) => ensureEntities(row.bookId))
      const buckets = { untested: 0, weak: 0, learning: 0, solid: 0, mastered: 0 }
      const rows = entities.map((entity) => {
        const row = masteryRowOf(entity)
        buckets[row.state] += 1
        return {
          entityId: entity.id,
          name: entity.name,
          bookId: entity.bookId,
          value: row.value,
          confidence: row.confidence,
          state: row.state,
          evidenceCount: row.evidenceCount,
          lowConfidence: row.lowConfidence,
        }
      })
      return { domainId, total: rows.length, buckets, entities: rows }
    },
    domain_review_queue: ({ domainId, limit }) => {
      const books = (model.domainBooks[domainId] || []).map((row) => row.bookId)
      const items = books.flatMap((bookId) => ensureReview(bookId))
      return items.slice(0, limit ?? 50).map((item) => ({
        id: item.id,
        entityId: item.entityId,
        entityName: item.name,
        bookId: item.bookId,
        state: item.state,
        dueAt: item.dueAt,
        intervalDays: item.intervalDays,
        reps: item.reps,
      }))
    },
    domain_question_preferences: () => ({ focus: [], avoid: [] }),
    knowledge_change_preview: ({ scope, ownerId, title, ops }) => {
      const id = nextId('change')
      const preview = {
        id,
        opsHash: `hash-${id}`,
        impact: {
          pages: (ops || []).length,
          books: ownerId ? 1 : withProgress().length,
          entities: (ops || []).length,
          relationsNeedReview: 0,
        },
        baseHash: `base-${id}`,
        requiresConfirm: (ops || []).length > 0,
        warnings: [],
        status: 'preview',
      }
      model.changes[id] = { ...preview, scope, ownerId, title, ops: ops || [], actor: 'user' }
      return preview
    },
    knowledge_change_apply: ({ id }) => {
      const change = model.changes[id]
      if (!change) throw new Error('变更单不存在')
      change.status = 'applied'
      return { id, status: 'applied', appliedOps: (change.ops || []).length }
    },
    knowledge_change_revert: ({ id }) => {
      const change = model.changes[id]
      if (!change) throw new Error('变更单不存在')
      change.status = 'reverted'
      return { id, status: 'reverted', revertedOps: (change.ops || []).length }
    },
    knowledge_conflict_list: ({ scope, ownerId, status }) => {
      if (model.conflicts.length === 0 && (ownerId || scope === 'library')) {
        model.conflicts.push({
          id: 'conflict-1',
          scope: scope || 'book',
          ownerId: ownerId || 'library',
          kind: 'definition_divergence',
          severity: 'medium',
          status: 'open',
          subjectKey: '工作记忆',
          leftJson: JSON.stringify({ entity: '工作记忆', definition: '容量约为 4 个组块' }),
          rightJson: JSON.stringify({ entity: '工作记忆', definition: '容量约为 7±2 个组块' }),
          resolutionJson: null,
          detectedAt: Date.now() - 3_600_000,
        })
      }
      return model.conflicts.filter(
        (item) =>
          (!scope || item.scope === scope) &&
          (!ownerId || item.ownerId === ownerId) &&
          (!status || item.status === status),
      )
    },
    knowledge_conflict_resolve: ({ id, resolutionJson }) => {
      const conflict = model.conflicts.find((item) => item.id === id)
      if (!conflict) throw new Error('冲突不存在')
      conflict.status = 'resolved'
      conflict.resolutionJson = resolutionJson ?? null
      return conflict
    },
    resolve_external_conflict: () => true,
    import_external_annotations: ({ path }) => {
      if (path && files[path] === undefined && !mockFiles[path]) {
        throw new Error('文件不存在')
      }
      return {
        imported: 0,
        rematched: 0,
        unresolved: 0,
        conflicts: 0,
        skipped: 1,
        missingBooks: 0,
        conflictsDetail: [],
        unresolvedDetail: [],
      }
    },
    knowledge_pack_export: ({ domainId }) => {
      const domain = model.domains.find((item) => item.id === domainId)
      if (!domain) throw new Error('领域不存在')
      return JSON.stringify({
        version: 1,
        domain: domainRowOf(domain),
        books: model.domainBooks[domainId] || [],
        topics: model.domainTopics[domainId] || [],
        pages: model.domainPages[domainId] || [],
      })
    },
    knowledge_pack_import: ({ json, mode }) => {
      const payload = JSON.parse(json)
      const source = payload.domain || {}
      const domain = model.domains.find((item) => item.name === source.name)
      let domainId
      if (domain && mode === 'rename') {
        domainId = `domain-${Date.now().toString(36)}`
        model.domains.push({ ...source, id: domainId, name: `${source.name}（导入）` })
      } else if (domain) {
        throw new Error('领域已存在')
      } else {
        domainId = source.id || `domain-${Date.now().toString(36)}`
        model.domains.push({ ...source, id: domainId })
      }
      const bookByName = (name) => withProgress().find((book) => book.title === name)
      const missingBooks = []
      const importedBooks = []
      for (const row of payload.books || []) {
        const book = bookByName(row.title)
        if (!book) {
          missingBooks.push({ fileHash: `hash-${row.bookId}`, title: row.title, readonlyMissingSource: false })
          continue
        }
        importedBooks.push(book)
        model.domainBooks[domainId] = model.domainBooks[domainId] || []
        model.domainBooks[domainId].push({
          bookId: book.id, title: book.title, role: row.role || 'core', weight: row.weight ?? 1,
        })
      }
      model.domainTopics[domainId] = payload.topics || []
      model.domainPages[domainId] = payload.pages || []
      return {
        domainId,
        domainName: model.domains.find((item) => item.id === domainId)?.name || '',
        importedPages: (payload.pages || []).length,
        importedBooks: importedBooks.length,
        missingBooks,
        warnings: [],
      }
    },
  })

  // ---------- 学习：掌握度 / 复习 / 测验 / 复测 / 会话 / 产出 ----------
  const updateMastery = (entityId, value, confidence) => {
    const entity = findEntity(entityId)
    if (!entity) return null
    const row = masteryRowOf(entity)
    row.value = value
    row.confidence = Math.max(row.confidence, confidence ?? 0.5)
    row.state = masteryStateOf(row)
    row.evidenceCount += 1
    row.lastEvidenceAt = Date.now()
    row.lowConfidence = row.confidence < 0.4
    return row
  }

  const masteryJson = (row) => ({ ...row })

  const reviewRowOf = (bookId) => ensureReview(bookId)

  Object.assign(handlers, {
    learning_evidence_record: ({ input }) => {
      const duplicate = input.idempotencyKey
        ? model.evidence.find((item) => item.idempotencyKey === input.idempotencyKey)
        : null
      if (duplicate) {
        return {
          id: duplicate.id,
          duplicate: true,
          mastery: masteryJson(refreshMastery(duplicate.entityId)),
        }
      }
      const row = {
        id: input.id || nextId('evidence'),
        entityId: input.entityId,
        bookId: input.bookId ?? null,
        kind: input.kind,
        polarity: input.polarity ?? 0,
        weight: 1,
        confidence: input.confidence ?? 0.7,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        sourceCfi: input.sourceCfi ?? null,
        note: input.note ?? null,
        createdAt: input.createdAt ?? Date.now(),
        deletedAt: null,
        idempotencyKey: input.idempotencyKey ?? null,
      }
      model.evidence.push(row)
      const current = refreshMastery(input.entityId)
      const value = current.value === null
        ? (row.polarity > 0 ? 0.55 : row.polarity < 0 ? 0.2 : 0.5)
        : Math.min(1, Math.max(0, current.value + row.polarity * 0.1))
      const mastery = updateMastery(input.entityId, value, row.confidence)
      return { id: row.id, duplicate: false, mastery: masteryJson(mastery) }
    },
    learning_evidence_list: ({ entityId, limit, includeDeleted }) =>
      model.evidence
        .filter((item) => item.entityId === entityId)
        .filter((item) => includeDeleted || !item.deletedAt)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, limit ?? 50),
    learning_mastery_get: ({ entityId }) => {
      const entity = findEntity(entityId)
      if (!entity) throw new Error('概念不存在')
      return masteryJson(masteryRowOf(entity))
    },
    learning_mastery_override: ({ input }) => {
      const duplicate = input.idempotencyKey
        ? model.evidence.find((item) => item.idempotencyKey === input.idempotencyKey)
        : null
      if (duplicate) {
        return { id: duplicate.id, duplicate: true, mastery: masteryJson(refreshMastery(duplicate.entityId)) }
      }
      const row = {
        id: nextId('evidence'),
        entityId: input.entityId,
        bookId: input.bookId ?? null,
        kind: 'manual',
        polarity: input.polarity,
        weight: 1,
        confidence: input.confidence ?? 0.9,
        sourceType: 'manual',
        sourceId: input.idempotencyKey || nextId('manual'),
        sourceCfi: null,
        note: input.note ?? null,
        createdAt: Date.now(),
        deletedAt: null,
        idempotencyKey: input.idempotencyKey ?? null,
      }
      model.evidence.push(row)
      const value = input.polarity > 0 ? 0.85 : input.polarity < 0 ? 0.15 : 0.5
      const mastery = updateMastery(input.entityId, value, row.confidence)
      return { id: row.id, duplicate: false, mastery: masteryJson(mastery) }
    },
    learning_mastery_reset: ({ entityId }) => {
      const entity = findEntity(entityId)
      if (!entity) throw new Error('概念不存在')
      const row = masteryRowOf(entity)
      row.value = null
      row.confidence = 0
      row.state = 'untested'
      row.evidenceCount = 0
      row.lastEvidenceAt = null
      row.lowConfidence = true
      return masteryJson(row)
    },
    learning_mastery_recompute: ({ entityId }) => {
      const entity = findEntity(entityId)
      if (!entity) throw new Error('概念不存在')
      const row = masteryRowOf(entity)
      row.state = masteryStateOf(row)
      return masteryJson(row)
    },
    learning_mastery_list: ({ bookId, states, limit, offset }) => {
      const rows = allEntities()
        .filter((entity) => !bookId || entity.bookId === bookId)
        .map((entity) => {
          const row = masteryRowOf(entity)
          return {
            entityId: entity.id,
            name: entity.name,
            entityType: entity.type,
            bookId: entity.bookId,
            value: row.value,
            confidence: row.confidence,
            state: row.state,
            evidenceCount: row.evidenceCount,
            lastEvidenceAt: row.lastEvidenceAt,
            lowConfidence: row.lowConfidence,
          }
        })
        .filter((row) => !states || states.length === 0 || states.includes(row.state))
      return rows.slice(offset ?? 0, (offset ?? 0) + (limit ?? rows.length))
    },
    learning_review_list: ({ bookId, includeFuture, limit }) => {
      const rows = bookId
        ? reviewRowOf(bookId)
        : withProgress().flatMap((book) => reviewRowOf(book.id))
      return rows
        .filter((item) => includeFuture || item.dueAt <= Date.now())
        .slice(0, limit ?? rows.length)
    },
    learning_review_pause: ({ itemId, bookId, paused }) => {
      const rows = itemId
        ? model.review.filter((item) => item.id === itemId)
        : model.review.filter((item) => !bookId || item.bookId === bookId)
      for (const item of rows) item.paused = paused
      return rows.length
    },
    learning_review_apply: ({ input }) => {
      const item =
        model.review.find((row) => row.id === input.itemId) ||
        model.review.find((row) => row.entityId === input.entityId)
      if (!item) throw new Error('复习项不存在')
      const rating = input.rating || 'remembered'
      const interval = rating === 'forgot' ? 1 : rating === 'hazy' ? 2 : Math.max(2, input.intervalDays || 3)
      item.intervalDays = interval
      item.reps += 1
      item.dueAt = Date.now() + interval * 86_400_000
      item.lapses += rating === 'forgot' ? 1 : 0
      item.fsrsJson = JSON.stringify({ rating, stability: input.stability ?? 1 })
      const current = refreshMastery(item.entityId)
      const delta = rating === 'forgot' ? -0.15 : rating === 'hazy' ? 0.02 : 0.08
      const mastery = updateMastery(item.entityId, Math.min(1, Math.max(0, (current.value ?? 0.4) + delta)), input.confidence ?? 0.7)
      item.mastery = mastery.value
      item.masteryState = mastery.state
      return { itemId: item.id, logId: nextId('log'), duplicate: false, mastery: masteryJson(mastery) }
    },
    learning_review_enqueue: ({ bookId, entityId }) => {
      const existing = model.review.find((item) => item.entityId === entityId && item.bookId === bookId)
      if (existing) {
        return { itemId: existing.id, entityId, dueAt: existing.dueAt, alreadyActive: true, auditId: nextId('audit') }
      }
      const entity = findEntity(entityId)
      const row = masteryRowOf(entity)
      const item = {
        id: `review-${entityId}`,
        entityId,
        name: entity?.name ?? entityId,
        bookId,
        state: 'review',
        dueAt: Date.now() + 86_400_000,
        intervalDays: 1,
        reps: 0,
        lapses: 0,
        paused: false,
        fsrsJson: '{}',
        mastery: row.value,
        masteryState: row.state,
        confidence: row.confidence,
      }
      model.review.push(item)
      return { itemId: item.id, entityId, dueAt: item.dueAt, alreadyActive: false, auditId: nextId('audit') }
    },
    learning_concept_card_create: ({ bookId, entityId, definition, points, sourceCfis }) => {
      const list = model.cards[bookId] || (model.cards[bookId] = [])
      const existing = list.find((item) => item.entityId === entityId)
      const version = existing ? existing.version + 1 : 1
      const card = existing || { id: nextId('card'), entityId, bookId }
      Object.assign(card, {
        definition,
        points,
        sourceCfis,
        version,
        entityName: findEntity(entityId)?.name ?? entityId,
        bookTitle: bookById(bookId)?.title ?? '',
        stale: false,
        createdAt: card.createdAt ?? Date.now(),
        updatedAt: Date.now(),
      })
      if (!existing) list.push(card)
      return { cardId: card.id, entityId, version, auditId: nextId('audit') }
    },
    learning_tool_audit_list: () => [],
    learning_tool_audit_undo: ({ auditId }) => {
      throw new Error(`审计记录不存在：${auditId}`)
    },
    learning_graph_data: ({ bookId }) => {
      const considered = bookId ? [bookId] : withProgress().map((book) => book.id)
      const entities = considered.flatMap((id) => ensureEntities(id)).map((entity) => {
        const row = masteryRowOf(entity)
        return {
          id: entity.id,
          name: entity.name,
          entityType: entity.type,
          bookId: entity.bookId,
          mastery: row.value,
          state: row.state,
          confidence: row.confidence,
          sourceCfi: entity.firstCfi,
        }
      })
      const relations = considered.flatMap((id) => model.relations[id] || [])
      return {
        books: considered.map((id) => ({ id, title: bookById(id)?.title || id })),
        entities,
        relations,
        truncated: false,
      }
    },
    learning_quiz_save: ({ set, questions }) => {
      const rows = (questions || []).map((question, index) => ({
        ...question,
        id: question.id || `${set.id}:q${index + 1}`,
        setId: set.id,
        bookId: set.bookId,
        chapterId: question.chapterId ?? set.chapterId ?? null,
        entityId: question.entityId ?? null,
        options: question.options ?? null,
        answer: question.answer ?? null,
        explanation: question.explanation ?? null,
        rubric: question.rubric ?? null,
        sourceCfis: question.sourceCfis || [],
        wikiPageId: question.wikiPageId ?? null,
        wikiVersion: question.wikiVersion ?? null,
        status: question.status || 'approved',
        createdAt: Date.now(),
      }))
      const existing = model.quizzes[set.bookId] || []
      model.quizzes[set.bookId] = [...existing, ...rows]
      return { setId: set.id, saved: rows.length, rejected: [] }
    },
    learning_quiz_list: ({ bookId, chapterId, status, limit }) =>
      quizQuestionsOf(bookId)
        .filter((question) => !chapterId || question.chapterId === chapterId)
        .filter((question) => !status || question.status === status)
        .slice(0, limit ?? 100),
    learning_quiz_retire: ({ questionId }) => {
      for (const list of Object.values(model.quizzes)) {
        const question = list.find((item) => item.id === questionId)
        if (question) question.status = 'retired'
      }
      return null
    },
    learning_quiz_start: ({ setId, mode }) => {
      const attemptId = nextId('attempt')
      model.attempts[attemptId] = { id: attemptId, setId, mode, startedAt: Date.now(), finishedAt: null }
      return attemptId
    },
    learning_quiz_answer: ({ input }) => {
      const question = Object.values(model.quizzes)
        .flat()
        .find((item) => item.id === input.questionId)
      if (!question) throw new Error('题目不存在')
      let correct = input.correct
      if (typeof correct !== 'boolean') {
        const index = input.response?.answerIndex
        correct = typeof index === 'number' && question.answer
          ? index === question.answer.answerIndex
          : false
      }
      const answer = {
        id: nextId('answer'),
        attemptId: input.attemptId,
        questionId: input.questionId,
        entityId: question.entityId,
        bookId: question.bookId,
        stem: question.stem,
        response: input.response,
        correct,
        score: input.score ?? (correct ? 1 : 0),
        confidence: input.confidence ?? 0.6,
        answeredAt: Date.now(),
        attribution: input.attribution ?? null,
        attributionNote: input.attributionNote ?? null,
        retestId: null,
        entityName: findEntity(question.entityId)?.name ?? '',
      }
      model.answers.push(answer)
      const current = refreshMastery(question.entityId)
      const mastery = question.entityId
        ? updateMastery(question.entityId, Math.min(1, Math.max(0, (current.value ?? 0.3) + (correct ? 0.1 : -0.1))), answer.confidence)
        : null
      return { answerId: answer.id, duplicate: false, mastery: mastery ? masteryJson(mastery) : null }
    },
    learning_quiz_finish: ({ attemptId }) => {
      const attempt = model.attempts[attemptId]
      if (attempt) attempt.finishedAt = Date.now()
      return null
    },
    learning_quiz_wrong_pending_count: () => {
      seedWrongAnswer(null)
      return model.answers.filter((item) =>
        !item.retestId && (item.correct === false || (item.correct == null && item.score != null && item.score < 1)),
      ).length
    },
    learning_quiz_wrong_list: ({ bookId, limit }) => {
      seedWrongAnswer(bookId)
      return model.answers
        .filter((item) => !bookId || item.bookId === bookId)
        .filter((item) => !item.correct)
        .slice(0, limit ?? 10)
        .map((item) => ({
          answerId: item.id,
          questionId: item.questionId,
          entityId: item.entityId,
          bookId: item.bookId,
          stem: item.stem,
          answeredAt: item.answeredAt,
          attribution: item.attribution,
          attributionNote: item.attributionNote,
          retestId: item.retestId,
        }))
    },
    learning_answer_attribution_set: ({ input }) => {
      const answer = model.answers.find((item) => item.id === input.answerId)
      if (!answer) throw new Error('作答记录不存在')
      answer.attribution = input.attribution
      answer.attributionNote = input.attributionNote ?? null
      let retest = model.retests.find((item) => item.wrongAnswerId === answer.id)
      if (!retest) {
        retest = seedRetest(answer.bookId).find((item) => item.wrongAnswerId === answer.id) || null
      }
      if (!retest) {
        const question = quizQuestionsOf(answer.bookId).find((item) => item.id === answer.questionId)
        retest = {
          id: nextId('retest'),
          entityId: answer.entityId,
          name: answer.entityName,
          bookId: answer.bookId,
          sourceQuestionId: answer.questionId,
          question: {
            id: `${answer.questionId}-retest`,
            type: question?.type || 'short_answer',
            stem: question?.stem || answer.stem,
            options: question?.options || null,
            answerIndex: question?.answer?.answerIndex ?? null,
            explanation: question?.explanation ?? null,
            sourceCfis: question?.sourceCfis || [],
          },
          dueAt: Date.now() + 1_800_000,
          streak: 0,
          status: 'open',
          stale: false,
          lastAnsweredAt: null,
          wrongAnswerId: answer.id,
        }
        model.retests.push(retest)
      }
      answer.retestId = retest.id
      return { answerId: answer.id, attribution: input.attribution, retestId: retest.id }
    },
    learning_retest_due_list: ({ bookId, limit }) => {
      if (bookId) seedRetest(bookId)
      const items = model.retests
        .filter((item) => !bookId || item.bookId === bookId)
        .filter((item) => item.status === 'open')
        .sort((a, b) => a.dueAt - b.dueAt)
      return {
        items: items.slice(0, limit ?? 2),
        staleExcluded: 0,
        answeredToday: 0,
        dailyCap: 10,
      }
    },
    learning_retest_apply: ({ input }) => {
      const item = model.retests.find((row) => row.id === input.itemId)
      if (!item) throw new Error('复测项不存在')
      if (input.correct) {
        item.streak += 1
        if (item.streak >= 2) item.status = 'closed'
        item.dueAt = Date.now() + 3 * 86_400_000
      } else {
        item.streak = 0
        item.dueAt = Date.now() + 86_400_000
      }
      item.lastAnsweredAt = Date.now()
      const current = refreshMastery(item.entityId)
      const mastery = updateMastery(
        item.entityId,
        Math.min(1, Math.max(0, (current.value ?? 0.3) + (input.correct ? 0.1 : -0.05))),
        0.7,
      )
      return {
        itemId: item.id,
        status: item.status,
        streak: item.streak,
        dueAt: item.dueAt,
        closed: item.status === 'closed',
        mastery: masteryJson(mastery),
      }
    },
    learning_calibration_get: ({ bookId }) => ({
      buckets: [
        { bucket: '0.9', predicted: 0.9, samples: 0, correct: 0, accuracy: null, sufficient: false },
        { bucket: '0.6', predicted: 0.6, samples: 0, correct: 0, accuracy: null, sufficient: false },
        { bucket: '0.3', predicted: 0.3, samples: 0, correct: 0, accuracy: null, sufficient: false },
      ],
      samples: 0,
      insufficient: true,
      overconfident: 0,
      underconfident: 0,
      accurate: 0,
    }),
    learning_session_create: ({ input }) => {
      const id = nextId('session')
      const session = {
        id,
        kind: input.kind,
        bookId: input.bookId ?? null,
        entityId: input.entityId ?? null,
        status: 'active',
        draft: '',
        rubricVersion: input.rubricVersion ?? 1,
        promptVersion: input.promptVersion ?? 1,
        model: input.model ?? null,
        outputPath: null,
        coverage: {},
        createdAt: Date.now(),
        updatedAt: Date.now(),
        completedAt: null,
        turns: [],
      }
      model.sessions[id] = session
      model.sessionTurns[id] = []
      return session
    },
    learning_session_get: ({ sessionId }) => {
      const session = model.sessions[sessionId]
      if (!session) return null
      return { ...session, turns: model.sessionTurns[sessionId] || [] }
    },
    learning_session_update: ({ input }) => {
      const session = model.sessions[input.sessionId]
      if (!session) throw new Error('学习会话不存在')
      for (const key of ['status', 'draft', 'model', 'outputPath', 'coverage']) {
        if (input[key] !== undefined) session[key] = input[key]
      }
      session.updatedAt = Date.now()
      if (session.status === 'completed') session.completedAt = Date.now()
      return { ...session, turns: model.sessionTurns[session.id] || [] }
    },
    learning_turn_append: ({ input }) => {
      const turn = {
        id: nextId('turn'),
        role: input.role,
        content: input.content,
        dimension: input.dimension ?? null,
        confidence: input.confidence ?? null,
        createdAt: Date.now(),
      }
      const list = model.sessionTurns[input.sessionId] || (model.sessionTurns[input.sessionId] = [])
      list.push(turn)
      return turn
    },
    learning_chapter_check_get: ({ bookId, chapterId }) =>
      model.chapterChecks[`${bookId}:${chapterId}`] || null,
    learning_chapter_check_set: ({ input }) => {
      const key = `${input.bookId}:${input.chapterId}`
      const row = model.chapterChecks[key] || {
        id: nextId('check'),
        bookId: input.bookId,
        chapterId: input.chapterId,
        attemptId: null,
        status: 'pending',
        createdAt: Date.now(),
        shownAt: null,
        skippedAt: null,
        completedAt: null,
      }
      row.status = input.status
      row.attemptId = input.attemptId ?? row.attemptId
      if (input.status === 'shown') row.shownAt = Date.now()
      if (input.status === 'skipped') row.skippedAt = Date.now()
      if (input.status === 'completed') row.completedAt = Date.now()
      model.chapterChecks[key] = row
      return row
    },
    learning_report_save: ({ input }) => {
      const row = {
        id: nextId('report'),
        bookId: input.bookId,
        kind: input.kind,
        path: input.path,
        version: model.reports.filter((item) => item.path === input.path).length + 1,
        stats: input.stats || {},
        createdAt: Date.now(),
      }
      model.reports.push(row)
      return row
    },
    learning_report_list: ({ bookId }) =>
      model.reports.filter((item) => item.bookId === bookId),
    learning_output_write: ({ relativePath, content }) => {
      const path = `/mock/output/${relativePath}`
      files[path] = content
      return path
    },
    learning_wiki_update: ({ bookId, path, content }) => {
      handlers.write_wiki_file({ bookId, path, content })
      return { path, bytes: content.length, auditId: nextId('audit') }
    },
    learning_note_save: ({ bookId, cfi, quote, note, chapter, section, fraction }) => {
      const annotation = handlers.add_annotation({
        bookId,
        cfi,
        quote,
        note,
        chapter: chapter ?? null,
        section: section ?? 0,
        fraction: fraction ?? 0,
        kind: 'highlight',
        style: 'highlight',
        color: 'yellow',
      })
      return { annotationId: annotation.id, auditId: nextId('audit') }
    },
    learning_compile_start: ({ bookId }) => {
      const jobId = nextId('compile')
      model.compileJobs = [
        {
          id: jobId,
          bookId,
          status: 'completed',
          stage: 'wiki',
          progress: 100,
          costEstimate: 0.02,
          costActual: 0.02,
          version: 1,
          checkpoint: null,
          error: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
        ...model.compileJobs,
      ]
      return { jobId, version: 1, auditId: nextId('audit') }
    },
    learning_stats: ({ bookId }) => {
      const books = bookId ? [bookId] : withProgress().map((book) => book.id)
      const entities = books.flatMap((id) => ensureEntities(id))
      const rows = entities.map((entity) => ({ entity, row: masteryRowOf(entity) }))
      const due = books.flatMap((id) => reviewRowOf(id)).filter((item) => item.dueAt <= Date.now()).length
      const weakItems = rows
        .filter(({ row }) => row.state === 'weak' || row.state === 'learning')
        .map(({ entity, row }) => ({
          entityId: entity.id,
          name: entity.name,
          value: row.value,
          state: row.state,
        }))
      return {
        bookId,
        total: rows.length,
        mastered: rows.filter(({ row }) => row.state === 'mastered').length,
        learning: rows.filter(({ row }) => row.state === 'learning').length,
        weak: rows.filter(({ row }) => row.state === 'weak').length,
        untested: rows.filter(({ row }) => row.state === 'untested').length,
        due,
        reviewed: model.answers.length,
        retention: null,
        weakItems,
      }
    },
    learning_attention_summary: ({ bookId }) => {
      const books = bookId ? [bookId] : withProgress().map((book) => book.id)
      return books.map((id) => {
        const due = reviewRowOf(id).filter((item) => item.dueAt <= Date.now()).length
        const pendingChecks = Object.values(model.chapterChecks).filter(
          (item) => item.bookId === id && item.status === 'pending',
        ).length
        return {
          bookId: id,
          title: bookById(id)?.title || id,
          due,
          pendingChecks,
          firstPendingChapterId: ensureChapters(id)[0]?.id ?? null,
        }
      })
    },
    learning_quiz_quality: ({ bookId }) => {
      const questions = bookId
        ? quizQuestionsOf(bookId)
        : withProgress().flatMap((book) => quizQuestionsOf(book.id))
      const approved = questions.filter((item) => item.status === 'approved').length
      const retired = questions.filter((item) => item.status === 'retired').length
      const answered = model.answers.length
      return {
        total: questions.length,
        approved,
        retired,
        sourceless: questions.filter((item) => item.sourceCfis.length === 0).length,
        avgSources: questions.length
          ? questions.reduce((sum, item) => sum + item.sourceCfis.length, 0) / questions.length
          : 0,
        accepted: questions.length,
        discarded: 0,
        discardRate: 0,
        answered,
        lowConfidence: model.answers.filter((item) => (item.confidence ?? 1) < 0.5).length,
        lowConfidenceRate: answered
          ? model.answers.filter((item) => (item.confidence ?? 1) < 0.5).length / answered
          : null,
      }
    },
    learning_export: () => ({
      exportedAt: Date.now(),
      books: withProgress(),
      annotations: state.annotations,
      bookmarks: state.bookmarks,
      mastery: model.mastery,
      evidence: model.evidence,
      review: model.review,
      reports: model.reports,
    }),
  })

  // ---------- 助手 / AI / 嵌入 / 本机模型 ----------
  const aiLedgerUsage = () => {
    const dayStart = new Date()
    dayStart.setHours(0, 0, 0, 0)
    const monthStart = new Date(dayStart.getFullYear(), dayStart.getMonth(), 1)
    const today = model.aiLedger.filter((entry) => entry.createdAt >= dayStart.getTime())
    const month = model.aiLedger.filter((entry) => entry.createdAt >= monthStart.getTime())
    return {
      spentTodayCny: today.reduce((sum, entry) => sum + (entry.costCny || 0), 0),
      spentMonthCny: month.reduce((sum, entry) => sum + (entry.costCny || 0), 0),
      requestsToday: today.length,
      requestsMonth: month.length,
    }
  }

  const embeddingStatus = () => {
    const row = model.embedding
    const modelId = row.provider === 'ollama' ? 'embeddinggemma-2:270m-nvfp4-text' : 'multilingual-e5-small'
    return {
      provider: row.provider,
      enabled: row.enabled,
      consent: row.consent,
      consentVersion: 1,
      modelId,
      version: `${modelId}@1.0.0`,
      dim: 384,
      modelVersion: `${modelId}@1.0.0`,
      installed: row.installed,
      installedBytes: row.installed ? 120_000_000 : 0,
      totalBytes: 120_000_000,
      downloading: row.downloading,
      indexing: row.indexing,
      ollamaRunning: row.ollamaRunning,
      ollamaModels: row.ollamaModels,
    }
  }

  // 与 Rust 侧 MODEL_FILES 的总字节数一致（model_quantized.onnx + tokenizer.json）。
  const RERANK_TOTAL_BYTES = 296_399_156
  const rerankStatus = () => ({
    modelId: 'bge-reranker-base',
    installed: model.rerank.installed,
    installedBytes: model.rerank.installed ? RERANK_TOTAL_BYTES : 0,
    totalBytes: RERANK_TOTAL_BYTES,
    downloading: model.rerank.downloading,
  })

  const cloudProviderStatus = (connected) => ({
    configured: connected,
    connected,
    account: connected ? 'mock@example.com' : null,
  })

  const cloudStatus = () => ({
    // 浏览器壳没有系统钥匙串；mock 用内存代替，保证网盘授权链路能走完。
    keychain: true,
    baidu: cloudProviderStatus(Boolean(model.cloudSources.some((item) => item.provider === 'baidu'))),
    gdrive: cloudProviderStatus(Boolean(model.cloudSources.some((item) => item.provider === 'google'))),
  })

  Object.assign(handlers, {
    assistant_session_ensure: ({ id, scope, bookId, title }) =>
      ensureAssistantSession({ id, scope, bookId, title }),
    assistant_message_append: ({ message }) => {
      const list = model.assistantMessages[message.sessionId] || (model.assistantMessages[message.sessionId] = [])
      const row = {
        ...message,
        id: message.id || nextId('msg'),
        createdAt: Date.now(),
      }
      list.push(row)
      return row
    },
    assistant_messages_list: ({ sessionId, limit }) => {
      const list = model.assistantMessages[sessionId] || []
      return limit ? list.slice(-limit) : list
    },
    assistant_session_mode_state_get: ({ sessionId }) => model.assistantModes[sessionId] ?? null,
    assistant_episode_get: ({ sessionId }) => model.assistantEpisodes[sessionId] ?? null,
    assistant_episode_upsert: ({ episode }) => {
      model.assistantEpisodes[episode.sessionId] = { ...episode }
      return model.assistantEpisodes[episode.sessionId]
    },
    assistant_memories_list: ({ scope, bookId, limit }) => Object.values(model.assistantMemories)
      .filter((row) => row.status === 'active' && row.scope === scope && (row.bookId ?? null) === (bookId ?? null))
      .slice(0, limit ?? 20),
    assistant_memories_list_deleted: ({ scope, bookId, limit }) => Object.values(model.assistantMemories)
      .filter((row) => row.status === 'deleted' && row.scope === scope && (row.bookId ?? null) === (bookId ?? null))
      .slice(0, limit ?? 50),
    assistant_memory_upsert: ({ memory }) => {
      const previous = model.assistantMemories[memory.id]
      const row = { ...memory, status: previous?.status || 'active', lastUsedAt: previous?.lastUsedAt ?? null, useCount: previous?.useCount ?? 0 }
      model.assistantMemories[memory.id] = row
      return row
    },
    assistant_memory_delete: ({ id }) => {
      const row = model.assistantMemories[id]
      if (row) {
        row.status = 'deleted'
        if (row.sourceSessionId) delete model.assistantEpisodes[row.sourceSessionId]
      }
      return null
    },
    assistant_memories_touch: ({ ids, now }) => {
      let changed = 0
      for (const id of ids) {
        const row = model.assistantMemories[id]
        if (row?.status !== 'active') continue
        row.lastUsedAt = now
        row.useCount++
        changed++
      }
      return changed
    },
    assistant_memories_archive: ({ before, maxUse }) => {
      let changed = 0
      for (const row of Object.values(model.assistantMemories)) {
        if (row.status !== 'active' || row.useCount > maxUse || (row.lastUsedAt ?? row.createdAt) >= before) continue
        row.status = 'archived'
        changed++
      }
      return changed
    },
    assistant_consolidation_enqueue: (input) => {
      model.consolidationJobs[input.sessionId] = { ...input, attempts: 0, lastError: null, updatedAt: Date.now() }
      return null
    },
    assistant_consolidation_due: ({ now, limit }) => Object.values(model.consolidationJobs)
      .filter((row) => row.dueAt <= now && row.attempts < 3)
      .sort((a, b) => a.dueAt - b.dueAt).slice(0, limit ?? 5),
    assistant_consolidation_finish: ({ sessionId }) => {
      delete model.consolidationJobs[sessionId]
      return null
    },
    assistant_consolidation_retry: ({ sessionId, error, retryAt }) => {
      const row = model.consolidationJobs[sessionId]
      if (row) { row.attempts++; row.lastError = error; row.dueAt = retryAt; row.updatedAt = Date.now() }
      return null
    },
    assistant_consolidation_stats: () => {
      const rows = Object.values(model.consolidationJobs)
      return { pending: rows.filter((row) => row.attempts < 3).length, failed: rows.filter((row) => row.attempts >= 3).length, lastError: rows.find((row) => row.lastError)?.lastError ?? null }
    },
    assistant_session_mode_state_set: ({ sessionId, modeStateJson }) => {
      model.assistantModes[sessionId] = modeStateJson
      return null
    },
    ai_status: () => ({
      enabled: true,
      providers: ['bailian', 'ark', 'ollama-local'],
      offline: false,
    }),
    ai_cli_detect: () => [{ cli: 'codex', path: '/usr/local/bin/codex', version: '0.170.0' }],
    ai_cli_run: ({ instruction }) => instruction.includes('知识点')
      ? '{"points":[{"concept":"主动回忆","explanation":"用自己的话复述原文。","evidence":"S1"}]}'
      : '示例结果 [S1]',
    ai_cli_cancel: () => null,
    ai_key_set: ({ provider, key }) => {
      model.aiKeys[provider] = key
      return null
    },
    ai_key_get: ({ provider }) => model.aiKeys[provider] ?? null,
    ai_key_has: ({ provider }) => Boolean(model.aiKeys[provider]),
    ai_key_delete: ({ provider }) => {
      const existed = Boolean(model.aiKeys[provider])
      delete model.aiKeys[provider]
      return existed
    },
    ai_ledger_usage: () => aiLedgerUsage(),
    record_ai_ledger: ({ entry }) => {
      model.aiLedger.push({ ...entry, createdAt: entry.createdAt ?? Date.now() })
      return null
    },
    ai_budget_reserve: ({ input }) => {
      const reservations = (model.aiReservations ??= [])
      const existing = reservations.find((row) => row.id === input?.id)
      if (existing) return existing
      const limit = input?.dailyLimit ?? 0
      if (limit > 0 && aiLedgerUsage().requestsToday >= limit) {
        throw new Error('BUDGET_EXCEEDED: 今日模型调用次数不足')
      }
      const now = Date.now()
      const row = {
        id: input.id,
        owner: input.owner ?? 'app',
        task: input.task,
        provider: input.provider,
        model: input.model,
        status: 'reserved',
        estimatedCalls: input.estimatedCalls ?? 1,
        requestsToday: aiLedgerUsage().requestsToday + 1,
        dailyLimit: limit,
        createdAt: now,
        expiresAt: now + (input.ttlMs ?? 600000),
      }
      reservations.push(row)
      return row
    },
    ai_budget_settle: ({ reservationId, entry, usageKnown }) => {
      const row = (model.aiReservations ?? []).find((item) => item.id === reservationId)
      if (!row) throw new Error('预算预留不存在')
      if (row.status === 'settled') return false
      row.status = 'settled'
      model.aiLedger.push({
        ...entry,
        createdAt: entry.createdAt ?? Date.now(),
        usageKnown: usageKnown !== false,
      })
      return true
    },
    ai_budget_release: ({ reservationId }) => {
      const row = (model.aiReservations ?? []).find((item) => item.id === reservationId)
      if (!row || row.status !== 'reserved') return false
      row.status = 'released'
      return true
    },
    embedding_status: () => embeddingStatus(),
    embedding_set_provider: ({ provider, model: modelId }) => {
      model.embedding.provider = provider
      model.embedding.model = modelId ?? null
      return embeddingStatus()
    },
    embedding_set_enabled: ({ enabled, consent }) => {
      model.embedding.enabled = enabled
      if (consent) model.embedding.consent = consent
      return embeddingStatus()
    },
    embedding_download: ({ consent }) => {
      if (consent) model.embedding.consent = consent
      model.embedding.installed = true
      model.embedding.downloading = false
      return embeddingStatus()
    },
    embedding_cancel: () => {
      const wasDownloading = model.embedding.downloading
      model.embedding.downloading = false
      return wasDownloading
    },
    embedding_delete: () => {
      model.embedding.installed = false
      model.embedding.enabled = false
      model.embedding.consent = 0
      return embeddingStatus()
    },
    embedding_index_book: ({ bookId }) => {
      const booksList = bookId ? [bookId] : withProgress().map((book) => book.id)
      return booksList.reduce((sum, id) => sum + ensureChapters(id).length * 2, 0)
    },
    embedding_query_vector: () => null,
    rerank_status: () => rerankStatus(),
    rerank_download: ({ consent }) => {
      if (!consent || consent < 1) throw new Error('请先阅读并同意模型下载说明')
      model.rerank.consent = consent
      model.rerank.installed = true
      model.rerank.downloading = false
      return rerankStatus()
    },
    rerank_cancel: () => {
      const wasDownloading = model.rerank.downloading
      model.rerank.downloading = false
      return wasDownloading
    },
    rerank_delete: () => {
      if (model.rerank.downloading) throw new Error('请先取消正在进行的下载')
      model.rerank.installed = false
      model.rerank.consent = 0
      return rerankStatus()
    },
    rerank_scores: ({ text, documents }) => {
      const list = Array.isArray(documents) ? documents : []
      if (!String(text || '').trim() || list.length === 0) return []
      if (!model.rerank.installed) return null
      return list.map((_, index) => Math.max(0, 1 - index * 0.1))
    },
    system_resources: () => ({
      platform: 'macos',
      arch: 'aarch64',
      totalMemoryBytes: 16 * 1024 * 1024 * 1024,
      freeDiskBytes: 120 * 1024 * 1024 * 1024,
      homeDir: '/mock/home',
    }),
    ollama_install_info: () => ({
      platform: 'macos',
      command: 'brew install ollama',
      requiresAdmin: false,
    }),
    ollama_install: () => 'ollama 已就绪（mock）',
    ollama_start: () => null,
    unsloth_status: () => ({ installSupported: true, installed: Boolean(dialog.unslothInstalled), running: Boolean(dialog.unslothRunning) }),
    unsloth_install: () => { dialog.unslothInstalled = true },
    unsloth_start: () => { dialog.unslothRunning = true },
    cloud_status: () => cloudStatus(),
    cloud_share_parse: ({ text }) => {
      const provider = /baidu|pan\.baidu/i.test(text)
        ? 'baidu'
        : /google|drive\.google/i.test(text)
          ? 'google'
          : 'direct'
      return {
        provider,
        providerLabel: provider === 'baidu' ? '百度网盘' : provider === 'google' ? 'Google Drive' : '直链',
        kind: /folder|目录/i.test(text) ? 'folder' : 'file',
        remoteId: 'mock-remote-1',
        fileName: '共享书.epub',
        format: 'epub',
        openUrl: text,
        shareUrl: text,
        password: null,
        directFetch: provider === 'direct',
        note: null,
        steps: [],
      }
    },
    cloud_baidu_save_app: () => {
      model.cloudSources.push({ bookId: '', provider: 'baidu', remoteId: null, remoteName: '', account: null, sourceUrl: null, importedAt: Date.now() })
      return cloudStatus()
    },
    cloud_baidu_auth_url: () => 'https://openapi.baidu.com/oauth/2.0/authorize?client_id=mock',
    cloud_baidu_login: () => cloudStatus(),
    cloud_baidu_list: () =>
      model.cloudSources.some((item) => item.provider === 'baidu')
        ? [{ fsId: 1, name: '共享书.epub', path: '/apps/共享书.epub', size: 1024, modifiedAt: Date.now() }]
        : [],
    cloud_baidu_forget: () => {
      model.cloudSources = model.cloudSources.filter((item) => item.provider !== 'baidu')
      return null
    },
    cloud_gdrive_save_client: () => cloudStatus(),
    cloud_gdrive_login: () => cloudStatus(),
    cloud_gdrive_forget: () => {
      model.cloudSources = model.cloudSources.filter((item) => item.provider !== 'google')
      return null
    },
    cloud_open_link: () => null,
    cloud_import_start: ({ request }) => {
      const id = nextId('cloud')
      const name = request?.name || request?.link?.split('/').pop() || '云盘书籍.epub'
      const book = createMockBook(name.replace(/\.[^.]+$/, ''), 'epub')
      const job = {
        id,
        provider: request?.kind === 'baidu' ? 'baidu' : request?.kind === 'gdrive' ? 'google' : 'direct',
        stage: 'done',
        message: '已导入',
        fileName: name,
        downloaded: 1024,
        total: 1024,
        bookId: book.id,
        bookTitle: book.title,
        error: null,
      }
      model.cloudJobs[id] = job
      model.cloudSources.push({
        bookId: book.id,
        provider: job.provider,
        remoteId: request?.fsId?.toString() || null,
        remoteName: name,
        account: 'mock@example.com',
        sourceUrl: request?.link || request?.shareUrl || null,
        importedAt: Date.now(),
      })
      return job
    },
    cloud_job_get: ({ id }) => model.cloudJobs[id] ?? null,
    cloud_job_cancel: ({ id }) => {
      const job = model.cloudJobs[id]
      if (!job) return false
      job.stage = 'cancelled'
      return true
    },
    cloud_book_sources: () => model.cloudSources.filter((item) => item.bookId),
    checkpoint_put: ({ checkpoint }) => {
      const key = `${checkpoint.threadId}:${checkpoint.checkpointNs}:${checkpoint.checkpointId}`
      model.checkpoints[key] = checkpoint
      return null
    },
    checkpoint_get: ({ threadId, checkpointNs, checkpointId }) =>
      model.checkpoints[`${threadId}:${checkpointNs}:${checkpointId}`] ?? null,
    checkpoint_latest: ({ threadId, checkpointNs }) => {
      const rows = Object.values(model.checkpoints).filter(
        (item) => item.threadId === threadId && item.checkpointNs === checkpointNs,
      )
      return rows.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0] ?? null
    },
    checkpoint_list: ({ threadId, checkpointNs, limit }) =>
      Object.values(model.checkpoints)
        .filter((item) => item.threadId === threadId && item.checkpointNs === checkpointNs)
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .slice(0, limit ?? 20),
    checkpoint_put_write: ({ write }) => {
      const key = `${write.threadId}:${write.checkpointNs}:${write.checkpointId}`
      const list = model.checkpointWrites[key] || (model.checkpointWrites[key] = [])
      list.push(write)
      return null
    },
    checkpoint_list_writes: ({ threadId, checkpointNs, checkpointId }) =>
      model.checkpointWrites[`${threadId}:${checkpointNs}:${checkpointId}`] || [],
    checkpoint_delete_thread: ({ threadId }) => {
      for (const key of Object.keys(model.checkpoints)) {
        if (key.startsWith(`${threadId}:`)) delete model.checkpoints[key]
      }
      for (const key of Object.keys(model.checkpointWrites)) {
        if (key.startsWith(`${threadId}:`)) delete model.checkpointWrites[key]
      }
      return null
    },
    plugin_list_installed: () => model.plugins,
    plugin_inspect_zip: ({ path }) => ({
      requestId: nextId('pkg'),
      manifest: {
        id: 'mock.plugin',
        name: '示例插件',
        version: '1.0.0',
        apiVersion: 1,
        entry: 'index.js',
        execution: 'sandbox',
        platforms: ['desktop'],
        permissions: { required: [], optional: [] },
        resources: [],
      },
      manifestSha256: 'sha-manifest',
      packageSha256: 'sha-package',
      packageBytes: 1024,
      totalBytes: 2048,
      fileCount: 2,
      createdAt: Date.now(),
      path,
    }),
    plugin_commit_zip: ({ inspected }) => {
      const plugin = {
        id: inspected.manifest.id,
        version: inspected.manifest.version,
        previousVersion: null,
        name: inspected.manifest.name,
        packageName: null,
        execution: inspected.manifest.execution || 'sandbox',
        platforms: inspected.manifest.platforms || ['desktop'],
        entry: inspected.manifest.entry || null,
        permissions: inspected.manifest.permissions || { required: [], optional: [] },
        resources: [],
        root: `/mock/plugins/${inspected.manifest.id}`,
        source: null,
        installedAt: new Date().toISOString(),
        trustTier: 'local',
        error: null,
      }
      model.plugins = [...model.plugins.filter((item) => item.id !== plugin.id), plugin]
      return plugin
    },
    plugin_cancel_staging: () => null,
    plugin_uninstall: ({ id }) => {
      model.plugins = model.plugins.filter((item) => item.id !== id)
      return null
    },
    plugin_manual_install_allowed: () => true,
    plugin_orphan_data: () => [],
    plugin_delete_orphan_data: () => null,
    plugin_rollback: ({ id }) => {
      const plugin = model.plugins.find((item) => item.id === id)
      if (!plugin) throw new Error('插件未安装')
      return plugin
    },
    plugin_read_manifest: ({ id }) => {
      const plugin = model.plugins.find((item) => item.id === id)
      if (!plugin) throw new Error('插件未安装')
      if (seededPluginManifests.has(id)) return seededPluginManifests.get(id)
      return {
        id: plugin.id,
        name: plugin.name,
        version: plugin.version,
        apiVersion: 1,
        entry: plugin.entry,
        execution: plugin.execution,
        platforms: plugin.platforms,
        permissions: plugin.permissions,
        resources: plugin.resources,
      }
    },
    plugin_storage_get: ({ pluginId, key }) =>
      model.pluginStorage[`${pluginId}:${key}`] ?? null,
    plugin_storage_set: ({ pluginId, key, value }) => {
      model.pluginStorage[`${pluginId}:${key}`] = value
      return null
    },
    plugin_storage_remove: ({ pluginId, key }) => {
      const existed = `${pluginId}:${key}` in model.pluginStorage
      delete model.pluginStorage[`${pluginId}:${key}`]
      return existed
    },
    plugin_store_info: ({ pluginId }) => ({
      pluginId,
      path: `/mock/plugins/${pluginId}/store.sqlite3`,
      schemaVersion: 1,
      expectedSchemaVersion: null,
      quotaBytes: 10 * 1024 * 1024,
      sizeBytes: 0,
      tables: [],
    }),
    plugin_store_exec: ({ pluginId, sql }) => {
      const tables = model.pluginTables[pluginId] || (model.pluginTables[pluginId] = [])
      const create = /create\s+table\s+(?:if\s+not\s+exists\s+)?["']?([\w.-]+)/i.exec(sql || '')
      if (create && !tables.includes(create[1])) tables.push(create[1])
      return { changes: create ? 0 : 1, lastInsertRowid: 1 }
    },
    plugin_store_query: ({ pluginId, sql }) => {
      const tables = model.pluginTables[pluginId] || []
      const table = /from\s+["']?([\w.-]+)/i.exec(sql || '')?.[1]
      return {
        columns: table && tables.includes(table) ? ['value'] : [],
        rows: [],
        truncated: false,
      }
    },
    plugin_store_batch: ({ statements }) =>
      (statements || []).map(() => ({ changes: 1, lastInsertRowid: 1 })),
    translation_cache_lookup: ({ query }) => {
      const key = [
        query.bookId ?? '',
        query.sectionIndex,
        query.paragraphId,
        query.sourceHash,
        query.targetLang,
        query.provider,
        query.model ?? '',
        query.promptVersion,
        query.glossaryVersion,
      ].join('|')
      return model.translationCache[key]?.result ?? null
    },
    translation_cache_store: ({ entry }) => {
      const key = [
        entry.bookId ?? '',
        entry.sectionIndex,
        entry.paragraphId,
        entry.sourceHash,
        entry.targetLang,
        entry.provider,
        entry.model ?? '',
        entry.promptVersion,
        entry.glossaryVersion,
      ].join('|')
      model.translationCache[key] = {
        result: {
          translatedText: entry.translatedText,
          provider: entry.provider,
          model: entry.model ?? null,
          createdAt: Date.now(),
        },
        paragraphId: entry.paragraphId,
        sourceHash: entry.sourceHash,
      }
      return null
    },
    translation_cache_section: ({ query }) =>
      Object.values(model.translationCache)
        .filter((item) => item.result.provider === query.provider)
        .map((item) => ({
          paragraphId: item.paragraphId,
          sourceHash: item.sourceHash,
          translatedText: item.result.translatedText,
        })),
    translation_chapter_status_get: ({ bookId, sectionIndex, targetLang, provider }) =>
      model.translationStatus[`${bookId}:${sectionIndex}:${targetLang}:${provider}`] ?? null,
    translation_chapter_status_set: ({ bookId, sectionIndex, targetLang, provider, status }) => {
      model.translationStatus[`${bookId}:${sectionIndex}:${targetLang}:${provider}`] = status
      return null
    },
    clear_translation_cache: ({ bookId }) => {
      let count = 0
      for (const [key, value] of Object.entries(model.translationCache)) {
        if (!bookId || key.startsWith(`${bookId}|`)) {
          delete model.translationCache[key]
          count += 1
        }
      }
      return count
    },
  })

  // 11-12/11-13 新增面：运行 trace、检索评测、助手过程数据、学习记录托管、git/local 插件来源。
  // 补齐前这些命令在 mock 站点上直接抛「未实现命令」，观测分区与新界面无法走查。
  const traceModel = {
    runtime: [
      {
        id: 'rt-1',
        kind: 'ai',
        runId: 'run-1',
        pluginId: null,
        providerId: 'bailian',
        slot: 'assistant.chat',
        method: 'streamText',
        task: 'qa',
        model: 'qwen-plus',
        status: 'ok',
        durationMs: 1840,
        inputTokens: 1200,
        outputTokens: 320,
        error: null,
        createdAt: Date.now() - 60_000,
      },
      {
        id: 'rt-2',
        kind: 'retrieval',
        runId: 'run-1',
        pluginId: null,
        providerId: null,
        slot: 'retrieval.search',
        method: 'search',
        task: null,
        model: null,
        status: 'ok',
        durationMs: 96,
        inputTokens: null,
        outputTokens: null,
        error: null,
        createdAt: Date.now() - 55_000,
      },
      {
        id: 'rt-3',
        kind: 'plugin',
        runId: null,
        pluginId: 'mock.plugin',
        providerId: null,
        slot: 'retrieval.provider',
        method: 'candidates',
        task: null,
        model: null,
        status: 'error',
        durationMs: 210,
        inputTokens: null,
        outputTokens: null,
        error: '插件返回非法候选：缺少 provenance',
        createdAt: Date.now() - 30_000,
      },
    ],
    evalRuns: [
      {
        id: 'ev-1',
        suite: 'retrieval',
        caseId: 'case-1',
        query: '刻意练习与间隔重复',
        metricsJson: JSON.stringify({ recall: 0.75, precision: 0.6, mrr: 0.5 }),
        createdAt: Date.now() - 120_000,
      },
    ],
    assistantRuns: [
      {
        id: 'ar-1',
        traceId: 'trace-1',
        sessionId: 'sess-1',
        scope: 'book',
        mode: 'qa',
        provider: 'bailian',
        model: 'qwen-plus',
        promptVersion: 'v3',
        appVersion: '0.1.0',
        status: 'completed',
        finishReason: 'stop',
        stepCount: 3,
        modelCalls: 2,
        toolCalls: 1,
        inputTokens: 1200,
        outputTokens: 320,
        costCny: 0.012,
        contextChars: 4200,
        needsRecall: 1,
        recallAttempts: 1,
        recallFinalPassages: 4,
        recallFinalWindow: 'chapter',
        citationCount: 2,
        recallMs: 96,
        recallChars: 1800,
        durationMs: 1840,
        errorMessage: null,
        startedAt: Date.now() - 60_000,
        endedAt: Date.now() - 58_000,
        lastEventAt: Date.now() - 58_000,
      },
    ],
    assistantEvents: [
      {
        runId: 'ar-1',
        seq: 1,
        ts: Date.now() - 60_000,
        eventType: 'recall.start',
        spanId: 's1',
        parentSpanId: null,
        payloadJson: JSON.stringify({ query: '刻意练习' }),
        payloadBytes: 24,
      },
    ],
    assistantFeedback: [],
    datasets: {},
    learningRecords: [],
    artifactProposals: [],
    artifacts: [],
    artifactEvents: [],
  }

  const installedFromManifest = (manifest, root) => ({
    id: manifest.id,
    version: manifest.version,
    previousVersion: null,
    name: manifest.name,
    packageName: null,
    execution: manifest.execution || 'sandbox',
    platforms: manifest.platforms || ['desktop'],
    entry: manifest.entry || null,
    permissions: manifest.permissions || { required: [], optional: [] },
    resources: [],
    root,
    source: null,
    installedAt: new Date().toISOString(),
    trustTier: 'local',
    error: null,
  })

  const mockManifest = {
    id: 'mock.plugin',
    name: '示例插件',
    version: '1.0.0',
    apiVersion: 1,
    entry: 'index.js',
    execution: 'sandbox',
    platforms: ['desktop'],
    permissions: { required: [], optional: [] },
    resources: [],
  }

  Object.assign(handlers, {
    runtime_trace_record: ({ entry }) => {
      traceModel.runtime.push({ ...entry, createdAt: entry?.createdAt ?? Date.now() })
      return null
    },
    runtime_trace_list: ({ kind, limit }) =>
      traceModel.runtime
        .filter((item) => !kind || item.kind === kind)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, limit ?? 100),
    runtime_trace_clear: ({ kind }) => {
      const before = traceModel.runtime.length
      traceModel.runtime = traceModel.runtime.filter((item) => kind && item.kind !== kind)
      return before - traceModel.runtime.length
    },
    eval_run_record: ({ run }) => {
      traceModel.evalRuns.push({ ...run, createdAt: run?.createdAt ?? Date.now() })
      return null
    },
    eval_run_list: ({ suite, limit }) =>
      traceModel.evalRuns
        .filter((item) => !suite || item.suite === suite)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, limit ?? 100),
    assistant_trace_list: ({ status, limit }) =>
      traceModel.assistantRuns
        .filter((item) => !status || item.status === status)
        .sort((a, b) => b.startedAt - a.startedAt)
        .slice(0, limit ?? 100),
    assistant_trace_get: ({ runId }) => {
      const run = traceModel.assistantRuns.find((item) => item.id === runId)
      if (!run) return null
      return {
        run,
        events: traceModel.assistantEvents.filter((item) => item.runId === runId),
        feedback: traceModel.assistantFeedback.filter((item) => item.runId === runId),
      }
    },
    assistant_trace_feedback: ({ feedback }) => {
      traceModel.assistantFeedback.push({ ...feedback, createdAt: feedback?.createdAt ?? Date.now() })
      return null
    },
    assistant_trace_export: ({ status, limit }) =>
      traceModel.assistantRuns
        .filter((item) => !status || item.status === status)
        .slice(0, limit ?? 100)
        .map((item) => JSON.stringify(item))
        .join('\n'),
    assistant_trace_clear: ({ beforeMs }) => {
      const before = traceModel.assistantRuns.length
      traceModel.assistantRuns = traceModel.assistantRuns.filter((item) => item.startedAt >= beforeMs)
      return before - traceModel.assistantRuns.length
    },
    plugin_dataset_register: ({ pluginId, datasets }) => {
      traceModel.datasets[pluginId] = datasets || []
      return null
    },
    learning_record_upsert: ({ record }) => {
      const now = Date.now()
      const existing = traceModel.learningRecords.find(
        (item) =>
          item.pluginId === record.pluginId &&
          item.datasetId === record.datasetId &&
          item.id === record.id,
      )
      const row = {
        ...record,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      }
      traceModel.learningRecords = [
        ...traceModel.learningRecords.filter((item) => item !== existing),
        row,
      ]
      return row
    },
    learning_record_list: ({ pluginId, datasetId, scope, ownerId, limit }) =>
      traceModel.learningRecords
        .filter(
          (item) =>
            item.pluginId === pluginId &&
            item.datasetId === datasetId &&
            (!scope || item.scope === scope) &&
            (!ownerId || item.ownerId === ownerId),
        )
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, limit ?? 100),
    learning_record_get: ({ pluginId, datasetId, id }) =>
      traceModel.learningRecords.find(
        (item) =>
          item.pluginId === pluginId && item.datasetId === datasetId && item.id === id,
      ) ?? null,
    learning_record_delete: ({ pluginId, datasetId, id }) => {
      const before = traceModel.learningRecords.length
      traceModel.learningRecords = traceModel.learningRecords.filter(
        (item) => !(item.pluginId === pluginId && item.datasetId === datasetId && item.id === id),
      )
      return traceModel.learningRecords.length < before
    },
    learning_records_export: ({ pluginId, datasetId }) => ({
      pluginId,
      datasetId: datasetId ?? null,
      exportedAt: Date.now(),
      records: traceModel.learningRecords.filter(
        (item) => item.pluginId === pluginId && (!datasetId || item.datasetId === datasetId),
      ),
    }),
    artifact_proposal_propose: ({ input }) => {
      const now = Date.now()
      const row = {
        id: nextId('prop'),
        ...input,
        contentSchemaId: input.contentSchema.id,
        contentSchemaVersion: input.contentSchema.version,
        ownerKind: input.owner.kind,
        ownerId: input.owner.id ?? null,
        evidenceRefs: input.evidenceRefs ?? [],
        skillRef: input.skillRef ?? null,
        runId: input.runId ?? null,
        inputHash: 'mock-input-hash',
        revision: '1',
        status: 'draft',
        artifactId: null,
        createdAt: now,
        updatedAt: now,
      }
      traceModel.artifactProposals.push(row)
      return row
    },
    artifact_proposal_get: ({ pluginId, id }) =>
      traceModel.artifactProposals.find(
        (item) => item.pluginId === pluginId && item.id === id,
      ) ?? null,
    artifact_proposal_list: ({ pluginId, statuses, limit }) =>
      traceModel.artifactProposals
        .filter(
          (item) =>
            (!pluginId || item.pluginId === pluginId) &&
            (!statuses || statuses.length === 0 || statuses.includes(item.status)),
        )
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, limit ?? 100),
    artifact_proposal_request_commit: ({ pluginId, id, expectedRevision }) => {
      const row = traceModel.artifactProposals.find(
        (item) => item.pluginId === pluginId && item.id === id,
      )
      if (!row) throw new Error('产物草稿不存在')
      if (row.revision !== expectedRevision) throw new Error('产物草稿版本已变化，请重新读取')
      if (row.status === 'draft') row.status = 'commit_requested'
      row.updatedAt = Date.now()
      return row
    },
    artifact_proposal_commit: ({ pluginId, id, expectedRevision, inputHash }) => {
      const row = traceModel.artifactProposals.find(
        (item) => item.pluginId === pluginId && item.id === id,
      )
      if (!row) throw new Error('产物草稿不存在')
      if (row.status === 'committed') return row
      if (row.revision !== expectedRevision) throw new Error('产物草稿版本已变化，请刷新后重试')
      if (row.inputHash !== inputHash) throw new Error('产物内容已变化，确认失效')
      const now = Date.now()
      const artifact = {
        id: nextId('art'),
        kind: row.kind,
        title: row.title,
        ownerKind: row.ownerKind,
        ownerId: row.ownerId,
        revision: row.revision,
        contentSchemaId: row.contentSchemaId,
        contentSchemaVersion: row.contentSchemaVersion,
        content: row.content,
        fallbackMediaType: row.fallbackMediaType,
        fallback: row.fallback,
        provenance: {
          pluginId: row.pluginId,
          pluginVersion: row.pluginVersion,
          skillRef: row.skillRef,
          runId: row.runId,
          evidenceRefs: row.evidenceRefs,
        },
        publication: 'published',
        freshness: 'current',
        pluginId: row.pluginId,
        proposalId: row.id,
        createdAt: now,
        updatedAt: now,
      }
      traceModel.artifacts.push(artifact)
      traceModel.artifactEvents.push({ seq: traceModel.artifactEvents.length + 1, artifactId: artifact.id, proposalId: row.id, event: 'committed', reason: null, at: now })
      row.status = 'committed'
      row.artifactId = artifact.id
      row.updatedAt = now
      return row
    },
    artifact_proposal_discard: ({ pluginId, id }) => {
      const row = traceModel.artifactProposals.find(
        (item) => item.pluginId === pluginId && item.id === id,
      )
      if (!row || row.status === 'committed' || row.status === 'discarded') return false
      row.status = 'discarded'
      row.updatedAt = Date.now()
      traceModel.artifactEvents.push({ seq: traceModel.artifactEvents.length + 1, artifactId: null, proposalId: row.id, event: 'discarded', reason: null, at: row.updatedAt })
      return true
    },
    artifact_revise: ({ id, expectedRevision, fallback }) => {
      const old = traceModel.artifacts.find((row) => row.id === id && row.publication === 'published')
      if (!old) throw new Error('产物不存在或已归档')
      if (old.revision !== expectedRevision) throw new Error('产物版本已变化')
      if (!fallback?.trim()) throw new Error('产物内容不能为空')
      const row = { ...old, id: nextId('art'), revision: String(Number(old.revision) + 1), fallback,
        provenance: { ...old.provenance, editedFrom: old.id }, updatedAt: Date.now() }
      old.publication = 'archived'
      traceModel.artifacts.push(row)
      traceModel.artifactEvents.push({ seq: traceModel.artifactEvents.length + 1, artifactId: row.id, proposalId: row.proposalId, event: 'revised', reason: 'user_edit', at: row.updatedAt })
      return row
    },
    artifact_events: ({ artifactId, limit }) => {
      const ids = new Set()
      let id = artifactId
      while (id && !ids.has(id)) {
        ids.add(id)
        id = traceModel.artifacts.find((row) => row.id === id)?.provenance?.editedFrom
      }
      return traceModel.artifactEvents.filter((row) => !artifactId || ids.has(row.artifactId)).slice().reverse().slice(0, limit ?? 50)
    },
    artifact_list: ({ limit }) =>
      traceModel.artifacts
        .filter((item) => item.publication !== 'archived')
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, limit ?? 100),
    plugin_git_inspect: ({ url, gitRef }) => ({
      requestId: nextId('git'),
      url,
      gitRef: gitRef || 'HEAD',
      commit: 'mockcommit0000000000000000000000000000',
      createdAt: Date.now(),
      candidates: [
        {
          subdir: '',
          manifest: mockManifest,
          manifestSha256: 'sha-manifest',
          contentDigest: 'sha-content',
          totalBytes: 2048,
          fileCount: 2,
        },
      ],
      skipped: [],
    }),
    plugin_git_commit: ({ requestId, subdir }) => {
      const plugin = installedFromManifest(mockManifest, `/mock/plugins/${mockManifest.id}`)
      plugin.source = { kind: 'git', requestId, subdir: subdir || '' }
      model.plugins = [...model.plugins.filter((item) => item.id !== plugin.id), plugin]
      return plugin
    },
    plugin_local_inspect: ({ path }) => ({
      path,
      candidates: [
        {
          subdir: '',
          manifest: mockManifest,
          manifestSha256: 'sha-manifest',
          contentDigest: 'sha-content',
          totalBytes: 2048,
          fileCount: 2,
        },
      ],
      skipped: [],
    }),
    plugin_local_commit: ({ path, subdir }) => {
      const plugin = installedFromManifest(mockManifest, path)
      plugin.source = { kind: 'local', path, subdir: subdir || '' }
      model.plugins = [...model.plugins.filter((item) => item.id !== plugin.id), plugin]
      return plugin
    },
  })

  const callbacks = new Map()
  const eventListeners = new Map()
  let callbackSeq = 0

  window.__TAURI_INTERNALS__ = {
    convertFileSrc: (path, protocol) => `/${protocol}/${encodeURIComponent(path)}`,
    metadata: {
      currentWebview: { label: 'main' },
      currentWindow: { label: 'main' },
    },
    invoke: async (command, args) => {
      // 错误态探针：seed.failCommands 列出要失败的命令，模拟后端报错（F3 状态矩阵）。
      if (Array.isArray(SEED.failCommands) && SEED.failCommands.includes(command)) {
        throw new Error(SEED.failMessage || 'database is locked')
      }
      const handler = handlers[command]
      if (!handler) throw new Error(`mock 未实现命令：${command}`)
      return handler(args || {})
    },
    transformCallback: (callback) => {
      callbackSeq += 1
      callbacks.set(callbackSeq, callback)
      return callbackSeq
    },
    unregisterCallback: (id) => {
      callbacks.delete(id)
    },
  }

  // @tauri-apps/api 的 event 模块在 unlisten 时要求这个内部表存在。
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (event, eventId) => {
      callbacks.delete(eventId)
    },
  }

  window.__GLOSSA_DEBUG__ = {
    state,
    files,
    mockFiles,
    dialog,
    aiRequests,
    books: withProgress,
    seed: SEED,
    reset() {
      state.progress = {}
      state.bookmarks = []
      state.annotations = []
      state.covers = {}
      resetModel()
      save()
    },
    resetAll() {
      state.progress = {}
      state.bookmarks = []
      state.annotations = []
      state.covers = {}
      state.projects = []
      state.settings = {}
      state.lookupHistory = []
      resetModel()
      save()
    },
    domains() {
      return {
        wiki: model.wiki,
        entities: model.entities,
        mastery: model.mastery,
        review: model.review,
        quizzes: model.quizzes,
        sessions: model.sessions,
        domains: model.domains,
        models: model.embedding,
      }
    },
    listeners() {
      return Array.from(eventListeners.keys())
    },
    emit(event, payload) {
      const list = eventListeners.get(event) || []
      let delivered = 0
      for (const id of list) {
        const callback = callbacks.get(id)
        if (!callback) continue
        callback({ event, id, payload })
        delivered += 1
      }
      return delivered
    },
  }
})()

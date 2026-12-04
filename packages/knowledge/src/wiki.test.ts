import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BOOK_INDEX_CONCEPT_LIMIT,
  BOOK_INDEX_SECTIONS,
  CHAPTER_SECTIONS,
  CONCEPT_SECTIONS,
  GENERATED_PAGE_MARKER,
  attachGeneratedMarker,
  checkMachineViewConsistency,
  checkPageContract,
  ensurePageSections,
  isGeneratedPage,
  missingPageSections,
  renderBookIndexPage,
  renderChapterPage,
  renderConceptPage,
  shouldWriteGeneratedPage,
} from './wiki.ts'

const headingsOf = (content: string): string[] =>
  content
    .split('\n')
    .map((line) => /^##\s+(.+?)\s*$/.exec(line)?.[1].trim())
    .filter((name): name is string => Boolean(name))

const indexInput = {
  bookTitle: '系统之美',
  summary: '用系统结构解释复杂世界。',
  chapters: [
    { id: 'ch-2', index: 1, title: '第二章 反馈', summary: '反馈回路与延迟。' },
    { id: 'ch-1', index: 0, title: '第一章 系统', summary: '整体大于部分之和。' },
  ],
  concepts: [
    { id: 'concept:反馈回路', name: '反馈回路', importance: 0.9, summary: '自我强化或调节。' },
    { id: 'concept:系统思维', name: '系统思维', importance: 0.95, summary: '看关系而非孤立元素。' },
    { id: 'concept:存量', name: '存量', importance: 0.4 },
  ],
  relations: [
    {
      src: 'concept:反馈回路',
      dst: 'concept:系统思维',
      type: '支撑',
      description: '反馈让系统可被观察。',
    },
  ],
  readingTips: ['先看章节地图', '带着问题读概念页'],
  compileInfo: {
    version: 3,
    compiledAt: 1700000000000,
    depth: 'standard',
    conceptCount: 3,
    relationCount: 1,
    warnings: ['关系抽取待复核'],
  },
}

test('书首页生成器始终写出六个必备节', () => {
  const page = renderBookIndexPage(indexInput)
  assert.deepEqual(headingsOf(page), [...BOOK_INDEX_SECTIONS])
  assert.match(page, /^# 系统之美\n/)
  assert.match(page, /^> 用系统结构解释复杂世界。$/m)
  assert.ok(page.includes(GENERATED_PAGE_MARKER))
  // 章节按 index 升序，概念按重要度降序
  assert.ok(page.indexOf('第一章 系统') < page.indexOf('第二章 反馈'))
  const core = page.slice(page.indexOf('## 核心概念'), page.indexOf('## 概念关系'))
  assert.ok(core.indexOf('系统思维') < core.indexOf('反馈回路'))
  assert.match(page, /\[反馈回路\]\(concepts\/concept-反馈回路\.md\)/)
  assert.match(page, /\[第一章 系统\]\(chapters\/ch-1\.md\)/)
  assert.match(page, /编译版本：3/)
  assert.match(page, /警告：关系抽取待复核/)
  assert.deepEqual(checkPageContract('index', page).missingSections, [])
})

test('书首页空输入也保留全部必备节，核心概念有固定上限', () => {
  const empty = renderBookIndexPage({ bookTitle: '空书' })
  assert.deepEqual(headingsOf(empty), [...BOOK_INDEX_SECTIONS])
  assert.match(empty, /暂无简介/)

  const concepts = Array.from({ length: BOOK_INDEX_CONCEPT_LIMIT + 2 }, (_, index) => ({
    id: `concept:概念${index}`,
    name: `概念${index}`,
    importance: 100 - index,
  }))
  const page = renderBookIndexPage({ bookTitle: '多概念', concepts })
  const listed = headingsOf(page)
  assert.deepEqual(listed, [...BOOK_INDEX_SECTIONS])
  const core = page.slice(page.indexOf('## 核心概念'), page.indexOf('## 概念关系'))
  assert.equal(
    core.split('\n').filter((line) => line.startsWith('- ')).length,
    BOOK_INDEX_CONCEPT_LIMIT,
  )
  assert.ok(core.includes('概念0'))
  assert.ok(!core.includes(`概念${BOOK_INDEX_CONCEPT_LIMIT + 1}`))
})

test('章节页生成器始终写出五个必备节', () => {
  const page = renderChapterPage({
    id: 'ch-1',
    index: 0,
    title: '系统',
    summary: '整体大于部分之和。',
    structure: [
      { title: '整体', summary: '先看边界' },
      { title: '部分', summary: '再看元素' },
    ],
    concepts: [{ id: 'concept:系统思维', name: '系统思维', summary: '看关系' }],
    relations: [
      {
        src: 'concept:系统思维',
        dst: 'concept:反馈回路',
        srcName: '系统思维',
        dstName: '反馈回路',
        type: '支撑',
      },
    ],
    sourceCfis: ['cfi-1', 'cfi-2'],
  })
  assert.deepEqual(headingsOf(page), [...CHAPTER_SECTIONS])
  assert.match(page, /^# 第 1 章 系统$/m)
  assert.ok(page.includes(GENERATED_PAGE_MARKER))
  assert.match(page, /\.\.\/concepts\/concept-系统思维\.md/)
  assert.match(page, /- cfi-1/)
  assert.deepEqual(checkPageContract('chapter', page).missingSections, [])
})

test('章节页缺少数据时仍保留空节标题', () => {
  const page = renderChapterPage({ id: 'ch-9', index: 8, title: '第 9 章 空章' })
  assert.deepEqual(headingsOf(page), [...CHAPTER_SECTIONS])
  assert.match(page, /^# 第 9 章 空章$/m)
  assert.match(page, /## 摘要\n\n## 结构/)
})

test('概念页生成器始终写出七个必备节，跨书对照多书分栏', () => {
  const page = renderConceptPage({
    name: '反馈回路',
    definition: '输出反过来影响输入的结构。',
    aliases: ['反馈环'],
    points: ['正反馈放大', '负反馈稳定'],
    locations: [{ chapterId: 'ch-2', chapterIndex: 1, chapterTitle: '反馈', summary: '首次出现' }],
    relations: [
      { targetId: 'concept:系统思维', targetName: '系统思维', type: '属于', weight: 0.8 },
    ],
    crossBooks: [
      {
        bookTitle: '控制论',
        definition: '闭环系统中的信息回流。',
        points: ['闭环', '稳定性'],
        version: 2,
        sourceCfis: ['cfi-a'],
      },
      {
        bookTitle: '工程导论',
        definition: '用传感器修正输出。',
        version: 5,
        sourceLines: ['cfi-b（稳定页 4）'],
      },
    ],
    mastery: { state: '学习中', confidence: 0.62, lastEvidence: '答对复述题' },
    sourceCfis: ['cfi-1'],
  })
  assert.deepEqual(headingsOf(page), [...CONCEPT_SECTIONS])
  assert.match(page, /^# 反馈回路$/m)
  assert.ok(page.includes(GENERATED_PAGE_MARKER))
  assert.match(page, /别名：反馈环/)
  assert.match(page, /### 《控制论》/)
  assert.match(page, /### 《工程导论》/)
  assert.match(page, /定义：闭环系统中的信息回流。/)
  assert.match(page, /cfi-a/)
  assert.match(page, /cfi-b（稳定页 4）/)
  assert.match(page, /编译版本：2/)
  assert.match(page, /状态：学习中/)
  assert.match(page, /置信度：0\.62/)
  assert.match(page, /最近证据：答对复述题/)
  assert.deepEqual(checkPageContract('concept', page).missingSections, [])
})

test('概念页单书时保留跨书对照节并显示暂无其他书', () => {
  const page = renderConceptPage({ name: '存量', definition: '系统状态的积累。' })
  assert.deepEqual(headingsOf(page), [...CONCEPT_SECTIONS])
  const cross = page.slice(page.indexOf('## 跨书对照'), page.indexOf('## 掌握度摘要'))
  assert.match(cross, /暂无其他书/)
  // 无掌握度时只显示“未测”，不显示任何分数
  const mastery = page.slice(page.indexOf('## 掌握度摘要'), page.indexOf('## 出处'))
  assert.match(mastery, /状态：未测/)
  assert.doesNotMatch(mastery, /置信度/)
})

test('缺节补齐保留已有内容并按契约顺序插入空节', () => {
  const partial = [
    '---',
    'title: "第一章"',
    'kind: chapter',
    '---',
    '# 第 1 章 系统',
    '',
    '## 摘要',
    '',
    '已有摘要。',
    '',
    '## 自定义',
    '',
    '保留我。',
    '',
  ].join('\n')

  assert.deepEqual(missingPageSections('chapter', partial), [
    '结构',
    '关键概念',
    '概念关系',
    '原文出处',
  ])
  const repaired = ensurePageSections('chapter', partial)
  assert.deepEqual(headingsOf(repaired), [...CHAPTER_SECTIONS, '自定义'])
  assert.match(repaired, /^---\ntitle: "第一章"/)
  assert.match(repaired, /已有摘要。/)
  assert.match(repaired, /保留我。/)
  assert.deepEqual(missingPageSections('chapter', repaired), [])

  const contract = checkPageContract('chapter', partial)
  assert.equal(contract.ok, false)
  assert.equal(contract.hasFrontMatter, true)
  assert.equal(checkPageContract('chapter', repaired).ok, true)
})

test('ensurePageSections 对无节正文补齐全部标题', () => {
  const repaired = ensurePageSections('concept', '# 概念\n\n一句话。\n')
  assert.deepEqual(headingsOf(repaired), [...CONCEPT_SECTIONS])
  assert.match(repaired, /^# 概念\n\n一句话。/)
})

test('机器视图一致性按数量与集合双向校验', () => {
  const same = checkMachineViewConsistency(['a', 'b', 'a'], ['b', 'a'])
  assert.deepEqual(same, {
    ok: true,
    pageCount: 2,
    machineCount: 2,
    missingInPage: [],
    missingInMachine: [],
  })

  const missingPage = checkMachineViewConsistency(['a'], ['a', 'b'])
  assert.equal(missingPage.ok, false)
  assert.deepEqual(missingPage.missingInPage, ['b'])
  assert.deepEqual(missingPage.missingInMachine, [])

  const extraPage = checkMachineViewConsistency(['a', 'c'], ['a'])
  assert.equal(extraPage.ok, false)
  assert.deepEqual(extraPage.missingInPage, [])
  assert.deepEqual(extraPage.missingInMachine, ['c'])
  assert.equal(extraPage.pageCount, 2)
  assert.equal(extraPage.machineCount, 1)
})

test('手改保护：无生成标记的现有页返回 pending', () => {
  const generated = renderConceptPage({ name: '存量' })
  assert.equal(shouldWriteGeneratedPage(null, generated), 'write')
  assert.equal(shouldWriteGeneratedPage('   \n', generated), 'write')
  assert.equal(shouldWriteGeneratedPage(generated, generated), 'write')
  assert.equal(shouldWriteGeneratedPage('# 我的笔记\n\n用户手写。', generated), 'pending')
  // 旧版 index.md 的生成标记同样视为系统生成
  assert.equal(
    shouldWriteGeneratedPage(
      '# 书 · 知识库\n\n> 由 Glossa 编译生成；可直接编辑，重新编译会保留你的修改。\n',
      generated,
    ),
    'write',
  )
})

test('生成标记可幂等附加且不破坏 front matter', () => {
  const page = '---\ntitle: "概念"\nkind: concept\n---\n# 概念\n\n正文\n'
  const marked = attachGeneratedMarker(page)
  assert.ok(marked.startsWith('---\n'))
  assert.ok(marked.indexOf(GENERATED_PAGE_MARKER) > marked.indexOf('\n---\n'))
  assert.equal(attachGeneratedMarker(marked), marked)
  assert.ok(isGeneratedPage(marked))
  assert.equal(isGeneratedPage(page), false)
  assert.equal(isGeneratedPage(undefined), false)
})

test('三类生成页都带生成标记', () => {
  assert.ok(renderBookIndexPage({ bookTitle: '书' }).includes(GENERATED_PAGE_MARKER))
  assert.ok(renderChapterPage({ id: 'c', index: 0, title: '章' }).includes(GENERATED_PAGE_MARKER))
  assert.ok(renderConceptPage({ name: '念' }).includes(GENERATED_PAGE_MARKER))
})

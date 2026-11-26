import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildL0Record,
  buildL0Records,
  extractAuthoredKeyPoints,
  extractCoreDefinition,
  extractFirstDefinitions,
  extractGlossary,
  parseHeadings,
  prescreenChapter,
  recordNeedsRefresh,
  sharedHeadingNames,
} from './record.ts'

const TEXT = `# Skill 自优化总览

> [!note] 核心定义
> Skill 自动优化指用自动化方法改进 Agent 的 Skill/Prompt，使其在**不更换底层模型**的前提下持续提升任务表现。

## Key Takeaways

- 三大范式均已开源，可直接参考或复用
- 三者殊途同归地采用了离线训练 + 验证集门控模式
- 对于个人/小团队：Trace2Skill 最适合
- 与 [[Agent评估体系]] 的关系：评估是优化的前提

## 三大范式概览

正文一段。

## 术语速查

- **Skill 自动优化**：不换底层模型，用自动方法改 Skill。
- **棘轮**：技能库越堆越多反而更难找。

## Related

- [[Agent评估体系]] — 评估是优化的前提
- [[外部页]] — 不属于本书

## Sources

略。
`

const chapter = {
  id: 'c43',
  index: 43,
  title: 'Skill 自优化总览',
  text: TEXT,
  anchors: ['epubcfi(/6/4!/4/2/2)'],
}

const siblings = [{ index: 44, title: 'Agent 评估体系总览' }]

test('标题树带字符偏移与作用域结束位置', () => {
  const headings = parseHeadings(TEXT)
  assert.equal(headings[0].level, 1)
  assert.equal(headings[0].title, 'Skill 自优化总览')
  const takeaways = headings.find((item) => item.title === 'Key Takeaways')
  assert.ok(takeaways)
  assert.equal(TEXT.slice(takeaways!.offset).startsWith('## Key Takeaways'), true)
  assert.equal(headings.find((item) => item.title === '术语速查')!.level, 2)
})

test('核心定义取提示块第一段并去掉 Markdown 修饰', () => {
  const thesis = extractCoreDefinition(TEXT)
  assert.ok(thesis)
  assert.match(thesis!, /不更换底层模型/)
  assert.equal(thesis!.includes('**'), false)
})

test('纯文本核心定义：行内小节名与独立行两种形状都能取到', () => {
  const inline = [
    '下一章 →上下文工程：把对的放进窗口核心定义上下文窗口管理 = 当窗口有限时如何装下完整任务上下文。',
    '',
    '与相关概念区分',
  ].join('\n')
  assert.match(extractCoreDefinition(inline)!, /^上下文窗口管理 = /)

  const standalone = ['核心定义', '', 'Agent 涌现行为 = 设计者未明确编程的能力或行为模式。'].join(
    '\n',
  )
  assert.match(extractCoreDefinition(standalone)!, /^Agent 涌现行为/)

  const inSentence = '这一概念核心定义是作者自己写的，不算小节名。'
  assert.equal(extractCoreDefinition(inSentence), null)
})

test('作者写的 Key Takeaways 是 L0 关键点来源', () => {
  const points = extractAuthoredKeyPoints(TEXT)
  assert.equal(points.length, 4)
  assert.ok(points.every((point) => point.section === 'Key Takeaways'))
  assert.match(points[3].text, /Agent评估体系/)
})

test('术语表条目落到 mention 概念', () => {
  const terms = extractGlossary(TEXT)
  assert.deepEqual(
    terms.map((item) => item.term),
    ['Skill 自动优化', '棘轮'],
  )
})

test('每个词一个子标题的术语章也能抽出词条', () => {
  const text = [
    '# 30 秒术语表：先记住这 2 个词',
    '',
    '## 1. LLM（大语言模型）',
    '',
    '**会续写的超级文本引擎。** 本质是预测下一个词。',
    '',
    '- 记住：LLM ≠ 懂世界。',
    '',
    '## 2. token（词元）',
    '',
    '**LLM 眼里的字不是汉字，是 token。** 一个汉字 ≈ 1 个 token。',
  ].join('\n')
  const terms = extractGlossary(text)
  assert.deepEqual(
    terms.map((item) => item.term),
    ['LLM（大语言模型）', 'token（词元）'],
  )
  assert.match(terms[0].definition, /预测下一个词/)
})

test('L0 记录：结构/要点/概念/Related 边与覆盖度一次产出', () => {
  const record = buildL0Record({ bookId: 'b1', chapter, siblings })
  assert.equal(record.status, 'partial')
  assert.equal(record.thesis !== null, true)
  assert.deepEqual(
    record.keyPoints.map((point) => point.id),
    ['kp:c43:1', 'kp:c43:2', 'kp:c43:3', 'kp:c43:4'],
  )
  assert.equal(record.concepts[0].source, 'chapter_title')
  assert.equal(record.concepts[0].role, 'core')
  assert.equal(record.concepts.filter((item) => item.source === 'glossary').length, 2)
  assert.equal(record.relations.length, 1)
  assert.equal(record.relations[0].type, '前置')
  assert.equal(record.relations[0].srcLocalId, 'ch44:title')
  assert.equal(record.relations[0].dstLocalId, 'Skill 自优化总览')
  assert.deepEqual(
    record.related.map((item) => item.name),
    ['Agent评估体系', '外部页'],
  )
  assert.equal(record.related[0].linked, true)
  assert.equal(record.related[1].linked, false)
  assert.equal(record.coverage.sections, 5)
  assert.equal(record.coverage.coveredSections, 1)
  assert.deepEqual(record.coverage.missing, [])
})

test('同一输入两次构建指纹一致；正文或契约版本变化即过期', () => {
  const first = buildL0Record({ bookId: 'b1', chapter, siblings })
  const second = buildL0Record({ bookId: 'b1', chapter, siblings })
  assert.equal(first.contentHash, second.contentHash)
  assert.equal(first.sourceHash, second.sourceHash)
  assert.equal(recordNeedsRefresh(first, second), false)

  const edited = buildL0Record({
    bookId: 'b1',
    chapter: { ...chapter, text: `${TEXT}\n补一段。` },
    siblings,
  })
  assert.notEqual(edited.sourceHash, first.sourceHash)
  assert.equal(recordNeedsRefresh(first, edited), true)
  assert.equal(recordNeedsRefresh(first, { ...second, promptVersion: 'l0.2' }), true)
})

test('没有锚点时 Related 只留条目不成边，并在覆盖度里声明关系缺失', () => {
  const record = buildL0Record({
    bookId: 'b1',
    chapter: { ...chapter, anchors: [] },
    siblings,
  })
  assert.equal(record.relations.length, 0)
  assert.deepEqual(
    record.related.map((item) => item.linked),
    [false, false],
  )
  assert.ok(record.coverage.missing.includes('relations'))
})

const PLAIN = [
  '5　范式演进：从 LLM 到 Agent',
  '',
  'Key Takeaways',
  '',
  'Prompt 工程把指令写清楚',
  'Context 工程决定什么进窗口',
  'Harness 工程管住循环与工具',
  '',
  '一、三个阶段',
  '',
  '正文一段。',
  '',
  '术语表',
  '',
  'Prompt 工程：把指令写清楚的方法论',
  'Harness 工程：给 Agent 装上循环与工具骨架',
  '',
  'Related',
  '',
  '上下文工程 — 与本章对比',
  '外部页 — 不属于本书',
  '',
  'Sources',
  '',
  '略。',
].join('\n')

test('纯文本导出：要点/术语表/Related 按裸行小节抽取', () => {
  const points = extractAuthoredKeyPoints(PLAIN)
  assert.equal(points.length, 3)
  assert.ok(points.every((point) => point.section === 'Key Takeaways'))
  assert.deepEqual(
    extractGlossary(PLAIN).map((item) => item.term),
    ['Prompt 工程', 'Harness 工程'],
  )

  const record = buildL0Record({
    bookId: 'b1',
    chapter: {
      id: 'c5',
      index: 5,
      title: '5　范式演进：从 LLM 到 Agent',
      text: PLAIN,
      anchors: ['epubcfi(/6/10!/4/2)'],
    },
    siblings: [{ index: 6, title: '上下文工程：什么该进窗口' }],
  })
  assert.deepEqual(
    record.related.map((item) => item.name),
    ['上下文工程', '外部页'],
  )
  assert.equal(record.related[0].linked, true)
  assert.equal(record.related[1].linked, false)
  assert.equal(record.relations.length, 1)
  assert.equal(record.relations[0].type, '对比')
})

test('要点不足三条时在覆盖度里声明 key_points 缺失', () => {
  const thin = `# 只有一条\n\n## Key Takeaways\n\n- 只有这一条要点\n`
  const record = buildL0Record({
    bookId: 'b1',
    chapter: { ...chapter, text: thin },
    siblings: [],
  })
  assert.equal(record.keyPoints.length, 1)
  assert.ok(record.coverage.missing.includes('key_points'))
  assert.ok(record.coverage.missing.includes('thesis'))
})

test('首现定义取保守句式，跳过引用块与代词主语', () => {
  const text = [
    '# 上下文工程',
    '',
    '> 上下文工程是提示词的扩展。',
    '',
    '上下文工程是指在有限窗口内组织信息的工程方法。',
    '它是模型的输入面。',
    '这很重要。',
    '检索增强是把外部知识塞进上下文窗口的常见做法。',
  ].join('\n')
  const found = extractFirstDefinitions(text, new Set(['上下文工程']))
  assert.deepEqual(
    found.map((item) => item.term),
    ['检索增强'],
  )
  assert.match(found[0].definition, /常见做法/)

  const unfiltered = extractFirstDefinitions(text)
  assert.deepEqual(
    unfiltered.map((item) => item.term),
    ['上下文工程', '检索增强'],
  )
})

test('章级预筛只标学习材料/导览/无小节短章，原因可解释', () => {
  assert.deepEqual(prescreenChapter({ title: '术语表', text: '略' }), {
    skip: true,
    kind: 'study_material',
    reason: 'study_material:术语表',
  })
  assert.equal(prescreenChapter({ title: '附录 A', text: '略' }).kind, 'navigation')
  const short = prescreenChapter({ title: '一页纸', text: '一段正文，没有小节。' })
  assert.equal(short.kind, 'no_sections')
  assert.match(short.reason!, /^no_sections:chars=\d+$/)
  assert.deepEqual(prescreenChapter({ title: '上下文工程', text: '## 小节\n\n正文。' }), {
    skip: false,
  })
})

test('跨章共现名只收 ≥2 章出现的标题专名，排除通用小节名', () => {
  const chapters = [
    {
      title: '第一章 上下文工程',
      text: '## 记忆压缩\n\n正文。\n\n## 小结\n\n略。\n\n## Sources\n\n略。',
    },
    {
      title: '第二章 记忆压缩',
      text: '## 记忆压缩\n\n正文。\n\n## 小结\n\n略。\n\n## Sources\n\n略。',
    },
  ]
  assert.deepEqual(sharedHeadingNames(chapters), ['记忆压缩'])
})

test('单书回填：共现概念跨章共享实体 id，跳过的章仍产出 L0 记录', () => {
  const chapters = [
    { id: 'c1', index: 1, title: '第一章 上下文工程', text: '## 记忆压缩\n\n正文。' },
    { id: 'c2', index: 2, title: '第二章 记忆压缩', text: '## 记忆压缩\n\n正文。' },
    { id: 'c3', index: 3, title: '术语表', text: '略' },
  ]
  const records = buildL0Records({ bookId: 'b1', chapters })
  assert.equal(records.length, 3)
  const first = records[0].concepts.find((item) => item.source === 'cooccurrence')
  const second = records[1].concepts.find((item) => item.source === 'cooccurrence')
  assert.equal(first?.name, '记忆压缩')
  assert.equal(first?.entityId, second?.entityId)
  assert.equal(records[2].status, 'skipped')
  assert.equal(records[2].coverage.reason, 'study_material:术语表')

  const again = buildL0Records({ bookId: 'b1', chapters })
  assert.deepEqual(
    again.map((record) => record.contentHash),
    records.map((record) => record.contentHash),
  )
})

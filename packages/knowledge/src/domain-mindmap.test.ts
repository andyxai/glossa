import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DOMAIN_MINDMAP_BOOK_LIMIT,
  DOMAIN_MINDMAP_DEPTH,
  DOMAIN_MINDMAP_EMPTY_TOPIC,
  DOMAIN_MINDMAP_ENTITY_LIMIT,
  buildDomainMindmap,
  type DomainMindmapTopicInput,
} from './domain-mindmap.ts'

const linesOf = (markdown: string): string[] => markdown.split('\n').filter(Boolean)
const countPrefix = (markdown: string, prefix: string): number =>
  linesOf(markdown).filter((line) => line.startsWith(prefix)).length

const topics: DomainMindmapTopicInput[] = [
  {
    slug: 'entropy',
    title: '熵',
    weight: 0.9,
    entityIds: ['e2', 'e1'],
    bookIds: ['b1', 'b2'],
  },
  {
    slug: 'energy',
    title: '能量',
    weight: 0.4,
    entityIds: ['e3'],
    bookIds: ['b1'],
  },
]

const entityOf = (id: string) => ({ e1: '熵增', e2: '热力学第二定律', e3: '自由能' })[id] ?? null
const bookOf = (id: string) => ({ b1: '热力学导论', b2: '统计物理' })[id] ?? null

test('buildDomainMindmap 产出 领域 → 主题 → 实体 → 来源书 的固定格式', () => {
  const markdown = buildDomainMindmap({
    domainTitle: '热力学',
    topics: [
      {
        slug: 'entropy',
        title: '熵',
        weight: 1,
        entityIds: ['e1', 'e2'],
        bookIds: ['b1'],
      },
    ],
    entityOf,
    bookOf,
  })
  assert.equal(
    markdown,
    [
      '# 热力学',
      '## 熵',
      // 码点序：热 (U+70ED) < 熵 (U+71B5)。
      '### 热力学第二定律',
      '#### 热力学导论',
      '### 熵增',
      '#### 热力学导论',
      '',
    ].join('\n'),
  )
  assert.equal(DOMAIN_MINDMAP_DEPTH, 3)
})

test('buildDomainMindmap 主题按 weight 降序、同分按 slug 升序', () => {
  const markdown = buildDomainMindmap({
    domainTitle: '排序',
    topics: [
      { slug: 'b', title: '乙', weight: 0.5, entityIds: ['e1'], bookIds: [] },
      { slug: 'a', title: '甲', weight: 0.5, entityIds: ['e1'], bookIds: [] },
      { slug: 'c', title: '丙', weight: 0.9, entityIds: ['e1'], bookIds: [] },
      { slug: 'd', title: '丁', weight: 0.1, entityIds: ['e1'], bookIds: [] },
    ],
    entityOf,
    bookOf,
  })
  const headings = linesOf(markdown)
    .filter((line) => line.startsWith('## '))
    .map((line) => line.slice(3))
  assert.deepEqual(headings, ['丙', '甲', '乙', '丁'])
})

test('buildDomainMindmap 每个主题最多 8 个实体，按名称排序', () => {
  const ids = Array.from({ length: 10 }, (_, index) => `x${index}`)
  const names = new Map(ids.map((id, index) => [id, `实${String(9 - index).padStart(2, '0')}`]))
  const markdown = buildDomainMindmap({
    domainTitle: '上限',
    topics: [{ slug: 't', title: '主题', weight: 1, entityIds: ids, bookIds: [] }],
    entityOf: (id) => names.get(id) ?? null,
    bookOf,
  })
  const entities = linesOf(markdown)
    .filter((line) => line.startsWith('### '))
    .map((line) => line.slice(4))
  assert.equal(entities.length, DOMAIN_MINDMAP_ENTITY_LIMIT)
  assert.deepEqual(entities, ['实00', '实01', '实02', '实03', '实04', '实05', '实06', '实07'])
})

test('buildDomainMindmap 每个实体最多 3 本书，按书名排序', () => {
  const bookIds = ['b5', 'b1', 'b4', 'b2', 'b3']
  const titles = new Map([
    ['b1', '甲书'],
    ['b2', '乙书'],
    ['b3', '丙书'],
    ['b4', '丁书'],
    ['b5', '戊书'],
  ])
  const markdown = buildDomainMindmap({
    domainTitle: '书上限',
    topics: [{ slug: 't', title: '主题', weight: 1, entityIds: ['e1'], bookIds }],
    entityOf: () => '实体',
    bookOf: (id) => titles.get(id) ?? null,
  })
  const books = linesOf(markdown)
    .filter((line) => line.startsWith('#### '))
    .map((line) => line.slice(5))
  assert.equal(books.length, DOMAIN_MINDMAP_BOOK_LIMIT)
  // 码点序：丁 (U+4E01) < 丙 (U+4E19) < 乙 (U+4E59) < 甲 (U+7532)。
  assert.deepEqual(books, ['丁书', '丙书', '乙书'])
  assert.equal(
    linesOf(markdown).some((line) => line.startsWith('##### ')),
    false,
  )
})

test('buildDomainMindmap 实体自己的来源书优先于主题书单', () => {
  const markdown = buildDomainMindmap({
    domainTitle: '来源',
    topics: [{ slug: 't', title: '主题', weight: 1, entityIds: ['e1'], bookIds: ['b1'] }],
    entityOf: () => ({ name: '实体', bookIds: ['b2'] }),
    bookOf,
  })
  assert.ok(markdown.includes('#### 统计物理'))
  assert.equal(markdown.includes('#### 热力学导论'), false)
})

test('buildDomainMindmap 空主题给「证据不足」，未知实体退回 id', () => {
  const markdown = buildDomainMindmap({
    domainTitle: '空主题',
    topics: [
      { slug: 'empty', title: '没证据', weight: 1, entityIds: [], bookIds: ['b1'] },
      { slug: 'unknown', title: '未知实体', weight: 0.5, entityIds: ['missing'], bookIds: [] },
    ],
    entityOf,
    bookOf,
  })
  assert.equal(countPrefix(markdown, `### ${DOMAIN_MINDMAP_EMPTY_TOPIC}`), 1)
  assert.ok(markdown.includes('### missing'))
})

test('buildDomainMindmap 缺主题或缺标题时降级为根节点', () => {
  assert.equal(buildDomainMindmap({ domainTitle: '孤立领域' }), '# 孤立领域\n')
  assert.equal(buildDomainMindmap({ domainTitle: '孤立领域', topics: [] }), '# 孤立领域\n')
  assert.equal(buildDomainMindmap({ domainTitle: '  ' }), '# 未命名领域\n')
})

test('buildDomainMindmap 中文与特殊字符不破坏结构', () => {
  const markdown = buildDomainMindmap({
    domainTitle: 'C# 与 -- 选项',
    topics: [
      {
        slug: 'x',
        title: '主题 #1',
        weight: 1,
        entityIds: ['e1'],
        bookIds: ['b1'],
      },
    ],
    entityOf: () => '实体\n## 假主题\n### 假实体',
    bookOf: () => '书\n#### 假书',
  })
  const lines = linesOf(markdown)
  assert.equal(lines[0], '# C# 与 -- 选项')
  assert.equal(countPrefix(markdown, '## '), 1)
  assert.equal(countPrefix(markdown, '### '), 1)
  assert.equal(countPrefix(markdown, '#### '), 1)
  assert.equal(lines.includes('## 假主题'), false)
  assert.equal(lines.includes('### 假实体'), false)
  assert.equal(lines.includes('#### 假书'), false)
  assert.ok(markdown.includes('实体 ## 假主题 ### 假实体'))
})

test('buildDomainMindmap 同输入两次生成字节完全一致', () => {
  const input = { domainTitle: '稳定领域', topics, entityOf, bookOf }
  const first = buildDomainMindmap(input)
  const second = buildDomainMindmap({
    ...input,
    topics: topics.map((topic) => ({
      ...topic,
      entityIds: topic.entityIds ? [...topic.entityIds] : undefined,
      bookIds: topic.bookIds ? [...topic.bookIds] : undefined,
    })),
  })
  assert.equal(first, second)
  assert.deepEqual(new TextEncoder().encode(first), new TextEncoder().encode(second))
})

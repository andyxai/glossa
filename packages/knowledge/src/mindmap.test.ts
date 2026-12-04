import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MINDMAP_CONCEPT_LIMIT,
  MINDMAP_DEPTH,
  MINDMAP_POINT_LIMIT,
  buildBookMindmap,
  type MindmapChapterInput,
} from './mindmap.ts'

const concept = (name: string, importance: number, points: string[]) => ({
  name,
  importance,
  points,
})

const fixture: MindmapChapterInput[] = [
  {
    idx: 0,
    title: '导言',
    concepts: [
      concept('概念甲', 0.9, ['要点一', '要点二', '要点三', '要点四', '要点五']),
      concept('概念乙', 0.8, ['乙一', '乙二']),
      concept('概念丙', 0.7, []),
      concept('概念丁', 0.6, ['丁一']),
      concept('概念戊', 0.5, ['戊一']),
      concept('概念己', 0.4, ['己一']),
      concept('概念庚', 0.3, ['庚一']), // 第 7 个，被截断
      concept('概念辛', 0.2, ['辛一']), // 第 8 个，被截断
    ],
  },
  {
    idx: 1,
    title: '第二章',
    concepts: [concept('重要概念', 0.95, ['唯一要点'])],
  },
]

const linesOf = (markdown: string): string[] => markdown.split('\n').filter(Boolean)
const countPrefix = (markdown: string, prefix: string): number =>
  linesOf(markdown).filter((line) => line.startsWith(prefix)).length

test('buildBookMindmap 产出 书名 → 章 → 概念 → 要点 的固定格式', () => {
  const markdown = buildBookMindmap({
    bookTitle: '测试书',
    chapters: [{ idx: 1, title: '第一章', concepts: [concept('只有一个', 1, ['甲', '乙'])] }],
  })
  assert.equal(markdown, ['# 测试书', '## 第一章', '### 只有一个', '- 甲', '- 乙', ''].join('\n'))
  assert.equal(MINDMAP_DEPTH, 3)
})

test('buildBookMindmap 节点数与层级：深度 3，无更深标题', () => {
  const markdown = buildBookMindmap({ bookTitle: '测试书', chapters: fixture })
  const lines = linesOf(markdown)
  assert.equal(lines[0], '# 测试书')
  assert.equal(countPrefix(markdown, '# '), 1)
  assert.equal(countPrefix(markdown, '## '), fixture.length)
  // 每章最多 6 个概念：0 章 6 个，1 章 1 个。
  assert.equal(countPrefix(markdown, '### '), MINDMAP_CONCEPT_LIMIT + 1)
  assert.equal(
    lines.some((line) => line.startsWith('#### ')),
    false,
  )
  assert.equal(
    lines.some((line) => /^\s+- /.test(line)),
    false,
    '要点应为一级列表',
  )
})

test('buildBookMindmap 每章只取前 6 个概念，按重要度降序、同分按名称升序', () => {
  const markdown = buildBookMindmap({
    bookTitle: '排序书',
    chapters: [
      {
        idx: 0,
        title: '排序章',
        concepts: [
          concept('低', 0.1, []),
          concept('同分乙', 0.5, []),
          concept('高', 0.9, []),
          concept('同分甲', 0.5, []),
          concept('中', 0.6, []),
          concept('次低', 0.2, []),
          concept('最低', 0, []),
          concept('同分丙', 0.5, []),
        ],
      },
    ],
  })
  const headings = linesOf(markdown)
    .filter((line) => line.startsWith('### '))
    .map((line) => line.slice(4))
  assert.deepEqual(headings, ['高', '中', '同分丙', '同分乙', '同分甲', '次低'])
  assert.equal(headings.length, MINDMAP_CONCEPT_LIMIT)
})

test('buildBookMindmap 每个概念最多 3 个要点且保留原顺序', () => {
  const markdown = buildBookMindmap({
    bookTitle: '要点书',
    chapters: [
      {
        idx: 0,
        title: '要点章',
        concepts: [concept('多要点', 1, ['第一', '第二', '第三', '第四', '第五'])],
      },
    ],
  })
  const points = linesOf(markdown)
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2))
  assert.deepEqual(points, ['第一', '第二', '第三'])
  assert.equal(points.length, MINDMAP_POINT_LIMIT)
})

test('buildBookMindmap 章节按 idx 升序，同 idx 保持输入顺序', () => {
  const markdown = buildBookMindmap({
    bookTitle: '章节序',
    chapters: [
      { idx: 2, title: '后章', concepts: [concept('丙', 1, [])] },
      { idx: 0, title: '前章', concepts: [concept('甲', 1, [])] },
      { idx: 1, title: '中章', concepts: [concept('乙', 1, [])] },
      { idx: 1, title: '中章二', concepts: [concept('乙二', 1, [])] },
    ],
  })
  const chapters = linesOf(markdown)
    .filter((line) => line.startsWith('## '))
    .map((line) => line.slice(3))
  assert.deepEqual(chapters, ['前章', '中章', '中章二', '后章'])
})

test('buildBookMindmap 同输入两次生成字节完全一致', () => {
  const first = buildBookMindmap({ bookTitle: '稳定书', chapters: fixture })
  const second = buildBookMindmap({
    bookTitle: '稳定书',
    chapters: fixture.map((chapter) => ({
      ...chapter,
      concepts: chapter.concepts ? [...chapter.concepts] : undefined,
    })),
  })
  assert.equal(first, second)
  assert.deepEqual(new TextEncoder().encode(first), new TextEncoder().encode(second))
})

test('buildBookMindmap 空章节或缺章节降级为书名根节点', () => {
  const expected = '# 孤立书\n'
  assert.equal(buildBookMindmap({ bookTitle: '孤立书' }), expected)
  assert.equal(buildBookMindmap({ bookTitle: '孤立书', chapters: [] }), expected)
  assert.equal(buildBookMindmap({ bookTitle: '孤立书', chapters: undefined }), expected)
  // 缺概念或空名称概念时不产生概念节点，但章节仍在。
  assert.equal(
    buildBookMindmap({
      bookTitle: '孤立书',
      chapters: [{ idx: 0, title: '空章', concepts: [] }],
    }),
    '# 孤立书\n## 空章\n',
  )
})

test('buildBookMindmap 中文与特殊字符不破坏结构', () => {
  const markdown = buildBookMindmap({
    bookTitle: 'C# 与 -- 选项：入门#1',
    chapters: [
      {
        idx: 0,
        title: '第一章 #标签',
        concepts: [
          concept('概念 #1', 1, [
            '起首连字符 - 不是新列表',
            '注入换行\n## 假章节\n### 假概念\n- 假要点',
            '制表符\t与\r回车',
            '第四点被截断',
          ]),
        ],
      },
    ],
  })
  const lines = linesOf(markdown)
  assert.equal(lines[0], '# C# 与 -- 选项：入门#1')
  assert.equal(countPrefix(markdown, '## '), 1)
  assert.equal(countPrefix(markdown, '### '), 1)
  assert.equal(countPrefix(markdown, '- '), 3)
  assert.equal(lines.includes('## 假章节'), false)
  assert.equal(
    lines.some((line) => line.startsWith('### 假概念')),
    false,
  )
  assert.equal(lines.includes('- 假要点'), false)
  assert.ok(markdown.includes('注入换行 ## 假章节 ### 假概念 - 假要点'))
})

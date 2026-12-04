import test from 'node:test'
import assert from 'node:assert/strict'
import {
  rankWikiCandidates,
  selectWikiPassages,
  stripWikiFrontMatter,
  wikiExcerpt,
  type WikiRecallPage,
} from './wiki.ts'

const page = (overrides: Partial<WikiRecallPage> = {}): WikiRecallPage => ({
  path: 'concepts/海马体.md',
  title: '海马体',
  content:
    '---\ntitle: "海马体"\nkind: concept\nsource_cfis:\n  - "cfi:1"\n---\n海马体负责把短期记忆转化为长期记忆，是记忆形成的关键结构。',
  sourceCfis: ['cfi:1'],
  ...overrides,
})

test('wiki：去掉 front matter 后再截取正文', () => {
  assert.equal(stripWikiFrontMatter(page().content).startsWith('海马体负责'), true)
  assert.equal(stripWikiFrontMatter('没有头部'), '没有头部')
})

test('wiki：标题初筛按命中数排序，跳过 index 与过期页', () => {
  const ranked = rankWikiCandidates(
    [
      page({ path: 'index.md', title: '记忆' }),
      page({ path: 'concepts/旧页.md', title: '记忆', stale: true }),
      page({ path: 'concepts/记忆.md', title: '记忆的形成', content: '' }),
      page(),
    ],
    '海马体记忆',
  )
  assert.deepEqual(
    ranked.map((item) => item.path),
    ['concepts/海马体.md', 'concepts/记忆.md'],
  )
})

test('wiki：正文命中两个词元才入选，标题命中可单独入选', () => {
  const passages = selectWikiPassages(
    [
      page(),
      page({
        path: 'concepts/无关.md',
        title: '无关页',
        content: '这里只出现一次记忆。',
        sourceCfis: [],
      }),
    ],
    '记忆形成',
  )
  assert.equal(passages.length, 1)
  assert.equal(passages[0].path, 'concepts/海马体.md')
  assert.equal(passages[0].cfi, 'cfi:1')
})

test('wiki：超过阅读上界的页面不参与召回', () => {
  const passages = selectWikiPassages([page({ chapterIndex: 9 })], '记忆', {
    maxChapterIndex: 3,
  })
  assert.deepEqual(passages, [])
})

test('wiki：摘录围绕命中词且不超过上限', () => {
  const long = `开头${'甲'.repeat(800)}海马体在这里${'乙'.repeat(800)}结尾`
  const excerpt = wikiExcerpt(long, '海马体', 300)
  assert.ok(excerpt.includes('海马体'))
  assert.ok(excerpt.length <= 302)
  assert.ok(excerpt.startsWith('…'))
})

test('wiki：没有可用页时返回空数组', () => {
  assert.deepEqual(selectWikiPassages([], '记忆'), [])
  assert.deepEqual(selectWikiPassages([page()], '   '), [])
})

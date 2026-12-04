import assert from 'node:assert/strict'
import { test } from 'node:test'
import { jumpToEpubCfi, relocationQuery } from './navigation.ts'
import type { OpenedBook } from './index.ts'

type View = OpenedBook['view']

const viewWith = (parts: {
  sections?: unknown[]
  resolve?: (target: string) => { index: number; anchor: unknown } | undefined
  goTo?: (target: string | number) => Promise<unknown>
  select?: (target: string | number) => Promise<void>
}): View =>
  ({
    goTo: parts.goTo ?? (async () => ({ index: 0 })),
    ...(parts.select ? { select: parts.select } : {}),
    ...(parts.resolve ? { resolveNavigation: parts.resolve } : {}),
    ...(parts.sections ? { book: { sections: parts.sections } } : {}),
  }) as unknown as View

test('原文片段压成单行并截前 32 字', () => {
  assert.equal(relocationQuery('  第一行\n\n  第二行  '), '第一行 第二行')
  assert.equal(relocationQuery('甲'.repeat(40)), '甲'.repeat(32))
  assert.equal(relocationQuery(' \n\t '), '')
})

test('CFI 解析不到时不跳转', async () => {
  let calls = 0
  const view = viewWith({
    resolve: () => undefined,
    goTo: async () => {
      calls += 1
      return { index: 0 }
    },
  })
  assert.equal(await jumpToEpubCfi(view, 'epubcfi(/6/2)'), false)
  assert.equal(calls, 0)
})

test('章节索引越界时不跳转（paginator 会静默吞掉）', async () => {
  let calls = 0
  const view = viewWith({
    sections: [{}, {}, {}],
    resolve: () => ({ index: 5, anchor: null }),
    goTo: async () => {
      calls += 1
      return { index: 5 }
    },
  })
  assert.equal(await jumpToEpubCfi(view, 'epubcfi(/6/12)'), false)
  assert.equal(calls, 0)
})

test('解析与跳转都成功时返回 true', async () => {
  const view = viewWith({
    sections: [{}, {}, {}],
    resolve: () => ({ index: 1, anchor: null }),
  })
  assert.equal(await jumpToEpubCfi(view, 'epubcfi(/6/4)'), true)
})

test('引用跳转要求高亮时选中目标范围，不再调用 goTo', async () => {
  let selected = ''
  let moved = 0
  const view = viewWith({
    sections: [{}, {}, {}],
    resolve: () => ({ index: 1, anchor: null }),
    goTo: async () => {
      moved += 1
      return { index: 1 }
    },
    select: async (target) => {
      selected = String(target)
    },
  })
  assert.equal(await jumpToEpubCfi(view, 'epubcfi(/6/4)', { highlight: true }), true)
  assert.equal(selected, 'epubcfi(/6/4)')
  assert.equal(moved, 0)
})

test('要求高亮但章节越界时仍先判失败', async () => {
  let selected = 0
  const view = viewWith({
    sections: [{}, {}, {}],
    resolve: () => ({ index: 5, anchor: null }),
    select: async () => {
      selected += 1
    },
  })
  assert.equal(await jumpToEpubCfi(view, 'epubcfi(/6/12)', { highlight: true }), false)
  assert.equal(selected, 0)
})

test('锚点失效导致 goTo 返回 undefined 时判失败', async () => {
  const view = viewWith({
    sections: [{}, {}, {}],
    resolve: () => ({ index: 1, anchor: null }),
    goTo: async () => undefined,
  })
  assert.equal(await jumpToEpubCfi(view, 'epubcfi(/6/4)'), false)
})

test('没有 foliate 解析器时以 goTo 完成为准', async () => {
  let calls = 0
  const view = viewWith({
    goTo: async () => {
      calls += 1
      return undefined
    },
  })
  assert.equal(await jumpToEpubCfi(view, 'pdf::1'), true)
  assert.equal(calls, 1)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contextMatches, createAnchor, matchesExcerpt, rematch, resolveAnchor } from './anchors.ts'

test('createAnchor 拒绝空位置或空引文', () => {
  assert.equal(createAnchor({ kind: 'cfi', location: '', quote: '原文' }), null)
  assert.equal(createAnchor({ kind: 'cfi', location: 'epubcfi(/6/4)', quote: '  ' }), null)
  const anchor = createAnchor({
    kind: 'cfi',
    location: 'epubcfi(/6/4)',
    quote: '  原文  ',
    prefix: '前文',
    suffix: '后文',
    chapterId: 'b1:2',
  })
  assert.equal(anchor?.quote, '原文')
  assert.equal(anchor?.prefix, '前文')
  assert.equal(anchor?.chapterId, 'b1:2')
})

test('contextMatches 容错上下文长度差异与空白', () => {
  assert.equal(contextMatches('前面 的话', '的话', 'pre'), true)
  assert.equal(contextMatches('的话', '前面的话', 'pre'), true)
  assert.equal(contextMatches('后面的话', '后面', 'post'), true)
  assert.equal(contextMatches('前面', '后面', 'pre'), false)
  assert.equal(contextMatches('', '任意', 'pre'), true)
})

test('matchesExcerpt 要求引文一致且前后文吻合', () => {
  const anchor = createAnchor({
    kind: 'cfi',
    location: 'x',
    quote: '关键句',
    prefix: '上文',
    suffix: '下文',
  })!
  assert.equal(matchesExcerpt(anchor, { match: '关键句', pre: '上文', post: '下文' }), true)
  assert.equal(matchesExcerpt(anchor, { match: '关键句', pre: '别的', post: '下文' }), false)
  assert.equal(matchesExcerpt(anchor, { match: '另一句', pre: '上文', post: '下文' }), false)
})

test('rematch 多处命中时用前后文选位置', () => {
  const text = '甲处：重复句。乙处：重复句。'
  const anchor = createAnchor({
    kind: 'txt-range',
    location: 'txt::0::1000',
    quote: '重复句',
    prefix: '甲处：',
    suffix: '。乙',
  })!
  const match = rematch(anchor, text)
  assert.equal(match.status, 'ok')
  assert.equal(match.offset, text.indexOf('重复句'))
})

test('rematch 空白差异退化为 relocated，找不到则 missing', () => {
  const anchor = createAnchor({
    kind: 'cfi',
    location: 'x',
    quote: '第一 句',
  })!
  assert.deepEqual(rematch(anchor, '其他\n第一句 内容'), { status: 'relocated', offset: 2 })
  assert.deepEqual(rematch(anchor, '没有这段'), { status: 'missing', offset: -1 })
})

test('resolveAnchor 区分位置可用与失效', async () => {
  const anchor = createAnchor({ kind: 'cfi', location: 'ok', quote: '原文' })!
  assert.deepEqual(await resolveAnchor(anchor, () => true), { status: 'ok', location: 'ok' })
  assert.deepEqual(await resolveAnchor(anchor, () => false), { status: 'missing', location: null })
  assert.deepEqual(
    await resolveAnchor(anchor, () => {
      throw new Error('解析失败')
    }),
    { status: 'missing', location: null },
  )
})

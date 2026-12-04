import assert from 'node:assert/strict'
import { test } from 'node:test'
import { locateQuote, resolveBlockSelection, resolveSelection } from './text-selection.ts'

test('精确匹配返回所有出现位置', () => {
  assert.deepEqual(locateQuote('alpha beta alpha', 'alpha'), [
    { start: 0, end: 5 },
    { start: 11, end: 16 },
  ])
})

test('精确匹配大小写敏感且会 trim quote', () => {
  assert.deepEqual(locateQuote('Hello world hello', ' hello '), [{ start: 12, end: 17 }])
  assert.deepEqual(locateQuote('Hello', 'hello'), [])
})

test('空 quote 返回空数组', () => {
  assert.deepEqual(locateQuote('正文内容', ''), [])
  assert.deepEqual(locateQuote('正文内容', '  \n\t '), [])
})

test('超过 limit 截断后匹配前缀', () => {
  assert.deepEqual(locateQuote('abcdefghij', 'abcdef', 4), [{ start: 0, end: 4 }])
})

test('换行与多空格折叠后命中', () => {
  const text = '第一行\n\n第二行   末尾'
  assert.deepEqual(locateQuote(text, '第一行 第二行 末尾'), [{ start: 0, end: text.length }])
})

test('折叠命中的偏移可直接映射回原文区间', () => {
  const text = '前言\n\n  目标\u3000句子\n结尾'
  const matches = locateQuote(text, '目标 句子')
  assert.equal(matches.length, 1)
  const { start, end } = matches[0]
  assert.equal(start, text.indexOf('目标'))
  assert.equal(text.slice(start, end), '目标\u3000句子')
})

test('折叠空白后仍返回所有出现位置', () => {
  const text = '甲\n乙 丙 甲\u00a0\u00a0乙'
  assert.deepEqual(locateQuote(text, '甲 乙'), [
    { start: 0, end: 3 },
    { start: 6, end: 10 },
  ])
})

test('完全无命中返回空数组', () => {
  assert.deepEqual(locateQuote('正文内容', '不存在的词'), [])
})

test('同词多次出现时按点到候选矩形择近', () => {
  const text = 'alpha beta alpha gamma alpha'
  const rects = locateQuote(text, 'alpha').map((_, index) => ({
    left: 0,
    top: index * 100,
    right: 50,
    bottom: index * 100 + 20,
  }))
  assert.deepEqual(
    resolveSelection({ texts: [text], quote: 'alpha', point: { x: 10, y: 215 }, rects }),
    { textIndex: 0, start: 23, end: 28 },
  )
  assert.deepEqual(
    resolveSelection({ texts: [text], quote: 'alpha', point: { x: 10, y: 5 }, rects }),
    { textIndex: 0, start: 0, end: 5 },
  )
})

test('resolveSelection 空白折叠后仍映射回原文偏移', () => {
  const text = '前言\n\n  目标\u3000句子\n结尾'
  assert.deepEqual(resolveSelection({ texts: [text], quote: '目标 句子' }), {
    textIndex: 0,
    start: 6,
    end: 11,
  })
})

test('resolveSelection 无匹配或空 quote 返回 null', () => {
  assert.equal(resolveSelection({ texts: ['正文内容'], quote: '不存在的词' }), null)
  assert.equal(resolveSelection({ texts: ['正文内容'], quote: '  \n\t ' }), null)
  assert.equal(resolveSelection({ texts: [], quote: '正文' }), null)
})

test('quote 跨文本数组边界时不拼接匹配', () => {
  const texts = ['第一段结束', '第二段开始']
  assert.equal(resolveSelection({ texts, quote: '结束第二段' }), null)
  assert.deepEqual(resolveSelection({ texts, quote: '第二段' }), {
    textIndex: 1,
    start: 0,
    end: 3,
  })
})

test('EPUB 同块选区按块内偏移定位，重复词取块内首处', () => {
  const text = '目标词出现两次：目标词'
  assert.deepEqual(resolveBlockSelection({ blockText: text, quote: '目标词', sameBlock: true }), {
    text,
    start: 0,
    end: 3,
  })
})

test('EPUB 跨块选区返回 null，交给原生前缀 / 后缀回退', () => {
  assert.equal(
    resolveBlockSelection({ blockText: '第一段', quote: '第一段', sameBlock: false }),
    null,
  )
})

test('EPUB 块内空白折叠后仍映射回块文本偏移', () => {
  const text = '前言\n\n  目标\u3000句子\n结尾'
  assert.deepEqual(
    resolveBlockSelection({ blockText: text, quote: '目标 句子', sameBlock: true }),
    { text, start: 6, end: 11 },
  )
})

test('EPUB 块内找不到引文或块为空时返回 null', () => {
  assert.equal(
    resolveBlockSelection({ blockText: '正文', quote: '不存在的词', sameBlock: true }),
    null,
  )
  assert.equal(resolveBlockSelection({ blockText: '', quote: '正文', sameBlock: true }), null)
})

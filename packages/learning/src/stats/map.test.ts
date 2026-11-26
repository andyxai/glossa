import assert from 'node:assert/strict'
import test from 'node:test'
import { renderUnderstandingMap } from './map.ts'

const base = {
  bookTitle: '学会提问',
  date: '2026-11-06',
  mastered: 2,
  solid: 1,
  learning: 3,
  weak: 1,
  untested: 4,
  dueToday: 1,
  weakConcepts: [{ name: '论题', value: 32.5, confidence: 0.62, state: 'weak' }],
  dueItems: [{ name: '结论', dueAt: Date.UTC(2026, 10, 6) }],
  untestedNames: ['假设', '谬误'],
}

test('renders counts, weak concepts and due dates', () => {
  const text = renderUnderstandingMap(base)
  assert.match(text, /# 读后理解地图：学会提问/)
  assert.match(text, /\| 有漏洞 \| 1 \|/)
  assert.match(text, /- 论题：33 分，置信度 0\.62/)
  assert.match(text, /- 结论（到期 2026-11-06）/)
  assert.match(text, /- 假设/)
})

test('empty sections say 暂无 instead of zero', () => {
  const text = renderUnderstandingMap({
    ...base,
    weakConcepts: [],
    dueItems: [],
    untestedNames: [],
  })
  assert.equal(text.match(/（暂无）/g)?.length, 3)
})

test('rejects malformed dates', () => {
  assert.throws(() => renderUnderstandingMap({ ...base, date: '2026/11/06' }), /YYYY-MM-DD/)
})

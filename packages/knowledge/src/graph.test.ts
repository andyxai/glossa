import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_GRAPH_NODES,
  buildBookGraph,
  filterByKinds,
  neighborhood,
  type GraphInput,
} from './graph.ts'

const baseInput = (): GraphInput => ({
  bookId: 'b1',
  bookTitle: '系统之美',
  chapters: [
    { id: 'b1:0', index: 0, title: '第一章' },
    { id: 'b1:1', index: 1, title: '第二章' },
  ],
  anchors: [
    { cfi: 'txt::0::0', chapterId: 'b1:0' },
    { cfi: 'txt::1::0', chapterId: 'b1:1' },
  ],
  annotations: [
    { id: 'a1', kind: 'annotation', cfi: 'txt::0::0', chapterId: null, label: '存量' },
    { id: 'n1', kind: 'note', cfi: 'txt::1::0', chapterId: 'b1:1', label: '我的笔记' },
  ],
  concepts: [
    { id: 'c1', label: '存量', sourceCfis: ['txt::0::0'] },
    { id: 'c2', label: '无锚点', sourceCfis: ['missing'] },
  ],
})

test('buildBookGraph 连接书-章节-标注-概念并跳过无法归属的概念', () => {
  const graph = buildBookGraph(baseInput())
  const kinds = graph.nodes.map((node) => node.kind)
  assert.equal(kinds.filter((kind) => kind === 'book').length, 1)
  assert.equal(kinds.filter((kind) => kind === 'chapter').length, 2)
  assert.equal(kinds.filter((kind) => kind === 'annotation').length, 1)
  assert.equal(kinds.filter((kind) => kind === 'note').length, 1)
  assert.equal(kinds.filter((kind) => kind === 'concept').length, 1)

  const annotation = graph.nodes.find((node) => node.kind === 'annotation')
  assert.equal(annotation?.chapterIndex, 0)
  assert.equal(annotation?.cfi, 'txt::0::0')
  assert.ok(graph.edges.some((edge) => edge.from === 'chapter:b1:0' && edge.to === 'annotation:a1'))
  assert.ok(
    graph.edges.some(
      (edge) =>
        edge.from === 'chapter:b1:0' && edge.to === 'concept:c1' && edge.kind === 'mentions',
    ),
  )
  assert.ok(!graph.nodes.some((node) => node.id === 'concept:c2'))
  assert.equal(graph.truncated, false)
})

test('无法归属章节的标注挂到书节点，仍可凭 cfi 跳转', () => {
  const input = baseInput()
  input.anchors = []
  input.annotations = [
    { id: 'a9', kind: 'annotation', cfi: 'epubcfi(/6/2)', chapterId: null, label: '孤立' },
  ]
  const graph = buildBookGraph(input)
  assert.ok(graph.edges.some((edge) => edge.from === 'book:b1' && edge.to === 'annotation:a9'))
})

test('neighborhood 按跳数收敛且忽略未知节点', () => {
  const graph = buildBookGraph(baseInput())
  const oneHop = neighborhood(graph, 'chapter:b1:0', 1)
  assert.ok(oneHop.nodes.some((node) => node.id === 'book:b1'))
  assert.ok(oneHop.nodes.some((node) => node.id === 'annotation:a1'))
  assert.ok(!oneHop.nodes.some((node) => node.id === 'chapter:b1:1'))

  const twoHops = neighborhood(graph, 'annotation:a1', 2)
  assert.ok(twoHops.nodes.some((node) => node.id === 'book:b1'))
  assert.ok(twoHops.nodes.some((node) => node.id === 'concept:c1'))

  assert.deepEqual(neighborhood(graph, 'missing', 2), {
    nodes: [],
    edges: [],
    truncated: false,
  })
})

test('filterByKinds 只保留指定类型与两端存活的边', () => {
  const graph = buildBookGraph(baseInput())
  const structural = filterByKinds(graph, ['book', 'chapter', 'concept'])
  assert.ok(!structural.nodes.some((node) => node.kind === 'annotation' || node.kind === 'note'))
  assert.ok(
    structural.edges.every(
      (edge) => edge.kind !== 'contains' || !edge.to.startsWith('annotation:'),
    ),
  )
  assert.equal(structural.truncated, false)
})

test('超过节点上限时丢弃标注并标记降级', () => {
  const input = baseInput()
  input.annotations = Array.from({ length: MAX_GRAPH_NODES + 10 }, (_, index) => ({
    id: `a${index}`,
    kind: 'annotation' as const,
    cfi: 'txt::0::0',
    chapterId: 'b1:0',
    label: `标注 ${index}`,
  }))
  const graph = buildBookGraph(input)
  assert.equal(graph.truncated, true)
  assert.ok(graph.nodes.length <= MAX_GRAPH_NODES)
  assert.ok(!graph.nodes.some((node) => node.kind === 'annotation'))
  const ids = new Set(graph.nodes.map((node) => node.id))
  assert.ok(graph.edges.every((edge) => ids.has(edge.from) && ids.has(edge.to)))
})

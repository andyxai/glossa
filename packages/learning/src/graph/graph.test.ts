import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildLearningGraph,
  clusterIds,
  neighborhoodIds,
  strongestEdgeIds,
  type LearningGraph,
  type LearningGraphInput,
  type LearningGraphNode,
} from './graph.ts'

const input = (count = 4): LearningGraphInput => ({
  books: [{ id: 'b1', title: '学会提问' }],
  entities: Array.from({ length: count }, (_, index) => ({
    id: `e${index}`,
    name: `概念${index}`,
    entityType: index % 2 === 0 ? '论证' : '谬误',
    bookId: 'b1',
    mastery: 20 + index * 20,
    state: (index === 0 ? 'weak' : index === 1 ? 'learning' : 'solid') as
      'weak' | 'learning' | 'solid',
    confidence: 0.6,
  })),
  relations: [
    { id: 'r1', from: 'e0', to: 'e1', kind: 'contrast', weight: 1 },
    { id: 'r2', from: 'e1', to: 'e2', kind: 'depends', weight: 1 },
    { id: 'r3', from: 'e2', to: 'e3', kind: 'depends', weight: 1 },
  ],
})

test('builds book, topic and concept nodes with degrees', () => {
  const graph = buildLearningGraph(input())
  assert.equal(graph.nodes.filter((node) => node.kind === 'book').length, 1)
  assert.equal(graph.nodes.filter((node) => node.kind === 'topic').length, 2)
  const concept = graph.nodes.find((node) => node.id === 'e1')
  assert.ok(concept)
  assert.equal(concept.state, 'learning')
  assert.ok(concept.degree >= 3)
  assert.equal(graph.edges.filter((edge) => edge.kind === 'related').length, 3)
})

test('keeps entity type and source anchor for the node inspector', () => {
  const base = input(2)
  const graph = buildLearningGraph({
    ...base,
    entities: base.entities.map((entity, index) => ({
      ...entity,
      sourceCfi: index === 0 ? 'epubcfi(/6/2!/4/2)' : null,
    })),
  })
  const concept = graph.nodes.find((node) => node.id === 'e0')
  const topic = graph.nodes.find((node) => node.kind === 'topic')
  assert.equal(concept?.entityType, '论证')
  assert.equal(concept?.sourceCfi, 'epubcfi(/6/2!/4/2)')
  assert.equal(graph.nodes.find((node) => node.id === 'e1')?.sourceCfi, null)
  assert.equal(topic?.entityType, '论证')
})

test('two-hop neighborhood stops at topics and books', () => {
  const graph = buildLearningGraph(input(6), { focusId: 'e0', hops: 1 })
  const ids = new Set(graph.nodes.map((node) => node.id))
  assert.ok(ids.has('e0'))
  assert.ok(ids.has('e1'))
  assert.ok(ids.has('topic:b1:论证'))
  assert.ok(!ids.has('e2'))
})

test('falls back to topic clusters above the node cap', () => {
  const graph = buildLearningGraph(input(60), { maxNodes: 10 })
  assert.equal(graph.clustered, true)
  assert.equal(graph.truncated, true)
  assert.ok(graph.nodes.every((node) => node.kind !== 'concept'))
  assert.ok(graph.nodes.some((node) => node.kind === 'topic'))
  assert.equal(graph.totalConcepts, 60)
})

test('topic clusters carry an average mastery instead of a fake score', () => {
  const graph = buildLearningGraph(
    {
      ...input(20),
      entities: input(20).entities.map((entity) => ({ ...entity, mastery: 30 })),
    },
    { maxNodes: 10 },
  )
  assert.equal(graph.clustered, true)
  const topic = graph.nodes.find((node) => node.kind === 'topic')
  assert.ok(topic)
  assert.equal(topic.mastery, 30)
  assert.equal(topic.state, 'weak')
})

test('neighborhood traversal refuses to expand through topics', () => {
  const graph = buildLearningGraph(input(6))
  const twoHops = neighborhoodIds(graph.nodes, graph.edges, 'e0', 2)
  // e0 → e1 → e2 可达；但 topic 只作为端点，不继续展开到全部同类概念。
  assert.ok(twoHops.has('e1'))
  assert.ok(twoHops.has('e2'))
  assert.ok(twoHops.has('topic:b1:论证'))
  assert.ok(!twoHops.has('e4'))

  const oneHop = neighborhoodIds(graph.nodes, graph.edges, 'e0', 1)
  assert.ok(oneHop.has('e1'))
  assert.ok(!oneHop.has('e2'))
})

test('clusters follow topics and fall back to book + entity type', () => {
  const node = (
    id: string,
    kind: 'book' | 'topic' | 'concept',
    entityType: string | null,
  ): LearningGraphNode => ({
    id,
    kind,
    label: id,
    entityType,
    bookId: 'b1',
    mastery: null,
    state: 'untested',
    confidence: 0,
    degree: 0,
    sourceCfi: null,
  })
  const graph: LearningGraph = {
    nodes: [
      node('book:b1', 'book', null),
      node('topic:b1:论证', 'topic', '论证'),
      node('e0', 'concept', '论证'),
      // 没有主题边的孤儿概念：按书 + 类型兜底。
      node('orphan', 'concept', '方法'),
    ],
    edges: [
      { id: 'c1', from: 'topic:b1:论证', to: 'e0', kind: 'contains', weight: 1 },
      { id: 'c2', from: 'book:b1', to: 'topic:b1:论证', kind: 'contains', weight: 1 },
    ],
    clustered: false,
    truncated: false,
    totalConcepts: 2,
  }
  const clusters = clusterIds(graph)
  assert.equal(clusters.get('e0'), 'topic:b1:论证')
  assert.equal(clusters.get('orphan'), 'type:b1:方法')
  assert.equal(clusters.get('topic:b1:论证'), 'topic:b1:论证')
  assert.equal(clusters.has('book:b1'), false)
})

test('full view keeps only the two strongest related edges per node', () => {
  const base = input(4)
  const graph = buildLearningGraph({
    ...base,
    relations: [
      { id: 'weak', from: 'e0', to: 'e1', kind: 'depends', weight: 0.5 },
      { id: 's1', from: 'e0', to: 'e2', kind: 'depends', weight: 3 },
      { id: 's2', from: 'e0', to: 'e3', kind: 'depends', weight: 2 },
      { id: 's3', from: 'e1', to: 'e2', kind: 'depends', weight: 3 },
      { id: 's4', from: 'e1', to: 'e3', kind: 'depends', weight: 2 },
    ],
  })
  const keep = strongestEdgeIds(graph)
  for (const id of ['related:s1', 'related:s2', 'related:s3', 'related:s4']) {
    assert.ok(keep.has(id), `${id} should survive`)
  }
  // weak 在两个端点上都排不进前二，才会被裁掉。
  assert.ok(!keep.has('related:weak'))
  for (const edge of graph.edges.filter((item) => item.kind === 'contains')) {
    assert.ok(keep.has(edge.id))
  }
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { stepForce, type ForceNode } from './force.ts'
import { createDefaultGraphLayoutProvider } from './layout.ts'
import type { LearningGraph, LearningGraphNode } from './graph.ts'

const node = (id: string, entityType: string, bookId: string | null = 'b1'): LearningGraphNode => ({
  id,
  kind: 'concept',
  label: id,
  entityType,
  bookId,
  mastery: 40,
  state: 'solid',
  confidence: 0.8,
  degree: 1,
  sourceCfi: null,
})

const graph = (nodes: LearningGraphNode[]): LearningGraph => ({
  nodes,
  edges: [],
  clustered: false,
  truncated: false,
  totalConcepts: nodes.length,
})

test('单簇回原点，多簇确定且互不重合', () => {
  const provider = createDefaultGraphLayoutProvider()
  const single = provider.plan(graph([node('e1', '论证'), node('e2', '论证')]))
  assert.equal(single.centers.size, 1)
  assert.deepEqual(single.centers.get('type:b1:论证')?.center, { x: 0, y: 0, z: 0 })

  const multi = provider.plan(graph([node('e1', '论证'), node('e2', '谬误')]))
  assert.equal(multi.centers.size, 2)
  assert.deepEqual([...multi.centers.keys()], ['type:b1:论证', 'type:b1:谬误'])
  const first = multi.centers.get('type:b1:论证')?.center
  const second = multi.centers.get('type:b1:谬误')?.center
  assert.ok(first && second)
  assert.notDeepEqual(first, second)

  const again = provider.plan(graph([node('e1', '论证'), node('e2', '谬误')]))
  assert.deepEqual([...again.centers.entries()], [...multi.centers.entries()])
  assert.equal(again.membership.size, 2)
})

test('力导参数与当前视图一致', () => {
  const plan = createDefaultGraphLayoutProvider().plan(graph([node('e1', '论证')]))
  assert.equal(plan.chargeStrength, -40)
  assert.equal(plan.clusterPull, 0.11)
  assert.equal(plan.bookPull, 0.25)
  assert.deepEqual(plan.linkDistance, { sameCluster: 26, crossCluster: 240 })
  assert.deepEqual(plan.linkStrength, { sameCluster: 0.8, crossCluster: 0.02 })
})

test('2D 步进与内置 stepForce 结果一致', () => {
  const provider = createDefaultGraphLayoutProvider()
  const seed = (): ForceNode[] => [
    { id: 'a', x: 0, y: 0 },
    { id: 'b', x: 10, y: 0 },
  ]
  const viaProvider = seed()
  const direct = seed()
  provider.step2d(viaProvider, [], undefined, 1)
  stepForce(direct, [], undefined, 1)
  assert.deepEqual(viaProvider, direct)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { relaxForce, stepForce, type ForceNode } from './force.ts'

const quiet = { charge: 0, gravity: 0 }

test('linked nodes converge to the target distance', () => {
  const nodes: ForceNode[] = [
    { id: 'a', x: 0, y: 0, radius: 4 },
    { id: 'b', x: 0, y: 400, radius: 4 },
  ]
  relaxForce(nodes, [{ source: 'a', target: 'b', distance: 80 }], quiet, 200)
  const distance = Math.hypot(nodes[1].x - nodes[0].x, nodes[1].y - nodes[0].y)
  assert.ok(Math.abs(distance - 80) < 12, `distance=${distance.toFixed(2)}`)
})

test('unlinked nodes repel within range', () => {
  const nodes: ForceNode[] = [
    { id: 'a', x: 0, y: 0, radius: 2 },
    { id: 'b', x: 5, y: 0, radius: 2 },
  ]
  relaxForce(nodes, [], { charge: 400, gravity: 0, range: 400 }, 120)
  const distance = Math.hypot(nodes[1].x - nodes[0].x, nodes[1].y - nodes[0].y)
  assert.ok(distance > 20, `distance=${distance.toFixed(2)}`)
})

test('pinned nodes never move but still pull their neighbors', () => {
  const nodes: ForceNode[] = [
    { id: 'a', x: 7, y: -3, radius: 4, pinned: true },
    { id: 'b', x: 300, y: -3, radius: 4 },
  ]
  relaxForce(nodes, [{ source: 'a', target: 'b', distance: 60 }], quiet, 160)
  assert.deepEqual({ x: nodes[0].x, y: nodes[0].y }, { x: 7, y: -3 })
  assert.ok(Math.abs(nodes[1].x - 67) < 12, `x=${nodes[1].x.toFixed(2)}`)
})

test('same input and iteration count give the same layout', () => {
  const build = (): ForceNode[] => [
    { id: 'a', x: 0, y: 0, radius: 4 },
    { id: 'b', x: 30, y: 10, radius: 4 },
    { id: 'c', x: -20, y: 40, radius: 6 },
    { id: 'd', x: 12, y: -18, radius: 4 },
  ]
  const links = [
    { source: 'a', target: 'b', weight: 2 },
    { source: 'b', target: 'c', weight: 1 },
    { source: 'c', target: 'd', weight: 0.5 },
  ]
  const left = build()
  const right = build()
  relaxForce(left, links, {}, 90)
  relaxForce(right, links, {}, 90)
  assert.deepEqual(
    left.map((node) => [node.id, node.x, node.y]),
    right.map((node) => [node.id, node.x, node.y]),
  )
})

test('overlapping nodes are pushed apart by their radii', () => {
  const nodes: ForceNode[] = [
    { id: 'a', x: 10, y: 10, radius: 12 },
    { id: 'b', x: 10, y: 10, radius: 12 },
  ]
  relaxForce(nodes, [], { ...quiet, collision: 0 }, 40)
  const distance = Math.hypot(nodes[1].x - nodes[0].x, nodes[1].y - nodes[0].y)
  assert.ok(distance >= 23.5, `distance=${distance.toFixed(2)}`)
})

test('links pointing at unknown nodes are ignored', () => {
  const nodes: ForceNode[] = [{ id: 'a', x: 3, y: 4, radius: 4 }]
  relaxForce(nodes, [{ source: 'a', target: 'missing' }], quiet, 20)
  assert.deepEqual({ x: nodes[0].x, y: nodes[0].y }, { x: 3, y: 4 })
})

test('a cooled layout stops moving', () => {
  const nodes: ForceNode[] = [
    { id: 'a', x: 0, y: 0, radius: 4 },
    { id: 'b', x: 40, y: 0, radius: 4 },
  ]
  stepForce(nodes, [{ source: 'a', target: 'b' }], {}, 0)
  assert.deepEqual(
    nodes.map((node) => [node.x, node.y]),
    [
      [0, 0],
      [40, 0],
    ],
  )
})

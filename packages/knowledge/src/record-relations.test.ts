import assert from 'node:assert/strict'
import { test } from 'node:test'
import { entityId } from './entities.ts'
import { titleHead } from './record.ts'
import { resolveRecordRelations } from './record-relations.ts'

const chapters = [
  { index: 1, title: '第一章：检索增强' },
  { index: 2, title: '第二章：向量数据库' },
]
const concepts = [
  { name: '检索增强', entityId: entityId('检索增强', 'concept') },
  { name: '召回率', entityId: entityId('召回率', 'concept') },
  { name: '倒排索引', entityId: entityId('倒排索引', 'term') },
]
const chapter = { index: 1, title: '第一章：检索增强' }
/** 章标题概念的实体 id 口径与 record.ts 一致。 */
const titleId = (title: string) => entityId(titleHead(title), 'concept')
const run = (relations: Parameters<typeof resolveRecordRelations>[0]) =>
  resolveRecordRelations(relations, concepts, chapter, chapters)

test('按概念名解析端点', () => {
  const { links, dropped } = run([
    {
      srcLocalId: '检索增强',
      dstLocalId: '召回率',
      type: '包含',
      provenanceCfis: ['cfi-a'],
    },
  ])
  assert.equal(dropped.unresolvedEndpoint, 0)
  assert.equal(links.length, 1)
  assert.equal(links[0].srcEntityId, entityId('检索增强', 'concept'))
  assert.equal(links[0].dstEntityId, entityId('召回率', 'concept'))
  assert.equal(links[0].origin, 'authored')
})

test('chN:cM 只接受本章序号', () => {
  const inside = run([
    {
      srcLocalId: 'ch1:c1',
      dstLocalId: 'ch1:c2',
      type: '包含',
      provenanceCfis: ['cfi-a'],
    },
  ])
  assert.equal(inside.links.length, 1)
  assert.equal(inside.links[0].srcEntityId, entityId('检索增强', 'concept'))

  const other = run([
    {
      srcLocalId: 'ch2:c1',
      dstLocalId: 'ch1:c2',
      type: '包含',
      provenanceCfis: ['cfi-a'],
    },
  ])
  assert.equal(other.links.length, 0)
  assert.equal(other.dropped.unresolvedEndpoint, 1)
})

test('chN:title 落到章标题实体的同名 id', () => {
  const local = run([
    {
      srcLocalId: 'ch1:title',
      dstLocalId: 'ch1:c2',
      type: '包含',
      provenanceCfis: ['cfi-a'],
    },
  ])
  assert.equal(local.links[0].srcEntityId, titleId('第一章：检索增强'))

  const cross = run([
    {
      srcLocalId: '检索增强',
      dstLocalId: 'ch2:title',
      type: '对比',
      provenanceCfis: ['cfi-b'],
    },
  ])
  assert.equal(cross.links[0].dstEntityId, titleId('第二章：向量数据库'))
})

test('未知名字不猜，计入未解析', () => {
  const { links, dropped } = run([
    {
      srcLocalId: '检索增强',
      dstLocalId: '没出现过的概念',
      type: '包含',
      provenanceCfis: ['cfi-a'],
    },
  ])
  assert.equal(links.length, 0)
  assert.equal(dropped.unresolvedEndpoint, 1)
})

test('自环、缺溯源、缺类型各自丢弃并计数', () => {
  const { links, dropped } = run([
    { srcLocalId: '检索增强', dstLocalId: 'ch1:c1', type: '包含', provenanceCfis: ['cfi-a'] },
    { srcLocalId: '检索增强', dstLocalId: '召回率', type: '包含', provenanceCfis: [] },
    { srcLocalId: '检索增强', dstLocalId: '召回率', type: '  ', provenanceCfis: ['cfi-c'] },
  ])
  assert.equal(links.length, 0)
  assert.deepEqual(dropped, {
    unresolvedEndpoint: 0,
    selfLoop: 1,
    missingProvenance: 1,
    missingType: 1,
    duplicate: 0,
  })
})

test('同一条边去重：权重取大、溯源并集、来源升级', () => {
  const { links, dropped } = run([
    {
      srcLocalId: '检索增强',
      dstLocalId: '召回率',
      type: '包含',
      weight: 0.4,
      origin: 'authored',
      provenanceCfis: ['cfi-a'],
    },
    {
      srcLocalId: 'ch1:c1',
      dstLocalId: 'ch1:c2',
      type: ' 包含 ',
      weight: 0.9,
      origin: 'body',
      provenanceCfis: ['cfi-b', 'cfi-a'],
    },
  ])
  assert.equal(dropped.duplicate, 1)
  assert.equal(links.length, 1)
  assert.equal(links[0].weight, 0.9)
  assert.equal(links[0].origin, 'body')
  assert.deepEqual(links[0].provenanceCfis, ['cfi-a', 'cfi-b'])
})

test('非法权重回落 1，未知来源按作者边处理', () => {
  const { links } = run([
    {
      srcLocalId: '检索增强',
      dstLocalId: '召回率',
      type: '包含',
      weight: Number.NaN,
      origin: 'model',
      provenanceCfis: ['cfi-a'],
    },
  ])
  assert.equal(links[0].weight, 1)
  assert.equal(links[0].origin, 'authored')
})

test('端点清单覆盖保留下来的边两侧', () => {
  const { endpoints } = run([
    { srcLocalId: '检索增强', dstLocalId: '倒排索引', type: '包含', provenanceCfis: ['cfi-a'] },
    { srcLocalId: '检索增强', dstLocalId: 'ch2:title', type: '对比', provenanceCfis: ['cfi-b'] },
    { srcLocalId: '没出现过的概念', dstLocalId: '召回率', type: '包含', provenanceCfis: ['cfi-c'] },
  ])
  assert.deepEqual(
    endpoints.map((item) => item.id).sort(),
    [
      entityId('倒排索引', 'term'),
      titleId('第二章：向量数据库'),
      entityId('检索增强', 'concept'),
    ].sort(),
  )
  const types = new Map(endpoints.map((item) => [item.id, item.type]))
  assert.equal(types.get(entityId('倒排索引', 'term')), 'term')
  assert.equal(types.get(titleId('第二章：向量数据库')), 'concept')
  assert.ok(!endpoints.some((item) => item.id === entityId('召回率', 'concept')))
})

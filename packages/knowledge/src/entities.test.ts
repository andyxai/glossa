import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AUTO_MERGE_CONFIDENCE,
  PREFERRED_RELATION_TYPES,
  REVIEW_CONFIDENCE,
  applyEntityMergeDecisions,
  entityId,
  similarEntityPairs,
  mergeEntities,
  mergeRelations,
  needsReview,
  normalizeEntityName,
  normalizeRelationType,
} from './entities.ts'

test('实体名规范化忽略全半角、引号与空白', () => {
  assert.equal(normalizeEntityName('《系统 思维》'), '系统思维')
  assert.equal(normalizeEntityName('  ＡＩ　系统 '), 'ai系统')
  assert.equal(normalizeEntityName('“反馈”'), '反馈')
})

test('同义别名合并为一个实体并保留回退映射', () => {
  const result = mergeEntities([
    {
      localId: 't1',
      name: '系统思维',
      type: 'concept',
      aliases: ['系统思考'],
      sourceCfis: ['cfi1'],
      confidence: 0.9,
    },
    {
      localId: 't2',
      name: '系统思考',
      type: 'concept',
      sourceCfis: ['cfi2', 'cfi3'],
      confidence: 0.8,
    },
  ])

  assert.equal(result.entities.length, 1)
  assert.equal(result.mergedCount, 1)
  const entity = result.entities[0]
  assert.equal(entity.canonicalName, '系统思考')
  assert.equal(entity.id, entityId('系统思考', 'concept'))
  assert.deepEqual(entity.sourceCfis, ['cfi1', 'cfi2', 'cfi3'])
  assert.ok(entity.aliases.includes('系统思维'))
  assert.deepEqual([...entity.mergedLocalIds].sort(), ['t1', 't2'])
  assert.equal(result.mapping.get('t1'), entity.id)
  assert.equal(result.mapping.get('t2'), entity.id)
})

test('别名桥接的两个桶合并为一个实体', () => {
  const result = mergeEntities([
    { localId: 'a', name: '甲', aliases: ['共同'], sourceCfis: ['c1'], type: 'term' },
    { localId: 'b', name: '乙', aliases: ['共同'], sourceCfis: ['c2'], type: 'term' },
    { localId: 'c', name: '丙', aliases: ['甲', '乙'], sourceCfis: ['c3'], type: 'term' },
  ])
  assert.equal(result.entities.length, 1)
  assert.equal(result.mapping.get('a'), result.mapping.get('b'))
  assert.equal(result.mapping.get('b'), result.mapping.get('c'))
})

test('关系去重：并集溯源、取最大权重、丢弃无源', () => {
  const { entities, mapping } = mergeEntities([
    { localId: 'a', name: '甲', sourceCfis: ['c1'], type: 'concept' },
    { localId: 'b', name: '乙', sourceCfis: ['c2'], type: 'concept' },
  ])
  assert.equal(entities.length, 2)

  const result = mergeRelations(
    [
      {
        srcLocalId: 'a',
        dstLocalId: 'b',
        type: 'part_of',
        weight: 0.5,
        provenanceCfis: ['c1'],
      },
      {
        srcLocalId: 'a',
        dstLocalId: 'b',
        type: 'part_of',
        weight: 0.9,
        provenanceCfis: ['c2', 'c1'],
      },
      {
        srcLocalId: 'a',
        dstLocalId: 'b',
        type: 'causes',
        provenanceCfis: [],
      },
      { srcLocalId: 'a', dstLocalId: 'a', type: 'part_of', provenanceCfis: ['c1'] },
      { srcLocalId: 'a', dstLocalId: 'ghost', type: 'part_of', provenanceCfis: ['c1'] },
    ],
    mapping,
  )

  assert.equal(result.relations.length, 1)
  assert.equal(result.relations[0].type, 'part_of')
  assert.equal(result.relations[0].weight, 0.9)
  assert.deepEqual(result.relations[0].provenanceCfis, ['c1', 'c2'])
  assert.deepEqual(result.discarded, {
    missingProvenance: 1,
    unresolvedEndpoint: 1,
    selfLoop: 1,
  })
})

test('名称相近且同类型的实体进入裁定候选，不同类型不送', () => {
  const { entities } = mergeEntities([
    { localId: 'a', name: '机器学习', sourceCfis: ['c1'], type: 'concept' },
    { localId: 'b', name: '机器学习方法', sourceCfis: ['c2'], type: 'concept' },
    { localId: 'c', name: '机器学习', sourceCfis: ['c3'], type: 'person' },
  ])
  const pairs = similarEntityPairs(entities)
  assert.equal(pairs.length, 1)
  assert.equal(pairs[0].leftId, entityId('机器学习', 'concept'))
  assert.equal(pairs[0].rightId, entityId('机器学习方法', 'concept'))
})

test('高置信裁定结果合并实体并重写映射，低置信保持独立', () => {
  const base = mergeEntities([
    { localId: 'a', name: '机器学习', sourceCfis: ['c1'], type: 'concept' },
    { localId: 'b', name: '机器学习方法', sourceCfis: ['c2', 'c3'], type: 'concept' },
    { localId: 'c', name: '统计学习', sourceCfis: ['c4'], type: 'concept' },
  ])
  assert.equal(base.entities.length, 3)

  const merged = applyEntityMergeDecisions(base, [
    {
      leftId: entityId('机器学习', 'concept'),
      rightId: entityId('机器学习方法', 'concept'),
      same: true,
      confidence: 0.95,
    },
    {
      leftId: entityId('机器学习', 'concept'),
      rightId: entityId('统计学习', 'concept'),
      same: true,
      confidence: AUTO_MERGE_CONFIDENCE - 0.1,
    },
    {
      leftId: entityId('统计学习', 'concept'),
      rightId: 'concept:不存在',
      same: true,
      confidence: 1,
    },
  ])

  assert.equal(merged.entities.length, 2)
  assert.equal(merged.mergedCount, 1)
  const winner = merged.entities.find((entity) => entity.id === entityId('机器学习方法', 'concept'))
  assert.ok(winner)
  assert.ok(winner?.aliases.includes('机器学习'))
  assert.deepEqual(winner?.mergedLocalIds.sort(), ['a', 'b'])
  assert.equal(merged.mapping.get('a'), winner?.id)
  assert.equal(merged.mapping.get('b'), winner?.id)
  assert.equal(merged.mapping.get('c'), entityId('统计学习', 'concept'))
})

test('低置信或锚点未解析进复核', () => {
  assert.equal(needsReview({ sourceCfis: ['a'], confidence: 0.9 }, 1), false)
  assert.equal(needsReview({ sourceCfis: ['a'], confidence: REVIEW_CONFIDENCE - 0.01 }, 1), true)
  assert.equal(needsReview({ sourceCfis: ['a', 'b'], confidence: 0.9 }, 1), true)
  assert.equal(needsReview({ sourceCfis: [], confidence: 0.9 }, 0), true)
})

test('关系类型规整：去空白、英文小写、同义词映射到偏好集合', () => {
  assert.deepEqual(PREFERRED_RELATION_TYPES, [
    '前置',
    '包含',
    '对比',
    '因果',
    '应用',
    '协作',
    '风险',
    '扩展',
  ])
  assert.deepEqual(normalizeRelationType(' 对比 '), { type: '对比', preferred: true })
  assert.deepEqual(normalizeRelationType('前 置'), { type: '前置', preferred: true })
  assert.deepEqual(normalizeRelationType('CAUSES'), { type: '因果', preferred: true })
  assert.deepEqual(normalizeRelationType('Part_Of\t'), { type: 'part_of', preferred: false })
  assert.deepEqual(normalizeRelationType('supports'), { type: 'supports', preferred: false })
  assert.deepEqual(normalizeRelationType('自 定义'), { type: '自定义', preferred: false })
  // 对称类型同样进偏好集合；英文与中文同义词都要命中。
  assert.deepEqual(normalizeRelationType('WORKS_WITH'), { type: '协作', preferred: true })
  assert.deepEqual(normalizeRelationType('搭档'), { type: '协作', preferred: true })
  assert.deepEqual(normalizeRelationType('pitfall'), { type: '风险', preferred: true })
  assert.deepEqual(normalizeRelationType('陷阱'), { type: '风险', preferred: true })
  assert.deepEqual(normalizeRelationType('Builds_On'), { type: '扩展', preferred: true })
  assert.deepEqual(normalizeRelationType('延伸'), { type: '扩展', preferred: true })
  // 补回 Rust 侧曾漏掉的英文「应用」同义词。
  assert.deepEqual(normalizeRelationType('application'), { type: '应用', preferred: true })
  assert.deepEqual(normalizeRelationType('uses'), { type: '应用', preferred: true })
})

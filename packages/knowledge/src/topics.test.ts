import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  TOPIC_DEFAULT_MAX,
  buildTopicPlan,
  planTopics,
  topicJaccard,
  topicStability,
  type Topic,
  type TopicEntity,
  type TopicPlanInput,
  type TopicRelation,
} from './topics.ts'

const entity = (
  id: string,
  name: string,
  bookIds: string[] = ['b1'],
  importance = 1,
): TopicEntity => ({ id, name, type: 'concept', bookIds, importance })

const relation = (from: string, to: string, type = '对比', weight = 1): TopicRelation => ({
  from,
  to,
  type,
  weight,
})

const allTopicEntityIds = (topics: Topic[]): string[] => topics.flatMap((topic) => topic.entityIds)

const fixture = (): TopicPlanInput => ({
  seed: 'domain-v1',
  entities: [
    entity('concept:a', '概念甲', ['b1', 'b2'], 2),
    entity('concept:b', '概念乙', ['b1'], 1.5),
    entity('concept:c', '概念丙', ['b2'], 1),
    entity('concept:d', '概念丁', ['b1'], 1),
    entity('concept:e', '概念戊', ['b1', 'b2'], 1.2),
    entity('concept:f', '概念己', ['b2'], 1),
  ],
  relations: [
    relation('concept:a', 'concept:b', '对比'),
    relation('concept:b', 'concept:c', '因果'),
    relation('concept:d', 'concept:e', '对比'),
    relation('concept:e', 'concept:f', '包含'),
  ],
  rules: {
    max: 5,
    minEntities: 2,
    preferRelationTypes: ['对比'],
    pin: ['concept:e'],
    exclude: ['concept:f'],
  },
})

test('同输入同 seed：实体与关系顺序打乱后结果完全一致', () => {
  const input = fixture()
  const first = planTopics(input)
  const reversed: TopicPlanInput = {
    ...input,
    entities: [...input.entities].reverse(),
    relations: [...(input.relations ?? [])].reverse(),
    rules: {
      ...input.rules,
      preferRelationTypes: [...(input.rules?.preferRelationTypes ?? [])].reverse(),
      pin: [...(input.rules?.pin ?? [])].reverse(),
      exclude: [...(input.rules?.exclude ?? [])].reverse(),
    },
  }
  const second = planTopics(reversed)
  assert.deepEqual(second, first)
  assert.deepEqual(planTopics(input), first)
  assert.ok(first.length > 0)
  for (const topic of first) {
    assert.deepEqual(topic.entityIds, [...topic.entityIds].sort())
    assert.deepEqual(topic.bookIds, [...topic.bookIds].sort())
  }
})

test('exclude 不进任何主题，pin 必入主题', () => {
  const plan = buildTopicPlan({
    seed: 7,
    entities: [
      entity('concept:a', '泛化', ['b1', 'b2']),
      entity('concept:b', '过拟合', ['b1']),
      entity('concept:c', '边界', ['b1']),
      entity('concept:d', '例子', ['b2']),
      entity('concept:e', '钉选概念', ['b1']),
      entity('concept:f', '过拟合特例', ['b1']),
    ],
    relations: [
      relation('concept:a', 'concept:b', '对比'),
      relation('concept:b', 'concept:c', '对比'),
      relation('concept:c', 'concept:d', '对比'),
    ],
    rules: {
      max: 5,
      minEntities: 2,
      preferRelationTypes: ['对比'],
      pin: ['concept:e'],
      exclude: ['concept:c'],
      excludeKeywords: ['过拟合特例'],
    },
  })

  const ids = allTopicEntityIds(plan.topics)
  assert.ok(!ids.includes('concept:c'))
  assert.ok(!ids.includes('concept:f'))
  assert.ok(ids.includes('concept:e'), 'pin 必须进入主题')
  assert.deepEqual(plan.excludedEntityIds, ['concept:c', 'concept:f'])
  assert.ok(plan.topics.some((topic) => topic.entityIds.includes('concept:a')))
})

test('主题数不超过 max，成员数不足 minEntities 的簇不成主题', () => {
  const entities = Array.from({ length: 8 }, (_, index) =>
    entity(`concept:e${index}`, `实体${index}`),
  )
  const relations = [
    relation('concept:e0', 'concept:e1', '因果'),
    relation('concept:e2', 'concept:e3', '因果'),
    relation('concept:e4', 'concept:e5', '因果'),
    relation('concept:e6', 'concept:e7', '因果'),
  ]
  const topics = planTopics({
    seed: 1,
    entities,
    relations,
    rules: { max: 3, minEntities: 2, preferRelationTypes: ['因果'] },
  })
  assert.equal(topics.length, 3)
  assert.ok(topics.length <= 3)
  for (const topic of topics) assert.ok(topic.entityIds.length >= 2)

  const strict = planTopics({
    seed: 1,
    entities,
    relations,
    rules: { max: 3, minEntities: 3, preferRelationTypes: ['因果'] },
  })
  assert.equal(strict.length, 0)
})

test('优先按 preferRelationTypes 聚类', () => {
  const entities = [
    entity('concept:a', '甲'),
    entity('concept:b', '乙'),
    entity('concept:c', '丙'),
    entity('concept:d', '丁'),
  ]
  const relations = [
    relation('concept:a', 'concept:b', '对比'),
    relation('concept:c', 'concept:d', '因果'),
  ]

  const contrast = planTopics({
    seed: 1,
    entities,
    relations,
    rules: { max: 4, minEntities: 2, preferRelationTypes: ['对比'] },
  })
  assert.equal(contrast.length, 1)
  assert.deepEqual(contrast[0].entityIds, ['concept:a', 'concept:b'])

  const causal = planTopics({
    seed: 1,
    entities,
    relations,
    rules: { max: 4, minEntities: 2, preferRelationTypes: ['因果'] },
  })
  assert.equal(causal.length, 1)
  assert.deepEqual(causal[0].entityIds, ['concept:c', 'concept:d'])
})

test('两版书之间的主题稳定度 >= 0.7', () => {
  const v1: TopicPlanInput = {
    seed: 'stable',
    entities: [
      entity('concept:a', '甲', ['b1']),
      entity('concept:b', '乙', ['b1']),
      entity('concept:c', '丙', ['b1']),
      entity('concept:d', '丁', ['b1']),
      entity('concept:e', '戊', ['b1']),
      entity('concept:f', '己', ['b1']),
    ],
    relations: [
      relation('concept:a', 'concept:b', '对比'),
      relation('concept:b', 'concept:c', '对比'),
      relation('concept:d', 'concept:e', '对比'),
      relation('concept:e', 'concept:f', '对比'),
    ],
    rules: { max: 4, minEntities: 2, preferRelationTypes: ['对比'] },
  }
  const v2: TopicPlanInput = {
    ...v1,
    entities: [...v1.entities, entity('concept:g', '庚', ['b2'], 1.4)],
    relations: [...(v1.relations ?? []), relation('concept:c', 'concept:g', '对比')],
  }

  const before = planTopics(v1)
  const after = planTopics(v2)
  assert.equal(before.length, 2)
  assert.equal(after.length, 2)
  const stability = topicStability(before, after)
  assert.ok(stability >= 0.7, `稳定度 ${stability} 应 >= 0.7`)
  assert.equal(stability, 0.875)

  assert.equal(topicJaccard({ entityIds: ['a', 'b', 'c'] }, { entityIds: ['a', 'b', 'd'] }), 0.5)

  const reused = planTopics({ ...v2, previous: before })
  const beforeSlugs = new Set(before.map((topic) => topic.slug))
  assert.ok(reused.every((topic) => beforeSlugs.has(topic.slug)))
})

test('规则边界被约束在 3–24 与 2–8', () => {
  const entities: TopicEntity[] = []
  const relations: TopicRelation[] = []
  for (let index = 0; index < 30; index += 1) {
    const left = `concept:p${index}`
    const right = `concept:q${index}`
    entities.push(entity(left, `左${index}`), entity(right, `右${index}`))
    relations.push(relation(left, right, '因果'))
  }
  const capped = planTopics({
    entities,
    relations,
    rules: { max: 100, minEntities: 2, preferRelationTypes: ['因果'] },
  })
  assert.ok(capped.length <= 24)
  assert.equal(capped.length, 24)

  const chain = Array.from({ length: 9 }, (_, index) => entity(`concept:c${index}`, `链${index}`))
  const chainRelations = Array.from({ length: 8 }, (_, index) =>
    relation(`concept:c${index}`, `concept:c${index + 1}`, '因果'),
  )
  const lowered = planTopics({
    entities: chain,
    relations: chainRelations,
    rules: { max: 3, minEntities: 99, preferRelationTypes: ['因果'] },
  })
  assert.equal(lowered.length, 1)
  assert.equal(lowered[0].entityIds.length, 9)
  assert.equal(TOPIC_DEFAULT_MAX, 12)
})

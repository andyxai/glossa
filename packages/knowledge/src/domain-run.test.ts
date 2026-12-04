import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDomainSynthesisPrompt, parseDomainSynthesis } from './domain-synthesis.ts'
import { compileDomainPages, packEvidenceForTopics } from './domain-run.ts'
import type {
  DomainBook,
  DomainDescriptor,
  DomainEntity,
  DomainRelation,
  DomainRules,
  DomainSynthesisPort,
} from './domain-compile.ts'
import type { EvidenceItem } from './synthesis.ts'
import { planTopics, type Topic } from './topics.ts'

const domain: DomainDescriptor = {
  id: 'domain:ml',
  name: '机器学习',
  description: '监督学习与泛化的边界。',
  pinnedEntityIds: ['concept:过拟合'],
}

const rules: DomainRules = {
  version: 1,
  topics: { max: 6, minEntities: 2, preferRelationTypes: ['因果', '对比'] },
  questions: { focus: ['边界条件'], avoid: ['人名'] },
  output: { language: 'zh', maxClaimsPerSection: 6 },
}

const books: DomainBook[] = [
  { id: 'b1', title: '机器学习', role: 'core', weight: 1.5, version: 3 },
  { id: 'b2', title: '统计学习', role: 'adjacent', weight: 0.8, version: 2 },
]

const entities: DomainEntity[] = [
  { id: 'concept:监督学习', name: '监督学习', bookIds: ['b1', 'b2'] },
  { id: 'concept:无监督学习', name: '无监督学习', bookIds: ['b1'] },
  { id: 'concept:过拟合', name: '过拟合', bookIds: ['b1'], mode: 'pin' },
  { id: 'concept:泛化', name: '泛化', bookIds: ['b2'] },
  { id: 'concept:偏差', name: '偏差', bookIds: ['b1'] },
  { id: 'concept:方差', name: '方差', bookIds: ['b1'] },
]

const relations: DomainRelation[] = [
  { from: 'concept:监督学习', to: 'concept:无监督学习', type: '对比' },
  { from: 'concept:过拟合', to: 'concept:泛化', type: '因果' },
  { from: 'concept:偏差', to: 'concept:方差', type: '因果' },
  { from: 'concept:监督学习', to: 'concept:泛化', type: '包含' },
]

const evidence: EvidenceItem[] = entities.flatMap((entity) =>
  entity.bookIds.map((bookId) => ({
    id: `${entity.id}|${bookId}|card`,
    entityId: entity.id,
    bookId,
    definition: `${entity.name}的定义`,
    points: [`${entity.name}的要点`],
  })),
)

const topics = (): Topic[] =>
  planTopics({
    entities: entities.map((entity) => ({
      id: entity.id,
      name: entity.name,
      bookIds: [...entity.bookIds],
      importance: 1,
    })),
    relations,
    rules: { max: 6, minEntities: 2, pin: ['concept:过拟合'] },
    seed: domain.id,
  })

const goodPort: DomainSynthesisPort = {
  synthesize: async (request) => {
    const first = request.evidence[0].id as string
    return {
      claims: [
        { section: '一句话结论', text: `${request.topic.title}的结论。`, evidence: [first] },
        { section: '共识', text: `${request.topic.title}的共识。`, evidence: [first] },
      ],
    }
  },
}

test('领域综合提示词带证据 id、关注/避免项与固定节', () => {
  const target = topics()[0]
  const prompt = buildDomainSynthesisPrompt({
    topic: target,
    entities: entities
      .filter((entity) => target.entityIds.includes(entity.id))
      .map((entity) => ({
        id: entity.id,
        name: entity.name,
        type: entity.type,
        bookIds: [...entity.bookIds],
        importance: 1,
      })),
    books,
    rules,
    evidence: evidence.filter((item) => target.entityIds.includes(item.entityId ?? '')),
  })
  assert.ok(prompt.system.includes('只输出一个 JSON 对象'))
  assert.ok(prompt.system.includes('证据 id'))
  assert.ok(prompt.system.includes('共识、分歧与边界'))
  assert.ok(!prompt.system.includes('证据与出处'))
  assert.ok(prompt.user.includes(`主题：${target.title}`))
  assert.ok(prompt.user.includes('- 关注：边界条件'))
  assert.ok(prompt.user.includes('- 避免：人名'))
  assert.ok(prompt.user.includes(`[${target.entityIds[0]}|`))
  assert.ok(prompt.user.includes('成员书：'))
  assert.ok(prompt.user.includes('《机器学习》'))
})

test('领域综合解析接受围栏 JSON、去重证据并跳过残缺条目', () => {
  const parsed = parseDomainSynthesis(
    '```json\n{"claims":[' +
      '{"text":" 有证据 ", "evidence":["a","a"," b "], "section":"共识"},' +
      '{"text":"", "evidence":["a"]},' +
      '{"text":"无证据", "evidence":[]},' +
      '{"text":"数字 3.5", "evidence":"a"}' +
      ']}\n```',
  )
  assert.equal(parsed.claims.length, 1)
  assert.equal(parsed.claims[0].text, '有证据')
  assert.deepEqual(parsed.claims[0].evidence, ['a', 'b'])
  assert.equal(parsed.claims[0].section, '共识')
})

test('领域综合解析拒绝散文与无有效论断，交给降级路径', () => {
  assert.throws(() => parseDomainSynthesis('主题页写好了'), /JSON/)
  assert.throws(() => parseDomainSynthesis('{"claims":[]}'), /没有任何带证据的论断/)
  assert.throws(() => parseDomainSynthesis('{"claims":{}}'), /缺少 claims 数组/)
})

test('按主题裁证据：实体与书都必须在主题内，并遵守条数/字符上限', () => {
  const planned = topics()
  const all = packEvidenceForTopics(evidence, planned)
  for (const topic of planned) {
    const picked = all.get(topic.slug) ?? []
    assert.ok(picked.length > 0)
    for (const item of picked) {
      assert.ok(topic.entityIds.includes(item.entityId ?? ''))
      assert.ok(topic.bookIds.includes(item.bookId ?? ''))
    }
  }
  const capped = packEvidenceForTopics(evidence, planned, { maxItems: 1 })
  for (const topic of planned) {
    assert.equal((capped.get(topic.slug) ?? []).length, 1)
  }
  const tiny = packEvidenceForTopics(evidence, planned, { maxItems: 30, maxChars: 12 })
  for (const topic of planned) {
    assert.equal((tiny.get(topic.slug) ?? []).length, 1, '至少保留第一条')
  }
})

test('编译一次输出概览在前、主题页引用率 100% 且进度单调', async () => {
  const seen: Array<{ stage: string; done: number; total: number }> = []
  const result = await compileDomainPages({
    snapshot: { domain, books, entities, relations, evidence },
    port: goodPort,
    onProgress: (progress) => seen.push(progress),
  })
  const planned = topics()
  assert.equal(result.pages[0].path, 'index.md')
  assert.equal(result.pages.length, planned.length + 1)
  assert.equal(result.topics.length, planned.length)
  assert.ok(result.pages[0].content.includes('## 领域范围'))
  assert.ok(result.pages[0].content.includes('## 主题地图'))
  assert.ok(result.pages[0].content.includes('《机器学习》'))
  for (const report of result.reports) {
    assert.equal(report.citationRate, 1)
    assert.equal(report.failed, false)
    assert.equal(report.degraded, false)
  }
  assert.equal(seen[0].stage, 'overview')
  assert.equal(seen.at(-1)?.stage, 'done')
  const topicProgress = seen.filter((item) => item.stage === 'topics')
  assert.equal(topicProgress.length, planned.length)
  assert.deepEqual(
    topicProgress.map((item) => item.done),
    topicProgress.map((_, index) => index + 1),
  )
})

test('单个主题模型失败只降级该主题，其他主题照常出页', async () => {
  const planned = topics()
  const target = planned[0].slug
  const port: DomainSynthesisPort = {
    synthesize: async (request) => {
      if (request.topic.slug === target) throw new Error('模型超时')
      return goodPort.synthesize(request)
    },
  }
  const result = await compileDomainPages({
    snapshot: { domain, books, entities, relations, evidence },
    port,
  })
  assert.equal(result.pages.length, planned.length + 1)
  const failed = result.reports.find((report) => report.slug === target)
  assert.ok(failed?.failed)
  assert.equal(failed.degraded, false, '失败与降级是两条独立标记')
  assert.equal(failed.degradedMarker, null)
  assert.ok(result.warnings.some((warning) => warning.code === 'topic_synthesis_failed'))
  const page = result.pages.find((item) => item.slug === target)
  assert.ok(page?.content.includes('## 证据清单'))
  for (const report of result.reports.filter((item) => item.slug !== target)) {
    assert.equal(report.failed, false)
  }
})

test('没有证据时不生成主题页，只留概览并记 warning', async () => {
  const result = await compileDomainPages({
    snapshot: { domain, books, entities, relations, evidence: [] },
    port: goodPort,
  })
  assert.equal(result.pages.length, 1)
  assert.equal(result.pages[0].path, 'index.md')
  assert.ok(result.warnings.every((warning) => warning.code === 'topic_without_evidence'))
  assert.ok(result.warnings.length >= 1)
})

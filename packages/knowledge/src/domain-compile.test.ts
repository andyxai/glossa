import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DOMAIN_INDEX_SECTIONS,
  DOMAIN_OPEN_QUESTION_SECTIONS,
  buildDomainComparisonPages,
  buildDomainCompileInput,
  buildOpenQuestionsPage,
  compileDomainTopics,
  synthesizeDomainOverview,
  type DomainBook,
  type DomainDescriptor,
  type DomainEntity,
  type DomainRelation,
  type DomainRules,
  type DomainSynthesisPort,
  type EvidenceByEntity,
  type EvidenceByTopic,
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
  scope: {
    includeKeywords: [],
    excludeKeywords: ['框架'],
    languages: ['zh'],
  },
  topics: {
    max: 6,
    minEntities: 2,
    preferRelationTypes: ['对比', '因果'],
  },
  comparisons: [
    {
      left: '监督学习',
      right: '无监督学习',
      why: '边界最常混',
      differences: ['监督学习有标签，无监督学习无标签。'],
    },
  ],
  questions: { focus: ['边界条件'], avoid: ['人名'] },
  output: { language: 'zh', tone: '教科书', maxClaimsPerSection: 6 },
}

const books: DomainBook[] = [
  { id: 'b1', title: '机器学习', role: 'core', weight: 1.5, version: 3 },
  { id: 'b2', title: '统计学习', role: 'adjacent', weight: 0.8, version: 2 },
]

const entities: DomainEntity[] = [
  { id: 'concept:监督学习', name: '监督学习', bookIds: ['b1', 'b2'] },
  { id: 'concept:无监督学习', name: '无监督学习', bookIds: ['b1'] },
  { id: 'concept:过拟合', name: '过拟合', bookIds: ['b1'], mode: 'pin' },
  { id: 'concept:泛化', name: '泛化', bookIds: ['b2', 'b3'] },
  { id: 'concept:偏差', name: '偏差', bookIds: ['b1'] },
  { id: 'concept:方差', name: '方差', bookIds: ['b1'] },
  { id: 'concept:噪声', name: '噪声', bookIds: ['b2'], mode: 'exclude' },
  { id: 'concept:外部', name: '外部概念', bookIds: ['b9'] },
]

const relations: DomainRelation[] = [
  { from: 'concept:监督学习', to: 'concept:无监督学习', type: '对比' },
  { from: 'concept:过拟合', to: 'concept:泛化', type: '因果' },
  { from: 'concept:偏差', to: 'concept:方差', type: '因果' },
  { from: 'concept:监督学习', to: 'concept:泛化', type: '包含' },
  { from: 'concept:外部', to: 'concept:监督学习', type: '对比' },
]

const buildInput = (overrides: Partial<Parameters<typeof buildDomainCompileInput>[0]> = {}) =>
  buildDomainCompileInput({ domain, rules, books, entities, relations, ...overrides })

const evidenceFor = (topic: Topic): EvidenceItem[] =>
  topic.entityIds.map((entityId, index) => ({
    id: `${entityId}|b1|${index + 1}`,
    entityId,
    bookId: 'b1',
    chapterIndex: index + 1,
    text: `${entityId} 在书中的定义。`,
  }))

const evidenceByTopics = (topics: readonly Topic[]): EvidenceByTopic =>
  Object.fromEntries(topics.map((topic) => [topic.slug, evidenceFor(topic)]))

const goodPort: DomainSynthesisPort = {
  synthesize: async (request) => {
    const first = request.evidence[0]?.id as string
    return {
      claims: [
        { section: '一句话结论', text: `${request.topic.title}的一句话结论。`, evidence: [first] },
        { section: '共识', text: `${request.topic.title}在书中有共识。`, evidence: [first] },
        { section: '机制与因果', text: `${request.topic.title}有机制说明。`, evidence: [first] },
        {
          section: '开放问题',
          text: `${request.topic.title}仍有开放问题。`,
          evidence: ['evidence:missing'],
        },
      ],
    }
  },
}

test('buildDomainCompileInput 收敛成员书、角色权重、pin/exclude 与偏好关系', () => {
  const input = buildInput()
  const ids = input.entities.map((entity) => entity.id)
  assert.ok(!ids.includes('concept:外部'))
  assert.ok(ids.includes('concept:噪声'), 'exclude 实体仍保留在规划输入中，由规则排除')
  assert.deepEqual(input.excludedEntityIds, ['concept:噪声'])
  assert.deepEqual(input.pinnedEntityIds, ['concept:过拟合'])

  const supervised = input.entities.find((entity) => entity.id === 'concept:监督学习')
  assert.deepEqual(supervised?.bookIds, ['b1', 'b2'])
  assert.equal(supervised?.importance, 1.5)
  const generalization = input.entities.find((entity) => entity.id === 'concept:泛化')
  assert.deepEqual(generalization?.bookIds, ['b2'])
  assert.equal(generalization?.importance, 0.8)

  assert.deepEqual(input.rules.preferRelationTypes, ['对比', '因果'])
  assert.deepEqual(input.rules.excludeKeywords, ['框架'])
  assert.ok(
    input.warnings.some((warning) => warning.code === 'entity_outside_books'),
    '应报告成员书外的实体',
  )

  const topics = planTopics(input.planInput)
  const topicEntityIds = topics.flatMap((topic) => topic.entityIds)
  assert.ok(!topicEntityIds.includes('concept:噪声'))
  assert.ok(topicEntityIds.includes('concept:过拟合'), 'pin 必须进入主题')
})

test('buildDomainCompileInput 对输入顺序不敏感，且排除优先于钉选', () => {
  const first = buildInput()
  const reversed = buildDomainCompileInput({
    domain,
    rules,
    books: [...books].reverse(),
    entities: [...entities].reverse(),
    relations: [...relations].reverse(),
  })
  assert.deepEqual(reversed, first)

  const conflict = buildInput({
    domain: {
      ...domain,
      pinnedEntityIds: ['concept:过拟合', 'concept:不存在'],
      excludedEntityIds: ['concept:过拟合'],
    },
  })
  assert.deepEqual(conflict.pinnedEntityIds, [])
  assert.ok(conflict.excludedEntityIds.includes('concept:过拟合'))
  assert.ok(conflict.warnings.some((warning) => warning.code === 'pin_and_exclude'))
  assert.ok(conflict.warnings.some((warning) => warning.code === 'pin_outside_scope'))
})

test('compileDomainTopics 主题页引用率 100% 且路径稳定', async () => {
  const input = buildInput()
  const topics = planTopics(input.planInput)
  assert.ok(topics.length >= 3)
  const result = await compileDomainTopics({
    input,
    port: goodPort,
    evidenceByTopic: evidenceByTopics(topics),
  })

  assert.equal(result.pages.length, topics.length)
  assert.equal(result.reports.length, topics.length)
  for (const report of result.reports) {
    assert.equal(report.citationRate, 1)
    assert.equal(report.droppedCount, 1)
    assert.equal(report.degraded, false)
    assert.ok(report.path.startsWith('topics/'))
    assert.ok(report.path.endsWith('.md'))
  }
  for (const page of result.pages) {
    assert.ok(page.path.startsWith('topics/'))
    assert.ok(page.path.endsWith('.md'))
    assert.ok(page.content.includes('## 一句话结论'))
    assert.ok(page.content.includes('（证据：'))
    assert.ok(page.content.includes('generated-by: glossa'))
  }
})

test('compileDomainTopics 证据缺失超过 30% 时降级并标记在页首', async () => {
  const input = buildInput()
  const topics = planTopics(input.planInput)
  const target = topics[0]
  const evidence: EvidenceItem[] = [
    evidenceFor(target)[0],
    {
      id: `${target.entityIds[1]}|b1|9`,
      entityId: target.entityIds[1],
      bookId: 'b1',
      chapterIndex: 9,
      missing: true,
    },
    {
      id: `${target.entityIds[0]}|b1|10`,
      entityId: target.entityIds[0],
      bookId: 'b1',
      chapterIndex: 10,
    },
  ]
  const result = await compileDomainTopics({
    input,
    port: goodPort,
    evidenceByTopic: { ...evidenceByTopics(topics), [target.slug]: evidence },
  })
  const report = result.reports.find((item) => item.slug === target.slug)
  assert.ok(report)
  assert.equal(report.degraded, true)
  assert.equal(report.degradedMarker, 'synthesis_degraded')
  assert.ok(report.evidenceMissingRatio > 0.3)
  const page = result.pages.find((item) => item.slug === target.slug)
  assert.ok(page)
  assert.ok(page.content.startsWith('---\n'))
  assert.ok(page.content.includes('synthesis_degraded: true'))
  assert.ok(page.content.indexOf('synthesis_degraded') < page.content.indexOf('# '))
  assert.ok(page.content.includes('## 证据清单'))
})

test('compileDomainTopics 论断丢弃率超过 30% 也降级为证据清单', async () => {
  const input = buildInput()
  const topics = planTopics(input.planInput)
  const target = topics[0]
  const evidenceByTopic = evidenceByTopics(topics)
  const port: DomainSynthesisPort = {
    synthesize: async (request) => {
      if (request.topic.slug !== target.slug) {
        return goodPort.synthesize(request)
      }
      const first = request.evidence[0]?.id as string
      return {
        claims: [
          { section: '共识', text: '有证据的论断。', evidence: [first] },
          { section: '共识', text: '无证据的论断。', evidence: ['ghost'] },
        ],
      }
    },
  }
  const result = await compileDomainTopics({ input, port, evidenceByTopic })
  const report = result.reports.find((item) => item.slug === target.slug)
  assert.ok(report)
  assert.equal(report.droppedCount, 1)
  assert.equal(report.dropRate, 0.5)
  assert.equal(report.degraded, true)
  const page = result.pages.find((item) => item.slug === target.slug)
  assert.ok(page?.content.includes('synthesis_degraded: true'))
  assert.ok(page?.content.includes('论断缺失 50.0%'))
})

test('compileDomainTopics 无证据主题跳过并记 warning，单主题失败保留清单页', async () => {
  const input = buildInput()
  const topics = planTopics(input.planInput)
  const skipped = topics[0]
  const failing = topics[1]
  const evidenceByTopic = evidenceByTopics(topics)
  delete (evidenceByTopic as Record<string, EvidenceItem[]>)[skipped.slug]

  const port: DomainSynthesisPort = {
    synthesize: async (request) => {
      if (request.topic.slug === failing.slug) throw new Error('模型超时')
      return goodPort.synthesize(request)
    },
  }
  const result = await compileDomainTopics({ input, port, evidenceByTopic })
  assert.ok(!result.pages.some((page) => page.slug === skipped.slug))
  assert.ok(
    result.warnings.some(
      (warning) => warning.code === 'topic_without_evidence' && warning.topicSlug === skipped.slug,
    ),
  )
  const failedPage = result.pages.find((page) => page.slug === failing.slug)
  assert.ok(failedPage)
  assert.ok(failedPage.content.includes('## 证据清单'))
  assert.ok(
    result.warnings.some(
      (warning) => warning.code === 'topic_synthesis_failed' && warning.topicSlug === failing.slug,
    ),
  )
  assert.equal(result.reports.find((report) => report.slug === failing.slug)?.failed, true)
})

test('compileDomainTopics 同一输入重复调用深相等', async () => {
  const input = buildInput()
  const topics = planTopics(input.planInput)
  const evidenceByTopic = evidenceByTopics(topics)
  const first = await compileDomainTopics({ input, port: goodPort, evidenceByTopic })
  const second = await compileDomainTopics({ input, port: goodPort, evidenceByTopic })
  assert.deepEqual(second, first)
})

test('synthesizeDomainOverview 含必备节、主题清单、覆盖书与待复核项', () => {
  const input = buildInput()
  const topics = planTopics(input.planInput)
  const page = synthesizeDomainOverview({
    domain: { ...domain, books },
    topics,
    counts: {
      books: 2,
      coreBooks: 1,
      concepts: 8,
      relations: 5,
      topics: topics.length,
      comparisons: 1,
      conflicts: 2,
      openQuestions: 1,
      pendingReview: 2,
      reviewItems: ['关系抽取待复核'],
      conceptList: [
        { id: 'concept:监督学习', name: '监督学习', bookIds: ['b1', 'b2'], importance: 2 },
        { id: 'concept:过拟合', name: '过拟合', bookIds: ['b1'], importance: 1 },
      ],
      conflictList: [{ id: 'c1', summary: '两书对边界的定义不同。', status: 'open' }],
      openQuestionList: [
        {
          question: '小样本下是否仍成立？',
          status: 'open',
          topicSlug: topics[0].slug,
        },
      ],
    },
  })

  assert.equal(page.path, 'index.md')
  const headings = page.content
    .split('\n')
    .map((line) => /^##\s+(.+?)\s*$/.exec(line)?.[1].trim())
    .filter((name): name is string => Boolean(name))
  assert.deepEqual(headings, [...DOMAIN_INDEX_SECTIONS])
  assert.ok(page.content.includes('[core]'))
  assert.ok(page.content.includes('[adjacent]'))
  assert.ok(page.content.includes(`topics/${topics[0].slug}.md`))
  assert.ok(page.content.includes('[[entity:concept:监督学习|监督学习]]'))
  assert.ok(page.content.includes('待复核：2 项'))
  assert.ok(page.content.includes('关系抽取待复核'))
  assert.ok(page.content.includes('generated-by: glossa'))

  const again = synthesizeDomainOverview({
    domain: { ...domain, books },
    topics,
    counts: {
      books: 2,
      coreBooks: 1,
      concepts: 8,
      relations: 5,
      topics: topics.length,
      comparisons: 1,
      conflicts: 2,
      openQuestions: 1,
      pendingReview: 2,
      reviewItems: ['关系抽取待复核'],
      conceptList: [
        { id: 'concept:监督学习', name: '监督学习', bookIds: ['b1', 'b2'], importance: 2 },
        { id: 'concept:过拟合', name: '过拟合', bookIds: ['b1'], importance: 1 },
      ],
      conflictList: [{ id: 'c1', summary: '两书对边界的定义不同。', status: 'open' }],
      openQuestionList: [
        {
          question: '小样本下是否仍成立？',
          status: 'open',
          topicSlug: topics[0].slug,
        },
      ],
    },
  })
  assert.deepEqual(again, page)
})

const comparisonEvidence: EvidenceByEntity = {
  'concept:监督学习': [{ id: 'concept:监督学习|b1|1', text: '用带标签数据训练。' }],
  'concept:无监督学习': [{ id: 'concept:无监督学习|b1|2', text: '从无标签数据发现结构。' }],
}

test('buildDomainComparisonPages 生成左侧/右侧/差异点，缺证据降级', () => {
  const result = buildDomainComparisonPages({
    domain,
    rules,
    entities,
    evidenceByEntity: comparisonEvidence,
  })
  const page = result.pages.find((item) => item.path.includes('监督学习'))
  assert.ok(page)
  assert.ok(page.path.startsWith('comparisons/'))
  assert.ok(page.path.endsWith('.md'))
  assert.ok(page.content.includes('## 左侧：监督学习'))
  assert.ok(page.content.includes('## 右侧：无监督学习'))
  assert.ok(page.content.includes('## 差异点'))
  assert.ok(page.content.includes('监督学习有标签，无监督学习无标签。'))

  const missing = buildDomainComparisonPages({
    domain,
    rules: {
      comparisons: [{ left: '监督学习', right: '不存在的概念', why: '测试缺证据' }],
    },
    entities,
    evidenceByEntity: comparisonEvidence,
  })
  const missingPage = missing.pages[0]
  assert.ok(missingPage.content.includes('证据不足'))
  assert.ok(missing.warnings.some((warning) => warning.code === 'comparison_target_missing'))

  const noEvidence = buildDomainComparisonPages({
    domain,
    rules: { comparisons: [{ left: '监督学习', right: '无监督学习' }] },
    entities,
  })
  assert.ok(noEvidence.pages[0].content.includes('证据不足，暂不判定差异。'))
  assert.ok(noEvidence.warnings.some((warning) => warning.code === 'comparison_without_evidence'))
  assert.deepEqual(
    buildDomainComparisonPages({
      domain,
      rules,
      entities,
      evidenceByEntity: comparisonEvidence,
    }),
    result,
  )
})

test('buildOpenQuestionsPage 汇总冲突、缺失证据与开放问题', () => {
  const page = buildOpenQuestionsPage({
    domain,
    conflicts: [
      { id: 'c1', summary: '两书对边界的定义不同。', status: 'open', topicSlug: '监督学习' },
      {
        id: 'c2',
        summary: '已解决的冲突。',
        status: 'resolved',
        evidence: ['concept:监督学习|b1|1'],
      },
    ],
    missingEvidence: [
      {
        topicSlug: '监督学习',
        topicTitle: '监督学习',
        entityId: 'concept:过拟合',
        bookId: 'b2',
        chapterIndex: 4,
        reason: '尚未抽取',
      },
    ],
    questions: [
      {
        question: '小样本下是否仍成立？',
        status: 'open',
        topicSlug: '监督学习',
        evidence: ['concept:监督学习|b1|1'],
      },
    ],
  })

  assert.equal(page.path, 'open-questions.md')
  const headings = page.content
    .split('\n')
    .map((line) => /^##\s+(.+?)\s*$/.exec(line)?.[1].trim())
    .filter((name): name is string => Boolean(name))
  assert.deepEqual(headings, [...DOMAIN_OPEN_QUESTION_SECTIONS])
  assert.ok(page.content.includes('[[conflict:c1]]'))
  assert.ok(page.content.includes('冲突 c1：缺少证据'))
  assert.ok(page.content.includes('concept:过拟合'))
  assert.ok(page.content.includes('状态 resolved'))
  assert.ok(page.content.includes('小样本下是否仍成立？'))
  assert.ok(page.content.includes('generated-by: glossa'))
})

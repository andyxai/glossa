import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CONCEPT_OUTPUT_SCHEMA,
  RELATION_OUTPUT_SCHEMA,
  RELATION_VERIFY_SCHEMA,
  CompileCancelled,
  assembleCompilation,
  buildConceptPrompt,
  buildRelationPrompt,
  buildRelationVerifyPrompt,
  extractChapter,
  mergeExtraction,
  parseJsonText,
  relatedEdges,
  runCompilePipeline,
  selectedChapters,
  stripRelatedSection,
  validateSchema,
  type CompileChapter,
  type ExtractPort,
  type ExtractionRequest,
} from './pipeline.ts'
import {
  BOOK_INDEX_SECTIONS,
  CHAPTER_SECTIONS,
  CONCEPT_SECTIONS,
  GENERATED_PAGE_MARKER,
  checkPageContract,
} from './wiki.ts'

const chapters: CompileChapter[] = [
  {
    id: 'ch-1',
    index: 0,
    title: '第一章',
    text: '系统思维强调整体与部分的关系。反馈回路描述因果循环。',
    anchors: ['cfi-1a', 'cfi-1b'],
  },
  {
    id: 'ch-2',
    index: 1,
    title: '第二章',
    text: '系统思考需要看到延迟。',
    anchors: ['cfi-2a'],
  },
]

const concept = <T extends Record<string, unknown>>(overrides: T) => ({
  type: 'concept' as const,
  aliases: [],
  definition: '书中给出的定义',
  points: [],
  confidence: 0.9,
  ...overrides,
})

/** 复核阶段默认全部放行；用例要拒绝时自己返回 decisions。 */
const keepAllDecisions = (request: ExtractionRequest): unknown => {
  const count = request.user.split('\n').filter((line) => /^\d+\.\s/.test(line)).length
  return {
    decisions: Array.from({ length: count }, (_, index) => ({
      index: index + 1,
      keep: true,
    })),
  }
}

const happyExtract =
  (calls: ExtractionRequest[]): ExtractPort =>
  async (request) => {
    calls.push(request)
    if (request.stage === 'verify') return keepAllDecisions(request)
    if (request.stage === 'concepts') {
      if (request.chapter.id === 'ch-1') {
        return {
          concepts: [
            concept({
              localId: 'c1',
              name: '系统思维',
              aliases: ['系统思考'],
              definition: '把对象看作相互关联的整体',
              points: ['整体大于部分之和'],
              sourceCfis: ['cfi-1a'],
            }),
            concept({
              localId: 'c2',
              name: '反馈回路',
              definition: '输出反过来影响输入',
              sourceCfis: ['cfi-1b'],
            }),
          ],
        }
      }
      return {
        concepts: [
          concept({
            localId: 'c1',
            name: '系统思考',
            definition: '关注整体与延迟',
            sourceCfis: ['cfi-2a'],
          }),
        ],
      }
    }
    if (request.chapter.id === 'ch-1') {
      return {
        relations: [
          {
            srcLocalId: 'c1',
            dstLocalId: 'c2',
            type: 'implies',
            evidence: '反馈回路描述因果循环',
            weight: 1,
            provenanceCfis: ['cfi-1a'],
            confidence: 0.9,
          },
        ],
      }
    }
    return { relations: [] }
  }

const allAnchors = new Set(['cfi-1a', 'cfi-1b', 'cfi-2a'])

const baseInput = {
  jobId: 'j1',
  bookId: 'b1',
  version: 1,
  depth: 'standard' as const,
  chapters,
}

test('抽取结果解析容忍代码围栏与说明文字', () => {
  assert.deepEqual(parseJsonText('```json\n{"concepts":[]}\n```'), { concepts: [] })
  assert.deepEqual(parseJsonText('结果如下：{"concepts":[]} 以上。'), { concepts: [] })
  assert.throws(() => parseJsonText('没有 JSON'), /不是合法 JSON/)
})

test('抽取结果解析在 JSON 后还有内容时取第一个完整对象', () => {
  assert.deepEqual(parseJsonText('{"concepts":[]}\n\n补充说明：还有一个 {"extra":1}'), {
    concepts: [],
  })
  assert.deepEqual(parseJsonText('{"concepts":[{"name":"含 } 花括号的说明"}]}\n以上。'), {
    concepts: [{ name: '含 } 花括号的说明' }],
  })
})

test('抽取结果解析修复字符串内未转义引号、裸换行与尾逗号', () => {
  const quoted = parseJsonText(
    '{"concepts":[{"localId":"c1","name":"用户记忆","definition":"让 Agent 成为"懂你的助手"。"}]}',
  ) as { concepts: Array<{ definition: string }> }
  assert.equal(quoted.concepts[0].definition, '让 Agent 成为"懂你的助手"。')

  const multiline = parseJsonText(
    '{"concepts":[{"localId":"c1","name":"甲","definition":"第一行\n第二行。","points":["要点一",],}]}',
  ) as { concepts: Array<{ definition: string; points: string[] }> }
  assert.equal(multiline.concepts[0].definition, '第一行\n第二行。')
  assert.deepEqual(multiline.concepts[0].points, ['要点一'])
})

test('抽取结果解析补齐模型漏掉的收尾括号', () => {
  const parsed = parseJsonText(
    '{"relations":[{"srcLocalId":"title","dstLocalId":"c2","type":"包含"}],"概念清单":[{"localId":"c2","名称":"Harness"}]',
  ) as { relations: Array<{ srcLocalId: string }> }
  assert.equal(parsed.relations.length, 1)
  assert.equal(parsed.relations[0].srcLocalId, 'title')

  // 截断在字符串里不猜内容，括号错配也不补。
  assert.throws(() => parseJsonText('{"relations":[{"srcLocalId":"ti'), /JSON/)
  assert.throws(() => parseJsonText('{"relations":[}'), /JSON/)
})

test('抽取结果解析补上模型漏写值的数组键', () => {
  const parsed = parseJsonText(
    '{"concepts":[{"localId":"c6","name":"段节点","type":"term","aliases":[],"definition":"一段说明。","points","sourceCfis":["epubcfi(/6/90[md]!/4/90:0)"],"confidence":0.93}]}',
  ) as { concepts: Array<{ definition: string; points: string[]; sourceCfis: string[] }> }
  assert.deepEqual(parsed.concepts[0].points, [])
  assert.deepEqual(parsed.concepts[0].sourceCfis, ['epubcfi(/6/90[md]!/4/90:0)'])
  assert.equal(parsed.concepts[0].definition, '一段说明。')
})

test('Schema 校验覆盖类型、必填、长度与范围', () => {
  assert.deepEqual(
    validateSchema(
      { concepts: [concept({ localId: 'c1', name: '甲', sourceCfis: ['cfi'] })] },
      CONCEPT_OUTPUT_SCHEMA,
    ),
    [],
  )
  assert.ok(validateSchema({ concepts: [{ localId: 'c1' }] }, CONCEPT_OUTPUT_SCHEMA).length > 0)
  assert.ok(
    validateSchema(
      { concepts: [concept({ localId: 'c1', name: '甲', sourceCfis: [] })] },
      CONCEPT_OUTPUT_SCHEMA,
    ).length > 0,
  )
  assert.ok(
    validateSchema(
      { relations: [{ srcLocalId: 'a', dstLocalId: 'b', type: 'x' }] },
      RELATION_OUTPUT_SCHEMA,
    ).length > 0,
  )
  assert.deepEqual(
    validateSchema({ decisions: [{ index: 1, keep: true }] }, RELATION_VERIFY_SCHEMA),
    [],
  )
  assert.ok(
    validateSchema({ decisions: [{ index: 0, keep: 'yes' }] }, RELATION_VERIFY_SCHEMA).length > 0,
  )
})

test('模型自造概念类型按同义词归一，不整批拒绝', async () => {
  const result = await runCompilePipeline(
    { ...baseInput, chapters: [chapters[0]] },
    {
      extract: async (request) => {
        if (request.stage === 'concepts') {
          return {
            concepts: [
              concept({
                localId: 'c1',
                name: '甲',
                type: 'method',
                sourceCfis: ['cfi-1a'],
              }),
            ],
          }
        }
        if (request.stage === 'verify') return keepAllDecisions(request)
        return { relations: [] }
      },
      resolveAnchor: () => true,
    },
  )
  assert.equal(result.concepts.length, 2)
  assert.equal(result.concepts[0].type, 'concept')
})

test('关系端点照抄章节前缀时不会重复加前缀', async () => {
  const result = await runCompilePipeline(
    { ...baseInput, chapters: [chapters[0]] },
    {
      extract: async (request) => {
        if (request.stage === 'concepts') {
          return {
            concepts: [
              concept({ localId: 'c1', name: '甲', sourceCfis: ['cfi-1a'] }),
              concept({ localId: 'c2', name: '乙', sourceCfis: ['cfi-1b'] }),
            ],
          }
        }
        if (request.stage === 'verify') return keepAllDecisions(request)
        return {
          relations: [
            {
              srcLocalId: 'ch0:c1',
              dstLocalId: 'ch0:c2',
              type: 'implies',
              evidence: '反馈回路描述因果循环',
              weight: 1,
              provenanceCfis: ['cfi-1a'],
              confidence: 0.9,
            },
          ],
        }
      },
      resolveAnchor: () => true,
    },
  )
  assert.equal(result.failures.length, 0)
  assert.equal(result.relations.length, 1)
})

test('顺序抽取按章上报进度：done/total 与当前章标题', async () => {
  const seen: Array<{ done: number; total: number; chapterTitle?: string }> = []
  await runCompilePipeline(baseInput, {
    extract: happyExtract([]),
    resolveAnchor: (cfi) => allAnchors.has(cfi),
    onProgress: (progress) => seen.push(progress),
  })
  assert.deepEqual(seen, [
    { done: 0, total: 2, chapterTitle: '第一章' },
    { done: 1, total: 2, chapterTitle: '第一章' },
    { done: 1, total: 2, chapterTitle: '第二章' },
    { done: 2, total: 2, chapterTitle: '第二章' },
  ])
})

test('完整流水线：别名跨章归并、关系保留、wiki 页生成', async () => {
  const calls: ExtractionRequest[] = []
  const result = await runCompilePipeline(baseInput, {
    extract: happyExtract(calls),
    resolveAnchor: (cfi) => allAnchors.has(cfi),
  })

  assert.equal(result.entities.length, 4)
  assert.equal(result.report.merged, 1)
  assert.equal(result.report.concepts, 4)
  assert.equal(result.report.relations, 1)
  assert.equal(result.report.needsReview, 0)
  assert.equal(result.report.discarded, 0)

  const system = result.concepts.find((item) => item.name === '系统思维')
  if (!system) throw new Error('缺少归并后的系统思维概念')
  assert.equal(system.entityId, 'concept:系统思维')
  assert.deepEqual([...system.sourceCfis].sort(), ['cfi-1a', 'cfi-2a'])
  assert.equal(system.mergedMembers.length, 1)
  assert.equal(system.mergedMembers[0].id, 'concept:系统思考')
  assert.deepEqual(system.mergedMembers[0].sourceCfis, ['cfi-2a'])

  const relation = result.relations[0]
  assert.equal(relation.srcEntityId, 'concept:系统思维')
  assert.equal(relation.dstEntityId, 'concept:反馈回路')
  assert.deepEqual(relation.provenanceCfis, ['cfi-1a'])

  const paths = result.pages.map((page) => page.path)
  assert.ok(paths.includes('chapters/ch-1.md'))
  assert.ok(paths.includes('chapters/ch-2.md'))
  assert.ok(paths.includes('concepts/concept-系统思维.md'))
  const conceptPage = result.pages.find((page) => page.path === 'concepts/concept-系统思维.md')
  assert.ok(conceptPage?.content.startsWith('---\n'))
  assert.match(conceptPage?.body ?? '', /两个|整体大于部分之和/)
  const chapterPage = result.pages.find((page) => page.path === 'chapters/ch-1.md')
  assert.match(chapterPage?.body ?? '', /\.\.\/concepts\/concept-系统思维\.md/)
})

test('逐章抽取后统一装配，与整书流水线结果一致', async () => {
  const whole = await runCompilePipeline(baseInput, {
    extract: happyExtract([]),
    resolveAnchor: (cfi) => allAnchors.has(cfi),
  })

  const chaptersInput = selectedChapters(baseInput)
  const artifacts = []
  for (const chapter of chaptersInput) {
    artifacts.push(
      await extractChapter(chapter, baseInput, {
        extract: happyExtract([]),
        resolveAnchor: (cfi) => allAnchors.has(cfi),
      }),
    )
  }
  const fannedOut = await assembleCompilation(
    baseInput,
    { extract: happyExtract([]), resolveAnchor: (cfi) => allAnchors.has(cfi) },
    mergeExtraction(chaptersInput, artifacts),
  )

  assert.deepEqual(fannedOut.report, whole.report)
  assert.deepEqual(
    fannedOut.concepts.map((item) => [item.entityId, item.sourceCfis]),
    whole.concepts.map((item) => [item.entityId, item.sourceCfis]),
  )
  assert.deepEqual(fannedOut.relations, whole.relations)
  assert.deepEqual(
    fannedOut.pages.map((page) => [page.path, page.content]),
    whole.pages.map((page) => [page.path, page.content]),
  )
})

test('wiki 出处带章节稳定页码，未提供页码时保持原样', async () => {
  const pages = new Map([
    ['ch-1', 1],
    ['ch-2', 4],
  ])
  const withPages = await runCompilePipeline(baseInput, {
    extract: happyExtract([]),
    resolveAnchor: (cfi) => allAnchors.has(cfi),
    stablePageOfChapter: (chapterId) => pages.get(chapterId),
  })
  const conceptPage = withPages.pages.find((page) => page.path === 'concepts/concept-系统思维.md')
  assert.match(conceptPage?.body ?? '', /cfi-1a（稳定页 1）/)
  assert.match(conceptPage?.body ?? '', /cfi-2a（稳定页 4）/)
  const chapterPage = withPages.pages.find((page) => page.path === 'chapters/ch-1.md')
  assert.match(chapterPage?.body ?? '', /cfi-1b（稳定页 1）/)

  const withoutPages = await runCompilePipeline(baseInput, {
    extract: happyExtract([]),
    resolveAnchor: (cfi) => allAnchors.has(cfi),
  })
  const plain = withoutPages.pages.find((page) => page.path === 'concepts/concept-系统思维.md')
  assert.match(plain?.body ?? '', /- cfi-1a\n/)
  assert.doesNotMatch(plain?.body ?? '', /稳定页/)
})

const adjudicationChapters: CompileChapter[] = [
  {
    id: 'ch-1',
    index: 0,
    title: '第一章',
    text: '机器学习导致反馈回路。',
    anchors: ['cfi-1a', 'cfi-1b'],
  },
  {
    id: 'ch-2',
    index: 1,
    title: '第二章',
    text: '机器学习方法关注模型选择。',
    anchors: ['cfi-2a'],
  },
]

const adjudicationExtract: ExtractPort = async (request) => {
  if (request.stage === 'concepts') {
    if (request.chapter.id === 'ch-1') {
      return {
        concepts: [
          concept({ localId: 'c1', name: '机器学习', sourceCfis: ['cfi-1a'] }),
          concept({ localId: 'c2', name: '反馈回路', sourceCfis: ['cfi-1b'] }),
        ],
      }
    }
    return {
      concepts: [concept({ localId: 'c1', name: '机器学习方法', sourceCfis: ['cfi-2a'] })],
    }
  }
  if (request.stage === 'verify') return keepAllDecisions(request)
  if (request.chapter.id === 'ch-1') {
    return {
      relations: [
        {
          srcLocalId: 'c1',
          dstLocalId: 'c2',
          type: 'implies',
          evidence: '机器学习导致反馈回路',
          weight: 1,
          provenanceCfis: ['cfi-1a'],
          confidence: 0.9,
        },
      ],
    }
  }
  return { relations: [] }
}

const adjudicationInput = {
  jobId: 'j2',
  bookId: 'b1',
  version: 1,
  depth: 'standard' as const,
  chapters: adjudicationChapters,
}

test('在线裁定高置信时合并相近实体并重写关系端点', async () => {
  const seen: string[] = []
  const result = await runCompilePipeline(adjudicationInput, {
    extract: adjudicationExtract,
    resolveAnchor: () => true,
    adjudicate: async (request) => {
      for (const pair of request.pairs) seen.push(`${pair.leftName}|${pair.rightName}`)
      return [
        {
          leftId: 'concept:机器学习',
          rightId: 'concept:机器学习方法',
          same: true,
          confidence: 0.95,
        },
      ]
    },
  })

  assert.deepEqual(seen, ['机器学习|机器学习方法'])
  assert.deepEqual(result.adjudication, {
    evaluated: 1,
    merged: 1,
    rejected: 0,
    review: 0,
  })
  assert.equal(result.entities.length, 4)
  assert.equal(result.report.merged, 1)
  assert.deepEqual(result.reviewMerges, [])
  const merged = result.entities.find((entity) => entity.id === 'concept:机器学习')
  assert.ok(merged)
  assert.ok(merged.aliases.includes('机器学习方法'))
  assert.deepEqual([...merged.mergedLocalIds].sort(), ['ch0:c1', 'ch1:c1'])

  const relation = result.relations[0]
  assert.equal(relation.srcEntityId, 'concept:机器学习')
  assert.equal(relation.dstEntityId, 'concept:反馈回路')
})

test('在线裁定低置信或不合并时保持独立实体', async () => {
  const result = await runCompilePipeline(adjudicationInput, {
    extract: adjudicationExtract,
    resolveAnchor: () => true,
    adjudicate: async () => [
      {
        leftId: 'concept:机器学习',
        rightId: 'concept:机器学习方法',
        same: true,
        confidence: 0.5,
      },
    ],
  })

  assert.deepEqual(result.adjudication, {
    evaluated: 1,
    merged: 0,
    rejected: 0,
    review: 1,
  })
  assert.equal(result.entities.length, 5)
  assert.equal(result.report.merged, 0)
  assert.equal(result.report.needsReview, 1)
  assert.deepEqual(result.reviewMerges, [
    {
      leftName: '机器学习',
      rightName: '机器学习方法',
      type: 'concept',
      confidence: 0.5,
      leftCfis: ['cfi-1a'],
      rightCfis: ['cfi-2a'],
    },
  ])
})

test('Schema 失败重试一次后成功', async () => {
  const attempts: number[] = []
  let first = true
  const extract: ExtractPort = async (request) => {
    if (request.stage !== 'concepts' || request.chapter.id !== 'ch-1') {
      return { concepts: [], relations: [] }
    }
    attempts.push(request.attempt)
    if (first) {
      first = false
      return '这不是 JSON'
    }
    return {
      concepts: [concept({ localId: 'c1', name: '系统思维', sourceCfis: ['cfi-1a'] })],
    }
  }
  const result = await runCompilePipeline(
    { ...baseInput, chapters: [chapters[0]] },
    { extract, resolveAnchor: () => true },
  )
  assert.deepEqual(attempts, [1, 2])
  assert.equal(result.failures.length, 0)
  assert.equal(result.concepts.length, 2)
})

test('调用抛错（超时）后的重试指令说未产出输出，不谎称输出无法解析', async () => {
  // v4 实测：两次 600 秒超时后重试提示词写「上一次输出无法解析（请求超过 600 秒总时限）」，
  // 但那一次根本没产出输出，让模型去改双引号转义是错的指令。
  const users: string[] = []
  let first = true
  const extract: ExtractPort = async (request) => {
    if (request.stage !== 'concepts' || request.chapter.id !== 'ch-1') {
      return { concepts: [], relations: [] }
    }
    users.push(request.user)
    if (first) {
      first = false
      throw new Error('请求超过 600 秒总时限')
    }
    return {
      concepts: [concept({ localId: 'c1', name: '系统思维', sourceCfis: ['cfi-1a'] })],
    }
  }
  const result = await runCompilePipeline(
    { ...baseInput, chapters: [chapters[0]] },
    { extract, resolveAnchor: () => true },
  )
  assert.equal(result.failures.length, 0)
  assert.equal(users.length, 2)
  assert.match(users[1], /未产出可用输出（请求超过 600 秒总时限）/)
  assert.doesNotMatch(users[1], /上一次输出无法解析/)
  assert.doesNotMatch(users[1], /英文双引号/)
})

test('超时错误不重试：一次超时只调用一次模型', async () => {
  const calls: ExtractionRequest[] = []
  const extract: ExtractPort = async (request) => {
    if (request.stage !== 'concepts' || request.chapter.id !== 'ch-1') {
      return { concepts: [], relations: [] }
    }
    calls.push(request)
    throw Object.assign(new Error('请求超过 600 秒总时限'), { code: 'timeout' })
  }
  const result = await runCompilePipeline(
    { ...baseInput, chapters: [chapters[0]] },
    { extract, resolveAnchor: () => true },
  )
  assert.equal(calls.length, 1)
  assert.equal(result.failures.length, 1)
  assert.match(result.failures[0].reason, /600 秒/)
})

test('段内并发：有界并发且结果与串行一致', async () => {
  const chapter: CompileChapter = {
    id: 'ch-long',
    index: 0,
    title: '长章',
    text: `${'系统思维强调整体。'.repeat(30)}${'反馈回路描述循环。'.repeat(30)}`,
    anchors: ['cfi-a', 'cfi-b'],
  }
  const run = async (segmentConcurrency: number) => {
    let active = 0
    let peak = 0
    const extract: ExtractPort = async (request) => {
      if (request.stage === 'concepts') {
        active += 1
        peak = Math.max(peak, active)
        await new Promise((resolve) => setTimeout(resolve, 15))
        active -= 1
        return {
          concepts: [
            concept({
              localId: 'c1',
              name: `概念${request.segmentIndex}`,
              sourceCfis: ['cfi-a'],
            }),
          ],
        }
      }
      return { relations: [] }
    }
    const artifact = await extractChapter(
      chapter,
      { depth: 'standard' },
      { extract, resolveAnchor: () => true, maxCharsPerRequest: 500, segmentConcurrency },
    )
    return { artifact, peak }
  }
  const serial = await run(1)
  const parallel = await run(2)
  assert.equal(serial.peak, 1)
  assert.equal(parallel.peak, 2)
  assert.deepEqual(
    parallel.artifact.concepts.map((item) => item.name),
    serial.artifact.concepts.map((item) => item.name),
  )
  assert.deepEqual(parallel.artifact.relations, serial.artifact.relations)
  assert.deepEqual(parallel.artifact.failures, serial.artifact.failures)
})

test('输出不合法后的重试指令仍要求改双引号转义', async () => {
  const users: string[] = []
  let first = true
  const extract: ExtractPort = async (request) => {
    if (request.stage !== 'concepts' || request.chapter.id !== 'ch-1') {
      return { concepts: [], relations: [] }
    }
    users.push(request.user)
    if (first) {
      first = false
      return '这不是 JSON'
    }
    return {
      concepts: [concept({ localId: 'c1', name: '系统思维', sourceCfis: ['cfi-1a'] })],
    }
  }
  await runCompilePipeline(
    { ...baseInput, chapters: [chapters[0]] },
    { extract, resolveAnchor: () => true },
  )
  assert.equal(users.length, 2)
  assert.match(users[1], /上一次输出无法解析/)
  assert.match(users[1], /英文双引号/)
})

test('连续失败只记一次并继续处理后续章节', async () => {
  const extract: ExtractPort = async (request) => {
    if (request.stage === 'relations') return { relations: [] }
    if (request.chapter.id === 'ch-1') return '始终不是 JSON'
    return {
      concepts: [concept({ localId: 'c1', name: '系统思考', sourceCfis: ['cfi-2a'] })],
    }
  }
  const result = await runCompilePipeline(baseInput, {
    extract,
    resolveAnchor: () => true,
  })
  assert.equal(result.failures.length, 1)
  assert.equal(result.failures[0].chapterId, 'ch-1')
  // ch-1 概念阶段全失败，不补标题概念；ch-2 抽出 1 条 + 标题 1 条。
  assert.equal(result.concepts.length, 2)
  assert.equal(result.report.discarded, 1)
})

test('无 provenance 的关系不进入结果', async () => {
  const extract: ExtractPort = async (request) => {
    if (request.stage === 'relations') {
      return {
        relations: [
          {
            srcLocalId: 'c1',
            dstLocalId: 'c2',
            type: 'implies',
            evidence: '反馈回路描述因果循环',
            weight: 1,
            confidence: 0.9,
          },
        ],
      }
    }
    if (request.chapter.id !== 'ch-1') return { concepts: [] }
    return {
      concepts: [
        concept({ localId: 'c1', name: '甲', sourceCfis: ['cfi-1a'] }),
        concept({ localId: 'c2', name: '乙', sourceCfis: ['cfi-1b'] }),
      ],
    }
  }
  const result = await runCompilePipeline(
    { ...baseInput, chapters: [chapters[0]] },
    { extract, resolveAnchor: () => true },
  )
  assert.equal(result.relations.length, 0)
  assert.equal(result.failures.length, 1)
  assert.match(result.failures[0].reason, /provenance/)
  // 编译报告按原因计数：缺溯源的关系体现在关系失败里。
  assert.equal(result.report.discardedReasons?.relation_failed, 1)
})

test('无法回溯的实体丢弃，部分回溯进复核', async () => {
  const extract: ExtractPort = async (request) => {
    if (request.stage === 'relations') return { relations: [] }
    if (request.chapter.id !== 'ch-1') return { concepts: [] }
    return {
      concepts: [
        concept({ localId: 'c1', name: '有部分锚点', sourceCfis: ['cfi-1a', 'cfi-missing'] }),
        concept({ localId: 'c2', name: '全无锚点', sourceCfis: ['cfi-ghost'] }),
      ],
    }
  }
  const result = await runCompilePipeline(
    { ...baseInput, chapters: [chapters[0]] },
    { extract, resolveAnchor: (cfi) => cfi === 'cfi-1a' },
  )
  // 模型概念全被丢弃，但章标题概念锚在 cfi-1a 上可回溯，因此保留。
  assert.equal(result.concepts.length, 1)
  assert.equal(result.concepts[0].name, '第一章')
  assert.equal(result.needsReview.length, 1)
  assert.equal(result.needsReview[0].name, '有部分锚点')
  assert.deepEqual(
    result.discarded.map((item) => item.reason),
    ['unresolved_anchor'],
  )
})

test('模型丢掉 epubcfi 外壳时补壳，概念与关系不被误丢', async () => {
  const wrapped = 'epubcfi(/6/2[md]!/4/2:0)'
  const bare = '/6/2[md]!/4/2:0'
  const chapter: CompileChapter = {
    id: 'ch-cfi',
    index: 0,
    title: 'ReAct',
    text: 'Reason + Act 交替的 Agent 基础范式。反馈回路描述因果循环。',
    anchors: [wrapped],
    anchorSpans: [{ cfi: wrapped, start: 0, end: 30 }],
  }
  const relationScopes: string[][] = []
  const extract: ExtractPort = async (request) => {
    if (request.stage === 'verify') return keepAllDecisions(request)
    if (request.stage === 'relations') {
      relationScopes.push(request.concepts.map((item) => item.localId))
      return {
        relations: [
          // 章标题概念在清单里以保留 id title 暴露，模型据此回端点。
          {
            srcLocalId: 'title',
            dstLocalId: 'c2',
            type: '包含',
            evidence: '反馈回路描述因果循环',
            weight: 1,
            provenanceCfis: [bare],
            confidence: 0.9,
          },
        ],
      }
    }
    return {
      concepts: [
        concept({ localId: 'c1', name: 'ReAct', sourceCfis: [bare] }),
        concept({ localId: 'c2', name: '反馈回路', sourceCfis: [` ${wrapped} `] }),
      ],
    }
  }
  const result = await runCompilePipeline(
    { ...baseInput, chapters: [chapter] },
    { extract, resolveAnchor: (cfi) => cfi === wrapped },
  )
  assert.equal(result.report.discardedReasons?.unresolved_anchor, undefined)
  assert.deepEqual(result.concepts.map((item) => item.name).sort(), ['ReAct', '反馈回路'])
  for (const item of result.concepts) assert.deepEqual(item.sourceCfis, [wrapped])
  assert.deepEqual(relationScopes, [['ch0:title', 'ch0:c2']])
  assert.equal(result.relations.length, 1)
  assert.deepEqual(result.relations[0].provenanceCfis, [wrapped])
})

test('零权重关系与端点被丢弃的关系都不入结果', async () => {
  const extract: ExtractPort = async (request) => {
    if (request.stage === 'verify') return keepAllDecisions(request)
    if (request.stage === 'relations') {
      return {
        relations: [
          {
            srcLocalId: 'c1',
            dstLocalId: 'c2',
            type: 'implies',
            evidence: '反馈回路描述因果循环',
            weight: 0,
            provenanceCfis: ['cfi-1a'],
            confidence: 0.9,
          },
          {
            srcLocalId: 'c1',
            dstLocalId: 'c3',
            type: 'supports',
            evidence: '反馈回路描述因果循环',
            weight: 1,
            provenanceCfis: ['cfi-1a'],
            confidence: 0.9,
          },
        ],
      }
    }
    if (request.chapter.id !== 'ch-1') return { concepts: [] }
    return {
      concepts: [
        concept({ localId: 'c1', name: '甲', sourceCfis: ['cfi-1a'] }),
        concept({ localId: 'c2', name: '乙', sourceCfis: ['cfi-1b'] }),
        concept({ localId: 'c3', name: '丙', sourceCfis: ['cfi-ghost'] }),
      ],
    }
  }
  const result = await runCompilePipeline(
    { ...baseInput, chapters: [chapters[0]] },
    { extract, resolveAnchor: (cfi) => cfi !== 'cfi-ghost' },
  )
  assert.equal(result.relations.length, 0)
  const reasons = result.discarded.map((item) => item.reason)
  assert.ok(reasons.includes('relation_zero_weight'))
  assert.ok(reasons.includes('relation_endpoint_dropped'))
  assert.ok(reasons.includes('unresolved_anchor'))
  assert.equal(result.report.discardedReasons?.relation_zero_weight, 1)
  assert.equal(result.report.discardedReasons?.relation_endpoint_dropped, 1)
  assert.equal(result.report.discardedReasons?.unresolved_anchor, 1)
})

test('同一输入重复编译结果一致', async () => {
  const run = () => {
    const calls: ExtractionRequest[] = []
    return runCompilePipeline(baseInput, {
      extract: happyExtract(calls),
      resolveAnchor: (cfi) => allAnchors.has(cfi),
    })
  }
  assert.deepEqual(await run(), await run())
})

test('长章节按正文上限分批抽取', async () => {
  const calls: ExtractionRequest[] = []
  const longChapter: CompileChapter = {
    id: 'ch-long',
    index: 0,
    title: '长章',
    text: '这是用于切分的句子。'.repeat(160),
    anchors: ['cfi-long'],
  }
  const extract: ExtractPort = async (request) => {
    calls.push(request)
    if (request.stage === 'relations') return { relations: [] }
    return { concepts: [concept({ localId: 'c1', name: '甲', sourceCfis: ['cfi-long'] })] }
  }
  const result = await runCompilePipeline(
    { ...baseInput, chapters: [longChapter] },
    { extract, resolveAnchor: () => true, maxCharsPerRequest: 500 },
  )
  assert.ok(calls.length > 1)
  assert.equal(result.concepts.length, 2)
})

test('默认正文上限把 5000+ 字大章拆段，小章仍单段', async () => {
  // ch19 实测 5481 字单段两次 600 秒全超时；默认值必须让它拆开。
  const runWith = async (chars: number) => {
    const calls: ExtractionRequest[] = []
    const chapter: CompileChapter = {
      id: `ch-${chars}`,
      index: 0,
      title: '大章',
      text: '这是用于切分的句子。'.repeat(Math.ceil(chars / 10)),
      anchors: ['cfi-long'],
    }
    await runCompilePipeline(
      { ...baseInput, chapters: [chapter] },
      {
        extract: async (request) => {
          calls.push(request)
          if (request.stage === 'relations') return { relations: [] }
          return { concepts: [concept({ localId: 'c1', name: '甲', sourceCfis: ['cfi-long'] })] }
        },
        resolveAnchor: () => true,
      },
    )
    return calls.filter((call) => call.stage === 'concepts').length
  }
  assert.ok((await runWith(5481)) > 1)
  assert.equal(await runWith(1762), 1)
})

test('有锚点位置时按段附原文片段，并过滤别段 cfi', async () => {
  const first = '甲包含乙。'.repeat(100)
  const second = '丙导致丁。'.repeat(100)
  const spanChapter: CompileChapter = {
    id: 'ch-span',
    index: 0,
    title: '带位置',
    text: first + second,
    anchors: ['cfi-a', 'cfi-b'],
    anchorSpans: [
      { cfi: 'cfi-a', start: 0, end: first.length },
      { cfi: 'cfi-b', start: first.length, end: first.length + second.length },
    ],
  }
  const prompt = buildConceptPrompt(spanChapter, 'quick', undefined, {
    start: first.length,
    end: first.length + second.length,
  })
  assert.match(prompt.user, /- cfi-b \| 丙导致丁/)
  assert.doesNotMatch(prompt.user, /cfi-a/)
  const extract: ExtractPort = async (request) => {
    if (request.stage === 'verify') return keepAllDecisions(request)
    if (request.stage === 'concepts') {
      return {
        concepts: [1, 2].map((index) =>
          concept({
            localId: `c${index}`,
            name: request.segmentIndex === 0 ? `甲${index}` : `丙${index}`,
            sourceCfis: ['cfi-a', 'cfi-b'],
          }),
        ),
      }
    }
    const isFirst = request.segmentIndex === 0
    return {
      relations: [
        {
          srcLocalId: 'c1',
          dstLocalId: 'c2',
          type: isFirst ? '包含' : '因果',
          evidence: isFirst ? '甲包含乙' : '丙导致丁',
          weight: 1,
          provenanceCfis: ['cfi-a', 'cfi-b'],
          confidence: 0.9,
        },
      ],
    }
  }
  const artifact = await extractChapter(
    spanChapter,
    { depth: 'standard' },
    { extract, resolveAnchor: () => true, maxCharsPerRequest: 500 },
  )
  // 抽取分段不重叠，每段只附本段锚点；别段的 cfi 一律排掉。
  assert.deepEqual(
    artifact.concepts.slice(0, 2).map((item) => item.sourceCfis),
    [['cfi-a'], ['cfi-a']],
  )
  const secondSegment = artifact.concepts.filter((item) => item.localId.startsWith('ch0:s1:'))
  assert.equal(secondSegment.length, 2)
  assert.ok(secondSegment.every((item) => item.sourceCfis.includes('cfi-b')))
  assert.deepEqual(
    secondSegment.map((item) => item.sourceCfis),
    [['cfi-b'], ['cfi-b']],
  )
  assert.deepEqual(artifact.relations[0]?.provenanceCfis, ['cfi-a'])
  assert.deepEqual(artifact.relations[1]?.provenanceCfis, ['cfi-b'])
})

test('模型把锚点压成裸路径时，能唯一定位才补全，对不上或命中多个都不猜', async () => {
  const text = '甲包含乙。'.repeat(50)
  const anchors = [
    'epubcfi(/6/2[md]!/4/2:0)',
    'epubcfi(/6/12[md]!/4/12:0)',
    'epubcfi(/6/20[md]!/4/20:0)',
    'epubcfi(/6/20[md]!/4/20:5)',
  ]
  const chapter: CompileChapter = {
    id: 'ch-bare',
    index: 0,
    title: '裸锚点',
    text,
    anchors,
    anchorSpans: anchors.map((cfi) => ({ cfi, start: 0, end: text.length })),
  }
  const artifact = await extractChapter(
    chapter,
    { depth: 'standard' },
    {
      extract: async (request) => {
        if (request.stage === 'verify') return keepAllDecisions(request)
        if (request.stage === 'concepts') {
          return {
            concepts: [
              concept({ localId: 'c1', name: '甲', sourceCfis: ['/6/12'] }),
              concept({ localId: 'c2', name: '乙', sourceCfis: ['/6/1'] }),
              concept({ localId: 'c3', name: '丙', sourceCfis: ['/4/20'] }),
            ],
          }
        }
        return { relations: [] }
      },
      resolveAnchor: (cfi) => anchors.includes(cfi),
      maxCharsPerRequest: 100000,
    },
  )
  const cfisOf = new Map(artifact.concepts.map((item) => [item.name, item.sourceCfis]))
  assert.deepEqual(cfisOf.get('甲'), ['epubcfi(/6/12[md]!/4/12:0)'], '裸路径唯一定位时补成完整 cfi')
  assert.deepEqual(cfisOf.get('乙'), [], '只是前缀像不算命中，不猜')
  assert.deepEqual(cfisOf.get('丙'), [], '一个裸路径命中多个锚点时保持弃权')
})

test('多段章节：分段 localId 不互相覆盖，关系只取本段概念', async () => {
  const multiChapter: CompileChapter = {
    id: 'ch-multi',
    index: 0,
    title: '多段',
    text: '甲包含乙。'.repeat(120),
    anchors: ['cfi-m'],
  }
  const relationScopes: string[][] = []
  const extract: ExtractPort = async (request) => {
    if (request.stage === 'verify') return keepAllDecisions(request)
    const names = request.segmentIndex === 0 ? ['甲', '乙'] : ['丙', '丁']
    if (request.stage === 'concepts') {
      return {
        concepts: names.map((name, index) =>
          concept({ localId: `c${index + 1}`, name, sourceCfis: ['cfi-m'] }),
        ),
      }
    }
    relationScopes.push(request.concepts.map((item) => item.localId))
    // 第一段带段号、第二段只回 c1/c2，两种写法都要能解析。
    const prefix = request.segmentIndex === 0 ? 's0:' : ''
    return {
      relations: [
        {
          srcLocalId: `${prefix}c1`,
          dstLocalId: `${prefix}c2`,
          type: '包含',
          evidence: '甲包含乙',
          weight: 1,
          provenanceCfis: ['cfi-m'],
          confidence: 0.9,
        },
      ],
    }
  }
  const artifact = await extractChapter(
    multiChapter,
    { depth: 'standard' },
    { extract, resolveAnchor: () => true, maxCharsPerRequest: 500 },
  )
  assert.deepEqual(
    artifact.concepts.map((item) => item.localId),
    ['ch0:s0:c1', 'ch0:s0:c2', 'ch0:s1:c1', 'ch0:s1:c2', 'ch0:title'],
  )
  assert.equal(artifact.relations.length, relationScopes.length)
  for (const scope of relationScopes) {
    const segment = scope[0]?.split(':')[1]
    // 章标题概念是章级的，每段都可当端点；其余端点仍须限本段。
    assert.ok(
      scope.every((localId) => localId === 'ch0:title' || localId.startsWith(`ch0:${segment}:`)),
    )
  }
})

test('抽取分段不重叠：段首落在句/段边界，不把词或代码行切成残片', async () => {
  // 实测 overlap 把 ch19 段首退成「gent 化会同时推高成本…」、ch34 段首退成「E --> D6[…]」，
  // 模型据此抽出残词概念名「gent 化带来的成本与延迟」并入图谱。
  const sentence = 'Agent 化会同时推高成本、延迟和不可预测性，因此需要 Context Engineering 做治理。'
  const chapter: CompileChapter = {
    id: 'ch-seg-clean',
    index: 0,
    title: '分段边界',
    text: Array.from({ length: 40 }, (_, i) => `## 小节 ${i}\n\n${sentence}`).join('\n\n'),
    anchors: ['cfi-seg'],
  }
  const starts: number[] = []
  await extractChapter(
    chapter,
    { depth: 'standard' },
    {
      maxCharsPerRequest: 500,
      resolveAnchor: () => true,
      extract: async (request) => {
        if (request.stage !== 'concepts') return { relations: [] }
        const at = chapter.text.indexOf(request.chapter.text)
        assert.ok(at >= 0, '段正文必须是原文的连续切片')
        starts.push(at)
        return { concepts: [] }
      },
    },
  )
  assert.ok(starts.length > 1, '样本必须真的分成多段')
  for (const at of starts) {
    if (at === 0) continue
    const prev = chapter.text[at - 1]
    assert.ok(
      prev === '\n' || '。！？；!?;…'.includes(prev),
      `段首偏移 ${at} 的前一字符是 ${JSON.stringify(prev)}，说明切进了词或行中间`,
    )
  }
})

test('续编命中缓存时不重复调用模型', async () => {
  const store = new Map<string, unknown>()
  const cache = {
    read: (key: string) => Promise.resolve(store.get(key) ?? null),
    write: (key: string, value: unknown) => {
      store.set(key, value)
      return Promise.resolve()
    },
  }
  const first = await runCompilePipeline(baseInput, {
    extract: happyExtract([]),
    resolveAnchor: (cfi) => allAnchors.has(cfi),
    cache,
  })
  const failing: ExtractPort = async () => {
    throw new Error('续编不应再调用模型')
  }
  const second = await runCompilePipeline(baseInput, {
    extract: failing,
    resolveAnchor: (cfi) => allAnchors.has(cfi),
    cache,
  })
  assert.equal(store.size > 0, true)
  assert.deepEqual(second, first)
})

test('取消信号中止流水线', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    runCompilePipeline(baseInput, {
      extract: happyExtract([]),
      resolveAnchor: () => true,
      signal: controller.signal,
    }),
    (error: unknown) => error instanceof CompileCancelled,
  )
})

test('编译提示词把定义/要点切到输出语言，概念名保留原文', () => {
  const prompt = buildConceptPrompt(
    { id: 'ch-1', index: 0, title: '第一章', text: '系统思维强调整体与部分的关系。' },
    'quick',
    { name: '西班牙语（Español, es）', unit: '词', ratio: 0.65 },
  )
  assert.ok(prompt.system.includes('西班牙语（Español, es）'))
  assert.ok(prompt.system.includes('name、aliases 保持书中原文'))
})

// ---------------------------------------------------------------------------
// K0-1 关系抽取：提示词、端点回退与质量门槛
// ---------------------------------------------------------------------------

const relationChapter: CompileChapter = {
  id: 'ch-rel',
  index: 0,
  title: '关系章',
  text: '甲包含乙。乙导致丙。甲与乙不同，偏重各异。',
  anchors: ['cfi-r1', 'cfi-r2', 'cfi-r3'],
}

const relationInput = {
  jobId: 'jr',
  bookId: 'b1',
  version: 1,
  depth: 'standard' as const,
  chapters: [relationChapter],
}

const twoConcepts = () => [
  concept({ localId: 'c1', name: '甲', aliases: ['甲别名'], sourceCfis: ['cfi-r1'] }),
  concept({ localId: 'c2', name: '乙', sourceCfis: ['cfi-r2'] }),
]

const runRelations = (
  concepts: unknown[],
  relations: unknown[] | (() => unknown),
  verify: (request: ExtractionRequest) => unknown = keepAllDecisions,
) =>
  runCompilePipeline(relationInput, {
    extract: async (request) => {
      if (request.stage === 'verify') return verify(request)
      if (request.stage === 'relations') {
        return typeof relations === 'function' ? relations() : { relations }
      }
      return { concepts }
    },
    resolveAnchor: () => true,
  })

test('关系提示词逐行给出 localId | 名称 | 别名，并要求逐字复制、不得改写', () => {
  const prompt = buildRelationPrompt(relationChapter, [
    {
      localId: 'ch0:c1',
      name: '系统思维',
      type: 'concept',
      aliases: ['系统思考'],
      definition: '',
      points: [],
      sourceCfis: ['cfi-r1'],
      confidence: 0.9,
    },
    {
      localId: 'ch0:c2',
      name: '反馈回路',
      type: 'concept',
      aliases: [],
      definition: '',
      points: [],
      sourceCfis: ['cfi-r2'],
      confidence: 0.9,
    },
  ])
  const lines = prompt.user.split('\n')
  assert.ok(lines.includes('- c1 | 系统思维 | 系统思考'))
  assert.ok(lines.includes('- c2 | 反馈回路 | '))
  assert.match(prompt.system, /逐字复制第一列的 localId/)
  assert.match(prompt.system, /不得改写/)
  assert.match(prompt.system, /不得用名称代替 ID/)
})

test('端点原样精确匹配 localId，关系类型去空白并映射偏好集合', async () => {
  const result = await runRelations(twoConcepts(), [
    {
      srcLocalId: 'c1',
      dstLocalId: 'c2',
      type: ' 对比 ',
      evidence: '甲与乙不同，偏重各异',
      weight: 1,
      provenanceCfis: ['cfi-r1'],
      confidence: 0.9,
    },
  ])
  assert.equal(result.relations.length, 1)
  assert.equal(result.relations[0].type, '对比')
  assert.equal(result.report.relationsPer100Concepts, 33.33)
  assert.deepEqual(result.report.warnings ?? [], [])
})

test('证据句与正文或关系类型不符时丢弃关系', async () => {
  const result = await runRelations(
    twoConcepts(),
    [
      {
        srcLocalId: 'c1',
        dstLocalId: 'c2',
        type: '包含',
        evidence: '甲包含乙',
        weight: 1,
        provenanceCfis: ['cfi-r1'],
        confidence: 0.9,
      },
      {
        srcLocalId: 'c1',
        dstLocalId: 'c2',
        type: '包含',
        evidence: '乙导致丙',
        weight: 1,
        provenanceCfis: ['cfi-r1'],
        confidence: 0.9,
      },
      {
        srcLocalId: 'c1',
        dstLocalId: 'c2',
        type: '包含',
        evidence: '正文里没有这句话',
        weight: 1,
        provenanceCfis: ['cfi-r1'],
        confidence: 0.9,
      },
    ],
    // 第二条证据讲的是因果，不是包含，复核应拒绝。
    () => ({
      decisions: [
        { index: 1, keep: true },
        { index: 2, keep: false },
      ],
    }),
  )
  assert.equal(result.relations.length, 1)
  assert.equal(result.report.discardedReasons?.relation_rejected_by_verifier, 1)
  assert.equal(result.report.discardedReasons?.relation_evidence_mismatch, 1)
})

test('关系复核提示词逐条编号并只带证据句', () => {
  const prompt = buildRelationVerifyPrompt(relationChapter, [
    { index: 1, type: '包含', srcName: '甲', dstName: '乙', evidence: '甲包含乙' },
    { index: 2, type: '因果', srcName: '乙', dstName: '丙', evidence: '乙导致丙' },
  ])
  const lines = prompt.user.split('\n')
  assert.ok(lines.includes('1. 甲 → 包含 → 乙｜甲包含乙'))
  assert.ok(lines.includes('2. 乙 → 因果 → 丙｜乙导致丙'))
  assert.match(prompt.system, /每个候选都必须给出 index 和 keep/)
})

test('关系复核不可用时退回词汇校验并记复核失败', async () => {
  const result = await runRelations(
    twoConcepts(),
    [
      {
        srcLocalId: 'c1',
        dstLocalId: 'c2',
        type: '包含',
        evidence: '甲包含乙',
        weight: 1,
        provenanceCfis: ['cfi-r1'],
        confidence: 0.9,
      },
    ],
    () => {
      throw new Error('复核模型超时')
    },
  )
  assert.equal(result.relations.length, 1)
  assert.ok(result.failures.some((item) => item.stage === 'verify'))
  assert.equal(result.report.discardedReasons?.relation_failed, 1)
})

test('复核降级时结构性对比与因果证据不被词汇守卫误丢', async () => {
  // 两条证据取自 Agent 书真实抽取 run：ch10 复核超时后降级到词汇校验，
  // 旧词表只认显式转折词与连接词，把这两条判成「无线索」丢弃。
  const contrast = 'LangChain 偏组件库与链式拼装，LangGraph 是状态机编排层'
  const causal = 'Checkpoint | 每步状态快照 → 支持暂停/恢复/回放/人工介入'
  const result = await runCompilePipeline(
    {
      jobId: 'jr',
      bookId: 'b1',
      version: 1,
      depth: 'standard',
      chapters: [{ ...relationChapter, text: `${contrast}。${causal}。` }],
    },
    {
      extract: async (request) => {
        if (request.stage === 'verify') throw new Error('复核模型超时')
        if (request.stage === 'relations') {
          return {
            relations: [
              {
                srcLocalId: 'c1',
                dstLocalId: 'c2',
                type: '对比',
                evidence: contrast,
                weight: 1,
                provenanceCfis: ['cfi-r1'],
                confidence: 0.9,
              },
              {
                srcLocalId: 'c2',
                dstLocalId: 'c1',
                type: '因果',
                evidence: causal,
                weight: 1,
                provenanceCfis: ['cfi-r2'],
                confidence: 0.9,
              },
            ],
          }
        }
        return { concepts: twoConcepts() }
      },
      resolveAnchor: () => true,
    },
  )
  assert.equal(result.relations.length, 2)
  assert.equal(result.report.discardedReasons?.relation_evidence_cue_missing, undefined)
})

test('协作/风险/扩展进偏好词表，复核降级时线索守卫放行', async () => {
  const text = '甲与乙配合完成同一目标。甲是乙的常见陷阱。甲在乙基础上延伸。'
  const result = await runCompilePipeline(
    { ...relationInput, chapters: [{ ...relationChapter, text }] },
    {
      extract: async (request) => {
        if (request.stage === 'verify') throw new Error('复核模型超时')
        if (request.stage === 'relations') {
          return {
            relations: [
              {
                srcLocalId: 'c1',
                dstLocalId: 'c2',
                type: '协作',
                evidence: '甲与乙配合完成同一目标',
                weight: 1,
                provenanceCfis: ['cfi-r1'],
                confidence: 0.9,
              },
              {
                srcLocalId: 'c1',
                dstLocalId: 'c2',
                type: '风险',
                evidence: '甲是乙的常见陷阱',
                weight: 1,
                provenanceCfis: ['cfi-r2'],
                confidence: 0.9,
              },
              {
                srcLocalId: 'c1',
                dstLocalId: 'c2',
                type: '扩展',
                evidence: '甲在乙基础上延伸',
                weight: 1,
                provenanceCfis: ['cfi-r3'],
                confidence: 0.9,
              },
            ],
          }
        }
        return { concepts: twoConcepts() }
      },
      resolveAnchor: () => true,
    },
  )
  assert.deepEqual(
    result.relations.map((item) => item.type),
    ['协作', '风险', '扩展'],
  )
  assert.equal(result.report.unknownRelationTypes, undefined)
  assert.equal(result.report.discardedReasons?.relation_evidence_cue_missing, undefined)
})

test('关系提示词列出八种类型，并把无法归类时的拒输出口径改为关系类型', () => {
  const prompt = buildRelationPrompt(relationChapter, [
    {
      localId: 'ch0:c1',
      name: '甲',
      aliases: [],
      definition: '',
      points: [],
      sourceCfis: [],
      confidence: 1,
      type: 'concept',
    },
  ])
  for (const type of ['前置', '包含', '因果', '对比', '应用', '协作', '风险', '扩展']) {
    assert.ok(prompt.system.includes(`- ${type}：`), `缺少类型说明：${type}`)
  }
  assert.ok(prompt.system.includes('无法归入以上关系类型时不要输出'))
})

test('Related 条目按说明确定性成边，短名映射别章且「前提」不写反', () => {
  // 真跑里模型两次把「[[Agent评估体系]] — …的前提」写成 本章 →前置→ 别章；
  // 说明讲的是条目概念对本章的角色，箭头应反过来，由代码判不再有机会写反。
  const chapter: CompileChapter = {
    id: 'ch-short-name',
    index: 42,
    title: 'Skill 库压缩与编译治理',
    text: '正文。\n\n## Related\n\n- [[Skill自优化]] — 改内容 vs 改表示\n- [[Agent评估体系]] — 回归测试集与门控设计的前提',
    anchors: ['cfi-x'],
  }
  const edges = relatedEdges(
    chapter,
    [concept({ localId: 'ch42:title', name: 'Skill 库压缩与编译治理', sourceCfis: ['cfi-x'] })],
    [
      { index: 43, title: 'Skill 自优化总览' },
      { index: 55, title: 'Agent 评估体系' },
    ],
    ['cfi-x'],
  )
  assert.deepEqual(
    edges.map((edge) => [edge.srcLocalId, edge.type, edge.dstLocalId]),
    [
      ['ch42:title', '对比', 'ch43:title'],
      ['ch55:title', '前置', 'ch42:title'],
    ],
  )
  assert.ok(edges.every((edge) => edge.provenanceCfis.length === 1))
})

test('关系提示词不再携带 Related 条目，正文里也去掉该小节', () => {
  // 条目已确定性成边；再交给模型只会重复判断，并把「前提」写反。
  const chapter: CompileChapter = {
    id: 'ch-related-block',
    index: 19,
    title: '上下文工程',
    text: '正文一段。\n\n## Related\n\n- Skill 库压缩与编译治理 — 离线形态的压缩 + prefix cache 陷阱\n- 外部工具 — 清单里没有这个\n\n## Sources\n\n- 某文献',
    anchors: ['cfi-x'],
  }
  const prompt = buildRelationPrompt(
    chapter,
    [
      {
        localId: 'ch19:title',
        name: '上下文工程',
        aliases: [],
        definition: '',
        points: [],
        sourceCfis: [],
        confidence: 1,
        type: 'concept',
      },
      {
        localId: 'ch19:s0:c13',
        name: 'Skill 库压缩与编译治理',
        aliases: [],
        definition: '',
        points: [],
        sourceCfis: [],
        confidence: 1,
        type: 'concept',
      },
    ],
    undefined,
    { start: 0, end: chapter.text.length, text: chapter.text, index: 1 },
  )
  assert.ok(!prompt.user.includes('Related 小节条目'))
  assert.ok(!prompt.user.includes('prefix cache 陷阱'), 'Related 条目不能作为正文材料再交给模型')
  assert.ok(prompt.user.includes('正文一段。'))
  assert.ok(!prompt.system.includes('「Related」小节是例外'))
  assert.ok(!prompt.system.includes('跨章端点只允许用在 Related 条目上'))
  assert.ok(prompt.system.includes('无法归入以上关系类型时不要输出'))
})

test('Related 条目名里的连字符不被当分隔符，说明里的「实现」按应用反向连', () => {
  const chapter: CompileChapter = {
    id: 'ch-hyphen',
    index: 19,
    title: '上下文工程',
    text: '正文。\n\n## Related\n\n- Rule-Layering-L0L3 — 分层加载（Select 的实现）',
    anchors: ['cfi-x'],
  }
  const edges = relatedEdges(
    chapter,
    [
      concept({ localId: 'ch19:title', name: '上下文工程', sourceCfis: ['cfi-x'] }),
      concept({ localId: 'ch19:s0:c12', name: 'Rule-Layering-L0L3', sourceCfis: ['cfi-x'] }),
    ],
    undefined,
    ['cfi-x'],
  )
  assert.deepEqual(
    edges.map((edge) => [edge.srcLocalId, edge.type, edge.dstLocalId]),
    [['ch19:s0:c12', '应用', 'ch19:title']],
  )
})

test('Related 确定性边跳过裸引用、否定说明与缺章标题的情况', () => {
  const bare: CompileChapter = {
    id: 'ch-bare',
    index: 5,
    title: '裸引用章',
    text: '正文。\n\n## Related\n\n- 甲\n- 乙 — 使用前的依赖，但不需要先读',
    anchors: ['cfi-b'],
  }
  const concepts = [
    concept({ localId: 'ch5:title', name: '裸引用章', sourceCfis: ['cfi-b'] }),
    concept({ localId: 'ch5:c1', name: '甲', sourceCfis: ['cfi-b'] }),
    concept({ localId: 'ch5:c2', name: '乙', sourceCfis: ['cfi-b'] }),
  ]
  assert.deepEqual(relatedEdges(bare, concepts, undefined, ['cfi-b']), [])

  // 没有章标题概念就没有本章端点，宁可不连。
  const withoutTitle: CompileChapter = { ...bare, id: 'ch-no-title' }
  assert.deepEqual(relatedEdges(withoutTitle, [concepts[1]!], undefined, ['cfi-b']), [])

  // 没有 Related 小节本身也不产出。
  assert.deepEqual(
    relatedEdges(
      relationChapter,
      [concept({ localId: 'ch0:title', name: '关系章', sourceCfis: [] })],
      undefined,
      ['cfi-r1'],
    ),
    [],
  )
})

test('Related 条目指向别章整章主题时连到该章保留 id，书外条目跳过', () => {
  const chapter: CompileChapter = {
    id: 'ch-cross-prompt',
    index: 34,
    title: '34　环境工程：给 Agent 一个干净的沙盒',
    text: '正文。\n\n## Related\n\n- [[Agent-Skills生态]] — Skills 是 Environment 的能力扩展层\n- [[不存在的页]] — 书外页，扩展阅读',
    anchors: ['cfi-x'],
  }
  const edges = relatedEdges(
    chapter,
    [concept({ localId: 'ch34:title', name: '环境工程', sourceCfis: ['cfi-x'] })],
    [{ index: 46, title: '46　Agent Skills 生态' }],
    ['cfi-x'],
  )
  assert.deepEqual(
    edges.map((edge) => [edge.srcLocalId, edge.type, edge.dstLocalId]),
    [['ch34:title', '扩展', 'ch46:title']],
  )
})

test('剥离 Related 小节：Markdown 标题与纯文本裸行标题都切掉，正文保留', () => {
  const markdown = '正文一段。\n\n## Related\n\n- [[别章]] — 扩展\n\n## Sources\n\n略。'
  assert.equal(stripRelatedSection(markdown).includes('别章'), false)
  assert.equal(stripRelatedSection(markdown).includes('正文一段'), true)
  assert.equal(stripRelatedSection(markdown).includes('Sources'), true)

  const plain = '正文一段。\n\nRelated\n\n上下文工程 — 什么该进窗口\n\nSources\n\n略。'
  assert.deepEqual(stripRelatedSection(plain), '正文一段。\n\nSources\n\n略。')

  const onlyRelated = 'Related\n\n上下文工程 — 什么该进窗口'
  assert.deepEqual(stripRelatedSection(onlyRelated), '')
})

test('Related 短名同时前缀命中两章时不猜，宁可不连', () => {
  const chapter: CompileChapter = {
    id: 'ch-short-name-ambiguous',
    index: 42,
    title: 'Skill 库压缩与编译治理',
    text: '正文。\n\n## Related\n\n- [[Skill自优化]] — 改内容 vs 改表示',
    anchors: ['cfi-x'],
  }
  const edges = relatedEdges(
    chapter,
    [concept({ localId: 'ch42:title', name: 'Skill 库压缩与编译治理', sourceCfis: ['cfi-x'] })],
    [
      { index: 43, title: 'Skill 自优化总览' },
      { index: 44, title: 'Skill 自优化指南' },
    ],
    ['cfi-x'],
  )
  assert.deepEqual(edges, [])
})

test('Related 条目映射到别章标题时，模型写 chN:title 也能开成关系', async () => {
  const chapter: CompileChapter = {
    id: 'ch-cross',
    index: 34,
    title: '34　环境工程：给 Agent 一个干净的沙盒',
    text: '环境工程给 Agent 一个干净的沙盒。\n\n## Related\n\n- [[Agent-Skills生态]] — Skills 是 Environment 的能力扩展层',
    anchors: ['cfi-x1', 'cfi-x2'],
  }
  const artifact = await extractChapter(
    chapter,
    { depth: 'standard', siblings: [{ index: 46, title: '46　Agent Skills 生态' }] },
    titlePorts(async (request) => {
      if (request.stage === 'verify') return keepAllDecisions(request)
      if (request.stage === 'concepts') {
        return {
          concepts: [
            concept({ localId: 'c1', name: '环境工程', sourceCfis: ['cfi-x1'] }),
            concept({ localId: 'c2', name: 'Agent 沙盒', sourceCfis: ['cfi-x1'] }),
          ],
        }
      }
      return {
        relations: [
          {
            srcLocalId: 'title',
            dstLocalId: 'ch46:title',
            type: '扩展',
            evidence: '[[Agent-Skills生态]] — Skills 是 Environment 的能力扩展层',
            weight: 1,
            provenanceCfis: ['cfi-x2'],
          },
        ],
      }
    }),
  )
  assert.equal(artifact.failures.length, 0)
  assert.equal(artifact.relations.length, 1)
  assert.equal(artifact.relations[0].srcLocalId, 'ch34:title')
  assert.equal(artifact.relations[0].dstLocalId, 'ch46:title')
})

test('正文句子借别章端点时仍按「章节安排不构成关系」拒绝', async () => {
  const chapter: CompileChapter = {
    id: 'ch-cross-gate',
    index: 34,
    title: '34　环境工程：给 Agent 一个干净的沙盒',
    text: '环境工程给 Agent 一个干净的沙盒。\n\n## Related\n\n- [[Agent-Skills生态]] — Skills 是 Environment 的能力扩展层',
    anchors: ['cfi-x1', 'cfi-x2'],
  }
  const artifact = await extractChapter(
    chapter,
    { depth: 'standard', siblings: [{ index: 46, title: '46　Agent Skills 生态' }] },
    titlePorts(async (request) => {
      if (request.stage === 'verify') return keepAllDecisions(request)
      if (request.stage === 'concepts') {
        return {
          concepts: [
            concept({ localId: 'c1', name: '环境工程', sourceCfis: ['cfi-x1'] }),
            concept({ localId: 'c2', name: 'Agent 沙盒', sourceCfis: ['cfi-x1'] }),
          ],
        }
      }
      return {
        relations: [
          {
            srcLocalId: 'title',
            dstLocalId: 'ch46:title',
            type: '扩展',
            evidence: '环境工程给 Agent 一个干净的沙盒',
            weight: 1,
            provenanceCfis: ['cfi-x1'],
          },
        ],
      }
    }),
  )
  // 正文句借别章端点仍被拒；留下的那条是 Related 小节确定性生成的边。
  assert.equal(artifact.relations.length, 1)
  assert.equal(artifact.relations[0].dstLocalId, 'ch46:title')
  assert.ok(artifact.failures.some((item) => /跨章端点只允许来自 Related 条目/.test(item.reason)))
})

test('Related 条目做证据的关系复核时标出来源，正文句不标', async () => {
  const chapter: CompileChapter = {
    id: 'ch-cross-mark',
    index: 34,
    title: '34　环境工程：给 Agent 一个干净的沙盒',
    text: '环境工程给 Agent 一个干净的沙盒。\n\n## Related\n\n- [[Agent-Skills生态]] — Skills 是 Environment 的能力扩展层',
    anchors: ['cfi-x1', 'cfi-x2'],
  }
  let verifyPrompt = ''
  const artifact = await extractChapter(
    chapter,
    { depth: 'standard', siblings: [{ index: 46, title: '46　Agent Skills 生态' }] },
    {
      extract: async (request) => {
        if (request.stage === 'verify') {
          verifyPrompt = request.user
          return keepAllDecisions(request)
        }
        if (request.stage === 'concepts') {
          return {
            concepts: [
              concept({ localId: 'c1', name: '环境工程', sourceCfis: ['cfi-x1'] }),
              concept({ localId: 'c2', name: 'Agent 沙盒', sourceCfis: ['cfi-x1'] }),
            ],
          }
        }
        return {
          relations: [
            {
              srcLocalId: 'title',
              dstLocalId: 'ch46:title',
              type: '扩展',
              evidence: '[[Agent-Skills生态]] — Skills 是 Environment 的能力扩展层',
              weight: 1,
              provenanceCfis: ['cfi-x2'],
            },
            {
              srcLocalId: 'title',
              dstLocalId: 'c2',
              type: '包含',
              evidence: '环境工程给 Agent 一个干净的沙盒',
              weight: 1,
              provenanceCfis: ['cfi-x1'],
            },
          ],
        }
      },
      resolveAnchor: () => true,
    },
  )
  // 确定性边与模型边落到同一对端点时只留一条；复核提示词不再标来源。
  assert.equal(artifact.relations.length, 2)
  assert.ok(verifyPrompt.includes('→ 扩展 → 46　Agent Skills 生态｜[[Agent-Skills生态]]'))
  assert.ok(verifyPrompt.includes('→ 包含 → Agent 沙盒｜环境工程给 Agent 一个干净的沙盒'))
  assert.ok(!verifyPrompt.includes('Related 小节条目：'))
})

test('Related 条目类型以说明线索为准，不被「是」带成包含', () => {
  // ch34 实测：模型把 4 条 Related 候选全标成包含，其中「Skills 是 Environment 的
  // 能力扩展层」真值是扩展；确定性词表里包含只认「所属/知识域」这类表述。
  const chapter: CompileChapter = {
    id: 'ch-cue',
    index: 34,
    title: '环境工程',
    text: '正文。\n\n## Related\n\n- [[Agent-Skills生态]] — Skills 是 Environment 的能力扩展层',
    anchors: ['cfi-c'],
  }
  const edges = relatedEdges(
    chapter,
    [concept({ localId: 'ch34:title', name: '环境工程', sourceCfis: ['cfi-c'] })],
    [{ index: 46, title: 'Agent Skills 生态' }],
    ['cfi-c'],
  )
  assert.deepEqual(
    edges.map((edge) => edge.type),
    ['扩展'],
  )
})

test('模型摘录取掉 markdown 强调或改写引号时不判证据不符', async () => {
  // ch34/ch86 实测：正文「它**包含**了Harness」被摘成「它包含了Harness」，
  // 正文直引号被摘成弯引号，13 条证据误杀里 11 条出自这两种改写。
  const chapter: CompileChapter = {
    id: 'ch-md',
    index: 0,
    title: '强调章',
    text: '甲**包含**乙。甲包含"丙"。',
    anchors: ['cfi-md'],
  }
  const draft = (dstLocalId: string, evidence: string) => ({
    srcLocalId: 'c1',
    dstLocalId,
    type: '包含',
    evidence,
    weight: 1,
    provenanceCfis: ['cfi-md'],
    confidence: 0.9,
  })
  const result = await runCompilePipeline(
    { ...relationInput, chapters: [chapter] },
    {
      extract: async (request) => {
        if (request.stage === 'verify') return keepAllDecisions(request)
        if (request.stage === 'relations') {
          return {
            relations: [
              draft('c2', '甲包含乙'),
              draft('c3', '甲包含“丙”'),
              draft('c4', '甲包含戊'),
            ],
          }
        }
        return {
          concepts: [
            concept({ localId: 'c1', name: '甲', sourceCfis: ['cfi-md'] }),
            concept({ localId: 'c2', name: '乙', sourceCfis: ['cfi-md'] }),
            concept({ localId: 'c3', name: '丙', sourceCfis: ['cfi-md'] }),
            concept({ localId: 'c4', name: '丁', sourceCfis: ['cfi-md'] }),
          ],
        }
      },
      resolveAnchor: () => true,
    },
  )
  assert.equal(result.relations.length, 2)
  assert.equal(result.report.discardedReasons?.relation_evidence_mismatch, 1)
})

test('原句超 80 字时提示词要求摘录连续片段，而不是删字压缩', () => {
  // ch34 实测：正文「A2A 是…（详见本书第 012 章）；MCP 是…（详见第 011 章）。」共 106 字，
  // 「逐字摘录」与「不超过 80 字」不可同时满足，模型删掉两处括注压到 76 字后被判证据不符。
  const prompt = buildRelationPrompt(relationChapter, [
    {
      localId: 'ch0:c1',
      name: '甲',
      type: 'concept',
      aliases: [],
      definition: '',
      points: [],
      sourceCfis: ['cfi-r1'],
      confidence: 0.9,
    },
  ])
  assert.match(prompt.system, /逐字摘录/)
  assert.match(prompt.system, /不超过 80 字/)
  assert.match(prompt.system, /原句超过 80 字时，摘录其中连续的一段/)
  assert.match(prompt.system, /不要靠删字、跳字或省略括注来压缩长度/)
})

test('超长原句摘录连续片段可过证据门槛，删括注节略仍被丢弃', async () => {
  const sentence =
    '> **甲 vs 乙**：甲是 **Agent ↔ Agent** 通信的标准（详见本书第 012 章）；乙是 **Agent ↔ 工具**的标准（详见第 011 章）。两者分工不同、不重叠。'
  const contiguous = '乙是 **Agent ↔ 工具**的标准（详见第 011 章）。两者分工不同、不重叠。'
  const abridged =
    '甲是 **Agent ↔ Agent** 通信的标准；乙是 **Agent ↔ 工具**的标准。两者分工不同、不重叠。'
  assert.ok(sentence.length > 80, '原句必须超上限，否则构不成约束冲突')
  assert.ok(contiguous.length <= 80, '连续片段必须能在上限内摘出')
  assert.ok(sentence.includes(contiguous))
  assert.ok(!sentence.includes(abridged))
  const chapter: CompileChapter = {
    id: 'ch-long',
    index: 0,
    title: '超长句章',
    text: `${sentence}甲与丙相比侧重协议层，丙则侧重工具层，差异明显。`,
    anchors: ['cfi-long'],
  }
  const draft = (dstLocalId: string, evidence: string) => ({
    srcLocalId: 'c1',
    dstLocalId,
    type: '对比',
    evidence,
    weight: 1,
    provenanceCfis: ['cfi-long'],
    confidence: 0.9,
  })
  const result = await runCompilePipeline(
    { ...relationInput, chapters: [chapter] },
    {
      extract: async (request) => {
        if (request.stage === 'verify') return keepAllDecisions(request)
        if (request.stage === 'relations') {
          return { relations: [draft('c2', contiguous), draft('c3', abridged)] }
        }
        return {
          concepts: [
            concept({ localId: 'c1', name: '甲', sourceCfis: ['cfi-long'] }),
            concept({ localId: 'c2', name: '乙', sourceCfis: ['cfi-long'] }),
            concept({ localId: 'c3', name: '丙', sourceCfis: ['cfi-long'] }),
          ],
        }
      },
      resolveAnchor: () => true,
    },
  )
  assert.equal(result.relations.length, 1)
  assert.equal(result.report.discardedReasons?.relation_evidence_mismatch, 1)
})

test('Related 条目连到章标题概念时整条证据可过分段与证据门槛', async () => {
  // ch19 真实形态：说明里还顺带提到别的概念，端点必须是章标题而不是说明里的名词。
  const entry = '端云协同 — 长任务搭档'
  const chapter: CompileChapter = {
    id: 'ch-related',
    index: 0,
    title: '持久执行与长时程Agent',
    text: `${'本章讲持久执行的机制。'.repeat(200)}\n\n## 关联\n\n- ${entry}\n`,
    anchors: ['cfi-rel'],
  }
  const result = await runCompilePipeline(
    { ...relationInput, chapters: [chapter] },
    {
      extract: async (request) => {
        if (request.stage === 'verify') return keepAllDecisions(request)
        if (request.stage === 'relations') {
          return {
            relations: [
              {
                srcLocalId: 'title',
                dstLocalId: 'c1',
                type: '协作',
                evidence: entry,
                weight: 1,
                provenanceCfis: ['cfi-rel'],
                confidence: 0.9,
              },
            ],
          }
        }
        return { concepts: [concept({ localId: 'c1', name: '端云协同', sourceCfis: ['cfi-rel'] })] }
      },
      resolveAnchor: () => true,
    },
  )
  assert.equal(result.relations.length, 1)
  assert.equal(result.relations[0].type, '协作')
  assert.equal(result.report.discardedReasons?.relation_evidence_mismatch, undefined)
  assert.ok(result.concepts.some((item) => item.name === '持久执行与长时程Agent'))
})

test('Related 指向本章别段抽出的概念时，该概念补进本段清单且端点可解析', async () => {
  // ch19 真实形态：「Skill 库压缩与编译治理」在 s0 抽出，断言写在 s1 的 Related 里。
  // 提示词禁止连清单外的概念，模型只能正确沉默，金标关系因此不可达。
  const entry = 'Skill 库压缩与编译治理 — 离线形态的压缩 + prefix cache 陷阱'
  const chapter: CompileChapter = {
    id: 'ch-cross-segment',
    index: 19,
    title: '上下文工程',
    text: `${'上下文工程把对的东西放进窗口。'.repeat(200)}\n\n## Related\n\n- ${entry}\n`,
    anchors: ['cfi-rel'],
  }
  const prompts: string[] = []
  const result = await runCompilePipeline(
    { ...relationInput, chapters: [chapter] },
    {
      extract: async (request) => {
        if (request.stage === 'verify') return keepAllDecisions(request)
        if (request.stage === 'relations') {
          prompts.push(request.user)
          if (request.segmentIndex === 0) return { relations: [] }
          return {
            relations: [
              {
                srcLocalId: 'title',
                dstLocalId: 's0:c2',
                type: '风险',
                evidence: entry,
                weight: 1,
                provenanceCfis: ['cfi-rel'],
                confidence: 0.9,
              },
            ],
          }
        }
        if (request.segmentIndex === 0) {
          return {
            concepts: [
              concept({ localId: 'c1', name: '上下文工程', sourceCfis: ['cfi-rel'] }),
              concept({ localId: 'c2', name: 'Skill 库压缩与编译治理', sourceCfis: ['cfi-rel'] }),
            ],
          }
        }
        return { concepts: [concept({ localId: 'c1', name: '窗口预算', sourceCfis: ['cfi-rel'] })] }
      },
      resolveAnchor: () => true,
    },
  )
  const lastPrompt = prompts.at(-1) ?? ''
  assert.match(
    lastPrompt,
    /s0:c2 \| Skill 库压缩与编译治理/,
    '别段概念须带原段号暴露，否则与本段 c2 撞名',
  )
  assert.match(lastPrompt, /^- c1 \| 窗口预算/m, '本段概念仍暴露段内 id')
  assert.equal(result.relations.length, 1)
  assert.equal(result.relations[0].type, '风险')
  const dst = result.entities.find((item) => item.id === result.relations[0].dstEntityId)
  assert.equal(dst?.canonicalName, 'Skill 库压缩与编译治理')
})

test('补进别段概念后，本段裸 c1 仍解析到本段概念，不被别段同号顶成歧义', async () => {
  // 每段都从 c1 编号，别段 s0:c1 一旦也登记裸键 c1，本段自己的 c1 就成双候选被丢弃。
  const entry = 'Skill 库压缩与编译治理 — 离线形态的压缩 + prefix cache 陷阱'
  const ownEntry = '提示词缓存 — 命中率的窗口账'
  const chapter: CompileChapter = {
    id: 'ch-bare-collision',
    index: 19,
    title: '上下文工程',
    text: `${'上下文工程把对的东西放进窗口。'.repeat(200)}\n\n## Related\n\n- ${entry}\n- ${ownEntry}\n`,
    anchors: ['cfi-rel'],
  }
  const result = await runCompilePipeline(
    { ...relationInput, chapters: [chapter] },
    {
      extract: async (request) => {
        if (request.stage === 'verify') return keepAllDecisions(request)
        if (request.stage === 'relations') {
          if (request.segmentIndex === 0) return { relations: [] }
          return {
            relations: [
              {
                srcLocalId: 'title',
                dstLocalId: 'c1',
                type: '协作',
                evidence: ownEntry,
                weight: 1,
                provenanceCfis: ['cfi-rel'],
                confidence: 0.9,
              },
            ],
          }
        }
        if (request.segmentIndex === 0) {
          return {
            concepts: [
              concept({ localId: 'c1', name: '提示词缓存', sourceCfis: ['cfi-rel'] }),
              concept({ localId: 'c2', name: 'Skill 库压缩与编译治理', sourceCfis: ['cfi-rel'] }),
            ],
          }
        }
        return { concepts: [concept({ localId: 'c1', name: '窗口预算', sourceCfis: ['cfi-rel'] })] }
      },
      resolveAnchor: () => true,
    },
  )
  assert.equal(result.report.discardedReasons?.relation_endpoint_ambiguous, undefined)
  // Related 条目另有一条「…prefix cache 陷阱」确定性风险边，模型边仍须只留一条。
  assert.equal(result.relations.length, 2)
  const windowEdge = result.relations.find((item) => {
    const dst = result.entities.find((entity) => entity.id === item.dstEntityId)
    return dst?.canonicalName === '窗口预算'
  })
  assert.ok(windowEdge, '模型写裸 c1 仍须解析到本段概念')
  assert.deepEqual(result.relations.map((item) => item.type).sort(), ['协作', '风险'])
})

test('标题锚点征用本段 c1 后，模型仍写 c1 时关系不丢', async () => {
  // v6 实测 ch34-s0：清单变成 title、c2、c3…（c1 被标题锚点征用），模型照编号写 c1，
  // 5 条关系全按「端点不在本章概念内」失败。原 id 确实属于该概念，应仍可解析。
  const sentence = 'Environment Engineering 包括 Harness 与 Loop。'
  const chapter: CompileChapter = {
    id: 'ch-title-hole',
    index: 34,
    title: 'Environment Engineering',
    text: `${sentence.repeat(200)}\n\n## 六个维度\n\n环境工程覆盖运行时与身份。`,
    anchors: ['cfi-e1'],
  }
  const result = await runCompilePipeline(
    { ...relationInput, chapters: [chapter] },
    {
      extract: async (request) => {
        if (request.stage === 'verify') return keepAllDecisions(request)
        if (request.stage === 'relations') {
          if (request.segmentIndex !== 0) return { relations: [] }
          return {
            relations: [
              {
                srcLocalId: 'c1',
                dstLocalId: 'c2',
                type: '包含',
                evidence: sentence,
                weight: 1,
                provenanceCfis: ['cfi-e1'],
                confidence: 0.9,
              },
            ],
          }
        }
        if (request.segmentIndex === 0) {
          return {
            concepts: [
              concept({ localId: 'c1', name: 'Environment Engineering', sourceCfis: ['cfi-e1'] }),
              concept({ localId: 'c2', name: 'Harness', sourceCfis: ['cfi-e1'] }),
            ],
          }
        }
        return { concepts: [concept({ localId: 'c1', name: '运行时', sourceCfis: ['cfi-e1'] })] }
      },
      resolveAnchor: () => true,
    },
  )
  assert.equal(
    result.failures.filter((item) => item.reason.includes('端点不在本章概念内')).length,
    0,
  )
  assert.equal(result.relations.length, 1)
  const src = result.entities.find((item) => item.id === result.relations[0].srcEntityId)
  assert.equal(src?.canonicalName, 'Environment Engineering')
})

test('模型给英文或带空白的未知类型时保留类型并计入报告', async () => {
  const result = await runRelations(twoConcepts(), [
    {
      srcLocalId: 'c1',
      dstLocalId: 'c2',
      type: '  Supports ',
      evidence: '甲包含乙',
      weight: 1,
      provenanceCfis: ['cfi-r1'],
      confidence: 0.9,
    },
  ])
  assert.equal(result.relations.length, 1)
  assert.equal(result.relations[0].type, 'supports')
  assert.deepEqual(result.report.unknownRelationTypes, { supports: 1 })
})

test('端点已带章前缀（含写错章节序号）时去前缀后仍能匹配', async () => {
  const result = await runRelations(twoConcepts(), [
    {
      srcLocalId: 'ch9:c1',
      dstLocalId: 'ch9:c2',
      type: '包含',
      evidence: '甲包含乙',
      weight: 1,
      provenanceCfis: ['cfi-r1'],
      confidence: 0.9,
    },
  ])
  assert.equal(result.failures.length, 0)
  assert.equal(result.relations.length, 1)
  assert.equal(result.relations[0].srcEntityId, 'concept:甲')
})

test('端点用名称时回退到本章唯一名称', async () => {
  const result = await runRelations(twoConcepts(), [
    {
      srcLocalId: '甲',
      dstLocalId: '乙',
      type: '包含',
      evidence: '甲包含乙',
      weight: 1,
      provenanceCfis: ['cfi-r1'],
      confidence: 0.9,
    },
  ])
  assert.equal(result.failures.length, 0)
  assert.equal(result.relations.length, 1)
  assert.equal(result.relations[0].dstEntityId, 'concept:乙')
})

test('端点用别名时回退到别名所属概念', async () => {
  const result = await runRelations(twoConcepts(), [
    {
      srcLocalId: '甲别名',
      dstLocalId: '乙',
      type: '包含',
      evidence: '甲包含乙',
      weight: 1,
      provenanceCfis: ['cfi-r1'],
      confidence: 0.9,
    },
  ])
  assert.equal(result.failures.length, 0)
  assert.equal(result.relations.length, 1)
  assert.equal(result.relations[0].srcEntityId, 'concept:甲')
})

test('名称命中多个概念时丢弃关系并记 relation_endpoint_ambiguous', async () => {
  const result = await runRelations(
    [
      concept({ localId: 'c1', name: '甲', sourceCfis: ['cfi-r1'] }),
      concept({ localId: 'c2', name: '甲', sourceCfis: ['cfi-r2'] }),
      concept({ localId: 'c3', name: '乙', sourceCfis: ['cfi-r3'] }),
    ],
    [
      {
        srcLocalId: '甲',
        dstLocalId: '乙',
        type: '包含',
        evidence: '甲包含乙',
        weight: 1,
        provenanceCfis: ['cfi-r1'],
        confidence: 0.9,
      },
    ],
  )
  assert.equal(result.relations.length, 0)
  assert.equal(result.report.discardedReasons?.relation_endpoint_ambiguous, 1)
  assert.ok(result.discarded.some((item) => item.reason === 'relation_endpoint_ambiguous'))
  assert.ok((result.report.warnings ?? []).some((item) => item.code === 'relation_missing'))
})

test('概念 >=5 且关系为 0 时报告零产出警告与复核标记', async () => {
  const concepts = ['甲', '乙', '丙', '丁', '戊'].map((name, index) =>
    concept({
      localId: `c${index + 1}`,
      name,
      sourceCfis: [relationChapter.anchors?.[index] ?? 'cfi-r1'],
    }),
  )
  const result = await runRelations(
    concepts,
    // 模型返回空数组不是失败，不记 relation_missing，只触发零产出门槛。
    () => ({ relations: [] }),
  )
  assert.equal(result.report.concepts, 6)
  assert.equal(result.report.relations, 0)
  assert.equal(result.report.relationsPer100Concepts, 0)
  assert.equal(result.report.needsRelationReview, true)
  assert.deepEqual(
    (result.report.warnings ?? []).map((item) => item.code),
    ['relation_yield_zero'],
  )
  assert.equal(result.report.warnings?.[0].message, '关系抽取待复核')
})

test('关系阶段失败时本章仍完成概念与 wiki 页，只记 relation_missing', async () => {
  const result = await runRelations(twoConcepts(), () => {
    throw new Error('关系模型超时')
  })
  assert.equal(result.report.concepts, 3)
  assert.equal(result.report.relations, 0)
  assert.ok(result.pages.some((page) => page.path === 'chapters/ch-rel.md'))
  assert.ok(result.pages.some((page) => page.path === 'concepts/concept-甲.md'))
  assert.ok(result.failures.some((item) => item.stage === 'relations'))
  const warning = (result.report.warnings ?? []).find((item) => item.code === 'relation_missing')
  assert.ok(warning)
  assert.equal(warning.chapterId, 'ch-rel')
})

test('端点全部无效时本章同样降级：概念与 wiki 页保留并记 relation_missing', async () => {
  const result = await runRelations(twoConcepts(), [
    {
      srcLocalId: '不存在的概念',
      dstLocalId: '另一个不存在的概念',
      type: '包含',
      evidence: '甲包含乙',
      weight: 1,
      provenanceCfis: ['cfi-r1'],
      confidence: 0.9,
    },
  ])
  assert.equal(result.relations.length, 0)
  assert.ok(result.pages.some((page) => page.path === 'chapters/ch-rel.md'))
  assert.equal(result.report.concepts, 3)
  assert.ok((result.report.warnings ?? []).some((item) => item.code === 'relation_missing'))
})

// ---------------------------------------------------------------------------
// 章标题概念确定性注入
// ---------------------------------------------------------------------------

const titleChapter: CompileChapter = {
  id: 'ch-title',
  index: 3,
  title: '异常治理',
  text: '# 异常治理\n\n异常治理关注失败路径的兜底与恢复。',
  anchors: ['cfi-t1'],
}

const titlePorts = (extract: ExtractPort) => ({ extract, resolveAnchor: () => true })

test('模型漏抽章标题时补一条概念，无章摘要则定义留空且可作关系端点', async () => {
  const scopes: string[][] = []
  const artifact = await extractChapter(
    titleChapter,
    { depth: 'standard' },
    titlePorts(async (request) => {
      if (request.stage === 'verify') return keepAllDecisions(request)
      if (request.stage === 'concepts') {
        return { concepts: [concept({ localId: 'c1', name: '熔断', sourceCfis: ['cfi-t1'] })] }
      }
      scopes.push(request.concepts.map((item) => item.localId))
      return {
        relations: [
          {
            srcLocalId: 'ch3:title',
            dstLocalId: 'c1',
            type: '包含',
            evidence: '异常治理关注失败路径的兜底与恢复',
            weight: 1,
            provenanceCfis: ['cfi-t1'],
            confidence: 0.9,
          },
        ],
      }
    }),
  )
  const injected = artifact.concepts.find((item) => item.localId === 'ch3:title')
  assert.ok(injected)
  assert.equal(injected.name, '异常治理')
  assert.equal(injected.definition, '')
  assert.deepEqual(injected.sourceCfis, ['cfi-t1'])
  assert.deepEqual(scopes, [['ch3:c1', 'ch3:title']])
  assert.equal(artifact.relations.length, 1)
  assert.equal(artifact.relations[0].srcLocalId, 'ch3:title')
})

test('模型已抽出同名概念或别名命中章标题时不重复注入，并改用保留 id', async () => {
  for (const overrides of [{ name: '异常治理' }, { name: '治理', aliases: ['异常治理'] }]) {
    const artifact = await extractChapter(
      titleChapter,
      { depth: 'standard' },
      titlePorts(async (request) => {
        if (request.stage === 'verify') return keepAllDecisions(request)
        if (request.stage === 'concepts') {
          return { concepts: [concept({ localId: 'c1', sourceCfis: ['cfi-t1'], ...overrides })] }
        }
        return { relations: [] }
      }),
    )
    assert.equal(artifact.concepts.length, 1)
    // 保留 id 的裸形式恒为 title，Related 规则才能在任何段指认「本章主题」端点。
    assert.equal(artifact.concepts[0].localId, 'ch3:title')
  }
})

test('章标题带章号与副标题时，标题锚点复用模型抽出的核心概念，不另建全名节点', async () => {
  // ch09 生产实证：目录标签与模型抽的「ReAct」规整键不同、注入概念别名又为空，
  // mergeEntities 分成两个实体，同章关系一半挂全名节点一半挂 ReAct，图谱被劈开。
  const chapter: CompileChapter = {
    id: 'ch-react',
    index: 9,
    title: '9　ReAct：最经典的 Agent 循环',
    text: 'ReAct 交替推理与行动。Agent 循环由它驱动。',
    anchors: ['cfi-r1', 'cfi-r2', 'cfi-r3'],
  }
  const artifact = await extractChapter(
    chapter,
    { depth: 'standard' },
    titlePorts(async (request) => {
      if (request.stage === 'verify') return keepAllDecisions(request)
      if (request.stage === 'concepts') {
        return {
          concepts: [
            concept({
              localId: 'c1',
              name: 'ReAct',
              type: 'theory',
              aliases: ['Reason + Act'],
              sourceCfis: ['cfi-r1', 'cfi-r2', 'cfi-r3'],
            }),
            concept({ localId: 'c2', name: 'Agent', sourceCfis: ['cfi-r2'] }),
            concept({ localId: 'c3', name: 'CoT', sourceCfis: ['cfi-r1'] }),
          ],
        }
      }
      return { relations: [] }
    }),
  )
  assert.equal(artifact.concepts.length, 3, '不得为章标题另建一个全名概念')
  assert.ok(!artifact.concepts.some((item) => item.name === chapter.title))
  const anchor = artifact.concepts.find((item) => item.localId === 'ch9:title')
  assert.ok(anchor)
  assert.equal(anchor.name, 'ReAct')
  assert.equal(anchor.type, 'theory')
  assert.deepEqual(anchor.aliases, ['Reason + Act'])
})

test('标题锚点认冒号前的主段，副标题里的词即便引用更多也不顶掉主标题词', async () => {
  const chapter: CompileChapter = {
    id: 'ch-env',
    index: 34,
    title: '34　环境工程：给 Agent 一个干净的沙盒',
    text: '环境工程给 Agent 一个干净的沙盒。Agent 在沙盒里跑。Agent 需要隔离。',
    anchors: ['cfi-e1', 'cfi-e2', 'cfi-e3'],
  }
  const artifact = await extractChapter(
    chapter,
    { depth: 'standard' },
    titlePorts(async (request) => {
      if (request.stage === 'verify') return keepAllDecisions(request)
      if (request.stage === 'concepts') {
        return {
          concepts: [
            concept({ localId: 'c1', name: '环境工程', sourceCfis: ['cfi-e1'] }),
            concept({
              localId: 'c2',
              name: 'Agent',
              sourceCfis: ['cfi-e1', 'cfi-e2', 'cfi-e3'],
            }),
          ],
        }
      }
      return { relations: [] }
    }),
  )
  const anchor = artifact.concepts.find((item) => item.localId === 'ch34:title')
  assert.ok(anchor)
  assert.equal(anchor.name, '环境工程')
})

test('章号残留多位数字时标题锚点照样认出核心概念', async () => {
  // 旧书目录标签章号翻倍（书仓源头已修，库里旧行仍在），剥一层章号不足以对齐主段。
  const chapter: CompileChapter = {
    id: 'ch-react-double',
    index: 9,
    title: '9　9ReAct：最经典的 Agent 循环',
    text: 'ReAct 交替推理与行动。',
    anchors: ['cfi-d1'],
  }
  const artifact = await extractChapter(
    chapter,
    { depth: 'standard' },
    titlePorts(async (request) => {
      if (request.stage === 'verify') return keepAllDecisions(request)
      if (request.stage === 'concepts') {
        return {
          concepts: [
            concept({ localId: 'c1', name: 'ReAct', type: 'theory', sourceCfis: ['cfi-d1'] }),
          ],
        }
      }
      return { relations: [] }
    }),
  )
  assert.equal(artifact.concepts.length, 1)
  assert.equal(artifact.concepts[0].name, 'ReAct')
  assert.equal(artifact.concepts[0].localId, 'ch9:title')
})

test('标题主段只是包含候选名时不认，避免把「调用」当成「工具调用」的标题锚点', async () => {
  const chapter: CompileChapter = {
    id: 'ch-tool',
    index: 33,
    title: '33　工具调用',
    text: '工具调用让模型能动手。调用需要参数。',
    anchors: ['cfi-t1', 'cfi-t2'],
  }
  const artifact = await extractChapter(
    chapter,
    { depth: 'standard' },
    titlePorts(async (request) => {
      if (request.stage === 'verify') return keepAllDecisions(request)
      if (request.stage === 'concepts') {
        return {
          concepts: [concept({ localId: 'c1', name: '调用', sourceCfis: ['cfi-t1', 'cfi-t2'] })],
        }
      }
      return { relations: [] }
    }),
  )
  assert.equal(artifact.concepts.length, 2)
  const anchor = artifact.concepts.find((item) => item.localId === 'ch33:title')
  assert.ok(anchor)
  assert.equal(anchor.name, '33　工具调用')
})

test('模型只在首段抽到章标题时，其余段清单仍含 title 且不与本段 c1 撞歧义', async () => {
  // ch19 实测：模型在 s0 抽到「上下文工程」作 c1，旧逻辑据此跳过注入，
  // s2 的 Related 小节缺「本章主题」端点，baseline 与 v3 两次 run 都输出 {"relations":[]}。
  const chapter: CompileChapter = {
    id: 'ch-title-seg',
    index: 19,
    title: '上下文工程',
    text: '甲包含乙。'.repeat(120),
    anchors: ['cfi-x'],
  }
  const scopes: string[][] = []
  const artifact = await extractChapter(
    chapter,
    { depth: 'standard' },
    {
      maxCharsPerRequest: 500,
      resolveAnchor: () => true,
      extract: async (request) => {
        if (request.stage === 'verify') return keepAllDecisions(request)
        if (request.stage === 'concepts') {
          const names = request.segmentIndex === 0 ? ['上下文工程', '甲'] : ['乙', '丙']
          return {
            concepts: names.map((name, index) =>
              concept({ localId: `c${index + 1}`, name, sourceCfis: ['cfi-x'] }),
            ),
          }
        }
        scopes.push(request.concepts.map((item) => item.localId))
        if (request.segmentIndex === 0) return { relations: [] }
        return {
          relations: [
            {
              srcLocalId: 'title',
              dstLocalId: 'c1',
              type: '包含',
              evidence: '甲包含乙',
              weight: 1,
              provenanceCfis: ['cfi-x'],
              confidence: 0.9,
            },
          ],
        }
      },
    },
  )
  assert.deepEqual(scopes[0], ['ch19:title', 'ch19:s0:c2'])
  assert.deepEqual(scopes[1], ['ch19:s1:c1', 'ch19:s1:c2', 'ch19:title'])
  assert.equal(
    artifact.concepts.filter((item) => item.name === '上下文工程').length,
    1,
    '章标题概念只能有一条，不得既留 c1 又补 title',
  )
  // 末段自己的 c1 仍须可解析：标题若沿用 s0:c1 会让裸 c1 出现两个候选而被判歧义丢弃。
  assert.equal(artifact.relations.length, 1)
  assert.equal(artifact.relations[0].srcLocalId, 'ch19:title')
  assert.equal(artifact.relations[0].dstLocalId, 'ch19:s1:c1')
})

test('章摘要作为标题概念定义并截到 200 字', async () => {
  const summaries = ['本章讲失败路径。', `${'兜底与恢复。'.repeat(40)}`]
  for (const summary of summaries) {
    const artifact = await extractChapter(
      { ...titleChapter, summary },
      { depth: 'standard' },
      titlePorts(async (request) => {
        if (request.stage === 'verify') return keepAllDecisions(request)
        if (request.stage === 'concepts') return { concepts: [] }
        return { relations: [] }
      }),
    )
    assert.equal(artifact.concepts.length, 1)
    assert.equal(artifact.concepts[0].definition, summary.trim().slice(0, 200))
  }
})

test('章首是标题与导航粘连的整块时不截正文当定义', async () => {
  // 生产正文取 epub 的 textContent：章号、难度、概要、上下章导航与定义之间没有空行。
  const artifact = await extractChapter(
    {
      ...titleChapter,
      text:
        '3异常治理难度★★★☆☆进阶本章概要关注失败路径。需要先看熔断延伸阅读' +
        '← 上一章重试策略下一章 →降级定义异常治理关注失败路径的兜底与恢复。',
    },
    { depth: 'standard' },
    titlePorts(async (request) => {
      if (request.stage === 'verify') return keepAllDecisions(request)
      if (request.stage === 'concepts') return { concepts: [] }
      return { relations: [] }
    }),
  )
  assert.equal(artifact.concepts.length, 1)
  assert.equal(artifact.concepts[0].definition, '')
})

test('概念提示词要求单独输出章标题定义，且不在 concepts 里重复章标题', () => {
  const prompt = buildConceptPrompt(titleChapter, 'standard')
  assert.ok(prompt.system.includes('"chapterDefinition"'))
  assert.ok(prompt.system.includes('章标题这个概念由系统按章补入'))
})

test('模型给的章标题定义优先于章摘要，并截到 200 字', async () => {
  for (const [chapterDefinition, expected] of [
    ['模型读正文写的定义。', '模型读正文写的定义。'],
    ['兜底与恢复。'.repeat(60), '兜底与恢复。'.repeat(60).slice(0, 200)],
  ] as const) {
    const artifact = await extractChapter(
      { ...titleChapter, summary: '章摘要不该被用到。' },
      { depth: 'standard' },
      titlePorts(async (request) => {
        if (request.stage === 'verify') return keepAllDecisions(request)
        if (request.stage === 'concepts') return { concepts: [], chapterDefinition }
        return { relations: [] }
      }),
    )
    assert.equal(artifact.concepts.length, 1)
    assert.equal(artifact.concepts[0].definition, expected)
  }
})

test('多段章节只认首个非空的章标题定义', async () => {
  const multiChapter: CompileChapter = {
    id: 'ch-multi-def',
    index: 0,
    title: '多段',
    text: '甲包含乙。'.repeat(120),
    anchors: ['cfi-m'],
  }
  for (const [first, second, expected] of [
    ['', '第二段定义。', '第二段定义。'],
    ['首段定义。', '次段定义。', '首段定义。'],
  ] as const) {
    const artifact = await extractChapter(
      multiChapter,
      { depth: 'standard' },
      {
        extract: async (request) => {
          if (request.stage === 'verify') return keepAllDecisions(request)
          if (request.stage === 'concepts') {
            return {
              concepts: [concept({ localId: 'c1', name: '甲', sourceCfis: ['cfi-m'] })],
              chapterDefinition: request.segmentIndex === 0 ? first : second,
            }
          }
          return { relations: [] }
        },
        resolveAnchor: () => true,
        maxCharsPerRequest: 500,
      },
    )
    const injected = artifact.concepts.find((item) => item.localId === 'ch0:title')
    assert.ok(injected)
    assert.equal(injected.definition, expected)
  }
})

test('概念阶段全段失败时不注入标题概念，避免空壳顶掉失败守卫', async () => {
  const artifact = await extractChapter(
    titleChapter,
    { depth: 'standard' },
    titlePorts(async () => {
      throw new Error('模型不可用')
    }),
  )
  assert.deepEqual(artifact.concepts, [])
  assert.ok(artifact.failures.some((item) => item.stage === 'concepts'))
})

// ---------------------------------------------------------------------------
// K1 书页契约接入
// ---------------------------------------------------------------------------

test('书级 wiki 页接入 index/chapter/concept 必备节并带生成标记', async () => {
  const result = await runCompilePipeline(
    { ...baseInput, bookTitle: '系统之美', bookSummary: '用系统结构解释复杂世界。' },
    {
      extract: happyExtract([]),
      resolveAnchor: (cfi) => allAnchors.has(cfi),
    },
  )

  const indexPage = result.pages.find((page) => page.path === 'index.md')
  assert.ok(indexPage, '应生成书首页 index.md')
  assert.ok(indexPage.content.includes(GENERATED_PAGE_MARKER))
  assert.deepEqual(checkPageContract('index', indexPage.content).missingSections, [])
  for (const section of BOOK_INDEX_SECTIONS) {
    assert.ok(indexPage.body.includes(`## ${section}`), `首页缺少节：${section}`)
  }

  const chapterPage = result.pages.find((page) => page.path === 'chapters/ch-1.md')
  assert.ok(chapterPage)
  assert.ok(chapterPage.content.includes(GENERATED_PAGE_MARKER))
  assert.deepEqual(checkPageContract('chapter', chapterPage.content).missingSections, [])
  for (const section of CHAPTER_SECTIONS) {
    assert.ok(chapterPage.body.includes(`## ${section}`), `章节页缺少节：${section}`)
  }

  const conceptPage = result.pages.find((page) => page.path === 'concepts/concept-系统思维.md')
  assert.ok(conceptPage)
  assert.ok(conceptPage.content.includes(GENERATED_PAGE_MARKER))
  assert.deepEqual(checkPageContract('concept', conceptPage.content).missingSections, [])
  for (const section of CONCEPT_SECTIONS) {
    assert.ok(conceptPage.body.includes(`## ${section}`), `概念页缺少节：${section}`)
  }
})

test('手改页判定 pending 时通过 pendingPages 暴露完整内容且不丢页', async () => {
  const result = await runCompilePipeline(baseInput, {
    extract: happyExtract([]),
    resolveAnchor: (cfi) => allAnchors.has(cfi),
    existingPageContent: (path) =>
      path === 'concepts/concept-系统思维.md' ? '# 我的笔记\n\n用户手写。\n' : null,
  })

  assert.deepEqual(
    result.pendingPages.map((page) => page.path),
    ['concepts/concept-系统思维.md'],
  )
  const pending = result.pendingPages[0]
  assert.ok(pending.content.includes(GENERATED_PAGE_MARKER))
  assert.ok(pending.content.includes('## 跨书对照'))
  assert.ok(
    result.pages.some((page) => page.path === 'concepts/concept-系统思维.md'),
    'pending 页仍应保留在 pages 中',
  )
})

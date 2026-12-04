import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AB_BUDGET_VARIANTS,
  DEFAULT_STAGE_BUDGETS,
  buildKeyPointPrompt,
  buildSpanRelationPrompt,
  buildVerifyPrompt,
  chapterWindows,
  parseKeyPointOutput,
  parseSpanRelationOutput,
  parseVerifyOutput,
  verifySample,
  promptVersionFor,
  relationStageDecision,
  relationWindows,
  spanCfiOf,
} from './l1.ts'
import type { CompileChapter, ConceptCandidate } from './pipeline.ts'

const TEXT = `# 检索增强与上下文工程

本章讨论两条主线。

## 为什么需要检索增强

检索增强是把外部知识塞进上下文窗口的做法。它把长尾知识从参数中移出，改由外部索引提供。运行时再按需召回最相关的片段。

## 压缩与裁剪

上下文窗口有限，压缩必须前移到编译期完成。工程上先做死代码消除，再做程序级裁剪，最后按目标平台量化。

## Key Takeaways

- 一条作者写的要点

## Related

- [[L2 编排框架]] — 协作
`

const at = (needle: string): number => TEXT.indexOf(needle)

const chapter: CompileChapter = {
  id: 'ch3',
  index: 3,
  title: '检索增强与上下文工程',
  text: TEXT,
  anchorSpans: [
    { cfi: 'epubcfi(/6/3!/4/2)', start: at('检索增强是把'), end: at('## 压缩与裁剪') },
    { cfi: 'epubcfi(/6/3!/4/8)', start: at('上下文窗口有限'), end: TEXT.length },
  ],
}

const concept = (localId: string, name: string): ConceptCandidate => ({
  localId,
  name,
  type: 'concept',
  aliases: [],
  definition: '',
  points: [],
  sourceCfis: [],
  confidence: 0.9,
})

const concepts: ConceptCandidate[] = [
  concept('ch3:c1', '检索增强'),
  concept('ch3:c2', '外部索引'),
  concept('ch3:c3', '上下文窗口'),
  concept('ch3:c4', '死代码消除'),
  concept('ch3:c5', '程序级裁剪'),
]

test('窗口只取实质小节：Key Takeaways 与 Related 不进窗口，span 全局顺序编号', () => {
  const windows = chapterWindows(chapter)
  assert.deepEqual(
    windows.map((window) => window.title),
    ['为什么需要检索增强', '压缩与裁剪'],
  )
  assert.deepEqual(
    windows.map((window) => window.spans.map((span) => span.id)),
    [
      ['k1', 'k2', 'k3'],
      ['k4', 'k5'],
    ],
  )
  assert.equal(windows[0]!.spans[0]!.text, '检索增强是把外部知识塞进上下文窗口的做法。')
  // 首段止于空行，不会把下一段的要点带进来。
  assert.equal(windows[0]!.spans.at(-1)!.text.includes('运行时再按需召回'), true)
  assert.equal(windows[0]!.spans.at(-1)!.text.includes('工程上先做'), false)
})

test('两次构建窗口与编号一致（纯函数确定性）', () => {
  assert.deepEqual(chapterWindows(chapter), chapterWindows(chapter))
})

test('span 映射到覆盖它的锚点；无锚点时返回 null 而不是猜最近锚点', () => {
  const windows = chapterWindows(chapter)
  const span = windows[0]!.spans[0]!
  assert.equal(spanCfiOf(chapter, span.start), 'epubcfi(/6/3!/4/2)')
  const second = windows[1]!.spans[0]!
  assert.equal(spanCfiOf(chapter, second.start), 'epubcfi(/6/3!/4/8)')
  assert.equal(spanCfiOf({ ...chapter, anchorSpans: undefined }, span.start), null)
})

test('关键点提示词给出 span 编号、3–8 条约束与首段原文', () => {
  const windows = chapterWindows(chapter)
  const prompt = buildKeyPointPrompt(chapter, concepts, windows)
  assert.match(prompt.system, /thesis/)
  assert.match(prompt.system, /3–8 条/)
  assert.match(prompt.system, /论点\|机制\|对比\|步骤\|反例/)
  assert.match(prompt.user, /k1: 检索增强是把外部知识塞进上下文窗口的做法。/)
  assert.match(prompt.user, /- 死代码消除/)
  assert.doesNotMatch(prompt.user, /Key Takeaways/)
})

function keyPointDraft(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    thesis: '长尾知识移出参数、改由外部索引按需召回，压缩前移到编译期',
    keyPoints: [],
    ...overrides,
  }
}

test('解析关键点：按正文顺序编号、落 cfi、统计小节覆盖', () => {
  const windows = chapterWindows(chapter)
  const first = windows[0]!.spans
  const second = windows[1]!.spans
  const result = parseKeyPointOutput(
    keyPointDraft({
      keyPoints: [
        { text: '压缩必须前移到编译期，运行期只做检索', kind: '步骤', span: second[1]!.id },
        { text: '检索增强把长尾知识从参数中移出', kind: '机制', span: first[0]!.id },
        { text: '外部索引只提供相关内容，不改变模型参数', kind: '论点', span: first[1]!.id },
      ],
    }),
    chapter,
    windows,
  )
  assert.equal(result.thesis, '长尾知识移出参数、改由外部索引按需召回，压缩前移到编译期')
  assert.deepEqual(
    result.keyPoints.map((item) => [item.id, item.spanId, item.kind]),
    [
      ['kp:ch3:1', first[0]!.id, '机制'],
      ['kp:ch3:2', first[1]!.id, '论点'],
      ['kp:ch3:3', second[1]!.id, '步骤'],
    ],
  )
  assert.equal(result.keyPoints[0]!.cfi, 'epubcfi(/6/3!/4/2)')
  assert.equal(result.keyPoints[2]!.cfi, 'epubcfi(/6/3!/4/8)')
  assert.equal(result.coveredSections, 2)
  assert.deepEqual(result.missingSections, [])
  assert.deepEqual(result.problems, [])
  assert.ok(result.keyPoints.every((item) => item.origin === 'body'))
})

test('论点空泛或超长不采用，但关键点照常解析', () => {
  const windows = chapterWindows(chapter)
  const vague = parseKeyPointOutput(
    keyPointDraft({
      thesis: '本章介绍检索增强和压缩',
      keyPoints: windows[0]!.spans.map((span) => ({
        text: span.text.slice(0, 20),
        kind: '论点',
        span: span.id,
      })),
    }),
    chapter,
    windows,
  )
  assert.equal(vague.thesis, null)
  assert.ok(vague.problems.some((item) => item.code === 'thesis_vague'))
  const long = parseKeyPointOutput(
    keyPointDraft({ thesis: '很'.repeat(81), keyPoints: [] }),
    chapter,
    windows,
  )
  assert.equal(long.thesis, null)
  assert.ok(long.problems.some((item) => item.code === 'thesis_too_long'))
})

test('span 写错但小节标题对得上时退到小节首段；两者都没有则丢弃并留 problem', () => {
  const windows = chapterWindows(chapter)
  const result = parseKeyPointOutput(
    keyPointDraft({
      keyPoints: [
        { text: '压缩前移是本节主张', kind: '论点', span: 'k99', section: '压缩与裁剪' },
        { text: '没有定位的要点', kind: '论点' },
        { text: '第二条有效要点', kind: '机制', span: 'k1' },
      ],
    }),
    chapter,
    windows,
  )
  assert.equal(result.keyPoints.length, 2)
  assert.equal(result.keyPoints[0]!.section, '为什么需要检索增强')
  assert.equal(result.keyPoints[1]!.section, '压缩与裁剪')
  assert.equal(result.keyPoints[1]!.spanId, '')
  assert.ok(result.problems.some((item) => item.code === 'key_point_no_locator'))
})

test('重复与越界类型：重复丢弃，类型落回论点并声明', () => {
  const windows = chapterWindows(chapter)
  const result = parseKeyPointOutput(
    keyPointDraft({
      keyPoints: [
        { text: '检索增强把知识移出参数', kind: '机制', span: 'k1' },
        { text: '检索增强把知识移出参数 ', kind: '机制', span: 'k2' },
        { text: '压缩前移到编译期', kind: '教学', span: 'k4' },
        { text: '按目标平台量化', kind: '步骤', span: 'k5' },
      ],
    }),
    chapter,
    windows,
  )
  assert.equal(result.keyPoints.length, 3)
  assert.ok(result.problems.some((item) => item.code === 'key_point_duplicate'))
  assert.ok(result.problems.some((item) => item.code === 'kind_fallback'))
  assert.equal(result.keyPoints[1]!.kind, '论点')
})

test('不足 3 条关键点时声明 key_points_insufficient，缺小节记入 missingSections', () => {
  const windows = chapterWindows(chapter)
  const result = parseKeyPointOutput(
    keyPointDraft({ keyPoints: [{ text: '只有一条', kind: '论点', span: 'k1' }] }),
    chapter,
    windows,
  )
  assert.ok(result.problems.some((item) => item.code === 'key_points_insufficient'))
  assert.deepEqual(result.missingSections, ['压缩与裁剪'])
})

test('关系阶段只取关键点所在小节，句编号 r1…，受字符预算约束', () => {
  const windows = chapterWindows(chapter)
  const keyPoints = [{ section: '为什么需要检索增强' }, { section: '压缩与裁剪' }]
  const full = relationWindows(chapter, keyPoints)
  assert.deepEqual(
    full.map((window) => window.title),
    ['为什么需要检索增强', '压缩与裁剪'],
  )
  assert.deepEqual(
    full.flatMap((window) => window.spans.map((span) => span.id)),
    ['r1', 'r2', 'r3', 'r4', 'r5'],
  )
  assert.equal(full[0]!.spans[0]!.text, '检索增强是把外部知识塞进上下文窗口的做法。')

  const tight = relationWindows(chapter, keyPoints, { charBudget: 61 })
  assert.equal(tight.length, 1)
  assert.ok(
    tight.flatMap((window) => window.spans).length < full.flatMap((window) => window.spans).length,
  )
})

test('span 关系提示词只回编号，不再要求模型抄原句', () => {
  const windows = relationWindows(chapter, [{ section: '为什么需要检索增强' }])
  const prompt = buildSpanRelationPrompt(chapter, concepts, windows)
  assert.match(prompt.system, /"span":"r1"/)
  assert.match(prompt.system, /必须逐字复制正文里某一行的编号/)
  assert.doesNotMatch(prompt.system, /逐字摘录/)
  assert.match(prompt.user, /r1: 检索增强是把外部知识塞进上下文窗口的做法。/)
  assert.match(prompt.user, /- c4 \| 死代码消除 \|/)
})

test('解析 span 关系：span 映射出 cfi 与原文，证据由管线持有', () => {
  const windows = relationWindows(chapter, [
    { section: '为什么需要检索增强' },
    { section: '压缩与裁剪' },
  ])
  const result = parseSpanRelationOutput(
    {
      relations: [
        {
          srcLocalId: 'c1',
          dstLocalId: 'c2',
          type: '应用',
          span: 'r1',
          weight: 0.9,
          confidence: 0.88,
        },
      ],
    },
    chapter,
    concepts,
    windows,
  )
  assert.deepEqual(result.dropped, [])
  assert.equal(result.relations.length, 1)
  const relation = result.relations[0]!
  assert.equal(relation.evidence, windows[0]!.spans[0]!.text)
  assert.deepEqual(relation.provenanceCfis, ['epubcfi(/6/3!/4/2)'])
  assert.equal(relation.confidence, 0.88)
})

test('span 关系丢弃原因：编错编号、端点不在清单、自环、重复、无锚点', () => {
  const windows = relationWindows(chapter, [{ section: '为什么需要检索增强' }])
  const result = parseSpanRelationOutput(
    {
      relations: [
        { srcLocalId: 'c1', dstLocalId: 'c2', type: '应用', span: 'r99' },
        { srcLocalId: 'c1', dstLocalId: 'c9', type: '应用', span: 'r1' },
        { srcLocalId: 'c1', dstLocalId: 'c1', type: '协作', span: 'r1' },
        { srcLocalId: 'c1', dstLocalId: 'c2', type: '应用', span: 'r1' },
        { srcLocalId: 'c1', dstLocalId: 'c2', type: '应用', span: 'r1' },
      ],
    },
    chapter,
    concepts,
    windows,
  )
  assert.equal(result.relations.length, 1)
  assert.deepEqual(
    result.dropped.map((item) => item.reason),
    ['span_missing', 'endpoint_unknown', 'self_loop', 'duplicate'],
  )

  const noAnchors = parseSpanRelationOutput(
    { relations: [{ srcLocalId: 'c1', dstLocalId: 'c2', type: '应用', span: 'r1' }] },
    { ...chapter, anchorSpans: undefined },
    concepts,
    windows,
  )
  assert.equal(noAnchors.relations.length, 0)
  assert.deepEqual(
    noAnchors.dropped.map((item) => item.reason),
    ['span_no_anchor'],
  )
})

test('core 概念少于 5 不进关系阶段，并声明 relations_optional', () => {
  assert.deepEqual(relationStageDecision(4), { run: false, missing: 'relations_optional' })
  assert.deepEqual(relationStageDecision(5), { run: true })
})

test('思考预算进 prompt_version：档位不同即缓存键不同，默认档取现状', () => {
  const base = 'kp1'
  const off = promptVersionFor(base, { keyPoints: 'off', relations: 'off', verify: 'off' })
  const dflt = promptVersionFor(base, DEFAULT_STAGE_BUDGETS)
  assert.equal(dflt, 'kp1+kp:default,rel:off,ver:off')
  assert.notEqual(off, dflt)
  assert.equal(AB_BUDGET_VARIANTS.length, 3)
  assert.deepEqual(
    AB_BUDGET_VARIANTS.map((item) => item.keyPoints),
    ['off', 'short', 'default'],
  )
})

test('复核抽检：低置信全查，高置信按 rate 抽，同一输入恒定', () => {
  const rel = (dst: string, confidence: number) => ({
    srcLocalId: 'ch3:c1',
    dstLocalId: dst,
    type: '应用',
    spanId: 'r1',
    evidence: '检索增强把长尾知识从参数中移出',
    provenanceCfis: ['epubcfi(/6/3!/4/2)'],
    weight: 1,
    confidence,
  })
  const relations = [rel('ch3:c2', 0.5), rel('ch3:c3', 0.95), rel('ch3:c4', 0.99)]
  assert.deepEqual(
    verifySample(relations, 0).map((item) => item.dstLocalId),
    ['ch3:c2'],
  )
  assert.deepEqual(
    verifySample(relations, 1).map((item) => item.dstLocalId),
    ['ch3:c2', 'ch3:c3', 'ch3:c4'],
  )
  assert.deepEqual(verifySample(relations), verifySample(relations))
})

test('复核 prompt：带关键点/原文/断言，并约束只用给出文本判断', () => {
  const prompt = buildVerifyPrompt(chapter, [
    {
      id: 'v1',
      srcName: '检索增强',
      dstName: '外部索引',
      type: '应用',
      keyPoint: '检索增强把长尾知识从参数中移出',
      evidence: '检索增强是把外部知识塞进上下文窗口的做法。',
    },
  ])
  assert.match(prompt.user, /## v1/)
  assert.match(prompt.user, /关键点：检索增强把长尾知识从参数中移出/)
  assert.match(prompt.user, /断言：检索增强 --应用--> 外部索引/)
  assert.match(prompt.system, /不得使用书外知识/)
  assert.match(prompt.system, /"verdicts"/)
})

test('复核解析：ok=false 取值容错、漏答列入 missing 不判死', () => {
  const result = parseVerifyOutput(
    {
      verdicts: [
        { id: 'v1', ok: false, reason: '原文未同时提到两端' },
        { id: 'v2', ok: 'false' },
        { id: 'v9', ok: false },
      ],
    },
    ['v1', 'v2', 'v3'],
  )
  assert.deepEqual(result.verdicts, [
    { id: 'v1', ok: false, reason: '原文未同时提到两端' },
    { id: 'v2', ok: false },
  ])
  assert.deepEqual(result.missing, ['v3'])
})

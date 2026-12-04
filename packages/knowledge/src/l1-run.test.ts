import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runChapterL1, type L1ExtractRequest } from './l1-run.ts'
import { chapterWindows } from './l1.ts'
import { buildL0Record, withContentHash } from './record.ts'
import type { CompileChapter, ConceptCandidate } from './pipeline.ts'

const TEXT = `# 检索增强与上下文工程

本章讨论两条主线。

## 为什么需要检索增强

检索增强是把外部知识塞进上下文窗口的做法。它把长尾知识从参数中移出，改由外部索引提供。运行时再按需召回最相关的片段。

## 压缩与裁剪

上下文窗口有限，压缩必须前移到编译期完成。工程上先做死代码消除，再做程序级裁剪，最后按目标平台量化。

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

const windows = chapterWindows(chapter)
const first = windows[0]!.spans
const second = windows[1]!.spans

const keyPointReply = {
  thesis: '长尾知识移出参数、改由外部索引按需召回，压缩前移到编译期',
  thesisSpan: first[0]!.id,
  keyPoints: [
    { text: '检索增强把长尾知识从参数中移出', kind: '机制', span: first[0]!.id },
    { text: '运行时只召回最相关片段，不改变模型参数', kind: '机制', span: first[2]!.id },
    { text: '压缩前移到编译期，运行期不再做全量裁剪', kind: '步骤', span: second[0]!.id },
  ],
}

const relationReply = {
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
}

const verifyReply = {
  verdicts: [{ id: 'v1', ok: true, reason: '' }],
}

const fakeModel = (
  overrides: {
    keyPoints?: unknown
    relations?: unknown
    verify?: unknown
    throwOn?: L1ExtractRequest['stage']
  } = {},
) => {
  const seen: L1ExtractRequest[] = []
  return {
    seen,
    port: async (request: L1ExtractRequest) => {
      seen.push(request)
      if (overrides.throwOn === request.stage) throw new Error('gateway timeout')
      if (request.stage === 'keyPoints') return overrides.keyPoints ?? keyPointReply
      if (request.stage === 'verify') return overrides.verify ?? verifyReply
      return overrides.relations ?? relationReply
    },
  }
}

const input = (patch: Record<string, unknown> = {}) => ({
  bookId: 'book',
  chapter,
  concepts,
  coreCount: 5,
  model: 'qwen3.8:27b',
  ...patch,
})

test('三次调用产出完整记录：论点/关键点/span 关系/复核都落证据', async () => {
  const model = fakeModel()
  const result = await runChapterL1(input(), { extract: model.port })
  assert.equal(result.calls, 3)
  assert.equal(result.skipped, false)
  assert.equal(result.error, undefined)
  assert.deepEqual(
    model.seen.map((request) => request.stage),
    ['keyPoints', 'relations', 'verify'],
  )
  const { record } = result
  assert.equal(record.status, 'complete')
  assert.equal(record.thesis, keyPointReply.thesis)
  assert.equal(record.thesisCfi, 'epubcfi(/6/3!/4/2)')
  assert.deepEqual(
    record.keyPoints.map((item) => [item.id, item.origin, item.kind]),
    [
      ['kp:ch3:1', 'body', '机制'],
      ['kp:ch3:2', 'body', '机制'],
      ['kp:ch3:3', 'body', '步骤'],
    ],
  )
  assert.equal(record.keyPoints[0]!.cfi, 'epubcfi(/6/3!/4/2)')
  assert.equal(record.keyPoints[2]!.cfi, 'epubcfi(/6/3!/4/8)')
  assert.equal(record.relations.length, 1)
  assert.deepEqual(record.relations[0]!.provenanceCfis, ['epubcfi(/6/3!/4/2)'])
  assert.equal(record.relations[0]!.srcLocalId, 'ch3:c1')
  assert.equal(record.relations[0]!.origin, 'body')
  assert.equal(record.model, 'qwen3.8:27b')
  assert.equal(record.promptVersion, 'kp1/sr1/vr1+kp:default,rel:off,ver:off')
  assert.deepEqual(record.coverage.missing, [])
  assert.equal(record.coverage.coveredSections, 2)
  assert.equal(record.coverage.relations, 1)
})

test('同一模型输出重复跑得到同一 content_hash（确定性不靠运气）', async () => {
  const firstRun = await runChapterL1(input(), { extract: fakeModel().port })
  const secondRun = await runChapterL1(input(), { extract: fakeModel().port })
  assert.equal(firstRun.record.contentHash, secondRun.record.contentHash)
})

test('记录关系按来源标注：Related 边 authored、正文 span 边 body', async () => {
  const authoredChapter: CompileChapter = {
    ...chapter,
    anchors: ['epubcfi(/6/3!/4/2)'],
    text: TEXT.replace('— 协作', '— 协同'),
  }
  const result = await runChapterL1(
    input({ chapter: authoredChapter, siblings: [{ index: 2, title: 'L2 编排框架' }] }),
    { extract: fakeModel().port },
  )
  assert.deepEqual(
    result.record.relations.map((relation) => [relation.origin, relation.srcLocalId]),
    [
      ['authored', '检索增强与上下文工程'],
      ['body', 'ch3:c1'],
    ],
  )
})

test('content_hash 不纳入 relation.origin：来源标注不改变指纹', () => {
  const l0 = buildL0Record({
    bookId: 'book',
    chapter: {
      ...chapter,
      anchors: ['epubcfi(/6/3!/4/2)'],
      text: TEXT.replace('— 协作', '— 协同'),
    },
    siblings: [{ index: 2, title: 'L2 编排框架' }],
  })
  assert.ok(l0.relations.length > 0)
  const { contentHash: _ignored, ...draft } = l0
  const asAuthored = withContentHash({
    ...draft,
    relations: draft.relations.map((relation) => ({ ...relation, origin: 'authored' as const })),
  })
  const asBody = withContentHash({
    ...draft,
    relations: draft.relations.map((relation) => ({ ...relation, origin: 'body' as const })),
  })
  assert.equal(asAuthored.contentHash, asBody.contentHash)
  // 反向校验：指纹确实覆盖关系内容，避免上面是「关系压根没进指纹」的假通过。
  assert.notEqual(asBody.contentHash, withContentHash({ ...draft, relations: [] }).contentHash)
})

test('core 概念不足 5：不进关系阶段，声明 relations_optional 不算失败', async () => {
  const model = fakeModel()
  const result = await runChapterL1(input({ coreCount: 2 }), { extract: model.port })
  assert.equal(result.calls, 1)
  assert.deepEqual(
    model.seen.map((request) => request.stage),
    ['keyPoints'],
  )
  assert.equal(result.record.status, 'complete')
  assert.deepEqual(result.record.coverage.missing, ['relations_optional'])
})

test('预筛章不进模型：只留 L0 记录，调用数为 0', async () => {
  const prescreened: CompileChapter = {
    id: 'ch9',
    index: 9,
    title: '术语表',
    text: '# 术语表\n\n## 术语表\n\n- **检索增强**：把外部知识塞进上下文。\n',
  }
  const model = fakeModel()
  const result = await runChapterL1(
    { ...input({ chapter: prescreened }), chapter: prescreened },
    { extract: model.port },
  )
  assert.equal(result.skipped, true)
  assert.equal(result.calls, 0)
  assert.equal(model.seen.length, 0)
  const l0 = buildL0Record({ bookId: 'book', chapter: prescreened })
  assert.equal(result.record.contentHash, l0.contentHash)
  assert.equal(result.record.status, 'skipped')
})

test('关键点阶段失败：保留 L0 内容、记录 partial 与失败原因', async () => {
  const model = fakeModel({ throwOn: 'keyPoints' })
  const result = await runChapterL1(input(), { extract: model.port })
  assert.equal(result.calls, 1)
  assert.equal(result.record.status, 'partial')
  assert.match(result.error ?? '', /^key_points:gateway timeout/)
  assert.equal(result.record.thesis, null)
  assert.equal(result.keyPoints, null)
})

test('关系阶段失败：论点与关键点保留，记录 partial 并声明 relations 缺失', async () => {
  const model = fakeModel({ throwOn: 'relations' })
  const result = await runChapterL1(input(), { extract: model.port })
  assert.equal(result.calls, 2)
  assert.equal(result.record.status, 'partial')
  assert.match(result.error ?? '', /relations:gateway timeout/)
  assert.equal(result.record.keyPoints.length, 3)
  assert.ok(result.record.coverage.missing.includes('relations'))
})

test('模型关键点不足 3 条时不覆盖 L0 作者要点，状态降为 partial', async () => {
  const model = fakeModel({
    keyPoints: {
      thesis: '压缩前移到编译期是本章主线',
      keyPoints: [keyPointReply.keyPoints[0]],
    },
  })
  const result = await runChapterL1(input(), { extract: model.port })
  assert.equal(result.record.status, 'partial')
  assert.equal(result.record.thesis, '压缩前移到编译期是本章主线')
  assert.ok(result.record.keyPoints.every((item) => item.origin === 'authored'))
  assert.ok(result.record.coverage.missing.includes('key_points'))
})

test('思考档进 prompt_version：换档即换缓存键', async () => {
  const result = await runChapterL1(
    input({ budgets: { keyPoints: 'off', relations: 'short', verify: 'off' } }),
    { extract: fakeModel().port },
  )
  assert.equal(result.record.promptVersion, 'kp1/sr1/vr1+kp:off,rel:short,ver:off')
})

test('复核拒绝的边被丢弃并留下理由，关系覆盖降为缺失', async () => {
  const model = fakeModel({
    verify: { verdicts: [{ id: 'v1', ok: false, reason: '原文未同时提到两端' }] },
  })
  const result = await runChapterL1(input(), { extract: model.port })
  assert.equal(result.calls, 3)
  assert.equal(result.record.relations.length, 0)
  assert.deepEqual(
    result.relations?.dropped.filter((item) => item.reason === 'verify_rejected'),
    [{ reason: 'verify_rejected', detail: '原文未同时提到两端' }],
  )
  assert.ok(result.record.coverage.missing.includes('relations'))
})

test('复核阶段失败不判死：关系保留、状态不变、错误单列', async () => {
  const model = fakeModel({ throwOn: 'verify' })
  const result = await runChapterL1(input(), { extract: model.port })
  assert.equal(result.calls, 3)
  assert.equal(result.record.status, 'complete')
  assert.equal(result.error, undefined)
  assert.match(result.verifyError ?? '', /gateway timeout/)
  assert.equal(result.record.relations.length, 1)
})

test('高置信边按确定性抽样：同一输入重复跑抽到同一批边', async () => {
  const confident = {
    relations: [
      { srcLocalId: 'c1', dstLocalId: 'c2', type: '应用', span: 'r1', weight: 1, confidence: 0.98 },
      { srcLocalId: 'c1', dstLocalId: 'c3', type: '协作', span: 'r1', weight: 1, confidence: 0.97 },
      { srcLocalId: 'c2', dstLocalId: 'c4', type: '前置', span: 'r1', weight: 1, confidence: 0.96 },
    ],
  }
  const firstRun = await runChapterL1(input(), {
    extract: fakeModel({ relations: confident }).port,
  })
  const secondRun = await runChapterL1(input(), {
    extract: fakeModel({ relations: confident }).port,
  })
  const verifyCalls = (run: typeof firstRun) => run.verify?.verdicts.map((item) => item.id) ?? []
  assert.deepEqual(verifyCalls(firstRun), verifyCalls(secondRun))
  assert.equal(firstRun.record.contentHash, secondRun.record.contentHash)
})

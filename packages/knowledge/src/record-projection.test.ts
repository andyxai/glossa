import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chapterPageFromRecord } from './record-projection.ts'
import { recordEntityIds } from './record-concepts.ts'
import { checkMachineViewConsistency } from './wiki.ts'
import type { ChapterRecordDraft } from './record.ts'

const record = (patch: Partial<ChapterRecordDraft> = {}): ChapterRecordDraft => ({
  id: 'rec:book:ch3',
  bookId: 'book',
  chapterId: 'ch3',
  recordVersion: 1,
  schemaVersion: 1,
  status: 'complete',
  sourceHash: 'fnv1a:00000000:10',
  extractVersion: 'l1',
  promptVersion: 'kp1/sr1/vr1+kp:default,rel:off,ver:off',
  model: null,
  thesis: '长尾知识移出参数、改由外部索引按需召回',
  thesisCfi: 'epubcfi(/6/3!/4/2)',
  structure: [{ level: 2, title: '为什么需要检索增强', offset: 10 }],
  keyPoints: [
    {
      id: 'kp:ch3:1',
      text: '检索增强把长尾知识从参数中移出',
      kind: '机制',
      origin: 'body',
      section: '为什么需要检索增强',
      cfi: 'epubcfi(/6/3!/4/2)',
    },
    {
      id: 'kp:ch3:2',
      text: '压缩前移到编译期完成',
      kind: '步骤',
      origin: 'body',
      section: '压缩与裁剪',
      cfi: 'epubcfi(/6/3!/4/8)',
    },
  ],
  concepts: [
    {
      name: '检索增强',
      role: 'core',
      weight: 1,
      entityId: 'concept:检索增强',
      source: 'chapter_title',
      firstCfi: 'epubcfi(/6/3!/4/2)',
    },
    {
      name: '外部索引',
      role: 'support',
      weight: 0.6,
      entityId: 'concept:外部索引',
      source: 'body',
    },
  ],
  related: [],
  coverage: {
    sections: 2,
    coveredSections: 2,
    keyPoints: 2,
    concepts: 2,
    relations: 1,
    missing: [],
  },
  contentHash: 'fnv1a:11111111:10',
  relations: [
    {
      srcLocalId: 'ch3:c1',
      dstLocalId: 'ch3:c2',
      type: '应用',
      weight: 1,
      provenanceCfis: ['epubcfi(/6/3!/4/2)'],
      confidence: 0.9,
    },
  ],
  ...patch,
})

const identity = { title: '检索增强与上下文工程', index: 2 }

test('页面五节与记录字段一一对应', () => {
  const page = chapterPageFromRecord(record(), identity)!
  assert.ok(page)
  assert.match(page.body, /^# 第 3 章 检索增强与上下文工程/m)
  assert.match(page.body, /## 摘要\n\n长尾知识移出参数/)
  assert.match(page.body, /## 结构\n\n- 检索增强把长尾知识从参数中移出：机制·为什么需要检索增强/)
  assert.match(page.body, /## 关键概念\n\n- \[检索增强\]/)
  assert.match(page.body, /- \[外部索引\][^\n]*支撑概念/)
  assert.match(page.body, /## 概念关系\n\n- \[ch3:c1\][^\n]*（应用）/)
  assert.match(page.body, /## 原文出处/)
  assert.match(page.body, /epubcfi\(\/6\/3!\/4\/8\)/)
})

test('端点与概念名可按实体解析；未提供解析时保留原 id', () => {
  const page = chapterPageFromRecord(record(), identity, {
    conceptName: (entityId) => (entityId === 'concept:检索增强' ? '检索增强（归并名）' : ''),
    resolveEndpoint: (localId) =>
      localId === 'ch3:c1'
        ? { id: 'concept:检索增强', name: '检索增强（归并名）' }
        : { id: 'concept:外部索引', name: '外部索引' },
    sourceLine: (cfi) => `- ${cfi}（稳定页 12）`,
  })!
  assert.match(page.input.concepts![0]!.name, /归并名/)
  assert.deepEqual(page.input.relations![0], {
    src: 'concept:检索增强',
    dst: 'concept:外部索引',
    srcName: '检索增强（归并名）',
    dstName: '外部索引',
    type: '应用',
  })
  assert.ok(page.input.sourceLines!.every((line) => line.endsWith('（稳定页 12）')))

  const bare = chapterPageFromRecord(record(), identity)!
  assert.equal(bare.input.relations![0]!.src, 'ch3:c1')
})

test('无论点且无关键点（L0 空记录）时不投影，调用方回退既有页面', () => {
  const empty = chapterPageFromRecord(
    record({ thesis: null, thesisCfi: null, keyPoints: [], concepts: [], relations: [] }),
    identity,
  )
  assert.equal(empty, null)
})

test('机器视图与页面一致：页面概念集合等于记录实体集合', () => {
  const page = chapterPageFromRecord(record(), identity)!
  const machineIds = recordEntityIds([
    { chapter: { id: 'ch3', index: 2, title: identity.title }, record: record() },
  ])
  const check = checkMachineViewConsistency(
    page.input.concepts!.map((concept) => concept.id),
    machineIds,
  )
  assert.equal(check.ok, true)
  assert.equal(check.pageCount, 2)
  assert.equal(check.machineCount, 2)
})

test('同一记录重复投影得到同一正文（确定性）', () => {
  const firstRun = chapterPageFromRecord(record(), identity)!
  const secondRun = chapterPageFromRecord(record(), identity)!
  assert.equal(firstRun.body, secondRun.body)
})

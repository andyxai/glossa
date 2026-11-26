import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ChapterRecordDraft, RecordConceptLink } from './record.ts'
import { conceptPagesFromRecords, recordEntityIds } from './record-concepts.ts'

const concept = (
  entityId: string,
  name: string,
  role: RecordConceptLink['role'],
  extra: Partial<RecordConceptLink> = {},
): RecordConceptLink => ({
  entityId,
  name,
  role,
  weight: 0.5,
  source: 'body',
  ...extra,
})

const record = (overrides: Partial<ChapterRecordDraft> = {}): ChapterRecordDraft => ({
  id: 'c1@1',
  bookId: 'b1',
  chapterId: 'c1',
  recordVersion: 1,
  schemaVersion: 1,
  status: 'complete',
  sourceHash: 'h1',
  extractVersion: 'l0.2',
  promptVersion: 'kp1/sr1/vr1',
  model: null,
  thesis: '论点',
  thesisCfi: null,
  structure: [],
  keyPoints: [],
  concepts: [],
  related: [],
  coverage: {
    sections: 1,
    coveredSections: 1,
    keyPoints: 1,
    concepts: 1,
    relations: 0,
    missing: [],
  },
  contentHash: 'x',
  relations: [],
  ...overrides,
})

test('非核心概念出模板页：位置多章合并、关系归到端点', () => {
  const sources = [
    {
      chapter: { id: 'ch1', index: 0, title: '第一章' },
      record: record({
        chapterId: 'ch1',
        concepts: [concept('e-support', '外部索引', 'support', { firstCfi: 'cfi-a' })],
        relations: [
          {
            srcLocalId: 'ch1:c1',
            dstLocalId: 'ch1:c2',
            type: '应用',
            weight: 0.8,
            provenanceCfis: ['cfi-a'],
          },
        ],
      }),
      resolveEndpoint: (localId: string) =>
        localId === 'ch1:c1'
          ? { id: 'e-support', name: '外部索引' }
          : localId === 'ch1:c2'
            ? { id: 'e-core', name: '检索增强' }
            : null,
    },
    {
      chapter: { id: 'ch2', index: 1, title: '第二章' },
      record: record({
        chapterId: 'ch2',
        concepts: [
          concept('e-support', '外部索引', 'mention', { firstCfi: 'cfi-b' }),
          concept('e-core', '检索增强', 'core', { firstCfi: 'cfi-c' }),
        ],
      }),
    },
  ]
  const pages = conceptPagesFromRecords(sources)
  assert.deepEqual(
    pages.map((page) => page.entityId),
    ['e-support'],
  )
  const page = pages[0]!
  assert.equal(page.tier, 'template')
  assert.equal(page.role, 'support')
  assert.deepEqual(
    page.input.locations?.map((location) => location.chapterId),
    ['ch1', 'ch2'],
  )
  assert.deepEqual(page.input.sourceCfis, ['cfi-a', 'cfi-b'])
  assert.ok(page.body.includes('# 外部索引'))
  assert.ok(page.body.includes('## 在本书中的位置'))
  assert.ok(page.body.includes('第 1 章 '))
  assert.ok(page.body.includes('第 2 章 '))
  assert.ok(page.body.includes('检索增强'))
  assert.ok(page.body.includes('（应用）'))
  // 模板不编造书外定义：本书定义节存在但为空。
  const definition = page.body.split('## 本书定义')[1]!.split('## ')[0]!.trim()
  assert.equal(definition, '')
})

test('core 概念默认跳过；includeCore 时标 model 档', () => {
  const sources = [
    {
      chapter: { id: 'ch1', index: 0, title: '第一章' },
      record: record({ concepts: [concept('e-core', '检索增强', 'core')] }),
    },
  ]
  assert.deepEqual(conceptPagesFromRecords(sources), [])
  const withCore = conceptPagesFromRecords(sources, { includeCore: true })
  assert.equal(withCore.length, 1)
  assert.equal(withCore[0]!.tier, 'model')
})

test('同章重复概念只留一条位置', () => {
  const sources = [
    {
      chapter: { id: 'ch1', index: 0, title: '第一章' },
      record: record({
        concepts: [
          concept('e1', '术语', 'mention', { weight: 0.2, firstCfi: 'cfi-1' }),
          concept('e1', '术语', 'mention', { weight: 0.7, firstCfi: 'cfi-2' }),
        ],
      }),
    },
  ]
  const pages = conceptPagesFromRecords(sources)
  assert.equal(pages.length, 1)
  assert.equal(pages[0]!.input.locations?.length, 1)
  assert.deepEqual(pages[0]!.input.sourceCfis, ['cfi-1', 'cfi-2'])
})

test('确定性：同一输入两次产出相同正文；未解析端点回退 localId', () => {
  const build = () => [
    {
      chapter: { id: 'ch1', index: 0, title: '第一章' },
      record: record({
        concepts: [concept('e-support', '外部索引', 'support')],
        relations: [
          {
            srcLocalId: 'ch1:c1',
            dstLocalId: 'ch1:c2',
            type: '应用',
            provenanceCfis: ['cfi-a'],
          },
        ],
      }),
      resolveEndpoint: (localId: string) =>
        localId === 'ch1:c1' ? { id: 'e-support', name: '外部索引' } : null,
    },
  ]
  const first = conceptPagesFromRecords(build())
  const second = conceptPagesFromRecords(build())
  assert.equal(first[0]!.body, second[0]!.body)
  assert.ok(first[0]!.body.includes('ch1:c2'))
})

test('recordEntityIds 汇总记录内实体', () => {
  const ids = recordEntityIds([
    {
      chapter: { id: 'ch1', index: 0, title: '第一章' },
      record: record({
        concepts: [concept('e-b', '乙', 'core'), concept('e-a', '甲', 'support')],
      }),
    },
  ])
  assert.deepEqual(ids, ['e-a', 'e-b'])
})

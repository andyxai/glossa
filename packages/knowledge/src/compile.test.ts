import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  COMPILE_STAGES,
  advanceStage,
  cancelJob,
  canStart,
  createJob,
  failJob,
  pauseJob,
  progressOf,
  resumeJob,
  startJob,
} from './compile-job.ts'
import {
  anchorsHash,
  assembleWikiPage,
  mergeUserEdits,
  nextVersion,
  parseFrontMatter,
  wikiPath,
} from './wiki.ts'
import { markStale, planIncremental } from './incremental.ts'
import { estimateCost, estimateFromChapters } from './estimate.ts'

const job = () => createJob({ id: 'j1', bookId: 'b1', depth: 'standard', updatedAt: 1 })

const runToEnd = () => {
  let current = startJob(job(), [], 2)
  for (let i = 0; i < COMPILE_STAGES.length; i += 1) {
    current = advanceStage(current, 3 + i)
  }
  return current
}

test('compile job 顺序推进并落检查点', () => {
  const started = startJob(job(), [], 2)
  assert.equal(started.state, 'running')
  assert.equal(started.stage, 'extract')

  let current = started
  current = advanceStage(current, 3)
  assert.deepEqual(current.completedStages, ['extract'])
  assert.equal(current.stage, 'chunk')

  const done = runToEnd()
  assert.equal(done.state, 'done')
  assert.equal(done.stage, null)
  assert.equal(done.completedStages.length, COMPILE_STAGES.length)
  assert.equal(progressOf(done), 1)
})

test('同一本书只允许一个运行中任务', () => {
  const running = startJob(job(), [], 2)
  const other = createJob({ id: 'j2', bookId: 'b1', depth: 'quick', updatedAt: 3 })
  const another = createJob({ id: 'j3', bookId: 'b2', depth: 'quick', updatedAt: 3 })

  assert.equal(canStart(other, [running, other]), false)
  assert.throws(() => startJob(other, [running, other], 4), /已有编译任务/)
  assert.equal(canStart(another, [running, another]), true)
})

test('暂停后从检查点恢复，取消与失败保留阶段', () => {
  const running = advanceStage(startJob(job(), [], 2), 3)
  const paused = pauseJob(running, 4)
  assert.equal(paused.state, 'paused')
  assert.equal(paused.stage, 'chunk')

  const resumed = resumeJob(paused, [], 5)
  assert.equal(resumed.state, 'running')
  assert.equal(resumed.stage, 'chunk')
  assert.deepEqual(resumed.completedStages, ['extract'])

  const failed = failJob(resumed, '网关超时', 6)
  assert.equal(failed.state, 'failed')
  assert.equal(failed.error, '网关超时')

  const cancelled = cancelJob(paused, 7)
  assert.equal(cancelled.state, 'cancelled')
  assert.equal(cancelled.stage, 'chunk')
})

test('wikiPath 拦截分隔符与路径穿越', () => {
  assert.equal(wikiPath('index', 'anything'), 'index.md')
  assert.equal(wikiPath('concept', '实体 A'), 'concepts/实体-A.md')
  assert.equal(wikiPath('chapter', '../../etc/passwd'), 'chapters/etc-passwd.md')
  assert.equal(wikiPath('entity', 'a\\b:c*d'), 'entities/a-b-c-d.md')
  assert.equal(wikiPath('relation', '...'), 'relations/page.md')
  assert.equal(wikiPath('concept', 'x'.repeat(100)).length, 'concepts/'.length + 64 + 3)
})

test('anchorsHash 稳定且对顺序与重复不敏感', () => {
  const a = anchorsHash(['cfi2', 'cfi1', 'cfi2'])
  const b = anchorsHash([' cfi1 ', 'cfi2'])
  assert.equal(a, b)
  assert.notEqual(a, anchorsHash(['cfi1']))
  assert.equal(anchorsHash([' ', '']), anchorsHash([]))
})

test('front matter 往返保留标题转义与正文', () => {
  const page = assembleWikiPage(
    {
      title: '含 "引号" 与\n换行',
      kind: 'concept',
      sourceCfis: ['epubcfi(/6/2!/4/2)', 'epubcfi(/6/4!/4/2)'],
      version: 3,
      anchorsHash: 'abc123',
      compiledAt: 1700000000000,
      stale: false,
    },
    '\n# 正文\n\n内容',
  )
  const parsed = parseFrontMatter(page)
  assert.equal(parsed.meta.title, '含 \\"引号\\" 与 换行')
  assert.equal(parsed.meta.kind, 'concept')
  assert.equal(parsed.meta.version, 3)
  assert.equal(parsed.meta.anchorsHash, 'abc123')
  assert.equal(parsed.meta.compiledAt, 1700000000000)
  assert.equal(parsed.meta.stale, false)
  assert.deepEqual(parsed.meta.sourceCfis, ['epubcfi(/6/2!/4/2)', 'epubcfi(/6/4!/4/2)'])
  assert.equal(parsed.body, '# 正文\n\n内容')
})

test('front matter 写出 compiled_at 与 stale', () => {
  const page = assembleWikiPage(
    {
      title: '概念',
      kind: 'concept',
      sourceCfis: ['cfi1'],
      version: 2,
      anchorsHash: 'h',
      compiledAt: 123,
      stale: true,
    },
    '正文',
  )
  assert.match(page, /compiled_at: 123/)
  assert.match(page, /stale: true/)
  const parsed = parseFrontMatter(page)
  assert.equal(parsed.meta.compiledAt, 123)
  assert.equal(parsed.meta.stale, true)
})

test('parseFrontMatter 无 front matter 时原样返回', () => {
  assert.deepEqual(parseFrontMatter('# 标题').body, '# 标题')
  assert.equal(parseFrontMatter('---\ntitle: "x"\n').body, '---\ntitle: "x"\n')
})

test('nextVersion 只在内容或锚点变化时递增', () => {
  assert.equal(nextVersion({ content: 'a', anchorsHash: 'h' }), 1)
  const previous = { version: 2, content: 'a', anchorsHash: 'h' }
  assert.equal(nextVersion({ previous, content: 'a', anchorsHash: 'h' }), 2)
  assert.equal(nextVersion({ previous, content: 'b', anchorsHash: 'h' }), 3)
  assert.equal(nextVersion({ previous, content: 'a', anchorsHash: 'h2' }), 3)
})

test('mergeUserEdits 仅在用户更晚编辑时保留用户版本', () => {
  assert.deepEqual(mergeUserEdits({ generated: 'g' }), {
    content: 'g',
    preserved: false,
  })
  assert.deepEqual(
    mergeUserEdits({ generated: 'g', userContent: 'u', userEditedAt: 10, lastCompiledAt: 5 }),
    { content: 'u', preserved: true },
  )
  assert.deepEqual(
    mergeUserEdits({ generated: 'g', userContent: 'u', userEditedAt: 5, lastCompiledAt: 5 }),
    { content: 'g', preserved: false },
  )
})

const pages = [
  { path: 'concepts/a.md', sourceCfis: ['cfi-a'] },
  { path: 'concepts/b.md', sourceCfis: ['cfi-b'] },
]

test('增量计划分四档', () => {
  assert.equal(planIncremental({ changedCfis: [], textChanged: false }, pages).mode, 'none')

  const hit = planIncremental({ changedCfis: ['cfi-a', 'cfi-a'], textChanged: false }, pages)
  assert.equal(hit.mode, 'incremental')
  assert.deepEqual(hit.affectedPages, ['concepts/a.md'])
  assert.equal(hit.rebuildIndex, false)

  const indexOnly = planIncremental({ changedCfis: ['cfi-x'], textChanged: true }, pages)
  assert.equal(indexOnly.mode, 'index_only')
  assert.equal(indexOnly.rebuildIndex, true)

  const full = planIncremental(
    { changedCfis: [], textChanged: true, structureChanged: true },
    pages,
  )
  assert.equal(full.mode, 'full')
  assert.deepEqual(
    full.affectedPages,
    pages.map((page) => page.path),
  )
})

test('markStale 只标记命中页面', () => {
  const input = pages.map((page) => ({ ...page, stale: false }))
  const plan = planIncremental({ changedCfis: ['cfi-b'], textChanged: true }, pages)
  const marked = markStale(input, plan)
  assert.equal(marked[0].stale, false)
  assert.equal(marked[1].stale, true)
  assert.equal(marked[1].sourceCfis[0], 'cfi-b')
})

test('预检估算给出区间且深度递增', () => {
  const quick = estimateCost({ chapters: 10, chars: 50000, depth: 'quick' })
  const standard = estimateCost({ chapters: 10, chars: 50000, depth: 'standard' })
  const deep = estimateCost({ chapters: 10, chars: 50000, depth: 'deep' })

  for (const estimate of [quick, standard, deep]) {
    assert.ok(estimate.minCny > 0)
    assert.ok(estimate.minCny < estimate.maxCny)
    assert.equal(estimate.chapters, 10)
    assert.equal(estimate.chars, 50000)
    assert.ok(estimate.etaSeconds > 0)
  }
  assert.ok(quick.maxCny < standard.maxCny)
  assert.ok(standard.maxCny < deep.maxCny)
  assert.ok(quick.etaSeconds < standard.etaSeconds)
  assert.ok(standard.etaSeconds < deep.etaSeconds)
})

test('空输入估算为 0 且章节字数累加', () => {
  const empty = estimateCost({ chapters: 0, chars: 0, depth: 'quick' })
  assert.equal(empty.minCny, 0)
  assert.equal(empty.maxCny, 0)
  assert.equal(empty.etaSeconds, 0)

  const fromChapters = estimateFromChapters([1000, 2000, 3000], 'standard')
  assert.equal(fromChapters.chapters, 3)
  assert.equal(fromChapters.chars, 6000)
})

test('本地模型时长单独分档且不计费', () => {
  // 实测锚点：qwen3.8:27b 编 1762 字单章 656 秒，云端系数会报成 15 秒。
  const cloud = estimateFromChapters([1762], 'standard')
  const local = estimateFromChapters([1762], 'standard', true)
  assert.ok(cloud.etaSeconds < 60)
  assert.ok(local.etaSeconds > 600 && local.etaSeconds < 720)
  assert.equal(local.minCny, 0)
  assert.equal(local.maxCny, 0)

  const quick = estimateCost({ chapters: 1, chars: 1762, depth: 'quick', local: true })
  const deep = estimateCost({ chapters: 1, chars: 1762, depth: 'deep', local: true })
  assert.ok(quick.etaSeconds < local.etaSeconds)
  assert.ok(local.etaSeconds < deep.etaSeconds)
})

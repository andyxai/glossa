import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../mock.js', import.meta.url), 'utf8')
const mock = () => {
  const window = {}
  vm.runInNewContext(source, {
    window, atob, btoa, TextEncoder, TextDecoder, URL, Blob, Uint8Array,
    localStorage: { getItem: () => null, setItem: () => {} },
  })
  // IPC 只传 JSON 值；去除 VM 引用，确保测试不会意外修改 mock 内存。
  return async (command, args) => {
    const result = await window.__TAURI_INTERNALS__.invoke(command, args)
    return result == null ? result : JSON.parse(JSON.stringify(result))
  }
}

test('mock 的记忆删除会失效摘要，删除记录不再进入活跃列表', async () => {
  const invoke = mock()
  await invoke('assistant_episode_upsert', { episode: { sessionId: 's', summary: 'old' } })
  await invoke('assistant_memory_upsert', { memory: { id: 'm', scope: 'book', bookId: 'epub-1', kind: 'fact', content: 'fact', sourceSessionId: 's', createdAt: 1 } })
  assert.equal((await invoke('assistant_memories_list', { scope: 'book', bookId: 'epub-1' })).length, 1)
  assert.equal((await invoke('assistant_memories_list', { scope: 'book', bookId: 'txt-1' })).length, 0)
  assert.equal(await invoke('assistant_memories_touch', { ids: ['m'], now: 10 }), 1)
  assert.equal(await invoke('assistant_memories_archive', { before: 5, maxUse: 1 }), 0)
  await invoke('assistant_memory_delete', { id: 'm' })
  assert.equal(await invoke('assistant_episode_get', { sessionId: 's' }), null)
  assert.deepEqual(await invoke('assistant_memories_list', { scope: 'book', bookId: 'epub-1' }), [])
  assert.equal((await invoke('assistant_memories_list_deleted', { scope: 'book', bookId: 'epub-1' })).length, 1)
})

test('mock 补算队列有到期条件、三次重试上限与显式重入队', async () => {
  const invoke = mock()
  const job = { sessionId: 's', scope: 'library', bookId: null, dueAt: 10 }
  await invoke('assistant_consolidation_enqueue', job)
  assert.deepEqual(await invoke('assistant_consolidation_due', { now: 9 }), [])
  assert.equal((await invoke('assistant_consolidation_due', { now: 10 })).length, 1)
  for (let i = 0; i < 3; i++) await invoke('assistant_consolidation_retry', { sessionId: 's', error: 'offline', retryAt: 20 })
  assert.deepEqual(await invoke('assistant_consolidation_due', { now: 30 }), [])
  assert.deepEqual(await invoke('assistant_consolidation_stats'), { pending: 0, failed: 1, lastError: 'offline' })
  await invoke('assistant_consolidation_enqueue', job)
  assert.equal((await invoke('assistant_consolidation_due', { now: 30 })).length, 1)
  await invoke('assistant_consolidation_finish', { sessionId: 's' })
  assert.deepEqual(await invoke('assistant_consolidation_stats'), { pending: 0, failed: 0, lastError: null })
})

test('mock 项目快照拒绝扩范围，项目修改后保留旧书单但拒绝提交', async () => {
  const invoke = mock()
  const project = await invoke('learning_project_create', { input: { title: 'p', books: [{ bookId: 'epub-1' }] } })
  await assert.rejects(invoke('project_scope_create', { projectId: project.id, bookIds: ['txt-1'] }), /SCOPE_DENIED/)
  const snapshot = await invoke('project_scope_create', { projectId: project.id })
  assert.equal(snapshot.books[0].bookId, 'epub-1')
  await invoke('learning_project_books_set', { input: { projectId: project.id, books: [{ bookId: 'txt-1' }] } })
  const old = await invoke('project_scope_get', { snapshotId: snapshot.snapshotId })
  assert.equal(old.books[0].bookId, 'epub-1')
  assert.equal(old.stale, true)
  await assert.rejects(invoke('project_scope_assert_current', { snapshotId: snapshot.snapshotId }), /SCOPE_CHANGED/)
  await invoke('learning_project_delete', { projectId: project.id })
  await assert.rejects(invoke('project_scope_assert_current', { snapshotId: snapshot.snapshotId }), /PROJECT_NOT_FOUND/)
})

test('mock 章节记录按书隔离，切分回读只返回真实存在的来源', async () => {
  const invoke = mock()
  assert.equal(await invoke('get_chapter_record', { chapterId: 'c' }), null)
  await invoke('upsert_chapter_record', { record: { id: 'r', bookId: 'epub-1', chapterId: 'c', status: 'complete' } })
  assert.deepEqual(await invoke('list_chapter_records', { bookId: 'txt-1' }), [])
  assert.equal(await invoke('mark_chapter_record_stale', { chapterId: 'c' }), 1)
  assert.equal((await invoke('get_chapter_record', { chapterId: 'c' })).status, 'stale')
  assert.equal(await invoke('mark_chapter_record_stale', { chapterId: 'missing' }), 0)
  const hits = await invoke('search_chunks_fts', { bookId: 'epub-1', query: '', limit: 1 })
  const records = await invoke('chunks_by_ids', { chunkIds: [hits[0].chunkId, 'fake'] })
  assert.equal(records.length, 1)
  assert.equal(records[0].bookId, 'epub-1')
  assert.equal(records[0].text, hits[0].snippet)
})

test('mock 产物发布幂等，人工编辑有 revision 冲突与祖先审计', async () => {
  const invoke = mock()
  const proposal = await invoke('artifact_proposal_propose', { input: {
    pluginId: 'p', pluginVersion: '1', kind: 'note', title: 't',
    owner: { kind: 'book', id: 'epub-1' }, content: {},
    contentSchema: { id: 'note', version: 1 }, fallbackMediaType: 'text/markdown', fallback: 'first',
  } })
  const commit = { pluginId: 'p', id: proposal.id, expectedRevision: proposal.revision, inputHash: proposal.inputHash }
  const saved = await invoke('artifact_proposal_commit', commit)
  await invoke('artifact_proposal_commit', commit)
  assert.equal((await invoke('artifact_list', {})).length, 1)
  await assert.rejects(invoke('artifact_revise', { id: saved.artifactId, expectedRevision: 'wrong', fallback: 'next' }), /版本/)
  const next = await invoke('artifact_revise', { id: saved.artifactId, expectedRevision: '1', fallback: 'next' })
  assert.equal(next.revision, '2')
  assert.equal(next.provenance.editedFrom, saved.artifactId)
  assert.equal((await invoke('artifact_list', {})).length, 1)
  const events = await invoke('artifact_events', { artifactId: next.id })
  assert.deepEqual(events.map((event) => event.event), ['revised', 'committed'])
  await assert.rejects(invoke('artifact_revise', { id: saved.artifactId, expectedRevision: '1', fallback: 'late' }), /归档/)
})

test('mock 对未知命令仍明确报错', async () => {
  await assert.rejects(mock()('nonexistent'), /mock 未实现命令/)
})

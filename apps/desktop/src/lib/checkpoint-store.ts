/**
 * 组合根：选出当前壳可用的检查点存储。
 *
 * 桌面壳走 SQLite（进程重启后仍在）；浏览器预览与移动端暂用内存实现，
 * 移动端换持久化时只替换这里，图与 saver 不动。
 */
import {
  createMemoryCheckpointStore,
  type CheckpointStore,
  type StoredCheckpoint,
  type StoredCheckpointWrite,
} from '@glossa/assistant/graph'
import { isDesktop } from './api'
import {
  checkpointDeleteThread,
  checkpointGet,
  checkpointLatest,
  checkpointList,
  checkpointListWrites,
  checkpointPut,
  checkpointPutWrite,
} from './checkpoints.ts'

const createTauriStore = (): CheckpointStore => ({
  put: (row: StoredCheckpoint) => checkpointPut(row),
  get: (threadId, checkpointNs, checkpointId) =>
    checkpointGet(threadId, checkpointNs, checkpointId),
  latest: (threadId, checkpointNs) => checkpointLatest(threadId, checkpointNs),
  list: (threadId, checkpointNs, before, limit) =>
    checkpointList(threadId, checkpointNs, before, limit),
  putWrite: (row: StoredCheckpointWrite) => checkpointPutWrite(row),
  listWrites: (threadId, checkpointNs, checkpointId) =>
    checkpointListWrites(threadId, checkpointNs, checkpointId),
  deleteThread: (threadId) => checkpointDeleteThread(threadId),
})

export const createCheckpointStore = (): CheckpointStore =>
  isDesktop() ? createTauriStore() : createMemoryCheckpointStore()

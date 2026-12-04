/**
 * 检查点存储端口。
 *
 * assistant 包不直接依赖 Tauri：桌面用 SQLite 实现，测试用内存实现，
 * 移动端可以换成 IndexedDB 或只读内存实现而不改图定义。
 */

export interface StoredCheckpoint {
  threadId: string
  checkpointNs: string
  checkpointId: string
  parentId: string | null
  step: number
  stateType: string
  state: string
  metadataType: string
  metadata: string
  schemaVersion: number
  createdAt: number
  bytes: number
}

export interface StoredCheckpointWrite {
  threadId: string
  checkpointNs: string
  checkpointId: string
  taskId: string
  taskPath: string
  idx: number
  channel: string
  valueType: string
  value: string
}

export interface CheckpointStore {
  put(row: StoredCheckpoint): Promise<void>
  get(
    threadId: string,
    checkpointNs: string,
    checkpointId: string,
  ): Promise<StoredCheckpoint | null>
  latest(threadId: string, checkpointNs: string): Promise<StoredCheckpoint | null>
  /** checkpointId 字典序倒序，`before` 为排他上界。 */
  list(
    threadId: string,
    checkpointNs: string,
    before: string | null,
    limit: number,
  ): Promise<StoredCheckpoint[]>
  putWrite(row: StoredCheckpointWrite): Promise<void>
  listWrites(
    threadId: string,
    checkpointNs: string,
    checkpointId: string,
  ): Promise<StoredCheckpointWrite[]>
  deleteThread(threadId: string): Promise<void>
}

/**
 * 内存实现：测试与移动端降级用。
 *
 * 语义与 SQLite 实现对齐：同一 checkpoint 覆盖，同一 (task, idx) 只留首份。
 */
export function createMemoryCheckpointStore(): CheckpointStore {
  const checkpoints = new Map<string, Map<string, StoredCheckpoint>>()
  const writes = new Map<string, StoredCheckpointWrite>()
  const threadKey = (threadId: string, ns: string) => `${threadId}\u0000${ns}`
  const writeKey = (row: StoredCheckpointWrite) =>
    `${row.threadId}\u0000${row.checkpointNs}\u0000${row.checkpointId}\u0000${row.taskId}\u0000${row.idx}`

  return {
    async put(row) {
      const key = threadKey(row.threadId, row.checkpointNs)
      let bucket = checkpoints.get(key)
      if (!bucket) {
        bucket = new Map()
        checkpoints.set(key, bucket)
      }
      bucket.set(row.checkpointId, { ...row })
    },
    async get(threadId, checkpointNs, checkpointId) {
      return checkpoints.get(threadKey(threadId, checkpointNs))?.get(checkpointId) ?? null
    },
    async latest(threadId, checkpointNs) {
      const bucket = checkpoints.get(threadKey(threadId, checkpointNs))
      if (!bucket) return null
      let best: StoredCheckpoint | null = null
      for (const row of bucket.values()) {
        if (!best || row.checkpointId > best.checkpointId) best = row
      }
      return best ? { ...best } : null
    },
    async list(threadId, checkpointNs, before, limit) {
      const bucket = checkpoints.get(threadKey(threadId, checkpointNs))
      if (!bucket) return []
      return [...bucket.values()]
        .filter((row) => before === null || row.checkpointId < before)
        .sort((a, b) => (a.checkpointId < b.checkpointId ? 1 : -1))
        .slice(0, Math.max(0, limit))
        .map((row) => ({ ...row }))
    },
    async putWrite(row) {
      const key = writeKey(row)
      if (!writes.has(key)) writes.set(key, { ...row })
    },
    async listWrites(threadId, checkpointNs, checkpointId) {
      return [...writes.values()]
        .filter(
          (row) =>
            row.threadId === threadId &&
            row.checkpointNs === checkpointNs &&
            row.checkpointId === checkpointId,
        )
        .sort((a, b) => {
          if (a.taskPath !== b.taskPath) return a.taskPath < b.taskPath ? -1 : 1
          if (a.taskId !== b.taskId) return a.taskId < b.taskId ? -1 : 1
          return a.idx - b.idx
        })
        .map((row) => ({ ...row }))
    },
    async deleteThread(threadId) {
      for (const key of [...checkpoints.keys()]) {
        if (key.startsWith(`${threadId}\u0000`)) checkpoints.delete(key)
      }
      for (const [key, row] of [...writes]) {
        if (row.threadId === threadId) writes.delete(key)
      }
    },
  }
}

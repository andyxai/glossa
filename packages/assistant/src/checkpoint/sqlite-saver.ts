import type { RunnableConfig } from '@langchain/core/runnables'
import {
  BaseCheckpointSaver,
  WRITES_IDX_MAP,
  compareWritesSortKeys,
  getCheckpointId,
  writesSortKey,
  type ChannelVersions,
  type Checkpoint,
  type CheckpointListOptions,
  type CheckpointMetadata,
  type CheckpointTuple,
  type PendingWrite,
} from '@langchain/langgraph-checkpoint'
import type { CheckpointStore, StoredCheckpoint, StoredCheckpointWrite } from './store.ts'

/** 单次检查点写入上限，与 Rust 侧 CHECKPOINT_BYTES_LIMIT 保持一致。 */
export const CHECKPOINT_BYTE_LIMIT = 1024 * 1024

/** 检查点 JSON 结构版本；读回时不匹配就按不可恢复处理，不做猜测性迁移。 */
export const CHECKPOINT_SCHEMA_VERSION = 1

const textDecoder = new TextDecoder()

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode(...bytes.subarray(index, index + step))
  }
  return btoa(binary)
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

const encodePayload = (type: string, bytes: Uint8Array): string =>
  type === 'bytes' ? toBase64(bytes) : textDecoder.decode(bytes)

const decodePayload = (type: string, payload: string): string | Uint8Array =>
  type === 'bytes' ? fromBase64(payload) : payload

interface Configurable {
  thread_id?: unknown
  checkpoint_ns?: unknown
  checkpoint_id?: unknown
}

const readConfig = (config: { configurable?: Configurable } | undefined) => {
  const configurable = config?.configurable ?? {}
  const threadId = typeof configurable.thread_id === 'string' ? configurable.thread_id : ''
  const checkpointNs =
    typeof configurable.checkpoint_ns === 'string' ? configurable.checkpoint_ns : ''
  // 与框架一致：checkpoint_id 缺省时回退到 thread_ts。
  const checkpointId = getCheckpointId((config ?? {}) as RunnableConfig)
  return { threadId, checkpointNs, checkpointId }
}

/**
 * 基于项目 SQLite 的 LangGraph 检查点 saver。
 *
 * 只做序列化与行映射：窗口、保留、清理策略在调用方，图定义不感知存储。
 */
export class SqliteCheckpointSaver extends BaseCheckpointSaver {
  private readonly store: CheckpointStore

  constructor(store: CheckpointStore) {
    super()
    this.store = store
  }

  async getTuple(config: { configurable?: Configurable }): Promise<CheckpointTuple | undefined> {
    const { threadId, checkpointNs, checkpointId } = readConfig(config)
    if (!threadId) return undefined
    const row = checkpointId
      ? await this.store.get(threadId, checkpointNs, checkpointId)
      : await this.store.latest(threadId, checkpointNs)
    if (!row) return undefined
    return this.toTuple(row)
  }

  async *list(
    config: { configurable?: Configurable },
    options?: CheckpointListOptions,
  ): AsyncGenerator<CheckpointTuple> {
    const { threadId, checkpointNs } = readConfig(config)
    if (!threadId) return
    const rows = await this.store.list(
      threadId,
      checkpointNs,
      options?.before?.configurable?.checkpoint_id ?? null,
      options?.limit ?? 20,
    )
    for (const row of rows) {
      const tuple = await this.toTuple(row)
      if (options?.filter && !matchesFilter(tuple.metadata, options.filter)) continue
      yield tuple
    }
  }

  async put(
    config: { configurable?: Configurable },
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
    _newVersions: ChannelVersions,
  ): Promise<{ configurable: Record<string, unknown> }> {
    const { threadId, checkpointNs, checkpointId } = readConfig(config)
    if (!threadId) {
      throw new Error('写入检查点缺少 thread_id')
    }
    const [stateType, stateBytes] = await this.serde.dumpsTyped(checkpoint)
    const [metadataType, metadataBytes] = await this.serde.dumpsTyped(metadata)
    const state = encodePayload(stateType, stateBytes)
    if (state.length > CHECKPOINT_BYTE_LIMIT) {
      throw new Error('检查点超过 1MB，无法持久化')
    }
    await this.store.put({
      threadId,
      checkpointNs,
      checkpointId: checkpoint.id,
      parentId: checkpointId || null,
      step: typeof metadata?.step === 'number' ? metadata.step : 0,
      stateType,
      state,
      metadataType,
      metadata: encodePayload(metadataType, metadataBytes),
      schemaVersion: CHECKPOINT_SCHEMA_VERSION,
      createdAt: Date.now(),
      bytes: state.length,
    })
    return {
      configurable: {
        thread_id: threadId,
        checkpoint_ns: checkpointNs,
        checkpoint_id: checkpoint.id,
      },
    }
  }

  async putWrites(
    config: { configurable?: Configurable },
    writes: PendingWrite[],
    taskId: string,
    taskPath?: string,
  ): Promise<void> {
    const { threadId, checkpointNs, checkpointId } = readConfig(config)
    if (!threadId || !checkpointId) {
      throw new Error('写入工具增量缺少 thread_id 或 checkpoint_id')
    }
    for (const [index, [channel, value]] of writes.entries()) {
      const [valueType, valueBytes] = await this.serde.dumpsTyped(value)
      await this.store.putWrite({
        threadId,
        checkpointNs,
        checkpointId,
        taskId,
        taskPath: taskPath ?? '',
        idx: WRITES_IDX_MAP[channel] ?? index,
        channel,
        valueType,
        value: encodePayload(valueType, valueBytes),
      })
    }
  }

  async deleteThread(threadId: string): Promise<void> {
    await this.store.deleteThread(threadId)
  }

  private async toTuple(row: StoredCheckpoint): Promise<CheckpointTuple> {
    const [checkpoint, metadata, writes] = await Promise.all([
      this.serde.loadsTyped(
        row.stateType,
        decodePayload(row.stateType, row.state) as Uint8Array | string,
      ) as Promise<Checkpoint>,
      this.serde.loadsTyped(
        row.metadataType,
        decodePayload(row.metadataType, row.metadata) as Uint8Array | string,
      ) as Promise<CheckpointMetadata>,
      this.store.listWrites(row.threadId, row.checkpointNs, row.checkpointId),
    ])
    const loaded = await Promise.all(
      writes.map(async (write: StoredCheckpointWrite) => {
        const value = await this.serde.loadsTyped(
          write.valueType,
          decodePayload(write.valueType, write.value) as Uint8Array | string,
        )
        return {
          key: writesSortKey(write.taskPath, write.taskId, write.idx),
          write: [write.taskId, write.channel, value] as [string, string, unknown],
        }
      }),
    )
    // 框架契约：pendingWrites 必须按 (task_path, task_id, idx) 排序，
    // 否则顺序敏感的 reducer 重建出的状态会和实际执行不同。
    const pendingWrites = loaded
      .sort((a, b) => compareWritesSortKeys(a.key, b.key))
      .map((entry) => entry.write)
    const config = {
      configurable: {
        thread_id: row.threadId,
        checkpoint_ns: row.checkpointNs,
        checkpoint_id: row.checkpointId,
      },
    }
    return {
      config,
      checkpoint,
      metadata,
      parentConfig: row.parentId
        ? {
            configurable: {
              thread_id: row.threadId,
              checkpoint_ns: row.checkpointNs,
              checkpoint_id: row.parentId,
            },
          }
        : undefined,
      pendingWrites,
    }
  }
}

function matchesFilter(
  metadata: CheckpointMetadata | undefined,
  filter: Record<string, unknown>,
): boolean {
  if (!metadata) return false
  return Object.entries(filter).every(
    ([key, value]) => (metadata as Record<string, unknown>)[key] === value,
  )
}

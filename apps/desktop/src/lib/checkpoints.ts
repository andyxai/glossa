/**
 * 检查点行的 Tauri 桥。只做参数映射，不持有业务状态。
 *
 * 表结构与 Rust 侧 db.rs 迁移 72 对应；字段名按 camelCase 传输。
 */
import { invoke } from '@tauri-apps/api/core'
import type { StoredCheckpoint, StoredCheckpointWrite } from '@glossa/assistant/graph'
import { isDesktop } from './api'

export const checkpointPut = async (checkpoint: StoredCheckpoint): Promise<void> => {
  if (!isDesktop()) return
  await invoke('checkpoint_put', { checkpoint })
}

export const checkpointGet = async (
  threadId: string,
  checkpointNs: string,
  checkpointId: string,
): Promise<StoredCheckpoint | null> => {
  if (!isDesktop()) return null
  return invoke<StoredCheckpoint | null>('checkpoint_get', {
    threadId,
    checkpointNs,
    checkpointId,
  })
}

export const checkpointLatest = async (
  threadId: string,
  checkpointNs: string,
): Promise<StoredCheckpoint | null> => {
  if (!isDesktop()) return null
  return invoke<StoredCheckpoint | null>('checkpoint_latest', { threadId, checkpointNs })
}

export const checkpointList = async (
  threadId: string,
  checkpointNs: string,
  before: string | null,
  limit: number,
): Promise<StoredCheckpoint[]> => {
  if (!isDesktop()) return []
  return invoke<StoredCheckpoint[]>('checkpoint_list', {
    threadId,
    checkpointNs,
    before,
    limit,
  })
}

export const checkpointPutWrite = async (write: StoredCheckpointWrite): Promise<void> => {
  if (!isDesktop()) return
  await invoke('checkpoint_put_write', { write })
}

export const checkpointListWrites = async (
  threadId: string,
  checkpointNs: string,
  checkpointId: string,
): Promise<StoredCheckpointWrite[]> => {
  if (!isDesktop()) return []
  return invoke<StoredCheckpointWrite[]>('checkpoint_list_writes', {
    threadId,
    checkpointNs,
    checkpointId,
  })
}

export const checkpointDeleteThread = async (threadId: string): Promise<void> => {
  if (!isDesktop()) return
  await invoke('checkpoint_delete_thread', { threadId })
}

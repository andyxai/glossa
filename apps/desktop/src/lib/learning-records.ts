import { invoke } from '@tauri-apps/api/core'
import { isDesktopShell } from './api.ts'

/** 数据集声明与插件清单 datasets 对齐；登记后内核才接受学习记录写入。 */
export interface DatasetDeclaration {
  id: string
  schemaVersion: number
  scope: 'book' | 'library' | 'global'
  retention?: 'keep' | 'plugin'
  exportable?: boolean
}

export interface LearningRecord {
  id: string
  pluginId: string
  datasetId: string
  scope: 'book' | 'library' | 'global'
  ownerId?: string | null
  schemaVersion: number
  payload: unknown
  createdAt: number
  updatedAt: number
}

export const registerPluginDatasets = async (
  pluginId: string,
  datasets: DatasetDeclaration[],
): Promise<void> => {
  if (!isDesktopShell() || datasets.length === 0) return
  await invoke('plugin_dataset_register', { pluginId, datasets })
}

export const upsertLearningRecord = async (
  record: Omit<LearningRecord, 'createdAt' | 'updatedAt'>,
): Promise<LearningRecord> => invoke<LearningRecord>('learning_record_upsert', { record })

export const listLearningRecords = async (input: {
  pluginId: string
  datasetId: string
  scope?: 'book' | 'library' | 'global'
  ownerId?: string | null
  limit?: number
}): Promise<LearningRecord[]> => {
  if (!isDesktopShell()) return []
  return invoke<LearningRecord[]>('learning_record_list', {
    pluginId: input.pluginId,
    datasetId: input.datasetId,
    scope: input.scope ?? null,
    ownerId: input.ownerId ?? null,
    limit: input.limit ?? 100,
  })
}

export const getLearningRecord = async (
  pluginId: string,
  datasetId: string,
  id: string,
): Promise<LearningRecord | null> => {
  if (!isDesktopShell()) return null
  return invoke<LearningRecord | null>('learning_record_get', { pluginId, datasetId, id })
}

export const deleteLearningRecord = async (
  pluginId: string,
  datasetId: string,
  id: string,
): Promise<boolean> => invoke<boolean>('learning_record_delete', { pluginId, datasetId, id })

export const exportLearningRecords = async (
  pluginId: string,
  datasetId?: string,
): Promise<unknown> => invoke('learning_records_export', { pluginId, datasetId: datasetId ?? null })

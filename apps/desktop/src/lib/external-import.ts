import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { isDesktop } from './api'
import type { ExternalImportReport } from './types'

export const importExternalAnnotations = async (): Promise<ExternalImportReport | null> => {
  if (!isDesktop()) return null
  const selected = await open({
    multiple: false,
    directory: false,
    filters: [{ name: '其他阅读器标注', extensions: ['json', 'md', 'txt'] }],
  })
  if (!selected || Array.isArray(selected)) return null
  return invoke<ExternalImportReport>('import_external_annotations', {
    path: selected,
    source: null,
  })
}

/** action：dismiss 保留本地，import 改用导入版本；返回是否新增了标注。 */
export const resolveExternalConflict = async (
  id: string,
  action: 'dismiss' | 'import',
): Promise<boolean> => invoke<boolean>('resolve_external_conflict', { id, action })

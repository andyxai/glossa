import { invoke } from '@tauri-apps/api/core'
import { open, save } from '@tauri-apps/plugin-dialog'
import {
  encodeBase64,
  registerBuiltinExportPlugins,
  renderExportPayload,
  resolveExportTarget,
  type ExportStats,
} from '@glossa/plugins-system'
import { isDesktop } from './api'
import { translate } from './i18n/catalog.ts'
import type { AnnotationImportSummary } from './types'

export {
  EXPORT_TARGET_ANKI,
  EXPORT_TARGET_JSON,
  EXPORT_TARGET_MARKDOWN,
  EXPORT_TARGET_OBSIDIAN,
  EXPORT_TARGET_READWISE,
  listExportTargets,
  resolveExportTarget,
} from '@glossa/plugins-system'
export type { ExportStats, ExportTarget } from '@glossa/plugins-system'

/** 导出取数与写盘仍由应用后端完成；插件只声明格式与计数规则。 */
registerBuiltinExportPlugins({
  renderAnnotations: async (bookId, format) => {
    if (!isDesktop()) return ''
    return invoke<string>('render_annotations', { bookId, format })
  },
  renderExport: async (bookId, format) => {
    if (!isDesktop()) return { content: '', count: 0 }
    return invoke<{ content: string; count: number; skipped?: number }>('render_export', {
      bookId,
      format,
    })
  },
})

const writeTextFile = async (path: string, content: string): Promise<void> => {
  if (!isDesktop()) return
  await invoke('write_text_file', { path, content })
}

const writeBinaryFile = async (path: string, dataBase64: string): Promise<void> => {
  if (!isDesktop()) return
  await invoke('write_binary_file', { path, dataBase64 })
}

const safeName = (value: string): string =>
  value.replace(/[\\/:*?"<>|]+/g, ' ').trim() || translate('标注')

export interface ExportOutcome {
  count: number
  /** Readwise 等格式中因缺少书名而跳过的行数。 */
  skipped: number
  /** 用户最终保存的绝对路径。 */
  path: string
}

/** 四期 S2-5：导出前统计，用于确认对话框。 */
export const getExportStats = async (bookId: string | null): Promise<ExportStats> => {
  if (!isDesktop()) {
    return { books: 0, annotations: 0, withNotes: 0, from: null, to: null }
  }
  return invoke<ExportStats>('export_stats', { bookId })
}

/** 四期 S2-5：在文件管理器中定位刚导出的文件。 */
export const revealExportFile = async (path: string): Promise<void> => {
  if (!isDesktop()) return
  await invoke('reveal_export_file', { path })
}

/**
 * 按槽位解析导出实现，生成内容后写入用户选择的位置。
 * 返回条目数与跳过行数；用户取消保存时返回 null。
 */
export const exportAnnotations = async (
  bookId: string | null,
  targetId: string,
  title: string,
): Promise<ExportOutcome | null> => {
  if (!isDesktop()) return null
  const target = resolveExportTarget(targetId)
  if (!target) throw new Error(translate('未知的导出格式：{format}', { format: targetId }))

  const path = await save({
    defaultPath: `${safeName(title)}-${translate('标注')}.${target.extension}`,
    filters: [
      {
        name: translate('{target} 标注文件', { target: translate(target.label) }),
        extensions: [target.extension],
      },
    ],
  })
  if (!path) return null

  const content = await renderExportPayload(target, bookId)
  if (content.kind === 'binary') {
    await writeBinaryFile(path, encodeBase64(content.content))
    return {
      count: content.count ?? target.count?.(content.content) ?? 0,
      skipped: 0,
      path,
    }
  }
  await writeTextFile(path, content.content)
  return {
    count: content.count ?? target.count?.(content.content) ?? 0,
    skipped: content.skipped ?? 0,
    path,
  }
}

export const importAnnotations = async (): Promise<AnnotationImportSummary | null> => {
  if (!isDesktop()) return null
  const selected = await open({
    multiple: false,
    directory: false,
    filters: [{ name: translate('Glossa 标注文件'), extensions: ['json'] }],
  })
  if (!selected || Array.isArray(selected)) return null
  return invoke<AnnotationImportSummary>('import_annotations', { path: selected })
}

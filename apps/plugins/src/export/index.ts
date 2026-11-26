import { registerBuiltin, registry } from '@glossa/core'
import type { PluginManifest } from '@glossa/plugin-api'
import { decodeBase64, type ExportTarget } from './contract.ts'

export * from './contract.ts'

export const EXPORT_TARGET_MARKDOWN = 'export.markdown'
export const EXPORT_TARGET_JSON = 'export.json'
export const EXPORT_TARGET_ANKI = 'export.anki'
export const EXPORT_TARGET_OBSIDIAN = 'export.obsidian'
export const EXPORT_TARGET_READWISE = 'export.readwise'

/** 宿主侧渲染能力：插件只声明格式与计数，取数仍由应用后端完成。 */
export interface ExportPorts {
  renderAnnotations(bookId: string | null, format: 'md' | 'json'): Promise<string>
  renderExport(
    bookId: string | null,
    format: 'anki' | 'obsidian' | 'readwise',
  ): Promise<{ content: string; count: number; skipped?: number }>
}

const targetsOf = (ports: ExportPorts): ExportTarget[] => {
  const markdownTarget: ExportTarget = {
    id: EXPORT_TARGET_MARKDOWN,
    label: 'Markdown',
    extension: 'md',
    render: (bookId) => ports.renderAnnotations(bookId, 'md'),
    count: (content) => {
      if (typeof content !== 'string') return 0
      const matched = /- 标注数：(\d+)/.exec(content)
      return matched ? Number(matched[1]) : 0
    },
  }

  const jsonTarget: ExportTarget = {
    id: EXPORT_TARGET_JSON,
    label: 'JSON',
    extension: 'json',
    render: (bookId) => ports.renderAnnotations(bookId, 'json'),
    count: (content) => {
      if (typeof content !== 'string') return 0
      try {
        const payload = JSON.parse(content) as { annotations?: unknown[] }
        return Array.isArray(payload.annotations) ? payload.annotations.length : 0
      } catch {
        return 0
      }
    },
  }

  const ankiTarget: ExportTarget = {
    id: EXPORT_TARGET_ANKI,
    label: 'Anki',
    extension: 'csv',
    render: async (bookId) => (await ports.renderExport(bookId, 'anki')).content,
    count: (content) => {
      if (typeof content !== 'string') return 0
      // 去掉指令行与表头；空态占位行不算条目。
      const rows = content.split('\n').filter((line) => line && !line.startsWith('#'))
      return Math.max(0, rows.length - 1)
    },
  }

  const obsidianTarget: ExportTarget = {
    id: EXPORT_TARGET_OBSIDIAN,
    label: 'Obsidian',
    extension: 'zip',
    binary: true,
    render: async () => '',
    renderBinary: async (bookId) => {
      const { content, count } = await ports.renderExport(bookId, 'obsidian')
      return { bytes: decodeBase64(content), count }
    },
  }

  const readwiseTarget: ExportTarget = {
    id: EXPORT_TARGET_READWISE,
    label: 'Readwise',
    extension: 'csv',
    render: async (bookId) => (await ports.renderExport(bookId, 'readwise')).content,
    renderWithCount: (bookId) => ports.renderExport(bookId, 'readwise'),
  }

  return [markdownTarget, jsonTarget, ankiTarget, obsidianTarget, readwiseTarget]
}

const exportManifest: PluginManifest = {
  id: 'builtin.export',
  name: '标注导出',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/export.js',
  permissions: { required: ['data:read:annotations'], optional: ['fs:write:export-dir'] },
}

export const registerBuiltinExportPlugins = (ports: ExportPorts): void => {
  if (registry.has('export.target', EXPORT_TARGET_MARKDOWN)) return
  const targets = targetsOf(ports)
  registerBuiltin(
    {
      ...exportManifest,
      // 菜单展示用清单里的静态元数据，直接取自同一份目标表，避免两处漂移。
      provides: targets.map((target) => ({
        slot: 'export.target' as const,
        id: target.id,
        contract: 1,
        exportTarget: {
          label: target.label,
          extension: target.extension,
          binary: target.binary,
        },
      })),
    },
    targets.map((target, order) => ({
      slot: 'export.target' as const,
      id: target.id,
      contract: 1,
      order,
      value: target,
    })),
  )
}

/** 导出菜单只列已启用的目标；禁用后不再出现。 */
export const listExportTargets = (): ExportTarget[] =>
  registry.listEnabled<ExportTarget>('export.target').map((entry) => entry.value)

export const resolveExportTarget = (id: string): ExportTarget | undefined =>
  registry.get<ExportTarget>('export.target', id)

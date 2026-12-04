import { ToolPipeline, events } from '@glossa/core'
import type { ToolDefinition, ToolResult } from '@glossa/plugin-api'
import { addAnnotation, deleteAnnotation, updateAnnotation } from './api'
import { translate } from './i18n/catalog.ts'
import type { Annotation, AnnotationPatch, NewAnnotation } from './types'

export const ANNOTATION_PLUGIN_ID = 'builtin.annotations'

/** 内置包随应用签名发布，这些权限在加载时已随 manifest 授予。 */
const BUILTIN_GRANTS = new Set([
  'data:read:content',
  'data:read:annotations',
  'data:write:annotations',
  'data:read:library',
  'fs:write:export-dir',
  'storage:plugin',
])

const pipeline = new ToolPipeline({
  checkPermission: (pluginId, permission) =>
    pluginId.startsWith('builtin.') && BUILTIN_GRANTS.has(permission),
  // 内置工具的调用都由用户手势发起（划线/保存/删除），该手势就是本次审批。
  approve: async (request) =>
    request.pluginId.startsWith('builtin.') ? 'allowed-once' : 'unavailable',
  audit: (record) => {
    if (!record.ok) {
      console.warn(
        `[tool] ${record.toolId} ${record.errorCode ?? 'failed'} approval=${record.approval} ${record.durationMs}ms`,
      )
    }
  },
})

const annotationInput = {
  type: 'object',
  required: ['bookId', 'cfi', 'quote'],
} as const

const createTool: ToolDefinition<NewAnnotation, Annotation> = {
  id: 'annotation.create',
  version: '1.0.0',
  description: '创建划线、摘录或批注',
  resourceId: 'annotation.create',
  inputSchema: annotationInput,
  outputSchema: {
    type: 'object',
    required: ['id', 'bookId'],
    properties: { id: { type: 'string' }, bookId: { type: 'string' } },
  },
  permission: 'data:write:annotations',
  sideEffects: 'write',
  confirmation: 'on-write',
  timeoutMs: 10_000,
  idempotent: false,
  execute: async (input) => ({ ok: true, data: await addAnnotation(input) }),
}

const updateTool: ToolDefinition<{ id: string; patch: AnnotationPatch }, { updated: true }> = {
  id: 'annotation.update',
  version: '1.0.0',
  description: '修改标注样式、颜色或批注',
  resourceId: 'annotation.update',
  inputSchema: { type: 'object', required: ['id', 'patch'] },
  outputSchema: {
    type: 'object',
    required: ['updated'],
    properties: { updated: { const: true } },
  },
  permission: 'data:write:annotations',
  sideEffects: 'write',
  confirmation: 'on-write',
  timeoutMs: 10_000,
  idempotent: true,
  execute: async ({ id, patch }) => {
    await updateAnnotation(id, patch)
    return { ok: true, data: { updated: true } }
  },
}

const deleteTool: ToolDefinition<{ id: string }, { deleted: true }> = {
  id: 'annotation.delete',
  version: '1.0.0',
  description: '删除标注',
  resourceId: 'annotation.delete',
  inputSchema: { type: 'object', required: ['id'] },
  outputSchema: {
    type: 'object',
    required: ['deleted'],
    properties: { deleted: { const: true } },
  },
  permission: 'data:write:annotations',
  sideEffects: 'write',
  confirmation: 'always',
  timeoutMs: 10_000,
  idempotent: true,
  execute: async ({ id }) => {
    await deleteAnnotation(id)
    return { ok: true, data: { deleted: true } }
  },
}

pipeline.register(createTool)
pipeline.register(updateTool)
pipeline.register(deleteTool)

const unwrap = <T>(result: ToolResult<unknown>): T => {
  if (!result.ok) throw new Error(result.error?.message ?? translate('操作失败'))
  return result.data as T
}

export const createAnnotationTool = async (input: NewAnnotation): Promise<Annotation> => {
  const created = unwrap<Annotation>(
    await pipeline.execute('annotation.create', input, {
      pluginId: ANNOTATION_PLUGIN_ID,
      bookId: input.bookId,
      signal: new AbortController().signal,
    }),
  )
  events.emit('annotation.created', { id: created.id }, { bookId: input.bookId })
  return created
}

export const updateAnnotationTool = async (
  id: string,
  patch: AnnotationPatch,
  bookId: string | null,
): Promise<void> => {
  unwrap(
    await pipeline.execute(
      'annotation.update',
      { id, patch },
      {
        pluginId: ANNOTATION_PLUGIN_ID,
        bookId,
        signal: new AbortController().signal,
      },
    ),
  )
  events.emit('annotation.updated', { id }, { bookId })
}

export const deleteAnnotationTool = async (id: string, bookId: string | null): Promise<void> => {
  unwrap(
    await pipeline.execute(
      'annotation.delete',
      { id },
      {
        pluginId: ANNOTATION_PLUGIN_ID,
        bookId,
        signal: new AbortController().signal,
      },
    ),
  )
}

export const listTools = (): ToolDefinition[] => pipeline.list()

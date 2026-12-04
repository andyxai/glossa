import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  FOLDER_SCAN_COMMAND,
  MAX_SCAN_ENTRIES,
  PROJECT_IMPORT_COMMAND,
  createProjectImportTools,
  type ProjectImportDeps,
} from './project-import-tools.ts'
import type { ToolExecutor } from './events.ts'
import { ToolError } from './tools.ts'

const signal = () => ({ signal: new AbortController().signal })

const pick = (tools: ToolExecutor[], name: string): ToolExecutor => {
  const found = tools.find((tool) => tool.name === name)
  assert.ok(found, `未注册工具 ${name}`)
  return found
}

const scanReport = (overrides: Record<string, unknown> = {}) => ({
  scanId: 'scan-1',
  rootPath: '/Users/me/案卷',
  title: '案卷',
  kind: 'folder',
  bookCount: 3,
  entries: [
    {
      kind: 'folder',
      name: '01-起诉',
      relativePath: '01-起诉',
      bookCount: 2,
      children: [
        {
          kind: 'book',
          name: '起诉状',
          relativePath: '01-起诉/起诉状.txt',
          bookCount: 1,
        },
        {
          kind: 'book',
          name: '证据目录',
          relativePath: '01-起诉/证据目录.pdf',
          bookCount: 1,
        },
      ],
    },
    {
      kind: 'image_book',
      name: '图片',
      relativePath: '图片',
      bookCount: 1,
    },
  ],
  skipped: [{ name: 'notes.key', reason: '不是支持的书或文档格式' }],
  ...overrides,
})

const stub = (responses: { scan?: unknown; imported?: unknown; fail?: Error }) => {
  const calls: Array<{ command: string; args: Record<string, unknown> }> = []
  const invoke = async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args })
    if (responses.fail) throw responses.fail
    switch (command) {
      case FOLDER_SCAN_COMMAND:
        return responses.scan ?? scanReport()
      case PROJECT_IMPORT_COMMAND:
        return (
          responses.imported ?? {
            projectId: 'project-1',
            title: '案卷',
            bookCount: 3,
            skipped: 1,
            auditId: 'audit-1',
          }
        )
      default:
        throw new Error(`未登记命令 ${command}`)
    }
  }
  return { calls, invoke }
}

const build = (responses: Parameters<typeof stub>[0], deps: Partial<ProjectImportDeps> = {}) => {
  const { calls, invoke } = stub(responses)
  return { calls, tools: createProjectImportTools({ invoke, ...deps }) }
}

test('project_scan 回放扫描预览并按深度与条数收口', async () => {
  const deep = scanReport({
    entries: [
      {
        kind: 'folder',
        name: 'a',
        relativePath: 'a',
        bookCount: 1,
        children: [
          {
            kind: 'folder',
            name: 'b',
            relativePath: 'a/b',
            bookCount: 1,
            children: [
              {
                kind: 'folder',
                name: 'c',
                relativePath: 'a/b/c',
                bookCount: 1,
                children: [
                  {
                    kind: 'folder',
                    name: 'd',
                    relativePath: 'a/b/c/d',
                    bookCount: 1,
                    children: [
                      {
                        kind: 'book',
                        name: 'e',
                        relativePath: 'a/b/c/d/e.txt',
                        bookCount: 1,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  })
  const { calls, tools } = build({ scan: deep }, { scanId: 'scan-default' })
  type Flat = { name: string; children?: Flat[] }
  const result = (await pick(tools, 'project_scan').execute({}, signal())) as {
    scanId: string
    title: string
    bookCount: number
    entries: Flat[]
    skipped: Array<{ name: string }>
    truncated: boolean
    untrusted: boolean
  }

  assert.equal(calls[0]?.command, FOLDER_SCAN_COMMAND)
  assert.deepEqual(calls[0]?.args, { scanId: 'scan-default' })
  assert.equal(result.scanId, 'scan-1')
  assert.equal(result.bookCount, 3)
  assert.equal(result.skipped[0]?.name, 'notes.key')
  assert.equal(result.untrusted, true)
  assert.equal(result.truncated, false)

  const level1 = result.entries[0]
  const level2 = level1?.children?.[0]
  const level3 = level2?.children?.[0]
  const level4 = level3?.children?.[0]
  const level5 = level4?.children?.[0]
  assert.equal(level1?.name, 'a')
  assert.equal(level2?.name, 'b')
  assert.equal(level3?.name, 'c')
  assert.equal(level4?.name, 'd')
  assert.equal(level5?.name, 'e')
  // 第六层不再展开。
  assert.equal(level5?.children, undefined)
})

test('project_scan 超过条数上限时标记 truncated', async () => {
  const rows = Array.from({ length: MAX_SCAN_ENTRIES + 10 }, (_, index) => ({
    kind: 'book',
    name: `书-${index}`,
    relativePath: `书-${index}.txt`,
    bookCount: 1,
  }))
  const { tools } = build({ scan: scanReport({ entries: rows }) }, { scanId: 'scan-1' })
  const result = (await pick(tools, 'project_scan').execute({}, signal())) as {
    entries: unknown[]
    truncated: boolean
  }
  assert.equal(result.entries.length, MAX_SCAN_ENTRIES)
  assert.equal(result.truncated, true)
})

test('没有扫描句柄时两个工具都拒绝执行', async () => {
  const { tools } = build({})
  await assert.rejects(
    () => pick(tools, 'project_scan').execute({}, signal()),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
  await assert.rejects(
    () => pick(tools, 'project_import_folder').execute({}, signal()),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
})

test('project_import_folder 用缺省句柄导入并带上会话 id', async () => {
  const { calls, tools } = build({}, { scanId: 'scan-1', sourceId: 's1' })
  const result = (await pick(tools, 'project_import_folder').execute({}, signal())) as {
    projectId: string
    title: string
    bookCount: number
    skipped: number
    auditId: string
    untrusted: boolean
  }

  assert.equal(calls[0]?.command, PROJECT_IMPORT_COMMAND)
  assert.deepEqual(calls[0]?.args, { scanId: 'scan-1', sourceId: 's1', toolCallId: null })
  assert.equal(result.projectId, 'project-1')
  assert.equal(result.bookCount, 3)
  assert.equal(result.skipped, 1)
  assert.equal(result.auditId, 'audit-1')
  assert.equal(result.untrusted, false)
})

test('project_import_folder 允许显式覆盖句柄，并且是写工具', async () => {
  const { calls, tools } = build({}, { scanId: 'scan-default' })
  const tool = pick(tools, 'project_import_folder')
  assert.equal(tool.permission, 'write')
  await tool.execute({ scanId: 'scan-2' }, signal())
  assert.deepEqual(calls[0]?.args, { scanId: 'scan-2', sourceId: undefined, toolCallId: null })
})

test('导入失败时把底层错误抛给模型', async () => {
  const { tools } = build(
    { fail: new Error('扫描结果已过期，请重新选择文件夹') },
    { scanId: 'scan-1' },
  )
  await assert.rejects(
    () => pick(tools, 'project_import_folder').execute({}, signal()),
    /扫描结果已过期/,
  )
})

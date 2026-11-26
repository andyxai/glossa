import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CHANGE_OP_NAMES,
  CONFIRM_OP_THRESHOLD,
  createDomainTools,
  parseChangeOps,
  type DomainToolDeps,
} from './domain-tools.ts'
import { ToolError } from './tools.ts'

const signal = () => ({ signal: new AbortController().signal })

interface InvokeCall {
  command: string
  args: Record<string, unknown>
}

interface StubResponses {
  preview?: unknown
  apply?: unknown
  applyError?: string
  domains?: unknown[]
  pages?: unknown[]
}

const previewPayload = {
  id: 'change:1',
  opsHash: 'ops-hash',
  impact: { pages: 1, books: 2, entities: 3, relationsNeedReview: 4 },
  baseHash: 'base-hash',
  requiresConfirm: false,
  warnings: [],
  status: 'previewed',
}

/** 注入式 invoke stub：只允许四个已登记命令，其他命令一律视为“直写”失败。 */
const stubInvoke = (responses: StubResponses = {}) => {
  const calls: InvokeCall[] = []
  const invoke = (async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args })
    switch (command) {
      case 'knowledge_change_preview':
        return responses.preview ?? previewPayload
      case 'knowledge_change_apply':
        if (responses.applyError) throw new Error(responses.applyError)
        return responses.apply ?? { id: 'change:1', status: 'applied', appliedOps: 1 }
      case 'domain_list':
        return responses.domains ?? []
      case 'domain_page_list':
        return responses.pages ?? []
      default:
        throw new Error(`禁止的直接写命令：${command}`)
    }
  }) as DomainToolDeps['invoke']
  return { invoke, calls }
}

const tools = (deps: DomainToolDeps) => {
  const list = createDomainTools(deps)
  const find = (name: string) => {
    const found = list.find((item) => item.name === name)
    assert.ok(found, name)
    return found
  }
  return { list, find }
}

const opSamples = (): Array<Record<string, unknown>> => [
  { op: 'domain.create', name: '机器学习', books: [{ id: 'b1', role: 'core', weight: 1 }] },
  { op: 'domain.update', domain: 'd1', patch: { description: '新描述' } },
  { op: 'domain.archive', domain: 'd1' },
  { op: 'domain.add_books', domain: 'd1', books: [{ id: 'b2' }] },
  { op: 'domain.remove_books', domain: 'd1', bookIds: ['b2'] },
  { op: 'domain.pin_concepts', domain: 'd1', mode: 'exclude', entities: ['e1'] },
  { op: 'topic.rename', topic: 't1', title: '新主题名' },
  { op: 'topic.merge', sourceTopics: ['t1'], targetTopic: 't2' },
  { op: 'entity.merge', source: 'e1', target: 'e2' },
  { op: 'entity.split', entity: 'e1', newName: '新实体' },
  { op: 'entity.update', entity: 'e1', description: '更新后的定义' },
  {
    op: 'relation.upsert',
    src: 'e1',
    dst: 'e2',
    type: 'part_of',
    weight: 1,
    provenance: { bookId: 'b1' },
  },
  { op: 'relation.delete', relationId: 'r1' },
  {
    op: 'page.update',
    scope: 'domain',
    ownerId: 'd1',
    path: 'index.md',
    content: '新正文',
    baseHash: 'page-hash',
  },
  { op: 'concept_card.upsert', entity: 'e1', book: 'b1', definition: '定义' },
  { op: 'compile.start', scope: 'domain', ownerId: 'd1' },
]

test('domain tools declare read/write permissions and no direct write commands', () => {
  const { list } = tools({ invoke: stubInvoke().invoke, domainId: 'd1' })
  assert.deepEqual(
    list.map((item) => item.name),
    ['domain_list', 'domain_page_list', 'knowledge_change_preview', 'knowledge_change_apply'],
  )
  assert.deepEqual(
    list.map((item) => item.permission),
    ['read', 'read', 'write', 'write'],
  )
  // 写工具只暴露变更单入口，绝不出现 domain_create / page_update 之类直写命令。
  for (const tool of list.filter((item) => item.permission === 'write')) {
    assert.doesNotMatch(tool.name, /domain_create|domain_update|book_add|concept_set|page_update/)
    assert.match(tool.description, /确认/)
  }
  assert.match(list[2].description, /变更单/)
  assert.match(list[3].description, /不自动重试|原样上报/)
  assert.deepEqual(
    Object.keys((list[2].parameters as { properties: Record<string, unknown> }).properties).sort(),
    ['intent', 'ops', 'ownerId', 'scope', 'title'],
  )
})

test('op whitelist rejects unknown ops, unknown fields and malformed payloads', async () => {
  const { invoke, calls } = stubInvoke()
  const { find } = tools({ invoke, domainId: 'd1' })
  const preview = find('knowledge_change_preview')
  const rejected = async (ops: unknown, extra: Record<string, unknown> = {}) =>
    assert.rejects(
      () =>
        preview.execute(
          { scope: 'domain', ownerId: 'd1', title: '越权变更', ops, ...extra },
          signal(),
        ),
      (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
    )

  await rejected([{ op: 'sql.exec', sql: 'DROP TABLE domains' }])
  await rejected([{ op: 'domain.merge', source: 'd1', target: 'd2' }])
  await rejected([{ op: 'entity.merge', source: 'e1', target: 'e2', sql: 'DROP TABLE' }])
  await rejected([
    {
      op: 'page.update',
      scope: 'library',
      ownerId: 'd1',
      path: 'a.md',
      content: 'x',
      baseHash: '',
    },
  ])
  await rejected([
    {
      op: 'page.update',
      scope: 'domain',
      ownerId: 'd1',
      path: '../../secret.md',
      content: 'x',
      baseHash: '',
    },
  ])
  await rejected([
    { op: 'domain.create', name: '领域', books: [{ id: 'b1', role: 'owner', weight: 1 }] },
  ])
  await rejected([{ op: 'entity.split', entity: 'e1', newName: '' }])
  await rejected([])
  await rejected(Array.from({ length: 51 }, () => ({ op: 'domain.archive', domain: 'd1' })))
  await rejected(opSamples(), { scope: 'everything' })
  await rejected(opSamples(), { title: '' })
  assert.equal(calls.length, 0, '校验失败不得调用任何后端命令')
})

test('all sixteen typed ops pass structured validation', async () => {
  const { invoke, calls } = stubInvoke()
  const { find } = tools({ invoke, domainId: 'd1' })
  const ops = opSamples()
  assert.equal(ops.length, 16)
  assert.equal(CHANGE_OP_NAMES.length, 16)

  const result = (await find('knowledge_change_preview').execute(
    {
      scope: 'domain',
      ownerId: 'd1',
      title: '整理领域',
      intent: '合并重复实体',
      ops,
    },
    signal(),
  )) as any

  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, 'knowledge_change_preview')
  assert.equal((calls[0].args.ops as unknown[]).length, 16)
  assert.equal(calls[0].args.actor, 'assistant')
  assert.equal(result.opCount, 16)
  assert.equal(result.highRisk, true)
  assert.equal(result.requiresConfirm, true, '≥11 条 op 必须确认')
})

test('preview is read-only for domain data and returns impact plus requiresConfirm', async () => {
  const { invoke, calls } = stubInvoke()
  const { find } = tools({ invoke, domainId: 'd1' })
  const result = (await find('knowledge_change_preview').execute(
    {
      scope: 'domain',
      title: '改描述',
      intent: '用户要求更新领域说明',
      ops: [{ op: 'domain.update', domain: 'd1', patch: { description: '新描述' } }],
    },
    signal(),
  )) as any

  assert.equal(result.kind, 'knowledge_change_preview')
  assert.equal(result.id, 'change:1')
  assert.equal(result.opsHash, 'ops-hash')
  assert.equal(result.baseHash, 'base-hash')
  assert.equal(result.status, 'previewed')
  assert.deepEqual(result.impact, {
    pages: 1,
    books: 2,
    entities: 3,
    relationsNeedReview: 4,
  })
  assert.equal(result.requiresConfirm, false)
  assert.equal(result.highRisk, false)
  assert.deepEqual(result.warnings, [])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, 'knowledge_change_preview')
  assert.equal(calls[0].args.ownerId, 'd1')
  assert.equal(calls[0].args.scope, 'domain')
  assert.deepEqual(
    calls.map((call) => call.command),
    ['knowledge_change_preview'],
    '预览不得顺带调用任何写入命令',
  )
})

test('preview escalates to confirmation for high-risk ops and eleven ops', async () => {
  const { find } = tools({
    invoke: stubInvoke({ preview: { ...previewPayload, requiresConfirm: false } }).invoke,
    domainId: 'd1',
  })
  const highRisk = (await find('knowledge_change_preview').execute(
    {
      scope: 'domain',
      title: '合并实体',
      ops: [{ op: 'entity.merge', source: 'e1', target: 'e2' }],
    },
    signal(),
  )) as any
  assert.equal(highRisk.requiresConfirm, true)
  assert.equal(highRisk.highRisk, true)

  const eleven = (await find('knowledge_change_preview').execute(
    {
      scope: 'domain',
      title: '批量改描述',
      ops: Array.from({ length: CONFIRM_OP_THRESHOLD }, (_, index) => ({
        op: 'domain.update',
        domain: 'd1',
        patch: { description: `v${index}` },
      })),
    },
    signal(),
  )) as any
  assert.equal(eleven.requiresConfirm, true)
  assert.equal(eleven.opCount, CONFIRM_OP_THRESHOLD)
})

test('apply refuses before the host confirms the changeset', async () => {
  const { invoke, calls } = stubInvoke()
  const { find } = tools({
    invoke,
    domainId: 'd1',
    isChangeConfirmed: () => false,
  })
  const apply = find('knowledge_change_apply')
  await assert.rejects(
    () => apply.execute({ id: 'change:1', baseHash: 'base-hash', confirmed: true }, signal()),
    (error: unknown) =>
      error instanceof ToolError &&
      error.code === 'invalid_arguments' &&
      /宿主尚未确认/.test(error.message),
  )
  assert.equal(calls.length, 0, '宿主未确认时不得调用后端')

  const { invoke: invoke2, calls: calls2 } = stubInvoke()
  const { find: find2 } = tools({ invoke: invoke2, domainId: 'd1' })
  await assert.rejects(
    () =>
      find2('knowledge_change_apply').execute(
        { id: 'change:1', baseHash: 'base-hash', confirmed: 'yes' },
        signal(),
      ),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
  assert.equal(calls2.length, 0)
})

test('backend confirmation_required and stale_base are surfaced without retry', async () => {
  for (const backendError of ['confirmation_required', 'stale_base']) {
    const { invoke, calls } = stubInvoke({ applyError: backendError })
    const { find } = tools({
      invoke,
      domainId: 'd1',
      isChangeConfirmed: () => true,
    })
    await assert.rejects(
      () =>
        find('knowledge_change_apply').execute(
          { id: 'change:1', baseHash: 'base-hash', confirmed: false },
          signal(),
        ),
      (error: unknown) => error instanceof Error && error.message === backendError,
    )
    assert.equal(calls.length, 1, `${backendError} 只尝试一次，不自动重试`)
    assert.equal(calls[0].command, 'knowledge_change_apply')
    assert.equal(calls[0].args.confirmed, false)
  }
})

test('apply succeeds only after explicit confirmation and reports applied ops', async () => {
  const { invoke, calls } = stubInvoke({
    apply: { id: 'change:1', status: 'applied', applied_ops: 3 },
  })
  const { find } = tools({
    invoke,
    domainId: 'd1',
    isChangeConfirmed: (input) => input.id === 'change:1' && input.baseHash === 'base-hash',
  })
  const result = (await find('knowledge_change_apply').execute(
    { id: 'change:1', baseHash: 'base-hash', confirmed: true },
    signal(),
  )) as any
  assert.equal(result.kind, 'knowledge_change_apply')
  assert.equal(result.status, 'applied')
  assert.equal(result.appliedOps, 3)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, 'knowledge_change_apply')
  assert.deepEqual(calls[0].args, {
    id: 'change:1',
    baseHash: 'base-hash',
    confirmed: true,
  })
})

test('domain_list and domain_page_list stay inside the allowed scope', async () => {
  const { invoke, calls } = stubInvoke({
    domains: [
      { id: 'd1', name: '机器学习', status: 'active', bookCount: 2, topicCount: 3, updatedAt: 1 },
      { id: 'd2', name: '统计', status: 'active', bookCount: 1, topicCount: 1, updatedAt: 2 },
    ],
    pages: [
      { id: 'p1', domainId: 'd1', path: 'index.md', kind: 'index', version: 2, stale: false },
      { id: 'p2', domainId: 'd2', path: 'index.md', kind: 'index', version: 1, stale: true },
    ],
  })
  const { find } = tools({ invoke, domainId: 'd1' })

  const own = (await find('domain_list').execute({ scope: 'domain' }, signal())) as any
  assert.deepEqual(
    own.domains.map((row: any) => row.id),
    ['d1'],
    'domain scope 只返回当前领域',
  )
  assert.equal(own.ownerId, 'd1')

  const library = (await find('domain_list').execute(
    { scope: 'library', includeArchived: true },
    signal(),
  )) as any
  assert.deepEqual(
    library.domains.map((row: any) => row.id),
    ['d1', 'd2'],
  )
  assert.equal(library.ownerId, null)
  assert.equal(calls.at(-1)?.args.includeArchived, true)

  const pages = (await find('domain_page_list').execute({ ownerId: 'd1' }, signal())) as any
  assert.deepEqual(
    pages.pages.map((row: any) => row.id),
    ['p1'],
  )
  assert.equal(pages.count, 1)

  // 宿主收窄到 d1 后，列别的领域直接拒绝，且不触达后端。
  const { invoke: scopedInvoke, calls: scopedCalls } = stubInvoke({ pages: [] })
  const scoped = tools({ invoke: scopedInvoke, domainId: 'd1', allowedDomainIds: ['d1'] })
  await assert.rejects(
    () => scoped.find('domain_page_list').execute({ ownerId: 'd2' }, signal()),
    (error: unknown) =>
      error instanceof ToolError &&
      error.code === 'invalid_arguments' &&
      /允许范围/.test(error.message),
  )
  assert.equal(scopedCalls.length, 0)
  await assert.rejects(
    () => find('domain_list').execute({ scope: 'book' }, signal()),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
})

test('allowedDomainIds filters library reads and rejects cross-domain previews', async () => {
  const { invoke, calls } = stubInvoke({
    domains: [
      { id: 'd1', name: '机器学习', status: 'active', bookCount: 0, topicCount: 0, updatedAt: 0 },
      { id: 'd2', name: '统计', status: 'active', bookCount: 0, topicCount: 0, updatedAt: 0 },
    ],
  })
  const { find } = tools({ invoke, domainId: 'd1', allowedDomainIds: ['d1'] })

  const library = (await find('domain_list').execute({ scope: 'library' }, signal())) as any
  assert.deepEqual(
    library.domains.map((row: any) => row.id),
    ['d1'],
    '库范围也被宿主白名单收窄',
  )

  const before = calls.length
  await assert.rejects(
    () =>
      find('knowledge_change_preview').execute(
        {
          scope: 'domain',
          ownerId: 'd2',
          title: '越权',
          ops: [{ op: 'domain.archive', domain: 'd2' }],
        },
        signal(),
      ),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
  assert.equal(calls.length, before, '越权预览不得触达后端')
})

test('parseChangeOps enforces field whitelist and keeps all sixteen op names', () => {
  assert.throws(
    () => parseChangeOps([{ op: 'domain.create', name: 'x', extra: true }]),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
  const parsed = parseChangeOps(opSamples())
  assert.deepEqual(
    parsed.map((op) => op.op),
    [...CHANGE_OP_NAMES],
  )
})

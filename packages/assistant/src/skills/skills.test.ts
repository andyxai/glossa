import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ToolExecutor } from '../events.ts'
import { createProjectReadTools } from '../project-tools.ts'
import { createReadTools, createWriteTools, type AssistantToolDeps } from '../tools.ts'
import { builtinSkills } from './builtin.ts'
import { SKILL_LINE_CHARS, builtinSkillSection, fitSkillBudgets } from './catalog.ts'
import { SKILL_BODY_CHARS, SKILL_LOAD_TOOL, createSkillTools } from './loader.ts'
import { applySkillPolicy } from './policy.ts'
import type { SkillRuntime } from './types.ts'

/** 组合根实际注册的能力集合：技能只能编排这些工具，改名单要先在这里暴露。 */
const capabilityNames = (): Set<string> => {
  const deps: AssistantToolDeps = {
    bookId: 'book-1',
    searchText: async () => [],
    searchAnnotations: async () => [],
    readWiki: async () => null,
    getContext: async () => null,
    lookupConcept: async () => [],
    writes: {
      enqueueReview: async () => ({ itemId: 'i', dueAt: 0, alreadyActive: false }),
      createConceptCard: async () => ({ cardId: 'c', version: 1 }),
      updateWiki: async (input) => ({ path: input.path, bytes: 0 }),
      saveNote: async () => ({ annotationId: 'a' }),
      startCompile: async () => ({ jobId: 'j', version: 1 }),
    },
  }
  const projectReadTools = createProjectReadTools({
    invoke: async () => null,
  })
  return new Set(
    [...createReadTools(deps), ...createWriteTools(deps), ...projectReadTools].map(
      (item) => item.name,
    ),
  )
}

const tool = (name: string, permission: 'read' | 'write' = 'read'): ToolExecutor => ({
  name,
  description: name,
  permission,
  parameters: { type: 'object', properties: {} },
  async execute() {
    return { ok: true, name }
  },
})

test('L0 目录：四条技能、单行预算、空数组', () => {
  const section = builtinSkillSection(builtinSkills())
  assert.ok(section.includes('[内置技能]'))
  assert.ok(section.includes('read.explain'))
  assert.ok(section.includes('study.review'))
  for (const line of section.split('\n').filter((item) => item.startsWith('- '))) {
    assert.ok(line.length <= SKILL_LINE_CHARS)
  }
  assert.equal(builtinSkillSection([]), '')
})

test('L0 目录：预算不足时截断并注明省略', () => {
  const section = builtinSkillSection(builtinSkills(), { maxChars: 220 })
  assert.ok(section.includes('省略'))
  assert.ok(section.length < 600)
})

test('L0 目录：只列工具齐全的技能', () => {
  const section = builtinSkillSection(builtinSkills(), {
    availableTools: ['search_text', 'get_context', 'read_wiki', 'lookup_concept'],
  })
  assert.ok(section.includes('read.explain'))
  assert.ok(!section.includes('knowledge.organize'))
  assert.ok(!section.includes('study.review'))
  assert.equal(builtinSkillSection(builtinSkills(), { availableTools: [] }), '')
})

test('技能工具预算收敛到单次运行步数内', () => {
  const fitted = fitSkillBudgets(builtinSkills(), 8)
  for (const skill of fitted) {
    assert.ok(skill.maxToolCalls <= 6, skill.id)
  }
  assert.equal(fitSkillBudgets(builtinSkills(), 3)[0]?.maxToolCalls, 1)
  // 预算足够时不放大原值。
  assert.equal(
    fitSkillBudgets(builtinSkills(), 32).find((skill) => skill.id === 'read.explain')?.maxToolCalls,
    6,
  )
})

test('技能正文与触发条件长度受约束', () => {
  for (const skill of builtinSkills()) {
    assert.ok(skill.body.length <= SKILL_BODY_CHARS, skill.id)
    assert.ok(skill.trigger.length <= 60, skill.id)
    assert.ok(skill.tools.length > 0, skill.id)
    assert.ok(skill.maxToolCalls > 0, skill.id)
    assert.ok(!skill.trigger.includes('\n'), skill.id)
  }
})

test('技能注册表：id 唯一、版本从 1 起、字段可用', () => {
  const skills = builtinSkills()
  const ids = skills.map((skill) => skill.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const skill of skills) {
    assert.ok(Number.isInteger(skill.version) && skill.version >= 1, skill.id)
    assert.match(skill.id, /^[a-z]+\.[a-z-]+$/)
    assert.ok(skill.title.trim().length > 0, skill.id)
    assert.ok(skill.body.trim().length > 0, skill.id)
    assert.ok(skill.whenNotToUse.length > 0, skill.id)
  }
})

test('技能工具必须存在于组合根注册的能力目录', () => {
  const available = capabilityNames()
  for (const skill of builtinSkills()) {
    for (const name of skill.tools) {
      assert.ok(available.has(name), `${skill.id} 引用了未注册的工具 ${name}`)
    }
  }
})

test('L0 目录只含 id/title/trigger，不含工具名与正文', () => {
  const section = builtinSkillSection(builtinSkills())
  for (const skill of builtinSkills()) {
    assert.ok(section.includes(skill.id))
    assert.ok(section.includes(skill.title))
    for (const name of skill.tools) {
      assert.ok(!section.includes(name), `L0 泄漏工具名 ${name}`)
    }
    const firstStep = skill.body.split('\n').find((line) => line.trim().length > 0)
    assert.ok(firstStep)
    assert.ok(!section.includes(firstStep), `L0 泄漏正文：${skill.id}`)
  }
  assert.ok(!section.includes('[技能已加载]'))
})

test('skill_load：未知 id 给出 INVALID_INPUT 与可用列表', async () => {
  const runtime: SkillRuntime = {}
  const [load] = createSkillTools(builtinSkills(), runtime)
  assert.equal(load?.name, SKILL_LOAD_TOOL)
  const result = (await load?.execute(
    { id: 'nope' },
    { signal: new AbortController().signal },
  )) as {
    ok: boolean
    error?: { code: string; message: string }
  }
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'INVALID_INPUT')
  assert.ok(result.error?.message.includes('read.explain'))
  assert.equal(runtime.active, undefined)
})

test('skill_load：成功激活白名单与预算，切换后重置', async () => {
  const runtime: SkillRuntime = {}
  const [load] = createSkillTools(builtinSkills(), runtime)
  const signal = new AbortController().signal
  const first = (await load?.execute({ id: 'read.explain' }, { signal })) as {
    ok: boolean
    body: string
  }
  assert.equal(first.ok, true)
  assert.ok(first.body.startsWith('[技能已加载]'))
  assert.equal(runtime.active?.id, 'read.explain')
  assert.equal(runtime.active?.used, 0)

  runtime.active!.used = 5
  await load?.execute({ id: 'study.review' }, { signal })
  assert.equal(runtime.active?.id, 'study.review')
  assert.equal(runtime.active?.used, 0)
})

test('策略：未激活时全部放行且保留权限', async () => {
  const runtime: SkillRuntime = {}
  const tools = applySkillPolicy([tool('search_text'), tool('save_note', 'write')], runtime)
  assert.equal(tools[0]?.permission, 'read')
  assert.equal(tools[1]?.permission, 'write')
  const result = await tools[1]?.execute({}, { signal: new AbortController().signal })
  assert.deepEqual(result, { ok: true, name: 'save_note' })
})

test('策略：白名单外拒绝，预算耗尽拒绝，skill_load 始终放行', async () => {
  const runtime: SkillRuntime = {
    active: { id: 'read.explain', tools: ['search_text'], maxToolCalls: 2, used: 0 },
  }
  const tools = applySkillPolicy(
    [tool('search_text'), tool('save_note'), tool(SKILL_LOAD_TOOL)],
    runtime,
  )
  const signal = new AbortController().signal

  const denied = (await tools[1]?.execute({}, { signal })) as {
    ok: boolean
    error?: { message: string }
  }
  assert.equal(denied.ok, false)
  assert.ok(denied.error?.message.includes('read.explain'))
  // 越界调用不消耗技能预算，也不改变已用次数。
  assert.equal(runtime.active?.used, 0)

  const allowed = (await tools[0]?.execute({}, { signal })) as { ok: boolean }
  assert.equal(allowed.ok, true)
  assert.equal(runtime.active?.used, 1)

  await tools[0]?.execute({}, { signal })
  const exhausted = (await tools[0]?.execute({}, { signal })) as {
    ok: boolean
    error?: { message: string }
  }
  assert.equal(exhausted.ok, false)
  assert.ok(exhausted.error?.message.includes('上限'))

  const loadResult = (await tools[2]?.execute({}, { signal })) as { ok: boolean }
  assert.equal(loadResult.ok, true)
})

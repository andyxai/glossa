import type { ToolExecutor } from '../events.ts'
import type { BuiltinSkill, SkillRuntime } from './types.ts'

export const SKILL_LOAD_TOOL = 'skill_load'
export const SKILL_BODY_CHARS = 1600

const failure = (code: string, message: string) => ({
  ok: false,
  error: { code, message, retryable: false },
})

/**
 * skill_load：唯一的技能入口。
 *
 * 只认内置技能 id；返回正文并激活运行时约束（工具白名单 + 调用预算）。
 * 正文走工具结果而不是系统提示：不改变稳定前缀，也不进入会话落库边界。
 */
export function createSkillTools(
  skills: ReadonlyArray<BuiltinSkill>,
  runtime: SkillRuntime,
): ToolExecutor[] {
  const byId = new Map(skills.map((skill) => [skill.id, skill]))
  return [
    {
      name: SKILL_LOAD_TOOL,
      description: [
        '做什么：加载内置技能的分步流程。',
        '何时用：用户请求命中某个内置技能的触发条件时，先加载再执行。',
        '何时不用：普通问答、或已有足够材料直接回答时不要加载。',
      ].join(''),
      permission: 'read',
      timeoutMs: 5_000,
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            enum: skills.map((skill) => skill.id),
            description: '内置技能 id',
          },
        },
        required: ['id'],
        additionalProperties: false,
      },
      async execute(args) {
        const id = typeof args.id === 'string' ? args.id : ''
        const skill = byId.get(id)
        if (!skill) {
          return failure(
            'INVALID_INPUT',
            `未知技能 id：${id || '(空)'}。可用：${skills.map((item) => item.id).join('、')}`,
          )
        }
        runtime.active = {
          id: skill.id,
          tools: [...skill.tools],
          maxToolCalls: skill.maxToolCalls,
          used: 0,
        }
        const body =
          skill.body.length > SKILL_BODY_CHARS
            ? `${skill.body.slice(0, SKILL_BODY_CHARS - 1)}…`
            : skill.body
        return {
          ok: true,
          id: skill.id,
          title: skill.title,
          version: skill.version,
          tools: skill.tools,
          maxToolCalls: skill.maxToolCalls,
          body: `[技能已加载] 以下步骤立即生效，按顺序执行。\n\n${body}`,
        }
      },
    },
  ]
}

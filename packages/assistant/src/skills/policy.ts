import type { ToolExecutor } from '../events.ts'
import { SKILL_LOAD_TOOL } from './loader.ts'
import type { SkillRuntime } from './types.ts'

const failure = (message: string) => ({
  ok: false,
  error: { code: 'FORBIDDEN', message, retryable: false },
})

/**
 * 技能运行时约束：白名单 + 工具调用预算。
 *
 * 未激活任何技能时行为与 v1 完全一致（全部工具可用）；
 * skill_load 始终放行，保证能切换技能。
 */
export function applySkillPolicy(
  tools: ReadonlyArray<ToolExecutor>,
  runtime: SkillRuntime,
): ToolExecutor[] {
  return tools.map((tool) => ({
    ...tool,
    async execute(args, context) {
      const active = runtime.active
      if (!active || tool.name === SKILL_LOAD_TOOL) {
        return tool.execute(args, context)
      }
      if (!active.tools.includes(tool.name)) {
        return failure(
          `当前技能 ${active.id} 只允许：${active.tools.join('、')}；如需其他能力，请先说明原因或结束本技能。`,
        )
      }
      if (active.used >= active.maxToolCalls) {
        return failure(`本技能工具调用已达上限 ${active.maxToolCalls}，请基于已有材料作答。`)
      }
      active.used += 1
      return tool.execute(args, context)
    },
  }))
}

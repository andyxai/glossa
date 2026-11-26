import type { BuiltinSkill } from './types.ts'

/**
 * 技能预算要落在单次运行的步数内：一次 skill_load + 若干工具轮次 + 最终回答。
 *
 * 默认 maxSteps=8，而注册表里最长技能允许 8 次工具调用；不收敛时
 * 模型会在工具额度用完前先撞上 max_steps，拿不到回答。
 */
export const SKILL_STEP_RESERVE = 2

export function fitSkillBudgets(
  skills: ReadonlyArray<BuiltinSkill>,
  stepBudget: number,
): BuiltinSkill[] {
  const maxToolCalls = Math.max(1, Math.floor(stepBudget) - SKILL_STEP_RESERVE)
  return skills.map((skill) =>
    skill.maxToolCalls <= maxToolCalls ? skill : { ...skill, maxToolCalls },
  )
}

/**
 * 技能 L0：只放名称与触发条件。
 *
 * 工具名只在 `skill_load` 的 L1 返回，避免目录占用前缀预算；
 * 进系统提示的稳定前缀，不随单轮内容变化；正文只在 skill_load 后出现。
 * 每条 ≤80 字符，超出预算整体丢弃并注明数量。
 */
export const SKILL_LINE_CHARS = 80
export const SKILL_SECTION_CHARS = 600

export function builtinSkillSection(
  skills: ReadonlyArray<BuiltinSkill>,
  options: { maxChars?: number; availableTools?: Iterable<string> } = {},
): string {
  if (skills.length === 0) return ''
  // 只列工具齐全的技能：缺写审批时「知识整理」不该出现在提示词里。
  const available = options.availableTools ? new Set(options.availableTools) : undefined
  const usable = available
    ? skills.filter((skill) => skill.tools.every((name) => available.has(name)))
    : skills
  if (usable.length === 0) return ''
  const budget = options.maxChars ?? SKILL_SECTION_CHARS
  const header = [
    '[内置技能]',
    '匹配触发条件时，先调用 skill_load 加载步骤，再开始执行；未加载不要臆测流程。',
  ].join('\n')
  const kept: string[] = []
  let used = header.length
  for (const skill of usable) {
    let line = `- ${skill.id} ${skill.title}：${skill.trigger}`
    if (line.length > SKILL_LINE_CHARS) {
      line = `${line.slice(0, SKILL_LINE_CHARS - 1)}…`
    }
    if (used + line.length + 1 > budget) break
    kept.push(line)
    used += line.length + 1
  }
  if (kept.length === 0) return ''
  const omitted = usable.length - kept.length
  return [header, ...kept, omitted > 0 ? `（另有 ${omitted} 个技能因篇幅省略。）` : '']
    .filter(Boolean)
    .join('\n')
}

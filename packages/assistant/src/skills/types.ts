/**
 * 内置技能契约。
 *
 * 与插件技能的区别：内置技能随包发布、由宿主校验，可以真正驱动执行流程；
 * 插件技能仍然只作参考（见 packages/core/src/catalog.ts 的插件技能段）。
 */

export interface BuiltinSkill {
  /** 稳定 id，同时用作 skill_load 的参数值。 */
  id: string
  /** 正文或步骤变化时递增，便于 trace 归因。 */
  version: number
  title: string
  /** 只写「什么时候用」，不写步骤摘要。 */
  trigger: string
  whenNotToUse: string[]
  /** 允许调用的工具名白名单；加载时再与实际工具表求交。 */
  tools: string[]
  /** 本技能工具调用上限，防止在单一技能里打转。 */
  maxToolCalls: number
  /** markdown 步骤；只写怎么做，不写背景科普。 */
  body: string
}

export interface SkillRuntime {
  active?: {
    id: string
    tools: string[]
    maxToolCalls: number
    used: number
  }
}

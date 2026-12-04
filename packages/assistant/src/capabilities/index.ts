import {
  GENERATED_QUIZ_SCHEMA,
  QUIZ_PROMPT_VERSION,
  SHORT_ANSWER_GRADE_SCHEMA,
  GRADE_PROMPT_VERSION,
  type JsonSchema,
} from '@glossa/learning'
import type { AssistantRunScope, ToolPermission } from '../events.ts'

// 能力 descriptor：框架无关的能力契约（设计 §5.1）。
// 纯内核在 @glossa/learning（quiz/contracts、quiz/grade）；这里只声明「模型能调什么」。
// 本波不接 bindTools / createAgent —— 路由装配随模型层迁移（G0/G1 后）再做。
// role 用能力层字面量承载设计意图（practice.generate / practice.grade）；
// 模型层 ModelRole 目前仅 chat.main/fast，补齐角色后再做 descriptor.role → ModelRole 映射。

export type CapabilityRole = 'practice.generate' | 'practice.grade'
export type CapabilityTask = 'quiz' | 'grade'

export interface CapabilityDescriptor {
  name: string
  description: string
  permission: ToolPermission
  /** 账本归类，与 GatewayRequest.task 对齐。 */
  task: CapabilityTask
  /** 目标模型角色；待模型层补齐后映射到 ModelRole。 */
  role: CapabilityRole
  /** 复用 learning 提示词版本，内核升级时同步。 */
  schemaVersion: number
  scope: AssistantRunScope[]
  /** 模型调用时提供的入参 JSON Schema；书本材料由执行器从知识库取，不由模型给。 */
  parameters: Record<string, unknown>
  /** 内核产出 JSON Schema（learning 共享）。 */
  outputSchema: JsonSchema
  whenToUse: string
}

export const quizCapability: CapabilityDescriptor = {
  name: 'quiz.generate',
  description: '围绕一个概念生成练习题（单选/简答/总结），含评分要点与来源锚点。',
  permission: 'read',
  task: 'quiz',
  role: 'practice.generate',
  schemaVersion: QUIZ_PROMPT_VERSION,
  scope: ['chapter', 'book'],
  parameters: {
    type: 'object',
    required: ['conceptName', 'count'],
    properties: {
      conceptName: { type: 'string', minLength: 1, maxLength: 200, description: '要考察的概念名' },
      entityId: { type: 'string', description: '知识实体 id；缺省按概念名检索' },
      count: { type: 'integer', minimum: 1, maximum: 10, description: '出题数量' },
      difficulty: {
        type: 'string',
        enum: ['easy', 'standard', 'hard'],
        description: '难度，缺省 standard',
      },
      includeSummary: { type: 'boolean', description: '章末关卡需要一道总结题时置真' },
    },
  },
  outputSchema: GENERATED_QUIZ_SCHEMA,
  whenToUse: '用户想练习/自测某个概念，或章末需要关卡题时调用；不要用于直接讲解。',
}

export const gradeCapability: CapabilityDescriptor = {
  name: 'quiz.grade',
  description: '按评分要点判简答题作答的命中/遗漏/多余，不给单一总分。',
  permission: 'read',
  task: 'grade',
  role: 'practice.grade',
  schemaVersion: GRADE_PROMPT_VERSION,
  scope: ['paragraph', 'chapter', 'book'],
  parameters: {
    type: 'object',
    required: ['stem', 'rubric', 'answer'],
    properties: {
      stem: { type: 'string', minLength: 1, maxLength: 400, description: '题干' },
      rubric: {
        type: 'array',
        minItems: 1,
        maxItems: 8,
        items: { type: 'string', minLength: 1, maxLength: 300 },
        description: '评分要点；hits/missed 只能逐字复制这些要点',
      },
      answer: { type: 'string', minLength: 1, maxLength: 4000, description: '学生作答' },
    },
  },
  outputSchema: SHORT_ANSWER_GRADE_SCHEMA,
  whenToUse: '需要评判简答题作答覆盖度时调用；费曼维度评分亦复用此内核。',
}

export const CAPABILITY_DESCRIPTORS: readonly CapabilityDescriptor[] = [
  quizCapability,
  gradeCapability,
]

export function capabilityByName(name: string): CapabilityDescriptor | undefined {
  return CAPABILITY_DESCRIPTORS.find((descriptor) => descriptor.name === name)
}

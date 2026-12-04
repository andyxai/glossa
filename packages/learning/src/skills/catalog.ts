/**
 * 内置学习技能索引：命令面板只读这里的轻量索引，提示词正文按需加载。
 *
 * 技能只是提示词模板，不新增权限；写操作仍走助手的确认与审计。
 */

export type LearningSkillId =
  'quiz' | 'feynman' | 'socratic' | 'talk' | 'outline' | 'comparison' | 'reading_group'

export type LearningSkillKind = 'practice' | 'output'

export interface SkillIndexEntry {
  id: LearningSkillId
  name: string
  description: string
  keywords: string[]
  kind: LearningSkillKind
}

export interface LearningSkill extends SkillIndexEntry {
  /** 系统提示；产物类技能都要求把材料当数据。 */
  system: string
  /** 用户提示模板，占位符由 renderSkillPrompt 填充。 */
  prompt: string
}

export interface SkillVars {
  bookTitle?: string
  conceptName?: string
  definition?: string
  points?: readonly string[]
  notes?: string
  draft?: string
}

export const SKILL_INDEX: readonly SkillIndexEntry[] = [
  {
    id: 'quiz',
    name: '考我',
    description: '围绕当前概念出几道检验题，错题跳回原文',
    keywords: ['quiz', 'test', '考', '测', '出题', '检验'],
    kind: 'practice',
  },
  {
    id: 'feynman',
    name: '讲一遍',
    description: '用费曼五维讲清概念，评分后写入掌握度证据',
    keywords: ['feynman', 'explain', '费曼', '讲述', '讲一遍', '复述'],
    kind: 'practice',
  },
  {
    id: 'socratic',
    name: '苏格拉底',
    description: '三轮追问把推理一步步问出来',
    keywords: ['socratic', 'question', '苏格拉底', '追问', '引导'],
    kind: 'practice',
  },
  {
    id: 'talk',
    name: '生成讲稿',
    description: '把一本书或一个主题整理成可直接讲的稿子',
    keywords: ['talk', 'script', '讲稿', '演讲稿', '分享'],
    kind: 'output',
  },
  {
    id: 'outline',
    name: '文章大纲',
    description: '按书里的论证结构生成一篇文章大纲',
    keywords: ['outline', 'article', '大纲', '文章', '写作'],
    kind: 'output',
  },
  {
    id: 'comparison',
    name: '观点对照表',
    description: '对照不同章节或不同书的观点，标出共识与冲突',
    keywords: ['comparison', 'contrast', '对照', '对比', '异同'],
    kind: 'output',
  },
  {
    id: 'reading_group',
    name: '读书会提纲',
    description: '生成一次读书会的讨论提纲与问题清单',
    keywords: ['reading group', 'book club', '读书会', '讨论', '提纲'],
    kind: 'output',
  },
]

export const isLearningSkillId = (value: string): value is LearningSkillId =>
  SKILL_INDEX.some((entry) => entry.id === value)

export const skillById = (id: LearningSkillId): SkillIndexEntry | undefined =>
  SKILL_INDEX.find((entry) => entry.id === id)

/** 提示词正文与索引分开，命令面板打开时不需要把模板全加载进来。 */
export const loadSkill = async (id: LearningSkillId): Promise<LearningSkill> => {
  const module = await import('./entries.ts')
  const skill = module.SKILLS[id]
  if (!skill) throw new Error(`未知的学习技能：${id}`)
  return skill
}

const fill = (template: string, vars: SkillVars): string =>
  template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    if (key === 'points') return (vars.points ?? []).map((point) => `- ${point}`).join('\n')
    const value = vars[key as keyof SkillVars]
    if (Array.isArray(value)) return value.join('、')
    return typeof value === 'string' ? value : ''
  })

export const renderSkillPrompt = (skill: LearningSkill, vars: SkillVars): string => {
  const prompt = fill(skill.prompt, vars).trim()
  if (!prompt) throw new Error('技能提示词为空')
  return prompt
}

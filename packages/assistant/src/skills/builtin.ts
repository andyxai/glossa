import type { BuiltinSkill } from './types.ts'

/**
 * 首批内置技能：只编排已有工具，不新增执行通道。
 *
 * body 约束：≤1600 字符，5–8 步，写判断条件、停止条件与失败退路；
 * trigger 只写触发场景，避免模型照着描述跳过正文。
 */
export const BUILTIN_SKILLS: BuiltinSkill[] = [
  {
    id: 'read.explain',
    version: 1,
    title: '精读讲解',
    trigger: '用户要求解释某段、某章的概念、论证或写作意图时',
    whenNotToUse: ['用户只要求翻译整段文字', '用户只要求摘抄或定位原文'],
    tools: ['search_text', 'get_context', 'read_wiki', 'lookup_concept'],
    maxToolCalls: 6,
    body: [
      '## 精读讲解',
      '1. 先确认范围：有选区就讲选区；没选区先问「讲哪一段/哪一章」，不要自行扩大。',
      '2. 用 get_context 取选中段落的上下文；定位不到时再用 search_text（1–3 个关键词）。',
      '3. 概念有 wiki 页就用 read_wiki 补背景；没有就用 lookup_concept 查已有概念，避免自造定义。',
      '4. 停止条件：拿到 2–3 处原文 + 一个可靠定义就够。不要为同一问题反复换关键词检索。',
      '5. 输出顺序：一句话结论 → 分点解释（每点对应一处原文）→ 原样引用 CFI。',
      '6. 检索失败或没有把握时直接说「未找到/不确定」，不要用常识补成书里的观点。',
      '7. 结尾最多给一个深入方向，不要罗列一堆相关问题。',
    ].join('\n'),
  },
  {
    id: 'book.overview',
    version: 1,
    title: '全书速览',
    trigger: '用户要求全书或多章速览、章节地图、阅读路径时',
    whenNotToUse: ['用户只问某一章的具体内容', '用户要求逐段精读'],
    tools: ['book_chapters', 'search_text', 'read_wiki'],
    maxToolCalls: 6,
    body: [
      '## 全书速览',
      '1. 先用 book_chapters 拿章节列表，确认范围是全书还是某几章。',
      '2. 超过 5 章时，先给「地图」（每章一句话），再问用户想深入哪一章，不要一次讲完。',
      '3. 有书级 wiki 时优先 read_wiki，避免用检索拼摘要。',
      '4. 需要举例时，每章最多用 search_text 取 1 条代表句；预算用完就停止。',
      '5. 输出：章节结构 + 3 个贯穿主题 + 一条建议阅读路径。',
      '6. 不要逐章复述正文；没有检索到的章节只写标题和推测范围，并标注「未展开」。',
    ].join('\n'),
  },
  {
    id: 'knowledge.organize',
    version: 1,
    title: '知识整理',
    trigger: '用户要求整理成概念卡、笔记或更新 wiki 时',
    whenNotToUse: ['用户只是口头提问、没有落库要求', '用户要求删除已有知识条目'],
    tools: ['read_wiki', 'lookup_concept', 'create_concept_card', 'save_note', 'update_wiki'],
    maxToolCalls: 8,
    body: [
      '## 知识整理',
      '1. 先确认产出物：概念卡 / 笔记 / wiki 更新，三选一，不要一次全做。',
      '2. 先用 read_wiki 或 lookup_concept 查已有内容，避免重复建条目。',
      '3. 写入前先给 3–5 条草案要点，等用户确认再落库。',
      '4. 调用写工具时，id 只用本轮工具刚返回的值；拿不到就传名称让工具解析，不要编造。',
      '5. 写操作需要用户审批；被拒绝就停下，不要换个工具绕过去。',
      '6. 结束后回报：创建/更新了哪些条目，并给可回看的入口。',
    ].join('\n'),
  },
  {
    id: 'study.review',
    version: 1,
    title: '复习规划',
    trigger: '用户要求制定复习计划或把内容加入复习时',
    whenNotToUse: ['用户要求解释概念本身', '用户要求生成测验题'],
    tools: ['lookup_concept', 'add_to_review', 'search_annotations'],
    maxToolCalls: 5,
    body: [
      '## 复习规划',
      '1. 先用 lookup_concept 或 search_annotations 找薄弱项，不要凭印象列清单。',
      '2. 选 3–7 个条目，按「低掌握度 + 近期出现过」排序。',
      '3. 把清单给用户确认，同意后再逐条 add_to_review。',
      '4. 回报每条的下次复习时间；失败条目单独列出，不假装成功。',
      '5. 没有明显薄弱项时，建议做一次自测或复述，不要硬凑复习清单。',
    ].join('\n'),
  },
]

export const builtinSkills = (): BuiltinSkill[] => BUILTIN_SKILLS

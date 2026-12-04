/**
 * 读后理解地图：只汇报掌握度与复习状态，不给伪总分。
 * 输出是给人回看的 Markdown，统计口径与学习页、图谱一致。
 */

export interface UnderstandingConcept {
  name: string
  value: number | null
  confidence: number
  state: string
}

export interface UnderstandingDue {
  name: string
  dueAt: number
}

export interface UnderstandingMapInput {
  bookTitle: string
  date: string
  mastered: number
  solid: number
  learning: number
  weak: number
  untested: number
  dueToday: number
  weakConcepts: readonly UnderstandingConcept[]
  dueItems: readonly UnderstandingDue[]
  untestedNames: readonly string[]
}

const formatDate = (millis: number): string => new Date(millis).toISOString().slice(0, 10)

export function renderUnderstandingMap(input: UnderstandingMapInput): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error('日期必须是 YYYY-MM-DD')
  const weak = input.weakConcepts.length
    ? input.weakConcepts.map(
        (item) =>
          `- ${item.name}：${Math.round(item.value ?? 0)} 分，置信度 ${item.confidence.toFixed(2)}`,
      )
    : ['- （暂无）']
  const due = input.dueItems.length
    ? input.dueItems.map((item) => `- ${item.name}（到期 ${formatDate(item.dueAt)}）`)
    : ['- （暂无）']
  const untested = input.untestedNames.length
    ? input.untestedNames.map((name) => `- ${name}`)
    : ['- （暂无）']
  return [
    `# 读后理解地图：${input.bookTitle}`,
    '',
    `- 日期：${input.date}`,
    '',
    '## 概览',
    '',
    '| 状态 | 概念数 |',
    '| --- | --- |',
    `| 已掌握 | ${input.mastered} |`,
    `| 较扎实 | ${input.solid} |`,
    `| 在学 | ${input.learning} |`,
    `| 有漏洞 | ${input.weak} |`,
    `| 未检验 | ${input.untested} |`,
    `| 今日待复习 | ${input.dueToday} |`,
    '',
    '## 有漏洞的概念',
    '',
    ...weak,
    '',
    '## 待复习',
    '',
    ...due,
    '',
    '## 还没检验过的概念',
    '',
    ...untested,
    '',
    '> 掌握度只由作答、讲述与复习证据聚合；没有证据显示为「未检验」，不是 0 分。',
  ].join('\n')
}

/**
 * 问答图的规则判断与提示拼装。
 *
 * 是否检索用规则决定，不让模型做「意图识别」：
 * 明确的寒暄、致谢、继续、纯操作类问题不检索；其余书内问题默认检索。
 */
import type { CitationPassage } from '../../context/citations.ts'
import { wrapUntrusted } from '../../injection.ts'
import type { ChatScope } from './state.ts'

const META_PATTERNS: RegExp[] = [
  /^(你好|您好|嗨|hi|hello|在吗|谢谢|多谢|辛苦了|好的|好|嗯|ok)[\s!！。.？?]*$/i,
  /^(继续|接着|然后呢|还有呢|再说说|详细点|展开讲讲)[\s!！。.？?]*$/,
  /^(你是谁|你叫什么|你能做什么|怎么用|如何使用|帮助|help)[\s?？。.!！]*$/i,
]

export function shouldRecall(query: string, scope: ChatScope, bookId?: string): boolean {
  const text = query.trim()
  if (!text) return false
  // 全库范围不需要 bookId；书内范围必须有具体书。
  if (!bookId && scope !== 'library') return false
  return !META_PATTERNS.some((pattern) => pattern.test(text))
}

export interface RecallBlockInput {
  passages: readonly CitationPassage[]
  retrievalMode?: 'hybrid' | 'keyword' | 'wiki'
  wikiDigest?: { title?: string; text: string; path?: string }
}

/**
 * 把片段拼进系统提示。片段一律包成 untrusted，编号供模型引用。
 */
export function buildRecallBlock(input: RecallBlockInput): string {
  const parts: string[] = []
  if (input.wikiDigest?.text.trim()) {
    const title = input.wikiDigest.title ?? input.wikiDigest.path ?? '知识页'
    parts.push(`知识页摘要（${title}）：\n${wrapUntrusted(input.wikiDigest.text, 'wiki')}`)
  }
  if (input.passages.length > 0) {
    const body = input.passages
      .map((passage) => {
        // 跨书召回时书名是判断归属的关键，书内召回也带着更精确的页/章标题。
        const title = passage.title ? `${passage.title} ` : ''
        const cfi = passage.cfi ? `cfi=${passage.cfi} ` : ''
        return `[${passage.label}] ${title}${cfi}${wrapUntrusted(passage.text, 'book')}`
      })
      .join('\n\n')
    parts.push(`可用片段：\n${body}`)
    parts.push(
      '回答事实性问题时，在句末用 [S1]、[S2] 标注依据；只使用上面存在的编号，不要编造编号。',
    )
    parts.push(
      '引用上面的片段时用 [S] 编号。检索工具另外返回、上面片段里没有的内容，标出处时直接写它的 cfi，不要另编编号。',
    )
    parts.push(
      '编号要和句子真正对应：尽量沿用片段里的措辞或直接引用短句，一句话综合多条片段时选最直接的一条；对不上就不要标。',
    )
  } else {
    parts.push(
      '本轮没有检索到可用片段；没有依据时请明确说「当前范围没有检索到依据」，不要编造引用。',
    )
  }
  return parts.join('\n\n')
}

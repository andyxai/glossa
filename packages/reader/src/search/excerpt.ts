import type { SearchExcerpt } from '../index.ts'

const CONTEXT_LENGTH = 50

const normalize = (value: string): string => value.replace(/\s+/g, ' ')

export const makeSearchExcerpt = (text: string, start: number, end: number): SearchExcerpt => {
  const preStart = Math.max(0, start - CONTEXT_LENGTH)
  const pre = normalize(text.slice(preStart, start)).replace(/^\s+/, '')
  const postEnd = Math.min(text.length, end + CONTEXT_LENGTH)
  const post = normalize(text.slice(end, postEnd)).replace(/\s+$/, '')
  return {
    pre: `${preStart > 0 ? '…' : ''}${pre}`,
    match: normalize(text.slice(start, end)),
    post: `${post}${postEnd < text.length ? '…' : ''}`,
  }
}

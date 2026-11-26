/**
 * 题目与章节骨架记录的失效判定（S5 传播链的纯函数部分）。
 *
 * 题目只是缓存：正文变了记录变 stale/升版本，旧题要么复核要么退场。
 * 没有记录 id 的旧题保持现状，不因缺字段被误杀。
 */
export type RecordLinkIssue =
  'ok' | 'record_missing' | 'record_stale' | 'version_advanced' | 'key_point_missing'

export interface QuestionRecordLink {
  recordId?: string | null
  recordVersion?: number | null
  keyPointId?: string | null
  sourceCfis: readonly string[]
}

export interface RecordKeyPointRef {
  id: string
  cfi?: string | null
}

export interface ChapterRecordRef {
  id: string
  recordVersion: number
  status: 'uncompiled' | 'partial' | 'complete' | 'skipped' | 'stale'
  keyPoints: readonly RecordKeyPointRef[]
}

export interface RecordLinkCheck {
  ok: boolean
  issue: RecordLinkIssue
}

export function checkQuestionRecord(
  link: QuestionRecordLink,
  record: ChapterRecordRef | null,
): RecordLinkCheck {
  if (!link.recordId) return { ok: true, issue: 'ok' }
  if (!record || record.id !== link.recordId) {
    return { ok: false, issue: 'record_missing' }
  }
  if (record.status !== 'complete' && record.status !== 'partial') {
    return { ok: false, issue: 'record_stale' }
  }
  if (link.recordVersion != null && record.recordVersion > link.recordVersion) {
    return { ok: false, issue: 'version_advanced' }
  }
  if (link.keyPointId) {
    const keyPoint = record.keyPoints.find((item) => item.id === link.keyPointId)
    if (!keyPoint) {
      // 重编后关键点 id 变了：来源锚点仍能对上就继续用，否则退场。
      const anchored = record.keyPoints.some(
        (item) => item.cfi && link.sourceCfis.includes(item.cfi),
      )
      return anchored ? { ok: true, issue: 'ok' } : { ok: false, issue: 'key_point_missing' }
    }
  }
  return { ok: true, issue: 'ok' }
}

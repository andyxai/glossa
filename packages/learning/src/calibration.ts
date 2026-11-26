/**
 * 把握度校准（LQ-9）：预测三档 → 分桶正确率。
 * 样本不足时只报 insufficient，不给「高估/低估」结论。
 */

export type ConfidenceBucket = '0.9' | '0.6' | '0.3'

export const CONFIDENCE_CHOICES: ReadonlyArray<{
  value: number
  bucket: ConfidenceBucket
  label: string
}> = [
  { value: 0.9, bucket: '0.9', label: '有把握' },
  { value: 0.6, bucket: '0.6', label: '一般' },
  { value: 0.3, bucket: '0.3', label: '在猜' },
] as const

/** 单桶最少样本数；低于此值不下结论。 */
export const CONFIDENCE_MIN_SAMPLES = 5

/** 分桶边界：≥0.8 高，≥0.45 中，其余低。 */
export const bucketOf = (predicted: number): ConfidenceBucket => {
  if (!Number.isFinite(predicted)) return '0.3'
  if (predicted >= 0.8) return '0.9'
  if (predicted >= 0.45) return '0.6'
  return '0.3'
}

const BUCKET_VALUE: Record<ConfidenceBucket, number> = { '0.9': 0.9, '0.6': 0.6, '0.3': 0.3 }

export type CalibrationVerdict = 'over' | 'under' | 'accurate'

/** 预测 ≥0.8 且答错 → 高估；预测 ≤0.35 且答对 → 低估；其余基本准。 */
export const calibrationVerdict = (predicted: number, correct: boolean): CalibrationVerdict => {
  if (predicted >= 0.8 && !correct) return 'over'
  if (predicted <= 0.35 && correct) return 'under'
  return 'accurate'
}

export interface CalibrationSample {
  predicted: number
  correct: boolean
}

export interface CalibrationBucketRow {
  bucket: ConfidenceBucket
  predicted: number
  samples: number
  correct: number
  accuracy: number | null
  sufficient: boolean
}

export interface CalibrationSummary {
  buckets: CalibrationBucketRow[]
  samples: number
  /** 全库/本书样本不足 5 条时不给结论。 */
  insufficient: boolean
  overconfident: number
  underconfident: number
  accurate: number
}

export const summarizeCalibration = (
  samples: CalibrationSample[],
  minSamples: number = CONFIDENCE_MIN_SAMPLES,
): CalibrationSummary => {
  const tally: Record<ConfidenceBucket, { samples: number; correct: number }> = {
    '0.9': { samples: 0, correct: 0 },
    '0.6': { samples: 0, correct: 0 },
    '0.3': { samples: 0, correct: 0 },
  }
  let overconfident = 0
  let underconfident = 0
  let accurate = 0
  for (const sample of samples) {
    if (!Number.isFinite(sample.predicted)) continue
    const bucket = bucketOf(sample.predicted)
    tally[bucket].samples += 1
    if (sample.correct) tally[bucket].correct += 1
    const verdict = calibrationVerdict(sample.predicted, sample.correct)
    if (verdict === 'over') overconfident += 1
    else if (verdict === 'under') underconfident += 1
    else accurate += 1
  }
  const buckets: CalibrationBucketRow[] = (['0.9', '0.6', '0.3'] as ConfidenceBucket[]).map(
    (bucket) => {
      const entry = tally[bucket]
      return {
        bucket,
        predicted: BUCKET_VALUE[bucket],
        samples: entry.samples,
        correct: entry.correct,
        // 样本不足时不给正确率，避免「100% 正确」的伪结论。
        accuracy: entry.samples >= minSamples ? entry.correct / entry.samples : null,
        sufficient: entry.samples >= minSamples,
      }
    },
  )
  const total = buckets.reduce((sum, row) => sum + row.samples, 0)
  return {
    buckets,
    samples: total,
    insufficient: total < minSamples,
    overconfident,
    underconfident,
    accurate,
  }
}

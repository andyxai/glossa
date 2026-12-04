import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CONFIDENCE_MIN_SAMPLES,
  bucketOf,
  calibrationVerdict,
  summarizeCalibration,
  type CalibrationSample,
} from './calibration.ts'

test('bucket_boundaries_map_to_three_levels', () => {
  assert.equal(CONFIDENCE_MIN_SAMPLES, 5)
  assert.equal(bucketOf(0.9), '0.9')
  assert.equal(bucketOf(0.8), '0.9')
  assert.equal(bucketOf(0.6), '0.6')
  assert.equal(bucketOf(0.45), '0.6')
  assert.equal(bucketOf(0.3), '0.3')
  assert.equal(bucketOf(0.35), '0.3')
  assert.equal(bucketOf(Number.NaN), '0.3')
})

test('verdict_matches_design_thresholds', () => {
  assert.equal(calibrationVerdict(0.9, false), 'over')
  assert.equal(calibrationVerdict(0.3, true), 'under')
  assert.equal(calibrationVerdict(0.6, true), 'accurate')
  assert.equal(calibrationVerdict(0.6, false), 'accurate')
  assert.equal(calibrationVerdict(0.9, true), 'accurate')
})

test('insufficient_samples_report_no_accuracy', () => {
  const samples: CalibrationSample[] = [
    { predicted: 0.9, correct: true },
    { predicted: 0.9, correct: false },
  ]
  const summary = summarizeCalibration(samples)
  assert.equal(summary.samples, 2)
  assert.equal(summary.insufficient, true)
  assert.equal(summary.overconfident, 1)
  assert.equal(summary.buckets[0].samples, 2)
  assert.equal(summary.buckets[0].accuracy, null)
  assert.equal(summary.buckets[0].sufficient, false)
})

test('enough_samples_report_bucket_accuracy', () => {
  const samples: CalibrationSample[] = [
    ...Array.from({ length: 4 }, () => ({ predicted: 0.9, correct: true })),
    { predicted: 0.9, correct: false },
    ...Array.from({ length: 5 }, () => ({ predicted: 0.3, correct: true })),
  ]
  const summary = summarizeCalibration(samples)
  assert.equal(summary.insufficient, false)
  const high = summary.buckets.find((row) => row.bucket === '0.9')
  const low = summary.buckets.find((row) => row.bucket === '0.3')
  assert.equal(high?.samples, 5)
  assert.equal(high?.accuracy, 0.8)
  assert.equal(low?.samples, 5)
  assert.equal(low?.accuracy, 1)
  assert.equal(summary.overconfident, 1)
  assert.equal(summary.underconfident, 5)
  assert.equal(summary.accurate, 4)
})

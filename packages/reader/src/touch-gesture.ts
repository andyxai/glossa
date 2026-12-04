/**
 * 触屏翻页手势的判定逻辑（借鉴 Readest fork 的采样方案）：
 * 释放速度用滑动窗口采样而非最后一个 touchmove，手指抬起前停顿则速度归零，
 * 避免「慢拖到位抬手不翻」与「抬手抖动误翻」。vendor paginator 与宿主共用。
 */

export interface FlickSample {
  x: number
  y: number
  t: number
}

export const FLICK_WINDOW_MS = 90
export const FLICK_STALE_MS = 80
export const TOUCH_TURN_MIN_DISTANCE = 10

/** 释放速度（px/ms）：取窗口内首尾样本；末样本距释放超过停顿阈值视为已停稳，返回 0。 */
export const flickVelocity = (
  samples: readonly FlickSample[],
  endT: number,
  vertical: boolean,
): number => {
  if (!samples.length) return 0
  const last = samples[samples.length - 1]
  if (endT - last.t > FLICK_STALE_MS) return 0
  const first = samples.find((s) => endT - s.t <= FLICK_WINDOW_MS) ?? last
  const dt = last.t - first.t
  if (dt <= 0) return 0
  return vertical ? (first.y - last.y) / dt : (first.x - last.x) / dt
}

/**
 * 是否值得吸附翻页：位移过最小阈值，或仍有释放速度（快速轻扫）。
 * 两者皆无说明只是点按/抖动，保持当前页，不做吸附动画。
 */
export const shouldSnapTurn = (distance: number, velocity: number): boolean =>
  Math.abs(distance) >= TOUCH_TURN_MIN_DISTANCE || Math.abs(velocity) > 0

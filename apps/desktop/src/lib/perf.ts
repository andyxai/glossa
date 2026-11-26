import { invoke } from '@tauri-apps/api/core'
import { isDesktop } from './api'

const bootAt = typeof performance === 'undefined' ? 0 : performance.now()

export const bootElapsed = (): number =>
  typeof performance === 'undefined' ? 0 : performance.now() - bootAt

export const logPerf = (kind: string, ms: number, detail?: string): void => {
  if (!isDesktop() || !Number.isFinite(ms) || ms < 0) return
  void invoke('log_perf', {
    kind,
    ms: Math.round(ms * 10) / 10,
    detail: detail ? detail.slice(0, 200) : null,
  }).catch(() => undefined)
}

/**
 * 编译预检估算：只给区间，不假装精确。
 * 系数是预检用的保守常量，实测后按 TECHNICAL T6 校准。
 */
import type { CompileDepth } from './compile-job.ts'

export interface CostEstimate {
  /** 费用以区间给出，不假装精确。 */
  minCny: number
  maxCny: number
  chapters: number
  chars: number
  etaSeconds: number
}

export interface EstimateInput {
  chapters: number
  chars: number
  depth: CompileDepth
  /** 本地模型吞吐比云端低两个数量级，且不按 token 计费。 */
  local?: boolean
}

interface DepthProfile {
  /** 抽取/关系/写作各环节的成本倍率。 */
  costFactor: number
  /** 吞吐（字/秒），deep 多轮往返更慢。 */
  charsPerSecond: number
  /** 每章固定开销（秒）。 */
  chapterOverhead: number
}

export const DEPTH_PROFILES: Record<CompileDepth, DepthProfile> = {
  quick: { costFactor: 0.55, charsPerSecond: 220, chapterOverhead: 1.2 },
  standard: { costFactor: 1, charsPerSecond: 140, chapterOverhead: 2 },
  deep: { costFactor: 1.9, charsPerSecond: 90, chapterOverhead: 3.5 },
}

/**
 * 本地实测校准：qwen3.8:27b（Ollama，开思考）编 1762 字单章耗 656 秒，
 * 套用云端系数会把 11 分钟报成 1 分钟。quick/deep 沿用云端的档位比例。
 */
export const LOCAL_DEPTH_PROFILES: Record<CompileDepth, DepthProfile> = {
  quick: { costFactor: 0, charsPerSecond: 4.4, chapterOverhead: 20 },
  standard: { costFactor: 0, charsPerSecond: 2.8, chapterOverhead: 30 },
  deep: { costFactor: 0, charsPerSecond: 1.8, chapterOverhead: 45 },
}

/** 标准档每千字的基准费用（元），覆盖抽取 + 关系 + 关系复核 + 归并 + wiki。 */
export const BASE_CNY_PER_1K_CHARS = 0.042

const round2 = (value: number): number => Math.round(value * 100) / 100

export function estimateCost(input: EstimateInput): CostEstimate {
  const chapters = Math.max(0, Math.floor(input.chapters))
  const chars = Math.max(0, Math.floor(input.chars))
  const profile = (input.local ? LOCAL_DEPTH_PROFILES : DEPTH_PROFILES)[input.depth]
  const base = (chars / 1000) * BASE_CNY_PER_1K_CHARS * profile.costFactor
  return {
    minCny: round2(base * 0.6),
    maxCny: round2(base * 1.8),
    chapters,
    chars,
    etaSeconds: Math.ceil(chars / profile.charsPerSecond + chapters * profile.chapterOverhead),
  }
}

/** 从章节字符数推导输入；hidden-flow 章节不参与编译，调用方先过滤。 */
export function estimateFromChapters(
  chapterChars: number[],
  depth: CompileDepth,
  local?: boolean,
): CostEstimate {
  return estimateCost({
    chapters: chapterChars.length,
    chars: chapterChars.reduce((sum, value) => sum + Math.max(0, value), 0),
    depth,
    ...(local === undefined ? {} : { local }),
  })
}

/** 编译任务状态机与单书串行约束；检查点只记录已完成阶段。 */

export const COMPILE_STAGES = [
  'extract',
  'chunk',
  'concepts',
  'merge',
  'relations',
  'wiki',
  'verify',
] as const

export type CompileStage = (typeof COMPILE_STAGES)[number]
export type CompileDepth = 'quick' | 'standard' | 'deep'
export type CompileState =
  'estimated' | 'queued' | 'running' | 'paused' | 'cancelled' | 'failed' | 'done'

export interface CompileJob {
  id: string
  bookId: string
  depth: CompileDepth
  state: CompileState
  stage: CompileStage | null
  completedStages: CompileStage[]
  error?: string
  updatedAt: number
}

export interface CompileJobInput {
  id: string
  bookId: string
  depth: CompileDepth
  updatedAt: number
}

export function createJob(input: CompileJobInput): CompileJob {
  return {
    id: input.id,
    bookId: input.bookId,
    depth: input.depth,
    state: 'estimated',
    stage: null,
    completedStages: [],
    updatedAt: input.updatedAt,
  }
}

const require = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(message)
}

const blockedByOther = (job: CompileJob, jobs: CompileJob[]): boolean =>
  jobs.some(
    (other) =>
      other.id !== job.id &&
      other.bookId === job.bookId &&
      (other.state === 'running' || other.state === 'paused'),
  )

export function canStart(job: CompileJob, jobs: CompileJob[]): boolean {
  if (job.state !== 'queued' && job.state !== 'estimated') return false
  return !blockedByOther(job, jobs)
}

export function startJob(job: CompileJob, jobs: CompileJob[], now: number): CompileJob {
  require(canStart(job, jobs), '同一本书已有编译任务在运行')
  const nextStage = COMPILE_STAGES.find((stage) => !job.completedStages.includes(stage)) ?? null
  return {
    ...job,
    state: 'running',
    stage: nextStage,
    error: undefined,
    updatedAt: now,
  }
}

/** 完成当前阶段并停在下一阶段起点；全部完成时 state=done。 */
export function advanceStage(job: CompileJob, now: number): CompileJob {
  require(job.state === 'running', '只有运行中的任务可以推进阶段')
  require(job.stage !== null, '任务缺少当前阶段')
  const stage = job.stage as CompileStage
  const completedStages = job.completedStages.includes(stage)
    ? job.completedStages
    : [...job.completedStages, stage]
  const index = COMPILE_STAGES.indexOf(stage)
  const nextStage = COMPILE_STAGES[index + 1] ?? null
  return {
    ...job,
    state: nextStage === null ? 'done' : 'running',
    stage: nextStage,
    completedStages,
    updatedAt: now,
  }
}

export function pauseJob(job: CompileJob, now: number): CompileJob {
  require(job.state === 'running', '只有运行中的任务可以暂停')
  return { ...job, state: 'paused', updatedAt: now }
}

export function resumeJob(job: CompileJob, jobs: CompileJob[], now: number): CompileJob {
  require(job.state === 'paused', '只有暂停的任务可以继续')
  require(!blockedByOther(job, jobs), '同一本书已有编译任务在运行')
  return { ...job, state: 'running', error: undefined, updatedAt: now }
}

export function cancelJob(job: CompileJob, now: number): CompileJob {
  require(job.state === 'estimated' ||
    job.state === 'queued' ||
    job.state === 'running' ||
    job.state === 'paused', '当前状态不可取消')
  return { ...job, state: 'cancelled', stage: job.stage, updatedAt: now }
}

export function failJob(job: CompileJob, message: string, now: number): CompileJob {
  require(job.state === 'running' || job.state === 'paused', '当前状态不可标记失败')
  return { ...job, state: 'failed', error: message, updatedAt: now }
}

export function progressOf(job: CompileJob): number {
  return job.completedStages.length / COMPILE_STAGES.length
}

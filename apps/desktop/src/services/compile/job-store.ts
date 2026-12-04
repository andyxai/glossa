import { updateCompileJob } from '../../lib/api'
import type { CompileStatus, CompileStage } from '../../lib/types'

/** Persist job progress; independent of the workflow that reports it. */
export async function updateJob(
  jobId: string,
  status: CompileStatus,
  stage: CompileStage,
  progress: number,
  checkpoint: Record<string, unknown>,
  error: string | null = null,
): Promise<void> {
  await updateCompileJob(jobId, {
    status,
    stage,
    progress,
    costActual: null,
    checkpoint,
    error,
  })
}

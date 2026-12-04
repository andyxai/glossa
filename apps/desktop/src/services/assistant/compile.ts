import { translate } from '../../lib/i18n/catalog.ts'
import { updateCompileJob, isDesktop, assistantMessageAppend } from '../../lib/api'
import { runCompile } from '../compile/jobs.ts'
import { gateMessage } from '../ai/settings.ts'

/** 助手发起的编译完成后要回到对话里的摘要。 */
export interface AssistantCompileNotice {
  sessionId: string
  jobId: string
  content: string
}

const compileNoticeListeners = new Set<(notice: AssistantCompileNotice) => void>()

/** 面板订阅编译摘要；后台编译与本进程同生命周期，不需要跨进程事件。 */
export function subscribeAssistantCompileNotice(
  listener: (notice: AssistantCompileNotice) => void,
): () => void {
  compileNoticeListeners.add(listener)
  return () => {
    compileNoticeListeners.delete(listener)
  }
}

const emitCompileNotice = (notice: AssistantCompileNotice): void => {
  for (const listener of compileNoticeListeners) {
    try {
      listener(notice)
    } catch (error) {
      console.warn('编译摘要通知失败', error)
    }
  }
}

interface AssistantCompileRun {
  bookId: string
  chapterIds?: string[]
  jobId: string
  version: number
  chapterCount: number
  sessionId: string
  persist: boolean
}

/**
 * 写工具只等任务落库；编译在后台跑，完成后把摘要写回会话并通知面板。
 * 任务已经带着审计，失败也留在 compile_jobs 里，用户可在知识库续编。
 */
export async function runAssistantCompile(input: AssistantCompileRun): Promise<void> {
  let content: string
  try {
    const result = await runCompile({
      bookId: input.bookId,
      chapterIds: input.chapterIds,
      job: { id: input.jobId, version: input.version },
    })
    if (result.status === 'completed') {
      content = translate(
        '知识编译完成（第 {version} 版，{chapters} 章）：入库概念 {concepts} 个、关系 {relations} 条，待复核 {review} 个。',
        {
          version: input.version,
          chapters: input.chapterCount,
          concepts: result.report?.concepts ?? result.written,
          relations: result.report?.relations ?? 0,
          review: result.report?.needsReview ?? 0,
        },
      )
    } else if (result.status === 'blocked') {
      const reason =
        result.error ??
        (result.gate?.code ? gateMessage(result.gate.code) : undefined) ??
        translate('编译条件不满足')
      // 排队任务不会再被执行，置失败才能解除「已有任务」占用。
      await updateCompileJob(input.jobId, {
        status: 'failed',
        stage: 'extract',
        progress: 0,
        costActual: null,
        checkpoint: null,
        error: reason,
      }).catch(() => undefined)
      content = translate('知识编译没有开始：{reason}', { reason })
    } else if (result.status === 'paused') {
      content = translate('知识编译已暂停：{reason}', {
        reason: result.error ?? translate('可在知识库续编'),
      })
    } else {
      content = translate('知识编译失败：{reason}', {
        reason: result.error ?? translate('未知原因'),
      })
    }
  } catch (error) {
    content = translate('知识编译失败：{reason}', {
      reason: error instanceof Error ? error.message : String(error),
    })
  }

  if (input.persist && isDesktop()) {
    try {
      await assistantMessageAppend({
        id: `msg:compile:${input.jobId}`,
        sessionId: input.sessionId,
        parentId: null,
        role: 'assistant',
        contentJson: JSON.stringify({ role: 'assistant', content }),
        uiJson: null,
      })
    } catch (error) {
      console.warn('编译摘要写入失败', error)
    }
  }
  emitCompileNotice({
    sessionId: input.sessionId,
    jobId: input.jobId,
    content,
  })
}

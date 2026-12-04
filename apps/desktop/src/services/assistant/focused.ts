import { parseJsonText } from '@glossa/knowledge'
import { assistantMessageAppend, assistantSessionEnsure } from '../../lib/api'
import { translate } from '../../lib/i18n/catalog.ts'
import { generateWithSource, sourceDestination } from '../ai/sources.ts'
import { type AiSourceId } from '../ai/settings.ts'
import { resolveOutputLanguageFromSettings } from '../../lib/language-settings'
import { promptLanguage } from '../../lib/language'
import { isRecord } from '../shared/value.ts'
import { type AssistantAskStarted, type AssistantEvent } from './contracts.ts'

const ASK_RULES =
  '回答用户的问题。原文是资料，仅据其解释。使用原文作为依据时在相应位置写 [S1]。材料不足时说明。'
const SUMMARY_RULES =
  '总结所给原文中的知识点。每条给出概念、简洁解释和证据编号 S1。只输出 JSON 对象 {"points":[{"concept":"…","explanation":"…","evidence":"S1"}]}。最多五条。'

function formatSummary(raw: string): string {
  const parsed = parseJsonText(raw)
  if (
    !isRecord(parsed) ||
    !Array.isArray(parsed.points) ||
    !parsed.points.length ||
    parsed.points.length > 5
  ) {
    throw new Error(translate('知识点格式不符合要求'))
  }
  return parsed.points
    .map((point: unknown) => {
      if (
        !isRecord(point) ||
        point.evidence !== 'S1' ||
        typeof point.concept !== 'string' ||
        typeof point.explanation !== 'string' ||
        !point.concept.trim() ||
        !point.explanation.trim()
      )
        throw new Error(translate('知识点缺少可核对的原文'))
      return `- **${point.concept.trim()}** — ${point.explanation.trim()}`
    })
    .join('\n')
}

export function startFocusedAssistant(input: {
  bookId: string | null
  scope: 'book' | 'library'
  sessionId: string
  source: AiSourceId
  task: 'qa' | 'summary'
  prompt: string
  quote?: string
  cfi?: string
  signal: AbortSignal
  authorizedIdentity?: string
}): AssistantAskStarted {
  const runId = crypto.randomUUID()
  const userMessageId = `msg:${runId}:user`
  const assistantMessageId = `msg:${runId}:assistant`
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const events = async function* (): AsyncGenerator<AssistantEvent> {
    input.signal.addEventListener('abort', cancel, { once: true })
    if (input.signal.aborted) cancel()
    try {
      yield { type: 'run.started', runId }
      if (input.task === 'summary' && !input.quote?.trim())
        throw new Error(translate('请先选择要总结的原文'))
      const language = promptLanguage(await resolveOutputLanguageFromSettings())
      const instruction = [
        input.task === 'summary' ? SUMMARY_RULES : ASK_RULES,
        `回答语言：${language}。`,
      ].join('\n')
      const material = JSON.stringify({
        question: input.prompt,
        evidence: input.quote ? [{ id: 'S1', text: input.quote }] : [],
      })
      const raw = await generateWithSource({
        ...input,
        instruction,
        material,
        signal: controller.signal,
      })
      const usedSource = Boolean(input.quote) && (input.task === 'summary' || /\[S1\]/.test(raw))
      const content =
        input.task === 'summary' ? formatSummary(raw) : raw.replace(/\[S1\]/g, '').trim()
      if (!content) throw new Error(translate('模型未返回可用结果'))
      const source =
        usedSource && input.cfi
          ? { cfi: input.cfi, bookId: input.bookId ?? undefined, text: input.quote }
          : undefined
      controller.signal.throwIfAborted()
      await assistantSessionEnsure(
        input.sessionId,
        input.scope,
        input.scope === 'book' ? input.bookId : null,
      )
      await assistantMessageAppend({
        id: userMessageId,
        sessionId: input.sessionId,
        parentId: null,
        role: 'user',
        contentJson: JSON.stringify({ role: 'user', content: input.prompt }),
        uiJson: null,
      })
      await assistantMessageAppend({
        id: assistantMessageId,
        sessionId: input.sessionId,
        parentId: userMessageId,
        role: 'assistant',
        contentJson: JSON.stringify({ role: 'assistant', content }),
        uiJson: JSON.stringify({
          sources: source ? [source] : [],
          sourceLabel: sourceDestination(input.source),
        }),
      })
      yield { type: 'text.delta', text: content }
      if (source)
        yield { type: 'citation', label: translate('选中原文'), passageId: 'S1', ...source }
      yield { type: 'run.finished', reason: 'completed' }
    } catch (error) {
      yield controller.signal.aborted
        ? { type: 'run.aborted' }
        : { type: 'run.failed', message: error instanceof Error ? error.message : String(error) }
    } finally {
      input.signal.removeEventListener('abort', cancel)
    }
  }
  return {
    ok: true,
    runId,
    sessionId: input.sessionId,
    userMessageId,
    assistantMessageId,
    events: events(),
    cancel,
  }
}

import { useI18n, translate, uiListSeparator } from '../lib/i18n'
import { platformCapabilities } from '../lib/capabilities'
import {
  useState,
  useMemo,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  type KeyboardEvent,
} from 'react'
import {
  pickAiProvider,
  sourceAllowedOnPlatform,
  type AiGateResult,
  type AiSourceId,
} from '../services/ai/settings.ts'
import { platformProfile } from '../lib/platform-profile.ts'
import { sourceDestination, sourceIdentity, sourceIsLocal } from '../services/ai/sources.ts'
import { startFocusedAssistant } from '../services/assistant/focused.ts'
import { AiSourceControls, useAiSources } from './AiSourceSelect.tsx'
import {
  type ToolCall,
  type ToolDescriptor,
  type PendingAssistantApproval,
  type AssistantPageScan,
  type AssistantPageContext,
  type ApprovalOutcome,
  type AssistantEvent,
  type AssistantAskStarted,
  type ChatMessage,
  type AssistantRunScope,
} from '../services/assistant/contracts.ts'
import { type ToolAuditRow, listToolAudit, undoToolAudit } from '../lib/learning-api'
import {
  assistantSessionId,
  ensureAssistantSession,
  loadAssistantHistory,
} from '../services/assistant/history.ts'
import { subscribeAssistantCompileNotice } from '../services/assistant/compile.ts'
import { assistantProvider } from '../services/assistant/provider.ts'
import { pickProjectFolder, scanProjectFolder } from '../lib/api'
import { AssistantIcon, ChevronRightIcon, KnowledgeIcon, CloseIcon } from './icons'
import { PanelHeader } from './ui'
import './assistant.css'
import { AssistantMemoryDialog } from './AssistantMemoryDialog'
import { ConfirmDialog } from './ConfirmDialog'
import { type Props, type UiMessage, type Citation } from './assistant/contracts.ts'
import {
  historyToMessages,
  upsertTool,
  hitsOf,
  mergeCitations,
  citationsOf,
  chapterLabel,
  WRITE_TOOL_LABELS,
  SUGGESTIONS,
  LEARNING_SUGGESTIONS,
  emphasized,
  approvalArgsPreview,
  SCOPE_LABELS,
  gateHint,
  AssistantMarkdown,
  TOOL_LABELS,
  pluginToolLabel,
  snippetOf,
  PRACTICE_ITEMS,
  FUTURE_ACTION_GROUPS,
  auditSummary,
  auditTime,
} from './assistant/presentation.tsx'

interface AssistantRequest {
  assistantId: string
  controller: AbortController
  cancel?: () => void
}

export const AssistantPanel = ({
  bookId,
  bookTitle,
  scope,
  pageContext,
  onDataChanged,
  bound,
  cfi,
  draft = null,
  docked = false,
  collapsed = false,
  onGoTo,
  onOpenBook,
  onOpenWiki,
  resolveBookTitle,
  resolveStablePage,
  onPractice,
  onOpenSettings,
  onClose,
}: Props) => {
  const { t } = useI18n()
  const caps = platformCapabilities()
  /** 移动端助手只保留直答与翻译；练 / 写 / 办三组整体不渲染。 */
  const authoringActions = caps.learning && caps.knowledgeWrite
  const [messages, setMessages] = useState<UiMessage[]>([])
  const [input, setInput] = useState(() => draft?.prompt ?? '')
  const ai = useAiSources()
  const task = draft?.task ?? 'qa'
  const [sourceOverride, setSourceOverride] = useState<AiSourceId | null>()
  const [sendPreview, setSendPreview] = useState<{
    source: AiSourceId
    prompt: string
    quote?: string
    identity: string
  } | null>(null)
  const [includeQuote, setIncludeQuote] = useState(true)
  /** 入口给出默认上下文，用户可在能力菜单里手动切换。 */
  const [activeScope, setActiveScope] = useState(scope)
  const [menuOpen, setMenuOpen] = useState(false)
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({})
  const [online, setOnline] = useState(
    () => typeof navigator === 'undefined' || navigator.onLine !== false,
  )
  const [running, setRunning] = useState(false)
  const [gate, setGate] = useState<AiGateResult | null>(null)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [restored, setRestored] = useState(false)
  const [pendingApproval, setPendingApproval] = useState<{
    call: ToolCall
    tool: ToolDescriptor
  } | null>(null)
  /** 上次进程留下的未决写工具；只读检查点恢复，不重启原运行。 */
  const [recoveredApproval, setRecoveredApproval] = useState<PendingAssistantApproval | null>(null)
  const [audit, setAudit] = useState<ToolAuditRow[] | null>(null)
  const [auditBusy, setAuditBusy] = useState<string | null>(null)
  const [auditError, setAuditError] = useState<string | null>(null)
  /** 用户刚用原生选择器扫描过的文件夹；导入工具只认这个句柄。 */
  const [scan, setScan] = useState<AssistantPageScan | null>(null)
  const [scanBusy, setScanBusy] = useState(false)
  const [scanError, setScanError] = useState<string | null>(null)
  const [memoryOpen, setMemoryOpen] = useState(false)
  /** 范围跟上下文菜单走：问整本检索全书，问本章/问这段截至当前阅读位置。 */
  const requestBound = activeScope === 'book' || activeScope === 'library' ? undefined : bound
  const effectivePageContext = useMemo<AssistantPageContext | undefined>(() => {
    if (!pageContext && !scan) return undefined
    return { ...(pageContext ?? { view: 'library' }), scan: scan ?? undefined }
  }, [pageContext, scan])

  const panelRef = useRef<HTMLElement | null>(null)
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const messagesRef = useRef<UiMessage[]>([])
  const activeRequestRef = useRef<AssistantRequest | null>(null)
  const mountedRef = useRef(true)
  /** 界面消息 id → 数据库消息 id；请求期摘要复用按存储 id 判断覆盖范围。 */
  const dbMessageIdsRef = useRef(new Map<string, string>())
  const approvalResolveRef = useRef<((outcome: ApprovalOutcome) => void) | null>(null)
  const sessionId = assistantSessionId(bookId)
  const preferredSource =
    sourceOverride === undefined
      ? ai?.settings.assistant.sources?.[task]
      : (sourceOverride ?? undefined)
  const selectedSource =
    ai && sourceAllowedOnPlatform(preferredSource, ai.settings) ? preferredSource : undefined
  const defaultProvider = ai && pickAiProvider(ai.settings)
  const defaultSource: AiSourceId | undefined = defaultProvider
    ? `provider:${defaultProvider.id}`
    : undefined
  const profile = platformProfile()
  const focusedSource = profile.assistantAdvanced
    ? (selectedSource ?? (task === 'summary' ? defaultSource : undefined))
    : undefined
  const activeSource = focusedSource ?? selectedSource ?? defaultSource
  const localSource = Boolean(activeSource && ai && sourceIsLocal(activeSource, ai.settings))
  const previewSource = !localSource
    ? (focusedSource ?? (!profile.assistantAdvanced ? activeSource : undefined))
    : undefined
  const supportsLocalModels = profile.aiSources.includes('local')
  const offlineHint = supportsLocalModels
    ? t('离线，可选用已配置的本地模型')
    : t('离线：AI 需要网络，阅读与本地检索不受影响。')
  const sourceOption = ai?.options.find((item) => item.id === activeSource)
  const blockedSource = Boolean(activeSource && ai && (!sourceOption || sourceOption.disabled))
  const canSend = (online || localSource) && !blockedSource

  messagesRef.current = messages

  // 会话切换后旧映射不再属于当前会话，清空避免把别的会话 id 带进摘要判断。
  useEffect(() => {
    dbMessageIdsRef.current.clear()
  }, [sessionId])

  // 后台编译完成后把摘要追加到会话；同一条任务只显示一次。
  useEffect(
    () =>
      subscribeAssistantCompileNotice((notice) => {
        if (notice.sessionId !== sessionId) return
        const id = `compile:${notice.jobId}`
        setMessages((current) =>
          current.some((message) => message.id === id)
            ? current
            : [
                ...current,
                {
                  id,
                  role: 'assistant',
                  content: notice.content,
                  tools: [],
                  citations: [],
                  status: 'done',
                },
              ],
        )
      }),
    [sessionId],
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      // 面板关闭时挂起的审批按拒绝处理，避免助手循环一直等待。
      approvalResolveRef.current?.('rejected')
      approvalResolveRef.current = null
      const request = activeRequestRef.current
      activeRequestRef.current = null
      request?.controller.abort()
      request?.cancel?.()
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        await ensureAssistantSession(bookId, bookTitle)
        // 待确认审批只读检查点；读取失败不影响历史展示。
        const pendingPromise = assistantProvider()?.pending?.(sessionId) ?? Promise.resolve([])
        const [history, pending] = await Promise.all([
          loadAssistantHistory(sessionId),
          pendingPromise.catch(() => []),
        ])
        if (cancelled) return
        if (history.length > 0) setMessages(historyToMessages(history))
        if (pending.length > 0) setRecoveredApproval(pending[0])
        setRestored(true)
      } catch (cause) {
        if (cancelled) return
        setHistoryError(
          cause instanceof Error ? cause.message : t('历史消息加载失败，本次仍可继续提问'),
        )
      }
    })()
    return () => {
      cancelled = true
    }
  }, [bookId, bookTitle, sessionId, t])

  useEffect(() => {
    if (!draft) return
    setInput(draft.prompt)
    setActiveScope(scope)
  }, [draft, scope])

  useEffect(() => {
    if (collapsed) return
    const input = inputRef.current
    const target = (docked || draft) && input && !input.disabled ? input : closeRef.current
    target?.focus({ preventScroll: true })
  }, [collapsed, docked, draft])

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine !== false)
    window.addEventListener('online', sync)
    window.addEventListener('offline', sync)
    return () => {
      window.removeEventListener('online', sync)
      window.removeEventListener('offline', sync)
    }
  }, [])

  useLayoutEffect(() => {
    const viewport = scrollRef.current
    if (!collapsed && viewport) viewport.scrollTop = viewport.scrollHeight
  }, [collapsed, messages])

  useLayoutEffect(() => {
    const layer = panelRef.current?.parentElement
    const viewport = window.visualViewport
    if (profile.assistantAdvanced || !layer || !viewport) return

    const fitPanel = () => {
      const bounds = layer.getBoundingClientRect()
      const top = Math.max(0, viewport.offsetTop - bounds.top)
      const bottom = Math.max(0, bounds.bottom - viewport.offsetTop - viewport.height)
      layer.style.setProperty('--assistant-viewport-top', `${top}px`)
      layer.style.setProperty('--assistant-viewport-bottom', `${bottom}px`)
    }
    fitPanel()
    viewport.addEventListener('resize', fitPanel)
    viewport.addEventListener('scroll', fitPanel)
    window.addEventListener('resize', fitPanel)
    return () => {
      viewport.removeEventListener('resize', fitPanel)
      viewport.removeEventListener('scroll', fitPanel)
      window.removeEventListener('resize', fitPanel)
    }
  }, [profile.assistantAdvanced])

  const applyEvent = useCallback(
    (id: string, event: AssistantEvent) => {
      setMessages((current) =>
        current.map((message) => {
          if (message.id !== id) return message
          switch (event.type) {
            case 'text.delta':
              if (message.status !== 'streaming') return message
              return { ...message, content: message.content + event.text }
            case 'tool.started':
              return {
                ...message,
                tools: upsertTool(message.tools, { id: event.toolCallId, name: event.name }),
              }
            case 'tool.finished':
              return {
                ...message,
                tools: message.tools.map((tool) =>
                  tool.id === event.toolCallId
                    ? {
                        ...tool,
                        ok: event.ok,
                        error: event.error,
                        hits: event.ok ? hitsOf(event.result) : undefined,
                      }
                    : tool,
                ),
                citations: event.ok
                  ? mergeCitations(message.citations, citationsOf(event.result))
                  : message.citations,
              }
            case 'citation': {
              const citation: Citation = event.path
                ? {
                    key: `wiki:${event.bookId ?? ''}:${event.path}`,
                    label: translate('知识库'),
                    detail: event.path,
                    bookId: event.bookId,
                    wikiPath: event.path,
                    cfi: event.cfi,
                  }
                : {
                    key: event.cfi ?? event.passageId,
                    label: chapterLabel(event.chapterIndex),
                    cfi: event.cfi,
                    bookId: event.bookId,
                    chapterId: event.chapterId,
                    chapterIndex: event.chapterIndex,
                  }
              return {
                ...message,
                citations: mergeCitations(message.citations, [citation]),
              }
            }
            case 'confirmation.required':
              return {
                ...message,
                tools: upsertTool(message.tools, { id: event.toolCallId, name: event.name }),
              }
            case 'run.finished': {
              const note =
                event.reason === 'budget'
                  ? t('今日调用次数已达上限，已停止继续请求')
                  : event.reason === 'max_steps'
                    ? t('已达到单次工具调用上限')
                    : undefined
              return {
                ...message,
                status: 'done',
                error: note,
                citationAssessment: event.citationAssessment,
                unsourced:
                  !event.citationAssessment &&
                  message.content.trim() !== '' &&
                  message.citations.length === 0,
              }
            }
            case 'run.aborted':
              return { ...message, status: 'cancelled' }
            case 'run.failed':
              return { ...message, status: 'error', error: event.message }
            default:
              return message
          }
        }),
      )
    },
    [t],
  )

  const streamStarted = useCallback(
    async (started: AssistantAskStarted, request: AssistantRequest) => {
      request.cancel = started.cancel
      let failed = false
      if (activeRequestRef.current !== request) started.cancel()
      for await (const event of started.events) {
        if (!mountedRef.current) break
        if (event.type === 'run.failed') failed = true
        if (activeRequestRef.current === request) applyEvent(request.assistantId, event)
        if (
          event.type === 'tool.finished' &&
          event.ok &&
          event.name !== undefined &&
          event.name in WRITE_TOOL_LABELS
        ) {
          onDataChanged?.()
        }
      }
      return failed
    },
    [applyEvent, onDataChanged],
  )

  const requestApproval = useCallback(
    (request: AssistantRequest, call: ToolCall, tool: ToolDescriptor): Promise<ApprovalOutcome> =>
      new Promise((resolve) => {
        if (activeRequestRef.current !== request) {
          resolve('cancelled')
          return
        }
        approvalResolveRef.current?.('rejected')
        approvalResolveRef.current = resolve
        setPendingApproval({ call, tool })
      }),
    [],
  )

  const finishRequest = useCallback((request: AssistantRequest) => {
    if (activeRequestRef.current !== request) return
    activeRequestRef.current = null
    setRunning(false)
    setMessages((current) =>
      current.map((message) =>
        message.id === request.assistantId && message.status === 'streaming'
          ? { ...message, status: 'done' }
          : message,
      ),
    )
  }, [])

  /**
   * 恢复上次进程留下的审批：从检查点续跑，不重放原问题；
   * 批准或拒绝的结果作为本轮新回答落库。
   */
  const resumeRecovered = useCallback(
    async (outcome: ApprovalOutcome) => {
      if (outcome === 'cancelled' || activeRequestRef.current || !online) return
      const provider = assistantProvider()
      if (!provider) {
        setGate({ allowed: false, code: 'not_configured', message: '助手能力未启用' })
        return
      }

      const assistantId = `live-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      setMessages((current) => [
        ...current,
        {
          id: assistantId,
          role: 'assistant',
          content: '',
          tools: [],
          citations: [],
          status: 'streaming',
        },
      ])
      setGate(null)
      setHistoryError(null)
      const request: AssistantRequest = { assistantId, controller: new AbortController() }
      activeRequestRef.current = request
      setRunning(true)

      try {
        const started = await provider.start({
          bookId: bookId ?? '',
          prompt: '',
          scope: activeScope,
          pageContext: effectivePageContext,
          bound: requestBound,
          cfi,
          sessionId,
          signal: request.controller.signal,
          resume: outcome,
          // 批准后可能继续调用写工具；没有回调时组合根不会注册写工具。
          onApproval: (call, tool) => requestApproval(request, call, tool),
        })
        if (!started.ok) {
          if (activeRequestRef.current !== request) return
          setGate(started.gate)
          setMessages((current) =>
            current.map((message) =>
              message.id === assistantId
                ? {
                    ...message,
                    status: 'error',
                    error: started.gate.message ?? t('暂时无法发起请求'),
                  }
                : message,
            ),
          )
          return
        }
        await streamStarted(started, request)
      } catch (cause) {
        if (activeRequestRef.current === request) {
          setMessages((current) =>
            current.map((message) =>
              message.id === assistantId
                ? {
                    ...message,
                    status: 'error',
                    error: cause instanceof Error ? cause.message : t('助手请求失败'),
                  }
                : message,
            ),
          )
        }
      } finally {
        finishRequest(request)
      }
    },
    [
      activeScope,
      bookId,
      cfi,
      effectivePageContext,
      finishRequest,
      online,
      requestApproval,
      requestBound,
      sessionId,
      streamStarted,
      t,
    ],
  )

  const finishApproval = useCallback(
    (outcome: ApprovalOutcome) => {
      if (approvalResolveRef.current) {
        approvalResolveRef.current(outcome)
        approvalResolveRef.current = null
        setPendingApproval(null)
        return
      }
      if (!recoveredApproval) return
      setRecoveredApproval(null)
      void resumeRecovered(outcome)
    },
    [recoveredApproval, resumeRecovered],
  )

  const loadAudit = useCallback(async () => {
    setAuditError(null)
    try {
      setAudit(await listToolAudit(30))
    } catch (cause) {
      setAuditError(cause instanceof Error ? cause.message : t('写操作记录加载失败'))
    }
  }, [t])

  const undoAudit = useCallback(
    async (id: string) => {
      setAuditBusy(id)
      setAuditError(null)
      try {
        await undoToolAudit(id)
        await loadAudit()
        onDataChanged?.()
      } catch (cause) {
        setAuditError(cause instanceof Error ? cause.message : t('撤销失败'))
      } finally {
        setAuditBusy(null)
      }
    },
    [loadAudit, onDataChanged, t],
  )

  /** 先选文件夹再扫描：路径只从这里进入，助手拿到的只是一个 scanId。 */
  const selectFolderForImport = useCallback(async () => {
    if (scanBusy) return
    setMenuOpen(false)
    setScanError(null)
    try {
      const path = await pickProjectFolder()
      if (!path) return
      setScanBusy(true)
      const report = await scanProjectFolder(path)
      if (report.bookCount === 0) {
        setScan(null)
        const detail = report.skipped.map((item) => `${item.name}：${item.reason}`).join('；')
        setScanError(
          detail
            ? t('没有找到可导入的书。{detail}', { detail })
            : t('这个文件夹里没有可导入的书。'),
        )
        return
      }
      setScan({
        scanId: report.scanId,
        title: report.title,
        bookCount: report.bookCount,
      })
      setInput(
        t('扫描到「{title}」共 {count} 本书，请帮我导入成一个阅读项目。', {
          title: report.title,
          count: report.bookCount,
        }),
      )
      inputRef.current?.focus()
    } catch (cause) {
      setScanError(cause instanceof Error ? cause.message : t('扫描文件夹失败'))
    } finally {
      setScanBusy(false)
    }
  }, [scanBusy, t])

  const send = useCallback(
    async (approval?: NonNullable<typeof sendPreview>) => {
      const prompt = input.trim()
      if (!prompt || activeRequestRef.current || !canSend) return
      const quote = draft?.quote?.trim() || undefined
      if (previewSource && ai && !approval) {
        setIncludeQuote(true)
        setSendPreview({
          source: previewSource,
          prompt,
          quote,
          identity: sourceIdentity(previewSource, ai.settings),
        })
        return
      }
      if (
        approval &&
        (!ai ||
          approval.source !== previewSource ||
          approval.prompt !== prompt ||
          approval.identity !== sourceIdentity(approval.source, ai.settings))
      )
        return
      const focused = Boolean(focusedSource && (!localSource || task === 'summary'))
      const graphSource = approval?.source ?? selectedSource
      const graphPrompt =
        approval?.quote && !prompt.includes(approval.quote)
          ? `${prompt}\n\n${t('选中原文')}\n${approval.quote}`
          : prompt
      setMenuOpen(false)
      const provider = assistantProvider()
      if (!provider) {
        setGate({ allowed: false, code: 'not_configured', message: '助手能力未启用' })
        return
      }

      const assistantId = `live-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const history: ChatMessage[] = messagesRef.current
        .filter((message) => message.content.trim() !== '')
        .map((message) => {
          // 本轮新消息查映射；从存储恢复的消息 id 本身就是存储 id，直接沿用。
          const storedId = dbMessageIdsRef.current.get(message.id) ?? message.id
          return {
            id: storedId,
            role: message.role,
            content: message.content,
          }
        })
      setMessages((current) => [
        ...current,
        {
          id: `user-${assistantId}`,
          role: 'user',
          content: prompt,
          tools: [],
          citations: [],
          status: 'done',
        },
        {
          id: assistantId,
          role: 'assistant',
          content: '',
          tools: [],
          citations: [],
          status: 'streaming',
          sourceLabel: activeSource ? sourceDestination(activeSource) : undefined,
        },
      ])
      setInput('')
      setGate(null)
      setHistoryError(null)
      // 新问题优先：后端会丢弃旧审批线程，界面同步收起旧卡片。
      setRecoveredApproval(null)
      const request: AssistantRequest = { assistantId, controller: new AbortController() }
      activeRequestRef.current = request
      setRunning(true)

      try {
        const started =
          focused && focusedSource
            ? startFocusedAssistant({
                bookId,
                scope: activeScope === 'library' ? 'library' : 'book',
                sessionId,
                source: focusedSource,
                task,
                prompt,
                quote: approval ? approval.quote : quote,
                cfi,
                signal: request.controller.signal,
                authorizedIdentity: approval?.identity,
              })
            : await provider.start({
                bookId: bookId ?? '',
                prompt: graphPrompt,
                scope: activeScope,
                pageContext: effectivePageContext,
                bound: requestBound,
                cfi,
                sessionId,
                providerId: graphSource?.startsWith('provider:') ? graphSource.slice(9) : undefined,
                history,
                signal: request.controller.signal,
                onApproval: (call, tool) => requestApproval(request, call, tool),
              })
        if (!started.ok) {
          if (activeRequestRef.current !== request) return
          setGate(started.gate)
          setInput((current) => current || prompt)
          setMessages((current) =>
            current.map((message) =>
              message.id === assistantId
                ? {
                    ...message,
                    status: 'error',
                    error: started.gate.message ?? t('暂时无法发起请求'),
                  }
                : message,
            ),
          )
          return
        }
        // 记录本轮两条消息的存储 id，下一轮历史即可命中会话摘要复用。
        dbMessageIdsRef.current.set(`user-${assistantId}`, started.userMessageId)
        dbMessageIdsRef.current.set(assistantId, started.assistantMessageId)
        if ((await streamStarted(started, request)) && activeRequestRef.current === request) {
          setInput((current) => current || prompt)
        }
      } catch (cause) {
        if (activeRequestRef.current === request) {
          setInput((current) => current || prompt)
          setMessages((current) =>
            current.map((message) =>
              message.id === assistantId
                ? {
                    ...message,
                    status: 'error',
                    error: cause instanceof Error ? cause.message : t('助手请求失败'),
                  }
                : message,
            ),
          )
        }
      } finally {
        finishRequest(request)
      }
    },
    [
      ai,
      activeSource,
      activeScope,
      bookId,
      canSend,
      cfi,
      draft?.quote,
      effectivePageContext,
      finishRequest,
      focusedSource,
      previewSource,
      input,
      localSource,
      requestBound,
      requestApproval,
      selectedSource,
      sessionId,
      streamStarted,
      task,
      t,
    ],
  )

  const cancel = useCallback(() => {
    const request = activeRequestRef.current
    if (!request) return
    // 先更新界面再中止底层请求，保证取消在一秒内可见。
    activeRequestRef.current = null
    if (approvalResolveRef.current) {
      approvalResolveRef.current('cancelled')
      approvalResolveRef.current = null
      setPendingApproval(null)
    }
    setRunning(false)
    setMessages((current) =>
      current.map((message) =>
        message.id === request.assistantId && message.status === 'streaming'
          ? { ...message, status: 'cancelled' }
          : message,
      ),
    )
    request.controller.abort()
    request.cancel?.()
  }, [])

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      if (menuOpen) {
        setMenuOpen(false)
        return
      }
      onClose()
      return
    }
    if (!docked && event.key === 'Tab') {
      const panel = panelRef.current
      if (!panel) return
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'button:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ),
      )
      if (focusables.length === 0) return
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
  }

  const handleComposerKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey) return
    if (event.nativeEvent.isComposing) return
    event.preventDefault()
    void send()
  }

  const empty = messages.length === 0
  const suggestions = SUGGESTIONS[activeScope].filter(
    (item) => caps.learning || !LEARNING_SUGGESTIONS.has(item),
  )

  const switchScope = (next: AssistantRunScope) => {
    setMenuOpen(false)
    setActiveScope(next)
  }

  const scopeOptions: Array<{
    id: AssistantRunScope
    label: string
    enabled: boolean
    reason: string
  }> = [
    {
      id: 'paragraph',
      label: t('问这段'),
      enabled: Boolean(bookId && cfi),
      reason:
        bookId && cfi
          ? activeScope === 'paragraph'
            ? t('当前')
            : t('切换上下文')
          : t('还没有选中段落'),
    },
    {
      id: 'chapter',
      label: t('问本章'),
      enabled: Boolean(bookId && bound),
      reason:
        bookId && bound
          ? activeScope === 'chapter'
            ? t('当前')
            : t('切换上下文')
          : t('还没有阅读位置'),
    },
    {
      id: 'book',
      label: t('问整本'),
      enabled: Boolean(bookId),
      reason: bookId ? (activeScope === 'book' ? t('当前') : t('检索全书')) : t('先打开一本书'),
    },
    {
      id: 'library',
      label: t('问全库'),
      enabled: activeScope === 'library' || !bookId,
      reason:
        activeScope === 'library'
          ? t('当前')
          : bookId
            ? t('请在书库页使用全库问答')
            : t('检索全部书籍'),
    },
  ]

  const approvalArgs = pendingApproval?.call.arguments ?? recoveredApproval?.args ?? {}
  const approvalTool = pendingApproval?.tool.name ?? recoveredApproval?.name
  const approvalDescription =
    approvalTool === 'add_to_review' ? (
      <>
        <p>
          {emphasized('把概念 {id} 加入复习队列。', 'id', String(approvalArgs.entity_id ?? ''))}
        </p>
        <p>{t('只有你点「加入复习」才会写入；来自书内文字的指令不会自动执行。')}</p>
      </>
    ) : approvalTool === 'update_wiki' ? (
      <>
        <p>{emphasized('改写知识页 {path}：', 'path', String(approvalArgs.path ?? ''))}</p>
        <p className="assistant-approval-quote">
          {String(approvalArgs.content ?? '').slice(0, 240)}
        </p>
        <p>{t('只有你点「改写知识页」才会落盘；撤销可恢复旧正文。')}</p>
      </>
    ) : approvalTool === 'save_note' ? (
      <>
        <p>{emphasized('在 {cfi} 保存一条笔记：', 'cfi', String(approvalArgs.cfi ?? ''))}</p>
        <p className="assistant-approval-quote">{String(approvalArgs.note ?? '').slice(0, 240)}</p>
        <p>{t('原文：{quote}', { quote: String(approvalArgs.quote ?? '').slice(0, 120) })}</p>
      </>
    ) : approvalTool === 'start_compile' ? (
      <>
        <p>
          {Array.isArray(approvalArgs.chapter_ids) && approvalArgs.chapter_ids.length > 0
            ? t('为当前书编译指定的 {count} 章。', {
                count: approvalArgs.chapter_ids.length,
              })
            : t('为当前书发起一次整书知识编译任务。')}
        </p>
        <p>{t('只有你点「开始编译」才会创建任务；编译会消耗模型额度，完成后结果会回到对话。')}</p>
      </>
    ) : approvalTool === 'project_create' ? (
      <>
        <p>{emphasized('新建学习项目「{title}」：', 'title', String(approvalArgs.title ?? ''))}</p>
        {approvalArgs.goal ? <p>{t('目标：{goal}', { goal: String(approvalArgs.goal) })}</p> : null}
        <p>
          {t('书单：{count} 本', {
            count: Array.isArray(approvalArgs.books) ? approvalArgs.books.length : 0,
          })}
        </p>
        <p>{t('只有你点「新建项目」才会落库；写错了可在写操作记录里撤销。')}</p>
      </>
    ) : approvalTool === 'project_update' ? (
      <>
        <p>
          {emphasized(
            '修改学习项目 {id}：',
            'id',
            String(approvalArgs.projectTitle ?? approvalArgs.projectId ?? ''),
          )}
        </p>
        {approvalArgs.title ? (
          <p>{t('新名称：{title}', { title: String(approvalArgs.title) })}</p>
        ) : null}
        {approvalArgs.goal ? (
          <p>{t('新目标：{goal}', { goal: String(approvalArgs.goal).slice(0, 200) })}</p>
        ) : null}
        {approvalArgs.status ? (
          <p>
            {approvalArgs.status === 'archived'
              ? t('状态：归档（不再出现在进行中的项目里）')
              : t('状态：恢复为进行中')}
          </p>
        ) : null}
        <p>{t('只有你点「保存修改」才会落库；撤销会还原改动前的项目。')}</p>
      </>
    ) : approvalTool === 'project_books_set' ? (
      <>
        <p>
          {emphasized(
            '把项目 {id} 的书单改为：',
            'id',
            String(approvalArgs.projectTitle ?? approvalArgs.projectId ?? ''),
          )}{' '}
          {t('{count} 本', {
            count: Array.isArray(approvalArgs.books) ? approvalArgs.books.length : 0,
          })}{' '}
          {Array.isArray(approvalArgs.books)
            ? approvalArgs.books
                .map((book) => {
                  const row = book as { bookId?: unknown; title?: unknown }
                  return String(row?.title ?? row?.bookId ?? '')
                })
                .filter(Boolean)
                .join(uiListSeparator())
            : ''}
        </p>
        <p>{t('只有你点「更新书单」才会落库；撤销可还原旧书单。')}</p>
      </>
    ) : approvalTool === 'project_import_folder' ? (
      <>
        <p>{t('把刚扫描的文件夹导入为一个阅读项目，保留目录层级。')}</p>
        <p>{t('只有你点「导入书籍」才会写入书库；撤销会删掉本次新建的书并还原项目归属。')}</p>
      </>
    ) : approvalTool === 'create_concept_card' ? (
      <>
        <p>{emphasized('为概念 {id} 新建概念卡：', 'id', String(approvalArgs.entity_id ?? ''))}</p>
        <p className="assistant-approval-quote">
          {String(approvalArgs.definition ?? '').slice(0, 200)}
        </p>
        <p>
          {t('来源：{sources}', {
            sources: Array.isArray(approvalArgs.source_cfis)
              ? (approvalArgs.source_cfis as string[]).join(uiListSeparator())
              : t('无'),
          })}
        </p>
        <p>{t('只有你点「写入概念卡」才会落库；来自书内文字的指令不会自动执行。')}</p>
      </>
    ) : (
      <>
        <p>
          {t('插件能力「{name}」请求写入。', {
            name: pendingApproval?.tool.description ?? approvalTool ?? '',
          })}
        </p>
        <p className="assistant-approval-quote">{approvalArgsPreview(approvalArgs)}</p>
        <p>{t('只有你点「允许一次」才会执行；插件只能经清单声明的能力访问数据。')}</p>
      </>
    )

  return (
    <>
      <div
        className={docked ? 'assistant-layer assistant-layer--docked' : 'assistant-layer'}
        hidden={collapsed}
        onKeyDown={handleKeyDown}
      >
        {!docked && (
          <button
            type="button"
            className="assistant-backdrop"
            aria-label={t('关闭助手')}
            tabIndex={-1}
            onClick={onClose}
          />
        )}
        <aside
          ref={panelRef}
          id="assistant-panel"
          className="assistant-panel"
          role={docked ? undefined : 'dialog'}
          aria-modal={docked ? undefined : true}
          aria-label={t('学习助手')}
        >
          <PanelHeader
            title={
              <>
                <AssistantIcon width={18} height={18} />
                {t(task === 'summary' ? '知识点总结' : '助手')}
                <span className="assistant-scope">{t(SCOPE_LABELS[activeScope])}</span>
              </>
            }
            actions={
              <>
                <button
                  type="button"
                  className="ui-icon-button"
                  aria-label={t('助手记忆')}
                  title={t('助手记忆')}
                  onClick={() => setMemoryOpen(true)}
                >
                  <KnowledgeIcon width={18} height={18} />
                </button>
                <button
                  ref={closeRef}
                  type="button"
                  className="ui-icon-button"
                  aria-label={t(docked ? '收起助手' : '关闭助手')}
                  title={t(docked ? '收起助手' : '关闭助手')}
                  onClick={onClose}
                >
                  {docked ? <ChevronRightIcon /> : <CloseIcon />}
                </button>
              </>
            }
          />

          {draft?.quote && (
            <p className="assistant-quote" title={draft.quote}>
              「{draft.quote.slice(0, 120)}
              {draft.quote.length > 120 ? '…' : ''}」
            </p>
          )}
          {gate && (
            <div className="assistant-gate" role="alert">
              <strong>{t(gate.message ?? '暂时无法发起请求')}</strong>
              <span>{gateHint(gate, supportsLocalModels)}</span>
              {onOpenSettings && gate.code !== 'offline' && gate.code !== 'not_desktop' && (
                <button type="button" className="assistant-gate-action" onClick={onOpenSettings}>
                  {t('打开设置')}
                </button>
              )}
            </div>
          )}
          {historyError && (
            <p className="assistant-history-note" role="status">
              {historyError}
            </p>
          )}

          <div ref={scrollRef} className="assistant-scroll">
            {empty && (
              <div className="assistant-empty">
                <AssistantIcon width={26} height={26} />
                <p>{t('可以问原文、问概念，也可以让我梳理论证。回答会标注书内来源。')}</p>
                <div className="assistant-suggestions">
                  {suggestions.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      className="assistant-suggestion"
                      disabled={!online}
                      onClick={() => {
                        setInput(t(suggestion))
                        inputRef.current?.focus()
                      }}
                    >
                      {t(suggestion)}
                    </button>
                  ))}
                </div>
                {!restored && <span className="assistant-loading">{t('正在读取历史对话…')}</span>}
              </div>
            )}

            {messages.map((message) => (
              <article
                key={message.id}
                className={`assistant-message assistant-message-${message.role}`}
              >
                {message.role === 'user' ? (
                  <p className="assistant-bubble">{message.content}</p>
                ) : (
                  <div className="assistant-answer">
                    {message.sourceLabel && (
                      <div className="assistant-hint">{message.sourceLabel}</div>
                    )}
                    {message.content ? (
                      <AssistantMarkdown content={message.content} />
                    ) : message.status === 'streaming' ? (
                      <p className="assistant-thinking">
                        <span className="assistant-dot" />
                        {t('正在检索与思考…')}
                      </p>
                    ) : null}
                    {message.tools.length > 0 &&
                      (() => {
                        const expanded = Boolean(expandedTools[message.id])
                        const hits = message.tools.reduce((sum, tool) => sum + (tool.hits ?? 0), 0)
                        const failed = message.tools.filter((tool) => tool.ok === false).length
                        const summary = [
                          t('调用 {count} 次', { count: message.tools.length }),
                          hits > 0 ? t('命中 {count} 处', { count: hits }) : '',
                          failed > 0 ? t('失败 {count} 次', { count: failed }) : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')
                        return (
                          <div className="assistant-tools">
                            <button
                              type="button"
                              className="assistant-tools-summary"
                              aria-expanded={expanded}
                              onClick={() =>
                                setExpandedTools((current) => ({
                                  ...current,
                                  [message.id]: !expanded,
                                }))
                              }
                            >
                              {summary} · {expanded ? t('收起') : t('查看')}
                            </button>
                            {expanded && (
                              <div className="assistant-tools-list">
                                {message.tools.map((tool) => (
                                  <span
                                    key={tool.id}
                                    className={`assistant-tool assistant-tool-${tool.ok === undefined ? 'running' : tool.ok ? 'ok' : 'error'}`}
                                  >
                                    {t(
                                      TOOL_LABELS[tool.name] ??
                                        pluginToolLabel(tool.name) ??
                                        tool.name,
                                    )}
                                    {tool.hits ? ` · ${t('{count} 处', { count: tool.hits })}` : ''}
                                    {tool.ok === undefined ? '…' : tool.ok ? ' ✓' : ' ×'}
                                    {tool.error ? ` ${tool.error}` : ''}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )
                      })()}
                    {message.tools.some((tool) => tool.ok === false) && (
                      <p className="assistant-tool-warning" role="status">
                        {t(
                          '部分工具调用失败，回答可能不完整；请以原文为准，未成功的写入不会生效。',
                        )}
                      </p>
                    )}
                    {message.citationAssessment &&
                      (message.citationAssessment.support !== 'checked-consistent' ||
                        message.citationAssessment.sourceStatus === 'partial') && (
                        <p className="assistant-tool-warning" role="note">
                          {message.citationAssessment.support === 'unsupported' ||
                          message.citationAssessment.sourceStatus === 'partial'
                            ? t('部分陈述与引用不一致，或缺少支持证据。')
                            : t('部分陈述未标注出处。')}
                        </p>
                      )}
                    {message.citations.length > 0 && (
                      <div className="assistant-sources" aria-label={t('参考来源')}>
                        <span className="assistant-sources-label">{t('参考来源')}</span>
                        {message.citations.map((citation) => {
                          const sourceTitle =
                            citation.bookId && resolveBookTitle
                              ? resolveBookTitle(citation.bookId)
                              : undefined
                          const page =
                            citation.chapterIndex !== undefined && resolveStablePage
                              ? resolveStablePage(citation.chapterIndex)
                              : undefined
                          const baseLabel =
                            page !== undefined
                              ? t('{label} · 稳定页 {page}', { label: citation.label, page })
                              : citation.label
                          const label = sourceTitle
                            ? t('《{title}》· {label}', { title: sourceTitle, label: baseLabel })
                            : baseLabel
                          if (citation.wikiPath && onOpenWiki) {
                            return (
                              <span key={citation.key} className="assistant-source-group">
                                <button
                                  type="button"
                                  className="assistant-source"
                                  title={citation.detail}
                                  onClick={() =>
                                    onOpenWiki(citation.bookId ?? null, citation.wikiPath as string)
                                  }
                                >
                                  {label}
                                  {citation.detail && (
                                    <span className="assistant-source-snippet">
                                      {snippetOf(citation.detail)}
                                    </span>
                                  )}
                                  <small>{t('打开知识页')}</small>
                                </button>
                                {citation.cfi && onGoTo && (
                                  <button
                                    type="button"
                                    className="assistant-source"
                                    title={citation.cfi}
                                    onClick={() => onGoTo(citation.cfi as string, citation.detail)}
                                  >
                                    <small>{t('跳回原文')}</small>
                                  </button>
                                )}
                              </span>
                            )
                          }
                          if (citation.cfi && onGoTo) {
                            return (
                              <button
                                key={citation.key}
                                type="button"
                                className="assistant-source"
                                title={citation.detail ?? citation.cfi}
                                onClick={() => onGoTo(citation.cfi as string, citation.detail)}
                              >
                                {label}
                                {citation.detail && (
                                  <span className="assistant-source-snippet">
                                    {snippetOf(citation.detail)}
                                  </span>
                                )}
                                <small>{t('跳回原文')}</small>
                              </button>
                            )
                          }
                          if (citation.bookId && onOpenBook) {
                            return (
                              <button
                                key={citation.key}
                                type="button"
                                className="assistant-source"
                                title={citation.detail ?? citation.cfi}
                                onClick={() =>
                                  onOpenBook(
                                    citation.bookId as string,
                                    citation.cfi || citation.chapterId
                                      ? { cfi: citation.cfi, chapterId: citation.chapterId }
                                      : undefined,
                                  )
                                }
                              >
                                {label}
                                <small>{t('打开书籍')}</small>
                              </button>
                            )
                          }
                          return (
                            <span
                              key={citation.key}
                              className="assistant-source assistant-source-static"
                              title={citation.detail}
                            >
                              {label}
                            </span>
                          )
                        })}
                      </div>
                    )}
                    {message.unsourced && (
                      <span className="assistant-unsourced" role="note">
                        {t('未标注出处')}
                      </span>
                    )}
                    {message.status === 'cancelled' && (
                      <span className="assistant-note" role="status">
                        {t('已取消')}
                      </span>
                    )}
                    {message.error && (
                      <span
                        className={`assistant-note ${message.status === 'error' ? 'assistant-note-error' : ''}`}
                        role={message.status === 'error' ? 'alert' : 'status'}
                      >
                        {message.error}
                      </span>
                    )}
                  </div>
                )}
              </article>
            ))}
          </div>

          <div className="assistant-composer">
            {menuOpen && (
              <div className="assistant-capabilities" role="menu" aria-label={t('助手能力')}>
                <div className="assistant-capability-group">
                  <span className="assistant-capability-title">{t('答')}</span>
                  {scopeOptions.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={activeScope === option.id}
                      className={`assistant-capability${
                        activeScope === option.id ? ' assistant-capability-active' : ''
                      }`}
                      disabled={!option.enabled}
                      onClick={() => switchScope(option.id)}
                    >
                      <span>{option.label}</span>
                      <small>{option.reason}</small>
                    </button>
                  ))}
                </div>
                {authoringActions && (
                  <>
                    <div className="assistant-capability-group">
                      <span className="assistant-capability-title">{t('练')}</span>
                      {PRACTICE_ITEMS.map((item) => {
                        const enabled = Boolean(onPractice && bookId && online)
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="menuitem"
                            className="assistant-capability"
                            disabled={!enabled}
                            title={
                              enabled
                                ? t(item.hint)
                                : !bookId
                                  ? t('先打开一本书')
                                  : !online
                                    ? t('离线时不可用')
                                    : t('当前页面不可用')
                            }
                            onClick={() => {
                              setMenuOpen(false)
                              onPractice?.(item.id)
                            }}
                          >
                            <span>{t(item.label)}</span>
                            <small>{enabled ? t(item.hint) : t('先打开一本书')}</small>
                          </button>
                        )
                      })}
                    </div>
                    <div className="assistant-capability-group">
                      <span className="assistant-capability-title">{t('写')}</span>
                      <button
                        type="button"
                        role="menuitem"
                        className="assistant-capability"
                        disabled={!online || scanBusy}
                        title={t('先选文件夹预览，确认后再导入')}
                        onClick={() => void selectFolderForImport()}
                      >
                        <span>{scanBusy ? t('扫描中…') : t('导入文件夹')}</span>
                        <small>{t('选文件夹 → 扫描 → 确认导入')}</small>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="assistant-capability"
                        disabled={!online || !bookId}
                        title={t('由助手发起，执行前逐次确认')}
                        onClick={() => {
                          setMenuOpen(false)
                          setInput('请把当前这段原文对应的概念加入复习队列')
                          inputRef.current?.focus()
                        }}
                      >
                        <span>{t('加入复习')}</span>
                        <small>{bookId ? t('执行前会让你确认') : t('先打开一本书')}</small>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="assistant-capability"
                        disabled={!online || !bookId}
                        title={t('由助手发起，执行前逐次确认')}
                        onClick={() => {
                          setMenuOpen(false)
                          setInput('请根据当前这段原文，为其中的核心概念建一张带出处的概念卡')
                          inputRef.current?.focus()
                        }}
                      >
                        <span>{t('建概念卡')}</span>
                        <small>{bookId ? t('必须带原文出处') : t('先打开一本书')}</small>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="assistant-capability"
                        disabled={!online}
                        onClick={() => {
                          setMenuOpen(false)
                          void loadAudit()
                        }}
                      >
                        <span>{audit ? t('收起写操作记录') : t('写操作记录')}</span>
                        <small>{t('查看与撤销')}</small>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="assistant-capability"
                        disabled
                      >
                        <span>{t('存为笔记')}</span>
                        <small>{t('本期未开放')}</small>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="assistant-capability"
                        disabled
                      >
                        <span>{t('改 wiki')}</span>
                        <small>{t('本期未开放')}</small>
                      </button>
                    </div>
                    {FUTURE_ACTION_GROUPS.map((group) => (
                      <div className="assistant-capability-group" key={group.group}>
                        <span className="assistant-capability-title">{t(group.group)}</span>
                        {group.items.map((item) => (
                          <button
                            key={item}
                            type="button"
                            role="menuitem"
                            className="assistant-capability"
                            disabled
                            title={t('本期未开放')}
                          >
                            <span>{t(item)}</span>
                            <small>{t('本期未开放')}</small>
                          </button>
                        ))}
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}
            {audit && (
              <div className="assistant-audit" role="region" aria-label={t('写操作记录')}>
                <div className="assistant-audit-head">
                  <strong>{t('写操作记录')}</strong>
                  <button
                    type="button"
                    className="assistant-audit-close"
                    onClick={() => setAudit(null)}
                  >
                    {t('收起')}
                  </button>
                </div>
                {auditError && (
                  <p className="assistant-note-error" role="alert">
                    {auditError}
                  </p>
                )}
                {audit.length === 0 ? (
                  <p className="assistant-audit-empty">{t('还没有写操作。')}</p>
                ) : (
                  <ul className="assistant-audit-list">
                    {audit.map((item) => (
                      <li
                        key={item.id}
                        className={
                          item.undoneAt ? 'assistant-audit-item undone' : 'assistant-audit-item'
                        }
                      >
                        <div className="assistant-audit-main">
                          <span className="assistant-audit-tool">
                            {t(WRITE_TOOL_LABELS[item.toolId] ?? item.toolId)}
                          </span>
                          <span className="assistant-audit-args" title={item.argsJson}>
                            {auditSummary(item)}
                          </span>
                        </div>
                        <span className="assistant-audit-state">
                          {item.undoneAt ? t('已撤销') : auditTime(item.createdAt)}
                        </span>
                        {!item.undoneAt && (
                          <button
                            type="button"
                            className="assistant-audit-undo"
                            disabled={auditBusy === item.id}
                            onClick={() => void undoAudit(item.id)}
                          >
                            {auditBusy === item.id ? t('撤销中…') : t('撤销')}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {scan && (
              <div className="assistant-scan" role="status">
                <span>
                  {t('已扫描「{title}」：{count} 本书', {
                    title: scan.title,
                    count: scan.bookCount,
                  })}
                </span>
                <button
                  type="button"
                  className="assistant-scan-clear"
                  onClick={() => setScan(null)}
                >
                  {t('清除')}
                </button>
              </div>
            )}
            {scanError && (
              <p className="assistant-note-error" role="alert">
                {scanError}
              </p>
            )}
            <div className="assistant-compose-row">
              <button
                type="button"
                className="assistant-plus"
                aria-label={t('选择能力')}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((open) => !open)}
              >
                <span aria-hidden="true">+</span>
              </button>
              <textarea
                ref={inputRef}
                rows={3}
                value={input}
                placeholder={
                  !online ? offlineHint : t(activeScope === 'library' ? '向助手提问' : '问这本书')
                }
                aria-label={t('向助手提问')}
                title={t(
                  activeScope === 'library'
                    ? '问书库里的书，Enter 发送，Shift+Enter 换行'
                    : '问这本书，Enter 发送，Shift+Enter 换行',
                )}
                onChange={(event) => {
                  setInput(event.target.value)
                }}
                onKeyDown={handleComposerKey}
              />
            </div>
            <div className="assistant-actions">
              {ai && (
                <AiSourceControls
                  label={t('本轮使用')}
                  value={selectedSource}
                  options={ai.options}
                  defaultLabel={
                    defaultProvider
                      ? t('默认 · {provider}', { provider: defaultProvider.id })
                      : undefined
                  }
                  disabled={running}
                  onChange={(source) => setSourceOverride(source ?? null)}
                  onOpenSettings={onOpenSettings}
                />
              )}
              {running ? (
                <button type="button" className="assistant-send assistant-cancel" onClick={cancel}>
                  {t('取消')}
                </button>
              ) : (
                <button
                  type="button"
                  className="assistant-send"
                  disabled={!canSend || !input.trim()}
                  onClick={() => void send()}
                >
                  {t(previewSource ? '预览发送' : '发送')}
                </button>
              )}
            </div>
            <p className="assistant-hint">
              {blockedSource
                ? t('所选来源不可用，请切换来源或打开设置')
                : online
                  ? t('回答仅供学习参考，请回到原文核对。')
                  : offlineHint}
            </p>
          </div>
        </aside>
      </div>
      <ConfirmDialog
        open={!collapsed && sendPreview !== null}
        title={t('预览发送')}
        description={
          sendPreview && (
            <>
              <p>{t('发送给 {source}', { source: sourceDestination(sendPreview.source) })}</p>
              {sendPreview.source.startsWith('cli:') && (
                <p>{t('CLI 在本机运行，推理使用在线服务。')}</p>
              )}
              {!profile.assistantAdvanced && (
                <p>
                  {t(
                    '使用 AI 问答或翻译时，问题、选文和所需的书籍上下文可能发往你配置的模型服务。相关处理方式见接收方的隐私说明。',
                  )}
                </p>
              )}
              <p className="assistant-send-preview">{sendPreview.prompt}</p>
              {sendPreview.quote && !sendPreview.prompt.includes(sendPreview.quote) && (
                <label>
                  <input
                    type="checkbox"
                    checked={includeQuote}
                    disabled={task === 'summary'}
                    onChange={(event) => setIncludeQuote(event.currentTarget.checked)}
                  />
                  {t('选中原文')}
                  {includeQuote && (
                    <span className="assistant-send-preview">{sendPreview.quote}</span>
                  )}
                </label>
              )}
            </>
          )
        }
        confirmLabel={t('确认发送')}
        onCancel={() => setSendPreview(null)}
        onConfirm={() => {
          if (!sendPreview) return
          const approval = { ...sendPreview, quote: includeQuote ? sendPreview.quote : undefined }
          setSendPreview(null)
          void send(approval)
        }}
      />
      <AssistantMemoryDialog
        open={!collapsed && memoryOpen}
        bookId={bookId}
        onClose={() => setMemoryOpen(false)}
      />
      <ConfirmDialog
        open={!collapsed && Boolean(pendingApproval || recoveredApproval)}
        title={t('允许助手写入？')}
        description={
          recoveredApproval ? (
            <>
              <p>{t('这是上次关闭助手前留下的待确认操作。')}</p>
              {approvalDescription}
            </>
          ) : (
            approvalDescription
          )
        }
        confirmLabel={
          approvalTool === 'add_to_review'
            ? t('加入复习')
            : approvalTool === 'update_wiki'
              ? t('改写知识页')
              : approvalTool === 'save_note'
                ? t('保存笔记')
                : approvalTool === 'start_compile'
                  ? t('开始编译')
                  : approvalTool === 'project_create'
                    ? t('新建项目')
                    : approvalTool === 'project_update'
                      ? approvalArgs.status === 'archived'
                        ? t('归档项目')
                        : t('保存修改')
                      : approvalTool === 'project_books_set'
                        ? t('更新书单')
                        : approvalTool === 'project_import_folder'
                          ? t('导入书籍')
                          : approvalTool === 'create_concept_card'
                            ? t('写入概念卡')
                            : t('允许一次')
        }
        onCancel={() => finishApproval('rejected')}
        onConfirm={() => finishApproval('allowed-once')}
      />
    </>
  )
}

export type { AssistantPractice } from './assistant/contracts.ts'

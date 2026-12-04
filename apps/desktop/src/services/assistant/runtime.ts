import {
  createMemoryHost,
  type AssistantRunScope,
  resolveModelRole,
  type BudgetGuard,
  evaluateBudget,
  planCompaction,
  reuseEpisodeSummary,
  applyCompaction,
  summarizeHistory,
  createProjectReadTools,
  createProjectWriteTools,
  createProjectImportTools,
  type ToolExecutor,
  createReadTools,
  createWriteTools,
  type SkillRuntime,
  fitSkillBudgets,
  builtinSkills,
  createSkillTools,
  applySkillPolicy,
  builtinSkillSection,
  buildSystemPrompt,
  buildReadingScopePrompt,
  buildLibraryScopePrompt,
  buildPageContextPrompt,
  ASSISTANT_PROMPT_VERSION,
  CONSOLIDATION_MIN_IDLE_MS,
  type AssistantEvent,
  redactSecrets,
} from '@glossa/assistant'
import { assistantMemoryPorts } from '../../lib/assistant-memory'
import { translate } from '../../lib/i18n/catalog.ts'
import { resolveOutputLanguageFromSettings } from '../../lib/language-settings'
import { promptLanguage } from '../../lib/language'
import { isLocalAiBaseUrl } from '../../lib/ai-policy'
import { platformProfile } from '../../lib/platform-profile.ts'
import {
  isDesktop,
  assistantConsolidationDue,
  assistantConsolidationFinish,
  assistantConsolidationRetry,
  assistantSessionEnsure,
  assistantMessageAppend,
  isDesktopShell,
  listChapters,
  assistantSessionModeStateGet,
  searchLibrary,
  assistantSessionModeStateSet,
  assistantConsolidationEnqueue,
} from '../../lib/api'
import { invoke } from '@tauri-apps/api/core'
import { buildPluginToolExecutors } from '../../lib/plugin-tool-executors'
import { userPluginCatalog } from '../../lib/user-plugins'
import { callPluginTool } from '../../lib/plugin-tool-host'
import { registeredProviderTools } from '../../lib/plugin-provider-tools'
import { createTauriTraceStore } from '../../lib/trace-store'
import {
  buildCapabilityCatalog,
  capabilityCatalogSection,
  contributions,
  skillCatalogSection,
  buildSkillCatalog,
} from '@glossa/core'
import { getVersion } from '@tauri-apps/api/app'
import { recallLibraryPassages } from '../../lib/library-recall'
import {
  type AssistantAskInput,
  type AssistantAskStart,
  type AssistantHistoryMessage,
  type PendingAssistantApproval,
} from './contracts.ts'
import { loadAiSettings, checkAiGate, loadAiUsage } from '../ai/settings.ts'
import {
  assistantSessionId,
  normalizeSources,
  MAX_HISTORY_SOURCES,
  assistantThreadId,
} from './history.ts'
import { createAiGateway } from '../ai/gateway.ts'
import { createAssistantToolDeps } from './tools.ts'
import { buildAssistantBaseMessages } from './context.ts'

// 记忆宿主无 Tauri 依赖，跨会话共享：单飞锁与淘汰扫描节流需要跨 run 生效。
const assistantMemoryHost = createMemoryHost({ ports: assistantMemoryPorts })

export async function startAssistant(input: AssistantAskInput): Promise<AssistantAskStart> {
  const prompt = input.prompt.trim()
  if (!input.resume && !prompt) throw new Error(translate('问题不能为空'))

  const settings = await loadAiSettings()
  const profile = platformProfile()
  const runMode = profile.assistantAdvanced ? (input.mode ?? 'direct') : 'direct'
  const gate = await checkAiGate(settings, input.providerId)
  if (!gate.allowed || !gate.providerId || !gate.provider) {
    return { ok: false, gate }
  }

  const scope: AssistantRunScope = input.scope ?? 'book'
  const sessionId = input.sessionId ?? assistantSessionId(input.bookId)
  const runId = `run:${crypto.randomUUID()}`
  const userMessageId = `msg:${runId}:user`
  const assistantMessageId = `msg:${runId}:assistant`
  const persist = input.persist !== false

  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (input.signal?.aborted) controller.abort()
  else input.signal?.addEventListener('abort', onAbort, { once: true })

  // 角色路由：问答固定走 chat.main；用户覆盖优先于服务商默认模型。
  const preferredModel =
    !input.providerId || input.providerId === settings.assistant.providerId
      ? settings.assistant.model
      : undefined
  const route = resolveModelRole('chat.main', {
    providerId: gate.providerId,
    main: preferredModel ?? gate.provider.model,
    fast: gate.provider.modelFast,
  })
  const gateway = createAiGateway(
    gate.providerId,
    { ...gate.provider, model: route.model },
    { runId, task: 'qa' },
  )
  // 摘要走 chat.fast；没配快速模型时复用主模型网关。
  const fastRoute = resolveModelRole('chat.fast', {
    providerId: gate.providerId,
    main: preferredModel ?? gate.provider.model,
    fast: gate.provider.modelFast,
  })
  const summaryGateway =
    fastRoute.model === route.model
      ? gateway
      : createAiGateway(
          gate.providerId,
          { ...gate.provider, model: fastRoute.model },
          { runId, task: 'qa' },
        )
  // 全库问答没有「当前书」，书内工具（检索原文、读 wiki、写标注）不装配，
  // 召回改由 search_library 跨书完成。
  const [toolDeps, usage, outputLanguage] = await Promise.all([
    scope === 'library' ? Promise.resolve(null) : createAssistantToolDeps(input),
    loadAiUsage(),
    resolveOutputLanguageFromSettings().then(promptLanguage),
  ])

  let callsToday = usage.requestsToday
  const budgetLimits = isLocalAiBaseUrl(gate.provider.baseUrl) ? { dailyCalls: 0 } : settings.budget
  const budget: BudgetGuard = {
    checkRequest: () => {
      const decision = evaluateBudget({ callsToday }, budgetLimits)
      if (decision.allowed) callsToday += 1
      return decision
    },
  }

  // 长会话先压成摘要：已有会话摘要覆盖到压缩边界时直接复用，
  // 不再每轮调模型；覆盖不到才调模型，失败退回原始历史，不阻塞回答。
  let history = input.history ?? []
  if (!input.resume && history.length > 0 && !controller.signal.aborted) {
    const plan = planCompaction(history)
    if (plan.needed) {
      const episode =
        persist && isDesktop()
          ? await assistantMemoryPorts.getEpisode(sessionId).catch(() => null)
          : null
      const reused = reuseEpisodeSummary(plan, episode)
      if (reused) {
        history = applyCompaction(plan, reused.summary, reused.tail)
      } else if (budget.checkRequest().allowed) {
        const suppressed =
          persist && isDesktop()
            ? await assistantMemoryHost.suppressed({
                scope: scope === 'library' ? 'library' : 'book',
                ...(input.bookId ? { bookId: input.bookId } : {}),
              })
            : []
        const compacted = await summarizeHistory({
          history,
          signal: controller.signal,
          language: outputLanguage.name,
          ...(suppressed.length ? { suppressed } : {}),
          stream: ({ messages, signal }) =>
            summaryGateway.stream({ messages, tools: [], signal, task: 'qa', thinking: false }),
        })
        history = compacted.messages
        // 请求期摘要落库：下一轮优先复用，活跃会话不必每轮重算。
        if (
          persist &&
          isDesktop() &&
          compacted.summarized &&
          compacted.coveredUntil &&
          compacted.summary
        ) {
          await assistantMemoryHost
            .saveEpisode({
              sessionId,
              summary: compacted.summary,
              coveredUntil: compacted.coveredUntil,
            })
            .catch(() => undefined)
        }
      }
    }
  }
  const baseMessages = input.resume ? [] : await buildAssistantBaseMessages({ ...input, history })

  // 跨重启补算：先处理本会话的到期任务，再走进程内空闲补算。
  // 成功后删任务；失败一小时后再试，三次后由 Rust 侧保留 failed 供诊断查看。
  if (persist && isDesktop() && !input.resume) {
    const due = await assistantConsolidationDue(Date.now(), 5).catch(() => [])
    const job = due.find((item) => item.sessionId === sessionId)
    if (job) {
      const written = await assistantMemoryHost
        .consolidateNow({
          sessionId,
          scope: job.scope,
          ...(job.bookId ? { bookId: job.bookId } : {}),
          gateway: summaryGateway,
          checkBudget: () => budget.checkRequest().allowed,
          language: outputLanguage.name,
        })
        .catch(() => false)
      if (written) {
        await assistantConsolidationFinish(sessionId).catch(() => undefined)
      } else {
        await assistantConsolidationRetry({
          sessionId,
          error: '巩固未完成：未满足门槛、预算不足或模型调用失败',
          retryAt: Date.now() + 60 * 60 * 1000,
        }).catch(() => undefined)
      }
    }
  }

  // 空闲补算：在写入本轮用户消息之前判断，才能看到真实的闲置时长。
  // 不阻塞回答，失败静默；预算守卫与单飞锁在巩固模块内。
  if (persist && isDesktop() && !input.resume) {
    assistantMemoryHost.schedule({
      sessionId,
      scope: scope === 'library' ? 'library' : 'book',
      ...(input.bookId ? { bookId: input.bookId } : {}),
      gateway: summaryGateway,
      checkBudget: () => budget.checkRequest().allowed,
      language: outputLanguage.name,
    })
  }

  if (persist && isDesktop()) {
    try {
      await assistantSessionEnsure(
        sessionId,
        scope === 'library' ? 'library' : 'book',
        scope === 'library' ? null : input.bookId,
        null,
      )
      if (!input.resume) {
        await assistantMessageAppend({
          id: userMessageId,
          sessionId,
          parentId: input.parentId ?? null,
          role: 'user',
          contentJson: JSON.stringify({ role: 'user', content: prompt }),
          uiJson: null,
        })
      }
    } catch (error) {
      console.warn('助手会话写入失败', error)
    }
  }

  // 没有审批入口就不注册写工具：书中内容无法让助手自行入队或建卡。
  // 项目读工具与书籍无关，全库/学习页也要注册，否则那些页面只剩纯问答。
  const projectReadTools = createProjectReadTools({
    invoke: (command, args) => invoke(command, args),
    bookId: input.bookId || undefined,
    projectId: input.pageContext?.projectId,
  })
  // 项目写工具同样只在有审批回调时注册；每次写入由 Rust 侧记审计，可撤销。
  const projectWriteTools =
    profile.assistantAdvanced && input.onApproval
      ? createProjectWriteTools({
          invoke: (command, args) => invoke(command, args),
          projectId: input.pageContext?.projectId,
          sourceId: sessionId,
        })
      : []
  // 文件夹导入：路径只能来自用户的原生选择器，工具只拿 scanId；没有扫描就没有入口。
  const projectImportTools =
    profile.assistantAdvanced && input.pageContext?.scan && input.onApproval
      ? createProjectImportTools({
          invoke: (command, args) => invoke(command, args),
          scanId: input.pageContext.scan.scanId,
          sourceId: sessionId,
        })
      : []
  const baseTools: ToolExecutor[] = !toolDeps
    ? [...projectReadTools, ...projectWriteTools, ...projectImportTools]
    : profile.assistantAdvanced && input.onApproval
      ? [
          ...createReadTools(toolDeps),
          ...createWriteTools(toolDeps),
          ...projectReadTools,
          ...projectWriteTools,
          ...projectImportTools,
        ]
      : [...createReadTools(toolDeps), ...projectReadTools, ...projectImportTools]
  // 第三方插件能力：只有已启用、声明给助手且有执行器的条目才会变成工具。
  // 执行面是 iframe，移动壳不创建，因此整张插件工具表都不注册。
  // 没有审批入口时只接只读能力，写操作不进工具表。
  const pluginTools =
    profile.assistantAdvanced && isDesktopShell()
      ? buildPluginToolExecutors({
          plugins: userPluginCatalog(),
          call: callPluginTool,
          providerTools: registeredProviderTools,
          allowWrite: Boolean(input.onApproval),
          reservedNames: baseTools.map((tool) => tool.name),
        })
      : { executors: [], declaredIds: [] }
  // 内置技能：只保留工具齐全的技能（无写审批时「知识整理」不出现）。
  // 桌面端由 skill_load 按需加载正文，运行时按白名单收窄工具面；
  // 移动端工具集已裁剪，暂不接技能加载（设计文档 §9）。
  const skillRuntime: SkillRuntime = {}
  const availableToolNames = new Set(baseTools.map((tool) => tool.name))
  const availableSkills = !profile.assistantAdvanced
    ? []
    : fitSkillBudgets(builtinSkills(), settings.assistant.maxSteps).filter((skill) =>
        skill.tools.every((name) => availableToolNames.has(name)),
      )
  const skillTools =
    availableSkills.length > 0 ? createSkillTools(availableSkills, skillRuntime) : []
  const registeredTools: ToolExecutor[] = [
    ...baseTools,
    ...skillTools,
    ...pluginTools.executors,
  ].filter(
    (tool) =>
      !profile.assistantTools ||
      (tool.permission === 'read' && profile.assistantTools.includes(tool.name)),
  )
  // 技能生效期间只放行白名单工具；skill_load 自身与普通问答不受影响。
  const tools: ToolExecutor[] = applySkillPolicy(registeredTools, skillRuntime)

  // 图运行时按需加载：LangGraph 及其序列化器不进首屏包。
  const [
    {
      AgentBudgetError,
      GlossaRunCollector,
      SqliteCheckpointSaver,
      createAgentGraph,
      createChatGraph,
      parseModeState,
      pendingToolApprovals,
      runChat,
    },
    checkpoints,
  ] = await Promise.all([import('@glossa/assistant/graph'), import('../../lib/checkpoint-store')])
  const checkpointStore = checkpoints.createCheckpointStore()
  const checkpointer = new SqliteCheckpointSaver(checkpointStore)
  // 过程数据采集：框架 llm/tool/chain span 由 collector 入库，产品事件在 events() 补。
  // 仅桌面壳启用；trace 任何失败都不影响回答（begin/finish/append 均吞错）。
  const traceEnabled = profile.capabilities.observability && isDesktopShell()
  const traceStore = createTauriTraceStore()
  const collector = new GlossaRunCollector(traceStore, runId)
  const traceStartedAt = Date.now()
  let recallAttempts = 0
  let recallMs = 0
  let recallChars = 0
  let recallFinalPassages = 0
  let recallFinalWindow = 'none'
  const stepBudget = settings.assistant.maxSteps
  // 阅读位置只限制「不能剧透」；没有 bound（整书/书库模式）时不加这条。
  const bound = toolDeps ? input.bound : undefined
  const boundLabel = bound
    ? (await listChapters(input.bookId)).find((chapter) => chapter.idx === bound.chapterIndex)
        ?.label
    : undefined
  // 插件能力目录：让助手知道装了哪些能力、哪些能直接调用、哪些要用户自己触发。
  // 条目来自插件清单，只作参考元数据；渲染层已压平换行并限定篇幅。
  const plugins = profile.assistantAdvanced ? userPluginCatalog() : []
  const capabilityCatalog = buildCapabilityCatalog({
    plugins,
    // 声明 id 带命名空间点号，模型函数名不能带；目录按声明 id 匹配执行器。
    executableToolIds: [...registeredTools.map((tool) => tool.name), ...pluginTools.declaredIds],
  })
  const capabilitySection = capabilityCatalogSection(capabilityCatalog)
  // 技能只描述「什么时候用哪些能力」，可调用性从能力目录推导，不另开执行通道。
  // 用户关闭某个技能后立即从提示词消失，不必重载插件。
  const enabledSkills = new Set(
    contributions.listEnabled('skills').map((entry) => `${entry.pluginId}/${entry.id}`),
  )
  const skillSection = skillCatalogSection(
    buildSkillCatalog({
      plugins,
      tools: capabilityCatalog,
      enabledSkills: (pluginId, skillId) => enabledSkills.has(`${pluginId}/${skillId}`),
    }),
  )
  // 内置技能只给触发条件（L0），正文由 skill_load 按需加载；移动端不接。
  const builtinSection = builtinSkillSection(availableSkills)
  const baseSystemPrompt = [
    buildSystemPrompt(outputLanguage),
    buildReadingScopePrompt(
      bound ? { chapterIndex: bound.chapterIndex, chapterLabel: boundLabel } : undefined,
    ),
    scope === 'library' ? buildLibraryScopePrompt() : '',
    builtinSection,
    capabilitySection,
    skillSection,
    // 页面上下文随翻页变化，放最后，避免前面整段稳定前缀跟着漂移。
    buildPageContextPrompt(input.pageContext),
  ]
    .filter((part) => part.trim())
    .join('\n')

  const contextChars =
    baseSystemPrompt.length +
    prompt.length +
    baseMessages.reduce((sum, message) => sum + message.content.length, 0)
  if (traceEnabled) {
    void (async () => {
      const appVersion = await getVersion().catch(() => '')
      await traceStore.begin({
        id: runId,
        traceId: runId,
        sessionId,
        scope,
        mode: runMode,
        provider: gate.providerId,
        model: route.model,
        promptVersion: String(ASSISTANT_PROMPT_VERSION),
        appVersion,
        status: 'running',
        needsRecall: toolDeps ? 1 : 0,
        contextChars,
        startedAt: traceStartedAt,
        lastEventAt: traceStartedAt,
      })
    })().catch(() => undefined)
  }

  const sources: NonNullable<AssistantHistoryMessage['sources']> = []
  const sourceKeys = new Set<string>()
  const collectSources = (result: unknown) => {
    for (const source of normalizeSources((result as { sources?: unknown })?.sources, 32)) {
      const identity = source.path ?? source.cfi ?? source.chapterId ?? ''
      const key = `${source.path ? 'path' : source.cfi ? 'cfi' : 'chapter'}:${source.bookId ?? ''}:${identity}`
      if (sourceKeys.has(key)) continue
      sourceKeys.add(key)
      sources.push(source)
      if (sources.length >= MAX_HISTORY_SOURCES) break
    }
  }

  const chatGraph = createChatGraph({
    ports: {
      // 模式进度是辅助状态：读不到就按新会话开始，不阻塞回答。
      loadModeState: async () => {
        if (!persist || !isDesktop()) return undefined
        try {
          return parseModeState(await assistantSessionModeStateGet(sessionId))
        } catch (error) {
          console.warn('助手模式状态读取失败', error)
          return undefined
        }
      },
      // 记忆块与召回同层，随最后一条用户消息下发；读不到就不注入。
      loadMemory: async ({ sessionId: memorySessionId, bookId, scope: runScope }) => {
        if (!persist || !isDesktop()) return undefined
        const memory = await assistantMemoryHost.load({
          sessionId: memorySessionId,
          scope: runScope === 'library' ? 'library' : 'book',
          ...(bookId ? { bookId } : {}),
        })
        return memory.block ? { block: memory.block } : undefined
      },
      recall: async ({ query, limit }) => {
        const started = Date.now()
        recallAttempts += 1
        const recordRecall = <T>(
          passages: T[],
          retrievalMode: 'hybrid' | 'wiki',
        ): { passages: T[]; retrievalMode: 'hybrid' | 'wiki' } => {
          recallMs += Date.now() - started
          recallFinalPassages = passages.length
          recallChars = passages.reduce(
            (sum, p) => sum + ((p as { text?: string }).text?.length ?? 0),
            0,
          )
          recallFinalWindow = retrievalMode
          if (traceEnabled) {
            collector.appendEvent('recall.result', {
              total: passages.length,
              window: retrievalMode,
              durationMs: Date.now() - started,
            })
          }
          return { passages, retrievalMode }
        }
        if (!toolDeps) {
          return recordRecall(await recallLibraryPassages(query, limit, searchLibrary), 'wiki')
        }
        // wiki 命中时直接读知识页，不再重复召回原文（设计文档 §9.2）。
        const wiki = (await toolDeps.searchWiki?.(query, Math.min(limit, 4))) ?? []
        if (wiki.length > 0) {
          return recordRecall(wiki, 'wiki')
        }
        const hits = await toolDeps.searchText(query, limit)
        return recordRecall(
          hits.map((hit) => ({
            id: `cfi:${hit.cfi}`,
            text: hit.text,
            cfi: hit.cfi,
            bookId: input.bookId,
            ...(hit.chapterId ? { chapterId: hit.chapterId } : {}),
            chapterIndex: hit.chapterIndex,
          })),
          'hybrid',
        )
      },
      commit: async ({ messages, citations, modeState }) => {
        // 引用到的片段也要进来源，界面才能从答案跳回原文。
        for (const citation of citations?.citations ?? []) {
          collectSources({
            sources: [
              {
                ...(citation.cfi ? { cfi: citation.cfi } : {}),
                ...(citation.path ? { path: citation.path } : {}),
                ...(citation.bookId ? { bookId: citation.bookId } : {}),
                ...(citation.chapterId ? { chapterId: citation.chapterId } : {}),
                ...(typeof citation.chapterIndex === 'number'
                  ? { chapterIndex: citation.chapterIndex }
                  : {}),
              },
            ],
          })
        }
        const answer = [...messages]
          .reverse()
          .find((message) => message.role === 'assistant' && message.content.trim())
        if (!answer || !persist || !isDesktop()) return { sessionVersion: 0 }
        try {
          await assistantMessageAppend({
            id: assistantMessageId,
            sessionId,
            // 恢复运行没有新的用户消息，回答挂到会话根上。
            parentId: input.resume ? null : userMessageId,
            role: 'assistant',
            contentJson: JSON.stringify({ role: 'assistant', content: answer.content }),
            uiJson:
              citations || sources.length > 0
                ? JSON.stringify({
                    sources,
                    ...(citations && {
                      citationAssessment: {
                        sourceStatus: citations.sourceStatus,
                        support: citations.support,
                      },
                    }),
                  })
                : null,
          })
          if (modeState) {
            await assistantSessionModeStateSet(sessionId, JSON.stringify(modeState))
          }
          // 回答已落库：登记一次补算，应用关闭后也不会丢掉这次巩固机会。
          await assistantConsolidationEnqueue({
            sessionId,
            bookId: scope === 'library' ? null : (input.bookId ?? null),
            scope: scope === 'library' ? 'library' : 'book',
            dueAt: Date.now() + CONSOLIDATION_MIN_IDLE_MS,
          }).catch(() => undefined)
        } catch (error) {
          console.warn('助手回答写入失败', error)
        }
        return { sessionVersion: 0 }
      },
    },
    createAgent: (systemPrompt) =>
      createAgentGraph(
        {
          stream: (request) => {
            const decision = budget.checkRequest()
            if (!decision.allowed) throw new AgentBudgetError(decision.code)
            return gateway.stream(request)
          },
          tools,
          signal: controller.signal,
          runId,
          task: 'qa',
          systemPrompt,
        },
        { checkpointer, stepBudget },
      ),
    checkpointer,
  })

  const threadId = assistantThreadId(sessionId)
  if (input.resume) {
    if ((await pendingToolApprovals(chatGraph, threadId)).length === 0) {
      throw new Error(translate('没有待确认的操作'))
    }
  } else {
    // 新问题优先：上一进程留下的写审批一律丢弃，绝不执行旧操作。
    if ((await pendingToolApprovals(chatGraph, threadId)).length > 0) {
      await checkpointer.deleteThread(threadId)
    }
  }

  const loopEvents = runChat(
    chatGraph,
    {
      messages: input.resume ? [] : [...baseMessages, { role: 'user', content: prompt }],
      persistedCount: input.resume ? 0 : baseMessages.length + 1,
      sessionId,
      mode: runMode,
      scope,
      bookId: input.bookId,
      stepBudget,
      systemPrompt: baseSystemPrompt,
    },
    {
      threadId,
      runId,
      signal: controller.signal,
      callbacks: traceEnabled ? [collector] : undefined,
      ...(input.resume ? { resume: { decision: input.resume } } : {}),
      approval: async (request) => {
        const outcome = await (async () => {
          if (controller.signal.aborted) return 'cancelled' as const
          const tool = tools.find((candidate) => candidate.name === request.name)
          if (!input.onApproval || !tool) return 'rejected' as const
          try {
            return await input.onApproval(
              {
                id: request.toolCallId,
                name: request.name,
                arguments: request.args,
              },
              tool,
            )
          } catch {
            return 'rejected' as const
          }
        })()
        if (traceEnabled && outcome !== 'cancelled') {
          collector.appendEvent('approval.decided', {
            name: request.name,
            outcome: outcome === 'allowed-once' ? 'allowed' : 'rejected',
          })
        }
        return outcome
      },
    },
  )

  async function* events(): AsyncGenerator<AssistantEvent> {
    let finalStatus = 'completed'
    let finishReason = 'completed'
    let errorMessage = ''
    try {
      for await (const event of loopEvents) {
        if (event.type === 'tool.finished' && event.ok) collectSources(event.result)
        if (event.type === 'citation') {
          collectSources({
            sources: [
              {
                ...(event.cfi ? { cfi: event.cfi } : {}),
                ...(event.path ? { path: event.path } : {}),
                ...(event.bookId ? { bookId: event.bookId } : {}),
                ...(event.chapterId ? { chapterId: event.chapterId } : {}),
                ...(typeof event.chapterIndex === 'number'
                  ? { chapterIndex: event.chapterIndex }
                  : {}),
              },
            ],
          })
        }
        if (event.type === 'run.finished') {
          finalStatus = 'completed'
          finishReason = event.reason
        } else if (event.type === 'run.failed') {
          finalStatus = 'failed'
          finishReason = 'failed'
          errorMessage = event.message
        } else if (event.type === 'run.aborted') {
          finalStatus = 'aborted'
          finishReason = 'aborted'
          if (traceEnabled) collector.appendEvent('run.aborted', {})
        }
        yield event
      }
    } finally {
      input.signal?.removeEventListener('abort', onAbort)
      if (traceEnabled) {
        const m = collector.metrics()
        const endedAt = Date.now()
        void traceStore
          .finish(runId, {
            status: finalStatus,
            finishReason,
            durationMs: endedAt - traceStartedAt,
            endedAt,
            stepCount: m.modelCalls,
            modelCalls: m.modelCalls,
            toolCalls: m.toolCalls,
            inputTokens: m.inputTokens,
            outputTokens: m.outputTokens,
            citationCount: sources.length,
            contextChars,
            needsRecall: toolDeps ? 1 : 0,
            recallAttempts,
            recallFinalPassages,
            recallFinalWindow,
            recallMs,
            recallChars,
            ...(errorMessage ? { errorMessage: redactSecrets(errorMessage).slice(0, 500) } : {}),
          })
          .catch(() => undefined)
      }
    }
  }

  return {
    ok: true,
    runId,
    sessionId,
    userMessageId,
    assistantMessageId,
    events: events(),
    cancel: () => controller.abort(),
  }
}

/** 只读检查点，恢复上次进程留下的写工具审批；不会装配 agent。 */
export async function pendingAssistantApproval(
  sessionId: string,
): Promise<PendingAssistantApproval[]> {
  if (!isDesktop()) return []
  const [{ SqliteCheckpointSaver, createChatGraph, pendingToolApprovals }, checkpoints] =
    await Promise.all([import('@glossa/assistant/graph'), import('../../lib/checkpoint-store')])
  const store = checkpoints.createCheckpointStore()
  const graph = createChatGraph({
    ports: {
      recall: async () => ({ passages: [], retrievalMode: 'keyword' }),
      commit: async () => ({ sessionVersion: 0 }),
    },
    createAgent: () => {
      throw new Error('只读检查点不会装配 agent')
    },
    checkpointer: new SqliteCheckpointSaver(store),
  })
  const threadId = assistantThreadId(sessionId)
  const pending = await pendingToolApprovals(graph, threadId)
  if (pending.length === 0) return []
  /**
   * 上次进程执行工具时崩溃：检查点里既留着待审批的中断，又已经记下过批准，
   * 续跑会直接重放工具。这种残留不能再按“待确认”给用户看（点取消也拦不住）。
   * `__resume__` 说明中断已被答复过，`__error__` 说明那次续跑中途失败。
   */
  const latest = await store.latest(threadId, '')
  if (latest) {
    const writes = await store.listWrites(threadId, '', latest.checkpointId)
    if (writes.some((write) => write.channel === '__error__' || write.channel === '__resume__')) {
      return []
    }
  }
  return pending
}

import { invoke } from '@tauri-apps/api/core'
import {
  CLI_NAMES,
  checkAiGate,
  hasAiKey,
  loadAiSettings,
  pickAiProvider,
  sourceAllowedOnPlatform,
  type AiCli,
  type AiProviderEntry,
  type AiSettings,
  type AiSourceId,
} from './ai/settings.ts'
import { createAiGateway } from './ai/gateway.ts'
import { generateWithSource } from './ai/sources.ts'
import { isDesktop, isDesktopShell } from '../lib/api'
import { translate } from '../lib/i18n/catalog.ts'
import {
  isRtlTag,
  LOCALE_LIST,
  matchLocale,
  promptLocaleName,
  resolveTranslationMode,
  systemLocale,
  type TranslationMode,
} from '../lib/language'
import { loadGlobalSetting, loadScopedSetting, saveSetting } from '../lib/settings'

export { resolveTranslationMode }
export type { TranslationMode }

export interface GlossaryEntry {
  source: string
  target: string
}

export interface GlossarySetting {
  version: 1
  entries: GlossaryEntry[]
}

export interface TranslationSettings {
  targetLang: string
  glossary: GlossarySetting
}

/** 目标语言默认取系统语言，而不是界面语言；界面语言可能是用户临时切换的。 */
export const translationDefaults = (): TranslationSettings => ({
  targetLang: systemLocale(),
  glossary: { version: 1, entries: [] },
})

/** 目标语言与「AI 输出语言」共用同一份语言表，加语种只需改 language.ts。 */
export const TRANSLATION_TARGETS: Array<{ value: string; label: string }> = LOCALE_LIST.map(
  (entry) => ({
    value: entry.tag,
    label: entry.nativeName,
  }),
)

export const TRANSLATION_PROMPT_VERSION = 2
/** 释义与翻译共用缓存表，用独立的提示词版本把两类结果分开。 */
export const EXPLAIN_PROMPT_VERSION = 100
export const TRANSLATION_BATCH_PARAGRAPHS = 4
export const TRANSLATION_BATCH_CHARS = 3000
export const TRANSLATION_CONCURRENCY = 2

const GLOSSARY_LIMIT = 5000
const GLOSSARY_PROMPT_LIMIT = 200

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** 允许带脚本/地区子标签（zh-Hant-TW、pt-BR、es-419），上限 4 段。 */
const TARGET_PATTERN = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8}){0,3}$/

export function normalizeGlossary(raw: unknown): GlossarySetting {
  if (!isRecord(raw) || !Array.isArray(raw.entries)) {
    return { version: 1, entries: [] }
  }
  const entries: GlossaryEntry[] = []
  for (const item of raw.entries.slice(0, GLOSSARY_LIMIT)) {
    if (!isRecord(item)) continue
    const source = typeof item.source === 'string' ? item.source.trim() : ''
    const target = typeof item.target === 'string' ? item.target.trim() : ''
    if (!source || !target) continue
    if (source.length > 256 || target.length > 256) continue
    entries.push({ source, target })
  }
  return { version: 1, entries }
}

export function normalizeTranslationSettings(
  target: unknown,
  glossary: unknown,
): TranslationSettings {
  const resolvedTarget =
    typeof target === 'string' && TARGET_PATTERN.test(target.trim())
      ? (matchLocale(target.trim()) ?? target.trim())
      : systemLocale()
  return {
    targetLang: resolvedTarget,
    glossary: normalizeGlossary(glossary),
  }
}

/** 目标语言支持单书覆盖；术语表按全局共享。 */
export async function loadTranslationSettings(
  bookId?: string | null,
): Promise<TranslationSettings> {
  const [target, glossary] = await Promise.all([
    loadScopedSetting('translate.target', bookId),
    loadGlobalSetting('translate.glossary'),
  ])
  return normalizeTranslationSettings(target, glossary)
}

/** 目标语言可写入本书（storageScope 为 bookId），术语表始终全局共享。 */
export async function saveTranslationSettings(
  settings: TranslationSettings,
  storageScope: string = 'global',
): Promise<void> {
  await saveSetting('translate.target', storageScope, settings.targetLang)
  await saveSetting('translate.glossary', 'global', normalizeGlossary(settings.glossary))
}

// ---------------------------------------------------------------------------
// 引擎解析：翻译固定走 AI 服务（云端或本地 Ollama / LM Studio）
// ---------------------------------------------------------------------------

export type EngineChoice = {
  providerId: string
  model: string | null
  targetLang: string
} & ({ provider: AiProviderEntry; cli?: never } | { cli: AiCli; provider?: never })

export type TranslationErrorCode =
  'not_desktop' | 'offline' | 'engine_unavailable' | 'engine_failed'

export class TranslationError extends Error {
  readonly code: TranslationErrorCode

  constructor(code: TranslationErrorCode, message: string) {
    super(message)
    this.name = 'TranslationError'
    this.code = code
  }
}

export interface EngineResolution {
  ok: boolean
  engine?: EngineChoice
  code?: TranslationErrorCode
  message?: string
}

const isOffline = (): boolean => typeof navigator !== 'undefined' && navigator.onLine === false

/** 本地模型（Ollama / LM Studio）不走外网，断网时仍可用。 */
export const isLocalBaseUrl = (baseUrl: string | undefined): boolean =>
  typeof baseUrl === 'string' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(baseUrl)

export async function resolveTranslationEngine(
  settings: TranslationSettings,
  options: { ai?: AiSettings; selected?: AiSourceId | null; forSelection?: boolean } = {},
): Promise<EngineResolution> {
  if (!isDesktop()) {
    return { ok: false, code: 'not_desktop', message: translate('翻译需要在桌面应用中使用') }
  }

  const ai = options.ai ?? (await loadAiSettings())
  const configuredSource =
    options.selected === null
      ? undefined
      : (options.selected ?? (options.forSelection ? ai.assistant.sources?.translate : undefined))
  const source = sourceAllowedOnPlatform(configuredSource, ai) ? configuredSource : undefined
  if (source?.startsWith('cli:')) {
    if (!isDesktopShell() || ai.assistant.localOnly || isOffline()) {
      return {
        ok: false,
        code: isOffline() ? 'offline' : 'engine_unavailable',
        message: translate('当前无法使用本机 CLI，请选择其他来源'),
      }
    }
    const cli = source.slice(4) as AiCli
    return {
      ok: true,
      engine: { providerId: source, cli, model: null, targetLang: settings.targetLang },
    }
  }
  const requestedId = source?.slice(9)
  const resolved = requestedId
    ? ai.providers[requestedId] && { id: requestedId, provider: ai.providers[requestedId] }
    : pickAiProvider(ai)
  if (!resolved) {
    return {
      ok: false,
      code: 'engine_unavailable',
      message: translate(
        isDesktopShell()
          ? '尚未配置 AI 服务：请在设置 → AI 服务中添加云端服务商，或接入本地 Ollama / LM Studio'
          : '在「设置 → AI 与模型」填写在线服务商与 API Key 后再试。',
      ),
    }
  }
  if (ai.assistant.localOnly && !isLocalBaseUrl(resolved.provider.baseUrl)) {
    return { ok: false, code: 'engine_unavailable', message: translate('当前只允许本地模型') }
  }

  if (isOffline() && !isLocalBaseUrl(resolved.provider.baseUrl)) {
    return { ok: false, code: 'offline', message: translate('当前处于离线状态，联网后再试') }
  }

  const ready = resolved.provider.noKey || (await hasAiKey(resolved.id))
  if (!ready) {
    return {
      ok: false,
      code: 'engine_unavailable',
      message: translate(
        isDesktopShell()
          ? 'AI 服务尚未填写 API Key；本地模型可在服务商里勾选「无需 Key」'
          : '在「设置 → AI 与模型」填写在线服务商与 API Key 后再试。',
      ),
    }
  }

  return {
    ok: true,
    engine: {
      providerId: resolved.id,
      provider: resolved.provider,
      model: resolved.provider.model || null,
      targetLang: settings.targetLang,
    },
  }
}

export const engineLabel = (engine: EngineChoice): string =>
  engine.cli ? `CLI · ${CLI_NAMES[engine.cli]}` : `LLM · ${engine.model ?? translate('默认模型')}`

export const providerKey = (engine: EngineChoice): string =>
  engine.cli ? engine.providerId : `llm:${engine.providerId}`

// ---------------------------------------------------------------------------
// 缓存
// ---------------------------------------------------------------------------

export const hashText = (text: string): string => {
  let high = 0x811c9dc5
  let low = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    high ^= code & 0xff
    high = Math.imul(high, 0x01000193) >>> 0
    low ^= code >>> 8
    low = Math.imul(low, 0x01000193) >>> 0
  }
  return `${high.toString(16).padStart(8, '0')}${low.toString(16).padStart(8, '0')}`
}

export function glossaryVersion(glossary: GlossarySetting): number {
  const canonical = glossary.entries
    .map((entry) => `${entry.source}\u0000${entry.target}`)
    .sort()
    .join('\u0001')
  return parseInt(hashText(canonical).slice(-8), 16) >>> 0
}

interface CacheKeyInput {
  bookId: string | null
  sectionIndex: number
  engine: EngineChoice
  glossary: GlossarySetting
  mode?: TranslationMode
}

const promptVersionFor = (mode: TranslationMode = 'translate'): number =>
  mode === 'explain' ? EXPLAIN_PROMPT_VERSION : TRANSLATION_PROMPT_VERSION

const cacheScope = (input: CacheKeyInput) => ({
  bookId: input.bookId,
  sectionIndex: input.sectionIndex,
  targetLang: input.engine.targetLang,
  provider: providerKey(input.engine),
  model: input.engine.model,
  promptVersion: promptVersionFor(input.mode),
  glossaryVersion: glossaryVersion(input.glossary),
})

interface CachedTranslation {
  translatedText: string
  provider: string
  model: string | null
  createdAt: number
}

const cacheLookup = async (query: {
  bookId: string | null
  sectionIndex: number
  paragraphId: string
  sourceHash: string
  sourceLang: string
  targetLang: string
  provider: string
  model: string | null
  promptVersion: number
  glossaryVersion: number
}): Promise<CachedTranslation | null> => {
  try {
    return await invoke<CachedTranslation | null>('translation_cache_lookup', {
      query,
    })
  } catch {
    return null
  }
}

const cacheStore = async (entry: {
  bookId: string | null
  sectionIndex: number
  paragraphId: string
  sourceHash: string
  sourceLang: string
  targetLang: string
  provider: string
  model: string | null
  promptVersion: number
  glossaryVersion: number
  sourceText: string
  translatedText: string
}): Promise<void> => {
  try {
    await invoke('translation_cache_store', { entry })
  } catch {
    // 缓存失败不影响本次译文返回
  }
}

export interface SectionTranslationEntry {
  paragraphId: string
  sourceHash: string
  translatedText: string
}

/** 一次取回整节缓存，批量翻译不必逐段回查。 */
export async function loadSectionTranslations(
  input: CacheKeyInput,
): Promise<SectionTranslationEntry[]> {
  if (!isDesktop()) return []
  try {
    return await invoke<SectionTranslationEntry[]>('translation_cache_section', {
      query: cacheScope(input),
    })
  } catch {
    return []
  }
}

export type ChapterTranslationStatus = 'partial' | 'complete'

export async function getChapterTranslationStatus(
  input: CacheKeyInput,
): Promise<ChapterTranslationStatus | null> {
  if (!isDesktop() || input.bookId === null) return null
  try {
    const status = await invoke<string | null>('translation_chapter_status_get', {
      bookId: input.bookId,
      sectionIndex: input.sectionIndex,
      targetLang: input.engine.targetLang,
      provider: providerKey(input.engine),
    })
    return status === 'complete' || status === 'partial' ? status : null
  } catch {
    return null
  }
}

export async function setChapterTranslationStatus(
  input: CacheKeyInput & { status: ChapterTranslationStatus },
): Promise<void> {
  if (!isDesktop() || input.bookId === null) return
  try {
    await invoke('translation_chapter_status_set', {
      bookId: input.bookId,
      sectionIndex: input.sectionIndex,
      targetLang: input.engine.targetLang,
      provider: providerKey(input.engine),
      status: input.status,
    })
  } catch {
    // 状态写入失败只影响下次重放，不影响本次翻译
  }
}

export const clearTranslationCache = async (bookId?: string | null): Promise<number> => {
  if (!isDesktop()) return 0
  return invoke<number>('clear_translation_cache', { bookId: bookId ?? null })
}

// ---------------------------------------------------------------------------
// 翻译执行
// ---------------------------------------------------------------------------

export interface TranslateParagraphInput {
  bookId: string | null
  sectionIndex: number
  paragraphId: string
  sourceHash: string
  text: string
  engine: EngineChoice
  glossary: GlossarySetting
  mode?: TranslationMode
  ai?: AiSettings
  authorizedIdentity?: string
  signal?: AbortSignal
  /** 流式增量；只在实际请求时回调，缓存命中不回调。 */
  onDelta?(text: string): void
  /** 供应商回报的用量；不支持时不会触发。 */
  onUsage?(usage: StreamUsage): void
}

export interface StreamUsage {
  inputTokens?: number
  outputTokens?: number
}

export interface TranslationResult {
  text: string
  providerId: string
  label: string
  targetLang: string
  mode: TranslationMode
  cached: boolean
  /** 本次请求的 token 数；缓存命中或供应商不回报时为空。 */
  usage?: StreamUsage
}

/** 译文块按目标语设置书写方向；未内置的 RTL 语种（fa/he/ur 等）同样生效。 */
export const isRtlLanguage = (code: string): boolean => isRtlTag(code)

/** 提示词里用「中文名（原生名, 标签）」，模型对多语种目标更稳。 */
const targetLabel = (code: string): string => promptLocaleName(code)

const glossaryPrompt = (glossary: GlossarySetting): string => {
  if (glossary.entries.length === 0) return ''
  const entries = glossary.entries
    .slice(0, GLOSSARY_PROMPT_LIMIT)
    .map((entry) => `${entry.source} → ${entry.target}`)
    .join('\n')
  return `必须遵守以下术语对照，术语在译文中保持给定译法：\n${entries}`
}

const singleSystemPrompt = (engine: EngineChoice, glossary: GlossarySetting): string =>
  [
    '你是专业图书译者。只输出译文本身，不要解释、不要添加引号或前后缀。',
    `把用户给出的段落翻译成${targetLabel(engine.targetLang)}。`,
    glossaryPrompt(glossary),
  ]
    .filter((line) => line !== '')
    .join('\n')

const explainSystemPrompt = (engine: EngineChoice): string =>
  [
    '你是阅读与语言助手。用户给出的是需要理解的原文，不要翻译，也不要逐句复述。',
    `用${targetLabel(engine.targetLang)}说明：关键词语的意思、整段在说什么、以及值得留意的言外之意。`,
    '如果输入是词语或短语，给出常用义与它在上下文中的具体所指。',
    '只输出释义正文，不要标题，也不要说明你在做什么。',
  ].join('\n')

const batchSystemPrompt = (engine: EngineChoice, glossary: GlossarySetting): string =>
  [
    `你是专业图书译者。输入是 JSON 字符串数组，按顺序把每个元素翻译成${targetLabel(
      engine.targetLang,
    )}。`,
    '只输出一个与输入等长的 JSON 字符串数组，不要解释、不要 Markdown 代码块；数组元素顺序必须与输入一一对应。',
    glossaryPrompt(glossary),
  ]
    .filter((line) => line !== '')
    .join('\n')

const isAbort = (error: unknown): boolean => error instanceof Error && error.name === 'AbortError'

export function selectionTranslationInstruction(
  engine: EngineChoice,
  glossary: GlossarySetting,
  mode: TranslationMode,
): string {
  return mode === 'explain' ? explainSystemPrompt(engine) : singleSystemPrompt(engine, glossary)
}

const gateTranslation = async (engine: EngineChoice, ai?: AiSettings): Promise<void> => {
  if (engine.cli) return
  const settings = ai ?? (await loadAiSettings())
  const gate = await checkAiGate(settings, engine.providerId)
  if (gate.allowed) return
  if (gate.code === 'offline') {
    throw new TranslationError('offline', gate.message ?? translate('当前处于离线状态'))
  }
  if (
    gate.code === 'not_configured' ||
    gate.code === 'missing_key' ||
    gate.code === 'not_desktop'
  ) {
    throw new TranslationError('engine_unavailable', gate.message ?? translate('AI 服务未配置'))
  }
  throw new TranslationError('engine_failed', gate.message ?? translate('AI 请求被拒绝'))
}

const streamText = async (
  engine: EngineChoice,
  system: string,
  user: string,
  options: {
    taskId: string
    signal?: AbortSignal
    authorizedIdentity?: string
    onDelta?(text: string): void
    onUsage?(usage: StreamUsage): void
  },
): Promise<string> => {
  if (engine.cli) {
    try {
      return await generateWithSource({
        source: `cli:${engine.cli}`,
        task: 'translate',
        instruction: system,
        material: user,
        signal: options.signal ?? new AbortController().signal,
        authorizedIdentity: options.authorizedIdentity,
        onDelta: options.onDelta,
      })
    } catch (error) {
      if (isAbort(error)) throw error
      throw new TranslationError(
        'engine_failed',
        error instanceof Error ? error.message : translate('LLM 翻译失败'),
      )
    }
  }
  const runId = `translate:${crypto.randomUUID()}`
  const gateway = createAiGateway(engine.providerId, engine.provider, {
    runId,
    task: 'translate',
  })
  let text = ''
  try {
    for await (const chunk of gateway.stream({
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      tools: [],
      signal: options.signal ?? new AbortController().signal,
      task: 'translate',
      runId,
      usageId: `${runId}:${options.taskId}`,
    })) {
      if (chunk.type === 'text') {
        text += chunk.text
        options.onDelta?.(chunk.text)
      } else if (chunk.type === 'usage') {
        options.onUsage?.({
          inputTokens: chunk.inputTokens,
          outputTokens: chunk.outputTokens,
        })
      }
    }
  } catch (error) {
    if (isAbort(error)) throw error
    throw new TranslationError(
      'engine_failed',
      error instanceof Error ? error.message : translate('LLM 翻译失败'),
    )
  }

  const trimmed = text.trim()
  if (!trimmed) throw new TranslationError('engine_failed', translate('LLM 未返回译文'))
  return trimmed
}

const translateOne = async (input: TranslateParagraphInput): Promise<string> =>
  streamText(
    input.engine,
    selectionTranslationInstruction(input.engine, input.glossary, input.mode ?? 'translate'),
    input.text,
    {
      taskId: input.paragraphId,
      signal: input.signal,
      authorizedIdentity: input.authorizedIdentity,
      onDelta: input.onDelta,
      onUsage: input.onUsage,
    },
  )

const parseBatchTranslations = (raw: string, expected: number): string[] | null => {
  const withoutFence = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
  const start = withoutFence.indexOf('[')
  const end = withoutFence.lastIndexOf(']')
  if (start < 0 || end <= start) return null
  try {
    const parsed: unknown = JSON.parse(withoutFence.slice(start, end + 1))
    if (!Array.isArray(parsed) || parsed.length !== expected) return null
    const texts = parsed.map((item) => (typeof item === 'string' ? item.trim() : ''))
    return texts.every((text) => text !== '') ? texts : null
  } catch {
    return null
  }
}

const translateBatchChunk = async (
  engine: EngineChoice,
  glossary: GlossarySetting,
  paragraphs: Array<{ id: string; text: string }>,
  signal: AbortSignal | undefined,
): Promise<string[]> => {
  const raw = await streamText(
    engine,
    batchSystemPrompt(engine, glossary),
    JSON.stringify(paragraphs.map((paragraph) => paragraph.text)),
    { taskId: paragraphs.map((paragraph) => paragraph.id).join(','), signal },
  )
  const texts = parseBatchTranslations(raw, paragraphs.length)
  if (!texts) {
    throw new TranslationError('engine_failed', translate('批量译文格式不符合要求'))
  }
  return texts
}

/**
 * 先查本机缓存，再按引擎请求。缓存键包含语言、provider/model、
 * prompt 版本与术语表版本，任一项变化都不会复用旧译文。
 */
export async function translateParagraph(
  input: TranslateParagraphInput,
): Promise<TranslationResult> {
  const text = input.text.trim()
  if (!text) throw new TranslationError('engine_failed', translate('没有可翻译的文本'))
  if (isOffline() && !isLocalBaseUrl(input.engine.provider?.baseUrl)) {
    throw new TranslationError('offline', translate('当前处于离线状态，联网后再试'))
  }

  const mode = input.mode ?? 'translate'
  const query = {
    ...cacheScope({ ...input, mode }),
    paragraphId: input.paragraphId,
    sourceHash: input.sourceHash,
    sourceLang: 'auto',
  }

  const cached = await cacheLookup(query)
  if (cached) {
    return {
      text: cached.translatedText,
      providerId: input.engine.providerId,
      label: engineLabel(input.engine),
      targetLang: input.engine.targetLang,
      mode,
      cached: true,
    }
  }

  await gateTranslation(input.engine, input.ai)
  const usageRef: { current?: StreamUsage } = {}
  const translated = await translateOne({
    ...input,
    mode,
    onUsage: (next) => {
      usageRef.current = next
      input.onUsage?.(next)
    },
  })

  await cacheStore({
    ...query,
    sourceText: text,
    translatedText: translated,
  })

  return {
    text: translated,
    providerId: input.engine.providerId,
    label: engineLabel(input.engine),
    targetLang: input.engine.targetLang,
    mode,
    cached: false,
    ...(usageRef.current ? { usage: usageRef.current } : {}),
  }
}

// ---------------------------------------------------------------------------
// 批量翻译（按章 / 全文）
// ---------------------------------------------------------------------------

export interface ParagraphInput {
  /** 与划词翻译一致的 `${section}:${ordinal}`。 */
  id: string
  text: string
}

export interface BatchParagraphResult {
  id: string
  text: string
  cached: boolean
}

export interface BatchProgress {
  done: number
  total: number
  failed: number
  cached: number
}

export interface BatchTranslateInput {
  bookId: string | null
  sectionIndex: number
  paragraphs: ParagraphInput[]
  engine: EngineChoice
  glossary: GlossarySetting
  ai?: AiSettings
  signal?: AbortSignal
  onTranslation?(result: BatchParagraphResult): void
  onProgress?(progress: BatchProgress): void
}

export interface BatchTranslateSummary {
  total: number
  translated: number
  cached: number
  failed: number
  aborted: boolean
  error: string | null
}

interface PendingParagraph extends ParagraphInput {
  sourceHash: string
}

const chunkParagraphs = (paragraphs: PendingParagraph[]): PendingParagraph[][] => {
  const chunks: PendingParagraph[][] = []
  let current: PendingParagraph[] = []
  let chars = 0
  for (const paragraph of paragraphs) {
    const size = paragraph.text.length
    if (
      current.length > 0 &&
      (current.length >= TRANSLATION_BATCH_PARAGRAPHS || chars + size > TRANSLATION_BATCH_CHARS)
    ) {
      chunks.push(current)
      current = []
      chars = 0
    }
    current.push(paragraph)
    chars += size
  }
  if (current.length > 0) chunks.push(current)
  return chunks
}

export async function translateParagraphs(
  input: BatchTranslateInput,
): Promise<BatchTranslateSummary> {
  const pending: PendingParagraph[] = []
  for (const paragraph of input.paragraphs) {
    const text = paragraph.text.trim()
    if (!text) continue
    pending.push({ id: paragraph.id, text, sourceHash: hashText(text) })
  }

  const summary: BatchTranslateSummary = {
    total: pending.length,
    translated: 0,
    cached: 0,
    failed: 0,
    aborted: false,
    error: null,
  }
  if (pending.length === 0) return summary

  const aborted = () => input.signal?.aborted === true
  const progress = (): BatchProgress => ({
    done: summary.translated + summary.cached + summary.failed,
    total: summary.total,
    failed: summary.failed,
    cached: summary.cached,
  })

  const emit = async (
    paragraph: PendingParagraph,
    text: string,
    cached: boolean,
  ): Promise<void> => {
    if (cached) summary.cached += 1
    else summary.translated += 1
    const query = {
      ...cacheScope(input),
      paragraphId: paragraph.id,
      sourceHash: paragraph.sourceHash,
      sourceLang: 'auto',
    }
    if (!cached) {
      await cacheStore({
        ...query,
        sourceText: paragraph.text,
        translatedText: text,
      })
    }
    input.onTranslation?.({ id: paragraph.id, text, cached })
    input.onProgress?.(progress())
  }

  const recordFailure = (error: unknown): void => {
    summary.failed += 1
    if (!summary.error) {
      summary.error =
        error instanceof Error && error.message ? error.message : translate('翻译失败，请稍后重试')
    }
    input.onProgress?.(progress())
  }

  if (isOffline() && !isLocalBaseUrl(input.engine.provider?.baseUrl)) {
    summary.failed = summary.total
    summary.error = translate('当前处于离线状态，联网后再试')
    input.onProgress?.(progress())
    return summary
  }

  try {
    await gateTranslation(input.engine, input.ai)
  } catch (error) {
    summary.failed = summary.total
    summary.aborted = isAbort(error)
    summary.error = error instanceof Error ? error.message : translate('翻译不可用')
    input.onProgress?.(progress())
    return summary
  }

  // 命中缓存的段落先回放，避免批量请求把已译内容重复发送给模型。
  const cachedEntries = await loadSectionTranslations(input)
  const cachedMap = new Map(cachedEntries.map((entry) => [entry.paragraphId, entry]))
  const missing: PendingParagraph[] = []
  for (const paragraph of pending) {
    const hit = cachedMap.get(paragraph.id)
    if (hit && hit.sourceHash === paragraph.sourceHash) {
      await emit(paragraph, hit.translatedText, true)
    } else {
      missing.push(paragraph)
    }
  }

  const chunks = chunkParagraphs(missing)
  let next = 0

  const runChunk = async (chunk: PendingParagraph[]): Promise<void> => {
    if (aborted()) return
    try {
      const texts = await translateBatchChunk(input.engine, input.glossary, chunk, input.signal)
      for (let index = 0; index < chunk.length; index += 1) {
        if (aborted()) return
        await emit(chunk[index], texts[index], false)
      }
    } catch (error) {
      if (isAbort(error) || aborted()) return
      // 批量格式失败时退回逐段请求，单段失败不影响同批其他段落
      for (const paragraph of chunk) {
        if (aborted()) return
        try {
          const text = await translateOne({
            bookId: input.bookId,
            sectionIndex: input.sectionIndex,
            paragraphId: paragraph.id,
            sourceHash: paragraph.sourceHash,
            text: paragraph.text,
            engine: input.engine,
            glossary: input.glossary,
            signal: input.signal,
          })
          await emit(paragraph, text, false)
        } catch (cause) {
          if (isAbort(cause) || aborted()) return
          recordFailure(cause)
        }
      }
    }
  }

  const worker = async (): Promise<void> => {
    while (!aborted()) {
      const index = next
      next += 1
      if (index >= chunks.length) return
      await runChunk(chunks[index])
    }
  }

  const workers = Array.from({ length: Math.min(TRANSLATION_CONCURRENCY, chunks.length) }, () =>
    worker(),
  )
  await Promise.all(workers)

  if (aborted()) summary.aborted = true
  return summary
}

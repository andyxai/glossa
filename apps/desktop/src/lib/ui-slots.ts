import { registerBuiltinUi, uiRegistry, type PluginManifest } from '@glossa/core'
import { isLookupText } from '@glossa/reader'
import type { EntitySummary } from './types'

export interface SelectionActionContext {
  quote: string
  bookId: string | null
  cfi?: string | null
  /** 框选只提供标注动作，不把“第 N 页框选”当正文。 */
  selectionKind?: 'text' | 'region'
  /** 由宿主传入，网络状态变化时能立刻刷新置灰状态。 */
  online?: boolean
  /** action.ask 是否有可用提供方；禁用后入口直接消失。 */
  assistantAvailable?: boolean
  lookup(text: string): void
  ask(text: string): void
  translate(): void
  summarize?(text: string, cfi?: string | null): void
  /** 原文与目标语言相同时，翻译动作改为释义。 */
  translateMode?: 'translate' | 'explain'
  /** 学习动作由宿主接线，未接线时入口消失。 */
  quiz?: (text: string, cfi?: string | null) => void
  explain?: (text: string, cfi?: string | null) => void
  remember?: (text: string, cfi?: string | null) => void
}

export interface SelectionAction {
  id: string
  label: string
  title?: string
  labelFor?(context: SelectionActionContext): string
  titleFor?(context: SelectionActionContext): string | undefined
  isAvailable?(context: SelectionActionContext): boolean
  /** 返回原因时按钮置灰，但选区保留；原因同时作为 title 提示。 */
  unavailableReason?(context: SelectionActionContext): string | null
  run(context: SelectionActionContext): void | Promise<void>
}

export interface SelectionActionView {
  id: string
  label: string
  title?: string
  disabled?: boolean
  onRun(): void
}

const lookupAction: SelectionAction = {
  id: 'action.lookup',
  label: '查词',
  title: '查询选中词语',
  isAvailable: ({ quote, selectionKind }) => selectionKind !== 'region' && isLookupText(quote),
  run: ({ quote, lookup }) => lookup(quote),
}

const askAction: SelectionAction = {
  id: 'action.ask',
  label: '问助手',
  title: '结合选中原文向学习助手提问',
  isAvailable: ({ quote, selectionKind, assistantAvailable }) =>
    selectionKind !== 'region' && quote.trim() !== '' && assistantAvailable !== false,
  run: ({ quote, ask }) => ask(quote),
}

const translateAction: SelectionAction = {
  id: 'action.translate',
  label: '翻译',
  title: '翻译选中段落，并在段后显示对照译文',
  labelFor: ({ translateMode }) => (translateMode === 'explain' ? '查含义' : '翻译'),
  titleFor: ({ translateMode }) =>
    translateMode === 'explain'
      ? '解释选中文字的含义，并在段后显示释义'
      : '翻译选中段落，并在段后显示对照译文',
  isAvailable: ({ quote, selectionKind }) => selectionKind !== 'region' && quote.trim() !== '',
  run: ({ translate }) => translate(),
}

const summaryAction: SelectionAction = {
  id: 'action.summary',
  label: '总结知识点',
  isAvailable: ({ quote, selectionKind, summarize }) =>
    selectionKind !== 'region' && quote.trim() !== '' && Boolean(summarize),
  run: ({ quote, cfi, summarize }) => summarize?.(quote, cfi),
}

const quizAction: SelectionAction = {
  id: 'action.quiz',
  label: '考我',
  title: '就这段原文出一道题，检查是否真的读懂',
  isAvailable: ({ quote, selectionKind, quiz }) =>
    selectionKind !== 'region' && quote.trim() !== '' && typeof quiz === 'function',
  run: ({ quote, cfi, quiz }) => quiz?.(quote, cfi),
}

const explainAction: SelectionAction = {
  id: 'action.explain',
  label: '讲一遍',
  title: '用自己的话讲这段内容，按五个维度检查理解',
  isAvailable: ({ quote, selectionKind, explain }) =>
    selectionKind !== 'region' && quote.trim() !== '' && typeof explain === 'function',
  run: ({ quote, cfi, explain }) => explain?.(quote, cfi),
}

const rememberAction: SelectionAction = {
  id: 'action.remember',
  label: '记住',
  isAvailable: ({ quote, selectionKind, remember }) =>
    selectionKind !== 'region' && quote.trim() !== '' && typeof remember === 'function',
  run: ({ quote, cfi, remember }) => remember?.(quote, cfi),
}

const selectionToolsManifest: PluginManifest = {
  id: 'builtin.selection-tools',
  name: '划词动作',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/selection-tools.js',
  provides: [],
  contributes: {
    ui: [
      { slot: 'selection.toolbar', id: lookupAction.id },
      { slot: 'selection.toolbar', id: askAction.id },
      { slot: 'selection.toolbar', id: translateAction.id },
      { slot: 'selection.toolbar', id: summaryAction.id },
      { slot: 'selection.toolbar', id: quizAction.id },
      { slot: 'selection.toolbar', id: explainAction.id },
      { slot: 'selection.toolbar', id: rememberAction.id },
    ],
  },
  permissions: { required: ['data:read:content'] },
}

if (!uiRegistry.has('selection.toolbar', lookupAction.id)) {
  registerBuiltinUi(selectionToolsManifest, [
    { slot: 'selection.toolbar', id: lookupAction.id, order: 10, value: lookupAction },
  ])
}

if (!uiRegistry.has('selection.toolbar', askAction.id)) {
  registerBuiltinUi(selectionToolsManifest, [
    { slot: 'selection.toolbar', id: askAction.id, order: 20, value: askAction },
  ])
}

if (!uiRegistry.has('selection.toolbar', translateAction.id)) {
  registerBuiltinUi(selectionToolsManifest, [
    { slot: 'selection.toolbar', id: translateAction.id, order: 30, value: translateAction },
  ])
}

if (!uiRegistry.has('selection.toolbar', summaryAction.id)) {
  registerBuiltinUi(selectionToolsManifest, [
    { slot: 'selection.toolbar', id: summaryAction.id, order: 35, value: summaryAction },
  ])
}

if (!uiRegistry.has('selection.toolbar', quizAction.id)) {
  registerBuiltinUi(selectionToolsManifest, [
    { slot: 'selection.toolbar', id: quizAction.id, order: 40, value: quizAction },
  ])
}

if (!uiRegistry.has('selection.toolbar', explainAction.id)) {
  registerBuiltinUi(selectionToolsManifest, [
    { slot: 'selection.toolbar', id: explainAction.id, order: 50, value: explainAction },
  ])
}

if (!uiRegistry.has('selection.toolbar', rememberAction.id)) {
  registerBuiltinUi(selectionToolsManifest, [
    { slot: 'selection.toolbar', id: rememberAction.id, order: 60, value: rememberAction },
  ])
}

/** 按当前选区解析可展示的划词动作；禁用 provider 时对应动作自动消失。 */
export const selectionActions = (context: SelectionActionContext): SelectionActionView[] =>
  uiRegistry
    .listEnabledOrdered<SelectionAction>('selection.toolbar')
    .map((entry) => entry.value)
    .filter((action) => action.isAvailable?.(context) !== false)
    .map((action) => {
      const reason = action.unavailableReason?.(context) ?? null
      return {
        id: action.id,
        label: action.labelFor?.(context) ?? action.label,
        title: reason ?? action.titleFor?.(context) ?? action.title,
        disabled: reason !== null,
        onRun: () => {
          void action.run(context)
        },
      }
    })

const normalizeSelectionName = (value: string) =>
  value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()

/** 只采用本书实体全名。优先完整选中的名称，段落中的名称须落在词边界上且唯一。 */
export const resolveSelectionReviewEntity = (
  quote: string,
  bookEntities: readonly EntitySummary[],
): EntitySummary | null => {
  const text = normalizeSelectionName(quote)
  if (!text) return null
  const named = bookEntities.map((entity) => ({
    entity,
    name: normalizeSelectionName(entity.canonicalName),
  }))
  const exact = named.filter(({ name }) => name === text)
  if (exact.length > 0) return exact.length === 1 ? exact[0].entity : null
  if (typeof Intl.Segmenter !== 'function') return null

  const segments = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)
  const matches = named.filter(({ name }) => {
    if (!name) return false
    for (let start = text.indexOf(name); start !== -1; start = text.indexOf(name, start + 1)) {
      const end = start + name.length
      if (
        segments.containing(start)?.index === start &&
        (end === text.length || segments.containing(end)?.index === end)
      ) {
        return true
      }
    }
    return false
  })
  return matches.length === 1 ? matches[0].entity : null
}

/** Tauri 的入队校验使用字符串错误；具体门槛由后端决定。 */
export const selectionReviewRejection = (message: string): 'evidence' | 'entity' | 'other' => {
  if (message.startsWith('掌握度证据不足')) return 'evidence'
  if (message === '该概念不在当前书中') return 'entity'
  return 'other'
}

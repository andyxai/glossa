import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { compileFunction } from 'node:vm'
import { ModuleKind, transpileModule } from 'typescript'
import type { SelectionInfo } from '../../lib/annotations.ts'
import type { TranslateParagraphInput, TranslationResult } from '../../services/translation.ts'
import type { useReaderTranslation } from './useReaderTranslation.ts'

const source = readFileSync(new URL('./useReaderTranslation.ts', import.meta.url), 'utf8')
const { outputText } = transpileModule(source, {
  compilerOptions: { module: ModuleKind.CommonJS },
})
const load = compileFunction(outputText, ['exports', 'require'])

const selection: SelectionInfo = {
  cfi: 'selection',
  quote: 'A paragraph.',
  quotePrefix: '',
  quoteSuffix: '',
  section: 0,
  fraction: 0,
  chapter: null,
  anchor: null,
  anchorKind: null,
  rect: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
}

type Context = Parameters<typeof useReaderTranslation>[0]

function setup(targetLang: string, defaultLocal = true, cached: TranslationResult | null = null) {
  const settings = { targetLang, glossary: { version: 1, entries: [] } }
  const engine = { targetLang, providerId: 'fake', model: null }
  const requests: TranslateParagraphInput[] = []
  const refs: { current: unknown }[] = []
  const effects: { deps: unknown[]; cleanup: (() => void) | void }[] = []
  let refIndex = 0
  let effectIndex = 0
  let writes = 0
  let gateChecks = 0
  let translation: Context['translation'] = null
  const context: Omit<Context, 'translation'> = {
    translationSessionRef: { current: 0 },
    translationMemoryRef: { current: new Map() },
    docsRef: { current: new Map() },
    selectionTimerRef: { current: null },
    translationJobRef: { current: null },
    openedRef: { current: null },
    readingSectionRef: { current: null },
    book: {
      id: 'book',
      title: 'Book',
      author: null,
      language: 'en',
      format: 'epub',
      hasCover: false,
      createdAt: 0,
      lastOpenedAt: null,
      fraction: 0,
      cfi: null,
      projectId: null,
    },
    translationTarget: targetLang,
    format: 'epub',
    setSelection: () => {},
    setLookup: () => {},
    setTranslationJob: () => {},
    showToast: () => {},
    onChapterTranslationSetup: () => {},
    t: (key) => key,
    setTranslation(update) {
      writes += 1
      translation = typeof update === 'function' ? update(translation) : update
    },
  }

  const dependencies: Record<string, unknown> = {
    react: {
      useCallback: (callback: unknown) => callback,
      useRef: (current: unknown) => (refs[refIndex++] ??= { current }),
      useEffect: (effect: () => (() => void) | void, deps: unknown[]) => {
        const index = effectIndex++
        const previous = effects[index]
        if (previous && deps.every((value, i) => Object.is(value, previous.deps[i]))) return
        previous?.cleanup?.()
        effects[index] = { deps, cleanup: effect() }
      },
    },
    '../../lib/language': { sameLanguage: (left: string, right: string) => left === right },
    '../../lib/translation-dom': {},
    '../../services/ai/settings.ts': {
      loadAiSettings: async () => ({ assistant: {} }),
      sourceAllowedOnPlatform: () => true,
    },
    '../../services/ai/sources.ts': {
      sourceDestination: () => 'Codex',
      sourceIdentity: () => 'codex',
      sourceIsLocal: (source: string) => defaultLocal && source === 'provider:fake',
    },
    '../../services/translation': {
      TranslationError: class extends Error {},
      loadTranslationSettings: async () => settings,
      resolveTranslationEngine: async () => ({ ok: true, engine }),
      loadCachedParagraphTranslation: async () => cached,
      ensureTranslationRequestAvailable: async () => {
        gateChecks += 1
      },
      selectionTranslationInstruction: () => 'Use the selected text and glossary.',
      resolveTranslationMode: ({ bookLanguage }: { bookLanguage: string }) =>
        bookLanguage === targetLang ? 'explain' : 'translate',
      hashText: (text: string) => text,
      translateParagraph(input: TranslateParagraphInput) {
        requests.push(input)
        return new Promise<never>((_resolve, reject) => {
          input.signal?.addEventListener('abort', () => reject(input.signal?.reason), {
            once: true,
          })
        })
      },
    },
    './helpers.ts': {
      blockSource: (info: SelectionInfo) => info.quote,
      paragraphKey: (info: SelectionInfo) => `${info.section}:0`,
    },
  }
  const hook = {} as typeof import('./useReaderTranslation.ts')
  load(hook, (name: string) => dependencies[name])

  return {
    render() {
      refIndex = 0
      effectIndex = 0
      return hook.useReaderTranslation({ ...context, translation })
    },
    unmount() {
      effects.forEach(({ cleanup }) => cleanup?.())
    },
    clearFromReader() {
      context.translationSessionRef.current += 1
      context.setTranslation(null)
    },
    get translation() {
      return translation
    },
    get writes() {
      return writes
    },
    get gateChecks() {
      return gateChecks
    },
    requests,
  }
}

test('沿用默认在线来源的选段翻译也先预览', async () => {
  const reader = setup('zh', false)
  const { openTranslation } = reader.render()
  openTranslation(selection)
  await setImmediate()
  assert.equal(reader.requests.length, 0)
  assert.equal(reader.gateChecks, 1)
  assert.equal(reader.translation?.approval?.text, selection.quote)
})

test('在线来源的已存选段译文直接显示，无需检查在线可用性或确认外发', async () => {
  const cached: TranslationResult = {
    text: '已经保存的译文',
    providerId: 'fake',
    label: 'LLM · fake',
    targetLang: 'zh',
    mode: 'translate',
    cached: true,
  }
  const reader = setup('zh', false, cached)
  reader.render().openTranslation(selection)
  await setImmediate()

  assert.equal(reader.translation?.result, cached)
  assert.equal(reader.translation?.approval, undefined)
  assert.equal(reader.gateChecks, 0)
  assert.equal(reader.requests.length, 0)
})

test('选段外发需确认同一份原文，修改选段后重新预览', async () => {
  const reader = setup('zh')
  const { openTranslation, closeTranslation } = reader.render()
  openTranslation(selection, { source: 'cli:codex' })
  await setImmediate()
  const approval = reader.translation?.approval
  assert.equal(reader.requests.length, 0)
  assert.equal(approval?.text, selection.quote)
  assert.equal(approval?.destination, 'Codex')

  openTranslation(
    { ...selection, quote: 'A different paragraph.' },
    {
      source: 'cli:codex',
      approval: approval?.snapshot,
    },
  )
  await setImmediate()
  assert.equal(reader.requests.length, 0)
  assert.equal(reader.translation?.approval?.text, 'A different paragraph.')

  openTranslation(selection, { source: 'cli:codex', approval: approval?.snapshot })
  await setImmediate()
  assert.equal(reader.requests.length, 1)
  assert.equal(reader.requests[0]?.text, selection.quote)
  closeTranslation()
})

for (const [name, target, mode] of [
  ['翻译', 'zh', 'translate'],
  ['释义', 'en', 'explain'],
] as const) {
  test(`关闭单段${name}会中止请求，迟到增量和 abort rejection 均不写入状态`, async () => {
    const reader = setup(target)
    const { openTranslation, closeTranslation } = reader.render()
    openTranslation(selection)
    await setImmediate()
    assert.equal(reader.requests.length, 1)
    const request = reader.requests[0]
    assert.equal(request.mode, mode)
    assert.equal(request.signal?.aborted, false)

    const writes = reader.writes
    closeTranslation()
    assert.equal(request.signal?.aborted, true)
    request.onDelta?.('late delta')
    await setImmediate()
    assert.equal(reader.translation, null)
    assert.equal(reader.writes, writes + 1)
  })
}

test('重开会中止上个单段请求，Reader 清空气泡时也会中止当前请求', async () => {
  const reader = setup('zh')
  const { openTranslation } = reader.render()
  openTranslation(selection)
  await setImmediate()
  openTranslation(selection)
  await setImmediate()
  assert.equal(reader.requests.length, 2)
  assert.equal(reader.requests[0].signal?.aborted, true)
  assert.equal(reader.requests[1].signal?.aborted, false)
  assert.equal(reader.translation?.error, null)

  reader.render()
  reader.clearFromReader()
  const writes = reader.writes
  reader.render()
  assert.equal(reader.requests[1].signal?.aborted, true)
  await setImmediate()
  assert.equal(reader.translation, null)
  assert.equal(reader.writes, writes)
})

test('Reader 卸载会中止单段请求，取消失败回调不再写入状态', async () => {
  const reader = setup('zh')
  const { openTranslation } = reader.render()
  openTranslation(selection)
  await setImmediate()
  const writes = reader.writes
  reader.unmount()
  assert.equal(reader.requests[0].signal?.aborted, true)
  await setImmediate()
  assert.equal(reader.writes, writes)
})

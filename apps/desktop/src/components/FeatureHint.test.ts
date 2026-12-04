import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import {
  createFeatureHintController,
  describeFeatureHint,
  featureHintPosition,
  featureHintVisible,
  FEATURE_HINTS_KEY,
  parseFeatureHints,
  readFeatureHints,
  saveFeatureHints,
  type FeatureHintTarget,
} from '../lib/feature-hints.ts'

const target = (id = 'first'): FeatureHintTarget => ({
  id,
  anchor: new EventTarget() as Element,
  message: id,
})

test('mouse hover waits 500 ms and leaving before that cancels it', ({ mock }) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const hints = createFeatureHintController(true)
  const first = target()
  hints.enter(first, 'mouse')
  mock.timers.tick(499)
  assert.equal(hints.getVisible(), null)
  hints.enter(first, 'mouse')
  mock.timers.tick(1)
  assert.equal(hints.getVisible(), first)
  hints.leave(first.id)
  mock.timers.tick(100)
  assert.equal(hints.getVisible(), null)
  hints.enter(first, 'mouse')
  mock.timers.tick(499)
  hints.leave(first.id)
  mock.timers.tick(1)
  assert.equal(hints.getVisible(), null)
})

test('the mouse can cross to the tooltip within 100 ms and leave it afterwards', ({ mock }) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const hints = createFeatureHintController(true)
  const first = target()
  hints.enter(first, 'mouse')
  mock.timers.tick(500)
  hints.leave(first.id)
  mock.timers.tick(99)
  assert.equal(hints.getVisible(), first)
  hints.enterTooltip('mouse')
  mock.timers.tick(500)
  assert.equal(hints.getVisible(), first)
  hints.leaveTooltip('mouse')
  mock.timers.tick(100)
  assert.equal(hints.getVisible(), null)
})

test('keyboard focus opens immediately and blur closes without a hover reopen', ({ mock }) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const hints = createFeatureHintController(true)
  const first = target()
  hints.enter(first, 'mouse')
  hints.setInput('keyboard')
  hints.focus(first)
  assert.equal(hints.getVisible(), first)
  hints.blur(first.id)
  assert.equal(hints.getVisible(), null)
  mock.timers.tick(500)
  assert.equal(hints.getVisible(), null)
  hints.focus(first)
  assert.equal(hints.getVisible(), first)
})

test('first Escape stops the host and preserves focus, second Escape reaches the host', ({
  mock,
}) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const hints = createFeatureHintController(true)
  const first = target()
  const keyboard = new EventTarget()
  const hostEscape = mock.fn()
  const anchor = first.anchor as unknown as EventTarget
  const onBlur = mock.fn()
  anchor.addEventListener('blur', onBlur)
  keyboard.addEventListener('keydown', hints.escape, { capture: true })
  keyboard.addEventListener('keydown', hostEscape)
  const pressEscape = () => keyboard.dispatchEvent(new Event('keydown', { cancelable: true }))

  hints.enter(first, 'mouse')
  hints.setInput('keyboard')
  hints.focus(first)
  assert.equal(pressEscape(), false)
  assert.equal(hostEscape.mock.callCount(), 0)
  assert.equal(onBlur.mock.callCount(), 0)
  assert.equal(hints.getVisible(), null)
  hints.focus(first)
  hints.enter(first, 'mouse')
  mock.timers.tick(500)
  assert.equal(hints.getVisible(), null)
  assert.equal(pressEscape(), true)
  assert.equal(hostEscape.mock.callCount(), 1)
  hints.blur(first.id)
  hints.focus(first)
  assert.equal(hints.getVisible(), first)
})

test('Escape cancels a pending hover and continues to propagate', ({ mock }) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const hints = createFeatureHintController(true)
  const first = target()
  hints.enter(first, 'mouse')
  const event = new Event('keydown', { cancelable: true })
  hints.escape(event)
  assert.equal(event.defaultPrevented, false)
  mock.timers.tick(500)
  assert.equal(hints.getVisible(), null)
  hints.leave(first.id)
  hints.enter(first, 'mouse')
  mock.timers.tick(500)
  assert.equal(hints.getVisible(), first)
})

test('the latest valid target replaces the visible tooltip and click closes it', ({ mock }) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const hints = createFeatureHintController(true)
  const first = target()
  const second = target('second')
  hints.enter(first, 'mouse')
  mock.timers.tick(500)
  hints.leave(first.id)
  hints.enter(second, 'mouse')
  mock.timers.tick(100)
  assert.equal(hints.getVisible(), null)
  mock.timers.tick(400)
  assert.equal(hints.getVisible(), second)
  hints.setInput('keyboard')
  hints.focus(first)
  assert.equal(hints.getVisible(), first)
  hints.click(first.id)
  assert.equal(hints.getVisible(), null)
})

test('aria-describedby appends exactly one ID and restores the original tokens', () => {
  assert.equal(describeFeatureHint('reason instructions', 'tip', true), 'reason instructions tip')
  assert.equal(describeFeatureHint('reason instructions', 'tip', false), 'reason instructions')
  assert.equal(describeFeatureHint('tip other', 'tip', true), 'tip other')
  assert.equal(describeFeatureHint(undefined, 'tip', true), 'tip')
  assert.equal(describeFeatureHint(undefined, 'tip', false), undefined)
})

test('touch and pen do not schedule hints, focus, or consume the click', ({ mock }) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const hints = createFeatureHintController(true)
  const first = target()
  const onClick = mock.fn()
  first.anchor.addEventListener('click', () => {
    hints.click(first.id)
    onClick()
  })

  for (const pointer of ['touch', 'pen'] as const) {
    hints.enter(first, pointer)
    hints.setInput(pointer)
    hints.focus(first)
    mock.timers.tick(500)
    assert.equal(hints.getVisible(), null)
    assert.equal(first.anchor.dispatchEvent(new Event('click', { cancelable: true })), true)
  }
  assert.equal(onClick.mock.callCount(), 2)
  hints.setInput('keyboard')
  hints.focus(first)
  assert.equal(hints.getVisible(), first)
})

test('position prefers above, flips below, and clamps to the visual viewport', () => {
  const viewport = { left: 20, top: 10, right: 220, bottom: 190 }
  const hint = { width: 90, height: 40 }
  assert.deepEqual(
    featureHintPosition({ left: 80, top: 100, right: 120, bottom: 120 }, hint, viewport),
    { left: 55, top: 52 },
  )
  assert.deepEqual(
    featureHintPosition({ left: 198, top: 12, right: 218, bottom: 28 }, hint, viewport),
    { left: 122, top: 36 },
  )
  assert.deepEqual(
    featureHintPosition(
      { left: 25, top: 32, right: 35, bottom: 52 },
      { width: 64, height: 80 },
      { left: 20, top: 10, right: 100, bottom: 90 },
    ),
    { left: 28, top: 18 },
  )
  assert.deepEqual(
    featureHintPosition(
      { left: 80, top: 74, right: 100, bottom: 84 },
      { width: 90, height: 80 },
      { left: 20, top: 10, right: 220, bottom: 100 },
    ),
    { left: 45, top: 18 },
  )
  assert.equal(featureHintVisible({ left: 220, top: 20, right: 245, bottom: 30 }, viewport), false)
})

test('disabling clears visible and pending hints and keeps the preference after a reload', ({
  mock,
}) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const storage = new Map<string, string>()
  const persist = (enabled: boolean) =>
    saveFeatureHints(enabled, { setItem: storage.set.bind(storage) })
  const load = () => readFeatureHints({ getItem: (key) => storage.get(key) ?? null })
  const hints = createFeatureHintController(load())
  const first = target()
  const second = target('second')
  hints.setInput('keyboard')
  hints.focus(first)
  hints.enter(second, 'mouse')
  assert.equal(hints.getVisible(), first)
  assert.equal(hints.saveEnabled(false, persist), true)
  assert.equal(storage.get(FEATURE_HINTS_KEY), 'false')
  assert.equal(load(), false)
  assert.equal(hints.getVisible(), null)
  hints.enter(first, 'mouse')
  hints.focus(first)
  mock.timers.tick(500)
  assert.equal(hints.getVisible(), null)
  assert.equal(hints.saveEnabled(true, persist), true)
  hints.enter(first, 'mouse')
  mock.timers.tick(500)
  assert.equal(hints.getVisible(), first)
})

test('only JSON false disables tips, and failed saves keep the old value', () => {
  for (const value of [null, '', 'bad-json', '0', 'null', '[]', '{}', '"false"', 'true']) {
    assert.equal(parseFeatureHints(value), true)
  }
  assert.equal(parseFeatureHints(' false '), false)
  assert.equal(
    readFeatureHints({
      getItem: () => {
        throw new Error('unavailable')
      },
    }),
    true,
  )
  const failure = () => {
    throw new Error('quota')
  }
  const persist = (enabled: boolean) => saveFeatureHints(enabled, { setItem: failure })
  for (const enabled of [true, false]) {
    const hints = createFeatureHintController(enabled)
    assert.equal(hints.saveEnabled(!enabled, persist), false)
    assert.equal(hints.getEnabled(), enabled)
  }
})

test('unmounting an anchor or losing window focus clears active and queued timers', ({ mock }) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const clearing = mock.method(globalThis, 'clearTimeout')
  const hints = createFeatureHintController(true)
  const first = target()
  const second = target('second')
  hints.enter(first, 'mouse')
  hints.detach(first.id)
  assert.ok(clearing.mock.calls.some(({ arguments: [timer] }) => timer !== undefined))
  mock.timers.tick(500)
  assert.equal(hints.getVisible(), null)
  hints.enter(first, 'mouse')
  mock.timers.tick(500)
  hints.leave(first.id)
  hints.enter(second, 'mouse')
  clearing.mock.resetCalls()
  hints.reset()
  assert.equal(
    clearing.mock.calls.filter(({ arguments: [timer] }) => timer !== undefined).length,
    2,
  )
  mock.timers.tick(500)
  assert.equal(hints.getVisible(), null)
})

test('provider hides I/V when disabled and keeps the original T triggers and errors', async () => {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const vite = await createServer({
    root,
    configFile: false,
    server: { middlewareMode: true, ws: false },
    appType: 'custom',
    esbuild: { jsx: 'automatic' },
  })
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  try {
    const { FeatureHintsProvider, FeatureHint, FeatureHintInfo } = (await vite.ssrLoadModule(
      '/src/components/FeatureHint.tsx',
    )) as typeof import('./FeatureHint.tsx')
    const { ChapterCheckCard } = (await vite.ssrLoadModule(
      '/src/components/quiz/ChapterCheckCard.tsx',
    )) as typeof import('./quiz/ChapterCheckCard.tsx')
    const { KnowledgeSearchPanel } = (await vite.ssrLoadModule(
      '/src/components/knowledge/KnowledgeSearchPanel.tsx',
    )) as typeof import('./knowledge/KnowledgeSearchPanel.tsx')
    const { setActiveUiLocale } = (await vite.ssrLoadModule(
      '/src/lib/language.ts',
    )) as typeof import('../lib/language.ts')
    setActiveUiLocale('en')
    let saved: string | null = null
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { localStorage: { getItem: () => saved } },
    })
    const label = 'Practice tips'
    const noop = () => undefined
    const render = (busy: boolean, error: string | null, domainId?: string) =>
      renderToStaticMarkup(
        createElement(
          FeatureHintsProvider,
          null,
          createElement(
            FeatureHint,
            { as: 'button', message: label, 'aria-describedby': 'reason' },
            'Practice',
          ),
          createElement(FeatureHintInfo, { feature: 'Practice', message: label }),
          createElement(ChapterCheckCard, {
            chapterTitle: 'Chapter one',
            busy,
            error,
            onStart: noop,
            onLater: noop,
            onDisable: noop,
          }),
          createElement(KnowledgeSearchPanel, { bookId: 'book', domainId }),
        ),
      )
    const enabled = render(false, null, 'domain')
    assert.match(enabled, /aria-label="About Practice"/)
    assert.match(enabled, /Recall the chapter in one sentence/)
    assert.match(enabled, /<button[^>]*class="quiz-primary">/)
    assert.match(enabled, /<button[^>]*>Current domain<\/button>/)
    assert.doesNotMatch(enabled, /ksearch-scope-reason/)
    assert.doesNotMatch(enabled, /role="tooltip"/)

    saved = 'false'
    const disabled = render(true, 'Could not prepare the quiz')
    assert.doesNotMatch(disabled, /feature-hint-(info|line)|role="tooltip"/)
    assert.match(disabled, /<button aria-describedby="reason">Practice<\/button>/)
    assert.match(disabled, /<button[^>]*class="quiz-primary" disabled=""/)
    assert.match(disabled, /role="alert">Could not prepare the quiz/)
    assert.match(disabled, /<button[^>]*disabled=""[^>]*>Current domain<\/button>/)
    assert.match(disabled, /class="kpanel-note ksearch-scope-reason"/)
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    await vite.close()
  }
})

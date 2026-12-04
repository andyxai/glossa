import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import * as jsxRuntime from 'react/jsx-runtime'
import { JsxEmit, ModuleKind, transpileModule } from 'typescript'
import * as dialog from './dialog.ts'

test('DialogShell 保留当前焦点，Esc 调用最新的 onClose，关闭后归还焦点', ({ mock }) => {
  mock.timers.enable({ apis: ['setTimeout'] })

  let activeElement: FocusTarget | undefined
  class FocusTarget {
    isConnected = true

    focus() {
      activeElement = this
    }
  }
  const trigger = new FocusTarget()
  const autofocus = new FocusTarget()
  const input = new FocusTarget()
  const layer = new FocusTarget()
  const panel = Object.assign(new FocusTarget(), {
    querySelector: (selector: string) => (selector === '[data-autofocus]' ? autofocus : null),
  })
  trigger.focus()

  const window = Object.assign(new EventTarget(), { setTimeout, clearTimeout })
  const document = Object.assign(new EventTarget(), {
    body: {},
    querySelectorAll: () => [layer],
  })
  Object.defineProperty(document, 'activeElement', { get: () => activeElement })

  type Ref = { current: unknown }
  type PortalView = { props: { ref: Ref; children: [unknown, { props: { ref: Ref } }] } }
  const refs: Ref[] = []
  let refIndex = 0
  let previousDeps: unknown[] | undefined
  let cleanup: (() => void) | void
  let androidBack: (() => boolean) | undefined
  const pendingEffects: (() => void)[] = []
  const dependencies: Record<string, unknown> = {
    react: {
      useId: () => 'dialog-title',
      useRef: (current: unknown) => (refs[refIndex++] ??= { current }),
      useEffect: (effect: () => (() => void) | void, deps: unknown[]) => {
        if (
          previousDeps?.length === deps.length &&
          deps.every((dependency, index) => Object.is(dependency, previousDeps?.[index]))
        ) {
          return
        }
        previousDeps = deps
        pendingEffects.push(() => {
          cleanup?.()
          cleanup = effect()
        })
      },
    },
    'react/jsx-runtime': jsxRuntime,
    '../../hooks/use-android-back': {
      useAndroidBack: (_: string, handler: () => boolean) => {
        androidBack = handler
      },
    },
    'react-dom': {
      createPortal(view: PortalView) {
        view.props.ref.current = layer
        view.props.children[1].props.ref.current = panel
        return view
      },
    },
    '../../lib/i18n': { useI18n: () => ({ t: (key: string) => key }) },
    './dialog.ts': dialog,
    './PanelHeader': {},
    './ui.css': {},
  }

  // Run the real component with the hook lifecycle and DOM operations supplied by the test.
  const source = readFileSync(new URL('./DialogShell.tsx', import.meta.url), 'utf8')
  const { outputText } = transpileModule(source, {
    fileName: 'DialogShell.tsx',
    compilerOptions: { module: ModuleKind.CommonJS, jsx: JsxEmit.ReactJSX },
  })
  const load = compileFunction(outputText, [
    'exports',
    'require',
    'window',
    'document',
    'HTMLElement',
  ])
  const component = {} as typeof import('./DialogShell.tsx')
  load(component, (name: string) => dependencies[name], window, document, FocusTarget)

  const render = (open: boolean, onClose: () => void) => {
    refIndex = 0
    component.DialogShell({ open, onClose, children: null })
    pendingEffects.shift()?.()
  }

  const originalClose = mock.fn()
  const latestClose = mock.fn()
  render(true, originalClose)
  mock.timers.tick(0)
  assert.equal(activeElement, autofocus)

  input.focus()
  render(true, latestClose)
  assert.equal(activeElement, input)
  mock.timers.tick(0)
  assert.equal(activeElement, input)

  const escape = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' })
  assert.equal(window.dispatchEvent(escape), false)
  assert.equal(originalClose.mock.callCount(), 0)
  assert.equal(latestClose.mock.callCount(), 1)
  assert.equal(androidBack?.(), true)
  assert.equal(latestClose.mock.callCount(), 2)

  render(false, latestClose)
  assert.equal(androidBack?.(), false)
  assert.equal(activeElement, trigger)
})

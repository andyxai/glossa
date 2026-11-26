import { baseLanguage, detectTextLanguage, isLatinDominant } from '@glossa/core'
import type { OpenedBook } from '@glossa/reader'

export interface SpeechSelection {
  text: string
  range?: Range
}

export interface SpeechSegment {
  text: string
  language: string | null
  range?: Range
}

const CHARS_PER_UTTERANCE = 1000
const TEXT_BLOCK =
  'p,li,div,section,article,aside,blockquote,dd,dt,figcaption,h1,h2,h3,h4,h5,h6,pre,td,th'
const OMIT =
  'script,style,noscript,template,svg,rt,rp,[hidden],[aria-hidden="true"],.glossa-translation-block,.body.empty'
const LANGUAGE_ELEMENT = '[lang],[xml\\:lang]'

const languageTag = (value?: string | null): string | null => {
  if (!value || value.length > 64) return null
  try {
    const tag = new Intl.Locale(value.trim().replace(/_/g, '-')).baseName
    return tag === 'und' || tag.length > 64 ? null : tag
  } catch {
    return null
  }
}

const contentLanguage = (element?: Element | null) =>
  languageTag(
    element?.getAttribute('lang') ||
      element?.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'lang'),
  )

export function speechLanguage(
  text: string,
  markup: string | null,
  book: string | null,
): string | null {
  const explicit = languageTag(markup)
  if (explicit) return explicit
  const fallback = languageTag(book)
  const detected = detectTextLanguage(text)
  if (detected && (!fallback || baseLanguage(fallback) !== baseLanguage(detected))) return detected
  if (
    fallback &&
    /^(zh|ja|ko|ar|ru|th|he|fa|ur|hi)(-|$)/.test(fallback) &&
    /\p{Script=Latin}{4,}/u.test(text) &&
    isLatinDominant(text)
  )
    return 'en'
  return fallback ?? detected
}

interface Span {
  start: number
  end: number
}

/** Preserve offsets for highlighting and keep the engine input below Android's UTF-16 limit. */
export function* speechSpans(text: string, language: string | null): Generator<Span> {
  const locale = languageTag(language) ?? undefined
  const sentences =
    typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter(locale, { granularity: 'sentence' }).segment(text)
      : [{ segment: text, index: 0 }]
  for (const { segment, index } of sentences) {
    let offset = 0
    while (offset < segment.length) {
      let end = Math.min(offset + CHARS_PER_UTTERANCE, segment.length)
      if (end < segment.length) {
        const boundary = segment.slice(end - 100, end).search(/\s\S*$/u)
        if (boundary !== -1) end = end - 100 + boundary + 1
        const tail = segment.charCodeAt(end - 1)
        if (tail >= 0xd800 && tail <= 0xdbff) end -= 1
      }
      const part = segment.slice(offset, end)
      if (/[\p{L}\p{N}]/u.test(part)) {
        yield {
          start: index + offset + (part.length - part.trimStart().length),
          end: index + offset + part.trimEnd().length,
        }
      }
      offset = end
    }
  }
}

interface Group {
  nodes: Text[]
  language: string | null
}

function* groups(root: Element): Generator<Group> {
  const walker = root.ownerDocument.createTreeWalker(root, 4 /* SHOW_TEXT */)
  let previousBlock: Element | undefined
  let group: Group | null = null
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const element = node.parentElement
    if (!element || !node.length || element.closest(OMIT)) continue
    const block = element.closest(TEXT_BLOCK) ?? root
    const langNode = element.closest(LANGUAGE_ELEMENT)
    // A book's root language describes the default, while inline language tags are explicit.
    const language =
      langNode && root.contains(langNode) && langNode !== root ? contentLanguage(langNode) : null
    if (!group || block !== previousBlock || language !== group.language) {
      if (group) yield group
      group = { nodes: [], language }
      previousBlock = block
    }
    group.nodes.push(node)
  }
  if (group) yield group
}

function* documentSegments(
  root: Element,
  bookLanguage: string | null,
  start?: Range,
  viewport?: DOMRect,
): Generator<SpeechSegment> {
  const doc = root.ownerDocument
  let started = !start && !viewport
  const documentLanguage = root.getRootNode() === doc ? contentLanguage(doc.documentElement) : null
  const fallback = contentLanguage(root) ?? documentLanguage ?? bookLanguage
  for (const group of groups(root)) {
    const paragraph = group.nodes.map((node) => node.data).join('')
    const language = speechLanguage(paragraph, group.language, fallback)
    let current = 0
    let base = 0
    const find = (offset: number) => {
      while (current < group.nodes.length - 1 && base + group.nodes[current].length < offset) {
        base += group.nodes[current].length
        current += 1
      }
      return { node: group.nodes[current], offset: offset - base }
    }
    for (const { start: begin, end } of speechSpans(paragraph, language)) {
      const first = find(begin)
      const last = find(end)
      const range = doc.createRange()
      range.setStart(first.node, first.offset)
      range.setEnd(last.node, last.offset)
      if (!started) {
        if (start) {
          if (range.comparePoint(start.startContainer, start.startOffset) === 1) continue
        } else if (viewport && range.getBoundingClientRect().bottom <= viewport.top) {
          continue
        }
        started = true
      }
      const text = paragraph.slice(begin, end).replace(/\s+/gu, ' ')
      yield { text, language: speechLanguage(text, group.language, fallback), range }
    }
  }
}

export function captureSpeechSelection(view: OpenedBook['view'], text: string): SpeechSelection {
  const docs = (view.renderer?.getContents?.() ?? []).map((entry) => entry.doc)
  const shadow = view.shadowRoot as (ShadowRoot & { getSelection?(): Selection | null }) | null
  const selections = [
    ...docs.map((doc) => doc.getSelection()),
    shadow?.getSelection?.(),
    view.ownerDocument.getSelection(),
  ]
  const normalized = text.trim().replace(/\s+/gu, ' ')
  const exact = selections.find(
    (selection) =>
      selection?.rangeCount && selection.toString().trim().replace(/\s+/gu, ' ') === normalized,
  )
  return { text, range: exact?.getRangeAt(0).cloneRange() }
}

const nextFrame = (): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, 30))

async function sectionDocument(view: OpenedBook['view'], index: number, signal: AbortSignal) {
  for (let attempt = 0; attempt < 90 && !signal.aborted; attempt += 1) {
    const item = view.renderer?.getContents?.().find((entry) => entry.index === index)
    if (item?.doc?.body && item.doc.URL !== 'about:blank' && item.doc.readyState !== 'loading') {
      return item.doc
    }
    await nextFrame()
  }
  return null
}

export async function* readerSpeechSegments(
  opened: OpenedBook,
  format: string,
  bookLanguage: string | null,
  signal: AbortSignal,
  selection?: SpeechSelection,
): AsyncGenerator<SpeechSegment> {
  const { view } = opened
  if (selection) {
    const parent = selection.range?.startContainer.parentElement
    const explicit = contentLanguage(parent?.closest(LANGUAGE_ELEMENT))
    for (const { start, end } of speechSpans(selection.text, explicit ?? bookLanguage)) {
      if (signal.aborted) return
      const text = selection.text.slice(start, end).replace(/\s+/gu, ' ')
      yield { text, language: speechLanguage(text, explicit, bookLanguage), range: selection.range }
    }
    return
  }

  const current = view.lastLocation
  const first = current?.section?.current ?? 0
  if (format === 'txt' || format === 'md' || format === 'html' || format === 'docx') {
    const chapters = view.shadowRoot?.querySelectorAll<HTMLElement>('section.chapter')
    if (!chapters) return
    const viewport = view.getBoundingClientRect()
    for (let index = first; index < chapters.length && !signal.aborted; index += 1) {
      const root = chapters[index].querySelector('.body')
      if (!root || root.classList.contains('empty')) continue
      for (const segment of documentSegments(
        root,
        bookLanguage,
        undefined,
        index === first ? viewport : undefined,
      )) {
        if (signal.aborted) return
        yield segment
      }
    }
    return
  }

  const sections = opened.book?.sections ?? []
  for (let index = first; index < sections.length && !signal.aborted; index += 1) {
    if (index !== first) {
      if (sections[index]?.linear === 'no') continue
      await view.goTo(index)
    }
    const doc = await sectionDocument(view, index, signal)
    if (!doc || signal.aborted) return
    const savedRange =
      index === first &&
      current?.range?.startContainer.ownerDocument === doc &&
      current.range.startContainer.isConnected
        ? current.range
        : undefined
    const root = format === 'pdf' ? doc.querySelector('.textLayer') : doc.body
    if (!root) continue
    for (const segment of documentSegments(root, bookLanguage, savedRange)) {
      if (signal.aborted) return
      yield segment
    }
  }
}

/** Highlight a sentence without replacing the user's current selection. */
export async function markSpokenRange(view: OpenedBook['view'], range?: Range) {
  if (!range?.startContainer.isConnected) return
  const doc = range.startContainer.ownerDocument
  const window = doc?.defaultView as (Window & typeof globalThis) | null
  if (!doc || !window) return
  const highlight = window.Highlight
  const registry = window.CSS?.highlights
  const root = doc === view.ownerDocument && view.shadowRoot ? view.shadowRoot : doc.head
  if (registry && highlight && root) {
    if (!root.querySelector('style[data-glossa-speech]')) {
      const style = doc.createElement('style')
      style.dataset.glossaSpeech = ''
      style.textContent =
        '::highlight(glossa-speech) { background-color: #ffcf70; color: #261700; }'
      root.append(style)
    }
    registry.set('glossa-speech', new highlight(range))
  }

  const box = range.getClientRects()[0]
  const host = view.getBoundingClientRect()
  const frame = window.frameElement?.getBoundingClientRect()
  if (box) {
    const y = box.top + (frame?.top ?? 0)
    const x = box.left + (frame?.left ?? 0)
    if (x < host.left || x >= host.right || y < host.top || y >= host.bottom) {
      if (view.renderer?.scrollToAnchor) await view.renderer.scrollToAnchor(range)
      else if (!frame) view.scrollBy({ top: y - host.top - host.height * 0.25 })
    }
  }
}

export function clearSpokenRange(range?: Range) {
  const window = range?.startContainer.ownerDocument?.defaultView as
    (Window & typeof globalThis) | null
  window?.CSS?.highlights?.delete('glossa-speech')
}

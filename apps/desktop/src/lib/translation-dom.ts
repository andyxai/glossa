const BLOCK_SELECTOR = 'p, li, blockquote, dd, dt, h1, h2, h3, h4, h5, h6, pre, div'

const STYLE_ID = 'glossa-translation-style'
const BLOCK_CLASS = 'glossa-translation-block'

const STYLE_TEXT = `
.${BLOCK_CLASS} {
  margin: 0.45em 0 1em;
  padding: 0.55em 0.75em;
  border-left: 3px solid rgba(88, 149, 214, 0.55);
  background: rgba(88, 149, 214, 0.08);
  border-radius: 4px;
  font-size: 0.94em;
  line-height: 1.65;
}
.${BLOCK_CLASS}-label {
  display: block;
  margin-bottom: 0.25em;
  font-size: 0.7em;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  opacity: 0.55;
}
`

const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim()

const blockElements = (doc: Document): Element[] =>
  Array.from(doc.querySelectorAll(BLOCK_SELECTOR)).filter(
    (element) => !element.classList.contains(BLOCK_CLASS),
  )

export interface TranslationParagraph {
  /** 在完整块列表中的序号，与划词翻译的 blockOrdinal 一致。 */
  ordinal: number
  text: string
}

/**
 * 可翻译的叶子块：容器 div 只保留文字，避免同一段正文被容器和段落各翻译一次。
 * 序号仍按完整块列表计算，保证与划词翻译共用缓存键。
 */
export const translationParagraphs = (doc: Document): TranslationParagraph[] => {
  const result: TranslationParagraph[] = []
  blockElements(doc).forEach((element, ordinal) => {
    if (element.classList.contains(BLOCK_CLASS)) return
    if (element.tagName.toLowerCase() === 'pre' || element.closest('pre')) return
    if (element.querySelector(BLOCK_SELECTOR)) return
    const text = normalize(element.textContent ?? '')
    if (!text) return
    result.push({ ordinal, text })
  })
  return result
}

/** 选区起点所在的块级元素；找不到时退回 body。 */
export const enclosingBlock = (node: Node | null): Element | null => {
  let current: Node | null = node
  while (current) {
    if (current.nodeType === 1) {
      const element = current as Element
      if (element.matches(BLOCK_SELECTOR)) return element
    }
    current = current.parentNode
  }
  return null
}

export interface BlockContext {
  text: string
  ordinal: number
}

export const blockContext = (doc: Document, block: Element | null): BlockContext | null => {
  if (!block) return null
  const text = normalize(block.textContent ?? '')
  if (!text) return null
  const ordinal = blockElements(doc).indexOf(block)
  return { text, ordinal: ordinal < 0 ? blockElements(doc).length : ordinal }
}

const findBlock = (doc: Document, blockText: string, ordinal: number | null): Element | null => {
  const blocks = blockElements(doc)
  if (ordinal !== null && blocks[ordinal]) {
    const candidate = blocks[ordinal]
    if (normalize(candidate.textContent ?? '') === blockText) return candidate
  }
  const target = normalize(blockText)
  return (
    blocks.find((block) => normalize(block.textContent ?? '') === target) ??
    blocks.find((block) => normalize(block.textContent ?? '').includes(target)) ??
    null
  )
}

const ensureStyle = (doc: Document): void => {
  if (doc.getElementById(STYLE_ID)) return
  const style = doc.createElement('style')
  style.id = STYLE_ID
  style.textContent = STYLE_TEXT
  doc.head?.appendChild(style)
}

export const translationBlockId = (key: string): string => `glossa-translation-${key}`

/**
 * 在段落后面插入对照译文。重复调用只更新同一段，不会叠加多个块。
 * 只写 textContent，不把译文当 HTML 解析。
 */
export const injectTranslation = (
  doc: Document,
  input: {
    key: string
    blockText: string
    ordinal: number | null
    text: string
    lang: string
    label: string
  },
): boolean => {
  const block = findBlock(doc, input.blockText, input.ordinal)
  if (!block) return false
  ensureStyle(doc)
  const id = translationBlockId(input.key)
  const existing = doc.getElementById(id)
  if (existing) {
    const body = existing.querySelector(`.${BLOCK_CLASS}-body`)
    if (body) body.textContent = input.text
    return true
  }
  const wrapper = doc.createElement('div')
  wrapper.id = id
  wrapper.className = BLOCK_CLASS
  wrapper.lang = input.lang
  wrapper.dir = 'auto'
  const label = doc.createElement('span')
  label.className = `${BLOCK_CLASS}-label`
  label.textContent = input.label
  const body = doc.createElement('span')
  body.className = `${BLOCK_CLASS}-body`
  body.textContent = input.text
  wrapper.append(label, body)
  block.insertAdjacentElement('afterend', wrapper)
  return true
}

export const removeTranslation = (doc: Document, key: string): void => {
  doc.getElementById(translationBlockId(key))?.remove()
}

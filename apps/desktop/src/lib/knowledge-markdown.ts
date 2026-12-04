import MarkdownIt from 'markdown-it'

/** 只删 Wiki 文件的 YAML 头；完整元数据解析仍在 @glossa/knowledge。 */
export const stripWikiFrontMatter = (raw: string): string => {
  const text = raw.replace(/\r\n/g, '\n')
  if (!text.startsWith('---\n')) return text
  const end = text.indexOf('\n---\n', 4)
  return end === -1 ? text : text.slice(end + 5)
}

const hasScheme = (value: string): boolean => /^[a-z][a-z0-9+.-]*:/i.test(value)

/** 把 Wiki 页里的相对链接解析成 wiki 根目录下的页面路径。 */
export const resolveWikiHref = (fromPath: string, href: string): string | null => {
  const raw = href.trim()
  if (!raw || raw.startsWith('#') || raw.startsWith('//')) return null
  if (hasScheme(raw)) return null

  const pathPart = raw.split(/[?#]/, 1)[0]
  if (!pathPart.toLowerCase().endsWith('.md')) return null

  const segments = pathPart.startsWith('/') ? [] : fromPath.split('/').slice(0, -1)
  for (const segment of pathPart.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (segments.length === 0) return null
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return segments.length > 0 ? segments.join('/') : null
}

const md = new MarkdownIt({
  // 原始 HTML 一律转义；这就是渲染层的信任边界，不需要额外 sanitizer。
  html: false,
  linkify: false,
  breaks: false,
})

const defaultLinkOpen = md.renderer.rules.link_open
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx]
  const href = String(token.attrGet('href') ?? '')
  if (hasScheme(href) || href.startsWith('//')) {
    token.attrSet('data-external', 'true')
    token.attrSet('title', href)
    token.attrSet('aria-disabled', 'true')
    token.attrSet('tabindex', '-1')
  } else {
    token.attrSet('data-wiki-href', href)
  }
  return defaultLinkOpen
    ? defaultLinkOpen(tokens, idx, options, env, self)
    : self.renderToken(tokens, idx, options)
}
md.renderer.rules.image = (tokens, idx) => {
  const alt = tokens[idx].content.trim()
  return `【图片：${md.utils.escapeHtml(alt || '未命名')}】`
}

export const renderWikiMarkdown = (body: string): string => md.render(body)

// 助手回答是模型生成的 Markdown：沿用与 Wiki 相同的「原始 HTML 一律转义」信任边界，
// 但链接一律置为不可点（出处由面板单独给出），图片只留占位文字，避免加载远程资源。
const assistantMd = new MarkdownIt({
  html: false,
  linkify: false,
  breaks: true,
})
assistantMd.renderer.rules.image = (tokens, idx) => {
  const alt = tokens[idx].content.trim()
  return `【图片：${assistantMd.utils.escapeHtml(alt || '未命名')}】`
}
const assistantLinkOpen = assistantMd.renderer.rules.link_open
assistantMd.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx]
  token.attrSet('data-external', 'true')
  token.attrSet('aria-disabled', 'true')
  token.attrSet('tabindex', '-1')
  return assistantLinkOpen
    ? assistantLinkOpen(tokens, idx, options, env, self)
    : self.renderToken(tokens, idx, options)
}

export const renderAssistantMarkdown = (body: string): string => assistantMd.render(body)

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  renderAssistantMarkdown,
  renderWikiMarkdown,
  resolveWikiHref,
  stripWikiFrontMatter,
} from './knowledge-markdown.ts'

test('renders headings, lists and code blocks', () => {
  const html = renderWikiMarkdown('# 标题\n\n- 一\n- 二\n\n```ts\nconst a = 1\n```\n')
  assert.match(html, /<h1>标题<\/h1>/)
  assert.match(html, /<ul>\s*<li>一<\/li>\s*<li>二<\/li>\s*<\/ul>/)
  assert.match(html, /<pre><code class="language-ts">/)
})

test('renders tables and blockquotes', () => {
  const html = renderWikiMarkdown('| a | b |\n| - | - |\n| 1 | 2 |\n\n> 引用\n')
  assert.match(html, /<table>/)
  assert.match(html, /<th>a<\/th>/)
  assert.match(html, /<td>1<\/td>/)
  assert.match(html, /<blockquote>\s*<p>引用<\/p>\s*<\/blockquote>/)
})

test('escapes raw HTML instead of executing it', () => {
  const html = renderWikiMarkdown('<script>alert(1)</script>')
  assert.ok(!html.includes('<script>'), 'raw script tag must not survive')
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
})

test('rejects javascript: links without producing an href', () => {
  const html = renderWikiMarkdown('[x](javascript:alert(1))')
  assert.ok(!/href="javascript/i.test(html), 'javascript: must not reach an href')
})

test('marks internal wiki links and external links differently', () => {
  const html = renderWikiMarkdown('[内部](../entities/b.md) [外部](https://example.com)')
  assert.match(html, /data-wiki-href="\.\.\/entities\/b\.md"/)
  assert.match(html, /data-external="true"/)
  assert.match(html, /tabindex="-1"/)
})

test('degrades images to text because remote images are blocked by CSP', () => {
  const html = renderWikiMarkdown('![封面](cover.png)')
  assert.ok(!html.includes('<img'), 'images must not be emitted')
  assert.match(html, /【图片：封面】/)
})

test('blank image alt falls back to a label', () => {
  const html = renderWikiMarkdown('![](cover.png)')
  assert.match(html, /【图片：未命名】/)
})

test('resolves relative wiki links against the current directory', () => {
  assert.equal(resolveWikiHref('concepts/a.md', '../entities/b.md'), 'entities/b.md')
  assert.equal(resolveWikiHref('concepts/a.md', './c.md'), 'concepts/c.md')
  assert.equal(resolveWikiHref('index.md', 'concepts/c.md'), 'concepts/c.md')
  assert.equal(resolveWikiHref('concepts/a.md', '/entities/b.md'), 'entities/b.md')
  assert.equal(resolveWikiHref('concepts/a.md', './b.md?x=1#top'), 'concepts/b.md')
})

test('rejects links that escape the wiki root or are not markdown', () => {
  assert.equal(resolveWikiHref('concepts/a.md', '../../../x.md'), null)
  assert.equal(resolveWikiHref('concepts/a.md', 'https://example.com/a.md'), null)
  assert.equal(resolveWikiHref('concepts/a.md', '#section'), null)
  assert.equal(resolveWikiHref('concepts/a.md', '//cdn.example.com/a.md'), null)
  assert.equal(resolveWikiHref('concepts/a.md', 'cover.png'), null)
  assert.equal(resolveWikiHref('concepts/a.md', ''), null)
})

test('strips the yaml front matter but keeps the body', () => {
  assert.equal(stripWikiFrontMatter('---\ntitle: x\n---\n正文'), '正文')
  assert.equal(stripWikiFrontMatter('---\r\ntitle: x\r\n---\r\n正文'), '正文')
})

test('leaves pages without front matter untouched', () => {
  assert.equal(stripWikiFrontMatter('# 索引'), '# 索引')
  assert.equal(stripWikiFrontMatter('正文\n---\n尾部'), '正文\n---\n尾部')
  assert.equal(stripWikiFrontMatter('---\n没有结束标记'), '---\n没有结束标记')
})

test('assistant: renders headings, bold, lists, tables and blockquotes', () => {
  const html = renderAssistantMarkdown(
    '## 定位\n\n**大脑** 负责思考。\n\n- 一\n- 二\n\n| # | 类别 |\n| - | - |\n| 1 | 感知 |\n\n> 引用原文\n',
  )
  assert.match(html, /<h2>定位<\/h2>/)
  assert.match(html, /<strong>大脑<\/strong>/)
  assert.match(html, /<ul>\s*<li>一<\/li>\s*<li>二<\/li>\s*<\/ul>/)
  assert.match(html, /<table>/)
  assert.match(html, /<th>#<\/th>/)
  assert.match(html, /<td>感知<\/td>/)
  assert.match(html, /<blockquote>/)
})

test('assistant: renders inline code for CFI references', () => {
  const html = renderAssistantMarkdown('见 `epubcfi(/6/8!/4/2[引言]/30/3:161)`。')
  assert.match(html, /<code>epubcfi\(\/6\/8!\/4\/2\[引言\]\/30\/3:161\)<\/code>/)
})

test('assistant: single newlines become hard breaks', () => {
  const html = renderAssistantMarkdown('第一行\n第二行')
  assert.match(html, /第一行<br>\s*第二行/)
})

test('assistant: escapes raw HTML instead of executing it', () => {
  const html = renderAssistantMarkdown('<script>alert(1)</script>')
  assert.ok(!html.includes('<script>'), 'raw script tag must not survive')
  assert.match(html, /&lt;script&gt;/)
})

test('assistant: rejects javascript: links without producing an href', () => {
  const html = renderAssistantMarkdown('[x](javascript:alert(1))')
  assert.ok(!/href="javascript/i.test(html), 'javascript: must not reach an href')
})

test('assistant: every link is inert, including relative ones', () => {
  const html = renderAssistantMarkdown('[外部](https://example.com) [相对](../a.md)')
  assert.ok(!html.includes('data-wiki-href'), 'assistant links must not carry wiki navigation')
  assert.equal((html.match(/aria-disabled="true"/g) ?? []).length, 2)
  assert.match(html, /tabindex="-1"/)
})

test('assistant: degrades images to text because remote images are blocked by CSP', () => {
  const html = renderAssistantMarkdown('![封面](cover.png)')
  assert.ok(!html.includes('<img'), 'images must not be emitted')
  assert.match(html, /【图片：封面】/)
})

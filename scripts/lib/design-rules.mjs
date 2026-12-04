import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

// 设计标准治理检查门（docs/project/architecture/design-standards-governance.md §4.1/§4.2）。
// 全部确定性判定：纯正则/扫描器处理 CSS，TypeScript AST 处理 TSX；不引入 eslint/stylelint。

export const RULES = Object.freeze(['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8'])

export const RULE_DESCRIPTIONS = Object.freeze({
  R1: 'font-size 只允许 var(--text-*) 或 inherit/0',
  R2: 'font-family 只允许 var(--sans)/var(--serif)/var(--mono)/inherit',
  R3: 'var(--serif) 只允许白名单内的「文件+选择器」',
  R4: '非零 letter-spacing 只允许白名单内的「文件+选择器」',
  R5: '禁止 hex/rgb/hsl 颜色字面量；color-mix 参数必须引用 var(--token)',
  R6: '组件 CSS 不得重定义 styles.css :root 中的全局 token 名',
  R7: '*Dialog.tsx/*Panel.tsx 必须 import DialogShell/PanelHeader 原语，或整体委托已接原语的 ConfirmDialog（不得自绘 portal 壳）',
  R8: 'TSX style 属性禁止 fontFamily/fontSize/color 字面量',
})

// token 唯一事实源：只从中提取全局 token 名，自身不受组件规则管辖。
export const TOKEN_SOURCE_FILE = 'apps/desktop/src/styles.css'

// 扫描排除清单（可配置常量）：vendor、构建产物、公开静态资源，
// 以及 packages/reader 的书内内容样式（txt.ts 生成的正文排版属用户可调项，不受 UI 标准管辖；
// 扫描本身只取 .css/.tsx，.ts 生成器天然不在范围内，此处显式排除其同名目录以防后续迁移）。
export const SCAN_EXCLUDES = Object.freeze({
  directories: Object.freeze(['node_modules', 'dist', 'vendor', 'public', 'foliate-js', 'pdfjs']),
  pathPatterns: Object.freeze([/^packages\/reader\/src\/txt(?:\/|\.ts$)/]),
})

const normalize = (file) => file.split(path.sep).join('/')
const collapse = (value) => value.replace(/\s+/g, ' ').trim()
const withoutImportant = (value) => value.replace(/\s*!important\s*$/i, '').trim()
const ZERO_VALUE = /^0(?:\.0+)?(?:[a-z]+|%)?$/i
const FONT_TOKENS = new Set(['--sans', '--serif', '--mono'])

export function emptyAllowlist() {
  return { serif: [], letterSpacing: [] }
}

// 解析 design-allowlist.json：{ serif: [{file, selector, reason?}], letterSpacing: [...] }
export function parseAllowlist(json) {
  const list = (name) => {
    const entries = json?.[name] ?? []
    if (!Array.isArray(entries)) throw new Error(`design-allowlist.json 的 ${name} 必须是数组`)
    return entries.map((entry, index) => {
      if (!entry || typeof entry.file !== 'string' || typeof entry.selector !== 'string')
        throw new Error(
          `design-allowlist.json 的 ${name}[${index}] 必须包含字符串字段 file 与 selector`,
        )
      return { file: entry.file, selector: entry.selector, reason: entry.reason ?? '' }
    })
  }
  return { serif: list('serif'), letterSpacing: list('letterSpacing') }
}

// 白名单匹配：文件精确相等；选择器按逗号拆分后任一项精确匹配（空白归一化）。
// selector 为 "*" 时放行整个文件（TSX 无选择器概念，固定用 "*" 登记）。
export function allowlisted(entries, file, selector) {
  const parts = collapse(selector).split(',').map(collapse)
  return entries.some((entry) => {
    if (entry.file !== file) return false
    if (entry.selector === '*') return true
    const wanted = collapse(entry.selector).split(',').map(collapse)
    return wanted.some((name) => parts.includes(name))
  })
}

export function collectFiles(root) {
  const roots = [path.join(root, 'apps', 'desktop', 'src')]
  const packagesDir = path.join(root, 'packages')
  if (fs.existsSync(packagesDir))
    for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true }))
      if (entry.isDirectory()) roots.push(path.join(packagesDir, entry.name, 'src'))
  const files = []
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SCAN_EXCLUDES.directories.includes(entry.name)) continue
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (/\.(?:css|tsx)$/.test(entry.name)) {
        const relative = normalize(path.relative(root, file))
        if (!SCAN_EXCLUDES.pathPatterns.some((pattern) => pattern.test(relative)))
          files.push(relative)
      }
    }
  }
  roots.forEach(walk)
  return files.sort()
}

function lineStartsOf(text) {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1)
  return starts
}

function lineAt(starts, index) {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (starts[mid] <= index) low = mid
    else high = mid - 1
  }
  return low + 1
}

// 轻量 CSS 扫描器：逐字符处理注释/字符串/括号，产出声明列表
// { property, value, selector, line }。selector 取最近一层非 at-rule 选择器；
// @media/@supports 等 at-rule 内的声明归属其内层规则。url(data:...;base64,...)
// 等括号内的分号/花括号不作结构切分。
export function parseCssDeclarations(text) {
  const starts = lineStartsOf(text)
  const declarations = []
  const stack = []
  let buf = ''
  let bufStart = 0
  let depth = 0
  let i = 0
  const append = (chunk, index) => {
    if (!buf) {
      const trimmed = chunk.replace(/^\s+/, '')
      if (!trimmed) return
      index += chunk.length - trimmed.length
      chunk = trimmed
      bufStart = index
    }
    buf += chunk
  }
  const selectorOf = () => {
    for (let k = stack.length - 1; k >= 0; k--) if (!stack[k].startsWith('@')) return stack[k]
    return stack[stack.length - 1] ?? ''
  }
  const flush = () => {
    const raw = buf.trim()
    buf = ''
    if (!raw || !stack.length) return
    const colon = raw.indexOf(':')
    if (colon <= 0) return
    const property = raw.slice(0, colon).trim()
    if (!/^[-a-zA-Z_][\w-]*$/.test(property)) return
    declarations.push({
      property: property.startsWith('--') ? property : property.toLowerCase(),
      value: raw.slice(colon + 1).trim(),
      selector: selectorOf(),
      line: lineAt(starts, bufStart),
    })
  }
  while (i < text.length) {
    const ch = text[i]
    if (ch === '/' && text[i + 1] === '*') {
      const start = i
      const end = text.indexOf('*/', i + 2)
      i = end === -1 ? text.length : end + 2
      append(' ', start)
      continue
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1
      while (j < text.length && text[j] !== ch) {
        if (text[j] === '\\') j++
        j++
      }
      append(text.slice(i, Math.min(j + 1, text.length)), i)
      i = j + 1
      continue
    }
    if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    else if (depth === 0 && ch === '{') {
      stack.push(buf.trim())
      buf = ''
      i++
      continue
    } else if (depth === 0 && ch === '}') {
      flush()
      stack.pop()
      i++
      continue
    } else if (depth === 0 && ch === ';') {
      flush()
      i++
      continue
    }
    append(ch, i)
    i++
  }
  flush()
  return declarations
}

// 运行时从 styles.css 提取 :root（含暗色 @media 覆盖）定义的全局 token 名集合。
export function extractGlobalTokens(cssText) {
  const names = new Set()
  for (const decl of parseCssDeclarations(cssText))
    if (decl.property.startsWith('--') && collapse(decl.selector) === ':root')
      names.add(decl.property)
  return names
}

function indexOfTopLevel(text, char) {
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')') depth--
    else if (text[i] === char && depth === 0) return i
  }
  return -1
}

function splitTopLevel(text, char) {
  const parts = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')') depth--
    else if (text[i] === char && depth === 0) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
  }
  parts.push(text.slice(start))
  return parts
}

// 值必须整体是 var(--name[, fallback])；返回 {name, fallback} 或 null。
function splitVar(value) {
  if (!/^var\(/i.test(value)) return null
  let depth = 1
  let i = 4
  while (i < value.length && depth > 0) {
    if (value[i] === '(') depth++
    else if (value[i] === ')') depth--
    i++
  }
  if (depth !== 0 || value.slice(i).trim() !== '') return null
  const inner = value.slice(4, i - 1)
  const comma = indexOfTopLevel(inner, ',')
  const name = (comma === -1 ? inner : inner.slice(0, comma)).trim()
  if (!/^--[\w-]+$/.test(name)) return null
  return { name, fallback: comma === -1 ? null : inner.slice(comma + 1).trim() }
}

export function allowedFontSize(value) {
  const v = collapse(withoutImportant(value))
  if (/^inherit$/i.test(v) || ZERO_VALUE.test(v)) return true
  const parsed = splitVar(v)
  return Boolean(
    parsed &&
    /^--text-[\w-]+$/i.test(parsed.name) &&
    (parsed.fallback === null || allowedFontSize(parsed.fallback)),
  )
}

export function allowedFontFamily(value) {
  const v = collapse(withoutImportant(value))
  if (/^inherit$/i.test(v)) return true
  const parsed = splitVar(v)
  return Boolean(
    parsed &&
    FONT_TOKENS.has(parsed.name) &&
    (parsed.fallback === null || allowedFontFamily(parsed.fallback)),
  )
}

function allowedLetterSpacing(value) {
  const v = collapse(withoutImportant(value))
  return /^(?:normal|inherit)$/i.test(v) || ZERO_VALUE.test(v)
}

// 提取 text 中 name( ... ) 的平衡括号区域：[{start, end, inner}]。
function extractFunctions(text, namePattern) {
  const out = []
  const re = new RegExp(namePattern.source, 'gi')
  let match
  while ((match = re.exec(text))) {
    const open = match.index + match[0].length - 1
    let depth = 1
    let i = open + 1
    while (i < text.length && depth > 0) {
      if (text[i] === '(') depth++
      else if (text[i] === ')') depth--
      i++
    }
    out.push({ start: match.index, end: i, inner: text.slice(open + 1, i - 1) })
    re.lastIndex = i
  }
  return out
}

function replaceRegions(text, regions) {
  let out = text
  for (const region of [...regions].sort((a, b) => b.start - a.start))
    out = out.slice(0, region.start) + ' ' + out.slice(region.end)
  return out
}

const MIX_COLOR = /^(?:var\(\s*--[\w-]+\s*\)|transparent|currentcolor)(?:\s+[0-9.]+%)?$/i

function validColorMix(inner) {
  const parts = splitTopLevel(inner, ',')
  if (parts.length < 3) return false
  if (!/^in\s+[a-z0-9-]+$/i.test(parts[0].trim())) return false
  return parts.slice(1).every((part) => {
    const p = part.trim()
    if (/^color-mix\s*\(/i.test(p)) {
      const fn = extractFunctions(p, /color-mix\s*\(/)[0]
      return Boolean(fn && p.slice(fn.end).trim() === '' && validColorMix(fn.inner))
    }
    return MIX_COLOR.test(p)
  })
}

// R5：返回声明值中的颜色问题列表（每个字面量/非法 color-mix 各一条）。
// 先剥离字符串与 url()，再单独校验 color-mix（避免同一处重复计数）。
export function colorIssues(value) {
  let scan = value.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, ' ')
  scan = replaceRegions(scan, extractFunctions(scan, /url\(/))
  const mixes = extractFunctions(scan, /color-mix\s*\(/)
  const issues = []
  for (const mix of mixes)
    if (!validColorMix(mix.inner)) issues.push(`color-mix(${collapse(mix.inner)})`)
  scan = replaceRegions(scan, mixes)
  const hex = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![0-9a-f])/gi
  const rgbHsl = /\b(?:rgba?|hsla?)\s*\(/gi
  let match
  while ((match = hex.exec(scan))) issues.push(match[0])
  while ((match = rgbHsl.exec(scan))) issues.push(match[0].trim())
  return issues
}

const report = (violations, file, line, rule, content) =>
  violations.push({ file, line, rule, content: collapse(content).slice(0, 160) })

export function checkCssFile({ file, text, globalTokens, allowlist }) {
  const violations = []
  for (const decl of parseCssDeclarations(text)) {
    const value = withoutImportant(decl.value)
    const content = `${decl.property}: ${collapse(decl.value)}`
    if (decl.property === 'font-size' && !allowedFontSize(value))
      report(violations, file, decl.line, 'R1', content)
    if (decl.property === 'font-family' && !allowedFontFamily(value))
      report(violations, file, decl.line, 'R2', content)
    if (/var\(\s*--serif\b/.test(value) && !allowlisted(allowlist.serif, file, decl.selector))
      report(violations, file, decl.line, 'R3', content)
    if (
      decl.property === 'letter-spacing' &&
      !allowedLetterSpacing(value) &&
      !allowlisted(allowlist.letterSpacing, file, decl.selector)
    )
      report(violations, file, decl.line, 'R4', content)
    for (const issue of colorIssues(value))
      report(violations, file, decl.line, 'R5', `${content} [${issue}]`)
    if (decl.property.startsWith('--') && globalTokens.has(decl.property))
      report(violations, file, decl.line, 'R6', content)
  }
  return violations
}

const COLOR_STRING =
  /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgba?|hsla?)\(\s*[-+0-9a-z.,%\s/]+\))$/i
const STYLE_KEYS = new Set(['fontSize', 'fontFamily', 'color'])
const PRIMITIVE_NAMES = new Set(['DialogShell', 'PanelHeader'])

export function checkTsxFile({ file, text, allowlist }) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const violations = []
  const lineOf = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
  const overlay = /(?:Dialog|Panel)\.tsx$/.test(file)
  const serifAllowed = allowlisted(allowlist.serif, file, '*')
  let primitiveImport = false
  let delegatesConfirm = false
  let usesPortal = false
  const visit = (node) => {
    if (overlay && ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text
      if (/DialogShell|PanelHeader/.test(specifier)) primitiveImport = true
      else if (/(?:^|\/)ui(?:\/index(?:\.[cm]?[jt]sx?)?)?$/.test(specifier)) {
        const named = node.importClause?.namedBindings
        if (
          named &&
          ts.isNamedImports(named) &&
          named.elements.some((element) => PRIMITIVE_NAMES.has(element.name.text))
        )
          primitiveImport = true
      }
      if (/(?:^|\/)ConfirmDialog(?:\.tsx)?$/.test(specifier)) delegatesConfirm = true
      if (specifier === 'react-dom') {
        const named = node.importClause?.namedBindings
        if (
          named &&
          ts.isNamedImports(named) &&
          named.elements.some((element) => element.name.text === 'createPortal')
        )
          usesPortal = true
      }
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (COLOR_STRING.test(node.text.trim()))
        report(violations, file, lineOf(node), 'R5', node.getText(source))
      if (!serifAllowed && /var\(\s*--serif\b/.test(node.text))
        report(violations, file, lineOf(node), 'R3', node.getText(source))
    }
    if (ts.isJsxAttribute(node) && node.name.getText(source) === 'style') {
      const expression =
        node.initializer && ts.isJsxExpression(node.initializer)
          ? node.initializer.expression
          : null
      if (expression && ts.isObjectLiteralExpression(expression)) {
        for (const property of expression.properties) {
          if (!ts.isPropertyAssignment(property)) continue
          const key =
            ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)
              ? property.name.text
              : null
          if (!STYLE_KEYS.has(key)) continue
          let valueNode = property.initializer
          while (ts.isParenthesizedExpression(valueNode)) valueNode = valueNode.expression
          const isString =
            ts.isStringLiteral(valueNode) || ts.isNoSubstitutionTemplateLiteral(valueNode)
          const isNumber = ts.isNumericLiteral(valueNode)
          if (!isString && !isNumber) continue
          const raw = isNumber ? valueNode.text : valueNode.text.trim()
          const tokenRef = isString && (/^var\(\s*--/.test(raw) || raw === 'inherit')
          const zeroSize =
            key === 'fontSize' && (isNumber ? Number(raw) === 0 : ZERO_VALUE.test(raw))
          const detail = `${key}: ${valueNode.getText(source)}`
          if (!tokenRef && !zeroSize) report(violations, file, lineOf(property), 'R8', detail)
          if (key === 'fontSize' && !allowedFontSize(raw))
            report(violations, file, lineOf(property), 'R1', detail)
          if (key === 'fontFamily' && !allowedFontFamily(raw))
            report(violations, file, lineOf(property), 'R2', detail)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (overlay && !primitiveImport && !(delegatesConfirm && !usesPortal))
    report(
      violations,
      file,
      1,
      'R7',
      '浮层组件必须 import DialogShell/PanelHeader 原语，或整体委托 ConfirmDialog（不得自绘 portal 壳）',
    )
  return violations
}

export function countByFileRule(violations) {
  const counts = {}
  for (const violation of violations) {
    const fileCounts = (counts[violation.file] ??= {})
    fileCounts[violation.rule] = (fileCounts[violation.rule] ?? 0) + 1
  }
  return counts
}

// 默认门槛：任一「文件×规则」计数超基线、或基线外新文件有违例 → exceeded 非空。
export function compareToBaseline(counts, baseline) {
  const base = baseline?.files ?? {}
  const exceeded = []
  let within = 0
  for (const file of Object.keys(counts))
    for (const rule of Object.keys(counts[file])) {
      const current = counts[file][rule]
      const allowed = base[file]?.[rule] ?? 0
      if (current > allowed) exceeded.push({ file, rule, current, allowed })
      within += Math.min(current, allowed)
    }
  exceeded.sort((a, b) => a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule))
  return { exceeded, within }
}

// --update-baseline：基线只减不增；任何计数增加（含新条目）拒绝，除非 force。
// existing 为 null 表示首次生成（无基线文件），直接记录存量。
export function nextBaseline(counts, existing, { force = false } = {}) {
  const base = existing?.files ?? {}
  const increases = []
  for (const file of Object.keys(counts))
    for (const rule of Object.keys(counts[file])) {
      const to = counts[file][rule]
      const from = base[file]?.[rule] ?? 0
      if (to > from) increases.push({ file, rule, from, to })
    }
  increases.sort((a, b) => a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule))
  if (existing && increases.length && !force) return { ok: false, increases }
  const files = {}
  for (const file of Object.keys(counts).sort()) {
    const rules = {}
    for (const rule of Object.keys(counts[file]).sort())
      if (counts[file][rule] > 0) rules[rule] = counts[file][rule]
    if (Object.keys(rules).length) files[file] = rules
  }
  return { ok: true, increases, baseline: { version: 1, files } }
}

export function checkDesign(
  root,
  { allowlist = emptyAllowlist(), baseline = { version: 1, files: {} } } = {},
) {
  const files = collectFiles(root)
  const globalTokens = extractGlobalTokens(
    fs.readFileSync(path.join(root, TOKEN_SOURCE_FILE), 'utf8'),
  )
  const violations = []
  let checked = 0
  for (const relative of files) {
    if (relative === TOKEN_SOURCE_FILE) continue
    checked++
    const text = fs.readFileSync(path.join(root, relative), 'utf8')
    violations.push(
      ...(relative.endsWith('.css')
        ? checkCssFile({ file: relative, text, globalTokens, allowlist })
        : checkTsxFile({ file: relative, text, allowlist })),
    )
  }
  violations.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule),
  )
  const counts = countByFileRule(violations)
  return {
    violations,
    files: checked,
    globalTokens: globalTokens.size,
    counts,
    gate: compareToBaseline(counts, baseline),
  }
}

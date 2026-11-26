import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  allowedFontFamily,
  allowedFontSize,
  allowlisted,
  checkCssFile,
  checkDesign,
  checkTsxFile,
  collectFiles,
  colorIssues,
  compareToBaseline,
  countByFileRule,
  emptyAllowlist,
  extractGlobalTokens,
  nextBaseline,
  parseAllowlist,
  parseCssDeclarations,
} from './lib/design-rules.mjs'

const CSS_FILE = 'apps/desktop/src/components/sample.css'
const TSX_FILE = 'apps/desktop/src/components/Sample.tsx'

const cssViolations = (
  text,
  { file = CSS_FILE, globalTokens = new Set(), allowlist = emptyAllowlist() } = {},
) => checkCssFile({ file, text, globalTokens, allowlist })
const tsxViolations = (text, { file = TSX_FILE, allowlist = emptyAllowlist() } = {}) =>
  checkTsxFile({ file, text, allowlist })
const rulesOf = (violations) => violations.map((item) => item.rule)

test('CSS 扫描器：选择器、@media 嵌套、行号、注释与 url 内分号', () => {
  const text = [
    '/* 头部注释 */',
    '.a { color: red; }',
    '@media (max-width: 600px) {',
    '  .b .c {',
    '    font-size: 14px; /* 行内注释 */',
    '    background: url(data:image/svg+xml;base64,AAA);',
    '  }',
    '}',
    '.d { content: "};{"; letter-spacing: 0.02em }',
  ].join('\n')
  const decls = parseCssDeclarations(text)
  assert.deepEqual(
    decls.map((d) => [d.property, d.selector, d.line]),
    [
      ['color', '.a', 2],
      ['font-size', '.b .c', 5],
      ['background', '.b .c', 6],
      ['content', '.d', 9],
      ['letter-spacing', '.d', 9],
    ],
  )
  assert.equal(decls[2].value, 'url(data:image/svg+xml;base64,AAA)')
  assert.equal(decls[3].value, '"};{"')
})

test('R1：font-size 只放行 var(--text-*)/inherit/0，字面量与其他 token 命中', () => {
  assert.deepEqual(rulesOf(cssViolations('.a { font-size: 14px; }')), ['R1'])
  assert.deepEqual(rulesOf(cssViolations('.a { font-size: 0.6875rem; }')), ['R1'])
  assert.deepEqual(rulesOf(cssViolations('.a { font-size: var(--spacing-md); }')), ['R1'])
  assert.deepEqual(rulesOf(cssViolations('.a { font-size: var(--text-lg, 16px); }')), ['R1'])
  for (const ok of [
    'var(--text-lg)',
    'var(--text-3xl)',
    'inherit',
    '0',
    '0px',
    'var(--text-lg, inherit)',
    'var(--text-lg) !important',
  ])
    assert.deepEqual(rulesOf(cssViolations(`.a { font-size: ${ok}; }`)), [], ok)
  assert.equal(allowedFontSize('var(--text-lg, var(--text-sm))'), true)
  assert.equal(allowedFontSize('14px'), false)
})

test('R2：font-family 只放行三个字体 token/inherit，私拼栈命中', () => {
  assert.deepEqual(
    rulesOf(cssViolations('.a { font-family: "JetBrains Mono", Menlo, monospace; }')),
    ['R2'],
  )
  assert.deepEqual(rulesOf(cssViolations('.a { font-family: Georgia, serif; }')), ['R2'])
  assert.deepEqual(rulesOf(cssViolations('.a { font-family: var(--font-ui); }')), ['R2'])
  for (const ok of ['var(--sans)', 'var(--mono)', 'inherit', 'var(--mono, inherit)'])
    assert.deepEqual(rulesOf(cssViolations(`.a { font-family: ${ok}; }`)), [], ok)
  // var(--serif) 语法上合法（R2 放行），但受 R3 白名单管辖
  assert.equal(allowedFontFamily('var(--serif)'), true)
  assert.deepEqual(rulesOf(cssViolations('.a { font-family: var(--serif); }')), ['R3'])
  assert.equal(allowedFontFamily('var(--sans, "PingFang SC")'), false)
})

test('R3：var(--serif) 需要「文件+选择器」白名单，逗号选择器任一项匹配即放行', () => {
  const text = '.book-title { font-family: var(--serif); }\n.ui-head { font-family: var(--serif); }'
  assert.deepEqual(rulesOf(cssViolations(text)), ['R3', 'R3'])
  const allowlist = {
    serif: [{ file: CSS_FILE, selector: '.book-title' }],
    letterSpacing: [],
  }
  assert.deepEqual(rulesOf(cssViolations(text, { allowlist })), ['R3'])
  const commaAllowlist = {
    serif: [{ file: CSS_FILE, selector: '.ui-head' }],
    letterSpacing: [],
  }
  assert.deepEqual(
    rulesOf(
      cssViolations('.ui-head, .other { font-family: var(--serif); }', {
        allowlist: commaAllowlist,
      }),
    ),
    [],
  )
  // 文件不匹配不放行；font 简写中的 --serif 同样命中
  assert.deepEqual(
    rulesOf(
      cssViolations(text, {
        allowlist: { serif: [{ file: 'other.css', selector: '.book-title' }], letterSpacing: [] },
      }),
    ),
    ['R3', 'R3'],
  )
  assert.deepEqual(rulesOf(cssViolations('.a { font: italic 16px/1.4 var(--serif); }')), ['R3'])
})

test('R3：TSX 中的 var(--serif) 字符串命中，"*" 白名单按文件放行', () => {
  const text = `export const A = () => <b style={{ fontFamily: 'var(--serif)' }}>书</b>`
  assert.deepEqual(rulesOf(tsxViolations(text)), ['R3'])
  const allowlist = { serif: [{ file: TSX_FILE, selector: '*' }], letterSpacing: [] }
  assert.deepEqual(rulesOf(tsxViolations(text, { allowlist })), [])
  // 具体选择器白名单不能放行 TSX
  const specific = { serif: [{ file: TSX_FILE, selector: '.book-title' }], letterSpacing: [] }
  assert.deepEqual(rulesOf(tsxViolations(text, { allowlist: specific })), ['R3'])
})

test('R4：非零 letter-spacing 命中，零值/normal/inherit 与白名单放行', () => {
  assert.deepEqual(rulesOf(cssViolations('.a { letter-spacing: 0.02em; }')), ['R4'])
  assert.deepEqual(rulesOf(cssViolations('.a { letter-spacing: 1px; }')), ['R4'])
  assert.deepEqual(rulesOf(cssViolations('.a { letter-spacing: var(--tracking); }')), ['R4'])
  for (const ok of ['0', '0px', 'normal', 'inherit'])
    assert.deepEqual(rulesOf(cssViolations(`.a { letter-spacing: ${ok}; }`)), [], ok)
  const allowlist = { serif: [], letterSpacing: [{ file: CSS_FILE, selector: '.overline' }] }
  assert.deepEqual(
    rulesOf(cssViolations('.overline { letter-spacing: 0.08em; }', { allowlist })),
    [],
  )
  assert.deepEqual(rulesOf(cssViolations('.zh-head { letter-spacing: 0.08em; }', { allowlist })), [
    'R4',
  ])
})

test('R5：hex/rgb/hsl 字面量命中，var token 放行，多字面量逐处计数', () => {
  assert.deepEqual(rulesOf(cssViolations('.a { color: #fff; }')), ['R5'])
  assert.deepEqual(rulesOf(cssViolations('.a { color: #1b1b18; }')), ['R5'])
  assert.deepEqual(rulesOf(cssViolations('.a { color: #ffffff80; }')), ['R5'])
  assert.deepEqual(rulesOf(cssViolations('.a { background: rgba(13, 99, 230, 0.09); }')), ['R5'])
  assert.deepEqual(rulesOf(cssViolations('.a { background: hsl(210 50% 40% / 0.5); }')), ['R5'])
  assert.deepEqual(
    rulesOf(cssViolations('.a { color: var(--ink); background: var(--surface); }')),
    [],
  )
  assert.deepEqual(
    rulesOf(cssViolations('.a { box-shadow: 0 1px 2px rgba(0,0,0,.3), 0 4px 14px #00000010; }')),
    ['R5', 'R5'],
  )
  assert.deepEqual(colorIssues('#abc'), ['#abc'])
  assert.deepEqual(colorIssues('var(--ink)'), [])
})

test('R5：color-mix 参数必须引用 var(--token)，非法参数只计一次', () => {
  assert.deepEqual(
    rulesOf(cssViolations('.a { background: color-mix(in srgb, var(--accent) 7%, transparent); }')),
    [],
  )
  assert.deepEqual(
    rulesOf(
      cssViolations('.a { border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--line)); }'),
    ),
    [],
  )
  assert.deepEqual(
    rulesOf(
      cssViolations(
        '.a { background: color-mix(in srgb, var(--accent), color-mix(in srgb, var(--ink) 20%, transparent)); }',
      ),
    ),
    [],
  )
  assert.deepEqual(
    rulesOf(cssViolations('.a { background: color-mix(in srgb, #fff 50%, transparent); }')),
    ['R5'],
  )
  assert.deepEqual(
    rulesOf(cssViolations('.a { background: color-mix(in srgb, white 50%, transparent); }')),
    ['R5'],
  )
  assert.deepEqual(
    rulesOf(
      cssViolations('.a { background: color-mix(in srgb, rgba(0,0,0,.2) 50%, transparent); }'),
    ),
    ['R5'],
  )
  assert.deepEqual(
    rulesOf(cssViolations('.a { background: color-mix(in srgb, var(--accent) 50%); }')),
    ['R5'],
  )
})

test('R5：字符串与 url() 内的 # 不误报，选择器 id 不参与颜色判定', () => {
  assert.deepEqual(rulesOf(cssViolations('.a { content: "#fff"; }')), [])
  assert.deepEqual(rulesOf(cssViolations('.a { background: url(#gradient); }')), [])
  assert.deepEqual(rulesOf(cssViolations('#abc { color: var(--ink); }')), [])
})

test('R6：全局 token 名运行时提取（含暗色覆盖），组件重定义命中、局部变量放行', () => {
  const styles = [
    ':root { --ink: #111; --text-lg: 16px; --sans: serif; }',
    '@media (prefers-color-scheme: dark) { :root { --ink: #eee; --night-only: 1; } }',
    '.app { --local: 0; }',
  ].join('\n')
  const tokens = extractGlobalTokens(styles)
  assert.deepEqual([...tokens].sort(), ['--ink', '--night-only', '--sans', '--text-lg'])
  const violations = cssViolations('.card { --ink: #222; --card-gap: 8px; }', {
    globalTokens: tokens,
  })
  assert.deepEqual(rulesOf(violations), ['R5', 'R6'])
  assert.equal(violations[0].content.startsWith('--ink'), true)
  assert.deepEqual(
    rulesOf(cssViolations('.card { --card-gap: 8px; }', { globalTokens: tokens })),
    [],
  )
})

test('R7：豁免基线外的 *Dialog/*Panel 必须 import 原语（按路径字符串判定）', () => {
  const dialog = 'apps/desktop/src/components/NewDialog.tsx'
  const body = 'export const NewDialog = () => <div>弹窗</div>'
  assert.deepEqual(rulesOf(tsxViolations(body, { file: dialog })), ['R7'])
  assert.deepEqual(
    rulesOf(
      tsxViolations(`import { DialogShell } from './ui/DialogShell'\n${body}`, { file: dialog }),
    ),
    [],
  )
  assert.deepEqual(
    rulesOf(tsxViolations(`import { PanelHeader } from '../ui'\n${body}`, { file: dialog })),
    [],
  )
  assert.deepEqual(
    rulesOf(tsxViolations(`import { EmptyState } from './ui'\n${body}`, { file: dialog })),
    ['R7'],
  )
  // 整体委托 ConfirmDialog（已接原语）且不自绘 portal → 放行
  assert.deepEqual(
    rulesOf(
      tsxViolations(`import { ConfirmDialog } from './ConfirmDialog'\n${body}`, { file: dialog }),
    ),
    [],
  )
  // 委托但又自绘 portal 壳 → 不放行
  assert.deepEqual(
    rulesOf(
      tsxViolations(
        `import { ConfirmDialog } from './ConfirmDialog'\nimport { createPortal } from 'react-dom'\n${body}`,
        { file: dialog },
      ),
    ),
    ['R7'],
  )
  const panel = 'apps/desktop/src/components/NewPanel.tsx'
  assert.deepEqual(rulesOf(tsxViolations(body, { file: panel })), ['R7'])
  assert.deepEqual(
    rulesOf(tsxViolations(`import PanelHeader from './ui/PanelHeader'\n${body}`, { file: panel })),
    [],
  )
  // 非浮层命名不做 R7 要求
  assert.deepEqual(rulesOf(tsxViolations(body, { file: TSX_FILE })), [])
})

test('R8/R1/R2：TSX style 字面量命中，var 引用/inherit/0 放行，非字面量跳过', () => {
  assert.deepEqual(
    rulesOf(tsxViolations(`const A = () => <b style={{ fontSize: '14px' }}>x</b>`)).sort(),
    ['R1', 'R8'],
  )
  assert.deepEqual(
    rulesOf(tsxViolations(`const A = () => <b style={{ fontSize: 14 }}>x</b>`)).sort(),
    ['R1', 'R8'],
  )
  assert.deepEqual(
    rulesOf(
      tsxViolations(`const A = () => <b style={{ fontFamily: 'Georgia, serif' }}>x</b>`),
    ).sort(),
    ['R2', 'R8'],
  )
  assert.deepEqual(
    rulesOf(tsxViolations(`const A = () => <b style={{ color: '#fff' }}>x</b>`)).sort(),
    ['R5', 'R8'],
  )
  assert.deepEqual(rulesOf(tsxViolations(`const A = () => <b style={{ color: 'red' }}>x</b>`)), [
    'R8',
  ])
  assert.deepEqual(
    rulesOf(tsxViolations(`const A = () => <b style={{ fontSize: 'var(--spacing-md)' }}>x</b>`)),
    ['R1'],
  )
  const ok = `const A = () => (
    <b style={{ fontSize: 'var(--text-lg)', fontFamily: 'var(--sans)', color: 'var(--ink)' }}>x</b>
  )`
  assert.deepEqual(rulesOf(tsxViolations(ok)), [])
  assert.deepEqual(
    rulesOf(tsxViolations(`const A = () => <b style={{ fontSize: 0, color: 'inherit' }}>x</b>`)),
    [],
  )
  assert.deepEqual(
    rulesOf(tsxViolations(`const A = () => <b style={{ fontSize: size, color: pick() }}>x</b>`)),
    [],
  )
  assert.deepEqual(
    rulesOf(tsxViolations(`const A = () => <b style={{ background: '#fff' }}>x</b>`)),
    ['R5'],
  )
})

test('R5：TSX 整串颜色字面量命中（含 JSX 属性与调色板），非颜色字符串不误报', () => {
  const text = [
    `const PALETTE = { sky: '#1070f8', jade: 'rgb(28, 93, 82)' }`,
    `const A = () => <svg><path fill="#fff" /></svg>`,
    `const id = '#root'`,
    `const label = '颜色 #fff 说明'`,
  ].join('\n')
  assert.deepEqual(rulesOf(tsxViolations(text)), ['R5', 'R5', 'R5'])
  assert.deepEqual(
    rulesOf(tsxViolations(`const A = () => <b style={{ color: \`var(--ink)\` }}>x</b>`)),
    [],
  )
})

test('白名单匹配与 allowlist 配置校验', () => {
  const entries = [{ file: 'a.css', selector: '.x, .y' }]
  assert.equal(allowlisted(entries, 'a.css', '.y'), true)
  assert.equal(allowlisted(entries, 'a.css', '.x , .z'), true)
  assert.equal(allowlisted(entries, 'a.css', '.z'), false)
  assert.equal(allowlisted(entries, 'b.css', '.x'), false)
  assert.equal(allowlisted([{ file: 'a.tsx', selector: '*' }], 'a.tsx', '*'), true)
  assert.deepEqual(parseAllowlist({ serif: [], letterSpacing: [] }), emptyAllowlist())
  const parsed = parseAllowlist({ serif: [{ file: 'a.css', selector: '.x', reason: '阅读正文' }] })
  assert.equal(parsed.serif[0].reason, '阅读正文')
  assert.throws(() => parseAllowlist({ serif: {} }), /必须是数组/)
  assert.throws(() => parseAllowlist({ serif: [{ file: 'a.css' }] }), /file 与 selector/)
})

test('基线判定：存量放行、超计数与基线外新文件失败', () => {
  const counts = { 'a.css': { R1: 3, R5: 2 }, 'b.css': { R4: 1 } }
  const baseline = { version: 1, files: { 'a.css': { R1: 3, R5: 2 } } }
  const frozen = compareToBaseline(counts, baseline)
  assert.deepEqual(frozen.exceeded, [{ file: 'b.css', rule: 'R4', current: 1, allowed: 0 }])
  assert.equal(frozen.within, 5)
  const grown = compareToBaseline({ 'a.css': { R1: 4, R5: 2 } }, baseline)
  assert.deepEqual(grown.exceeded, [{ file: 'a.css', rule: 'R1', current: 4, allowed: 3 }])
  assert.equal(grown.within, 5)
  const shrunk = compareToBaseline({ 'a.css': { R1: 1 } }, baseline)
  assert.deepEqual(shrunk.exceeded, [])
  assert.equal(shrunk.within, 1)
  assert.deepEqual(compareToBaseline(counts, { version: 1, files: {} }).exceeded.length, 3)
})

test('基线更新：只减不增，增加拒绝除非 --force，清零条目移除', () => {
  const existing = { version: 1, files: { 'a.css': { R1: 3, R5: 2 }, 'b.css': { R4: 1 } } }
  const decreased = nextBaseline({ 'a.css': { R1: 1 } }, existing)
  assert.equal(decreased.ok, true)
  assert.deepEqual(decreased.baseline, { version: 1, files: { 'a.css': { R1: 1 } } })
  const increased = nextBaseline({ 'a.css': { R1: 4 } }, existing)
  assert.equal(increased.ok, false)
  assert.deepEqual(increased.increases, [{ file: 'a.css', rule: 'R1', from: 3, to: 4 }])
  const newFile = nextBaseline({ 'c.css': { R7: 1 } }, existing)
  assert.equal(newFile.ok, false)
  assert.deepEqual(newFile.increases, [{ file: 'c.css', rule: 'R7', from: 0, to: 1 }])
  const forced = nextBaseline({ 'a.css': { R1: 4 } }, existing, { force: true })
  assert.equal(forced.ok, true)
  assert.deepEqual(forced.baseline.files['a.css'], { R1: 4 })
  const first = nextBaseline({ 'a.css': { R1: 2 } }, null)
  assert.equal(first.ok, true)
  assert.deepEqual(first.baseline, { version: 1, files: { 'a.css': { R1: 2 } } })
  // 已存在的空基线视同「只减不增」：任何计数都是增加
  assert.equal(nextBaseline({ 'a.css': { R1: 2 } }, { version: 1, files: {} }).ok, false)
  assert.deepEqual(nextBaseline({}, existing).baseline, { version: 1, files: {} })
})

test('countByFileRule 按「文件×规则」聚合违例数', () => {
  const violations = [
    { file: 'a.css', line: 1, rule: 'R1', content: '' },
    { file: 'a.css', line: 2, rule: 'R1', content: '' },
    { file: 'a.css', line: 3, rule: 'R5', content: '' },
    { file: 'b.tsx', line: 1, rule: 'R7', content: '' },
  ]
  assert.deepEqual(countByFileRule(violations), { 'a.css': { R1: 2, R5: 1 }, 'b.tsx': { R7: 1 } })
})

test('collectFiles：扫描 apps/desktop/src 与 packages/*/src，排除 vendor/public/书内样式', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glossa-design-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (name, text = '') => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  write('apps/desktop/src/styles.css', ':root { --ink: #111; }')
  write('apps/desktop/src/components/a.css')
  write('apps/desktop/src/components/A.tsx')
  write('apps/desktop/src/components/a.ts', 'export const x = 1')
  write('apps/desktop/public/pdfjs/viewer.css')
  write('apps/desktop/src/vendor/foliate-js/view.css')
  write('packages/core/src/util.ts')
  write('packages/core/src/theme.css')
  write('packages/reader/src/txt.ts')
  write('packages/reader/src/txt/content.css')
  write('packages/reader/vendor/foliate-js/reader.css')
  write('packages/reader/node_modules/x/y.css')
  write('packages/reader/dist/out.css')
  assert.deepEqual(collectFiles(root), [
    'apps/desktop/src/components/A.tsx',
    'apps/desktop/src/components/a.css',
    'apps/desktop/src/styles.css',
    'packages/core/src/theme.css',
  ])
})

test('checkDesign 集成：styles.css 为事实源不受检，token 集合随其内容变化，基线门槛生效', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glossa-design-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (name, text) => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  write('apps/desktop/src/styles.css', ':root { --ink: #111; --text-lg: 16px; font-size: 44px; }')
  write('apps/desktop/src/components/a.css', '.x { font-size: 14px; --ink: #222; }')
  write(
    'apps/desktop/src/components/NewDialog.tsx',
    'export const D = () => <div style={{ color: "#fff" }}>x</div>',
  )
  const first = checkDesign(root)
  assert.equal(first.files, 2)
  assert.equal(first.globalTokens, 2)
  assert.deepEqual(countByFileRule(first.violations), {
    'apps/desktop/src/components/a.css': { R1: 1, R5: 1, R6: 1 },
    'apps/desktop/src/components/NewDialog.tsx': { R5: 1, R7: 1, R8: 1 },
  })
  assert.equal(first.gate.exceeded.length, 6)
  // 冻结基线后放行；新增违例失败
  const frozen = nextBaseline(first.counts, null).baseline
  assert.deepEqual(checkDesign(root, { baseline: frozen }).gate.exceeded, [])
  write(
    'apps/desktop/src/components/a.css',
    '.x { font-size: 14px; --ink: #222; letter-spacing: 1px; }',
  )
  const grown = checkDesign(root, { baseline: frozen })
  assert.deepEqual(grown.gate.exceeded, [
    { file: 'apps/desktop/src/components/a.css', rule: 'R4', current: 1, allowed: 0 },
  ])
  // styles.css 新增 token 后，组件同名定义立即被 R6 捕获（运行时提取，不硬编码）
  write('apps/desktop/src/styles.css', ':root { --ink: #111; --text-lg: 16px; --tracking: 0; }')
  write('apps/desktop/src/components/a.css', '.x { --tracking: 1px; }')
  const retoken = checkDesign(root)
  assert.deepEqual(rulesOf(retoken.violations.filter((v) => v.file.endsWith('a.css'))), ['R6'])
})

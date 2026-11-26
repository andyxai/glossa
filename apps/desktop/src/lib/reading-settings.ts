import { textFlowDeclarations, type TextFlowPreset } from '@glossa/text-flow'
import { pluginTheme } from './plugin-themes.ts'
import type {
  BuiltinThemeName,
  ReadingFont,
  TextAlign,
  ThemeName,
  TypographySettings,
} from './settings'

export interface ReaderPalette {
  bg: string
  surface: string
  surface2: string
  ink: string
  inkMuted: string
  inkFaint: string
  line: string
  accent: string
  accentHover: string
  accentSoft: string
  warm: string
  danger: string
  dangerSoft: string
  contentBg: string
  contentInk: string
  contentLink: string
}

const SERIF_STACK =
  '"Songti SC", "Source Han Serif SC", "Noto Serif SC", Georgia, ' +
  '"Geeza Pro", "Noto Naskh Arabic", "Noto Serif Hebrew", serif'
const SANS_STACK =
  '-apple-system, "PingFang SC", "Microsoft YaHei", "SF Arabic", ' +
  '"Noto Sans Arabic", "Noto Sans Hebrew", sans-serif'
const MONO_STACK = 'ui-monospace, "SF Mono", Menlo, monospace'

export const PALETTES: Record<BuiltinThemeName, ReaderPalette> = {
  light: {
    bg: '#f3f0e8',
    surface: '#fbf9f4',
    surface2: '#ece7db',
    ink: '#2b2620',
    inkMuted: '#6f665a',
    inkFaint: '#9a9082',
    line: 'rgba(43, 38, 32, 0.12)',
    accent: '#2e6f9e',
    accentHover: '#23597f',
    accentSoft: 'rgba(46, 111, 158, 0.13)',
    warm: '#b07d3c',
    danger: '#a3402f',
    dangerSoft: 'rgba(163, 64, 47, 0.1)',
    contentBg: '#fbf9f4',
    contentInk: '#2b2620',
    contentLink: '#2e6f9e',
  },
  sepia: {
    bg: '#efe4cd',
    surface: '#f8f0df',
    surface2: '#e9dcc3',
    ink: '#4a3a26',
    inkMuted: '#7e6a4f',
    inkFaint: '#a08c6e',
    line: 'rgba(74, 58, 38, 0.16)',
    accent: '#8a5a2b',
    accentHover: '#744a22',
    accentSoft: 'rgba(138, 90, 43, 0.14)',
    warm: '#a9743a',
    danger: '#a3402f',
    dangerSoft: 'rgba(163, 64, 47, 0.1)',
    contentBg: '#f6ecd8',
    contentInk: '#4a3a26',
    contentLink: '#8a5a2b',
  },
  green: {
    bg: '#e4ecdb',
    surface: '#eef4e7',
    surface2: '#d9e4cd',
    ink: '#2e3a29',
    inkMuted: '#5e6e55',
    inkFaint: '#8a977f',
    line: 'rgba(46, 58, 41, 0.14)',
    accent: '#3d7a4c',
    accentHover: '#31633d',
    accentSoft: 'rgba(61, 122, 76, 0.14)',
    warm: '#a9743a',
    danger: '#a3402f',
    dangerSoft: 'rgba(163, 64, 47, 0.1)',
    contentBg: '#e9f0df',
    contentInk: '#2e3a29',
    contentLink: '#3d7a4c',
  },
  sky: {
    bg: '#e0eaf3',
    surface: '#edf4fa',
    surface2: '#d4e2ef',
    ink: '#24313e',
    inkMuted: '#57697a',
    inkFaint: '#8593a1',
    line: 'rgba(36, 49, 62, 0.14)',
    accent: '#33709e',
    accentHover: '#285b82',
    accentSoft: 'rgba(51, 112, 158, 0.14)',
    warm: '#b07d3c',
    danger: '#a3402f',
    dangerSoft: 'rgba(163, 64, 47, 0.1)',
    contentBg: '#e9f2f9',
    contentInk: '#24313e',
    contentLink: '#33709e',
  },
  dark: {
    bg: '#171512',
    surface: '#1f1c18',
    surface2: '#2a251f',
    ink: '#ece5d8',
    inkMuted: '#a79d8d',
    inkFaint: '#7d7466',
    line: 'rgba(236, 229, 216, 0.12)',
    accent: '#7fb9de',
    accentHover: '#9acde9',
    accentSoft: 'rgba(127, 185, 222, 0.15)',
    warm: '#c99a5b',
    danger: '#e08b78',
    dangerSoft: 'rgba(224, 139, 120, 0.12)',
    contentBg: '#1f1c18',
    contentInk: '#ece5d8',
    contentLink: '#7fb9de',
  },
  black: {
    bg: '#000000',
    surface: '#101012',
    surface2: '#1c1c20',
    ink: '#e6e4df',
    inkMuted: '#9a978f',
    inkFaint: '#6f6d67',
    line: 'rgba(230, 228, 223, 0.14)',
    accent: '#7fb9de',
    accentHover: '#9acde9',
    accentSoft: 'rgba(127, 185, 222, 0.15)',
    warm: '#c99a5b',
    danger: '#e08b78',
    dangerSoft: 'rgba(224, 139, 120, 0.12)',
    contentBg: '#000000',
    contentInk: '#d6d4cf',
    contentLink: '#7fb9de',
  },
}

const isBuiltinTheme = (theme: ThemeName): theme is BuiltinThemeName =>
  theme === 'light' ||
  theme === 'sepia' ||
  theme === 'green' ||
  theme === 'sky' ||
  theme === 'dark' ||
  theme === 'black'

/** 插件主题只覆盖自己声明的 token，其余从浅色/深色底色补齐。 */
export const paletteOf = (theme: ThemeName): ReaderPalette => {
  if (isBuiltinTheme(theme)) return PALETTES[theme]
  const plugin = pluginTheme(theme)
  if (!plugin) return PALETTES.light
  return { ...(plugin.dark ? PALETTES.dark : PALETTES.light), ...plugin.palette }
}

export const isDarkTheme = (theme: ThemeName): boolean =>
  theme === 'dark' || theme === 'black' || pluginTheme(theme)?.dark === true

export const fontStack = (font: ReadingFont): string => (font === 'sans' ? SANS_STACK : SERIF_STACK)

const textAlignValue = (align: TextAlign): string =>
  align === 'start' ? 'start' : align === 'center' ? 'center' : 'justify'

/** 写入 EPUB iframe 的样式表；customCss 已在保存前校验。 */
export const epubContentStyles = (settings: TypographySettings, flow?: TextFlowPreset): string => {
  const palette = paletteOf(settings.theme)
  const dark = isDarkTheme(settings.theme)
  // 排版轴必须在 html/body 同时声明：paginator 从 body 的计算样式判定，
  // 而列宽/滚动轴挂在 documentElement 上。声明由 textFlow 插件预设生成。
  const flowCss = flow ? textFlowDeclarations(flow) : ''
  return `html {
  background: ${palette.contentBg} !important;
  color-scheme: ${dark ? 'dark' : 'light'} !important;
${flowCss}}
html { font-size: ${settings.fontSize}px !important; }
body {
  background: ${palette.contentBg} !important;
  color: ${palette.contentInk} !important;
  font-size: 1rem !important;
  line-height: ${settings.lineHeight} !important;
  font-family: ${fontStack(settings.font)} !important;
  letter-spacing: ${settings.letterSpacing}em !important;
  text-align: ${textAlignValue(settings.align)} !important;
${flowCss}}
p {
  text-indent: ${settings.textIndent}em !important;
  text-align: ${textAlignValue(settings.align)} !important;
}
a { color: ${palette.contentLink} !important; }
img, svg, video { max-width: 100% !important; height: auto !important; }
pre, code, kbd, samp { font-family: ${MONO_STACK} !important; }
${settings.customCss}
`
}

/** 写入 TXT 影子 DOM 宿主的变量，TEXT_STYLE 里以 var() 消费。 */
export const txtContentVars = (settings: TypographySettings): Record<string, string> => {
  const palette = paletteOf(settings.theme)
  return {
    '--txt-font-size': `${settings.fontSize}px`,
    '--txt-line-height': String(settings.lineHeight),
    '--txt-font': fontStack(settings.font),
    '--txt-margin': `${settings.margin}px`,
    '--txt-letter-spacing': `${settings.letterSpacing}em`,
    '--txt-indent': `${settings.textIndent}em`,
    '--txt-align': textAlignValue(settings.align),
    '--txt-bg': palette.contentBg,
    '--txt-ink': palette.contentInk,
    '--txt-muted': palette.inkMuted,
    '--txt-line': palette.line,
  }
}

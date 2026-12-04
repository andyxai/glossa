import type {
  LanguageLengthUnit,
  LanguageScript,
  ManifestLanguage,
  TextDirection,
} from '@glossa/plugin-api'

/**
 * 系统级语言能力：语言表、标签归一、文字方向与长度预算的唯一来源。
 *
 * 内置语种只是种子；插件在 manifest 的 `catalog.languages` 里传入语言参数，
 * 激活时合并进来。功能（翻译、查词、提示词）按这里的注册信息选择目标语言，
 * 不各自维护语言表，也不读取界面语言设置。
 */

export type ScriptKind = LanguageScript
export type LengthUnit = LanguageLengthUnit
export type { TextDirection }

export interface LanguageLength {
  unit: LengthUnit
  ratio: number
}

export interface LanguageMeta {
  nativeName: string
  zhName: string
  enName: string
  script: ScriptKind
  length: LanguageLength
}

export interface LanguageDefinition extends LanguageMeta {
  tag: string
  direction: TextDirection
}

/** 插件传入的语言参数；缺省字段由内置表、RTL 表或标签本身补齐。 */
export type LanguageDeclaration = ManifestLanguage

/**
 * 顺序即语言选择器的展示顺序：先中文，再主要使用语种，最后其余。
 * length 只影响提示词里的长度预算，按常见译文长度粗估，可随语料调整。
 */
export const LANGUAGES = {
  'zh-Hans': {
    nativeName: '简体中文',
    zhName: '简体中文',
    enName: 'Simplified Chinese',
    script: 'han',
    length: { unit: '字', ratio: 1 },
  },
  'zh-Hant': {
    nativeName: '繁體中文',
    zhName: '繁体中文',
    enName: 'Traditional Chinese',
    script: 'han',
    length: { unit: '字', ratio: 1 },
  },
  en: {
    nativeName: 'English',
    zhName: '英语',
    enName: 'English',
    script: 'latin',
    length: { unit: '词', ratio: 0.6 },
  },
  ja: {
    nativeName: '日本語',
    zhName: '日语',
    enName: 'Japanese',
    script: 'kana',
    length: { unit: '字', ratio: 1.1 },
  },
  ko: {
    nativeName: '한국어',
    zhName: '韩语',
    enName: 'Korean',
    script: 'hangul',
    length: { unit: '字符', ratio: 1.1 },
  },
  es: {
    nativeName: 'Español',
    zhName: '西班牙语',
    enName: 'Spanish',
    script: 'latin',
    length: { unit: '词', ratio: 0.65 },
  },
  fr: {
    nativeName: 'Français',
    zhName: '法语',
    enName: 'French',
    script: 'latin',
    length: { unit: '词', ratio: 0.65 },
  },
  pt: {
    nativeName: 'Português',
    zhName: '葡萄牙语',
    enName: 'Portuguese',
    script: 'latin',
    length: { unit: '词', ratio: 0.65 },
  },
  ru: {
    nativeName: 'Русский',
    zhName: '俄语',
    enName: 'Russian',
    script: 'cyrillic',
    length: { unit: '词', ratio: 0.5 },
  },
  ar: {
    nativeName: 'العربية',
    zhName: '阿拉伯语',
    enName: 'Arabic',
    script: 'arabic',
    length: { unit: '词', ratio: 0.5 },
  },
  th: {
    nativeName: 'ไทย',
    zhName: '泰语',
    enName: 'Thai',
    script: 'thai',
    length: { unit: '字符', ratio: 1.3 },
  },
} as const satisfies Record<string, LanguageMeta>

export type BuiltinLanguage = keyof typeof LANGUAGES

export const LANGUAGE_TAGS = Object.keys(LANGUAGES) as readonly BuiltinLanguage[]

export const LANGUAGE_LIST: readonly (LanguageMeta & { tag: BuiltinLanguage })[] =
  LANGUAGE_TAGS.map((tag) => ({ tag, ...LANGUAGES[tag] }))

export const LANGUAGE_NATIVE_LABELS = Object.fromEntries(
  LANGUAGE_LIST.map((entry) => [entry.tag, entry.nativeName]),
) as Record<BuiltinLanguage, string>

export const LANGUAGE_ZH_LABELS = Object.fromEntries(
  LANGUAGE_LIST.map((entry) => [entry.tag, entry.zhName]),
) as Record<BuiltinLanguage, string>

const normalizeLanguageTag = (tag: string): string => tag.trim().replace(/_/g, '-').toLowerCase()

/** 语言比较只看基础语种：`zh-Hant` 与 `zh` 视为同一种。 */
export const baseLanguage = (value: string): string =>
  normalizeLanguageTag(value).split('-')[0] ?? ''

const HANT_REGIONS = new Set(['tw', 'hk', 'mo'])

const baseIndex = new Map<string, BuiltinLanguage>()
for (const tag of LANGUAGE_TAGS) {
  const base = baseLanguage(tag)
  if (base !== 'zh' && !baseIndex.has(base)) baseIndex.set(base, tag)
}

export const isLanguageTag = (value: string): value is BuiltinLanguage =>
  Object.prototype.hasOwnProperty.call(LANGUAGES, value)

/** 把系统/书籍给出的 BCP-47 标签归一到内置语言；不认识时返回 null。 */
export const matchLanguage = (raw: string | null | undefined): BuiltinLanguage | null => {
  const tag = normalizeLanguageTag(raw ?? '')
  if (!tag) return null
  const [base, ...rest] = tag.split('-')
  if (base === 'zh') {
    const hant = rest.includes('hant') || rest.some((part) => HANT_REGIONS.has(part))
    return hant ? 'zh-Hant' : 'zh-Hans'
  }
  return baseIndex.get(base) ?? null
}

/** 未内置的语种回落英文，避免非中文用户看到中文输出。 */
export const normalizeLanguage = (raw: string | null | undefined): BuiltinLanguage => {
  if (!(raw ?? '').trim()) return 'zh-Hans'
  return matchLanguage(raw) ?? 'en'
}

/**
 * 尚未内置的 RTL 语种（希伯来语、波斯语、乌尔都语等）也按右到左排版。
 * `iw` / `ji` 是希伯来语、意第绪语的旧写法。
 */
const RTL_LANGUAGES = new Set([
  'ar',
  'arc',
  'bal',
  'bgn',
  'brh',
  'ckb',
  'dv',
  'fa',
  'he',
  'iw',
  'ji',
  'khw',
  'ks',
  'ku',
  'lrc',
  'mzn',
  'nqo',
  'pnb',
  'prs',
  'ps',
  'rhg',
  'sd',
  'skr',
  'syr',
  'ug',
  'ur',
  'yi',
])

const RTL_SCRIPTS = new Set([
  'adlm',
  'arab',
  'hebr',
  'mand',
  'nkoo',
  'rohg',
  'samr',
  'syrc',
  'thaa',
])

const directionFromTag = (tag: string): TextDirection | null => {
  const parts = normalizeLanguageTag(tag).split('-')
  const script = parts.find((part) => part.length === 4)
  if (script && RTL_SCRIPTS.has(script)) return 'rtl'
  return RTL_LANGUAGES.has(parts[0] ?? '') ? 'rtl' : null
}

interface RegisteredLanguage {
  owner: string
  declaration: LanguageDeclaration
}

const registeredLanguages = new Map<string, RegisteredLanguage>()

const registeredDeclaration = (tag: string): LanguageDeclaration | undefined => {
  const normalized = normalizeLanguageTag(tag)
  if (!normalized) return undefined
  return (
    registeredLanguages.get(normalized)?.declaration ??
    registeredLanguages.get(baseLanguage(normalized))?.declaration
  )
}

/**
 * 注册插件传入的语言参数；同一插件重复注册以最后一次为准。
 * 返回的 dispose 只移除本次注册仍然生效的条目，不会误删后来者的覆盖。
 */
export const registerLanguages = (
  owner: string,
  declarations: readonly LanguageDeclaration[],
): { dispose(): void } => {
  const entries: Array<[string, RegisteredLanguage]> = []
  for (const declaration of declarations) {
    const tag = normalizeLanguageTag(declaration.tag)
    if (!tag) continue
    const entry: RegisteredLanguage = { owner, declaration: { ...declaration, tag } }
    registeredLanguages.set(tag, entry)
    entries.push([tag, entry])
  }
  return {
    dispose() {
      for (const [tag, entry] of entries) {
        if (registeredLanguages.get(tag) === entry) registeredLanguages.delete(tag)
      }
    },
  }
}

/** 已注册的语言定义：内置表 + 插件声明；两边都没有时返回 null。 */
export const languageDefinition = (tag: string): LanguageDefinition | null => {
  const normalized = normalizeLanguageTag(tag)
  if (!normalized) return null
  const declaration = registeredDeclaration(normalized)
  const builtin = matchLanguage(normalized)
  if (!declaration && !builtin) return null
  const meta = builtin ? LANGUAGES[builtin] : undefined
  const resolvedTag = declaration?.tag.trim() || builtin || normalized
  return {
    tag: resolvedTag,
    nativeName: declaration?.nativeName ?? meta?.nativeName ?? resolvedTag,
    zhName: declaration?.zhName ?? meta?.zhName ?? resolvedTag,
    enName: declaration?.enName ?? meta?.enName ?? resolvedTag,
    script: declaration?.script ?? meta?.script ?? 'latin',
    length: declaration?.length ?? meta?.length ?? { unit: '字', ratio: 1 },
    direction: declaration?.direction ?? directionFromTag(resolvedTag) ?? 'ltr',
  }
}

/** 任意标签都能取到参数：未注册的标签按自身补齐，避免功能因缺表崩溃。 */
export const languageOf = (tag: string): LanguageDefinition => {
  const definition = languageDefinition(tag)
  if (definition) return definition
  const normalized = normalizeLanguageTag(tag) || tag.trim()
  return {
    tag: normalized,
    nativeName: normalized,
    zhName: normalized,
    enName: normalized,
    script: 'latin',
    length: { unit: '字', ratio: 1 },
    direction: directionFromTag(normalized) ?? 'ltr',
  }
}

/** 内置语种在前，插件声明的其余语种按注册顺序追加。 */
export const listLanguages = (): LanguageDefinition[] => {
  const result = LANGUAGE_TAGS.map((tag) => languageDefinition(tag) as LanguageDefinition)
  for (const tag of registeredLanguages.keys()) {
    if (Object.prototype.hasOwnProperty.call(LANGUAGES, tag)) continue
    const definition = languageDefinition(tag)
    if (definition) result.push(definition)
  }
  return result
}

/** 语言标签给出的方向；未知语言返回 null，交给正文首字符判断。 */
export const directionForLanguageTag = (tag?: string | null): TextDirection | null => {
  if (!tag) return null
  return registeredDeclaration(tag)?.direction ?? directionFromTag(tag)
}

export const languageDirection = (tag: string): TextDirection =>
  directionForLanguageTag(tag) ?? 'ltr'

export const isRtlLanguage = (tag: string): boolean => languageDirection(tag) === 'rtl'

const RTL_CHAR =
  /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}]/u
const STRONG_CHAR = /\p{L}/u

/**
 * 纯文本没有书籍元数据可用，按正文第一个强字符判断方向。
 * 数字和标点是弱字符，跳过；日文/英文等首个字母即判定为左起。
 */
export const detectTextDirection = (sample: string): TextDirection => {
  for (const char of Array.from(sample.slice(0, 4000))) {
    if (RTL_CHAR.test(char)) return 'rtl'
    if (STRONG_CHAR.test(char)) return 'ltr'
  }
  return 'ltr'
}

/** 繁简高频字只用于判定文字所属变体；两边都不含时按书籍语言处理。 */
const HANT_HINTS = new Set(
  '們這說時國學會後裡來為與對開關實現發覺麼樣還進過點從當經兒東車長門問間見讓給帶媽錢書畫電腦網頁體義聽寫讀買賣頭題認識語詞譯愛將軍戰聲華萬億歲處絕統線紅綠藍黃導領廣場廠醫藥師傳興舉舊觀眾鳥幾親'.split(
    '',
  ),
)
const HANS_HINTS = new Set(
  '们这说时国学会后里来为与对开关实现发觉么样还进过点从当经儿东车长门问间见让给带妈钱书画电脑网页体义听写读买卖头题认识语词译爱将军战声华万亿岁处绝统线红绿蓝黄导领广场厂医药师传兴举旧观众鸟几亲'.split(
    '',
  ),
)

const countHints = (text: string, hints: Set<string>): number => {
  let count = 0
  for (const char of text) if (hints.has(char)) count += 1
  return count
}

/**
 * 只按文字系统判定，拉丁字母无法区分具体语种（留给书籍元数据）。
 * 汉字先看繁简高频字，判不出时返回 null，由调用方用书籍语言兜底。
 */
export const detectTextLanguage = (text: string): BuiltinLanguage | null => {
  if (/[\u3040-\u30ff]/.test(text)) return 'ja'
  if (/[\uac00-\ud7af\u1100-\u11ff]/.test(text)) return 'ko'
  if (/[\u0e00-\u0e7f]/.test(text)) return 'th'
  if (/[\u0600-\u06ff]/.test(text)) return 'ar'
  if (/[\u0400-\u04ff]/.test(text)) return 'ru'
  if (/[\u3400-\u9fff]/.test(text)) {
    const hant = countHints(text, HANT_HINTS)
    const hans = countHints(text, HANS_HINTS)
    if (hant > hans) return 'zh-Hant'
    if (hans > hant) return 'zh-Hans'
    return null
  }
  return null
}

/** 拉丁字母明显多于汉字时按英文段落处理，避免中文书里的英文引文被当中文。 */
export const isLatinDominant = (text: string): boolean => {
  const letters = text.match(/[A-Za-z]/g)?.length ?? 0
  const han = text.match(/[\u3400-\u9fff]/g)?.length ?? 0
  return letters >= 6 && letters > han * 2
}

export const sameLanguage = (
  a: string | null | undefined,
  b: string | null | undefined,
): boolean => {
  const left = matchLanguage(a)
  const right = matchLanguage(b)
  return left !== null && left === right
}

/** 原生名优先；非中文字种补上中文名，方便中文界面里辨认。 */
export const languageDisplayName = (tag: string): string => {
  const definition = languageDefinition(tag)
  if (!definition) return tag.trim()
  return definition.script === 'han'
    ? definition.nativeName
    : `${definition.nativeName}（${definition.zhName}）`
}

/**
 * 写进提示词的语言名：中文名 + 原生名 + 标签。
 * 模型对「西班牙语（Español, es）」这样的三重标识比单一标签更稳。
 */
export const promptLanguageName = (tag: string): string => {
  const definition = languageDefinition(tag)
  if (!definition) return tag.trim()
  return definition.script === 'han'
    ? `${definition.zhName}（${definition.tag}）`
    : `${definition.zhName}（${definition.nativeName}, ${definition.tag}）`
}

/**
 * 长度约束按语言换单位与预算：中日文按字，韩文/泰文按字符，拉丁/西里尔/阿拉伯按词。
 * 非中文语言至少给 20 个单位，避免短提示词压成碎片。
 */
export const lengthBudget = (
  locale: string,
  chineseChars: number,
): { value: number; unit: LengthUnit } => {
  const { unit, ratio } = languageOf(locale).length
  return { value: Math.max(20, Math.round(chineseChars * ratio)), unit }
}

export interface PromptLanguage {
  /** 模型可读的语言名，如「西班牙语（Español, es）」。 */
  name: string
  /** 长度单位：字 / 字符 / 词。 */
  unit: string
  /** 同等信息量相对中文「字」的倍率。 */
  ratio: number
}

export const DEFAULT_PROMPT_LANGUAGE: PromptLanguage = {
  name: '中文',
  unit: '字',
  ratio: 1,
}

/** 传给提示词构建器的输出语言数据。 */
export const promptLanguage = (locale: string): PromptLanguage => {
  const definition = languageOf(locale)
  return {
    name: promptLanguageName(locale),
    unit: definition.length.unit,
    ratio: definition.length.ratio,
  }
}

/** 把中文「字」预算换算成目标语言的预算；短上限保留 20 个单位的底线。 */
export const promptBudgetText = (
  language: PromptLanguage | undefined,
  chineseChars: number,
): string => {
  const target = language ?? DEFAULT_PROMPT_LANGUAGE
  return `${Math.max(20, Math.round(chineseChars * target.ratio))} ${target.unit}`
}

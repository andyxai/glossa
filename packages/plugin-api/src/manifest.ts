import { validatePluginManifestLocalization, type PluginLocalization } from './localization.ts'
import type { ToolSideEffect, ValidationResult } from './contracts.ts'
import { compare, satisfies, valid, validRange } from 'semver'

export const API_VERSION = 1
export const HOST_VERSION = '0.1.5'

/** 契约版本支持 N/N-1；v1 阶段即 {1, 0}。 */
const SUPPORTED_API_VERSIONS = new Set<number>([API_VERSION, API_VERSION - 1])

export type SlotId =
  | 'import.provider'
  | 'document.ocr'
  | 'reader.format'
  | 'reader.textFlow'
  | 'knowledge.processor'
  | 'knowledge.retriever'
  | 'knowledge.embedder'
  | 'action.lookup'
  | 'action.quiz'
  | 'action.ask'
  | 'export.target'
  | 'graph.layout'
  | 'review.scheduler'

export type Cardinality = 'single' | 'ordered' | 'fanout' | 'keyed'

export type Stage = 'input' | 'process' | 'verify' | 'settle' | 'review'

/** keyed 槽位的路由输入；由内核计算，插件不可改写。 */
export interface SlotDispatchInput {
  extension?: string
  fileName?: string
}

export type SlotDispatch = (input: SlotDispatchInput) => string | undefined

export type SlotParameterValue = boolean | number | string

export type SlotParameterValues = Record<string, SlotParameterValue>

/**
 * 槽位可调参数由系统声明，提供方只赋值。插件不能自带参数项：
 * 键名、类型、默认值与取值范围都在这里，新增一项必须先改系统契约。
 */
export interface SlotParameterDefinition {
  readonly key: string
  readonly type: 'boolean' | 'integer' | 'number' | 'string' | 'enum'
  /** 提供方未声明时生效。 */
  readonly default: SlotParameterValue
  /** type=enum 的封闭候选值。 */
  readonly values?: readonly string[]
  readonly min?: number
  readonly max?: number
  readonly maxLength?: number
}

export interface SlotDefinition {
  readonly id: SlotId
  readonly stages: readonly Stage[]
  readonly cardinality: Cardinality
  readonly contractVersion: number
  readonly defaultProvider: string | null
  readonly dispatch?: SlotDispatch
  /** 该槽位允许提供方调整的参数；缺省表示不接受任何参数。 */
  readonly parameters?: readonly SlotParameterDefinition[]
}

/**
 * 系统默认 → 清单声明 → 用户覆盖。覆盖值只接受该槽位声明过的键，
 * 且必须通过类型/范围校验；设置边界已先校验，这里再兜底一次。
 */
export const resolveSlotParameters = (
  slot: SlotId,
  declared: SlotParameterValues = {},
  overrides: SlotParameterValues = {},
): SlotParameterValues => {
  const resolved: SlotParameterValues = {}
  for (const parameter of SLOTS[slot].parameters ?? []) {
    const declaredValue = declared[parameter.key]
    const base = declaredValue === undefined ? parameter.default : declaredValue
    const override = overrides[parameter.key]
    resolved[parameter.key] =
      override !== undefined && parameterValueError(parameter, override) === null ? override : base
  }
  return resolved
}

/** 设置写入前的单值校验；错误文案供界面直接展示。 */
export const slotParameterError = (slot: SlotId, key: string, value: unknown): string | null => {
  const parameter = SLOTS[slot].parameters?.find((item) => item.key === key)
  if (!parameter) return `is not declared by ${slot}`
  return parameterValueError(parameter, value)
}

const extensionOf = (input: SlotDispatchInput): string => {
  if (input.extension) return input.extension.replace(/^\./, '').toLowerCase()
  const name = input.fileName ?? ''
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/** 同一渲染器覆盖多个扩展名时，别名指向共用 provider。 */
const FORMAT_ALIASES: Record<string, string> = {
  md: 'markdown',
  htm: 'html',
  azw: 'mobi',
  azw3: 'mobi',
  fbz: 'fb2',
}

const dispatchByExtension = (input: SlotDispatchInput): string | undefined => {
  const extension = extensionOf(input)
  if (!extension) return undefined
  return `format.${FORMAT_ALIASES[extension] ?? extension}`
}

/**
 * 宿主能力槽位及其契约版本。document.ocr 由桌面宿主执行本地识别。
 */
export const SLOTS: { readonly [K in SlotId]: SlotDefinition } = {
  'import.provider': {
    id: 'import.provider',
    stages: ['input'],
    cardinality: 'fanout',
    contractVersion: 1,
    defaultProvider: null,
  },
  'document.ocr': {
    id: 'document.ocr',
    stages: ['process'],
    cardinality: 'fanout',
    contractVersion: 1,
    defaultProvider: 'ocr.docling',
  },
  'reader.format': {
    id: 'reader.format',
    stages: ['input'],
    cardinality: 'keyed',
    contractVersion: 1,
    defaultProvider: 'format.epub',
    dispatch: dispatchByExtension,
  },
  'reader.textFlow': {
    id: 'reader.textFlow',
    stages: ['input'],
    cardinality: 'single',
    contractVersion: 1,
    defaultProvider: 'flow.auto',
  },
  'knowledge.processor': {
    id: 'knowledge.processor',
    stages: ['process'],
    cardinality: 'ordered',
    contractVersion: 1,
    defaultProvider: null,
  },
  'knowledge.retriever': {
    id: 'knowledge.retriever',
    stages: ['process'],
    cardinality: 'fanout',
    contractVersion: 1,
    defaultProvider: null,
  },
  'knowledge.embedder': {
    id: 'knowledge.embedder',
    stages: ['process'],
    cardinality: 'single',
    contractVersion: 1,
    defaultProvider: null,
  },
  'action.lookup': {
    id: 'action.lookup',
    stages: ['process'],
    cardinality: 'ordered',
    contractVersion: 1,
    defaultProvider: 'lookup.builtin',
  },
  'action.quiz': {
    id: 'action.quiz',
    stages: ['verify'],
    cardinality: 'single',
    contractVersion: 1,
    defaultProvider: null,
  },
  'action.ask': {
    id: 'action.ask',
    stages: ['input', 'process', 'verify', 'settle', 'review'],
    cardinality: 'single',
    contractVersion: 1,
    defaultProvider: 'builtin.assistant',
  },
  'export.target': {
    id: 'export.target',
    stages: ['settle'],
    cardinality: 'fanout',
    contractVersion: 1,
    defaultProvider: null,
  },
  'graph.layout': {
    id: 'graph.layout',
    stages: ['settle'],
    cardinality: 'single',
    contractVersion: 1,
    defaultProvider: null,
  },
  'review.scheduler': {
    id: 'review.scheduler',
    stages: ['review'],
    cardinality: 'single',
    contractVersion: 1,
    defaultProvider: null,
    parameters: [
      {
        key: 'desiredRetention',
        type: 'number',
        default: 0.9,
        min: 0.7,
        max: 0.99,
      },
      {
        key: 'maximumIntervalDays',
        type: 'integer',
        default: 365,
        min: 30,
        max: 3650,
      },
    ],
  },
}

const SLOT_IDS = new Set<string>(Object.keys(SLOTS))

/** UI 挂载点由内核声明，插件只能向已声明的挂载点提供内容。 */
export type UiSlotId =
  | 'selection.toolbar'
  | 'settings.sections'
  | 'command.palette'
  | 'home.modules'
  | 'learning.workbench'

export type UiMount = 'host' | 'frame'

export interface UiSlotDefinition {
  readonly id: UiSlotId
  readonly cardinality: 'single' | 'list'
  readonly scope: 'root' | 'book'
  readonly declaredBy: 'core'
  /** 宿主已能渲染的贡献形态；第三方 frame 贡献只能落在含 `frame` 的槽位。 */
  readonly mounts: readonly UiMount[]
}

export const UI_SLOTS: { readonly [K in UiSlotId]: UiSlotDefinition } = {
  'selection.toolbar': {
    id: 'selection.toolbar',
    cardinality: 'list',
    scope: 'root',
    declaredBy: 'core',
    mounts: ['host'],
  },
  'settings.sections': {
    id: 'settings.sections',
    cardinality: 'list',
    scope: 'root',
    declaredBy: 'core',
    mounts: ['host', 'frame'],
  },
  'command.palette': {
    id: 'command.palette',
    cardinality: 'list',
    scope: 'root',
    declaredBy: 'core',
    mounts: ['host'],
  },
  'home.modules': {
    id: 'home.modules',
    cardinality: 'list',
    scope: 'root',
    declaredBy: 'core',
    mounts: ['host'],
  },
  'learning.workbench': {
    id: 'learning.workbench',
    cardinality: 'list',
    scope: 'book',
    declaredBy: 'core',
    mounts: ['host', 'frame'],
  },
}

/** 书房模块的布局元数据；渲染器由宿主按 id 绑定，不进插件数据面。 */
export type HomeModuleCategory = 'books' | 'stats' | 'shortcuts' | 'extras'

export type HomeModuleSpan = 2 | 3 | 4 | 6

export interface HomeModuleChoice {
  readonly value: string | number
  readonly label: string
}

export interface HomeModuleOption {
  readonly key: string
  readonly label: string
  readonly type: 'select' | 'toggle'
  readonly choices?: readonly HomeModuleChoice[]
}

export interface HomeModuleContribution {
  readonly slot: 'home.modules'
  readonly id: string
  readonly order: number
  readonly title: string
  readonly description: string
  readonly icon?: string
  readonly category: HomeModuleCategory
  readonly defaultSpan: HomeModuleSpan
  readonly defaultSettings?: Readonly<Record<string, string | number | boolean>>
  readonly options?: readonly HomeModuleOption[]
  readonly bare?: boolean
}

const UI_SLOT_IDS = new Set<string>(Object.keys(UI_SLOTS))

export type PluginType = 'capability' | 'agent' | 'pack' | 'theme' | 'business-module'

const PLUGIN_TYPES = new Set<string>(['capability', 'agent', 'pack', 'theme', 'business-module'])

export type ResourceKind = 'provider' | 'contribution' | 'agent'

const RESOURCE_KINDS = new Set<string>(['provider', 'contribution', 'agent'])

export interface ManifestResource {
  id: string
  kind: ResourceKind
  defaultEnabled?: boolean
}

export type ContributionKind =
  'commands' | 'skills' | 'tools' | 'themes' | 'ui' | 'agents' | 'modules'

/**
 * 宿主动作白名单：插件命令/菜单只能指向系统已实现的阅读器动作，
 * 不能自带执行代码。新增动作属于系统契约演进，与命令面板共用同一份实现。
 */
export const COMMAND_ACTIONS = [
  'reader.search',
  'reader.notes',
  'reader.bookmarks',
  'reader.toc',
  'reader.settings',
  'reader.shortcuts',
  'reader.dictionary',
  'reader.assistant',
  'reader.knowledge',
  'reader.learning',
  'reader.quiz',
  'reader.feynman',
  'reader.socratic',
  'reader.nextPage',
  'reader.prevPage',
  'reader.library',
] as const

export type CommandAction = (typeof COMMAND_ACTIONS)[number]

const COMMAND_ACTION_SET = new Set<string>(COMMAND_ACTIONS)

export interface CommandContribution {
  id: string
  title: string
  action: CommandAction
  /** 快捷键提示文案由宿主翻译，插件只给原样文本。 */
  hint?: string
  keywords?: string[]
}

const CONTRIBUTION_TEXT_LIMIT = 40
const CONTRIBUTION_HINT_LIMIT = 24
const CONTRIBUTION_KEYWORD_LIMIT = 8
const CONTRIBUTION_KEYWORD_LENGTH = 24

/** 主题配色里必须提供的 token；其余 token 由宿主按浅色/深色底色补齐。 */
export const THEME_REQUIRED_TOKENS = ['bg', 'surface', 'ink', 'inkMuted', 'line', 'accent'] as const

/** 可被主题覆盖的调色板 token；未知键直接忽略。 */
export const THEME_TOKENS = new Set<string>([
  ...THEME_REQUIRED_TOKENS,
  'surface2',
  'inkFaint',
  'accentHover',
  'accentSoft',
  'warm',
  'danger',
  'dangerSoft',
  'contentBg',
  'contentInk',
  'contentLink',
])

const COLOR_HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const COLOR_FUNCTION = /^(?:rgba?|hsla?)\(\s*[\d.,%\s/]+\)$/i

/** 颜色会写进 CSS 变量，只接受字面量颜色，挡住 url() 等可加载外部资源的写法。 */
export const isThemeColor = (value: unknown): value is string =>
  typeof value === 'string' &&
  (COLOR_HEX.test(value) || COLOR_FUNCTION.test(value) || value === 'transparent')

export interface ManifestTheme {
  id: string
  name: string
  /** 深色主题：未提供的 token 从宿主深色调色板补齐。 */
  dark?: boolean
  palette: Record<string, string>
}

const CONTRIBUTION_KINDS = new Set<string>([
  'commands',
  'skills',
  'tools',
  'themes',
  'ui',
  'agents',
  'modules',
])

export type AgentAutonomy = 'read-only' | 'confirm-writes' | 'autonomous-writes'

const AGENT_AUTONOMY = new Set<string>(['read-only', 'confirm-writes', 'autonomous-writes'])

export type AgentMemoryScope = 'user' | 'book' | 'session'

const AGENT_MEMORY_SCOPES = new Set<string>(['user', 'book', 'session'])

export interface AgentMemoryPolicy {
  scopes: AgentMemoryScope[]
  retentionDays?: number
}

export interface AgentPolicy {
  autonomy?: AgentAutonomy
  maxSteps?: number
  maxTokensPerTurn?: number
  maxCostPerTurnUsd?: number
  maxDurationMs?: number
  maxRunsPerDay?: number
}

export interface AgentTrigger {
  event: EventTopic
  cooldownMinutes?: number
  maxPerDay?: number
}

/** `type: 'agent'` 的必填贡献；每个条目自动成为 `action.ask` 的一个提供方。 */
export interface AgentContribution {
  id: string
  displayName: string
  /** 只提供人设与风格，不得包含权限或工具声明。 */
  persona?: string
  tools?: string[]
  policy?: AgentPolicy
  memory?: AgentMemoryPolicy
  triggers?: AgentTrigger[]
}

const TOOL_ID_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0

const isNonNegativeFinite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

/** 事件主题白名单；未登记的主题订阅直接失败。 */
export const EVENT_TOPICS = [
  'reading.opened',
  'reading.chapterFinished',
  'reading.bookFinished',
  'annotation.created',
  'annotation.updated',
  'wiki.compiled',
  'wiki.updated',
  'mastery.changed',
  'mastery.decayed',
  'review.due',
  'review.completed',
  'sync.completed',
  'sync.conflict',
  'agent.runFinished',
] as const

export type EventTopic = (typeof EVENT_TOPICS)[number]

/** 订阅模式允许精确主题或 `<domain>.*` 通配。 */
export const isKnownTopic = (pattern: string): boolean => {
  if ((EVENT_TOPICS as readonly string[]).includes(pattern)) return true
  if (!pattern.endsWith('.*')) return false
  const domain = pattern.slice(0, -2)
  if (!domain || domain.includes('*')) return false
  return EVENT_TOPICS.some((topic) => topic.startsWith(`${domain}.`))
}

const KNOWN_PERMISSIONS = [
  'data:read:library',
  'data:read:content',
  'data:read:annotations',
  'data:write:annotations',
  'data:read:notes',
  'data:write:notes',
  'data:read:wiki',
  'data:write:wiki',
  'data:read:entities',
  'data:write:entities',
  'data:read:mastery',
  'data:write:mastery',
  'data:read:review',
  'data:write:review',
  'data:read:learning',
  'data:write:learning',
  'data:read:artifacts',
  'data:write:artifacts',
  'data:delete',
  'ai:complete',
  'ai:embed',
  'agent:run',
  'agent:memory:read',
  'agent:memory:write',
  'agent:background',
  'ui:toolbar',
  'ui:settings',
  'ui:notification',
  'ui:action',
  'ui:home',
  'events:subscribe',
  'events:emit',
  'fs:read:plugin-data',
  'fs:write:plugin-data',
  'fs:read:import-dir',
  'fs:write:export-dir',
  'net:http',
  'net:none',
  'storage:plugin',
  'storage:sql',
] as const

export interface ManifestProvide {
  slot: SlotId
  id: string
  contract: number
  /**
   * 该提供方覆盖的能力语言，如 `en`、`zh`、`ja`；缺省表示与语言无关。
   * 只用于路由与展示，不改变权限或槽位契约。
   */
  languages?: string[]
  /**
   * 对槽位系统参数的赋值；只能写 `SLOTS[slot].parameters` 声明的键，
   * 未声明、类型不符或越界都会让清单校验失败。
   */
  parameters?: SlotParameterValues
  /**
   * `export.target` 的静态元数据。导出菜单与保存对话框必须同步列出目标，
   * 不能等跨帧调用才知道展示名和扩展名，所以这部分写在清单里。
   */
  exportTarget?: ManifestExportTarget
}

export interface ManifestExportTarget {
  /** 菜单里显示的名字；缺省用插件名。 */
  label?: string
  /** 保存对话框扩展名，不带点。 */
  extension: string
  /** 为 true 时插件必须返回 base64 内容，宿主按二进制写盘。 */
  binary?: boolean
}

export const LANGUAGE_SCRIPTS = [
  'han',
  'kana',
  'hangul',
  'thai',
  'arabic',
  'cyrillic',
  'latin',
] as const
export type LanguageScript = (typeof LANGUAGE_SCRIPTS)[number]

export const LANGUAGE_LENGTH_UNITS = ['字', '字符', '词'] as const
export type LanguageLengthUnit = (typeof LANGUAGE_LENGTH_UNITS)[number]

export const TEXT_DIRECTIONS = ['ltr', 'rtl'] as const
export type TextDirection = (typeof TEXT_DIRECTIONS)[number]

export interface ManifestLanguageLength {
  unit: LanguageLengthUnit
  /** 同等信息量相对中文「字」的倍率。 */
  ratio: number
}

/** 插件提供的语言参数；缺省字段由宿主的内置语言表补齐。 */
export interface ManifestLanguage {
  tag: string
  nativeName?: string
  zhName?: string
  enName?: string
  script?: LanguageScript
  direction?: TextDirection
  length?: ManifestLanguageLength
}

/** 插件目录元数据：只影响归类与展示，不参与槽位解析、权限与加载顺序。 */
export interface ManifestCatalog {
  /** 领域标签，ASCII 点分形式，如 `ui.theme`、`language.dictionary`。 */
  categories?: string[]
  /** 语言参数，激活时合并进系统语言表，供翻译、查词与提示词选择目标语言。 */
  languages?: ManifestLanguage[]
}

export interface ManifestPermissions {
  required: string[]
  optional?: string[]
}

export const PLATFORMS = ['macos', 'windows', 'linux', 'ios', 'android'] as const

export type Platform = (typeof PLATFORMS)[number]

/** 执行面决定隔离强度；内置在宿主 realm，第三方只能 iframe / worker / data。 */
export const EXECUTION_SURFACES = ['builtin', 'iframe', 'worker', 'data'] as const

export type ExecutionSurface = (typeof EXECUTION_SURFACES)[number]

export interface ManifestDependencies {
  /** pluginId → semver range；只保证在场，不提供函数调用。 */
  plugins?: Record<string, string>
  /** `slotId@contract`，安装与启用时校验提供者存在。 */
  capabilities?: string[]
}

export interface ManifestUiEntry {
  /** execution=iframe 时必填；相对包根的自包含 bundle。 */
  entry?: string
  /** 单文件样式，禁止外链。 */
  styles?: string
}

/**
 * 插件私有 SQLite：固定落在 `plugin-data/<id>/data.sqlite3`，由宿主代理
 * 建连、配额、权限与快照，插件只提交参数化 SQL。
 */
export interface ManifestStorageSqlite {
  /** 插件期望的 `PRAGMA user_version`；宿主只回传实际值，不代迁移。 */
  schemaVersion?: number
  /** 软配额，单位 MiB；默认 32，上限 512。 */
  quotaMb?: number
  /** 是否纳入应用备份；默认 true。 */
  backup?: boolean
}

export interface ManifestStorage {
  sqlite?: ManifestStorageSqlite
}

export interface ManifestUiContribution {
  slot: UiSlotId
  id: string
  order?: number
  title?: string
  /** 内置在宿主 realm；第三方只能是 frame。 */
  mount?: 'host' | 'frame'
  /** mount=frame 时相对包根的入口。 */
  entry?: string
}

/** 五个功能域；能力卡片按域归类，助手与界面用同一套编号。 */
export const CAPABILITY_MODULES = ['library', 'shelf', 'reader', 'knowledge', 'learning'] as const

export type CapabilityModule = (typeof CAPABILITY_MODULES)[number]

/** 能力在什么范围成立：单本书、整个书库、与书无关的全局动作。 */
export const CAPABILITY_SCOPES = ['book', 'library', 'global'] as const

export type CapabilityScope = (typeof CAPABILITY_SCOPES)[number]

/** 一次调用的典型耗时档位，供助手判断是否值得在回答里发起。 */
export const CAPABILITY_COSTS = ['instant', 'fast', 'slow'] as const

export type CapabilityCost = (typeof CAPABILITY_COSTS)[number]

/** assistant：助手可直接调用；manual：只展示给用户，由用户手动触发。 */
export const CAPABILITY_EXPOSURES = ['assistant', 'manual'] as const

export type CapabilityExposure = (typeof CAPABILITY_EXPOSURES)[number]

/**
 * `contributes.tools` 的条目：插件对外的一项能力。
 * 前几项给机器路由（id/描述/入参），后几项给人与助手做取舍（适用/不适用/代价/数据面）。
 */
export interface ManifestTool {
  /** 带命名空间的工具 id，如 `lookup.ecdict`。 */
  id: string
  displayName: string
  /** 一句话说明做什么；同时作为模型的工具描述。 */
  description: string
  /** 归属功能域；无法归类时省略。 */
  module?: CapabilityModule
  /** 缺省 global。 */
  scope?: CapabilityScope
  /** 缺省 fast。 */
  cost?: CapabilityCost
  /** 缺省 none。 */
  sideEffects?: ToolSideEffect
  /**
   * 本次调用实际触及的数据权限，取值为 `permissions` 中已声明的项。
   * 只列本工具用到的子集，用于审批提示与助手披露，不是额外授权。
   */
  dataScopes?: string[]
  /** 缺省 manual：第三方能力默认不交给助手自动调用。 */
  exposure?: CapabilityExposure
  /** 助手调用时的入参 JSON Schema；省略表示不接收参数。 */
  inputSchema?: Record<string, unknown>
  /** 适用场景，1–6 条。 */
  whenToUse: string[]
  /** 不适用场景，0–6 条；用来压住典型误用。 */
  whenNotToUse?: string[]
  /** 关联的槽位提供方；省略表示该项是独立动作。 */
  provider?: { slot: SlotId; id: string }
}

/**
 * `contributes.skills` 的条目：插件自述的可复用工作流。
 * 技能本身不执行，只说明「什么时候用哪些已声明能力」，由助手或用户按能力执行。
 */
export interface ManifestSkill {
  /** 命名空间 id，如 `research.compare`。 */
  id: string
  displayName: string
  description: string
  /** 归属功能域；无法归类时省略。 */
  module?: CapabilityModule
  /** 适用场景，1–6 条。 */
  whenToUse: string[]
  /** 不适用场景，0–6 条。 */
  whenNotToUse?: string[]
  /** 该技能依赖的 `contributes.tools` 能力 id，1–8 条。 */
  tools: string[]
  /** 缺省 manual：只向用户展示，助手不主动发起。 */
  exposure?: CapabilityExposure
}

export type DatasetScope = 'book' | 'library' | 'global'

export type DatasetRetention = 'keep' | 'plugin'

/**
 * 插件声明的用户数据集：schema 由插件解释，记录由内核托管。
 * 只声明命名空间与生命周期，不在清单里搬运数据。
 */
export interface ManifestDataset {
  id: string
  schemaVersion: number
  scope: DatasetScope
  /** keep：卸载插件后仍保留用户记录；plugin：随插件私有数据删除。 */
  retention?: DatasetRetention
  /** 是否允许进入用户导出/备份清单；默认 true。 */
  exportable?: boolean
}

/** 业务模块贡献：一个可安装的用户功能入口，而不是单个 provider。 */
export interface ManifestModule {
  id: string
  title: string
  /** 模块工作台挂载点；缺省 learning.workbench。 */
  uiSlot?: UiSlotId
  /** 模块使用的数据集 id，必须在本清单 datasets 中声明。 */
  datasets?: string[]
  /** 第三方模块入口；内置模块可由宿主直接绑定。 */
  entry?: string
}

/** 已定型的三类贡献有具体条目类型；其余仍由各槽位自行解释。 */
export interface ManifestContributions extends Partial<Record<ContributionKind, unknown>> {
  tools?: ManifestTool[]
  skills?: ManifestSkill[]
  agents?: AgentContribution[]
  ui?: ManifestUiContribution[]
  modules?: ManifestModule[]
}

export interface PluginManifest {
  id: string
  name: string
  i18n?: PluginLocalization
  /** 缺省 capability；未知类型拒绝加载。 */
  type?: PluginType
  version: string
  apiVersion: number
  engines: { glossa: string }
  license: string
  /** 执行面；缺省按 builtin 处理，第三方安装时要求显式声明。 */
  execution?: ExecutionSurface
  /** 缺省视为全平台可用。 */
  platforms?: Platform[]
  entry?: string
  provides?: ManifestProvide[]
  contributes?: ManifestContributions
  /** 包内可独立启停的资源；省略时 provides/contributes 每项各为一个资源。 */
  resources?: ManifestResource[]
  /** 归类与语言元数据；只影响展示，不参与激活判定。 */
  catalog?: ManifestCatalog
  dependencies?: ManifestDependencies
  /** 插件私有数据面；省略时只能用宿主提供的 KV 存储。 */
  storage?: ManifestStorage
  /** 内核托管的用户数据集声明；与私有 plugin-data 分离。 */
  datasets?: ManifestDataset[]
  /** UI 执行面入口；与 execution=iframe 配套。 */
  ui?: ManifestUiEntry
  /** npm 包名与插件 id 不一致时显式映射。 */
  package?: { name: string }
  permissions: ManifestPermissions
}

/** 未声明 execution 的包按 builtin 处理（一期内置包即如此）。 */
export const executionOf = (manifest: PluginManifest): ExecutionSurface =>
  manifest.execution ?? 'builtin'

/** 平台缺省视为全平台；显式声明时只允许列表内平台。 */
export const supportsPlatform = (manifest: PluginManifest, platform: Platform): boolean => {
  const declared = manifest.platforms
  if (!declared || declared.length === 0) return true
  return declared.includes(platform)
}

const ID_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/
/** Manifest 版本：允许预发布标签，拒绝 `v` 前缀与构建元数据。 */
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
/** 参与区间比较的版本额外允许构建元数据，与旧的 parseVersion 一致。 */
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0

export const isKnownPermission = (permission: string): boolean =>
  KNOWN_PERMISSIONS.some(
    (known) =>
      permission === known ||
      permission.startsWith(`${known}:`) ||
      permission.startsWith(`${known}@`),
  )

const isSafeEntry = (entry: string): boolean =>
  !entry.startsWith('/') && !entry.includes('\\') && entry.split('/').every((part) => part !== '..')

const NPM_NAME_PATTERN = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/
/** 归类标签只允许小写点分形式，便于跨插件聚合与界面分组。 */
const CATEGORY_PATTERN = /^[a-z][a-z0-9]*(?:\.[a-z0-9]+)*$/
/** 语言标签允许 `en` / `zh-Hant` / `pt-BR`；路由只取主标签。 */
const LANGUAGE_PATTERN = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/
const CATEGORY_LIMIT = 8
const LANGUAGE_LIMIT = 12
/** 导出扩展名用于保存对话框与文件筛选，只接受字母数字。 */
const EXPORT_EXTENSION_PATTERN = /^[a-z0-9]{1,12}$/i
const EXPORT_LABEL_LIMIT = 40

const validateTokenList = (
  value: unknown,
  at: string,
  pattern: RegExp,
  limit: number,
  errors: string[],
): void => {
  if (!Array.isArray(value)) {
    errors.push(`${at} must be an array`)
    return
  }
  if (value.length > limit) {
    errors.push(`${at} must have at most ${limit} entries`)
    return
  }
  const seen = new Set<string>()
  for (const item of value) {
    if (!isNonEmptyString(item) || !pattern.test(item.trim())) {
      errors.push(`${at} entries must match ${pattern.source}`)
      continue
    }
    const normalized = item.trim().toLowerCase()
    if (seen.has(normalized)) errors.push(`${at} has duplicate entry: ${item.trim()}`)
    seen.add(normalized)
  }
}

const LANGUAGE_NAME_MAX = 64
const LANGUAGE_RATIO_MAX = 10

const validateManifestLanguages = (value: unknown, errors: string[]): void => {
  if (!Array.isArray(value)) {
    errors.push('catalog.languages must be an array')
    return
  }
  if (value.length > LANGUAGE_LIMIT) {
    errors.push(`catalog.languages must have at most ${LANGUAGE_LIMIT} entries`)
    return
  }
  const seen = new Set<string>()
  for (const [index, item] of value.entries()) {
    const at = `catalog.languages[${index}]`
    if (!isRecord(item)) {
      errors.push(`${at} must be an object`)
      continue
    }
    if (!isNonEmptyString(item.tag) || !LANGUAGE_PATTERN.test(item.tag.trim())) {
      errors.push(`${at}.tag is invalid`)
    } else {
      const normalized = item.tag.trim().toLowerCase().replace(/_/g, '-')
      if (seen.has(normalized)) errors.push(`${at}.tag is duplicated`)
      seen.add(normalized)
    }
    for (const field of ['nativeName', 'zhName', 'enName'] as const) {
      const name = item[field]
      if (
        name !== undefined &&
        (!isNonEmptyString(name) || name.trim().length > LANGUAGE_NAME_MAX)
      ) {
        errors.push(`${at}.${field} must be a non-empty string`)
      }
    }
    if (
      item.script !== undefined &&
      (typeof item.script !== 'string' ||
        !(LANGUAGE_SCRIPTS as readonly string[]).includes(item.script))
    ) {
      errors.push(`${at}.script must be one of ${LANGUAGE_SCRIPTS.join(', ')}`)
    }
    if (
      item.direction !== undefined &&
      (typeof item.direction !== 'string' ||
        !(TEXT_DIRECTIONS as readonly string[]).includes(item.direction))
    ) {
      errors.push(`${at}.direction must be one of ${TEXT_DIRECTIONS.join(', ')}`)
    }
    if (item.length !== undefined) {
      if (!isRecord(item.length)) {
        errors.push(`${at}.length must be an object`)
      } else {
        if (
          typeof item.length.unit !== 'string' ||
          !(LANGUAGE_LENGTH_UNITS as readonly string[]).includes(item.length.unit)
        ) {
          errors.push(`${at}.length.unit must be one of ${LANGUAGE_LENGTH_UNITS.join(', ')}`)
        }
        if (
          typeof item.length.ratio !== 'number' ||
          !Number.isFinite(item.length.ratio) ||
          item.length.ratio <= 0 ||
          item.length.ratio > LANGUAGE_RATIO_MAX
        ) {
          errors.push(`${at}.length.ratio must be between 0 and ${LANGUAGE_RATIO_MAX}`)
        }
      }
    }
  }
}

const parameterValueError = (parameter: SlotParameterDefinition, value: unknown): string | null => {
  if (parameter.type === 'boolean') {
    return typeof value === 'boolean' ? null : 'must be a boolean'
  }
  if (parameter.type === 'string') {
    if (typeof value !== 'string') return 'must be a string'
    return parameter.maxLength !== undefined && value.length > parameter.maxLength
      ? `must have at most ${parameter.maxLength} characters`
      : null
  }
  if (parameter.type === 'enum') {
    const values = parameter.values ?? []
    return typeof value === 'string' && values.includes(value)
      ? null
      : `must be one of ${values.join(', ')}`
  }
  if (parameter.type === 'integer' && !Number.isInteger(value)) {
    return 'must be an integer'
  }
  if (parameter.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) {
    return 'must be a number'
  }
  const numeric = value as number
  if (parameter.min !== undefined && numeric < parameter.min) {
    return `must be >= ${parameter.min}`
  }
  if (parameter.max !== undefined && numeric > parameter.max) {
    return `must be <= ${parameter.max}`
  }
  return null
}

const validateProviderParameters = (
  value: unknown,
  definition: SlotDefinition,
  at: string,
  errors: string[],
): void => {
  if (value === undefined) return
  const declared = definition.parameters ?? []
  if (declared.length === 0) {
    errors.push(`${at}.parameters: ${definition.id} does not accept parameters`)
    return
  }
  if (!isRecord(value)) {
    errors.push(`${at}.parameters must be an object`)
    return
  }
  const known = new Map(declared.map((parameter) => [parameter.key, parameter]))
  for (const [key, item] of Object.entries(value)) {
    const parameter = known.get(key)
    if (!parameter) {
      errors.push(`${at}.parameters.${key} is not declared by ${definition.id}`)
      continue
    }
    const message = parameterValueError(parameter, item)
    if (message) errors.push(`${at}.parameters.${key} ${message}`)
  }
}

/** 宿主版本必须是完整 semver；预发布标签照常解析。 */
const isFullVersion = (value: string): boolean => {
  const text = value.trim()
  return SEMVER_PATTERN.test(text) && valid(text) !== null
}

export const satisfiesRange = (range: string, version: string): boolean => {
  const text = version.trim()
  return SEMVER_PATTERN.test(text) && satisfies(text, range)
}

/** 比较两个完整 semver：左大于右返回正数，相等返回 0；任一非法返回 null。 */
export const compareVersions = (left: string, right: string): number | null => {
  if (!isFullVersion(left) || !isFullVersion(right)) return null
  return compare(left.trim(), right.trim())
}

const isValidRange = (range: string): boolean => validRange(range) !== null

export interface ValidateManifestOptions {
  /** 第三方安装时要求显式声明 execution；内置包可省略。 */
  requireExecution?: boolean
}

interface AgentValidation {
  count: number
  hasTriggers: boolean
}

const validateAgents = (agents: unknown[], errors: string[]): AgentValidation => {
  let hasTriggers = false
  const seen = new Set<string>()
  for (const [index, item] of agents.entries()) {
    const at = `contributes.agents[${index}]`
    if (!isRecord(item)) {
      errors.push(`${at} must be an object`)
      continue
    }
    if (!isNonEmptyString(item.id) || !ID_PATTERN.test(item.id)) {
      errors.push(`${at}.id is invalid`)
    } else if (seen.has(item.id)) {
      errors.push(`${at}.id is duplicated`)
    } else {
      seen.add(item.id)
    }
    if (!isNonEmptyString(item.displayName) || item.displayName.length > 80) {
      errors.push(`${at}.displayName must be a non-empty string of at most 80 characters`)
    }
    if (item.persona !== undefined) {
      if (
        !isNonEmptyString(item.persona) ||
        !isSafeEntry(item.persona) ||
        !item.persona.endsWith('.md')
      ) {
        errors.push(`${at}.persona must be a relative .md path without ".."`)
      }
    }
    if (item.tools !== undefined) {
      if (!Array.isArray(item.tools)) {
        errors.push(`${at}.tools must be an array`)
      } else {
        for (const tool of item.tools) {
          if (!isNonEmptyString(tool) || !TOOL_ID_PATTERN.test(tool)) {
            errors.push(`${at}.tools contains an invalid tool id: ${String(tool)}`)
          }
        }
      }
    }
    if (item.policy !== undefined) {
      if (!isRecord(item.policy)) {
        errors.push(`${at}.policy must be an object`)
      } else {
        const policy = item.policy
        if (
          policy.autonomy !== undefined &&
          (!isNonEmptyString(policy.autonomy) || !AGENT_AUTONOMY.has(policy.autonomy))
        ) {
          errors.push(`${at}.policy.autonomy is unknown`)
        }
        for (const key of ['maxSteps', 'maxTokensPerTurn', 'maxDurationMs', 'maxRunsPerDay']) {
          if (policy[key] !== undefined && !isPositiveInteger(policy[key])) {
            errors.push(`${at}.policy.${key} must be a positive integer`)
          }
        }
        if (
          policy.maxCostPerTurnUsd !== undefined &&
          !isNonNegativeFinite(policy.maxCostPerTurnUsd)
        ) {
          errors.push(`${at}.policy.maxCostPerTurnUsd must be a non-negative number`)
        }
      }
    }
    if (item.memory !== undefined) {
      if (!isRecord(item.memory)) {
        errors.push(`${at}.memory must be an object`)
      } else {
        const memory = item.memory
        if (!Array.isArray(memory.scopes) || memory.scopes.length === 0) {
          errors.push(`${at}.memory.scopes must be a non-empty array`)
        } else {
          const scopes = new Set<string>()
          for (const scope of memory.scopes) {
            if (!isNonEmptyString(scope) || !AGENT_MEMORY_SCOPES.has(scope)) {
              errors.push(`${at}.memory.scopes contains an unknown scope: ${String(scope)}`)
            } else if (scopes.has(scope)) {
              errors.push(`${at}.memory.scopes contains a duplicate scope: ${scope}`)
            } else {
              scopes.add(scope)
            }
          }
        }
        if (memory.retentionDays !== undefined && !isPositiveInteger(memory.retentionDays)) {
          errors.push(`${at}.memory.retentionDays must be a positive integer`)
        }
      }
    }
    if (item.triggers !== undefined) {
      if (!Array.isArray(item.triggers)) {
        errors.push(`${at}.triggers must be an array`)
      } else {
        for (const [triggerIndex, trigger] of item.triggers.entries()) {
          const triggerAt = `${at}.triggers[${triggerIndex}]`
          if (!isRecord(trigger)) {
            errors.push(`${triggerAt} must be an object`)
            continue
          }
          if (
            !isNonEmptyString(trigger.event) ||
            !(EVENT_TOPICS as readonly string[]).includes(trigger.event)
          ) {
            errors.push(`${triggerAt}.event is unknown`)
          }
          if (
            trigger.cooldownMinutes !== undefined &&
            !isNonNegativeFinite(trigger.cooldownMinutes)
          ) {
            errors.push(`${triggerAt}.cooldownMinutes must be a non-negative number`)
          }
          if (trigger.maxPerDay !== undefined && !isPositiveInteger(trigger.maxPerDay)) {
            errors.push(`${triggerAt}.maxPerDay must be a positive integer`)
          }
          hasTriggers = true
        }
      }
    }
  }
  return { count: agents.length, hasTriggers }
}

const TOOL_TEXT_LIMIT = 120
const TOOL_DESCRIPTION_LIMIT = 200
const MAX_TOOL_HINTS = 6

const declaredPermissions = (manifest: Partial<PluginManifest>): Set<string> => {
  const permissions = manifest.permissions
  const all = [
    ...(Array.isArray(permissions?.required) ? permissions.required : []),
    ...(Array.isArray(permissions?.optional) ? permissions.optional : []),
  ]
  return new Set(all.filter(isNonEmptyString))
}

const validateHints = (value: unknown, at: string, min: number, errors: string[]): void => {
  if (!Array.isArray(value)) {
    errors.push(`${at} must be an array`)
    return
  }
  if (value.length < min || value.length > MAX_TOOL_HINTS) {
    errors.push(`${at} must contain ${min}–${MAX_TOOL_HINTS} entries`)
  }
  for (const hint of value) {
    if (!isNonEmptyString(hint) || hint.length > TOOL_TEXT_LIMIT) {
      errors.push(
        `${at} entries must be non-empty strings of at most ${TOOL_TEXT_LIMIT} characters`,
      )
    }
  }
}

const validateTools = (
  tools: unknown[],
  manifest: Partial<PluginManifest>,
  errors: string[],
): number => {
  const seen = new Set<string>()
  const allowed = declaredPermissions(manifest)
  const claimsProvider = (slot: string, id: string): boolean => {
    if ((manifest.provides ?? []).some((item) => item?.slot === slot && item?.id === id)) {
      return true
    }
    if (slot !== 'action.ask' || !Array.isArray(manifest.contributes?.agents)) return false
    return (manifest.contributes.agents as Array<{ id?: unknown }>).some((item) => item?.id === id)
  }

  for (const [index, item] of tools.entries()) {
    const at = `contributes.tools[${index}]`
    if (!isRecord(item)) {
      errors.push(`${at} must be an object`)
      continue
    }
    if (!isNonEmptyString(item.id) || !TOOL_ID_PATTERN.test(item.id) || !item.id.includes('.')) {
      errors.push(`${at}.id must be a namespaced tool id, e.g. lookup.ecdict`)
    } else if (seen.has(item.id)) {
      errors.push(`${at}.id is duplicated`)
    } else {
      seen.add(item.id)
    }
    if (!isNonEmptyString(item.displayName) || item.displayName.length > 40) {
      errors.push(`${at}.displayName must be a non-empty string of at most 40 characters`)
    }
    if (!isNonEmptyString(item.description) || item.description.length > TOOL_DESCRIPTION_LIMIT) {
      errors.push(
        `${at}.description must be a non-empty string of at most ${TOOL_DESCRIPTION_LIMIT} characters`,
      )
    }
    if (
      item.module !== undefined &&
      !CAPABILITY_MODULES.includes(item.module as CapabilityModule)
    ) {
      errors.push(`${at}.module is unknown`)
    }
    if (item.scope !== undefined && !CAPABILITY_SCOPES.includes(item.scope as CapabilityScope)) {
      errors.push(`${at}.scope is unknown`)
    }
    if (item.cost !== undefined && !CAPABILITY_COSTS.includes(item.cost as CapabilityCost)) {
      errors.push(`${at}.cost is unknown`)
    }
    if (
      item.sideEffects !== undefined &&
      !['none', 'write', 'external'].includes(item.sideEffects as string)
    ) {
      errors.push(`${at}.sideEffects is unknown`)
    }
    if (
      item.exposure !== undefined &&
      !CAPABILITY_EXPOSURES.includes(item.exposure as CapabilityExposure)
    ) {
      errors.push(`${at}.exposure is unknown`)
    }
    if (item.dataScopes !== undefined) {
      if (!Array.isArray(item.dataScopes)) {
        errors.push(`${at}.dataScopes must be an array`)
      } else {
        const scopes = new Set<string>()
        for (const scope of item.dataScopes) {
          if (!isNonEmptyString(scope) || !isKnownPermission(scope)) {
            errors.push(`${at}.dataScopes contains an unknown permission: ${String(scope)}`)
          } else if (!allowed.has(scope)) {
            errors.push(`${at}.dataScopes must be declared in permissions: ${scope}`)
          } else if (scopes.has(scope)) {
            errors.push(`${at}.dataScopes contains a duplicate: ${scope}`)
          } else {
            scopes.add(scope)
          }
        }
      }
    }
    validateHints(item.whenToUse, `${at}.whenToUse`, 1, errors)
    if (item.whenNotToUse !== undefined) {
      validateHints(item.whenNotToUse, `${at}.whenNotToUse`, 0, errors)
    }
    if (item.inputSchema !== undefined) {
      if (!isRecord(item.inputSchema)) {
        errors.push(`${at}.inputSchema must be an object`)
      } else if (JSON.stringify(item.inputSchema).length > 8 * 1024) {
        errors.push(`${at}.inputSchema must be smaller than 8KB`)
      }
    }
    if (item.provider !== undefined) {
      if (!isRecord(item.provider)) {
        errors.push(`${at}.provider must be an object`)
      } else {
        const slot = item.provider.slot
        const id = item.provider.id
        if (!isNonEmptyString(slot) || !(slot in SLOTS)) {
          errors.push(`${at}.provider.slot is unknown`)
        } else if (!isNonEmptyString(id) || !ID_PATTERN.test(id)) {
          errors.push(`${at}.provider.id is invalid`)
        } else if (!claimsProvider(slot, id)) {
          errors.push(`${at}.provider must reference a declared provider: ${slot}:${id}`)
        }
      }
    }
  }
  return tools.length
}

const MAX_SKILL_TOOLS = 8

/**
 * 技能只声明「用哪些能力」，不携带可执行代码；
 * 因此必须引用同一清单里的 `contributes.tools`，避免出现指向不存在能力的空技能。
 */
const validateSkills = (
  skills: unknown[],
  manifest: Partial<PluginManifest>,
  errors: string[],
): void => {
  const declaredTools = new Set<string>()
  const tools = manifest.contributes?.tools
  if (Array.isArray(tools)) {
    for (const item of tools) {
      if (isRecord(item) && isNonEmptyString(item.id)) declaredTools.add(item.id)
    }
  }

  const seen = new Set<string>()
  for (const [index, item] of skills.entries()) {
    const at = `contributes.skills[${index}]`
    if (!isRecord(item)) {
      errors.push(`${at} must be an object`)
      continue
    }
    if (!isNonEmptyString(item.id) || !ID_PATTERN.test(item.id)) {
      errors.push(`${at}.id is invalid`)
    } else if (seen.has(item.id)) {
      errors.push(`${at}.id is duplicated`)
    } else {
      seen.add(item.id)
    }
    if (!isNonEmptyString(item.displayName) || item.displayName.length > 40) {
      errors.push(`${at}.displayName must be a non-empty string of at most 40 characters`)
    }
    if (!isNonEmptyString(item.description) || item.description.length > TOOL_DESCRIPTION_LIMIT) {
      errors.push(
        `${at}.description must be a non-empty string of at most ${TOOL_DESCRIPTION_LIMIT} characters`,
      )
    }
    if (
      item.module !== undefined &&
      !CAPABILITY_MODULES.includes(item.module as CapabilityModule)
    ) {
      errors.push(`${at}.module is unknown`)
    }
    if (
      item.exposure !== undefined &&
      !CAPABILITY_EXPOSURES.includes(item.exposure as CapabilityExposure)
    ) {
      errors.push(`${at}.exposure is unknown`)
    }
    validateHints(item.whenToUse, `${at}.whenToUse`, 1, errors)
    if (item.whenNotToUse !== undefined) {
      validateHints(item.whenNotToUse, `${at}.whenNotToUse`, 0, errors)
    }
    if (
      !Array.isArray(item.tools) ||
      item.tools.length < 1 ||
      item.tools.length > MAX_SKILL_TOOLS
    ) {
      errors.push(`${at}.tools must contain 1–${MAX_SKILL_TOOLS} entries`)
      continue
    }
    const referenced = new Set<string>()
    for (const tool of item.tools) {
      if (!isNonEmptyString(tool) || !TOOL_ID_PATTERN.test(tool)) {
        errors.push(`${at}.tools contains an invalid tool id: ${String(tool)}`)
      } else if (!declaredTools.has(tool)) {
        errors.push(`${at}.tools must reference contributes.tools: ${tool}`)
      } else if (referenced.has(tool)) {
        errors.push(`${at}.tools contains a duplicate: ${tool}`)
      } else {
        referenced.add(tool)
      }
    }
  }
}

/** 提供方可以来自 contributes.agents，不要求重复写 provides。 */
export const declaresProvider = (manifest: PluginManifest, slot: string, id: string): boolean => {
  if ((manifest.provides ?? []).some((item) => item.slot === slot && item.id === id)) {
    return true
  }
  if (slot !== 'action.ask' || !Array.isArray(manifest.contributes?.agents)) return false
  return (manifest.contributes.agents as Array<{ id?: unknown }>).some((item) => item?.id === id)
}

export const validateManifest = (
  input: unknown,
  hostVersion: string = HOST_VERSION,
  options: ValidateManifestOptions = {},
): ValidationResult => {
  if (!isRecord(input)) return { ok: false, errors: ['manifest must be an object'] }

  const errors = validatePluginManifestLocalization(input)
  const manifest = input as Partial<PluginManifest>

  if (!isNonEmptyString(manifest.id) || !ID_PATTERN.test(manifest.id)) {
    errors.push('id must match [a-z0-9]+([.-][a-z0-9]+)*')
  }
  if (!isNonEmptyString(manifest.name) || manifest.name.length > 80) {
    errors.push('name must be a non-empty string of at most 80 characters')
  }
  if (!isNonEmptyString(manifest.version) || !VERSION_PATTERN.test(manifest.version)) {
    errors.push('version must be semver, e.g. 1.2.0')
  }
  if (
    !Number.isInteger(manifest.apiVersion) ||
    !SUPPORTED_API_VERSIONS.has(manifest.apiVersion as number)
  ) {
    errors.push(`apiVersion must be one of ${[...SUPPORTED_API_VERSIONS].join(', ')}`)
  }
  const host = isFullVersion(hostVersion)
  if (!isRecord(manifest.engines) || !isNonEmptyString(manifest.engines.glossa)) {
    errors.push('engines.glossa must be a semver range string')
  } else if (!isValidRange(manifest.engines.glossa)) {
    errors.push('engines.glossa must be a semver range string')
  } else if (!host || !satisfiesRange(manifest.engines.glossa, hostVersion)) {
    errors.push(`engines.glossa does not satisfy host ${hostVersion}`)
  }
  if (!isNonEmptyString(manifest.license)) {
    errors.push('license must be an SPDX identifier')
  }

  if (
    manifest.execution !== undefined &&
    (!isNonEmptyString(manifest.execution) ||
      !EXECUTION_SURFACES.includes(manifest.execution as ExecutionSurface))
  ) {
    errors.push(`execution must be one of ${EXECUTION_SURFACES.join(', ')}`)
  }
  if (options.requireExecution && manifest.execution === undefined) {
    errors.push('execution is required for installed plugins')
  }
  const execution = manifest.execution ?? 'builtin'
  if (execution === 'data') {
    if (manifest.entry !== undefined) {
      errors.push('data plugin must not declare entry')
    }
    if (manifest.ui !== undefined) {
      errors.push('data plugin must not declare ui')
    }
    if (Array.isArray(manifest.provides) && manifest.provides.length > 0) {
      errors.push('data plugin must not declare executable provides')
    }
    if (Array.isArray(manifest.contributes?.ui) && manifest.contributes.ui.length > 0) {
      errors.push('data plugin must not declare contributes.ui')
    }
  } else if (!isNonEmptyString(manifest.entry) || !isSafeEntry(manifest.entry)) {
    errors.push('entry must be a relative path without ".."')
  }

  if (manifest.platforms !== undefined) {
    if (!Array.isArray(manifest.platforms) || manifest.platforms.length === 0) {
      errors.push('platforms must be a non-empty array')
    } else {
      const seen = new Set<string>()
      for (const platform of manifest.platforms) {
        if (!isNonEmptyString(platform) || !PLATFORMS.includes(platform as Platform)) {
          errors.push(`unknown platform: ${String(platform)}`)
          continue
        }
        if (seen.has(platform)) errors.push(`duplicate platform: ${platform}`)
        seen.add(platform)
      }
    }
  }

  if (manifest.ui !== undefined) {
    if (!isRecord(manifest.ui)) {
      errors.push('ui must be an object')
    } else {
      if (manifest.ui.entry !== undefined) {
        if (!isNonEmptyString(manifest.ui.entry) || !isSafeEntry(manifest.ui.entry)) {
          errors.push('ui.entry must be a relative path without ".."')
        }
      }
      if (manifest.ui.styles !== undefined) {
        if (!isNonEmptyString(manifest.ui.styles) || !isSafeEntry(manifest.ui.styles)) {
          errors.push('ui.styles must be a relative path without ".."')
        }
      }
      if (execution === 'iframe' && manifest.ui.entry === undefined) {
        errors.push('ui.entry is required when execution is iframe')
      }
    }
  } else if (execution === 'iframe') {
    errors.push('ui.entry is required when execution is iframe')
  }

  if (manifest.dependencies !== undefined) {
    if (!isRecord(manifest.dependencies)) {
      errors.push('dependencies must be an object')
    } else {
      const plugins = manifest.dependencies.plugins
      if (plugins !== undefined) {
        if (!isRecord(plugins)) {
          errors.push('dependencies.plugins must be an object')
        } else {
          for (const [pluginId, range] of Object.entries(plugins)) {
            if (!ID_PATTERN.test(pluginId)) {
              errors.push(`dependencies.plugins key is invalid: ${pluginId}`)
            }
            if (pluginId === manifest.id) {
              errors.push('plugin must not depend on itself')
            }
            if (!isNonEmptyString(range) || !isValidRange(range)) {
              errors.push(`dependencies.plugins.${pluginId} must be a semver range`)
            }
          }
        }
      }
      const capabilities = manifest.dependencies.capabilities
      if (capabilities !== undefined) {
        if (!Array.isArray(capabilities)) {
          errors.push('dependencies.capabilities must be an array')
        } else {
          for (const capability of capabilities) {
            if (!isNonEmptyString(capability)) {
              errors.push('dependencies.capabilities entries must be strings')
              continue
            }
            const match = /^([a-z][a-z.]*)@(\d+)$/.exec(capability)
            if (!match || !SLOT_IDS.has(match[1])) {
              errors.push(`unknown capability dependency: ${capability}`)
              continue
            }
            const definition = SLOTS[match[1] as SlotId]
            const contract = Number(match[2])
            if (
              contract !== definition.contractVersion &&
              contract !== definition.contractVersion - 1
            ) {
              errors.push(`capability contract is incompatible: ${capability}`)
            }
          }
        }
      }
    }
  }

  if (manifest.package !== undefined) {
    if (!isRecord(manifest.package) || !isNonEmptyString(manifest.package.name)) {
      errors.push('package.name must be a non-empty string')
    } else if (!NPM_NAME_PATTERN.test(manifest.package.name)) {
      errors.push('package.name must be a valid npm package name')
    }
  }

  if (
    manifest.type !== undefined &&
    (!isNonEmptyString(manifest.type) || !PLUGIN_TYPES.has(manifest.type))
  ) {
    errors.push(`type must be one of ${[...PLUGIN_TYPES].join(', ')}`)
  }

  if (manifest.catalog !== undefined) {
    if (!isRecord(manifest.catalog)) {
      errors.push('catalog must be an object')
    } else {
      if (manifest.catalog.categories !== undefined) {
        validateTokenList(
          manifest.catalog.categories,
          'catalog.categories',
          CATEGORY_PATTERN,
          CATEGORY_LIMIT,
          errors,
        )
      }
      if (manifest.catalog.languages !== undefined) {
        validateManifestLanguages(manifest.catalog.languages, errors)
      }
    }
  }

  const provides = manifest.provides
  const providerIds = new Set<string>()
  if (provides !== undefined && !Array.isArray(provides)) {
    errors.push('provides must be an array')
  } else if (Array.isArray(provides)) {
    for (const [index, provided] of provides.entries()) {
      const at = `provides[${index}]`
      if (!isRecord(provided)) {
        errors.push(`${at} must be an object`)
        continue
      }
      if (!isNonEmptyString(provided.slot) || !SLOT_IDS.has(provided.slot)) {
        errors.push(`${at}.slot is unknown`)
        continue
      }
      if (!isNonEmptyString(provided.id) || !ID_PATTERN.test(provided.id)) {
        errors.push(`${at}.id is invalid`)
      } else {
        providerIds.add(provided.id)
      }
      const definition = SLOTS[provided.slot as SlotId]
      if (provided.slot === 'document.ocr' && execution !== 'builtin') {
        errors.push(`${at}.slot document.ocr is reserved for builtin plugins`)
      }
      if (
        !Number.isInteger(provided.contract) ||
        (provided.contract !== definition.contractVersion &&
          provided.contract !== definition.contractVersion - 1)
      ) {
        errors.push(
          `${at}.contract must be ${definition.contractVersion} or ${definition.contractVersion - 1}`,
        )
      }
      if (provided.languages !== undefined) {
        validateTokenList(
          provided.languages,
          `${at}.languages`,
          LANGUAGE_PATTERN,
          LANGUAGE_LIMIT,
          errors,
        )
      }
      validateProviderParameters(provided.parameters, definition, at, errors)
      if (provided.slot === 'export.target') {
        const meta = provided.exportTarget
        if (!isRecord(meta)) {
          errors.push(`${at}.exportTarget is required for export.target`)
        } else {
          if (!isNonEmptyString(meta.extension) || !EXPORT_EXTENSION_PATTERN.test(meta.extension)) {
            errors.push(`${at}.exportTarget.extension must be 1-12 letters or digits`)
          }
          if (
            meta.label !== undefined &&
            (!isNonEmptyString(meta.label) || meta.label.length > EXPORT_LABEL_LIMIT)
          ) {
            errors.push(`${at}.exportTarget.label must be 1-${EXPORT_LABEL_LIMIT} chars`)
          }
          if (meta.binary !== undefined && typeof meta.binary !== 'boolean') {
            errors.push(`${at}.exportTarget.binary must be a boolean`)
          }
        }
      } else if (provided.exportTarget !== undefined) {
        errors.push(`${at}.exportTarget is only allowed for export.target`)
      }
    }
  }

  const contributes = manifest.contributes
  let hasContribution = false
  let agentCount = 0
  let agentHasTriggers = false
  const contributionIds = new Set<string>()
  if (contributes !== undefined) {
    if (!isRecord(contributes)) {
      errors.push('contributes must be an object')
    } else {
      for (const [kind, value] of Object.entries(contributes)) {
        if (!CONTRIBUTION_KINDS.has(kind)) {
          errors.push(`unknown contribution kind: ${kind}`)
          continue
        }
        if (!Array.isArray(value)) {
          errors.push(`contributes.${kind} must be an array`)
          continue
        }
        for (const item of value) {
          if (isRecord(item) && isNonEmptyString(item.id)) contributionIds.add(item.id)
        }
        if (kind === 'agents') {
          const result = validateAgents(value, errors)
          agentCount = result.count
          agentHasTriggers = result.hasTriggers
        }
        if (kind === 'tools') {
          validateTools(value, manifest, errors)
        }
        if (kind === 'skills') {
          validateSkills(value, manifest, errors)
        }
        if (kind === 'commands') {
          const seen = new Set<string>()
          for (const [index, item] of value.entries()) {
            const at = `contributes.${kind}[${index}]`
            if (!isRecord(item)) {
              errors.push(`${at} must be an object`)
              continue
            }
            if (!isNonEmptyString(item.id) || !ID_PATTERN.test(item.id)) {
              errors.push(`${at}.id is invalid`)
            } else if (seen.has(item.id)) {
              errors.push(`${at}.id is duplicated`)
            } else {
              seen.add(item.id)
            }
            if (!isNonEmptyString(item.title) || item.title.length > CONTRIBUTION_TEXT_LIMIT) {
              errors.push(`${at}.title must be 1-${CONTRIBUTION_TEXT_LIMIT} characters`)
            }
            if (!isNonEmptyString(item.action) || !COMMAND_ACTION_SET.has(item.action)) {
              errors.push(`${at}.action is not a declared command action`)
            }
            if (item.hint !== undefined) {
              if (!isNonEmptyString(item.hint) || item.hint.length > CONTRIBUTION_HINT_LIMIT) {
                errors.push(`${at}.hint must be 1-${CONTRIBUTION_HINT_LIMIT} characters`)
              }
            }
            if (item.keywords !== undefined) {
              if (
                !Array.isArray(item.keywords) ||
                item.keywords.length > CONTRIBUTION_KEYWORD_LIMIT
              ) {
                errors.push(
                  `${at}.keywords must be an array of up to ${CONTRIBUTION_KEYWORD_LIMIT}`,
                )
              } else {
                for (const keyword of item.keywords) {
                  if (!isNonEmptyString(keyword) || keyword.length > CONTRIBUTION_KEYWORD_LENGTH) {
                    errors.push(
                      `${at}.keywords entries must be 1-${CONTRIBUTION_KEYWORD_LENGTH} characters`,
                    )
                    break
                  }
                }
              }
            }
          }
        }
        if (kind === 'themes') {
          for (const [index, item] of value.entries()) {
            const at = `contributes.themes[${index}]`
            if (!isRecord(item)) {
              errors.push(`${at} must be an object`)
              continue
            }
            if (!isNonEmptyString(item.id) || !ID_PATTERN.test(item.id)) {
              errors.push(`${at}.id is invalid`)
            }
            if (!isNonEmptyString(item.name) || item.name.length > 40) {
              errors.push(`${at}.name must be 1-40 characters`)
            }
            if (item.dark !== undefined && typeof item.dark !== 'boolean') {
              errors.push(`${at}.dark must be a boolean`)
            }
            if (!isRecord(item.palette)) {
              errors.push(`${at}.palette must be an object`)
              continue
            }
            for (const token of THEME_REQUIRED_TOKENS) {
              if (!isThemeColor(item.palette[token])) {
                errors.push(`${at}.palette.${token} must be a literal color`)
              }
            }
            for (const [token, color] of Object.entries(item.palette)) {
              if (!THEME_TOKENS.has(token)) continue
              if ((THEME_REQUIRED_TOKENS as readonly string[]).includes(token)) continue
              if (!isThemeColor(color)) {
                errors.push(`${at}.palette.${token} must be a literal color`)
              }
            }
          }
        }
        if (kind === 'ui') {
          for (const [index, item] of value.entries()) {
            const at = `contributes.ui[${index}]`
            if (!isRecord(item)) {
              errors.push(`${at} must be an object`)
              continue
            }
            if (!isNonEmptyString(item.slot) || !UI_SLOT_IDS.has(item.slot)) {
              errors.push(`${at}.slot is unknown`)
            }
            if (!isNonEmptyString(item.id) || !ID_PATTERN.test(item.id)) {
              errors.push(`${at}.id is invalid`)
            }
            if (
              item.order !== undefined &&
              (typeof item.order !== 'number' || !Number.isFinite(item.order))
            ) {
              errors.push(`${at}.order must be a number`)
            }
            if (item.title !== undefined && !isNonEmptyString(item.title)) {
              errors.push(`${at}.title must be a non-empty string`)
            }
            if (item.mount !== undefined && item.mount !== 'host' && item.mount !== 'frame') {
              errors.push(`${at}.mount must be host or frame`)
            } else if (isNonEmptyString(item.slot) && UI_SLOT_IDS.has(item.slot)) {
              const mounts = UI_SLOTS[item.slot as UiSlotId].mounts
              const mount: UiMount = item.mount === 'frame' ? 'frame' : 'host'
              if (!mounts.includes(mount)) {
                errors.push(`${at}.mount=${mount} is not supported by slot ${item.slot}`)
              }
            }
            if (item.entry !== undefined) {
              if (!isNonEmptyString(item.entry) || !isSafeEntry(item.entry)) {
                errors.push(`${at}.entry must be a relative path without ".."`)
              }
              if (item.mount !== 'frame') {
                errors.push(`${at}.entry requires mount=frame`)
              }
            }
            if (item.mount === 'frame' && item.entry === undefined) {
              errors.push(`${at}.entry is required when mount=frame`)
            }
          }
        }
        if (value.length > 0) hasContribution = true
      }
    }
  }

  if (manifest.type === 'agent' && agentCount === 0) {
    errors.push('type=agent requires at least one contributes.agents entry')
  }
  if (manifest.type !== 'agent' && agentCount > 0) {
    errors.push('contributes.agents is only allowed when type=agent')
  }

  const modules = manifest.contributes?.modules
  const moduleCount = Array.isArray(modules) ? modules.length : 0
  if (manifest.type === 'business-module' && moduleCount === 0) {
    errors.push('type=business-module requires at least one contributes.modules entry')
  }
  if (manifest.type !== 'business-module' && moduleCount > 0) {
    errors.push('contributes.modules is only allowed when type=business-module')
  }

  const hasResources = Array.isArray(manifest.resources) && manifest.resources.length > 0
  if (providerIds.size === 0 && !hasContribution && !hasResources) {
    errors.push('manifest must declare at least one provider, contribution or resource')
  }

  const resources = manifest.resources
  if (resources !== undefined) {
    if (!Array.isArray(resources)) {
      errors.push('resources must be an array')
    } else {
      const seen = new Set<string>()
      for (const [index, resource] of resources.entries()) {
        const at = `resources[${index}]`
        if (!isRecord(resource)) {
          errors.push(`${at} must be an object`)
          continue
        }
        if (!isNonEmptyString(resource.id) || !ID_PATTERN.test(resource.id)) {
          errors.push(`${at}.id is invalid`)
        } else if (seen.has(resource.id)) {
          errors.push(`${at}.id is duplicated`)
        } else {
          seen.add(resource.id)
        }
        if (!isNonEmptyString(resource.kind) || !RESOURCE_KINDS.has(resource.kind)) {
          errors.push(`${at}.kind must be one of ${[...RESOURCE_KINDS].join(', ')}`)
        } else if (resource.kind === 'provider' && !providerIds.has(resource.id)) {
          errors.push(`${at} must reference a provider declared in provides`)
        } else if (
          (resource.kind === 'contribution' || resource.kind === 'agent') &&
          !contributionIds.has(resource.id)
        ) {
          errors.push(`${at} must reference an item declared in contributes`)
        }
        if (resource.defaultEnabled !== undefined && typeof resource.defaultEnabled !== 'boolean') {
          errors.push(`${at}.defaultEnabled must be a boolean`)
        }
      }
    }
  }

  const permissions = manifest.permissions
  if (!isRecord(permissions) || !Array.isArray(permissions.required)) {
    errors.push('permissions.required must be an array')
  } else {
    const required = permissions.required
    const optional = permissions.optional
    const seen = new Set<string>()

    for (const permission of required) {
      if (!isNonEmptyString(permission) || !isKnownPermission(permission)) {
        errors.push(`unknown permission: ${String(permission)}`)
        continue
      }
      if (seen.has(permission)) errors.push(`duplicate permission: ${permission}`)
      seen.add(permission)
    }

    if (optional !== undefined) {
      if (!Array.isArray(optional)) {
        errors.push('permissions.optional must be an array')
      } else {
        for (const permission of optional) {
          if (!isNonEmptyString(permission) || !isKnownPermission(permission)) {
            errors.push(`unknown permission: ${String(permission)}`)
            continue
          }
          if (seen.has(permission)) {
            errors.push(`permission declared twice: ${permission}`)
          }
          seen.add(permission)
        }
      }
    }
  }

  const requiredPermissions = Array.isArray(manifest.permissions?.required)
    ? manifest.permissions.required.filter(isNonEmptyString)
    : []

  const storage = manifest.storage
  let usesSqlite = false
  if (storage !== undefined) {
    if (!isRecord(storage)) {
      errors.push('storage must be an object')
    } else if (storage.sqlite !== undefined) {
      if (!isRecord(storage.sqlite)) {
        errors.push('storage.sqlite must be an object')
      } else {
        usesSqlite = true
        const sqlite = storage.sqlite as Record<string, unknown>
        if (
          sqlite.schemaVersion !== undefined &&
          (typeof sqlite.schemaVersion !== 'number' ||
            !Number.isInteger(sqlite.schemaVersion) ||
            sqlite.schemaVersion < 1 ||
            sqlite.schemaVersion > 1_000_000)
        ) {
          errors.push('storage.sqlite.schemaVersion must be an integer between 1 and 1000000')
        }
        if (
          sqlite.quotaMb !== undefined &&
          (typeof sqlite.quotaMb !== 'number' ||
            !Number.isInteger(sqlite.quotaMb) ||
            sqlite.quotaMb < 1 ||
            sqlite.quotaMb > 512)
        ) {
          errors.push('storage.sqlite.quotaMb must be an integer between 1 and 512')
        }
        if (sqlite.backup !== undefined && typeof sqlite.backup !== 'boolean') {
          errors.push('storage.sqlite.backup must be a boolean')
        }
      }
    }
  }
  if (usesSqlite && !requiredPermissions.includes('storage:sql')) {
    errors.push('storage.sqlite requires the storage:sql permission')
  }

  const datasetIds = new Set<string>()
  if (manifest.datasets !== undefined) {
    if (!Array.isArray(manifest.datasets)) {
      errors.push('datasets must be an array')
    } else {
      for (const [index, dataset] of manifest.datasets.entries()) {
        const at = `datasets[${index}]`
        if (!isRecord(dataset)) {
          errors.push(`${at} must be an object`)
          continue
        }
        if (!isNonEmptyString(dataset.id) || !ID_PATTERN.test(dataset.id)) {
          errors.push(`${at}.id is invalid`)
        } else if (datasetIds.has(dataset.id)) {
          errors.push(`${at}.id is duplicated`)
        } else {
          datasetIds.add(dataset.id)
        }
        if (
          typeof dataset.schemaVersion !== 'number' ||
          !Number.isInteger(dataset.schemaVersion) ||
          dataset.schemaVersion < 1 ||
          dataset.schemaVersion > 1_000_000
        ) {
          errors.push(`${at}.schemaVersion must be an integer between 1 and 1000000`)
        }
        if (
          !isNonEmptyString(dataset.scope) ||
          !['book', 'library', 'global'].includes(dataset.scope)
        ) {
          errors.push(`${at}.scope must be one of book, library, global`)
        }
        if (
          dataset.retention !== undefined &&
          !['keep', 'plugin'].includes(dataset.retention as string)
        ) {
          errors.push(`${at}.retention must be one of keep, plugin`)
        }
        if (dataset.exportable !== undefined && typeof dataset.exportable !== 'boolean') {
          errors.push(`${at}.exportable must be a boolean`)
        }
      }
    }
  }
  if (datasetIds.size > 0 && !requiredPermissions.includes('data:write:learning')) {
    errors.push('datasets require the data:write:learning permission')
  }

  if (Array.isArray(modules)) {
    for (const [index, module] of modules.entries()) {
      const at = `contributes.modules[${index}]`
      if (!isRecord(module)) {
        errors.push(`${at} must be an object`)
        continue
      }
      if (!isNonEmptyString(module.id) || !ID_PATTERN.test(module.id)) {
        errors.push(`${at}.id is invalid`)
      }
      if (!isNonEmptyString(module.title) || module.title.length > 80) {
        errors.push(`${at}.title must be a non-empty string of at most 80 characters`)
      }
      if (
        module.uiSlot !== undefined &&
        (!isNonEmptyString(module.uiSlot) || !UI_SLOT_IDS.has(module.uiSlot))
      ) {
        errors.push(`${at}.uiSlot is unknown`)
      }
      if (module.entry !== undefined) {
        if (!isNonEmptyString(module.entry) || !isSafeEntry(module.entry)) {
          errors.push(`${at}.entry must be a relative path without ".."`)
        }
      }
      if (module.datasets !== undefined) {
        if (!Array.isArray(module.datasets)) {
          errors.push(`${at}.datasets must be an array`)
        } else {
          for (const datasetId of module.datasets) {
            if (!isNonEmptyString(datasetId) || !datasetIds.has(datasetId)) {
              errors.push(`${at}.datasets references an undeclared dataset: ${String(datasetId)}`)
            }
          }
        }
      }
    }
  }

  if (agentCount > 0 && !requiredPermissions.includes('agent:run')) {
    errors.push('agent plugins must require agent:run')
  }
  if (agentHasTriggers) {
    if (!requiredPermissions.includes('agent:background')) {
      errors.push('agent triggers must require agent:background')
    }
    if (!requiredPermissions.some((permission) => permission.startsWith('events:subscribe'))) {
      errors.push('agent triggers must require an events:subscribe permission')
    }
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, manifest: input as unknown as PluginManifest }
}

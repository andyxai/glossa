import {
  detectTextDirection,
  directionForLanguageTag,
  registerBuiltin,
  registry,
  type PluginManifest,
} from '@glossa/core'

export { detectTextDirection, directionForLanguageTag }

export type TextFlowWritingMode = 'horizontal-tb' | 'vertical-rl' | 'vertical-lr'
export type TextFlowDirection = 'auto' | 'ltr' | 'rtl'
export type TextFlowProgression = 'auto' | 'ltr' | 'rtl'

/** 一套可选的文字排版预设；由内核生成 CSS，不接受插件自带任意样式。 */
export interface TextFlowPreset {
  readonly id: string
  readonly label: string
  readonly writingMode: TextFlowWritingMode
  readonly direction: TextFlowDirection
  readonly progression: TextFlowProgression
}

export interface TextFlowPlan {
  readonly writingMode: TextFlowWritingMode
  readonly direction: 'ltr' | 'rtl'
  readonly progression: 'ltr' | 'rtl'
  readonly vertical: boolean
}

export const TEXT_FLOW_SLOT = 'reader.textFlow' as const
export const DEFAULT_TEXT_FLOW_ID = 'flow.auto'

export const TEXT_FLOW_PRESETS: readonly [TextFlowPreset, ...TextFlowPreset[]] = [
  {
    id: DEFAULT_TEXT_FLOW_ID,
    label: '跟随原书',
    writingMode: 'horizontal-tb',
    direction: 'auto',
    progression: 'auto',
  },
  {
    id: 'flow.horizontal-ltr',
    label: '横排（左起）',
    writingMode: 'horizontal-tb',
    direction: 'ltr',
    progression: 'ltr',
  },
  {
    id: 'flow.horizontal-rtl',
    label: '横排（右起）',
    writingMode: 'horizontal-tb',
    direction: 'rtl',
    progression: 'rtl',
  },
  {
    id: 'flow.vertical-rl',
    label: '竖排（右起）',
    writingMode: 'vertical-rl',
    direction: 'auto',
    progression: 'rtl',
  },
]

export const DEFAULT_TEXT_FLOW_PRESET = TEXT_FLOW_PRESETS[0]

const isVertical = (preset: TextFlowPreset): boolean =>
  preset.writingMode === 'vertical-rl' || preset.writingMode === 'vertical-lr'

/**
 * 把预设解析成实际排版轴。auto 方向跟随书的 page-progression-direction；
 * 竖排已经隐含右起行进，不能再叠加 bidi 的 rtl。
 */
export const resolveTextFlow = (
  preset: TextFlowPreset,
  bookDirection?: 'ltr' | 'rtl' | null,
): TextFlowPlan => {
  const fallback = bookDirection === 'rtl' ? 'rtl' : 'ltr'
  const vertical = isVertical(preset)
  const direction = preset.direction === 'auto' ? fallback : preset.direction
  const progression = preset.progression === 'auto' ? direction : preset.progression
  return { writingMode: preset.writingMode, direction, progression, vertical }
}

/**
 * 写入书内文档的声明。auto 预设完全不覆盖，让原书自己的 writing-mode /
 * direction 生效；显式横排要覆盖原书竖排，显式竖排只写书写模式。
 */
export const textFlowDeclarations = (preset: TextFlowPreset): string => {
  const vertical = isVertical(preset)
  if (preset.direction === 'auto' && !vertical) return ''
  const lines: string[] = []
  if (vertical) {
    lines.push(`  writing-mode: ${preset.writingMode} !important;\n`)
    // mixed 让拉丁字母按列内旋转、标点使用竖排字形；默认值也要写死，
    // 避免原书把 text-orientation 设成 upright 后整段西文竖立。
    lines.push('  text-orientation: mixed !important;\n')
  } else {
    lines.push('  writing-mode: horizontal-tb !important;\n')
    lines.push(`  direction: ${preset.direction} !important;\n`)
  }
  return lines.join('')
}

/** 面板顺序固定为内置声明顺序，不随槽位选择顺序跳动。 */
const PRESET_ORDER = new Map(TEXT_FLOW_PRESETS.map((preset, index) => [preset.id, index] as const))

export const listTextFlowPresets = (): TextFlowPreset[] =>
  registry
    .listEnabled<TextFlowPreset>(TEXT_FLOW_SLOT)
    .map((entry) => entry.value)
    .sort(
      (left, right) =>
        (PRESET_ORDER.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
        (PRESET_ORDER.get(right.id) ?? Number.MAX_SAFE_INTEGER),
    )

export const resolveTextFlowPreset = (): TextFlowPreset | undefined =>
  registry.resolve<TextFlowPreset>(TEXT_FLOW_SLOT)

const manifest: PluginManifest = {
  id: 'builtin.text-flow',
  name: '书写方向',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/text-flow.js',
  provides: TEXT_FLOW_PRESETS.map((preset) => ({
    slot: TEXT_FLOW_SLOT,
    id: preset.id,
    contract: 1,
  })),
  resources: TEXT_FLOW_PRESETS.map((preset) => ({
    id: preset.id,
    kind: 'provider',
    defaultEnabled: true,
  })),
  permissions: { required: ['data:read:content'] },
}

registerBuiltin(
  manifest,
  TEXT_FLOW_PRESETS.map((preset, index) => ({
    slot: TEXT_FLOW_SLOT,
    id: preset.id,
    contract: 1,
    order: index * 10,
    value: preset,
  })),
)

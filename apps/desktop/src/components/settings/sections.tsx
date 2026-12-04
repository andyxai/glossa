import { type SettingsSection } from './contracts.tsx'
import { LearningSection } from './learning.tsx'
import { SemanticSection } from './semantic.tsx'
import { LanguageTranslationSection } from './language-translation.tsx'
import { ReadingToolsSection } from './reading-tools.tsx'
import { AppearanceSection } from './appearance.tsx'
import { DataSyncSection } from './data-sync.tsx'
import { AboutSection } from './about.tsx'
import { AiSection } from './ai.tsx'
import { CapabilitiesSection } from './capabilities.tsx'
import { ObservabilitySection } from '../ObservabilitySection'
import { type PluginManifest, uiRegistry, registerBuiltinUi } from '@glossa/core'
import { frameUiTitle, type FrameUiContribution } from '../../lib/plugin-surfaces'
import { translate } from '../../lib/i18n'
import { platformCapabilities } from '../../lib/capabilities'
import { isMobileShell } from '../../lib/api'

// 分区顺序即导航顺序（设计标准 §3.3）：用户项在前，开发者向分区带 group: 'advanced'，
// 由设置页收进默认折叠的「高级」组；插件注入分区带 group: 'plugin'，跟随「插件」之后。

// 待补录词条：lib/i18n 由另一会话在途修改，本工作包不动 catalog。
// 以下新分区标题/说明先以常量承载，translate() 对缺失词条回退中文源；
// catalog 补录 en 翻译后应回改为内联字面量，让 i18n 守卫测试重新覆盖它们。
const TITLE_LANGUAGE_TRANSLATION = '语言与翻译'
const DESC_LANGUAGE_TRANSLATION =
  '界面与 AI 生成语言；划词与整章翻译的目标语言、术语表与本机译文缓存。'
const TITLE_AI_MODELS = 'AI 与模型'
const TITLE_PLUGINS = '插件'
const DESC_APPEARANCE = '启动与界面外观偏好。'
const TITLE_DATA_SYNC = '数据与同步'
const DESC_DATA_SYNC = '本机数据的备份与恢复。'
const TITLE_ABOUT = '关于'
const DESC_ABOUT = '许可与隐私说明。'

const readingToolsSection: SettingsSection = {
  id: 'settings.reading-tools',
  title: '阅读',
  render: ReadingToolsSection,
}

const learningSection: SettingsSection = {
  id: 'settings.learning',
  title: '学习',
  description: '读完一章的检验提示；关闭后复习页仍保留入口。',
  render: LearningSection,
}

const languageSection: SettingsSection = {
  id: 'settings.language',
  title: TITLE_LANGUAGE_TRANSLATION,
  description: DESC_LANGUAGE_TRANSLATION,
  render: LanguageTranslationSection,
}

const aiSection: SettingsSection = {
  id: 'settings.ai',
  title: TITLE_AI_MODELS,
  description: '服务商、API Key 与每日调用上限决定助手和知识库编译能否发起请求。',
  render: AiSection,
}

const capabilitiesSection: SettingsSection = {
  id: 'settings.capabilities',
  title: TITLE_PLUGINS,
  description: '阅读格式、查词、导出与界面入口都按资源独立启停。',
  render: CapabilitiesSection,
}

const appearanceSection: SettingsSection = {
  id: 'settings.appearance',
  title: '外观',
  description: DESC_APPEARANCE,
  render: AppearanceSection,
}

const dataSyncSection: SettingsSection = {
  id: 'settings.data-sync',
  title: TITLE_DATA_SYNC,
  description: DESC_DATA_SYNC,
  render: DataSyncSection,
}

const aboutSection: SettingsSection = {
  id: 'settings.about',
  title: TITLE_ABOUT,
  description: DESC_ABOUT,
  render: AboutSection,
}

const semanticSection: SettingsSection = {
  id: 'settings.semantic',
  title: '语义检索',
  description: '可选的本地向量检索；默认关闭，需主动同意后下载模型。',
  group: 'advanced',
  render: SemanticSection,
}

const observabilitySection: SettingsSection = {
  id: 'settings.observability',
  title: '观测与评测',
  description: '查看运行 trace，并对本书检索跑评测（precision@k / recall@k / MRR）。',
  group: 'advanced',
  render: ObservabilitySection,
}

const builtinSections: Array<{ section: SettingsSection; order: number }> = [
  { section: readingToolsSection, order: 0 },
  { section: learningSection, order: 1 },
  { section: languageSection, order: 2 },
  { section: aiSection, order: 3 },
  { section: capabilitiesSection, order: 4 },
  { section: appearanceSection, order: 5 },
  { section: dataSyncSection, order: 6 },
  { section: aboutSection, order: 7 },
  { section: semanticSection, order: 8 },
  { section: observabilitySection, order: 9 },
]

const settingsManifest: PluginManifest = {
  id: 'builtin.settings',
  name: '设置',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/settings.js',
  provides: [],
  contributes: {
    ui: builtinSections.map(({ section }) => ({ slot: 'settings.sections', id: section.id })),
  },
  resources: builtinSections.map(({ section }) => ({
    id: section.id,
    kind: 'contribution' as const,
  })),
  permissions: { required: ['ui:settings'] },
}

for (const { section, order } of builtinSections) {
  if (!uiRegistry.has('settings.sections', section.id)) {
    registerBuiltinUi(settingsManifest, [
      { slot: 'settings.sections', id: section.id, order, value: section },
    ])
  }
}

// 运行时门控只在开发构建出现：验证 LangGraph、SQLite 检查点与中断恢复。
// 动态 import 必须写在静态为假的 DEV 分支里，Rollup 才会连同 chunk 一起裁掉；
// 顶层 await 保证注册在任何设置页渲染之前完成。
if (import.meta.env.DEV) {
  const { registerRuntimeGateSection } = await import('./runtime-gate-section')
  registerRuntimeGateSection()
}

const isFrameContribution = (value: unknown): value is FrameUiContribution =>
  typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === 'frame'

type FrameSettingsSection = Omit<SettingsSection, 'render'> & { frame: FrameUiContribution }
export type SettingsPageSection = SettingsSection | FrameSettingsSection

const frameSection = (id: string, frame: FrameUiContribution): FrameSettingsSection => ({
  id: `plugin-frame.${frame.pluginId}.${id}`,
  title: frameUiTitle(frame),
  description: translate('由 {plugin} 提供，运行在隔离沙箱中。', { plugin: frame.pluginId }),
  // 注入分区跟随宿主分类：导航上排在「插件」分区之后（见 SettingsPage）。
  group: 'plugin',
  frame,
})

const localizeSection = (section: SettingsSection): SettingsSection => {
  // 移动端没有知识编译，AI 分区说明不再提它。
  const description =
    section.id === 'settings.ai' && !platformCapabilities().knowledgeCompile
      ? '服务商、API Key 与每日调用上限决定助手能否发起请求。'
      : section.description
  return {
    ...section,
    title: translate(section.title),
    description: description ? translate(description) : undefined,
  }
}

// 移动壳隐藏未适配的设置分区。
const MOBILE_HIDDEN_SECTIONS = new Set([
  'settings.display',
  'settings.learning',
  'settings.semantic',
  'settings.observability',
])

export const settingsSections = (): SettingsPageSection[] =>
  uiRegistry
    .listEnabledOrdered<SettingsSection | FrameUiContribution>('settings.sections')
    .filter((entry) => {
      if (!isMobileShell()) return true
      if (MOBILE_HIDDEN_SECTIONS.has(entry.id)) return false
      // 移动壳不创建 iframe 贡献，沙箱分区整节不出现。
      return !isFrameContribution(entry.value)
    })
    .map((entry) =>
      isFrameContribution(entry.value)
        ? frameSection(entry.id, entry.value)
        : localizeSection(entry.value),
    )

export type { SettingsSection } from './contracts.tsx'
export type { SettingsScope } from './contracts.tsx'
export { SettingsScopeContext } from './contracts.tsx'

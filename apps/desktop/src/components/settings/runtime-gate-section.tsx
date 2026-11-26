/**
 * 运行时门控的设置页注册（仅开发构建）。
 *
 * 单独成模块的原因：它静态带着 LangGraph 与检查点代码。
 * `sections.tsx` 只在 `import.meta.env.DEV` 分支里动态引入本文件，
 * 正式构建时该分支被静态求值为 false，整块连同 chunk 一起被裁掉。
 */
import { registerBuiltinUi, uiRegistry, type PluginManifest } from '@glossa/core'
import { RuntimeGatePanel } from '../RuntimeGatePanel'
import type { SettingsSection } from './sections'

const section: SettingsSection = {
  id: 'settings.runtime-gate',
  title: '运行时门控',
  description: '开发构建专用：LangGraph 图、SQLite 检查点与写工具审批恢复。',
  group: 'advanced',
  render: RuntimeGatePanel,
}

const manifest: PluginManifest = {
  id: 'builtin.runtime-gate',
  name: '运行时门控',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/runtime-gate.js',
  provides: [],
  contributes: {
    ui: [{ slot: 'settings.sections', id: section.id }],
  },
  resources: [{ id: section.id, kind: 'contribution' }],
  permissions: { required: ['ui:settings'] },
}

export const registerRuntimeGateSection = (): void => {
  if (uiRegistry.has('settings.sections', section.id)) return
  registerBuiltinUi(manifest, [
    { slot: 'settings.sections', id: section.id, order: 99, value: section },
  ])
}

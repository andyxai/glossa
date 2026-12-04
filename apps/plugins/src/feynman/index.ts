import type { PluginManifest } from '@glossa/plugin-api'

export const BUILTIN_FEYNMAN_PLUGIN_ID = 'builtin.feynman'
export const BUILTIN_FEYNMAN_MODULE_ID = 'module.feynman'
export const FEYNMAN_REPORTS_DATASET_ID = 'feynman.reports'

/**
 * 费曼学习作为业务模块插件声明：整功能入口 + 用户数据集。
 * 宿主绑定工作台渲染器；评分报告写入 learning_records 托管。
 */
export const feynmanModuleManifest: PluginManifest = {
  id: BUILTIN_FEYNMAN_PLUGIN_ID,
  name: '费曼学习',
  type: 'business-module',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/feynman.js',
  datasets: [
    {
      id: FEYNMAN_REPORTS_DATASET_ID,
      schemaVersion: 1,
      scope: 'book',
      retention: 'keep',
      exportable: true,
    },
  ],
  contributes: {
    modules: [
      {
        id: BUILTIN_FEYNMAN_MODULE_ID,
        title: '费曼学习',
        uiSlot: 'learning.workbench',
        datasets: [FEYNMAN_REPORTS_DATASET_ID],
      },
    ],
  },
  resources: [{ id: BUILTIN_FEYNMAN_MODULE_ID, kind: 'contribution' }],
  permissions: { required: ['data:read:learning', 'data:write:learning'] },
}

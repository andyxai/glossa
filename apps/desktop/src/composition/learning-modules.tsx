import { registerBuiltinModules, uiRegistry } from '@glossa/core'
import {
  BUILTIN_FEYNMAN_MODULE_ID,
  BUILTIN_FEYNMAN_PLUGIN_ID,
  feynmanModuleManifest,
} from '@glossa/plugins-system'
import { FeynmanWorkbench } from '../components/feynman/LearningWorkbench'
import { registerPluginDatasets } from '../lib/learning-records'

/** 内置费曼业务模块：声明在 apps/plugins，渲染器由宿主绑定到 learning.workbench。 */
if (!uiRegistry.has('learning.workbench', BUILTIN_FEYNMAN_MODULE_ID)) {
  registerBuiltinModules(feynmanModuleManifest, [
    {
      id: BUILTIN_FEYNMAN_MODULE_ID,
      order: 10,
      value: {
        kind: 'host',
        moduleId: BUILTIN_FEYNMAN_MODULE_ID,
        title: '费曼讲述',
        render: FeynmanWorkbench,
      },
    },
  ])
  void registerPluginDatasets(
    BUILTIN_FEYNMAN_PLUGIN_ID,
    feynmanModuleManifest.datasets ?? [],
  ).catch(() => undefined)
}

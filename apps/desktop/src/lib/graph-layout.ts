import { registry } from '@glossa/core'
import type {
  GraphLayoutPlan,
  GraphLayoutProvider,
  LearningGraph,
  LayoutStep,
} from '@glossa/learning'
import { translate } from './i18n'

const currentLayout = (): GraphLayoutProvider => {
  const provider = registry.resolve<GraphLayoutProvider>('graph.layout')
  if (!provider) throw new Error(translate('图谱布局插件未启用'))
  return provider
}

export const graphLayoutPlan = (graph: LearningGraph): GraphLayoutPlan =>
  currentLayout().plan(graph)

export const graphLayoutStep = (): LayoutStep => currentLayout().step2d

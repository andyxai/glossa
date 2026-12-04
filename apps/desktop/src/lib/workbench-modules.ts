import type { FrameUiContribution } from './plugin-surfaces'

/** 宿主直接绑定的模块渲染器；第三方模块只能经 manifest 的 frame 入口物化。 */
export interface HostWorkbenchModule {
  kind: 'host'
  moduleId: string
  title?: string
  render: unknown
}

export interface WorkbenchRegistryEntry {
  id: string
  value: unknown
}

export type WorkbenchDescriptor =
  | { id: string; title: string; kind: 'host'; module: HostWorkbenchModule }
  | { id: string; title: string; kind: 'frame'; frame: FrameUiContribution }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

export const isHostWorkbench = (value: unknown): value is HostWorkbenchModule =>
  isRecord(value) &&
  value.kind === 'host' &&
  typeof value.moduleId === 'string' &&
  typeof value.render === 'function'

const isFrameWorkbench = (value: unknown): value is FrameUiContribution =>
  isRecord(value) &&
  value.kind === 'frame' &&
  typeof value.pluginId === 'string' &&
  typeof value.version === 'string' &&
  typeof value.entry === 'string' &&
  typeof value.title === 'string' &&
  isRecord(value.manifest)

/** 槽位里可能混入其他形状；只有可挂载的模块进入选择器。 */
export const describeWorkbench = (
  entries: ReadonlyArray<WorkbenchRegistryEntry>,
): WorkbenchDescriptor[] => {
  const modules: WorkbenchDescriptor[] = []
  for (const entry of entries) {
    if (isFrameWorkbench(entry.value)) {
      modules.push({
        id: entry.id,
        title: entry.value.title,
        kind: 'frame',
        frame: entry.value,
      })
    } else if (isHostWorkbench(entry.value)) {
      modules.push({
        id: entry.id,
        title: entry.value.title?.trim() || entry.id,
        kind: 'host',
        module: entry.value,
      })
    }
  }
  return modules
}

/** 当前选择仍存在就保留（运行中新注册不把用户踢走），否则优先内置模块。 */
export const selectWorkbenchModule = (
  modules: ReadonlyArray<WorkbenchDescriptor>,
  preferredId: string,
  currentId: string | null,
): string | null => {
  if (currentId && modules.some((module) => module.id === currentId)) return currentId
  if (modules.some((module) => module.id === preferredId)) return preferredId
  return modules[0]?.id ?? null
}

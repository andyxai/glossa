import {
  declaresProvider,
  executionOf,
  satisfiesRange,
  supportsPlatform,
  type ContributionKind,
  type ExecutionSurface,
  type ManifestModule,
  type ManifestProvide,
  type ManifestUiContribution,
  type Platform,
  type PluginManifest,
  type SlotId,
  type ToolDefinition,
  type UiSlotId,
} from '@glossa/plugin-api'
import {
  registry,
  uiRegistry,
  type Disposable,
  type ProviderEntry,
  type UiContribution,
} from './index.ts'
import { registerLanguages } from './language.ts'

export type PluginOrigin = 'builtin' | 'user'
export type TrustTier = 'builtin' | 'verified' | 'tofu' | 'dev'

export interface LockedSource {
  type: 'git' | 'registry' | 'zip' | 'local'
  url?: string
  ref?: string
  path?: string
}

export interface PluginLockEntry {
  activeVersion: string
  previousVersion?: string
  packageName?: string
  source?: LockedSource
  commit?: string
  integrity?: string
  manifestSha256?: string
  publisher?: { keyId: string; name?: string }
  dependencies?: {
    plugins?: Record<string, string>
    capabilities?: string[]
  }
  installedAt?: string
}

export interface PluginLockfile {
  version: 1
  plugins: Record<string, PluginLockEntry>
}

export interface DiscoveredPlugin {
  id: string
  version: string
  /** 包根目录；iframe/worker 入口与资源都相对此目录解析。 */
  root: string
  manifest: PluginManifest
  origin: PluginOrigin
  trustTier: TrustTier
}

export interface PluginPlanOptions {
  platform: Platform
  /** Android 默认关闭第三方可执行插件，显式开关才放行。 */
  allowExecutableOnAndroid?: boolean
  /** 宿主编译进内核、无需插件 manifest 提供的能力。 */
  builtinCapabilities?: string[]
}

export type PluginSkipReason =
  | 'platform'
  | 'execution'
  | 'trust'
  | 'disabled'
  | 'missing-dependency'
  | 'version-conflict'
  | 'cycle'

export interface SkippedPlugin {
  id: string
  reason: PluginSkipReason
  message: string
}

export interface PluginPlan {
  order: DiscoveredPlugin[]
  skipped: SkippedPlugin[]
}

const SAFE_PLUGIN_ID = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/

export const parseLockfile = (
  input: unknown,
): { ok: true; lock: PluginLockfile } | { ok: false; errors: string[] } => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['lockfile must be an object'] }
  }
  const record = input as Record<string, unknown>
  if (record.version !== 1) return { ok: false, errors: ['lockfile version must be 1'] }
  if (!record.plugins || typeof record.plugins !== 'object' || Array.isArray(record.plugins)) {
    return { ok: false, errors: ['lockfile plugins must be an object'] }
  }

  const errors: string[] = []
  const plugins: Record<string, PluginLockEntry> = {}
  for (const [pluginId, value] of Object.entries(record.plugins as Record<string, unknown>)) {
    if (!SAFE_PLUGIN_ID.test(pluginId)) {
      errors.push(`invalid plugin id in lockfile: ${pluginId}`)
      continue
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      errors.push(`${pluginId}: lock entry must be an object`)
      continue
    }
    const entry = value as Record<string, unknown>
    if (typeof entry.activeVersion !== 'string' || entry.activeVersion.length === 0) {
      errors.push(`${pluginId}: activeVersion is required`)
      continue
    }
    if (entry.previousVersion !== undefined && typeof entry.previousVersion !== 'string') {
      errors.push(`${pluginId}: previousVersion must be a string`)
    }
    plugins[pluginId] = entry as unknown as PluginLockEntry
  }
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, lock: { version: 1, plugins } }
}

/** 执行面策略：iOS 只允许内置与数据型；Android 默认同样限制。 */
export const executionAllowedOnPlatform = (
  execution: ExecutionSurface,
  origin: PluginOrigin,
  options: PluginPlanOptions,
): boolean => {
  if (origin === 'builtin') return execution === 'builtin'
  if (execution === 'builtin') return false
  if (execution === 'data') return true
  if (options.platform === 'ios') return false
  if (options.platform === 'android' && !options.allowExecutableOnAndroid) return false
  return true
}

interface Candidate {
  plugin: DiscoveredPlugin
  key: string
}

const compareIds = (left: Candidate, right: Candidate): number =>
  left.plugin.id < right.plugin.id ? -1 : left.plugin.id > right.plugin.id ? 1 : 0

const capabilityOf = (capability: string): { slot: string; contract: number } | null => {
  const match = /^([a-z][a-z.]*)@(\d+)$/.exec(capability)
  if (!match) return null
  return { slot: match[1], contract: Number(match[2]) }
}

const providesCapability = (plugin: DiscoveredPlugin, capability: string): boolean => {
  const parsed = capabilityOf(capability)
  if (!parsed) return false
  return (plugin.manifest.provides ?? []).some(
    (provided) =>
      provided.slot === parsed.slot &&
      (provided.contract === parsed.contract || provided.contract === parsed.contract - 1),
  )
}

/**
 * 把已发现插件收敛为可加载顺序：平台/执行面过滤、依赖闭包、环检测、拓扑排序。
 * 单一版本由发现层保证（同 id 只保留一个候选）。
 */
export const planPlugins = (
  discovered: DiscoveredPlugin[],
  options: PluginPlanOptions,
): PluginPlan => {
  const skipped: SkippedPlugin[] = []
  const byId = new Map<string, Candidate>()
  const ordered = [...discovered].sort((left, right) =>
    compareIds({ plugin: left, key: left.id }, { plugin: right, key: right.id }),
  )

  for (const plugin of ordered) {
    const existing = byId.get(plugin.id)
    if (existing) {
      if (existing.plugin.origin === 'builtin') {
        skipped.push({
          id: plugin.id,
          reason: 'trust',
          message: '内置包已存在，忽略用户安装的同 id 版本',
        })
      } else if (plugin.origin === 'builtin') {
        byId.set(plugin.id, { plugin, key: plugin.id })
        skipped.push({
          id: plugin.id,
          reason: 'trust',
          message: '内置包优先，用户安装版本已跳过',
        })
      } else {
        skipped.push({
          id: plugin.id,
          reason: 'version-conflict',
          message: `同一插件发现多个版本，保留 ${existing.plugin.version}，跳过 ${plugin.version}`,
        })
      }
      continue
    }
    byId.set(plugin.id, { plugin, key: plugin.id })
  }

  const available = new Map<string, DiscoveredPlugin>()
  for (const { plugin } of byId.values()) {
    if (!supportsPlatform(plugin.manifest, options.platform)) {
      skipped.push({
        id: plugin.id,
        reason: 'platform',
        message: `插件不支持当前平台 ${options.platform}`,
      })
      continue
    }
    const execution = executionOf(plugin.manifest)
    if (!executionAllowedOnPlatform(execution, plugin.origin, options)) {
      skipped.push({
        id: plugin.id,
        reason: 'execution',
        message: `当前平台不允许 ${execution} 执行面`,
      })
      continue
    }
    available.set(plugin.id, plugin)
  }

  const builtinCapabilities = options.builtinCapabilities ?? []
  const capabilityIsSatisfied = (capability: string): boolean =>
    builtinCapabilities.includes(capability) ||
    [...available.values()].some((plugin) => providesCapability(plugin, capability))

  // 依赖缺失/版本不满足/能力无人提供：该插件跳过，但不阻塞其他插件。
  const eligible = new Map<string, DiscoveredPlugin>()
  for (const plugin of available.values()) {
    const dependencies = plugin.manifest.dependencies?.plugins ?? {}
    let blocked: string | null = null
    for (const [dependencyId, range] of Object.entries(dependencies)) {
      const dependency = available.get(dependencyId)
      if (!dependency) {
        blocked = `缺少依赖 ${dependencyId}`
        break
      }
      if (!satisfiesRange(range, dependency.version)) {
        blocked = `依赖 ${dependencyId}@${dependency.version} 不满足 ${range}`
        break
      }
    }
    if (blocked) {
      skipped.push({ id: plugin.id, reason: 'missing-dependency', message: blocked })
      continue
    }
    const capabilities = plugin.manifest.dependencies?.capabilities ?? []
    const missing = capabilities.find((capability) => !capabilityIsSatisfied(capability))
    if (missing) {
      skipped.push({
        id: plugin.id,
        reason: 'missing-dependency',
        message: `缺少能力提供者 ${missing}`,
      })
      continue
    }
    eligible.set(plugin.id, plugin)
  }

  // 依赖闭包内的环检测；命中环的整条链路跳过。
  const state = new Map<string, 'visiting' | 'done'>()
  const cyclic = new Set<string>()
  const stack: string[] = []
  const visit = (pluginId: string): void => {
    const current = state.get(pluginId)
    if (current === 'done') return
    if (current === 'visiting') {
      const start = stack.indexOf(pluginId)
      for (const member of stack.slice(start)) cyclic.add(member)
      return
    }
    state.set(pluginId, 'visiting')
    stack.push(pluginId)
    const plugin = eligible.get(pluginId)
    for (const dependencyId of Object.keys(plugin?.manifest.dependencies?.plugins ?? {})) {
      if (eligible.has(dependencyId)) visit(dependencyId)
    }
    stack.pop()
    state.set(pluginId, 'done')
  }
  for (const pluginId of [...eligible.keys()].sort()) visit(pluginId)
  for (const pluginId of [...cyclic].sort()) {
    eligible.delete(pluginId)
    skipped.push({ id: pluginId, reason: 'cycle', message: '插件依赖出现环' })
  }

  // 拓扑序激活：依赖先行；同层按 id 稳定排序。
  const order: DiscoveredPlugin[] = []
  const emitted = new Set<string>()
  const emit = (pluginId: string): void => {
    if (emitted.has(pluginId)) return
    const plugin = eligible.get(pluginId)
    if (!plugin) return
    for (const dependencyId of Object.keys(plugin.manifest.dependencies?.plugins ?? {})) {
      emit(dependencyId)
    }
    emitted.add(pluginId)
    order.push(plugin)
  }
  for (const pluginId of [...eligible.keys()].sort()) emit(pluginId)

  return { order, skipped }
}

export interface PluginRegistration {
  slot: SlotId
  id: string
  contract: number
  value: unknown
  order?: number
  resourceId?: string
}

export interface PluginUiRegistration {
  slot: UiSlotId
  id: string
  order: number
  value: unknown
  resourceId?: string
}

export interface PluginContribution {
  id: string
  value: unknown
  resourceId?: string
}

export interface ContributionEntry extends PluginContribution {
  kind: ContributionKind
  pluginId: string
  enabled: boolean
}

/** 贡献项注册表：命令、主题等可叠加项，与槽位选择无关。 */
export class ContributionRegistry {
  readonly #entries = new Map<ContributionKind, Map<string, ContributionEntry>>()

  register(
    pluginId: string,
    kind: ContributionKind,
    entry: PluginContribution,
    enabled: boolean,
  ): Disposable {
    const entries = this.#entries.get(kind) ?? new Map<string, ContributionEntry>()
    const existing = entries.get(entry.id)
    if (existing && existing.pluginId !== pluginId) {
      throw new Error(
        `${kind}: contribution ${entry.id} is already registered by ${existing.pluginId}`,
      )
    }
    const stored: ContributionEntry = {
      ...entry,
      kind,
      pluginId,
      enabled,
    }
    entries.set(entry.id, stored)
    this.#entries.set(kind, entries)
    let disposed = false
    return {
      dispose: () => {
        if (disposed) return
        disposed = true
        const current = this.#entries.get(kind)
        if (current?.get(entry.id) === stored) current.delete(entry.id)
      },
    }
  }

  list(kind: ContributionKind): ContributionEntry[] {
    return [...(this.#entries.get(kind)?.values() ?? [])]
  }

  listEnabled(kind: ContributionKind): ContributionEntry[] {
    return this.list(kind).filter((entry) => entry.enabled)
  }

  setEnabled(kind: ContributionKind, id: string, enabled: boolean): void {
    const entry = this.#entries.get(kind)?.get(id)
    if (!entry) throw new Error(`${kind}: contribution ${id} is not registered`)
    entry.enabled = enabled
  }
}

export const contributions = new ContributionRegistry()

export interface PluginContext {
  readonly pluginId: string
  effect<T extends Disposable>(fn: () => T): T
  registerProvider(entry: PluginRegistration): Disposable
  registerUi(entry: PluginUiRegistration): Disposable
  contribute(kind: ContributionKind, entry: PluginContribution): Disposable
  registerTool(tool: ToolDefinition): Disposable
}

export interface PluginModule {
  activate(ctx: PluginContext): void | Promise<void>
  deactivate?(): void | Promise<void>
}

export interface HostToolRegistry {
  register(tool: ToolDefinition): Disposable
}

export interface SurfaceCallRequest {
  plugin: DiscoveredPlugin
  slot: SlotId
  providerId: string
  method: string
  input: unknown
  timeoutMs: number
}

export interface SurfaceProviderRequest {
  plugin: DiscoveredPlugin
  provide: ManifestProvide
  call(call: { method: string; input: unknown; timeoutMs: number }): Promise<unknown>
}

export interface SurfaceUiRequest {
  plugin: DiscoveredPlugin
  contribution: ManifestUiContribution
  entry: string
}

/**
 * 执行面适配器：宿主内核不知道跨帧/进程协议，只声明「这个面能物化什么」。
 * 模块式（builtin）由插件代码自行注册，不经适配器。
 */
export interface SurfaceAdapter {
  /** 把声明的 provider 物化成宿主侧值；不支持的槽位返回 undefined。 */
  provider?(request: SurfaceProviderRequest): unknown
  /** 把声明的 UI 贡献物化成槽位值；不支持的挂载返回 undefined。 */
  ui?(request: SurfaceUiRequest): unknown
}

export interface ActivateOptions {
  tools?: HostToolRegistry
  /** 资源级启停状态；返回 false 时注册表保留条目但解析跳过。 */
  isResourceEnabled?: (pluginId: string, resourceId: string) => boolean
  /** 第三方模块只能经宿主提供的加载器进入；缺省按不支持处理。 */
  loadModule?: (plugin: DiscoveredPlugin) => Promise<PluginModule>
  /** 声明式执行面的物化入口；缺省表示宿主尚未接入该面的调用通道。 */
  surfaces?: Partial<Record<ExecutionSurface, SurfaceAdapter>>
  /** 适配器物化 provider 值后，实际调用下沉到执行面的权威通道。 */
  callProvider?: (request: SurfaceCallRequest) => Promise<unknown>
}

export interface ActivatedPlugin {
  id: string
  version: string
  execution: ExecutionSurface
  disposables: Disposable[]
}

export interface FailedPlugin {
  id: string
  execution: ExecutionSurface
  error: string
}

export interface ActivationReport {
  activated: ActivatedPlugin[]
  failed: FailedPlugin[]
}

const resourceDefault = (manifest: PluginManifest, resourceId: string): boolean => {
  const resource = manifest.resources?.find((item) => item.id === resourceId)
  return resource?.defaultEnabled !== false
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const declaredUi = (manifest: PluginManifest): ManifestUiContribution[] =>
  Array.isArray(manifest.contributes?.ui)
    ? (manifest.contributes?.ui as unknown[]).filter(
        (item): item is ManifestUiContribution =>
          isRecord(item) && typeof item.slot === 'string' && typeof item.id === 'string',
      )
    : []

const declaredModules = (manifest: PluginManifest): ManifestModule[] =>
  Array.isArray(manifest.contributes?.modules)
    ? (manifest.contributes?.modules as unknown[]).filter(
        (item): item is ManifestModule =>
          isRecord(item) && typeof item.id === 'string' && typeof item.title === 'string',
      )
    : []

const moduleSlot = (module: ManifestModule): UiSlotId => module.uiSlot ?? 'learning.workbench'

const createContext = (
  plugin: DiscoveredPlugin,
  options: ActivateOptions,
  disposables: Disposable[],
): PluginContext => {
  const enabled = (resourceId: string): boolean => {
    const fallback = resourceDefault(plugin.manifest, resourceId)
    return options.isResourceEnabled?.(plugin.id, resourceId) ?? fallback
  }
  const assertDeclaredProvider = (slot: string, id: string): void => {
    if (!declaresProvider(plugin.manifest, slot, id)) {
      throw new Error(`未在 manifest 声明 ${slot}:${id}`)
    }
  }
  const assertDeclaredUi = (slot: string, id: string): void => {
    const ui = declaredUi(plugin.manifest).some((item) => item.slot === slot && item.id === id)
    const module = declaredModules(plugin.manifest).some(
      (item) => item.id === id && moduleSlot(item) === slot,
    )
    if (!ui && !module) {
      throw new Error(`未在 manifest 声明 UI 槽位 ${slot}:${id}`)
    }
  }

  return {
    pluginId: plugin.id,
    effect<T extends Disposable>(fn: () => T): T {
      const result = fn()
      disposables.push(result)
      return result
    },
    registerProvider(entry: PluginRegistration): Disposable {
      assertDeclaredProvider(entry.slot, entry.id)
      const resourceId = entry.resourceId ?? entry.id
      const declared = plugin.manifest.provides?.find(
        (item) => item.slot === entry.slot && item.id === entry.id,
      )
      const disposable = registry.register({
        slot: entry.slot,
        id: entry.id,
        contract: entry.contract,
        value: entry.value,
        order: entry.order,
        pluginId: plugin.id,
        enabled: enabled(resourceId),
        parameters: declared?.parameters,
      })
      disposables.push(disposable)
      return disposable
    },
    registerUi(entry: PluginUiRegistration): Disposable {
      assertDeclaredUi(entry.slot, entry.id)
      const resourceId = entry.resourceId ?? entry.id
      const disposable = uiRegistry.register({
        slot: entry.slot,
        id: entry.id,
        order: entry.order,
        value: entry.value,
        pluginId: plugin.id,
        enabled: enabled(resourceId),
      })
      disposables.push(disposable)
      return disposable
    },
    contribute(kind: ContributionKind, entry: PluginContribution): Disposable {
      const declared = plugin.manifest.contributes?.[kind]
      if (
        !Array.isArray(declared) ||
        !declared.some(
          (item) =>
            typeof item === 'object' && item !== null && (item as { id?: unknown }).id === entry.id,
        )
      ) {
        throw new Error(`未在 manifest 声明贡献项 ${kind}:${entry.id}`)
      }
      const resourceId = entry.resourceId ?? entry.id
      const disposable = contributions.register(plugin.id, kind, entry, enabled(resourceId))
      disposables.push(disposable)
      return disposable
    },
    registerTool(tool: ToolDefinition): Disposable {
      if (!options.tools) throw new Error('宿主未提供工具注册表')
      const disposable = options.tools.register({
        ...tool,
        resourceId: tool.resourceId ?? tool.id,
      })
      disposables.push(disposable)
      return disposable
    },
  }
}

/** 声明式执行面：宿主按 manifest 登记，不执行插件代码。 */
const activateDeclarative = (
  plugin: DiscoveredPlugin,
  context: PluginContext,
  options: ActivateOptions,
): number => {
  const adapter = options.surfaces?.[executionOf(plugin.manifest)]
  if (!adapter) return 0

  if (adapter.provider) {
    for (const provide of plugin.manifest.provides ?? []) {
      const value = adapter.provider({
        plugin,
        provide,
        call: (call) => {
          if (!options.callProvider) throw new Error('宿主未接入跨帧能力调用')
          return options.callProvider({
            plugin,
            slot: provide.slot,
            providerId: provide.id,
            method: call.method,
            input: call.input,
            timeoutMs: call.timeoutMs,
          })
        },
      })
      if (value === undefined) continue
      if (registry.has(provide.slot, provide.id)) {
        throw new PluginSlotConflictError('provider', provide.slot, provide.id)
      }
      context.registerProvider({
        slot: provide.slot,
        id: provide.id,
        contract: provide.contract,
        order: 500,
        value,
      })
    }
  }

  if (adapter.ui) {
    // 只有显式声明 mount=frame 的贡献跨信任边界；host 挂载由宿主侧模块自行注册。
    for (const item of declaredUi(plugin.manifest)) {
      if (item.mount !== 'frame') continue
      const entry = item.entry ?? plugin.manifest.ui?.entry
      if (!entry) continue
      if (uiRegistry.has(item.slot, item.id)) {
        throw new PluginSlotConflictError('ui', item.slot, item.id)
      }
      const value = adapter.ui({ plugin, contribution: item, entry })
      if (value === undefined) continue
      context.registerUi({
        slot: item.slot,
        id: item.id,
        order: item.order ?? 500,
        value,
      })
    }
    // 业务模块按 uiSlot 落入工作台槽位；第三方模块只能经 frame 入口物化。
    for (const module of declaredModules(plugin.manifest)) {
      const entry = module.entry ?? plugin.manifest.ui?.entry
      if (!entry) continue
      const slot = moduleSlot(module)
      if (uiRegistry.has(slot, module.id)) {
        throw new PluginSlotConflictError('ui', slot, module.id)
      }
      const value = adapter.ui({
        plugin,
        contribution: { slot, id: module.id, title: module.title, mount: 'frame', entry },
        entry,
      })
      if (value === undefined) continue
      context.registerUi({ slot, id: module.id, order: 500, value })
    }
  }

  let contributed = 0
  for (const [kind, value] of Object.entries(plugin.manifest.contributes ?? {})) {
    if (kind === 'ui' || !Array.isArray(value)) continue
    for (const item of value) {
      if (!isRecord(item) || typeof item.id !== 'string') continue
      context.contribute(kind as ContributionKind, {
        id: item.id,
        value: { ...item, pluginId: plugin.id, version: plugin.version, kind },
      })
      contributed += 1
    }
  }
  return contributed
}

export interface PluginActivation {
  disposables: Disposable[]
  /** 声明式执行面登记的非 UI 贡献项数量；模块式执行面为 0。 */
  contributions: number
}

/** 槽位已被占用；携带结构化字段，调用方可按自己的语言重写提示。 */
export class PluginSlotConflictError extends Error {
  readonly kind: 'provider' | 'ui'
  readonly slot: string
  readonly id: string

  constructor(kind: 'provider' | 'ui', slot: string, id: string) {
    super(`${kind === 'ui' ? '界面槽位' : '能力槽位'} ${slot}:${id} 已被占用`)
    this.name = 'PluginSlotConflictError'
    this.kind = kind
    this.slot = slot
    this.id = id
  }
}

/** 激活单个插件：注册即副作用，任一注册失败逆序回滚该插件全部注册。 */
export const activatePlugin = async (
  plugin: DiscoveredPlugin,
  options: ActivateOptions = {},
): Promise<PluginActivation> => {
  const execution = executionOf(plugin.manifest)
  if (execution === 'builtin' && !options.loadModule) {
    throw new Error('缺少 builtin 模块加载器')
  }

  const disposables: Disposable[] = []
  const context = createContext(plugin, options, disposables)
  try {
    // 插件传入的语言参数进入系统语言表；停用/回滚时随 disposables 撤回。
    const languages = plugin.manifest.catalog?.languages
    if (languages && languages.length > 0) {
      disposables.push(registerLanguages(plugin.id, languages))
    }
    if (execution !== 'builtin') {
      // iframe/worker 不跑宿主侧模块：能力值与 UI 值由执行面适配器物化。
      return { disposables, contributions: activateDeclarative(plugin, context, options) }
    }
    const module = await options.loadModule!(plugin)
    if (!module || typeof module.activate !== 'function') {
      throw new Error('插件模块必须导出 activate(ctx)')
    }
    await module.activate(context)
    return { disposables, contributions: 0 }
  } catch (error) {
    for (const disposable of disposables.splice(0).reverse()) disposable.dispose()
    throw error
  }
}

export interface PluginHostOptions {
  platform: Platform
  allowExecutableOnAndroid?: boolean
  builtinCapabilities?: string[]
  loadModule?: ActivateOptions['loadModule']
  tools?: HostToolRegistry
  isResourceEnabled?: ActivateOptions['isResourceEnabled']
  surfaces?: ActivateOptions['surfaces']
  callProvider?: ActivateOptions['callProvider']
  onSkipped?: (skipped: SkippedPlugin) => void
}

export interface HostLoadResult {
  plan: PluginPlan
  report: ActivationReport
}

/** 按计划顺序激活；单个插件失败只回滚自身，不阻塞后续插件。 */
export class PluginHost {
  readonly #options: PluginHostOptions

  constructor(options: PluginHostOptions) {
    this.#options = options
  }

  plan(plugins: DiscoveredPlugin[]): PluginPlan {
    return planPlugins(plugins, {
      platform: this.#options.platform,
      allowExecutableOnAndroid: this.#options.allowExecutableOnAndroid,
      builtinCapabilities: this.#options.builtinCapabilities,
    })
  }

  async load(plugins: DiscoveredPlugin[]): Promise<HostLoadResult> {
    const plan = this.plan(plugins)
    for (const skipped of plan.skipped) this.#options.onSkipped?.(skipped)

    const activated: ActivatedPlugin[] = []
    const failed: FailedPlugin[] = []
    const failedIds = new Set<string>()
    for (const plugin of plan.order) {
      const execution = executionOf(plugin.manifest)
      const failedDependency = Object.keys(plugin.manifest.dependencies?.plugins ?? {}).find(
        (dependencyId) => failedIds.has(dependencyId),
      )
      if (failedDependency) {
        failed.push({
          id: plugin.id,
          execution,
          error: `依赖 ${failedDependency} 加载失败`,
        })
        failedIds.add(plugin.id)
        continue
      }
      try {
        const activation = await activatePlugin(plugin, {
          loadModule: this.#options.loadModule,
          tools: this.#options.tools,
          isResourceEnabled: this.#options.isResourceEnabled,
          surfaces: this.#options.surfaces,
          callProvider: this.#options.callProvider,
        })
        activated.push({
          id: plugin.id,
          version: plugin.version,
          execution,
          disposables: activation.disposables,
        })
      } catch (error) {
        failedIds.add(plugin.id)
        failed.push({
          id: plugin.id,
          execution,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return { plan, report: { activated, failed } }
  }

  static disposeAll(activated: ActivatedPlugin[]): void {
    for (const plugin of [...activated].reverse()) {
      for (const disposable of [...plugin.disposables].reverse()) disposable.dispose()
      plugin.disposables = []
    }
  }
}

/** 示例/内置模块的注册类型收窄，导出给适配层复用。 */
export type RegisteredProviderEntry = ProviderEntry
export type RegisteredUiEntry = UiContribution

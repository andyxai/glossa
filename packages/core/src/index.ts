import {
  declaresProvider,
  resolveSlotParameters,
  SLOTS,
  UI_SLOTS,
  validateManifest,
  type PluginManifest,
  type SlotDispatchInput,
  type SlotId,
  type SlotParameterValues,
  type UiSlotId,
} from '@glossa/plugin-api'
import { registerLanguages } from './language.ts'

export interface ProviderEntry<T = unknown> {
  slot: SlotId
  id: string
  contract: number
  value: T
  /** 归属包；内置 provider 同样填写，用于审计与回滚。 */
  pluginId?: string
  /** 同一槽位内的解析优先级，越小越先；缺省按注册顺序。 */
  order?: number
  /** 资源级开关；false 时 resolve 跳过，重新启用无需重新注册。 */
  enabled?: boolean
  /** 清单声明的槽位参数；读取时与系统默认合并。 */
  parameters?: SlotParameterValues
  /** 运行期可用性；返回 false 时 resolve 跳过该 provider。 */
  isAvailable?(): boolean
}

export interface Disposable {
  dispose(): void
}

/** 槽位选择：order 是优先级序列，disabled 是禁用黑名单。 */
export interface SlotSelection {
  order?: string[]
  disabled?: string[]
}

/**
 * 三级配置的最后两级：book 覆盖 global，global 覆盖槽位定义的内置默认。
 * book 字段由调用方按当前书解析后传入，注册表不感知书籍切换。
 */
export interface SlotConfig {
  global?: Partial<Record<SlotId, SlotSelection>>
  book?: Partial<Record<SlotId, SlotSelection>>
}

export interface ResolveOptions {
  bookId?: string | null
  /** 仅 keyed 槽位使用；由内核按输入计算，插件不可改写。 */
  input?: SlotDispatchInput
  /** 覆盖注册表已保存的配置，主要用于测试与一次性解析。 */
  config?: SlotConfig
}

const sortEntries = <T>(entries: Array<ProviderEntry<T>>): Array<ProviderEntry<T>> =>
  entries
    .map((entry, index) => ({ entry, index }))
    .sort(
      (left, right) =>
        (left.entry.order ?? 0) - (right.entry.order ?? 0) || left.index - right.index,
    )
    .map(({ entry }) => entry)

export class SlotRegistry {
  readonly #slots = new Map<SlotId, Map<string, ProviderEntry>>()
  readonly #parameterOverrides = new Map<string, SlotParameterValues>()
  #config: SlotConfig = {}

  setConfig(config: SlotConfig): void {
    this.#config = config
  }

  getConfig(): SlotConfig {
    return this.#config
  }

  /** 用户覆盖按 `${slot}\0${id}` 存放；传 undefined 删除该 provider 的覆盖。 */
  setParameterOverrides(slot: SlotId, id: string, values: SlotParameterValues | undefined): void {
    const key = `${slot}\u0000${id}`
    if (values === undefined) this.#parameterOverrides.delete(key)
    else this.#parameterOverrides.set(key, values)
  }

  clearParameterOverrides(): void {
    this.#parameterOverrides.clear()
  }

  register<T>(entry: ProviderEntry<T>): Disposable {
    const definition = SLOTS[entry.slot]
    const supported =
      entry.contract === definition.contractVersion ||
      entry.contract === definition.contractVersion - 1
    if (!supported) {
      throw new Error(
        `${entry.slot}: contract ${entry.contract} is incompatible with ${definition.contractVersion}`,
      )
    }
    const providers = this.#slots.get(entry.slot) ?? new Map<string, ProviderEntry>()
    if (providers.has(entry.id)) {
      throw new Error(`${entry.slot}: provider ${entry.id} is already registered`)
    }
    const stored = { ...entry } as ProviderEntry
    providers.set(entry.id, stored)
    this.#slots.set(entry.slot, providers)

    let disposed = false
    return {
      dispose: () => {
        if (disposed) return
        disposed = true
        const current = this.#slots.get(entry.slot)
        if (current?.get(entry.id) === stored) current.delete(entry.id)
      },
    }
  }

  unregister(slot: SlotId, id: string): boolean {
    return this.#slots.get(slot)?.delete(id) ?? false
  }

  get<T>(slot: SlotId, id: string): T | undefined {
    return this.#slots.get(slot)?.get(id)?.value as T | undefined
  }

  /** 提供方生效参数：系统默认 → 清单声明 → 用户覆盖；未注册返回 undefined。 */
  parameters(slot: SlotId, id: string): SlotParameterValues | undefined {
    const entry = this.#slots.get(slot)?.get(id)
    if (!entry) return undefined
    return resolveSlotParameters(
      slot,
      entry.parameters,
      this.#parameterOverrides.get(`${slot}\u0000${id}`),
    )
  }

  list<T>(slot: SlotId): Array<ProviderEntry<T>> {
    return [...(this.#slots.get(slot)?.values() ?? [])] as Array<ProviderEntry<T>>
  }

  /** 按 order 升序、注册顺序稳定排序；包含已禁用项，供管理与调试使用。 */
  listOrdered<T>(slot: SlotId): Array<ProviderEntry<T>> {
    return sortEntries(this.list<T>(slot))
  }

  /** 参与解析的 provider：已启用、可用、未被配置禁用，并按配置顺序重排。 */
  listEnabled<T>(slot: SlotId, options: ResolveOptions = {}): Array<ProviderEntry<T>> {
    const selection = this.#selection(slot, options.config)
    const disabled = new Set(selection.disabled ?? [])
    const order = selection.order ?? []
    const entries = sortEntries(this.list<T>(slot)).filter(
      (entry) =>
        entry.enabled !== false && entry.isAvailable?.() !== false && !disabled.has(entry.id),
    )
    if (order.length === 0) return entries
    const ranked = order
      .map((id) => entries.find((entry) => entry.id === id))
      .filter((entry): entry is ProviderEntry<T> => entry !== undefined)
    const rest = entries.filter((entry) => !order.includes(entry.id))
    return [...ranked, ...rest]
  }

  resolve<T>(slot: SlotId, options: ResolveOptions = {}): T | undefined {
    return this.resolveEntry<T>(slot, options)?.value
  }

  resolveEntry<T>(slot: SlotId, options: ResolveOptions = {}): ProviderEntry<T> | undefined {
    const definition = SLOTS[slot]
    if (definition.cardinality === 'keyed') {
      const key = definition.dispatch?.(options.input ?? {}) ?? definition.defaultProvider
      if (!key) return undefined
      return this.listEnabled<T>(slot, options).find((entry) => entry.id === key)
    }
    const entries = this.listEnabled<T>(slot, options)
    const hasExplicitOrder = (this.#selection(slot, options.config).order ?? []).length > 0
    if (!hasExplicitOrder && definition.defaultProvider) {
      return entries.find((entry) => entry.id === definition.defaultProvider) ?? entries[0]
    }
    return entries[0]
  }

  /** ordered / fanout 槽位取全部可用项；single / keyed 返回至多一项。 */
  resolveAll<T>(slot: SlotId, options: ResolveOptions = {}): Array<ProviderEntry<T>> {
    const definition = SLOTS[slot]
    const entries = this.listEnabled<T>(slot, options)
    if (definition.cardinality === 'single' || definition.cardinality === 'keyed') {
      return entries.slice(0, 1)
    }
    return entries
  }

  setEnabled(slot: SlotId, id: string, enabled: boolean): void {
    const entry = this.#slots.get(slot)?.get(id)
    if (!entry) throw new Error(`${slot}: provider ${id} is not registered`)
    entry.enabled = enabled
  }

  has(slot: SlotId, id: string): boolean {
    return this.#slots.get(slot)?.has(id) ?? false
  }

  #selection(slot: SlotId, override?: SlotConfig): SlotSelection {
    const config = override ?? this.#config
    return config.book?.[slot] ?? config.global?.[slot] ?? {}
  }
}

export const registry = new SlotRegistry()

export interface UiContribution<T = unknown> {
  slot: UiSlotId
  id: string
  pluginId?: string
  order: number
  value: T
  /** 资源级开关；false 时渲染端跳过，重新启用无需重新注册。 */
  enabled?: boolean
}

/** UI 挂载点注册表；与能力槽位分开，渲染进程专用。 */
export class UiSlotRegistry {
  readonly #slots = new Map<UiSlotId, Map<string, UiContribution>>()

  register<T>(entry: UiContribution<T>): Disposable {
    if (!(entry.slot in UI_SLOTS)) {
      throw new Error(`unknown ui slot: ${entry.slot}`)
    }
    const entries = this.#slots.get(entry.slot) ?? new Map<string, UiContribution>()
    if (entries.has(entry.id)) {
      throw new Error(`${entry.slot}: contribution ${entry.id} is already registered`)
    }
    const stored = { ...entry, enabled: entry.enabled !== false } as UiContribution
    entries.set(entry.id, stored)
    this.#slots.set(entry.slot, entries)

    let disposed = false
    return {
      dispose: () => {
        if (disposed) return
        disposed = true
        const current = this.#slots.get(entry.slot)
        if (current?.get(entry.id) === stored) current.delete(entry.id)
      },
    }
  }

  list<T>(slot: UiSlotId): Array<UiContribution<T>> {
    return [...(this.#slots.get(slot)?.values() ?? [])] as Array<UiContribution<T>>
  }

  /** 按 order 升序、注册顺序稳定排序；包含已禁用项，供管理与调试使用。 */
  listOrdered<T>(slot: UiSlotId): Array<UiContribution<T>> {
    return sortUiEntries(this.list<T>(slot))
  }

  /** 渲染端使用的列表：跳过已禁用贡献。 */
  listEnabled<T>(slot: UiSlotId): Array<UiContribution<T>> {
    return this.list<T>(slot).filter((entry) => entry.enabled !== false)
  }

  listEnabledOrdered<T>(slot: UiSlotId): Array<UiContribution<T>> {
    return sortUiEntries(this.listEnabled<T>(slot))
  }

  setEnabled(slot: UiSlotId, id: string, enabled: boolean): void {
    const entry = this.#slots.get(slot)?.get(id)
    if (!entry) throw new Error(`${slot}: ui contribution ${id} is not registered`)
    entry.enabled = enabled
  }

  isEnabled(slot: UiSlotId, id: string): boolean {
    return this.#slots.get(slot)?.get(id)?.enabled !== false
  }

  has(slot: UiSlotId, id: string): boolean {
    return this.#slots.get(slot)?.has(id) ?? false
  }
}

const sortUiEntries = <T>(entries: Array<UiContribution<T>>): Array<UiContribution<T>> =>
  entries
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) => left.entry.order - right.entry.order || left.index - right.index)
    .map(({ entry }) => entry)

export const uiRegistry = new UiSlotRegistry()

export const registerBuiltinUi = <T>(
  manifest: PluginManifest,
  contributions: Array<{ slot: UiSlotId; id: string; order: number; value: T }>,
): Disposable => {
  const result = validateManifest(manifest)
  if (!result.ok) {
    throw new Error(`invalid builtin manifest ${manifest.id}: ${result.errors.join('; ')}`)
  }

  const declared = Array.isArray(manifest.contributes?.ui)
    ? (manifest.contributes?.ui as Array<{ slot?: string; id?: string }>)
    : []
  for (const contribution of contributions) {
    const found = declared.some(
      (item) => item.slot === contribution.slot && item.id === contribution.id,
    )
    if (!found) {
      throw new Error(`${manifest.id} did not declare ui ${contribution.slot}:${contribution.id}`)
    }
  }

  const defaults = new Map(
    (manifest.resources ?? []).map((resource) => [resource.id, resource.defaultEnabled !== false]),
  )

  const disposables: Disposable[] = []
  try {
    const languages = manifest.catalog?.languages
    if (languages && languages.length > 0) {
      disposables.push(registerLanguages(manifest.id, languages))
    }
    for (const contribution of contributions) {
      disposables.push(
        uiRegistry.register({
          ...contribution,
          pluginId: manifest.id,
          enabled: defaults.get(contribution.id) ?? true,
        }),
      )
    }
  } catch (error) {
    for (const disposable of disposables.reverse()) disposable.dispose()
    throw error
  }

  return {
    dispose: () => {
      for (const disposable of disposables) disposable.dispose()
    },
  }
}

export const registerBuiltinModules = <T>(
  manifest: PluginManifest,
  modules: Array<{ id: string; order?: number; value: T }>,
): Disposable => {
  const result = validateManifest(manifest)
  if (!result.ok) {
    throw new Error(`invalid builtin manifest ${manifest.id}: ${result.errors.join('; ')}`)
  }
  if (manifest.type !== 'business-module') {
    throw new Error(`${manifest.id} is not a business-module plugin`)
  }

  const declared = Array.isArray(manifest.contributes?.modules)
    ? (manifest.contributes?.modules as Array<{ id?: string; uiSlot?: UiSlotId }>)
    : []
  const defaults = new Map(
    (manifest.resources ?? []).map((resource) => [resource.id, resource.defaultEnabled !== false]),
  )

  const disposables: Disposable[] = []
  try {
    const languages = manifest.catalog?.languages
    if (languages && languages.length > 0) {
      disposables.push(registerLanguages(manifest.id, languages))
    }
    for (const module of modules) {
      const found = declared.find((item) => item.id === module.id)
      if (!found) {
        throw new Error(`${manifest.id} did not declare module ${module.id}`)
      }
      disposables.push(
        uiRegistry.register({
          slot: found.uiSlot ?? 'learning.workbench',
          id: module.id,
          order: module.order ?? 500,
          value: module.value,
          pluginId: manifest.id,
          enabled: defaults.get(module.id) ?? true,
        }),
      )
    }
  } catch (error) {
    for (const disposable of disposables.reverse()) disposable.dispose()
    throw error
  }

  return {
    dispose: () => {
      for (const disposable of disposables) disposable.dispose()
    },
  }
}

export const registerBuiltin = <T>(
  manifest: PluginManifest,
  providers: Array<{
    slot: SlotId
    id: string
    contract: number
    value: T
    order?: number
  }>,
): Disposable => {
  const result = validateManifest(manifest)
  if (!result.ok) {
    throw new Error(`invalid builtin manifest ${manifest.id}: ${result.errors.join('; ')}`)
  }

  for (const provider of providers) {
    if (!declaresProvider(manifest, provider.slot, provider.id)) {
      throw new Error(`${manifest.id} did not declare ${provider.slot}:${provider.id}`)
    }
  }

  const defaults = new Map(
    (manifest.resources ?? []).map((resource) => [resource.id, resource.defaultEnabled !== false]),
  )

  const disposables: Disposable[] = []
  try {
    const languages = manifest.catalog?.languages
    if (languages && languages.length > 0) {
      disposables.push(registerLanguages(manifest.id, languages))
    }
    for (const provider of providers) {
      const declared = manifest.provides?.find(
        (item) => item.slot === provider.slot && item.id === provider.id,
      )
      disposables.push(
        registry.register({
          ...provider,
          pluginId: manifest.id,
          enabled: defaults.get(provider.id) ?? true,
          parameters: declared?.parameters,
        }),
      )
    }
  } catch (error) {
    for (const disposable of disposables.reverse()) disposable.dispose()
    throw error
  }

  return {
    dispose: () => {
      for (const disposable of disposables) disposable.dispose()
    },
  }
}

export {
  ToolPipeline,
  type ApprovalRequest,
  type AuditRecord,
  type ToolExecutionContext,
  type ToolPipelineOptions,
} from './tools.ts'

export {
  CapabilityBroker,
  type CapabilityAuditRecord,
  type CapabilityBrokerOptions,
  type CapabilityDefinition,
  type CapabilityExecutionContext,
  type CapabilityRateLimit,
  type CapabilityRequest,
  type CapabilityScopeInput,
} from './broker.ts'

export {
  ContextBindingRegistry,
  type ContextBinding,
  type ContextBindingInput,
  type ContextCheck,
} from './context-bindings.ts'

export { EventBus, events, type AppEvent, type SubscribeOptions } from './events.ts'

export {
  activatePlugin,
  ContributionRegistry,
  contributions,
  executionAllowedOnPlatform,
  parseLockfile,
  planPlugins,
  PluginHost,
  PluginSlotConflictError,
  type ActivatedPlugin,
  type ActivateOptions,
  type ActivationReport,
  type ContributionEntry,
  type DiscoveredPlugin,
  type FailedPlugin,
  type HostLoadResult,
  type HostToolRegistry,
  type LockedSource,
  type PluginActivation,
  type PluginContext,
  type PluginHostOptions,
  type PluginLockEntry,
  type PluginLockfile,
  type PluginModule,
  type PluginOrigin,
  type PluginPlan,
  type PluginPlanOptions,
  type PluginRegistration,
  type PluginSkipReason,
  type PluginUiRegistration,
  type SkippedPlugin,
  type SurfaceAdapter,
  type SurfaceCallRequest,
  type SurfaceProviderRequest,
  type SurfaceUiRequest,
  type TrustTier,
} from './host.ts'

export {
  slotParameterError,
  SLOTS,
  UI_SLOTS,
  validateManifest,
  type PluginManifest,
  type SlotId,
  type SlotParameterValues,
  type UiSlotId,
} from '@glossa/plugin-api'

export {
  contextMatches,
  createAnchor,
  matchesExcerpt,
  rematch,
  resolveAnchor,
  type Anchor,
  type AnchorInput,
  type AnchorKind,
  type AnchorMatch,
  type AnchorStatus,
  type Excerpt,
} from './anchors.ts'

export { resolveSetting, type SettingScopes } from './settings.ts'

export {
  baseLanguage,
  DEFAULT_PROMPT_LANGUAGE,
  detectTextDirection,
  detectTextLanguage,
  directionForLanguageTag,
  isLanguageTag,
  isLatinDominant,
  isRtlLanguage,
  LANGUAGE_LIST,
  LANGUAGE_NATIVE_LABELS,
  LANGUAGE_TAGS,
  LANGUAGE_ZH_LABELS,
  languageDefinition,
  languageDirection,
  languageDisplayName,
  languageOf,
  LANGUAGES,
  lengthBudget,
  listLanguages,
  matchLanguage,
  normalizeLanguage,
  promptBudgetText,
  promptLanguage,
  promptLanguageName,
  registerLanguages,
  sameLanguage,
  type BuiltinLanguage,
  type LanguageDeclaration,
  type LanguageDefinition,
  type LanguageLength,
  type LanguageMeta,
  type LengthUnit,
  type PromptLanguage,
  type ScriptKind,
  type TextDirection,
} from './language.ts'

export {
  buildCapabilityCatalog,
  buildSkillCatalog,
  capabilityCatalogSection,
  capabilityModuleLabel,
  groupCatalogByModule,
  skillCatalogSection,
  type BuildCatalogOptions,
  type BuildSkillCatalogOptions,
  type CatalogEntry,
  type CatalogOrigin,
  type CatalogPlugin,
  type CatalogSectionOptions,
  type CatalogSkill,
  type CatalogUnavailableReason,
} from './catalog.ts'

export {
  pluginCategoriesOf,
  pluginLanguagesOf,
  SLOT_CATEGORIES,
  slotCategory,
  type PluginCategorySlot,
} from './categories.ts'

export { assertSupportedSchema, collectSchemaErrors, validateSchema } from './schema.ts'

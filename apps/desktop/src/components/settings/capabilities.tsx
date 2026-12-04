import { pluginUiName, pluginUiText } from '../../lib/plugin-localization.ts'
import { uiListSeparator, useI18n } from '../../lib/i18n'
import { useState, useEffect } from 'react'
import {
  type PluginResource,
  listPluginResources,
  pluginResourceUiLabel,
  PLUGIN_SETTINGS_CHANGED,
  setPluginResourceEnabled,
  setPluginResourceGroupEnabled,
} from '../../lib/plugins'
import { groupResourcesByCategory } from '../../lib/plugin-resource-groups'
import { userPluginCatalog } from '../../lib/user-plugins'
import { isDesktopShell } from '../../lib/api'
import { buildPluginToolExecutors } from '../../lib/plugin-tool-executors'
import { registeredProviderTools } from '../../lib/plugin-provider-tools'
import {
  buildCapabilityCatalog,
  registry,
  type CatalogEntry,
  groupCatalogByModule,
  contributions,
  buildSkillCatalog,
  capabilityModuleLabel,
} from '@glossa/core'
import { builtinCapabilityPlugin } from '@glossa/plugins-system'
import { platformCapabilities } from '../../lib/capabilities'
import { InstalledPlugins } from '../InstalledPlugins'
import { PluginArtifacts } from '../PluginArtifacts'
import { PluginTrial } from '../PluginTrial'
import { messageOf, type ResourceGroup } from './contracts.tsx'
import { SlotConfigSection } from './slots.tsx'

export const CapabilitiesSection = () => {
  const { t } = useI18n()
  const [resources, setResources] = useState<PluginResource[]>(listPluginResources)
  const [pending, setPending] = useState<string | null>(null)
  const [pendingGroup, setPendingGroup] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // 热重载会重建注册表；资源列表是挂载时快照，需要在变更后重新取。
  useEffect(() => {
    const sync = () => setResources(listPluginResources())
    window.addEventListener(PLUGIN_SETTINGS_CHANGED, sync)
    return () => window.removeEventListener(PLUGIN_SETTINGS_CHANGED, sync)
  }, [])

  const toggle = async (resource: PluginResource) => {
    setPending(resource.key)
    setError(null)
    try {
      await setPluginResourceEnabled(resource, !resource.enabled)
      setResources(listPluginResources())
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setPending(null)
    }
  }

  const toggleGroup = async (group: ResourceGroup, enabled: boolean) => {
    setPendingGroup(group.category)
    setError(null)
    try {
      await setPluginResourceGroupEnabled(group.items, enabled)
      setResources(listPluginResources())
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setPendingGroup(null)
    }
  }

  // 内置设置分区本身不在这里管理，避免把设置页关掉后失去入口。
  const visible = resources.filter((resource) => resource.pluginId !== 'builtin.settings')
  const groups = groupResourcesByCategory(visible)
  const enabledCount = visible.filter((resource) => resource.enabled).length

  // 功能目录：内置五模块 + 已加载插件的清单能力，按模块分组。
  // 「可直接调用」沿用助手的执行器判定；停用插件与关闭的提供方在这里只做展示。
  const plugins = userPluginCatalog()
  const manifests = new Map(plugins.map((plugin) => [plugin.id, plugin.manifest]))
  // 与助手工具表同一判定：移动壳不创建 iframe 执行面，插件能力一律不可调用。
  const executableToolIds = isDesktopShell()
    ? buildPluginToolExecutors({
        plugins,
        call: async () => undefined,
        providerTools: registeredProviderTools,
      }).declaredIds
    : []
  const catalog = buildCapabilityCatalog({
    plugins: [builtinCapabilityPlugin, ...plugins],
    executableToolIds,
    providerAvailable: (slot, id) => registry.listEnabled(slot).some((entry) => entry.id === id),
  })
  // 功能目录也按平台裁剪：移动端没有学习域与知识编译，这些条目整行不出现，
  // 引用它们的技能一并去掉，而不是留下「宿主未接入执行入口」的置灰行。
  const caps = platformCapabilities()
  const withheld = (entry: CatalogEntry): boolean =>
    (entry.module === 'learning' && !caps.learning) ||
    (entry.toolId === 'core.knowledge.wiki' && !caps.knowledgeCompile)
  const visibleCatalog = catalog.filter((entry) => !withheld(entry))
  const withheldKeys = new Set(
    catalog.filter(withheld).map((entry) => `${entry.pluginId}/${entry.toolId}`),
  )
  const catalogGroups = groupCatalogByModule(visibleCatalog)
  const callableCount = visibleCatalog.filter((entry) => entry.callable).length
  // 技能不执行代码，只声明工作流与所需能力；状态由引用的能力推导。
  const enabledSkills = new Set(
    contributions.listEnabled('skills').map((entry) => `${entry.pluginId}/${entry.id}`),
  )
  const skills = buildSkillCatalog({
    plugins: [builtinCapabilityPlugin, ...plugins],
    tools: visibleCatalog,
    enabledSkills: (pluginId, skillId) => enabledSkills.has(`${pluginId}/${skillId}`),
  }).filter((skill) => !skill.tools.some((id) => withheldKeys.has(`${skill.pluginId}/${id}`)))
  const callableSkills = skills.filter((skill) => skill.callable).length

  const stateLabel = (entry: Pick<CatalogEntry, 'callable' | 'unavailable' | 'origin'>): string => {
    if (entry.callable) return t('助手可直接调用')
    if (entry.unavailable === 'plugin-inactive') return t('插件未启用')
    if (entry.unavailable === 'provider-disabled') return t('提供方已关闭')
    if (entry.unavailable === 'manual-only') {
      return entry.origin === 'builtin' ? t('界面入口') : t('需手动触发')
    }
    return t('宿主未接入执行入口')
  }

  return (
    <div className="settings-capabilities">
      <InstalledPlugins />
      <PluginArtifacts />
      <div className="settings-toggle-block settings-capability-catalog">
        <div className="settings-toggle-head">
          <h4>{t('功能目录')}</h4>
          <span>
            {t('{callable} 项助手可调用 / 共 {total} 项', {
              callable: callableCount,
              total: catalog.length,
            })}
          </span>
        </div>
        <p className="settings-capabilities-note">
          {t('按模块列出内置与插件提供的能力；状态说明助手能否直接调用。')}
        </p>
        {catalogGroups.map((group) => (
          <div key={group.module ?? 'other'} className="settings-capability-group">
            <h4>{group.module ? t(capabilityModuleLabel(group.module)) : t('其他')}</h4>
            {group.entries.map((entry) => (
              <div
                key={`${entry.pluginId}/${entry.toolId}`}
                className={`settings-capability-row settings-capability-row-static${
                  entry.origin === 'user' ? ' plugin-trial-row' : ''
                }`}
              >
                <span className="settings-capability-copy">
                  <strong>
                    {pluginUiText(
                      manifests.get(entry.pluginId),
                      `tools.${entry.toolId}.displayname`,
                      entry.displayName,
                    )}
                  </strong>
                  <small>
                    {pluginUiText(
                      manifests.get(entry.pluginId),
                      `tools.${entry.toolId}.description`,
                      entry.description,
                    )}
                  </small>
                </span>
                <span className="settings-capability-source">
                  {entry.origin === 'builtin'
                    ? t('内置')
                    : pluginUiName(manifests.get(entry.pluginId), entry.pluginName)}
                </span>
                <span
                  className={`settings-capability-state${entry.callable ? ' is-callable' : ''}`}
                >
                  {stateLabel(entry)}
                </span>
                <PluginTrial entry={entry} />
              </div>
            ))}
          </div>
        ))}
        {skills.length > 0 && (
          <>
            <div className="settings-toggle-head">
              <h4>{t('插件技能')}</h4>
              <span>
                {t('{callable} 项可直接执行 / 共 {total} 项', {
                  callable: callableSkills,
                  total: skills.length,
                })}
              </span>
            </div>
            <p className="settings-capabilities-note">
              {t('插件自述的可复用工作流；状态说明助手能否按涉及能力执行。')}
            </p>
            {skills.map((skill) => (
              <div
                key={`${skill.pluginId}/${skill.skillId}`}
                className="settings-capability-row settings-capability-row-static"
              >
                <span className="settings-capability-copy">
                  <strong>
                    {pluginUiText(
                      manifests.get(skill.pluginId),
                      `skills.${skill.skillId}.displayname`,
                      skill.displayName,
                    )}
                  </strong>
                  <small>
                    {pluginUiText(
                      manifests.get(skill.pluginId),
                      `skills.${skill.skillId}.description`,
                      skill.description,
                    )}
                  </small>
                  <small>
                    {t('涉及能力：{list}', {
                      list: skill.tools.join(uiListSeparator()),
                    })}
                  </small>
                </span>
                <span className="settings-capability-source">
                  {skill.origin === 'builtin'
                    ? t('内置')
                    : pluginUiName(manifests.get(skill.pluginId), skill.pluginName)}
                </span>
                <span
                  className={`settings-capability-state${skill.callable ? ' is-callable' : ''}`}
                >
                  {stateLabel(skill)}
                </span>
              </div>
            ))}
          </>
        )}
      </div>
      <div className="settings-toggle-block">
        <div className="settings-toggle-head">
          <h4>{t('功能开关')}</h4>
          <span>
            {t('{enabled}/{total} 已启用', {
              enabled: enabledCount,
              total: visible.length,
            })}
          </span>
        </div>
        <p className="settings-capabilities-note">
          {t('按插件声明的类别分组，可整组启停；关闭后入口从界面移除，重新启用无需重启。')}
        </p>
        {groups.map((group) => {
          const enabledInGroup = group.items.filter((item) => item.enabled).length
          const allEnabled = enabledInGroup === group.items.length
          const allDisabled = enabledInGroup === 0
          const busy = pendingGroup === group.category
          return (
            <div key={group.category} className="settings-capability-group">
              <h4>
                {t(group.label)}
                <small>
                  {t('{enabled}/{total}', {
                    enabled: enabledInGroup,
                    total: group.items.length,
                  })}
                </small>
                <span className="settings-capability-group-actions">
                  <button
                    type="button"
                    disabled={busy || allEnabled}
                    onClick={() => void toggleGroup(group, true)}
                  >
                    {t('全部启用')}
                  </button>
                  <button
                    type="button"
                    disabled={busy || allDisabled}
                    onClick={() => void toggleGroup(group, false)}
                  >
                    {t('全部停用')}
                  </button>
                </span>
              </h4>
              {group.items.map((resource) => (
                <label key={resource.key} className="settings-capability-row">
                  <span className="settings-capability-copy">
                    <strong>{pluginResourceUiLabel(resource)}</strong>
                    <small>
                      {resource.pluginId.startsWith('builtin.') ? t('内置') : resource.pluginId}
                      {' · '}
                      {t(resource.slotLabel)}
                    </small>
                  </span>
                  {resource.toggleable ? (
                    <input
                      type="checkbox"
                      role="switch"
                      checked={resource.enabled}
                      disabled={pending === resource.key}
                      onChange={() => void toggle(resource)}
                    />
                  ) : (
                    <span className="settings-capability-fixed">{t('固定开启')}</span>
                  )}
                </label>
              ))}
            </div>
          )
        })}
      </div>
      {error && (
        <div className="dialog-error" role="alert">
          {error}
        </div>
      )}
      <details className="settings-advanced">
        <summary>{t('高级：槽位顺序与优先级')}</summary>
        <div className="settings-advanced-body">
          <SlotConfigSection />
        </div>
      </details>
      <p className="settings-capabilities-note">{t('所有设置只写入本机数据库。')}</p>
    </div>
  )
}

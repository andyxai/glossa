import { useEffect, useState } from 'react'
import {
  clearPluginDiagnostics,
  listPluginDiagnostics,
  subscribePluginDiagnostics,
  type PluginDiagnosticEvent,
  type PluginDiagnosticKind,
  type PluginDiagnosticLevel,
} from '../lib/plugin-diagnostics'
import { useI18n } from '../lib/i18n'
import { PanelHeader } from './ui'

const kindText = (kind: PluginDiagnosticKind): string => {
  if (kind === 'ready') return '就绪'
  if (kind === 'log') return '日志'
  if (kind === 'call') return '调用'
  return '异常'
}

const levelText = (level: PluginDiagnosticLevel): string => {
  if (level === 'warn') return '警告'
  if (level === 'error') return '错误'
  return '信息'
}

/**
 * 单插件运行记录：内存环快照，随插件宿主事件实时更新。
 * 不落库、不进助手提示词；清空只影响当前会话。
 */
export const PluginDiagnosticsPanel = ({ pluginId }: { pluginId: string }) => {
  const { t } = useI18n()
  const [events, setEvents] = useState<PluginDiagnosticEvent[]>(() =>
    listPluginDiagnostics(pluginId),
  )

  useEffect(() => {
    setEvents(listPluginDiagnostics(pluginId))
    return subscribePluginDiagnostics(() => setEvents(listPluginDiagnostics(pluginId)))
  }, [pluginId])

  return (
    <div className="settings-plugin-consent">
      <PanelHeader
        title={t('运行记录')}
        actions={
          <button
            type="button"
            className="dialog-button"
            disabled={events.length === 0}
            onClick={() => clearPluginDiagnostics(pluginId)}
          >
            {t('清空')}
          </button>
        }
      />
      {events.length === 0 ? (
        <p className="settings-capabilities-note">{t('暂无运行记录。')}</p>
      ) : (
        events.map((event, index) => (
          <p
            key={`${event.at}-${index}`}
            className={
              event.level === 'error'
                ? 'settings-capabilities-note settings-plugin-broken'
                : 'settings-capabilities-note'
            }
            style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
          >
            {new Date(event.at).toLocaleTimeString()} · {t(kindText(event.kind))} /{' '}
            {t(levelText(event.level))} · {event.message}
          </p>
        ))
      )}
    </div>
  )
}

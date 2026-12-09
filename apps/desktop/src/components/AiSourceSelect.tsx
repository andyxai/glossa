import { useEffect, useState } from 'react'
import { useI18n } from '../lib/i18n'
import {
  AI_SOURCES_CHANGED,
  loadAiSettings,
  normalizeAiSource,
  type AiSettings,
  type AiSourceId,
} from '../services/ai/settings.ts'
import { detectAiCli, sourceOptions, type AiSourceOption } from '../services/ai/sources.ts'
import { SettingsIcon } from './icons'
import { FeatureHint } from './FeatureHint'
import { FormSelect } from './ui/FormSelect'

export function useAiSources() {
  const [value, setValue] = useState<{ settings: AiSettings; options: AiSourceOption[] } | null>(
    null,
  )
  useEffect(() => {
    let generation = 0
    const refresh = () => {
      const current = ++generation
      void Promise.all([loadAiSettings(), detectAiCli().catch(() => [])])
        .then(([settings, cli]) => {
          if (current === generation) setValue({ settings, options: sourceOptions(settings, cli) })
        })
        .catch(() => {
          if (current === generation) setValue(null)
        })
    }
    refresh()
    window.addEventListener(AI_SOURCES_CHANGED, refresh)
    window.addEventListener('focus', refresh)
    return () => {
      generation += 1
      window.removeEventListener(AI_SOURCES_CHANGED, refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [])
  return value
}

const groups = [
  ['local', '本地模型'],
  ['online', '在线 LLM'],
  ['cli', '本机 CLI'],
] as const

interface AiSourceSelectProps {
  label: string
  value: AiSourceId | undefined
  options: AiSourceOption[]
  defaultLabel?: string
  onChange: (value: AiSourceId | undefined) => void
  disabled?: boolean
}

export function AiSourceSelect({
  label,
  value,
  options,
  defaultLabel,
  onChange,
  disabled,
}: AiSourceSelectProps) {
  const { t } = useI18n()
  return (
    <FormSelect
      aria-label={label}
      value={value ?? ''}
      disabled={disabled}
      onChange={(event) => onChange(normalizeAiSource(event.currentTarget.value))}
    >
      <option value="">{defaultLabel ?? t('沿用默认 AI 服务')}</option>
      {value && !options.some((item) => item.id === value) && (
        <option value={value} disabled>
          {t('所选来源不可用')}
        </option>
      )}
      {groups.map(([kind, name]) => {
        const matches = options.filter((item) => item.kind === kind)
        return (
          matches.length > 0 && (
            <optgroup key={kind} label={t(name)}>
              {matches.map((item) => (
                <option key={item.id} value={item.id} disabled={item.disabled}>
                  {item.label}
                </option>
              ))}
            </optgroup>
          )
        )
      })}
    </FormSelect>
  )
}

export function AiSourceControls({
  onOpenSettings,
  ...select
}: AiSourceSelectProps & { onOpenSettings?(): void }) {
  const { t } = useI18n()
  return (
    <div className="assistant-source-row">
      <AiSourceSelect {...select} />
      {onOpenSettings && (
        <FeatureHint
          as="button"
          type="button"
          className="assistant-source-settings"
          aria-label={t('AI 与模型')}
          message={t('AI 与模型')}
          onClick={onOpenSettings}
        >
          <SettingsIcon width={16} height={16} aria-hidden="true" />
        </FeatureHint>
      )}
    </div>
  )
}

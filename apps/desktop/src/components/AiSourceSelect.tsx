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

export function AiSourceSelect({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string
  value: AiSourceId | undefined
  options: AiSourceOption[]
  onChange: (value: AiSourceId | undefined) => void
  disabled?: boolean
}) {
  const { t } = useI18n()
  return (
    <select
      aria-label={label}
      value={value ?? ''}
      disabled={disabled}
      onChange={(event) => onChange(normalizeAiSource(event.currentTarget.value))}
    >
      <option value="">{t('沿用默认 AI 服务')}</option>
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
    </select>
  )
}

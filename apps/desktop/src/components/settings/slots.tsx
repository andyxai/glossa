import { useI18n } from '../../lib/i18n'
import { useContext, useState, useEffect, Fragment } from 'react'
import { type PluginSlotSettings, loadPluginSlots } from '../../lib/settings'
import { savePluginSlotSettings } from '../../services/plugins/slots.ts'
import { PROVIDER_SLOTS, SLOT_LABELS } from '../../lib/plugins'
import { registry, slotParameterError, SLOTS } from '@glossa/core'
import { SettingsScopeContext, messageOf } from './contracts.tsx'

export const SlotConfigSection = () => {
  const { t } = useI18n()
  const scope = useContext(SettingsScopeContext)
  const [choice, setChoice] = useState<'global' | 'book'>(scope.bookId ? 'book' : 'global')
  const [globalSlots, setGlobalSlots] = useState<PluginSlotSettings>({})
  const [bookSlots, setBookSlots] = useState<PluginSlotSettings>({})
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void loadPluginSlots(scope.bookId)
      .then((loaded) => {
        if (cancelled) return
        setGlobalSlots(loaded.global)
        setBookSlots(loaded.book)
      })
      .catch((cause) => {
        if (!cancelled) setError(messageOf(cause))
      })
    return () => {
      cancelled = true
    }
  }, [scope.bookId])

  const useBook = choice === 'book' && Boolean(scope.bookId)
  const slots = useBook ? bookSlots : globalSlots
  const storageScope = useBook ? (scope.bookId as string) : 'global'

  const persist = async (next: PluginSlotSettings, key: string) => {
    setPending(key)
    setError(null)
    try {
      await savePluginSlotSettings(storageScope, next)
      if (useBook) setBookSlots(next)
      else setGlobalSlots(next)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setPending(null)
    }
  }

  const ordered = (slot: (typeof PROVIDER_SLOTS)[number]) => {
    const entries = registry.listOrdered(slot)
    const order = slots[slot]?.order ?? []
    const ranked = order
      .map((id) => entries.find((entry) => entry.id === id))
      .filter((entry): entry is (typeof entries)[number] => entry !== undefined)
    return [...ranked, ...entries.filter((entry) => !order.includes(entry.id))]
  }

  const writeSlot = (
    slot: (typeof PROVIDER_SLOTS)[number],
    value: {
      order?: string[]
      disabled?: string[]
      parameters?: Record<string, Record<string, boolean | number | string>>
    },
  ): PluginSlotSettings => {
    const next = { ...slots }
    const merged = { ...slots[slot], ...value }
    if (
      (merged.order?.length ?? 0) > 0 ||
      (merged.disabled?.length ?? 0) > 0 ||
      Object.keys(merged.parameters ?? {}).length > 0
    ) {
      next[slot] = merged
    } else {
      delete next[slot]
    }
    return next
  }

  const setParameter = (
    slot: (typeof PROVIDER_SLOTS)[number],
    providerId: string,
    key: string,
    value: boolean | number | string | undefined,
  ) => {
    const current = { ...(slots[slot]?.parameters ?? {}) }
    const provider = { ...(current[providerId] ?? {}) }
    if (value === undefined) delete provider[key]
    else {
      const message = slotParameterError(slot, key, value)
      if (message) {
        setError(`${key} ${message}`)
        return
      }
      provider[key] = value
    }
    if (Object.keys(provider).length > 0) current[providerId] = provider
    else delete current[providerId]
    void persist(writeSlot(slot, { parameters: current }), `param:${slot}:${providerId}`)
  }

  const resetParameters = (slot: (typeof PROVIDER_SLOTS)[number], providerId: string) => {
    const current = { ...(slots[slot]?.parameters ?? {}) }
    delete current[providerId]
    void persist(writeSlot(slot, { parameters: current }), `reset-param:${slot}:${providerId}`)
  }

  const move = (slot: (typeof PROVIDER_SLOTS)[number], id: string, delta: -1 | 1) => {
    const ids = ordered(slot).map((entry) => entry.id)
    const index = ids.indexOf(id)
    const target = index + delta
    if (index < 0 || target < 0 || target >= ids.length) return
    ;[ids[index], ids[target]] = [ids[target], ids[index]]
    void persist(writeSlot(slot, { ...slots[slot], order: ids }), `move:${slot}`)
  }

  const toggleDisabled = (slot: (typeof PROVIDER_SLOTS)[number], id: string, enabled: boolean) => {
    const current = new Set(slots[slot]?.disabled ?? [])
    if (enabled) current.delete(id)
    else current.add(id)
    void persist(
      writeSlot(slot, { ...slots[slot], disabled: [...current] }),
      `toggle:${slot}:${id}`,
    )
  }

  const activeSlots = PROVIDER_SLOTS.filter((slot) => registry.listOrdered(slot).length > 0)

  return (
    <div className="settings-slot-config">
      <div className="settings-slot-head is-scope-only">
        <label className="settings-slot-scope">
          <span>{t('作用范围')}</span>
          <select
            value={useBook ? 'book' : 'global'}
            disabled={pending !== null}
            onChange={(event) => setChoice(event.target.value === 'book' ? 'book' : 'global')}
          >
            <option value="global">{t('全局')}</option>
            {scope.bookId && (
              <option value="book">
                {scope.bookTitle ? t('本书：{title}', { title: scope.bookTitle }) : t('本书')}
              </option>
            )}
          </select>
        </label>
      </div>
      <p className="settings-capabilities-note">
        {t(
          '顺序靠前的 provider 优先解析；被禁用的 provider 不参与解析，问答入口会随 action.ask 一起消失。本书配置覆盖全局，删除本书条目即恢复全局。',
        )}
      </p>
      {activeSlots.map((slot) => {
        const entries = ordered(slot)
        const disabled = new Set(slots[slot]?.disabled ?? [])
        const definitions = SLOTS[slot].parameters ?? []
        return (
          <div key={slot} className="settings-capability-group">
            <h4>
              {t(SLOT_LABELS[slot])}
              <small>{slot}</small>
            </h4>
            {entries.map((entry, index) => (
              <Fragment key={entry.id}>
                <div className="settings-capability-row settings-slot-row">
                  <span className="settings-slot-order">{index + 1}</span>
                  <span className="settings-capability-copy">
                    <strong>{entry.id}</strong>
                    <small>
                      {entry.order === undefined
                        ? ''
                        : t('注册顺序 {order}', { order: entry.order })}
                    </small>
                  </span>
                  <span className="settings-slot-actions">
                    <button
                      type="button"
                      className="dialog-button"
                      aria-label={t('上移 {name}', { name: entry.id })}
                      disabled={pending !== null || index === 0}
                      onClick={() => move(slot, entry.id, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="dialog-button"
                      aria-label={t('下移 {name}', { name: entry.id })}
                      disabled={pending !== null || index === entries.length - 1}
                      onClick={() => move(slot, entry.id, 1)}
                    >
                      ↓
                    </button>
                    <label className="settings-slot-enabled">
                      <input
                        type="checkbox"
                        role="switch"
                        checked={!disabled.has(entry.id)}
                        disabled={pending !== null}
                        onChange={(event) => toggleDisabled(slot, entry.id, event.target.checked)}
                      />
                      <span>{disabled.has(entry.id) ? t('已禁用') : t('启用')}</span>
                    </label>
                  </span>
                </div>
                {definitions.length > 0 && (
                  <div className="settings-slot-params">
                    {definitions.map((parameter) => {
                      const override = slots[slot]?.parameters?.[entry.id]?.[parameter.key]
                      const effective =
                        registry.parameters(slot, entry.id)?.[parameter.key] ?? parameter.default
                      const value = override ?? effective
                      const commit = (next: boolean | number | string | undefined) =>
                        setParameter(slot, entry.id, parameter.key, next)
                      return (
                        <label key={parameter.key} className="settings-slot-param">
                          <span>{parameter.key}</span>
                          {parameter.type === 'boolean' ? (
                            <input
                              type="checkbox"
                              checked={Boolean(value)}
                              disabled={pending !== null}
                              onChange={(event) => commit(event.target.checked)}
                            />
                          ) : parameter.type === 'enum' ? (
                            <select
                              value={String(value)}
                              disabled={pending !== null}
                              onChange={(event) => commit(event.target.value)}
                            >
                              {(parameter.values ?? []).map((item) => (
                                <option key={item} value={item}>
                                  {item}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              key={`${entry.id}:${parameter.key}:${String(value)}`}
                              type={parameter.type === 'string' ? 'text' : 'number'}
                              defaultValue={String(value)}
                              min={parameter.min}
                              max={parameter.max}
                              step={parameter.type === 'integer' ? 1 : 'any'}
                              disabled={pending !== null}
                              onBlur={(event) => {
                                const raw = event.target.value.trim()
                                if (raw === '') return commit(undefined)
                                const next = parameter.type === 'string' ? raw : Number(raw)
                                commit(next)
                              }}
                            />
                          )}
                        </label>
                      )
                    })}
                    <button
                      type="button"
                      className="dialog-button"
                      disabled={pending !== null}
                      onClick={() => resetParameters(slot, entry.id)}
                    >
                      {t('恢复默认')}
                    </button>
                  </div>
                )}
              </Fragment>
            ))}
            {slots[slot] && (
              <div className="ai-actions">
                <button
                  type="button"
                  className="dialog-button"
                  disabled={pending !== null}
                  onClick={() => void persist(writeSlot(slot, {}), `reset:${slot}`)}
                >
                  {t('恢复默认')}
                </button>
              </div>
            )}
          </div>
        )
      })}
      {error && (
        <div className="dialog-error" role="alert">
          {error}
        </div>
      )}
    </div>
  )
}

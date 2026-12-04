import { useEffect, useMemo, useRef, useState } from 'react'
import type { CommandView } from '../lib/commands'
import { useFocusTrap } from '../lib/use-focus-trap'
import { useI18n } from '../lib/i18n'
import './command-palette.css'

interface Props {
  commands: CommandView[]
  onClose(): void
}

const matches = (command: CommandView, query: string): boolean => {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  return [command.label, ...command.keywords].some((text) => text.toLowerCase().includes(needle))
}

export const CommandPalette = ({ commands, onClose }: Props) => {
  const { locale, t } = useI18n()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  useFocusTrap(panelRef, { initialFocus: inputRef })

  const localized = useMemo(
    () =>
      commands.map((command) => ({
        ...command,
        label: t(command.label),
        hint: command.hint ? t(command.hint) : undefined,
      })),
    [commands, locale, t],
  )

  const filtered = useMemo(
    () => localized.filter((command) => matches(command, query)),
    [localized, query],
  )

  useEffect(() => {
    setActive(0)
  }, [query])

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true })
  }, [])

  const run = (command: CommandView | undefined) => {
    if (!command) return
    onClose()
    command.onRun()
  }

  return (
    <div
      className="command-layer"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={panelRef}
        className="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label={t('命令面板')}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            if (filtered.length > 0) setActive((current) => (current + 1) % filtered.length)
          } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            if (filtered.length > 0) {
              setActive((current) => (current - 1 + filtered.length) % filtered.length)
            }
          } else if (event.key === 'Enter') {
            event.preventDefault()
            run(filtered[active])
          } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onClose()
          }
        }}
      >
        <input
          ref={inputRef}
          className="command-input"
          type="text"
          role="combobox"
          aria-label={t('搜索命令')}
          aria-expanded="true"
          aria-controls="command-palette-list"
          aria-activedescendant={
            filtered[active] ? `command-option-${filtered[active].id}` : undefined
          }
          placeholder={t('输入命令…')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ul id="command-palette-list" className="command-list" role="listbox">
          {filtered.map((command, index) => (
            <li
              id={`command-option-${command.id}`}
              key={command.id}
              role="option"
              aria-selected={index === active}
              className="command-item"
              data-active={index === active || undefined}
              onPointerEnter={() => setActive(index)}
              onClick={() => run(command)}
            >
              <span>{command.label}</span>
              {command.source && <small className="command-source">{command.source}</small>}
              {command.hint && <kbd>{command.hint}</kbd>}
            </li>
          ))}
        </ul>
        {filtered.length === 0 && (
          <p className="command-empty" role="status">
            {t('没有匹配的命令')}
          </p>
        )}
      </div>
    </div>
  )
}

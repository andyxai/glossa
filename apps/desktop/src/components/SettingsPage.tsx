import { PluginFrame } from './PluginFrame'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  settingsSections,
  SettingsScopeContext,
  type SettingsPageSection,
} from './settings/sections'
import { useI18n } from '../lib/i18n'
import { PLUGIN_SETTINGS_CHANGED } from '../lib/plugins'
import {
  ArchiveIcon,
  ArrowLeftIcon,
  AssistantIcon,
  BoltIcon,
  BookIcon,
  ChartIcon,
  ChevronRightIcon,
  InfoIcon,
  LanguagesIcon,
  LayoutIcon,
  LearningIcon,
  SearchIcon,
  SettingsIcon,
} from './icons'
import './settings/settings-groups.css'

interface Props {
  onClose(): void
  /** 阅读器内打开时传入当前书，槽位配置可落到本书。 */
  bookId?: string | null
  bookTitle?: string
  /** 首次打开时定位到指定分区（例如引导里的「使用在线模型」）。 */
  initialSection?: string
}

const FOCUSABLE =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

const SECTION_ICONS: Record<string, typeof SettingsIcon> = {
  'settings.reading-tools': BookIcon,
  'settings.learning': LearningIcon,
  'settings.language': LanguagesIcon,
  'settings.ai': AssistantIcon,
  'settings.capabilities': BoltIcon,
  'settings.appearance': LayoutIcon,
  'settings.data-sync': ArchiveIcon,
  'settings.about': InfoIcon,
  'settings.semantic': SearchIcon,
  'settings.observability': ChartIcon,
  'settings.display': LayoutIcon,
}

/** 插件注入分区的宿主：导航上紧跟「插件」分区之后。 */
const PLUGIN_HOST_SECTION_ID = 'settings.capabilities'

export const SettingsPage = ({ onClose, bookId = null, bookTitle, initialSection }: Props) => {
  const { t, locale, formattingLocale } = useI18n()
  const pageRef = useRef<HTMLDivElement>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  const restoreRef = useRef<HTMLElement | null>(null)
  const [sections, setSections] = useState<SettingsPageSection[]>(settingsSections)
  const [activeId, setActiveId] = useState(() => {
    const available = settingsSections()
    return initialSection && available.some((section) => section.id === initialSection)
      ? initialSection
      : (available[0]?.id ?? '')
  })
  // 「高级」折叠组默认收起；定位到组内分区（如引导深链）时自动展开。
  const [advancedOpen, setAdvancedOpen] = useState(() =>
    sections.some((section) => section.group === 'advanced' && section.id === activeId),
  )

  useEffect(() => {
    restoreRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const timer = window.setTimeout(() => pageRef.current?.focus(), 0)
    return () => {
      window.clearTimeout(timer)
      restoreRef.current?.focus()
    }
  }, [])

  useEffect(() => {
    const sync = () => {
      const next = settingsSections()
      setSections(next)
      setActiveId((current) =>
        next.some((section) => section.id === current) ? current : (next[0]?.id ?? ''),
      )
    }
    sync()
    window.addEventListener(PLUGIN_SETTINGS_CHANGED, sync)
    return () => window.removeEventListener(PLUGIN_SETTINGS_CHANGED, sync)
  }, [locale, formattingLocale])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== 'Tab') return
      const page = pageRef.current
      if (!page) return
      const focusables = Array.from(page.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (element) => element.offsetParent !== null,
      )
      if (focusables.length === 0) return
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const active = sections.find((section) => section.id === activeId) ?? sections[0]

  // 活动分区落在「高级」组内时保持展开（深链、插件热重载后的回退定位都适用）。
  useEffect(() => {
    if (active?.group === 'advanced') setAdvancedOpen(true)
  }, [active])

  const advancedSections = sections.filter((section) => section.group === 'advanced')
  const primarySections = (() => {
    const user = sections.filter((section) => !section.group)
    const injected = sections.filter((section) => section.group === 'plugin')
    if (injected.length === 0) return user
    // 注入分区跟随宿主「插件」；宿主被禁用时退到用户分区末尾。
    const hostIndex = user.findIndex((section) => section.id === PLUGIN_HOST_SECTION_ID)
    const insertAt = hostIndex >= 0 ? hostIndex + 1 : user.length
    return [...user.slice(0, insertAt), ...injected, ...user.slice(insertAt)]
  })()

  const renderNavItem = (section: SettingsPageSection, sub = false) => {
    const Icon = SECTION_ICONS[section.id] ?? SettingsIcon
    return (
      <button
        key={section.id}
        type="button"
        className={`settings-nav-item${sub ? ' settings-nav-subitem' : ''}${section.id === active?.id ? ' is-active' : ''}`}
        aria-current={section.id === active?.id ? 'page' : undefined}
        onClick={() => {
          setActiveId(section.id)
          pageRef.current?.scrollTo({ top: 0 })
        }}
      >
        <Icon width={16} height={16} />
        {t(section.title)}
      </button>
    )
  }

  return createPortal(
    <div
      ref={pageRef}
      className="settings-page"
      role="dialog"
      aria-modal="true"
      aria-label={t('设置')}
      tabIndex={-1}
    >
      <header className="settings-topbar">
        <div className="settings-topbar-inner">
          <button
            ref={backRef}
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label={t('返回')}
            title={t('返回（Esc）')}
          >
            <ArrowLeftIcon className="settings-back-arrow" />
          </button>
          <div className="settings-topbar-title">
            <h1>{t('设置')}</h1>
            <p>
              {bookId
                ? t('书籍级设置作用于《{title}》，其余偏好保存在本机。', {
                    title: bookTitle ?? t('当前书籍'),
                  })
                : t('偏好保存在本机，新建书籍会沿用这里的启停状态。')}
            </p>
          </div>
        </div>
      </header>

      <div className="settings-body">
        <nav className="settings-nav" aria-label={t('设置分区')}>
          {primarySections.map((section) => renderNavItem(section))}
          {advancedSections.length > 0 && (
            <>
              <button
                type="button"
                className="settings-nav-item settings-nav-group"
                aria-expanded={advancedOpen}
                aria-controls={advancedOpen ? 'settings-nav-advanced' : undefined}
                onClick={() => setAdvancedOpen((open) => !open)}
              >
                <ChevronRightIcon width={16} height={16} className="settings-nav-chevron" />
                {t('高级')}
              </button>
              {advancedOpen && (
                <div
                  id="settings-nav-advanced"
                  className="settings-nav-advanced"
                  role="group"
                  aria-label={t('高级')}
                >
                  {advancedSections.map((section) => renderNavItem(section, true))}
                </div>
              )}
            </>
          )}
          <p className="settings-nav-note">{t('所有设置只写入本机数据库。')}</p>
        </nav>

        <main className="settings-main">
          {active && (
            <header className="settings-main-head">
              <h2>{t(active.title)}</h2>
              {active.description && <p>{t(active.description)}</p>}
            </header>
          )}

          <SettingsScopeContext.Provider value={{ bookId, bookTitle }}>
            {sections.map((section) => (
              <div
                key={section.id}
                className="settings-section-panel"
                hidden={section.id !== active?.id}
              >
                {'frame' in section ? (
                  <PluginFrame contribution={section.frame} />
                ) : (
                  <section.render />
                )}
              </div>
            ))}
          </SettingsScopeContext.Provider>
        </main>
      </div>
    </div>,
    document.body,
  )
}

import { useEffect, useState } from 'react'
import { HomeEditor } from './HomeEditor'
import { AppHeader, type AppView } from '../AppHeader'
import { HeaderMenu } from '../HeaderMenu'
import { BookImportMenu } from '../BookImportMenu'
import { isAndroidShell } from '../../lib/api'
import { BookIcon, HomeIcon, LayoutIcon, SettingsIcon } from '../icons'
import type { Book } from '../../lib/types'
import { createPage, getScreenLayout, withScreenLayout } from '../../lib/home/config'
import {
  move as moveModule,
  pageRows,
  setSpan as setModuleSpan,
  spanOf,
  type MoveDirection,
} from '../../lib/home/layout'
import { homeModule, moduleDefaults } from '../../lib/home/registry'
import { PLUGIN_SETTINGS_CHANGED } from '../../lib/plugins'
import { useI18n } from '../../lib/i18n'
import './modules'
import type { HomeConfig, ModuleSettingValue, ScreenLayout, Span } from '../../lib/home/types'

interface Props {
  books: Book[]
  loading: boolean
  error: string | null
  notice: string | null
  folderReminder?: React.ReactNode
  dragging: boolean
  config: HomeConfig
  screenId: string
  onConfigChange(next: HomeConfig): void
  onScreenChange(id: string): void
  onOpen(book: Book): void
  onNavigate(view: AppView): void
  onOpenLibrary(): void
  onOpenSettings(): void
  onImport(): void
  importing: boolean
  onScanFolders?(): void
  onImportDownloads?(): void
  onReload(): Promise<void>
}

const pruneLayout = (layout: ScreenLayout): ScreenLayout => {
  const placed = new Set(layout.pages.flatMap((page) => page.modules))
  const spans: ScreenLayout['spans'] = {}
  for (const [id, span] of Object.entries(layout.spans)) {
    if (placed.has(id)) spans[id] = span
  }
  const settings: ScreenLayout['settings'] = {}
  for (const [id, value] of Object.entries(layout.settings)) {
    if (placed.has(id)) settings[id] = value
  }
  return { ...layout, spans, settings }
}

export const Home = ({
  books,
  loading,
  error,
  notice,
  folderReminder,
  dragging,
  config,
  screenId,
  onConfigChange,
  onScreenChange,
  onOpen,
  onNavigate,
  onOpenLibrary,
  onOpenSettings,
  onImport,
  importing,
  onScanFolders,
  onImportDownloads,
  onReload,
}: Props) => {
  const { t } = useI18n()
  const android = isAndroidShell()
  const [editing, setEditing] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [pageIndex, setPageIndex] = useState(0)

  const layout = getScreenLayout(config, screenId)
  const page = layout.pages[pageIndex] ?? layout.pages[0]

  useEffect(() => {
    setPageIndex(0)
    setSelected(null)
  }, [screenId])

  useEffect(() => {
    if (pageIndex >= layout.pages.length) setPageIndex(Math.max(0, layout.pages.length - 1))
  }, [layout.pages.length, pageIndex])

  useEffect(() => {
    setSelected(null)
  }, [pageIndex])

  // 插件开关会改变模块可见性，但布局配置不动；收到通知后重算可见模块。
  const [, bumpPluginRevision] = useState(0)
  useEffect(() => {
    const sync = () => bumpPluginRevision((value) => value + 1)
    window.addEventListener(PLUGIN_SETTINGS_CHANGED, sync)
    return () => window.removeEventListener(PLUGIN_SETTINGS_CHANGED, sync)
  }, [])

  const commit = (next: ScreenLayout) =>
    onConfigChange(withScreenLayout(config, screenId, pruneLayout(next)))

  const commitPageModules = (modules: string[], extraSpans?: Record<string, Span>) => {
    const pages = layout.pages.map((item, index) =>
      index === pageIndex ? { ...item, modules } : item,
    )
    commit({ ...layout, pages, spans: { ...layout.spans, ...extraSpans } })
  }

  const handleSetSpan = (id: string, span: Span) => {
    if (!page) return
    const result = setModuleSpan(page.modules, layout.spans, id, span)
    commitPageModules(page.modules, result.spans)
  }

  const handleMove = (id: string, direction: MoveDirection) => {
    if (!page) return
    const result = moveModule(page.modules, layout.spans, id, direction)
    commitPageModules(result.ids, result.spans)
  }

  const handleAddModule = (id: string) => {
    const module = homeModule(id)
    if (!module || !page) return
    if (layout.pages.some((item) => item.modules.includes(id))) return
    commitPageModules([...page.modules, id], {
      ...layout.spans,
      [id]: module.defaultSpan,
    })
    setSelected(id)
  }

  const handleRemoveModule = (id: string) => {
    if (!page) return
    commitPageModules(page.modules.filter((moduleId) => moduleId !== id))
    if (selected === id) setSelected(null)
  }

  const handleMoveToPage = (id: string, target: number) => {
    if (target === pageIndex || target < 0 || target >= layout.pages.length) return
    const pages = layout.pages.map((item, index) => {
      if (index === pageIndex) {
        return { ...item, modules: item.modules.filter((moduleId) => moduleId !== id) }
      }
      if (index === target) {
        return { ...item, modules: [...item.modules, id] }
      }
      return item
    })
    commit({ ...layout, pages })
    setPageIndex(target)
  }

  const handleSetSetting = (id: string, key: string, value: ModuleSettingValue) => {
    commit({
      ...layout,
      settings: { ...layout.settings, [id]: { ...layout.settings[id], [key]: value } },
    })
  }

  const handleAddPage = () => {
    const pages = [...layout.pages, createPage(layout.pages.length)]
    commit({ ...layout, pages })
    setPageIndex(pages.length - 1)
  }

  const handleRenamePage = (index: number, name: string) => {
    commit({
      ...layout,
      pages: layout.pages.map((item, position) => (position === index ? { ...item, name } : item)),
    })
  }

  const handleDeletePage = (index: number) => {
    if (layout.pages.length <= 1) return
    const pages = layout.pages.filter((_item, position) => position !== index)
    commit({ ...layout, pages })
    setPageIndex(Math.max(0, Math.min(pageIndex, pages.length - 1)))
  }

  const handleMovePage = (index: number, delta: number) => {
    const target = index + delta
    if (target < 0 || target >= layout.pages.length) return
    const pages = [...layout.pages]
    ;[pages[index], pages[target]] = [pages[target], pages[index]]
    commit({ ...layout, pages })
    setPageIndex(target)
  }

  const hideEmptyRecent =
    android && !editing && books.length === 0 && page?.modules.includes('continue')
  const showHomeToolbar =
    !android || editing || config.screens.length > 0 || layout.pages.length > 1

  const rows = page
    ? pageRows(
        page.modules.filter(
          (id) => homeModule(id) !== undefined && !(hideEmptyRecent && id === 'recent'),
        ),
        layout.spans,
      )
    : []

  const renderModule = (id: string) => {
    const module = homeModule(id)
    if (!module) return null
    const settings = moduleDefaults(module, layout.settings[id])
    const ModuleView = module.render
    const isSelected = editing && selected === id
    const title = t(module.title)

    return (
      <section
        key={id}
        className={`home-module${module.bare ? ' is-bare' : ''}${isSelected ? ' is-selected' : ''}`}
        style={{ gridColumn: `span ${spanOf(layout.spans, id)}` }}
        aria-label={module.bare ? undefined : title}
      >
        {!module.bare && (
          <header className="home-module-head">
            <h2>{title}</h2>
          </header>
        )}
        <div className="home-module-body" inert={editing || undefined}>
          <ModuleView
            books={books}
            settings={settings}
            onOpen={onOpen}
            onOpenLibrary={onOpenLibrary}
            onImport={onImport}
            onReload={onReload}
          />
        </div>
        {editing && (
          <button
            type="button"
            className="home-module-hit"
            aria-label={t('选择{name}模块', { name: title })}
            aria-pressed={isSelected}
            onClick={() => setSelected(id)}
          />
        )}
      </section>
    )
  }

  return (
    <div
      className={`home-shell${android ? ' home-shell-android' : ''}${editing ? ' is-editing' : ''}`}
    >
      <AppHeader active="home" subtitle={t('可自定义的阅读首页')} onNavigate={onNavigate}>
        <button
          type="button"
          className="icon-button"
          onClick={onOpenSettings}
          aria-label={t('设置')}
          title={t('设置')}
        >
          <SettingsIcon />
        </button>
        {android && (
          <HeaderMenu
            label={t('更多操作')}
            items={[
              {
                label: t(editing ? '退出编辑' : '编辑布局'),
                icon: <LayoutIcon width={17} height={17} />,
                onSelect: () => {
                  setEditing(!editing)
                  setSelected(null)
                },
              },
            ]}
          />
        )}
        <BookImportMenu
          onImport={onImport}
          onScanFolders={onScanFolders}
          onImportDownloads={onImportDownloads}
          importing={importing}
          compact
        />
      </AppHeader>

      <div className="home-content">
        {showHomeToolbar && (
          <div className="home-toolbar">
            {config.screens.length > 0 && (
              <label className="home-screen-picker">
                <HomeIcon width={16} height={16} />
                <select
                  value={screenId}
                  aria-label={t('选择屏')}
                  onChange={(event) => onScreenChange(event.target.value)}
                >
                  <option value="home">{t('书房')}</option>
                  {config.screens.map((screen) => (
                    <option key={screen.id} value={screen.id}>
                      {screen.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {(layout.pages.length > 1 || editing) && (
              <div className="home-page-tabs" role="tablist" aria-label={t('书房页面')}>
                {layout.pages.map((item, index) => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={index === pageIndex}
                    className="home-page-tab"
                    onClick={() => setPageIndex(index)}
                  >
                    {item.name}
                  </button>
                ))}
              </div>
            )}
            {(!android || editing) && (
              <button
                type="button"
                className={`ghost-button home-edit-toggle${editing ? ' is-active' : ''}`}
                onClick={() => {
                  setEditing((value) => !value)
                  setSelected(null)
                }}
              >
                <LayoutIcon width={17} height={17} />
                {editing ? t('退出编辑') : t('编辑布局')}
              </button>
            )}
          </div>
        )}

        {error && <div className="error-banner">{error}</div>}
        {notice && (
          <div className="notice-banner" role="status">
            {notice}
          </div>
        )}
        {folderReminder}

        {loading ? (
          <div className="library-state">
            <div className="spinner" />
            <p>{t('正在整理书房…')}</p>
          </div>
        ) : rows.length === 0 ? (
          <div className="library-state empty home-empty-page">
            <div className="empty-icon">
              <LayoutIcon width={28} height={28} />
            </div>
            <h2>{t('这页还没有模块')}</h2>
            <p>{t('进入“编辑布局”，从左下角添加继续阅读、最近在读、阅读统计等模块。')}</p>
            {!editing && (
              <button type="button" className="primary-button" onClick={() => setEditing(true)}>
                {t('编辑布局')}
              </button>
            )}
          </div>
        ) : (
          <main className="home-pages">
            {rows.map((row, index) => (
              <div className="home-row" key={`${page.id}-${index}`}>
                {row.cols.flatMap((column) => column.ids).map(renderModule)}
              </div>
            ))}
          </main>
        )}

        {editing && (
          <HomeEditor
            config={config}
            screenId={screenId}
            layout={layout}
            pageIndex={pageIndex}
            selected={selected}
            onSelect={setSelected}
            onDone={() => {
              setEditing(false)
              setSelected(null)
            }}
            onGoPage={setPageIndex}
            onSetSpan={handleSetSpan}
            onMove={handleMove}
            onRemove={handleRemoveModule}
            onMoveToPage={handleMoveToPage}
            onSetSetting={handleSetSetting}
            onAddModule={handleAddModule}
            onAddPage={handleAddPage}
            onRenamePage={handleRenamePage}
            onDeletePage={handleDeletePage}
            onMovePage={handleMovePage}
            onConfigChange={onConfigChange}
            onScreenChange={(id) => {
              onScreenChange(id)
              setPageIndex(0)
              setSelected(null)
            }}
          />
        )}

        {dragging && (
          <div className="drop-overlay" aria-hidden="true">
            <div className="drop-overlay-card">
              <BookIcon width={30} height={30} />
              <strong>{t('松开以导入')}</strong>
              <span>
                {t('支持 EPUB / PDF / TXT / Markdown / HTML / Word / 图片，文件只保存在本机')}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

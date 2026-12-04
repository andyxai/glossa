import {
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BoltIcon,
  BookIcon,
  ChartIcon,
  ClockIcon,
  CloseIcon,
  HistoryIcon,
  LayoutIcon,
  PlusIcon,
  QuoteIcon,
  SettingsIcon,
  ShelfIcon,
  SpaceIcon,
  TrashIcon,
} from '../icons'
import {
  createPreset,
  createScreen,
  withScreenLayout,
  BUILTIN_PRESETS,
} from '../../lib/home/config'
import { canMove, type MoveDirection } from '../../lib/home/layout'
import { currentFormattingLocale } from '../../lib/language'
import { useI18n } from '../../lib/i18n'
import { useFocusTrap } from '../../lib/use-focus-trap'
import {
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  homeModule,
  homeModules,
  moduleDefaults,
} from '../../lib/home/registry'
import {
  ACCENTS,
  ACCENT_LABELS,
  SPANS,
  type AccentId,
  type HomeConfig,
  type ModuleSettingValue,
  type ScreenLayout,
  type Span,
} from '../../lib/home/types'

const WIDTH_LABELS: Record<Span, string> = {
  2: '1/3',
  3: '1/2',
  4: '2/3',
  6: '整行',
}

// 色板预览消费 styles.css 的 --home-accent-* 预设 token，与 data-accent 作用域同源
const ACCENT_SWATCHES: Record<AccentId, string> = {
  sky: 'var(--home-accent-sky)',
  jade: 'var(--home-accent-jade)',
  cinnabar: 'var(--home-accent-cinnabar)',
  indigo: 'var(--home-accent-indigo)',
  ochre: 'var(--home-accent-ochre)',
  ink: 'var(--home-accent-ink)',
}

const MODULE_ICONS = {
  book: BookIcon,
  history: HistoryIcon,
  shelf: ShelfIcon,
  chart: ChartIcon,
  quote: QuoteIcon,
  clock: ClockIcon,
  bolt: BoltIcon,
  space: SpaceIcon,
} as const

const moduleIcon = (icon: string | undefined) =>
  (icon && MODULE_ICONS[icon as keyof typeof MODULE_ICONS]) || LayoutIcon

interface DialogProps {
  title: string
  onClose(): void
  children: ReactNode
  wide?: boolean
}

const Dialog = ({ title, onClose, children, wide = false }: DialogProps) => {
  const { t } = useI18n()
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  useFocusTrap(panelRef)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return createPortal(
    <div className="dialog-layer">
      <button
        type="button"
        className="dialog-backdrop"
        aria-label={t('关闭')}
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={panelRef}
        className={`dialog-panel home-dialog${wide ? ' is-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="home-dialog-head">
          <h2 className="dialog-title" id={titleId}>
            {title}
          </h2>
          <button type="button" className="icon-button" aria-label={t('关闭')} onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="home-dialog-body">{children}</div>
      </div>
    </div>,
    document.body,
  )
}

type Panel = 'add' | 'pages' | 'screens' | 'presets' | 'appearance' | 'module' | null

interface Props {
  config: HomeConfig
  screenId: string
  layout: ScreenLayout
  pageIndex: number
  selected: string | null
  onSelect(id: string | null): void
  onDone(): void
  onGoPage(index: number): void
  onSetSpan(id: string, span: Span): void
  onMove(id: string, direction: MoveDirection): void
  onRemove(id: string): void
  onMoveToPage(id: string, pageIndex: number): void
  onSetSetting(id: string, key: string, value: ModuleSettingValue): void
  onAddModule(id: string): void
  onAddPage(): void
  onRenamePage(index: number, name: string): void
  onDeletePage(index: number): void
  onMovePage(index: number, delta: number): void
  onConfigChange(next: HomeConfig): void
  onScreenChange(id: string): void
}

export const HomeEditor = ({
  config,
  screenId,
  layout,
  pageIndex,
  selected,
  onSelect,
  onDone,
  onGoPage,
  onSetSpan,
  onMove,
  onRemove,
  onMoveToPage,
  onSetSetting,
  onAddModule,
  onAddPage,
  onRenamePage,
  onDeletePage,
  onMovePage,
  onConfigChange,
  onScreenChange,
}: Props) => {
  const { t } = useI18n()
  const [panel, setPanel] = useState<Panel>(null)
  const [screenNameDraft, setScreenNameDraft] = useState('')
  const [presetNameDraft, setPresetNameDraft] = useState('')

  const selectedModule = selected ? homeModule(selected) : undefined
  const modules = homeModules()
  const page = layout.pages[pageIndex] ?? layout.pages[0]
  const selectionMove = selected ? canMove(page.modules, layout.spans, selected) : null
  const selectedPageIndex =
    selected !== null ? layout.pages.findIndex((item) => item.modules.includes(selected)) : -1
  const placed = new Set(layout.pages.flatMap((item) => item.modules))

  const renameFromInput = (event: FocusEvent<HTMLInputElement>, id: string) => {
    onConfigChange({
      ...config,
      screens: config.screens.map((screen) =>
        screen.id === id ? { ...screen, name: event.target.value.trim() || screen.name } : screen,
      ),
    })
  }

  const blurOnEnter = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') event.currentTarget.blur()
  }

  const presetLayout = (preset: { id: string; layout: ScreenLayout }): ScreenLayout => {
    const next = JSON.parse(JSON.stringify(preset.layout)) as ScreenLayout
    if (!preset.id.startsWith('builtin_')) return next
    return {
      ...next,
      pages: next.pages.map((item, index) => ({
        ...item,
        name: t('第 {index} 页', { index: index + 1 }),
      })),
    }
  }

  return (
    <>
      <div className="home-dock" role="toolbar" aria-label={t('布局编辑')}>
        <div className="home-dock-selected">
          {selected && selectedModule ? (
            <>
              <div className="home-dock-title">
                <strong>{t(selectedModule.title)}</strong>
                <button
                  type="button"
                  className="home-dock-close"
                  aria-label={t('取消选择')}
                  onClick={() => onSelect(null)}
                >
                  <CloseIcon width={16} height={16} />
                </button>
              </div>
              <div className="home-dock-group" role="group" aria-label={t('模块宽度')}>
                {SPANS.map((span) => (
                  <button
                    key={span}
                    type="button"
                    className="home-dock-chip"
                    aria-pressed={layout.spans[selected] === span}
                    onClick={() => onSetSpan(selected, span)}
                  >
                    {t(WIDTH_LABELS[span])}
                  </button>
                ))}
              </div>
              <div className="home-dock-group" role="group" aria-label={t('移动模块')}>
                <button
                  type="button"
                  className="home-dock-icon"
                  aria-label={t('左移')}
                  disabled={!selectionMove?.left}
                  onClick={() => onMove(selected, 'left')}
                >
                  <ArrowLeftIcon width={16} height={16} />
                </button>
                <button
                  type="button"
                  className="home-dock-icon"
                  aria-label={t('右移')}
                  disabled={!selectionMove?.right}
                  onClick={() => onMove(selected, 'right')}
                >
                  <ArrowRightIcon width={16} height={16} />
                </button>
                <button
                  type="button"
                  className="home-dock-icon"
                  aria-label={t('上移')}
                  disabled={!selectionMove?.up}
                  onClick={() => onMove(selected, 'up')}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="home-dock-icon"
                  aria-label={t('下移')}
                  disabled={!selectionMove?.down}
                  onClick={() => onMove(selected, 'down')}
                >
                  ↓
                </button>
              </div>
              {layout.pages.length > 1 && (
                <select
                  className="home-dock-select"
                  aria-label={t('所在页')}
                  value={selectedPageIndex}
                  onChange={(event) => onMoveToPage(selected, Number(event.target.value))}
                >
                  {layout.pages.map((item, index) => (
                    <option key={item.id} value={index}>
                      {t('移到 {name}', { name: item.name })}
                    </option>
                  ))}
                </select>
              )}
              {selectedModule.options && selectedModule.options.length > 0 && (
                <button type="button" className="home-dock-chip" onClick={() => setPanel('module')}>
                  <SettingsIcon width={15} height={15} />
                  {t('模块设置')}
                </button>
              )}
              <button
                type="button"
                className="home-dock-chip is-danger"
                onClick={() => {
                  onRemove(selected)
                  onSelect(null)
                }}
              >
                <TrashIcon width={15} height={15} />
                {t('移除')}
              </button>
            </>
          ) : (
            <span className="home-dock-hint">{t('点选任意模块，可调宽度、移动位置或移除')}</span>
          )}
        </div>
        <div className="home-dock-actions">
          <button type="button" className="home-dock-chip" onClick={() => setPanel('add')}>
            <PlusIcon width={15} height={15} />
            {t('添加模块')}
          </button>
          <button type="button" className="home-dock-chip" onClick={() => setPanel('pages')}>
            {t('页面')}
          </button>
          <button type="button" className="home-dock-chip" onClick={() => setPanel('screens')}>
            {t('自定义屏')}
          </button>
          <button type="button" className="home-dock-chip" onClick={() => setPanel('presets')}>
            {t('预设')}
          </button>
          <button type="button" className="home-dock-chip" onClick={() => setPanel('appearance')}>
            {t('外观')}
          </button>
          <button type="button" className="dialog-button primary home-dock-done" onClick={onDone}>
            {t('完成')}
          </button>
        </div>
      </div>

      {panel === 'add' && (
        <Dialog title={t('添加模块')} onClose={() => setPanel(null)} wide>
          <p className="home-dialog-hint">{t('模块会加到当前页末尾，之后可调宽度与位置。')}</p>
          {CATEGORY_ORDER.map((category) => (
            <div key={category} className="home-dialog-group">
              <h3>{t(CATEGORY_LABELS[category])}</h3>
              <div className="home-add-grid">
                {modules
                  .filter((module) => module.category === category)
                  .map((module) => {
                    const added = placed.has(module.id)
                    const Icon = moduleIcon(module.icon)
                    return (
                      <div key={module.id} className="home-add-card">
                        <span className="home-add-icon" aria-hidden="true">
                          <Icon width={18} height={18} />
                        </span>
                        <div className="home-add-text">
                          <strong>{t(module.title)}</strong>
                          <p>{t(module.description)}</p>
                        </div>
                        <button
                          type="button"
                          className="ghost-button"
                          disabled={added}
                          onClick={() => onAddModule(module.id)}
                        >
                          {added ? t('已添加') : t('添加')}
                        </button>
                      </div>
                    )
                  })}
              </div>
            </div>
          ))}
        </Dialog>
      )}

      {panel === 'pages' && (
        <Dialog title={t('页面')} onClose={() => setPanel(null)} wide>
          <p className="home-dialog-hint">{t('一个屏可以有多个页，用书桌上方的页签切换。')}</p>
          <div className="home-manage-list">
            {layout.pages.map((item, index) => (
              <div key={item.id} className="home-manage-row">
                <input
                  defaultValue={item.name}
                  aria-label={t('第 {index} 页名称', { index: index + 1 })}
                  onBlur={(event) => {
                    const value = event.target.value.trim()
                    if (value && value !== item.name) onRenamePage(index, value)
                  }}
                  onKeyDown={blurOnEnter}
                />
                <span className="home-manage-meta">
                  {t('{count} 个模块', { count: item.modules.length })}
                </span>
                <button type="button" className="ghost-button" onClick={() => onGoPage(index)}>
                  {t('查看')}
                </button>
                <button
                  type="button"
                  className="home-dock-icon"
                  aria-label={t('上移页')}
                  disabled={index === 0}
                  onClick={() => onMovePage(index, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="home-dock-icon"
                  aria-label={t('下移页')}
                  disabled={index === layout.pages.length - 1}
                  onClick={() => onMovePage(index, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="home-dock-icon is-danger"
                  aria-label={t('删除页')}
                  disabled={layout.pages.length <= 1}
                  onClick={() => onDeletePage(index)}
                >
                  <TrashIcon width={16} height={16} />
                </button>
              </div>
            ))}
          </div>
          <button type="button" className="ghost-button home-manage-add" onClick={onAddPage}>
            <PlusIcon width={15} height={15} />
            {t('添加一页')}
          </button>
        </Dialog>
      )}

      {panel === 'screens' && (
        <Dialog title={t('自定义屏')} onClose={() => setPanel(null)} wide>
          <p className="home-dialog-hint">
            {t('每个自定义屏有独立的页面与模块布局，会出现在书房顶部的屏选择里。')}
          </p>
          <div className="home-manage-list">
            <div className="home-manage-row">
              <strong>{t('书房')}</strong>
              <span className="home-manage-meta">{t('默认屏')}</span>
              <button
                type="button"
                className="ghost-button"
                disabled={screenId === 'home'}
                onClick={() => onScreenChange('home')}
              >
                {screenId === 'home' ? t('当前') : t('打开')}
              </button>
            </div>
            {config.screens.map((screen) => (
              <div key={screen.id} className="home-manage-row">
                <input
                  defaultValue={screen.name}
                  aria-label={t('自定义屏名称')}
                  onBlur={(event) => renameFromInput(event, screen.id)}
                  onKeyDown={blurOnEnter}
                />
                <button
                  type="button"
                  className="ghost-button"
                  disabled={screenId === screen.id}
                  onClick={() => onScreenChange(screen.id)}
                >
                  {screenId === screen.id ? t('当前') : t('打开')}
                </button>
                <button
                  type="button"
                  className="home-dock-icon is-danger"
                  aria-label={t('删除{name}', { name: screen.name })}
                  onClick={() => {
                    onConfigChange({
                      ...config,
                      screens: config.screens.filter((item) => item.id !== screen.id),
                    })
                    if (screenId === screen.id) onScreenChange('home')
                  }}
                >
                  <TrashIcon width={16} height={16} />
                </button>
              </div>
            ))}
          </div>
          <div className="home-manage-create">
            <input
              value={screenNameDraft}
              placeholder={t('新屏名称')}
              aria-label={t('新屏名称')}
              onChange={(event) => setScreenNameDraft(event.target.value)}
              onKeyDown={blurOnEnter}
            />
            <button
              type="button"
              className="ghost-button"
              disabled={screenNameDraft.trim() === ''}
              onClick={() => {
                const screen = createScreen(screenNameDraft)
                onConfigChange({ ...config, screens: [...config.screens, screen] })
                onScreenChange(screen.id)
                setScreenNameDraft('')
              }}
            >
              {t('新建屏')}
            </button>
          </div>
        </Dialog>
      )}

      {panel === 'presets' && (
        <Dialog title={t('布局预设')} onClose={() => setPanel(null)} wide>
          <p className="home-dialog-hint">{t('应用预设会替换当前屏的页面、模块与宽度。')}</p>
          <div className="home-dialog-group">
            <h3>{t('内置')}</h3>
            <div className="home-manage-list">
              {BUILTIN_PRESETS.map((preset) => (
                <div key={preset.id} className="home-manage-row">
                  <strong>{t(preset.name)}</strong>
                  <span className="home-manage-meta">{t(preset.description)}</span>
                  <button
                    type="button"
                    className="ghost-button"
                    onClick={() => {
                      onConfigChange(withScreenLayout(config, screenId, presetLayout(preset)))
                      onGoPage(0)
                      onSelect(null)
                      setPanel(null)
                    }}
                  >
                    {t('应用')}
                  </button>
                </div>
              ))}
            </div>
          </div>
          <div className="home-dialog-group">
            <h3>{t('我的预设')}</h3>
            {config.presets.length === 0 ? (
              <p className="home-dialog-hint">{t('还没有保存过预设。')}</p>
            ) : (
              <div className="home-manage-list">
                {config.presets.map((preset) => (
                  <div key={preset.id} className="home-manage-row">
                    <strong>{preset.name}</strong>
                    <span className="home-manage-meta">
                      {new Date(preset.createdAt).toLocaleDateString(currentFormattingLocale())}
                    </span>
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={() => {
                        onConfigChange(
                          withScreenLayout(
                            config,
                            screenId,
                            JSON.parse(JSON.stringify(preset.layout)),
                          ),
                        )
                        onGoPage(0)
                        onSelect(null)
                        setPanel(null)
                      }}
                    >
                      {t('应用')}
                    </button>
                    <button
                      type="button"
                      className="home-dock-icon is-danger"
                      aria-label={t('删除预设{name}', { name: preset.name })}
                      onClick={() =>
                        onConfigChange({
                          ...config,
                          presets: config.presets.filter((item) => item.id !== preset.id),
                        })
                      }
                    >
                      <TrashIcon width={16} height={16} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="home-manage-create">
            <input
              value={presetNameDraft}
              placeholder={t('预设名称')}
              aria-label={t('预设名称')}
              onChange={(event) => setPresetNameDraft(event.target.value)}
              onKeyDown={blurOnEnter}
            />
            <button
              type="button"
              className="ghost-button"
              disabled={presetNameDraft.trim() === ''}
              onClick={() => {
                onConfigChange({
                  ...config,
                  presets: [...config.presets, createPreset(presetNameDraft, layout)],
                })
                setPresetNameDraft('')
              }}
            >
              {t('保存当前布局')}
            </button>
          </div>
        </Dialog>
      )}

      {panel === 'appearance' && (
        <Dialog title={t('外观')} onClose={() => setPanel(null)}>
          <div className="home-dialog-group">
            <h3>{t('强调色')}</h3>
            <p className="home-dialog-hint">
              {t('用于按钮、进度条、当前项与选中状态，作用于书房与书库。')}
            </p>
            <div className="home-accent-row" role="group" aria-label={t('强调色')}>
              {ACCENTS.map((accent) => (
                <button
                  key={accent}
                  type="button"
                  className="home-accent"
                  aria-pressed={config.accent === accent}
                  onClick={() => onConfigChange({ ...config, accent })}
                >
                  <span style={{ background: ACCENT_SWATCHES[accent] }} />
                  {t(ACCENT_LABELS[accent])}
                </button>
              ))}
            </div>
          </div>
          <div className="home-dialog-group">
            <h3>{t('启动')}</h3>
            <label className="home-toggle">
              <input
                type="checkbox"
                checked={config.startOnHome}
                onChange={(event) =>
                  onConfigChange({ ...config, startOnHome: event.target.checked })
                }
              />
              <span>{t('启动时打开书房')}</span>
            </label>
          </div>
        </Dialog>
      )}

      {panel === 'module' && selected && selectedModule && (
        <Dialog
          title={t('{name}设置', { name: t(selectedModule.title) })}
          onClose={() => setPanel(null)}
        >
          {selectedModule.options?.map((option) => {
            const value = moduleDefaults(selectedModule, layout.settings[selected])[option.key]
            return (
              <label key={option.key} className="home-field">
                <span>{t(option.label)}</span>
                {option.type === 'toggle' ? (
                  <input
                    type="checkbox"
                    checked={value === true}
                    onChange={(event) => onSetSetting(selected, option.key, event.target.checked)}
                  />
                ) : (
                  <select
                    value={String(value ?? '')}
                    onChange={(event) => {
                      const choice = option.choices?.find(
                        (item) => String(item.value) === event.target.value,
                      )
                      if (choice) onSetSetting(selected, option.key, choice.value)
                    }}
                  >
                    {option.choices?.map((choice) => (
                      <option key={String(choice.value)} value={String(choice.value)}>
                        {t(choice.label)}
                      </option>
                    ))}
                  </select>
                )}
              </label>
            )
          })}
        </Dialog>
      )}
    </>
  )
}

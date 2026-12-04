import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  TXT_ENCODING_LABELS,
  TXT_SPLIT_LABELS,
  type TxtEncoding,
  type TxtSplitRule,
} from '@glossa/reader'
import type { TextFlowPreset } from '@glossa/text-flow'
import {
  TYPOGRAPHY_DEFAULTS,
  validateCustomCss,
  type PageTurnMode,
  type ReadingFont,
  type ReadingMode,
  type SettingsScope,
  type TextAlign,
  type ThemeName,
  type TxtImportSettings,
  type TypographySettings,
} from '../lib/settings'
import { CloseIcon, PagesIcon, ScrollIcon } from './icons'
import { useI18n } from '../lib/i18n'
import { PLUGIN_SETTINGS_CHANGED } from '../lib/plugins'
import { paletteOf } from '../lib/reading-settings'
import { userPluginManifest } from '../lib/plugin-catalog'
import { pluginUiText } from '../lib/plugin-localization'
import { pluginThemes, type PluginTheme } from '../lib/plugin-themes'
import { PanelHeader } from './ui'
import './reading-settings.css'

interface Props {
  settings: TypographySettings
  mode: ReadingMode
  scope: SettingsScope
  switchingScope: boolean
  format: string
  /** 原版 HTML/Word 自带作者排版，字体与版式设置不生效，直接隐藏。 */
  typographyAvailable: boolean
  /** 文字排版预设来自 reader.textFlow 槽位，启停由插件设置管理。 */
  textFlowOptions: readonly TextFlowPreset[]
  textFlowId: string
  txt?: TxtImportSettings
  displayControls?: ReactNode
  notice?: ReactNode
  onChange(next: TypographySettings): void
  onModeChange(mode: ReadingMode): void
  onTextFlowChange(id: string): void
  onScopeChange(scope: SettingsScope): void
  onTxtChange?(next: TxtImportSettings): void
  onShowShortcuts?(): void
  onClose(): void
}

interface RangeProps {
  label: string
  value: number
  min: number
  max: number
  step: number
  display: string
  onChange(value: number): void
}

const Range = ({ label, value, min, max, step, display, onChange }: RangeProps) => (
  <label className="reading-settings-range">
    <span className="reading-settings-range-head">
      <span>{label}</span>
      <span className="reading-settings-range-value">{display}</span>
    </span>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      aria-label={label}
      onChange={(event) => onChange(Number(event.target.value))}
    />
  </label>
)

const FONT_OPTIONS: { value: ReadingFont; label: string }[] = [
  { value: 'serif', label: '衬线' },
  { value: 'sans', label: '黑体' },
]

const ALIGN_OPTIONS: { value: TextAlign; label: string }[] = [
  { value: 'justify', label: '两端对齐' },
  { value: 'start', label: '左对齐' },
  { value: 'center', label: '居中' },
]

const THEME_OPTIONS: { value: ThemeName; label: string }[] = [
  { value: 'light', label: '纸白' },
  { value: 'sepia', label: '米黄' },
  { value: 'green', label: '护眼' },
  { value: 'sky', label: '晴蓝' },
  { value: 'dark', label: '夜间' },
  { value: 'black', label: '墨黑' },
]

const PAGE_TURN_OPTIONS: { value: PageTurnMode; label: string; hint: string }[] = [
  { value: 'none', label: '无动画', hint: '直接切换' },
  { value: 'slide', label: '滑动', hint: '左右平移' },
  { value: 'fade', label: '淡化', hint: '渐隐渐显' },
  { value: 'cover', label: '覆盖', hint: '新页推入' },
  { value: 'curl', label: '仿真卷曲', hint: '立体折页' },
]

const MODE_OPTIONS: { value: ReadingMode; label: string; hint: string }[] = [
  { value: 'paginated', label: '分页', hint: '左右翻页' },
  { value: 'scrolled', label: '滚动', hint: '上下连续' },
]

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export const ReadingSettingsPanel = ({
  settings,
  mode,
  scope,
  switchingScope,
  format,
  typographyAvailable,
  textFlowOptions,
  textFlowId,
  txt,
  displayControls,
  notice,
  onChange,
  onModeChange,
  onTextFlowChange,
  onScopeChange,
  onTxtChange,
  onShowShortcuts,
  onClose,
}: Props) => {
  const { t } = useI18n()
  const panelRef = useRef<HTMLElement | null>(null)
  const [cssDraft, setCssDraft] = useState(settings.customCss)
  const [cssError, setCssError] = useState<string | null>(null)
  const [themes, setThemes] = useState<PluginTheme[]>(pluginThemes)

  useEffect(() => {
    const sync = () => setThemes(pluginThemes())
    window.addEventListener(PLUGIN_SETTINGS_CHANGED, sync)
    return () => window.removeEventListener(PLUGIN_SETTINGS_CHANGED, sync)
  }, [])

  useEffect(() => {
    panelRef.current?.focus()
  }, [])

  useEffect(() => {
    setCssDraft(settings.customCss)
    setCssError(null)
  }, [settings.customCss])

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key !== 'Tab') return

    const panel = panelRef.current
    if (!panel) return
    const focusables = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (element) => element.offsetParent !== null,
    )
    if (focusables.length === 0) {
      event.preventDefault()
      panel.focus()
      return
    }

    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    const active = document.activeElement
    const outside = !(active instanceof Node) || !panel.contains(active)

    if (event.shiftKey) {
      if (active === first || active === panel || outside) {
        event.preventDefault()
        last.focus()
      }
    } else if (active === last || active === panel || outside) {
      event.preventDefault()
      first.focus()
    }
  }

  const update = <K extends keyof TypographySettings>(key: K, value: TypographySettings[K]) =>
    onChange({ ...settings, [key]: value })

  const isPdf = format === 'pdf'
  const isEpub = ['epub', 'mobi', 'azw', 'azw3', 'fb2', 'fbz'].includes(format)
  const isTxt = format === 'txt'
  const authorStyled = !isPdf && !typographyAvailable
  const supportsDirection = isEpub || format === 'txt' || format === 'md'
  // 滚动式纯文本没有分页轴，竖排会失去翻页语义，只开放横排方向。
  const directionOptions = isEpub
    ? textFlowOptions
    : textFlowOptions.filter((option) => option.writingMode === 'horizontal-tb')
  const flowVertical =
    isEpub &&
    textFlowOptions.find((option) => option.id === textFlowId)?.writingMode !== 'horizontal-tb'

  const applyCss = () => {
    const error = validateCustomCss(cssDraft)
    if (error) {
      setCssError(error)
      return
    }
    setCssError(null)
    onChange({ ...settings, customCss: cssDraft })
  }

  return (
    <div className="reading-settings-layer" onKeyDown={handleKeyDown}>
      <button
        className="reading-settings-backdrop"
        aria-label={t('关闭阅读设置')}
        onClick={onClose}
      />
      <aside
        id="reading-settings-panel"
        className="reading-settings-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t('阅读设置')}
        tabIndex={-1}
        ref={panelRef}
      >
        <PanelHeader
          title={t('阅读设置')}
          actions={
            <>
              {scope === 'book' && <span className="reading-settings-badge">{t('仅本书')}</span>}
              <button
                type="button"
                className="reading-settings-close ui-icon-button"
                onClick={onClose}
                aria-label={t('关闭阅读设置')}
                title={t('关闭阅读设置')}
              >
                <CloseIcon />
              </button>
            </>
          }
        />

        <div className="reading-settings-body">
          <fieldset className="reading-settings-controls" disabled={switchingScope}>
            {displayControls}
            {!isPdf && typographyAvailable && (
              <>
                <section className="reading-settings-section">
                  <h3>{t('文字')}</h3>
                  <Range
                    label={t('字号')}
                    value={settings.fontSize}
                    min={12}
                    max={40}
                    step={1}
                    display={`${settings.fontSize}px`}
                    onChange={(value) => update('fontSize', value)}
                  />
                  <Range
                    label={t('行距')}
                    value={settings.lineHeight}
                    min={1.2}
                    max={2.6}
                    step={0.05}
                    display={settings.lineHeight.toFixed(2)}
                    onChange={(value) => update('lineHeight', value)}
                  />
                  <div className="reading-settings-chips fonts" role="group" aria-label={t('字体')}>
                    {FONT_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className="reading-settings-chip"
                        aria-pressed={settings.font === option.value}
                        onClick={() => update('font', option.value)}
                      >
                        {t(option.label)}
                      </button>
                    ))}
                  </div>
                </section>

                <section className="reading-settings-section">
                  <h3>{t('段落')}</h3>
                  <div
                    className="reading-settings-chips aligns"
                    role="group"
                    aria-label={t('对齐方式')}
                  >
                    {ALIGN_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className="reading-settings-chip"
                        aria-pressed={settings.align === option.value}
                        onClick={() => update('align', option.value)}
                      >
                        {t(option.label)}
                      </button>
                    ))}
                  </div>
                  <Range
                    label={t('首行缩进')}
                    value={settings.textIndent}
                    min={0}
                    max={4}
                    step={0.5}
                    display={t('{value} 字', { value: settings.textIndent.toFixed(1) })}
                    onChange={(value) => update('textIndent', value)}
                  />
                  <Range
                    label={t('字距')}
                    value={settings.letterSpacing}
                    min={-0.02}
                    max={0.1}
                    step={0.005}
                    display={`${settings.letterSpacing.toFixed(3)} em`}
                    onChange={(value) => update('letterSpacing', value)}
                  />
                </section>

                <section className="reading-settings-section">
                  <h3>{t('版式')}</h3>
                  <Range
                    label={t('页边距')}
                    value={settings.margin}
                    min={0}
                    max={96}
                    step={4}
                    display={`${settings.margin}px`}
                    onChange={(value) => update('margin', value)}
                  />
                  {isEpub && (
                    <>
                      <div
                        className="reading-settings-chips columns"
                        role="group"
                        aria-label={t('页面版式')}
                      >
                        <button
                          type="button"
                          className="reading-settings-chip"
                          aria-pressed={settings.columns === 1}
                          onClick={() => update('columns', 1)}
                        >
                          {t('单页')}
                        </button>
                        <button
                          type="button"
                          className="reading-settings-chip"
                          aria-pressed={settings.columns === 2}
                          onClick={() => update('columns', 2)}
                        >
                          {t('双页')}
                        </button>
                      </div>
                      <div
                        className="reading-settings-modes"
                        role="group"
                        aria-label={t('阅读模式')}
                      >
                        {MODE_OPTIONS.map((option) => (
                          <button
                            key={option.value}
                            type="button"
                            className="reading-settings-mode"
                            aria-pressed={mode === option.value}
                            onClick={() => onModeChange(option.value)}
                          >
                            {option.value === 'scrolled' ? <ScrollIcon /> : <PagesIcon />}
                            <span>{t(option.label)}</span>
                            <small>{t(option.hint)}</small>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </section>

                {isEpub && mode === 'paginated' && (
                  <section className="reading-settings-section">
                    <h3>{t('翻页动画')}</h3>
                    <div
                      className="reading-settings-chips turns"
                      role="group"
                      aria-label={t('翻页动画')}
                    >
                      {PAGE_TURN_OPTIONS.map((option) => (
                        <button
                          key={option.value}
                          type="button"
                          className="reading-settings-chip"
                          aria-pressed={settings.pageTurn === option.value}
                          onClick={() => update('pageTurn', option.value)}
                        >
                          {t(option.label)}
                          <small>{t(option.hint)}</small>
                        </button>
                      ))}
                    </div>
                    <p className="reading-settings-note">
                      {t('切换后翻一页即可预览；系统开启「减弱动态效果」时自动直切。')}
                    </p>
                  </section>
                )}

                {supportsDirection && directionOptions.length > 0 && (
                  <section className="reading-settings-section">
                    <h3>{t('方向')}</h3>
                    <div
                      className="reading-settings-chips flows"
                      role="group"
                      aria-label={t('书写方向')}
                    >
                      {directionOptions.map((option) => (
                        <button
                          key={option.id}
                          type="button"
                          className="reading-settings-chip"
                          aria-pressed={textFlowId === option.id}
                          onClick={() => onTextFlowChange(option.id)}
                        >
                          {t(option.label)}
                        </button>
                      ))}
                    </div>
                    {flowVertical ? (
                      <p className="reading-settings-note">
                        {t('竖排为右起排版，翻页键与两侧按钮会跟着反向。')}
                      </p>
                    ) : (
                      !isEpub && (
                        <p className="reading-settings-note">
                          {t('纯文本按语言和正文自动判断左右起；竖排仅适用于 EPUB 等重排书。')}
                        </p>
                      )
                    )}
                  </section>
                )}
              </>
            )}

            {authorStyled && (
              <p className="reading-settings-note">
                {t(
                  '原版文档保留作者排版，字号、行距与版式设置不生效。需要统一版式时，可在顶栏选择「转成 EPUB」。',
                )}
              </p>
            )}

            <section className="reading-settings-section">
              <h3>{t('主题')}</h3>
              <div className="reading-settings-chips themes" role="group" aria-label={t('主题')}>
                {THEME_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className="reading-settings-chip"
                    aria-pressed={settings.theme === option.value}
                    onClick={() => update('theme', option.value)}
                  >
                    <span
                      className="reading-settings-swatch"
                      aria-hidden="true"
                      style={{ background: paletteOf(option.value).bg }}
                    />
                    {t(option.label)}
                  </button>
                ))}
                {themes.map((theme) => (
                  <button
                    key={theme.id}
                    type="button"
                    className="reading-settings-chip"
                    aria-pressed={settings.theme === theme.id}
                    onClick={() => update('theme', theme.id)}
                  >
                    <span
                      className="reading-settings-swatch"
                      aria-hidden="true"
                      style={{ background: theme.palette.bg }}
                    />
                    {pluginUiText(
                      userPluginManifest(theme.pluginId),
                      `themes.${theme.id}.name`,
                      theme.name,
                    )}
                  </button>
                ))}
              </div>
              {isPdf && (
                <p className="reading-settings-note">
                  {t('PDF 只应用主题底色；字号与行距由版面决定。')}
                </p>
              )}
            </section>

            {isTxt && onTxtChange && (
              <section className="reading-settings-section">
                <h3>{t('文本解析')}</h3>
                <label className="reading-settings-select">
                  <span>{t('文本编码')}</span>
                  <select
                    value={txt?.encoding ?? 'auto'}
                    onChange={(event) =>
                      onTxtChange({
                        encoding: event.target.value as TxtEncoding,
                        splitRule: txt?.splitRule ?? 'auto',
                      })
                    }
                  >
                    {(Object.keys(TXT_ENCODING_LABELS) as TxtEncoding[]).map((value) => (
                      <option key={value} value={value}>
                        {t(TXT_ENCODING_LABELS[value])}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="reading-settings-select">
                  <span>{t('分章方式')}</span>
                  <select
                    value={txt?.splitRule ?? 'auto'}
                    onChange={(event) =>
                      onTxtChange({
                        encoding: txt?.encoding ?? 'auto',
                        splitRule: event.target.value as TxtSplitRule,
                      })
                    }
                  >
                    {(Object.keys(TXT_SPLIT_LABELS) as TxtSplitRule[]).map((value) => (
                      <option key={value} value={value}>
                        {t(TXT_SPLIT_LABELS[value])}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="reading-settings-note">
                  {t('修改后会重新排版当前书，阅读位置会尽量保留。')}
                </p>
              </section>
            )}

            {isEpub && (
              <section className="reading-settings-section">
                <h3>{t('高级')}</h3>
                <label className="reading-settings-css">
                  <span className="reading-settings-note">
                    {t('自定义 CSS 只作用于本书正文，单条不超过 32KB。')}
                  </span>
                  <textarea
                    value={cssDraft}
                    rows={5}
                    spellCheck={false}
                    aria-label={t('自定义 CSS')}
                    placeholder="body { }"
                    onChange={(event) => setCssDraft(event.target.value)}
                  />
                </label>
                {cssError && (
                  <p className="reading-settings-error" role="alert">
                    {t(cssError)}
                  </p>
                )}
                <button
                  type="button"
                  className="reading-settings-apply"
                  onClick={applyCss}
                  disabled={cssDraft === settings.customCss}
                >
                  {t('应用样式')}
                </button>
              </section>
            )}
          </fieldset>
        </div>

        <div className="reading-settings-foot">
          {notice}
          {onShowShortcuts && (
            <button className="reading-settings-scope" onClick={onShowShortcuts}>
              {t('键盘快捷键')}
            </button>
          )}
          <button
            className="reading-settings-scope"
            disabled={switchingScope}
            onClick={() => onScopeChange(scope === 'global' ? 'book' : 'global')}
          >
            {switchingScope
              ? t('保存中…')
              : scope === 'global'
                ? t('仅对本书单独设置')
                : t('恢复全局设置')}
          </button>
          {!authorStyled && (
            <button
              className="reading-settings-reset"
              disabled={switchingScope}
              onClick={() => onChange({ ...TYPOGRAPHY_DEFAULTS, theme: settings.theme })}
            >
              {t('恢复默认排版')}
            </button>
          )}
        </div>
      </aside>
    </div>
  )
}

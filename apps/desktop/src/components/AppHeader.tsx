import { FeatureHint } from './FeatureHint'
import { createContext, useContext, type ReactNode } from 'react'
import { useI18n } from '../lib/i18n'
import { platformCapabilities } from '../lib/capabilities'
import { isAndroidShell } from '../lib/api'
import {
  AssistantIcon,
  BookIcon,
  HomeIcon,
  KnowledgeGraphIcon,
  LearningIcon,
} from './icons'

/**
 * 学习/知识页的助手入口由 App 注入：页面自己不用逐层传回调，
 * 顶栏只要读到这个 context 就渲染「问助手」按钮。
 */
export const AssistantLauncherContext = createContext<(() => void) | null>(null)

export type AppView = 'home' | 'library' | 'learning' | 'domains'

const NAV = [
  { id: 'home', label: '书房', Icon: HomeIcon },
  { id: 'library', label: '书库', Icon: BookIcon },
  { id: 'learning', label: '学习', Icon: LearningIcon },
  { id: 'domains', label: '知识', Icon: KnowledgeGraphIcon },
] as const

const ASSISTANT_SHORTCUT =
  typeof navigator !== 'undefined' && /mac/i.test(navigator.userAgent) ? '⌘J' : 'Ctrl+J'

interface Props {
  active: AppView
  subtitle: string
  onNavigate(view: AppView): void
  children?: ReactNode
}

export const AppHeader = ({ active, subtitle, onNavigate, children }: Props) => {
  const { t } = useI18n()
  const onAskAssistant = useContext(AssistantLauncherContext)
  const caps = platformCapabilities()
  const android = isAndroidShell()
  const nav = NAV.filter((item) => item.id !== 'learning' || caps.learning)

  return (
    <header className={android ? 'app-header app-header-android' : 'app-header'}>
      <div className="app-header-inner">
        <div className="brand app-brand">
          <div className="brand-mark">
            <img width={24} height={24} src="/glossa-icon.svg" alt="" />
          </div>
          <div>
            <h1>Glossa</h1>
            <p>{subtitle}</p>
          </div>
        </div>
        <nav className="app-nav" aria-label={t('主导航')}>
          {nav.map(({ id, label, Icon }) => (
            <FeatureHint
              as="button"
              message={t(
                {
                  home: '回到书房，继续最近的阅读。',
                  library: '打开书库，查找、整理或导入书。',
                  learning: '查看今日回顾和你的学习项目。',
                  domains: '浏览概念关系、领域和已有知识页。',
                }[id],
              )}
              key={id}
              type="button"
              className={`app-nav-item${active === id ? ' is-active' : ''}`}
              aria-current={active === id ? 'page' : undefined}
              onClick={() => {
                if (active !== id) onNavigate(id)
              }}
            >
              <Icon width={16} height={16} />
              <span>{t(android && id === 'home' ? '首页' : label)}</span>
            </FeatureHint>
          ))}
        </nav>
        <div className="app-header-actions">
          {onAskAssistant && (
            <FeatureHint
              as="button"
              message={t('就当前书库或学习内容向助手提问。')}
              aria-keyshortcuts="Meta+J Control+J"
              type="button"
              className="icon-button assistant-launch"
              onClick={onAskAssistant}
              aria-label={t('问助手')}
            >
              <AssistantIcon />
              <span className="assistant-launch-label">
                {t('问助手')}
                <kbd aria-hidden="true" dir="ltr">
                  {ASSISTANT_SHORTCUT}
                </kbd>
              </span>
            </FeatureHint>
          )}
          {children}
        </div>
      </div>
    </header>
  )
}

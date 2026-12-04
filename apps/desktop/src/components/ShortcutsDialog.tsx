import { useI18n } from '../lib/i18n'
import { DialogShell } from './ui'
import './shortcuts.css'

interface Props {
  context?: 'library' | 'reader'
  onClose(): void
}

const IS_MAC = typeof navigator !== 'undefined' && /mac/i.test(navigator.userAgent)
const MOD = IS_MAC ? '⌘' : 'Ctrl'

interface Shortcut {
  keys: string[]
  label: string
}

export const ShortcutsDialog = ({ context = 'reader', onClose }: Props) => {
  const { t } = useI18n()

  const groups: { title: string; items: Shortcut[] }[] =
    context === 'reader'
      ? [
          {
            title: '阅读',
            items: [
              { keys: ['→', 'PageDown', '空格'], label: '下一页' },
              { keys: ['←', 'PageUp'], label: '上一页' },
              { keys: ['Alt', '←'], label: '阅读位置后退' },
              { keys: ['Alt', '→'], label: '阅读位置前进' },
              { keys: [MOD, 'F'], label: '书内搜索（EPUB / TXT / PDF）' },
            ],
          },
          {
            title: '面板与标注',
            items: [
              { keys: [MOD, 'Enter'], label: '保存标注（编辑面板内）' },
              { keys: ['Esc'], label: '关闭当前面板或弹层' },
              { keys: ['?'], label: '打开本帮助' },
            ],
          },
        ]
      : [
          {
            title: '通用',
            items: [
              { keys: ['?'], label: '打开本帮助' },
              { keys: ['Esc'], label: '关闭当前面板或弹层' },
              { keys: ['Tab', 'Shift+Tab'], label: '在控件间移动焦点' },
              { keys: ['Enter', '空格'], label: '激活当前按钮' },
            ],
          },
        ]

  return (
    <DialogShell open onClose={onClose} title={t('键盘快捷键')} width={480}>
      {groups.map((group) => (
        <section key={group.title} className="shortcuts-group">
          <h3>{t(group.title)}</h3>
          <dl>
            {group.items.map((item) => (
              <div key={item.label} className="shortcuts-row">
                <dt>{t(item.label)}</dt>
                <dd>
                  {item.keys.map((key) => (
                    <kbd key={key}>{key}</kbd>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}

      <p className="shortcuts-foot">
        {t('全部功能均可仅用键盘完成；按钮聚焦时按 Enter 或空格激活。')}
      </p>
    </DialogShell>
  )
}

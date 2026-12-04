import { useI18n } from '../../lib/i18n'
import { LanguageSection } from './language.tsx'
import { TranslationSection } from './translation.tsx'

/**
 * 「语言与翻译」合并分区：两个子块各带小标题，
 * 内部组件（语言/翻译）的控件、回调与持久化保持原样。
 */
export const LanguageTranslationSection = () => {
  const { t } = useI18n()

  return (
    <div className="settings-subsections">
      <section className="settings-subsection">
        <h3 className="settings-subsection-title">{t('语言')}</h3>
        <LanguageSection />
      </section>
      <section className="settings-subsection">
        <h3 className="settings-subsection-title">{t('翻译')}</h3>
        <TranslationSection />
      </section>
    </div>
  )
}

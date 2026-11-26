/**
 * 章末关卡：读完 EPUB/TXT 的一章后在阅读器底部横排一行，占布局位置、不遮盖正文。
 * 不操作约 20 秒后自动消失（Reader 侧计时），章节检查记录保持 pending，
 * 之后仍可从复习页的「待检验」进入；PDF 不出现（Reader 侧已拦截）。
 */
import { FeatureHint, FeatureHintLine } from '../FeatureHint'
import { useI18n } from '../../lib/i18n'
import './quiz.css'

interface Props {
  chapterTitle: string
  busy: boolean
  error: string | null
  onStart(): void
  onLater(): void
  onDisable(): void
}

export const ChapterCheckCard = ({
  chapterTitle,
  busy,
  error,
  onStart,
  onLater,
  onDisable,
}: Props) => {
  const { t } = useI18n()
  return (
    <section className="chapter-check-bar" aria-label={t('章末检验')}>
      <div className="chapter-check-copy">
        <strong>{t('这一章读完了')}</strong>
        {chapterTitle ? <span className="chapter-check-chapter">{chapterTitle}</span> : null}
        {error ? (
          <span className="chapter-check-error" role="alert">
            {error}
          </span>
        ) : null}
        <FeatureHintLine className="chapter-check-hint">
          {t('先用一句话回忆本章，再做选择题检验。')}
        </FeatureHintLine>
      </div>
      <div className="chapter-check-actions">
        <FeatureHint
          as="button"
          message={t('收起提醒，之后可以回到待检验章节。')}
          type="button"
          className="quiz-secondary"
          disabled={busy}
          onClick={onLater}
        >
          {t('稍后')}
        </FeatureHint>
        <FeatureHint
          as="button"
          message={t('用一句总结和两道选择题检查本章理解。')}
          type="button"
          className="quiz-primary"
          disabled={busy}
          onClick={onStart}
        >
          {busy ? t('出题中…') : t('开始检验')}
        </FeatureHint>
        <FeatureHint
          as="button"
          message={t('关闭以后弹出的章末提醒，仍可从学习页查看。')}
          type="button"
          className="quiz-link"
          onClick={onDisable}
        >
          {t('以后不再提示')}
        </FeatureHint>
      </div>
    </section>
  )
}

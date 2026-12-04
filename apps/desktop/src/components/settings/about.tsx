import { useState } from 'react'
import { useI18n } from '../../lib/i18n'
import { isAndroidShell } from '../../lib/api'
import { openReaderSearch } from '../../lib/reader-platform'

const androidPrivacyPolicyUrl = import.meta.env.VITE_GLOSSA_PRIVACY_POLICY_URL?.trim()

// 待补录词条：lib/i18n 由另一会话在途修改，这里先以常量承载，
// translate() 对缺失词条回退中文源；catalog 补录后应回改为内联字面量。
const ABOUT_HEADING = '关于 Glossa'
const ABOUT_LICENSE = 'Glossa 以 AGPL-3.0-only 许可开源发布。'
const ABOUT_LICENSE_POINTER = '完整第三方许可清单可在书库菜单的「开源许可」中查看。'

function AndroidPrivacyNotice() {
  const { t } = useI18n()
  const [failed, setFailed] = useState(false)

  const openPolicy = async (url: string) => {
    setFailed(false)
    try {
      await openReaderSearch(url)
    } catch {
      setFailed(true)
    }
  }

  return (
    <details className="settings-ai-block settings-privacy">
      <summary>{t('隐私政策')}</summary>
      <p>
        {t(
          'Glossa 将导入的文件、阅读进度、书签、标注和设置保存在设备上。Android 自动云备份已关闭。你可以手动导出备份并选择保存位置。',
        )}
      </p>
      <p>
        {t(
          '使用网页搜索、外部词典或提问时，查询词、选文或问题会交给所选网站或应用。朗读片段会交给所选系统语音引擎，部分引擎需要联网。',
        )}
      </p>
      <p>
        {t(
          '使用 AI 问答或翻译时，问题、选文和所需的书籍上下文可能发往你配置的模型服务。相关处理方式见接收方的隐私说明。',
        )}
      </p>
      <p>
        {t(
          '你可以清空回收站，或在 Android 设置中清除 Glossa 的应用数据。已导出的备份须在保存位置删除。接收方保存的数据由该服务处理。',
        )}
      </p>
      {androidPrivacyPolicyUrl && (
        <div className="settings-ai-actions">
          <button
            type="button"
            className="ghost-button"
            onClick={() => void openPolicy(androidPrivacyPolicyUrl)}
          >
            {t('查看完整隐私政策')}
          </button>
        </div>
      )}
      {failed && <p role="alert">{t('无法打开浏览器')}</p>}
    </details>
  )
}

/**
 * 关于分区：许可与隐私说明（自原「通用」分区拆出）。
 * 原「通用」没有版本/诊断控件；这里补一段静态许可说明，避免桌面端整节为空。
 * 完整第三方许可清单仍由书库菜单的「开源许可」弹窗承载，不在设置页重复实现。
 */
export function AboutSection() {
  const { t } = useI18n()

  return (
    <div className="settings-ai">
      <div className="settings-ai-block">
        <h4>{t(ABOUT_HEADING)}</h4>
        <p className="settings-ai-note">{t(ABOUT_LICENSE)}</p>
        <p className="settings-ai-note">{t(ABOUT_LICENSE_POINTER)}</p>
      </div>
      {isAndroidShell() && <AndroidPrivacyNotice />}
    </div>
  )
}

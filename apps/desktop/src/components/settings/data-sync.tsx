import { useContext } from 'react'
import { useI18n } from '../../lib/i18n'
import { BackupSettingsContext } from './general'

/** 数据与同步分区：备份/恢复（自原「通用」分区拆出，回调与持久化不变）。 */
export function DataSyncSection() {
  const { t } = useI18n()
  const requestBackup = useContext(BackupSettingsContext)

  if (!requestBackup) return null

  return (
    <div className="settings-ai">
      <div className="settings-ai-actions">
        <button type="button" className="ghost-button" onClick={() => requestBackup('create')}>
          {t('备份数据')}
        </button>
        <button type="button" className="ghost-button" onClick={() => requestBackup('restore')}>
          {t('恢复数据')}
        </button>
      </div>
    </div>
  )
}

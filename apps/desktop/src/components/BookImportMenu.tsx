import { useI18n } from '../lib/i18n'
import { HeaderMenu, type HeaderMenuItem } from './HeaderMenu'
import { ChevronDownIcon, ImportIcon, PlusIcon } from './icons'

interface Props {
  onImport(): void
  onScanFolders?(): void
  onImportDownloads?(): void
  importing: boolean
  compact?: boolean
}

export function BookImportMenu({
  onImport,
  onScanFolders,
  onImportDownloads,
  importing,
  compact,
}: Props) {
  const { t } = useI18n()
  const label = t(importing ? '导入中…' : '导入书籍')
  const hasMenu = !!(onScanFolders || onImportDownloads)
  const content = (
    <>
      <PlusIcon width={17} height={17} />
      <span>{compact && !importing ? t('导入') : label}</span>
      {hasMenu && <ChevronDownIcon width={12} height={12} />}
    </>
  )
  const className = 'primary-button app-header-import'
  if (!hasMenu) {
    return (
      <button
        type="button"
        className={className}
        disabled={importing}
        aria-label={label}
        onClick={onImport}
      >
        {content}
      </button>
    )
  }
  const icon = <ImportIcon width={17} height={17} />
  const items: HeaderMenuItem[] = [{ label: t('选择书籍文件'), icon, onSelect: onImport }]
  if (onScanFolders) items.push({ label: t('扫描指定文件夹'), icon, onSelect: onScanFolders })
  if (onImportDownloads) items.push({ label: t('从下载选书'), icon, onSelect: onImportDownloads })
  return (
    <HeaderMenu label={label} items={items} trigger={{ content, className, disabled: importing }} />
  )
}

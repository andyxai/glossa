import { ImportIcon } from '../icons'
import { useI18n } from '../../lib/i18n'
import type { PluginManifest } from '@glossa/core'
import type {
  ImportProviderPanelProps,
  ImportProviderPlugin,
} from '../../lib/import-plugins/contract'

const directPanel = ({ handle }: ImportProviderPanelProps) => {
  const { t } = useI18n()
  return (
    <div className="cloud-import-actions">
      <button
        type="button"
        className="cloud-import-btn primary"
        onClick={() => handle.start({ kind: 'direct', link: handle.parsed?.shareUrl ?? '' })}
      >
        <ImportIcon width={15} height={15} />
        {t('导入这本书')}
      </button>
    </div>
  )
}

export const directProvider: ImportProviderPlugin = {
  provider: 'direct',
  label: '直链',
  manual: false,
  Panel: directPanel,
}

export const directManifest: PluginManifest = {
  id: 'builtin.import.direct',
  name: '直链导入',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/import-direct.js',
  provides: [{ slot: 'import.provider', id: 'import.direct', contract: 1 }],
  permissions: { required: ['net:http'] },
}

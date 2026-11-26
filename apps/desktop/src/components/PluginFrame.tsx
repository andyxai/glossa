import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../lib/i18n'
import {
  createFrameHost,
  readThemeTokens,
  type FrameHost,
  type FrameScope,
} from '../lib/plugin-frame'
import { pluginAssetUrl } from '../lib/plugin-install'
import type { FrameUiContribution } from '../lib/plugin-surfaces'

const logToConsole = (level: string, message: string): void => {
  const prefix = '[plugin]'
  if (level === 'error') console.error(prefix, message)
  else if (level === 'warn') console.warn(prefix, message)
  else console.log(prefix, message)
}

export const PluginFrame = ({
  contribution,
  scope,
}: {
  contribution: FrameUiContribution
  /** 工作台挂载时传入当前书籍；设置页等无书入口保持缺省 library。 */
  scope?: FrameScope
}) => {
  const { t } = useI18n()
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const hostRef = useRef<FrameHost | null>(null)
  const [height, setHeight] = useState(220)
  const [error, setError] = useState<string | null>(null)
  const [generation, setGeneration] = useState(0)

  useEffect(() => {
    const frame = frameRef.current
    if (!frame) return
    setError(null)
    const host = createFrameHost({
      frame,
      pluginId: contribution.pluginId,
      manifest: contribution.manifest,
      onResize: setHeight,
      onFatal: setError,
      onLog: logToConsole,
      scope,
    })
    hostRef.current = host
    const observer = new MutationObserver(() => {
      hostRef.current?.postTheme(readThemeTokens())
    })
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-accent', 'class'],
    })
    return () => {
      observer.disconnect()
      host.dispose()
      hostRef.current = null
    }
  }, [contribution, generation, scope?.kind, scope?.target])

  return (
    <div className="plugin-frame">
      <div className="plugin-frame-head">
        <span className="plugin-frame-title">{contribution.title}</span>
        <span className="plugin-frame-sandbox">{t('沙箱界面')}</span>
      </div>
      {error ? (
        <div className="plugin-frame-error" role="alert">
          <p>{error}</p>
          <button
            type="button"
            className="dialog-button"
            onClick={() => setGeneration((value) => value + 1)}
          >
            重新加载
          </button>
        </div>
      ) : (
        <iframe
          key={generation}
          ref={frameRef}
          title={contribution.title}
          sandbox="allow-scripts"
          src={pluginAssetUrl(contribution.pluginId, contribution.version, contribution.entry)}
          style={{ height }}
          className="plugin-frame-body"
        />
      )}
    </div>
  )
}

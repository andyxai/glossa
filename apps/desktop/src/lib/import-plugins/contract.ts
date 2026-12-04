import type { ComponentType } from 'react'
import type { CloudImportRequest, CloudStatus, ParsedShare } from '../cloud-api'

/** 宿主交给 provider 面板的上下文；面板不直接碰全局注册表。 */
export interface ImportProviderHandle {
  parsed: ParsedShare | null
  status: CloudStatus | null
  keychainReady: boolean
  busy: boolean
  setBusy(value: boolean): void
  setStatus(value: CloudStatus | null): void
  setError(message: string | null): void
  start(request: CloudImportRequest): void
}

export interface ImportProviderPanelProps {
  handle: ImportProviderHandle
}

/** `import.provider` 槽位的值：每个接入方式各自一个包。 */
export interface ImportProviderPlugin {
  provider: ParsedShare['provider']
  label: string
  /** 没粘贴链接时，是否出现在「直接连接网盘」入口。 */
  manual: boolean
  Panel: ComponentType<ImportProviderPanelProps>
}

export const messageOf = (error: unknown, fallback: string): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return fallback
}

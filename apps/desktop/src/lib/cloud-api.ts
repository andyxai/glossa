import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { isDesktopShell } from './api'

export type CloudProvider = 'baidu' | 'google' | 'quark' | 'aliyun' | 'one-drive' | 'direct'

export type ShareKind = 'file' | 'folder'

export interface ParsedShare {
  provider: CloudProvider
  providerLabel: string
  kind: ShareKind
  remoteId: string | null
  fileName: string | null
  format: string | null
  openUrl: string
  shareUrl: string
  password: string | null
  directFetch: boolean
  note: string | null
  steps: string[]
}

export interface ProviderStatus {
  configured: boolean
  connected: boolean
  account: string | null
}

export interface CloudStatus {
  keychain: boolean
  baidu: ProviderStatus
  gdrive: ProviderStatus
}

export interface BaiduRemoteFile {
  fsId: number
  name: string
  path: string
  size: number
  modifiedAt: number
}

export type CloudJobStage =
  'resolving' | 'downloading' | 'ingesting' | 'done' | 'error' | 'cancelled'

export interface CloudJob {
  id: string
  provider: string
  stage: CloudJobStage
  message: string
  fileName: string | null
  downloaded: number
  total: number | null
  bookId: string | null
  bookTitle: string | null
  error: string | null
}

export interface CloudBookSource {
  bookId: string
  provider: string
  remoteId: string | null
  remoteName: string
  account: string | null
  sourceUrl: string | null
  importedAt: number
}

export type CloudImportRequest =
  | { kind: 'direct'; link: string }
  | { kind: 'gdrive'; link: string }
  | {
      kind: 'baidu'
      fsId: number
      name: string
      size?: number
      shareUrl?: string
    }

const PROVIDER_LABELS: Record<string, string> = {
  baidu: '百度网盘',
  google: 'Google Drive',
  gdrive: 'Google Drive',
  quark: '夸克网盘',
  aliyun: '阿里云盘',
  'one-drive': 'OneDrive',
  direct: '直链',
}

export const cloudProviderLabel = (provider: string): string =>
  PROVIDER_LABELS[provider] ?? provider

export const parseCloudShare = (text: string): Promise<ParsedShare> =>
  invoke<ParsedShare>('cloud_share_parse', { text })

export const loadCloudStatus = async (): Promise<CloudStatus | null> => {
  if (!isDesktopShell()) return null
  return invoke<CloudStatus>('cloud_status')
}

export const saveBaiduApp = (
  appKey: string,
  secretKey: string,
  folder?: string,
): Promise<CloudStatus> =>
  invoke<CloudStatus>('cloud_baidu_save_app', { appKey, secretKey, folder })

export const baiduAuthUrl = (): Promise<string> => invoke<string>('cloud_baidu_auth_url')

export const baiduLogin = (code: string): Promise<CloudStatus> =>
  invoke<CloudStatus>('cloud_baidu_login', { code })

export const listBaiduFiles = (): Promise<BaiduRemoteFile[]> =>
  invoke<BaiduRemoteFile[]>('cloud_baidu_list')

export const forgetBaidu = (): Promise<void> => invoke<void>('cloud_baidu_forget')

export const saveGdriveClient = (clientId: string, clientSecret: string): Promise<CloudStatus> =>
  invoke<CloudStatus>('cloud_gdrive_save_client', { clientId, clientSecret })

export const gdriveLogin = (): Promise<CloudStatus> => invoke<CloudStatus>('cloud_gdrive_login')

export const forgetGdrive = (): Promise<void> => invoke<void>('cloud_gdrive_forget')

export const openCloudLink = (url: string): Promise<void> =>
  invoke<void>('cloud_open_link', { url })

export const startCloudImport = (request: CloudImportRequest): Promise<CloudJob> =>
  invoke<CloudJob>('cloud_import_start', { request })

export const getCloudJob = async (id: string): Promise<CloudJob | null> => {
  if (!isDesktopShell()) return null
  return invoke<CloudJob | null>('cloud_job_get', { id })
}

export const cancelCloudJob = async (id: string): Promise<boolean> => {
  if (!isDesktopShell()) return false
  return invoke<boolean>('cloud_job_cancel', { id })
}

export const listCloudSources = async (): Promise<CloudBookSource[]> => {
  if (!isDesktopShell()) return []
  try {
    return await invoke<CloudBookSource[]>('cloud_book_sources')
  } catch {
    // 未启用 cloud 特性的窄构建里没有这条命令，按「没有网盘来源」处理。
    return []
  }
}

export const onCloudJobProgress = async (handler: (job: CloudJob) => void): Promise<UnlistenFn> => {
  if (!isDesktopShell()) return () => {}
  return listen<CloudJob>('cloud-import-progress', (event) => handler(event.payload))
}

export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  const mb = bytes / (1024 * 1024)
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`
}

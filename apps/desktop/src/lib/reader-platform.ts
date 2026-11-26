import { invoke } from '@tauri-apps/api/core'

export const openReaderSearch = (url: string): Promise<void> =>
  invoke('open_reader_search', { url })

export const shareReaderQuestion = (text: string, title: string): Promise<void> =>
  invoke('share_reader_question', { text, title })

export const openReaderChatGptApp = (): Promise<void> => invoke('open_reader_chatgpt_app')

export const lookupReaderText = (text: string, title: string): Promise<void> =>
  invoke('lookup_reader_text', { text, title })

export interface ReaderBookSelection {
  id: string
  files: Array<{ name: string; supported: boolean; relativePath?: string }>
}

export interface ReaderScanFolder {
  id: string
  name: string
  available: boolean
  includeTxt: boolean
  excluded: string[]
  pending: number
}

export type ReaderScanResult =
  | {
      status: 'ok'
      selection?: ReaderBookSelection
      nextOffset?: number
      visited: number
      ignored: number
      limited: boolean
    }
  | { status: 'permission' | 'busy' | 'cancelled' | 'failed' }

export const listReaderFolders = async (): Promise<ReaderScanFolder[]> =>
  (await invoke<{ folders: ReaderScanFolder[] }>('list_reader_folders')).folders

export const refreshReaderFolders = async (): Promise<ReaderScanFolder[]> =>
  (await invoke<{ folders: ReaderScanFolder[] }>('refresh_reader_folders')).folders

export const pickReaderFolder = (sourceId: string | null): Promise<ReaderScanFolder | null> =>
  invoke('pick_reader_folder', { sourceId })

export const forgetReaderFolder = (sourceId: string): Promise<void> =>
  invoke('forget_reader_folder', { sourceId })

export const cancelReaderScan = (sourceId: string): Promise<void> =>
  invoke('cancel_reader_scan', { sourceId })

export const scanReaderFolder = (
  sourceId: string,
  offset: number,
  includeTxt: boolean,
  excluded: string[],
  changesOnly = false,
): Promise<ReaderScanResult> =>
  invoke('scan_reader_folder', { sourceId, offset, includeTxt, excluded, changesOnly })

export interface StagedReaderBooks {
  paths: string[]
  failures: Array<{ name: string; code: 'unsupported' | 'oversized' | 'unreadable' }>
}

export const pickReaderBooks = (downloads: boolean): Promise<ReaderBookSelection | null> =>
  invoke('pick_reader_books', { downloads })

export const stageReaderBooks = (batchId: string): Promise<StagedReaderBooks> =>
  invoke('stage_reader_books', { batchId })

export const releaseReaderBooks = (batchId: string, completedPaths: string[] = []): Promise<void> =>
  invoke('release_reader_books', { batchId, completedPaths })

export interface ReadingWindowSettings {
  immersive: boolean
  brightness: number | null
  swipeBrightness?: boolean
}

export interface ReaderVoice {
  id: string
  language: string
  network: boolean
  name?: string
}

export type ReaderVoiceResult =
  { status: 'ok'; voices: ReaderVoice[]; defaultVoice?: string } | { status: 'engine_unavailable' }

export type ReaderSpeechResult = {
  status:
    | 'completed'
    | 'interrupted'
    | 'busy'
    | 'engine_unavailable'
    | 'voice_unavailable'
    | 'speech_failed'
}

export const listReaderVoices = (): Promise<ReaderVoiceResult> => invoke('list_reader_voices')

export const speakReaderText = (args: {
  session: string
  text: string
  language: string | null
  voice: string | null
  rate: number
}): Promise<ReaderSpeechResult> => invoke('speak_reader_text', args)

export const stopReaderSpeech = (session: string): Promise<void> =>
  invoke('stop_reader_speech', { session })

export const installReaderVoice = (): Promise<void> => invoke('install_reader_voice')

export const normalizeReadingWindow = (raw: unknown): ReadingWindowSettings => {
  const settings = raw as Partial<ReadingWindowSettings> | null | undefined
  const brightness = settings?.brightness
  return {
    immersive: settings?.immersive === true,
    swipeBrightness: settings?.swipeBrightness === true,
    brightness:
      typeof brightness === 'number' && brightness >= 0.05 && brightness <= 1 ? brightness : null,
  }
}

export const applyReadingWindow = (settings: ReadingWindowSettings): Promise<void> =>
  invoke('apply_reading_window', { immersive: settings.immersive, brightness: settings.brightness })

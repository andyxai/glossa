import { type SelectionInfo } from '../../lib/annotations'
import {
  type TranslationMode,
  type TranslationErrorCode,
  type EngineChoice,
  type TranslationResult,
} from '../../services/translation'
import { type Book, type LookupResponse, type SavedPassage } from '../../lib/types'
import { type OpenedBook } from '@glossa/reader'

export type Status = 'loading' | 'ready' | 'error'

export interface ChapterCheckUi {
  chapterIndex: number
  chapterId: string
  label: string
  status: 'offer' | 'collapsed'
  busy: boolean
  error: string | null
}

export interface Pending {
  cfi?: string
  fraction: number
  stablePage?: number
}

export interface TranslationState {
  selection: SelectionInfo
  mode: TranslationMode
  loading: boolean
  error: string | null
  errorCode: TranslationErrorCode | null
  engine: EngineChoice | null
  result: TranslationResult | null
  /** 流式阶段的已收到文本；完成后并入 result。 */
  streamingText: string
  inline: boolean
  source?: import('../../services/ai/settings.ts').AiSourceId | null
  approval?: { snapshot: string; destination: string; text: string; instruction: string }
}

export interface TranslationJobState {
  scope: 'section' | 'book'
  status: 'running' | 'done' | 'cancelled' | 'error'
  sectionIndex: number | null
  sectionsDone: number
  sectionsTotal: number
  paragraphsDone: number
  paragraphsTotal: number
  failed: number
  cached: number
  error: string | null
}

export interface InlineTranslation {
  key: string
  blockText: string
  ordinal: number | null
  text: string
  lang: string
  label: string
}

export interface ReaderOpenTarget {
  cfi?: string
  savedPassage?: SavedPassage
  chapterId?: string
  wikiPath?: string
  knowledge?: boolean
  /** 打开知识库后直接定位到编译卡。 */
  compile?: boolean
}

export interface Props {
  book: Book
  initialTarget?: ReaderOpenTarget
  onInitialOpenError?(): void
  onClose(): void
  onOpenLearning(): void
  onOpenConverted?(book: Book): void
  /** 打开另一本书并定位；书不在书库时返回 false。 */
  onOpenBook?(bookId: string, target: ReaderOpenTarget): boolean
}

// foliate-js 的 view.history（见 vendor/foliate-js/view.js 的 History 类）。
// 部分适配器（如 TXT）可能不提供，所以声明为可选并做运行时探测。
export interface ViewHistory extends EventTarget {
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  back(): void
  forward(): void
}

export type BookView = OpenedBook['view'] & { history?: ViewHistory }

export interface ToastState {
  message: string
  actionLabel?: string
  onAction?: () => void
}

export interface LoadDetail {
  doc: Document
  index: number
}

export interface LookupState {
  term: string
  rect: SelectionInfo['rect']
  response: LookupResponse | null
  loading: boolean
  error: string | null
  providerId: string | null
}

export interface LookupSource {
  id: string
  label: string
}

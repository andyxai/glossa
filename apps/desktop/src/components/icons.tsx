import type { SVGProps } from 'react'
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  BookA,
  BookOpen,
  BookOpenText,
  Bookmark,
  BookmarkPlus,
  BrainCircuit,
  ChartColumn,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Clock,
  Command,
  Copy,
  Download,
  Folder,
  FolderOpen,
  GraduationCap,
  Highlighter,
  History,
  House,
  Info,
  Keyboard,
  Languages,
  LibraryBig,
  List,
  Network,
  NotebookPen,
  PanelsTopLeft,
  Plus,
  Presentation,
  Quote,
  RotateCcw,
  RotateCw,
  ScrollText,
  Search,
  Settings,
  Sparkles,
  SquareDashed,
  Trash2,
  Upload,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react'

type IconProps = SVGProps<SVGSVGElement>

const icon = (Glyph: LucideIcon) => (props: IconProps) => (
  <Glyph width={20} height={20} strokeWidth={1.75} aria-hidden {...props} />
)

export const BookIcon = icon(BookOpen)
export const BrandIcon = icon(BookOpenText)
export const PlusIcon = icon(Plus)
export const HomeIcon = icon(House)
export const LayoutIcon = icon(PanelsTopLeft)
export const ChevronDownIcon = icon(ChevronDown)
export const ChevronLeftIcon = icon(ChevronLeft)
export const ChevronRightIcon = icon(ChevronRight)
export const FolderIcon = icon(Folder)
export const FolderOpenIcon = icon(FolderOpen)
export const ListIcon = icon(List)
export const ScrollIcon = icon(ScrollText)
export const PagesIcon = icon(BookOpen)
export const CloseIcon = icon(X)
export const RefreshIcon = icon(RotateCw)
export const BookmarkIcon = icon(Bookmark)
export const BookmarkPlusIcon = icon(BookmarkPlus)
export const ArrowLeftIcon = icon(ArrowLeft)
export const ArrowRightIcon = icon(ArrowRight)
export const TrashIcon = icon(Trash2)
export const SearchIcon = icon(Search)
export const CommandIcon = icon(Command)
export const NotesIcon = icon(NotebookPen)
export const AssistantIcon = icon(Sparkles)
export const KnowledgeIcon = icon(BrainCircuit)
export const LearningIcon = icon(GraduationCap)
export const KnowledgeGraphIcon = icon(Network)
export const SettingsIcon = icon(Settings)
export const ExportIcon = icon(Download)
export const ImportIcon = icon(Upload)
export const ArchiveIcon = icon(Archive)
export const RestoreIcon = icon(RotateCcw)
export const DictionaryIcon = icon(BookA)
export const InfoIcon = icon(Info)
export const KeyboardIcon = icon(Keyboard)
export const HistoryIcon = icon(History)
export const ShelfIcon = icon(LibraryBig)
export const ChartIcon = icon(ChartColumn)
export const QuoteIcon = icon(Quote)
export const ClockIcon = icon(Clock)
export const BoltIcon = icon(Zap)
export const SpaceIcon = icon(SquareDashed)
export const CheckIcon = icon(Check)
export const CopyIcon = icon(Copy)
export const HighlighterIcon = icon(Highlighter)
export const LanguagesIcon = icon(Languages)
export const QuizIcon = icon(CircleHelp)
export const ExplainIcon = icon(Presentation)

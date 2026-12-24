import type { ComponentType, SVGProps } from "react"
import {
  Anchor,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BookOpen,
  Box,
  Boxes,
  Braces,
  Brain,
  Building2,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  CircleStop,
  CodeXml,
  Copy,
  Database,
  DoorOpen,
  Download,
  Ellipsis,
  EyeOff,
  File as FileShape,
  FileArchive,
  FileText,
  FileType,
  Flame,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderTree,
  GitBranch,
  GitCommitHorizontal,
  History,
  House,
  Infinity as InfinityShape,
  Info,
  Languages,
  LayoutGrid,
  List,
  ListChecks,
  ListFilter,
  LoaderCircle,
  LogOut,
  Maximize,
  Minimize,
  Minus,
  Moon,
  Mountain,
  Newspaper,
  Palette,
  PanelLeft,
  Pause,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Ruler,
  Search,
  Settings,
  Square,
  SquarePen,
  SquareTerminal,
  Star,
  Sun,
  Table,
  Trash2,
  TreePine,
  TriangleAlert,
  Unlink,
  Volume2,
  Waves,
  Waypoints,
  X,
} from "lucide-react"
import { AgentIcon } from "./agent-icon"

// The app's icon set: Lucide, in the greys of the text around it. Components import icons from here,
// by the name of what they mean in this app, so the set can be changed in one place.

export type IconProps = SVGProps<SVGSVGElement> & { size?: number | string }
export type AppIconType = ComponentType<IconProps>

/** An icon as large as the text beside it. `solid` ones are filled: the buttons of a player, and a pine that would look like a bell. */
function icon(Shape: AppIconType, solid = false): AppIconType {
  return function Icon({ size = "1em", ...props }) {
    return <Shape size={size} fill={solid ? "currentColor" : "none"} {...props} />
  }
}

export { AgentIcon }
export const ArrowDownIcon = icon(ArrowDown)
export const ArrowLeftIcon = icon(ArrowLeft)
export const ArrowUpIcon = icon(ArrowUp)
export const ArticleIcon = icon(Newspaper)
export const BookOpenIcon = icon(BookOpen)
export const BoxIcon = icon(Box)
export const BracesIcon = icon(Braces)
export const BrainIcon = icon(Brain)
export const Building2Icon = icon(Building2)
export const CheckIcon = icon(Check)
export const ChevronDownIcon = icon(ChevronDown)
export const ChevronLeftIcon = icon(ChevronLeft)
export const ChevronRightIcon = icon(ChevronRight)
export const ChevronUpIcon = icon(ChevronUp)
export const CircleAlertIcon = icon(CircleAlert)
export const CircleStopIcon = icon(CircleStop)
export const ClusterIcon = icon(Boxes)
export const CodeXmlIcon = icon(CodeXml)
export const CollapseIcon = icon(Minimize)
export const CopyIcon = icon(Copy)
export const DatabaseIcon = icon(Database)
export const DoorIcon = icon(DoorOpen)
export const DownloadIcon = icon(Download)
export const ExpandIcon = icon(Maximize)
export const EyeOffIcon = icon(EyeOff)
export const FileIcon = icon(FileShape)
export const FileTextIcon = icon(FileText)
export const FileTypeIcon = icon(FileType)
export const FileZipIcon = icon(FileArchive)
export const FlameIcon = icon(Flame)
export const FolderIcon = icon(Folder)
export const FolderOpenIcon = icon(FolderOpen)
export const FolderPlusIcon = icon(FolderPlus)
export const FolderTreeIcon = icon(FolderTree)
export const GitBranchIcon = icon(GitBranch)
export const GitCommitHorizontalIcon = icon(GitCommitHorizontal)
export const HistoryIcon = icon(History)
export const HomeIcon = icon(House)
export const HubIcon = icon(Star, true)
export const InfoIcon = icon(Info)
export const LayoutGridIcon = icon(LayoutGrid)
export const ListFilterIcon = icon(ListFilter)
export const ListIcon = icon(List)
export const LoaderCircleIcon = icon(LoaderCircle)
export const LogOutIcon = icon(LogOut)
export const MinusIcon = icon(Minus)
export const MoonIcon = icon(Moon)
export const MoreIcon = icon(Ellipsis)
export const MultiSelectIcon = icon(ListChecks)
export const NotePencilIcon = icon(SquarePen)
export const PaletteIcon = icon(Palette)
export const PanelLeftIcon = icon(PanelLeft)
export const PauseIcon = icon(Pause, true)
export const PencilIcon = icon(Pencil)
export const PinIcon = icon(Pin)
export const PlayIcon = icon(Play, true)
export const PlusIcon = icon(Plus)
export const RefreshCwIcon = icon(RefreshCw)
export const RotateCcwIcon = icon(RotateCcw)
export const RulerIcon = icon(Ruler)
export const SearchIcon = icon(Search)
export const SettingsIcon = icon(Settings)
export const SpeakerIcon = icon(Volume2)
export const StopIcon = icon(Square, true)
export const SunIcon = icon(Sun)
export const TableIcon = icon(Table)
export const TerminalIcon = icon(SquareTerminal)
export const TranslateIcon = icon(Languages)
export const Trash2Icon = icon(Trash2)
export const AnchorIcon = icon(Anchor)
export const InfinityIcon = icon(InfinityShape)
export const MountainIcon = icon(Mountain)
export const WaveIcon = icon(Waves)
export const TreesIcon = icon(TreePine, true)
export const TriangleAlertIcon = icon(TriangleAlert)
export const UnlinkIcon = icon(Unlink)
export const WaypointsIcon = icon(Waypoints)
export const XIcon = icon(X)

/** Lucide has no brand marks. */
export function GithubIcon({ size = "1em", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden {...props}>
      <path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.59.24 2.76.12 3.05.74.81 1.18 1.83 1.18 3.09 0 4.42-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z" />
    </svg>
  )
}

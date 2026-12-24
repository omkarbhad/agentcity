import type { ComponentType, SVGProps } from "react"
import Add from "@mingcute/react/core-filled/add"
import Alert from "@mingcute/react/core-filled/alert"
import ArrowDown from "@mingcute/react/core-filled/arrow-down"
import ArrowLeft from "@mingcute/react/core-filled/arrow-left"
import ArrowUp from "@mingcute/react/core-filled/arrow-up"
import Book6 from "@mingcute/react/core-filled/book-6"
import Box3 from "@mingcute/react/core-filled/box-3"
import Braces from "@mingcute/react/core-filled/braces"
import Brain from "@mingcute/react/core-filled/brain"
import Building5 from "@mingcute/react/core-filled/building-5"
import Check from "@mingcute/react/core-filled/check"
import Close from "@mingcute/react/core-filled/close"
import Code from "@mingcute/react/core-filled/code"
import Copy2 from "@mingcute/react/core-filled/copy-2"
import Delete2 from "@mingcute/react/core-filled/delete-2"
import Document2 from "@mingcute/react/core-filled/document-2"
import Dots from "@mingcute/react/core-filled/dots"
import Down from "@mingcute/react/core-filled/down"
import Download2 from "@mingcute/react/core-filled/download-2"
import Edit from "@mingcute/react/core-filled/edit"
import EnterDoor from "@mingcute/react/core-filled/enter-door"
import Exit from "@mingcute/react/core-filled/exit"
import EyeOff from "@mingcute/react/core-filled/eye-off"
import File from "@mingcute/react/core-filled/file"
import FileType from "@mingcute/react/core-filled/file-type"
import FileZip from "@mingcute/react/core-filled/file-zip"
import Filter2 from "@mingcute/react/core-filled/filter-2"
import Fire from "@mingcute/react/core-filled/fire"
import Folder from "@mingcute/react/core-filled/folder"
import FolderOpen from "@mingcute/react/core-filled/folder-open"
import FolderTree from "@mingcute/react/core-filled/folder-tree"
import Fullscreen2 from "@mingcute/react/core-filled/fullscreen-2"
import FullscreenExit2 from "@mingcute/react/core-filled/fullscreen-exit-2"
import GitBranch from "@mingcute/react/core-filled/git-branch"
import GitCommitHorizontal from "@mingcute/react/core-filled/git-commit-horizontal"
import Github from "@mingcute/react/core-filled/github"
import Grid from "@mingcute/react/core-filled/grid"
import HistoryAnticlockwise from "@mingcute/react/core-filled/history-anticlockwise"
import Home4 from "@mingcute/react/core-filled/home-4"
import Information from "@mingcute/react/core-filled/information"
import Left from "@mingcute/react/core-filled/left"
import ListCheck from "@mingcute/react/core-filled/list-check"
import ListCheck2 from "@mingcute/react/core-filled/list-check-2"
import Loading from "@mingcute/react/core-filled/loading"
import Minimize from "@mingcute/react/core-filled/minimize"
import Moon from "@mingcute/react/core-filled/moon"
import More1 from "@mingcute/react/core-filled/more-1"
import NewFolder from "@mingcute/react/core-filled/new-folder"
import News from "@mingcute/react/core-filled/news"
import Palette from "@mingcute/react/core-filled/palette"
import Pause from "@mingcute/react/core-filled/pause"
import Pencil from "@mingcute/react/core-filled/pencil"
import Pin from "@mingcute/react/core-filled/pin"
import Play from "@mingcute/react/core-filled/play"
import Refresh2 from "@mingcute/react/core-filled/refresh-2"
import RefreshAnticlockwise1 from "@mingcute/react/core-filled/refresh-anticlockwise-1"
import Right from "@mingcute/react/core-filled/right"
import Ruler from "@mingcute/react/core-filled/ruler"
import Search2 from "@mingcute/react/core-filled/search-2"
import Settings3 from "@mingcute/react/core-filled/settings-3"
import Share2 from "@mingcute/react/core-filled/share-2"
import SidebarLeft from "@mingcute/react/core-filled/sidebar-left"
import Star from "@mingcute/react/core-filled/star"
import Stop from "@mingcute/react/core-filled/stop"
import StopCircle from "@mingcute/react/core-filled/stop-circle"
import Storage from "@mingcute/react/core-filled/storage"
import Sun from "@mingcute/react/core-filled/sun"
import Table from "@mingcute/react/core-filled/table"
import TerminalBox from "@mingcute/react/core-filled/terminal-box"
import Translate2 from "@mingcute/react/core-filled/translate-2"
import Anchor from "@mingcute/react/core-filled/anchor"
import InfinityLoop from "@mingcute/react/core-filled/infinity"
import Mountain from "@mingcute/react/core-filled/mountain"
import Wave from "@mingcute/react/core-filled/wave"
import Tree from "@mingcute/react/core-filled/tree"
import Unlink from "@mingcute/react/core-filled/unlink"
import Up from "@mingcute/react/core-filled/up"
import Volume from "@mingcute/react/core-filled/volume"
import Warning from "@mingcute/react/core-filled/warning"
import { AgentIcon } from "./agent-icon"

// The app's icon set: MingCute, filled, in the greys of the text around it. Components import icons
// from here, by the name of what they mean in this app, so the set can be changed in one place.

export type IconProps = SVGProps<SVGSVGElement> & { size?: number | string }
export type AppIconType = ComponentType<IconProps>

/** An icon as large as the text beside it. MingCute sets a colour of its own, which would win over a class. */
function icon(Shape: AppIconType): AppIconType {
  return function Icon({ size = "1em", style, ...props }) {
    return <Shape size={size} style={{ color: undefined, ...style }} {...props} />
  }
}

export { AgentIcon }
export const ArrowDownIcon = icon(ArrowDown)
export const ArrowLeftIcon = icon(ArrowLeft)
export const ArrowUpIcon = icon(ArrowUp)
export const ArticleIcon = icon(News)
export const BookOpenIcon = icon(Book6)
export const BoxIcon = icon(Box3)
export const BracesIcon = icon(Braces)
export const BrainIcon = icon(Brain)
export const Building2Icon = icon(Building5)
export const CheckIcon = icon(Check)
export const ChevronDownIcon = icon(Down)
export const ChevronLeftIcon = icon(Left)
export const ChevronRightIcon = icon(Right)
export const ChevronUpIcon = icon(Up)
export const CircleAlertIcon = icon(Warning)
export const CircleStopIcon = icon(StopCircle)
export const ClusterIcon = icon(Dots)
export const CodeXmlIcon = icon(Code)
export const CollapseIcon = icon(FullscreenExit2)
export const CopyIcon = icon(Copy2)
export const DatabaseIcon = icon(Storage)
export const DoorIcon = icon(EnterDoor)
export const DownloadIcon = icon(Download2)
export const ExpandIcon = icon(Fullscreen2)
export const EyeOffIcon = icon(EyeOff)
export const FileIcon = icon(File)
export const FileTextIcon = icon(Document2)
export const FileTypeIcon = icon(FileType)
export const FileZipIcon = icon(FileZip)
export const FlameIcon = icon(Fire)
export const FolderIcon = icon(Folder)
export const FolderOpenIcon = icon(FolderOpen)
export const FolderPlusIcon = icon(NewFolder)
export const FolderTreeIcon = icon(FolderTree)
export const GitBranchIcon = icon(GitBranch)
export const GitCommitHorizontalIcon = icon(GitCommitHorizontal)
export const GithubIcon = icon(Github)
export const HistoryIcon = icon(HistoryAnticlockwise)
export const HomeIcon = icon(Home4)
export const HubIcon = icon(Star)
export const InfoIcon = icon(Information)
export const LayoutGridIcon = icon(Grid)
export const ListFilterIcon = icon(Filter2)
export const ListIcon = icon(ListCheck)
export const LoaderCircleIcon = icon(Loading)
export const LogOutIcon = icon(Exit)
export const MinusIcon = icon(Minimize)
export const MoonIcon = icon(Moon)
export const MoreIcon = icon(More1)
export const MultiSelectIcon = icon(ListCheck2)
export const NotePencilIcon = icon(Edit)
export const PaletteIcon = icon(Palette)
export const PanelLeftIcon = icon(SidebarLeft)
export const PauseIcon = icon(Pause)
export const PencilIcon = icon(Pencil)
export const PinIcon = icon(Pin)
export const PlayIcon = icon(Play)
export const PlusIcon = icon(Add)
export const RefreshCwIcon = icon(Refresh2)
export const RotateCcwIcon = icon(RefreshAnticlockwise1)
export const RulerIcon = icon(Ruler)
export const SearchIcon = icon(Search2)
export const SettingsIcon = icon(Settings3)
export const SpeakerIcon = icon(Volume)
export const StopIcon = icon(Stop)
export const SunIcon = icon(Sun)
export const TableIcon = icon(Table)
export const TerminalIcon = icon(TerminalBox)
export const TranslateIcon = icon(Translate2)
export const Trash2Icon = icon(Delete2)
export const AnchorIcon = icon(Anchor)
export const InfinityIcon = icon(InfinityLoop)
export const MountainIcon = icon(Mountain)
export const WaveIcon = icon(Wave)
export const TreesIcon = icon(Tree)
export const TriangleAlertIcon = icon(Alert)
export const UnlinkIcon = icon(Unlink)
export const WaypointsIcon = icon(Share2)
export const XIcon = icon(Close)

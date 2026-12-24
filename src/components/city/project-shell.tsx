"use client"

import {
  startTransition,
  useEffect,
  useMemo,
  useState,
  useCallback,
  type ReactNode,
} from "react"
import dynamic from "next/dynamic"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useQuery } from "@tanstack/react-query"
import { DropdownMenu } from "radix-ui"
import {
  CheckIcon,
  ChevronDownIcon,
  BoxIcon,
  FolderIcon,
  EyeOffIcon,
  FolderOpenIcon,
  FolderTreeIcon,
  LayoutGridIcon,
  WaypointsIcon,
  SearchIcon,
  FileTextIcon,
  PaletteIcon,
  AgentIcon,
  AnchorIcon,
  InfinityIcon,
  MountainIcon,
  WaveIcon,
  TreesIcon,
  BracesIcon,
  BrainIcon,
  ClusterIcon,
  FileTypeIcon,
  RulerIcon,
  UnlinkIcon,
} from "@/components/ui/icons"
import type { AppIconType } from "@/components/ui/icons"
import { cx } from "@/utils/cx"
import type { CitySnapshot, LayoutMode } from "@/lib/types/city"
import { gitRepos, isTauri } from "@/lib/tauri"
import { fetchProjects } from "@/lib/projects"
import { isTypingTarget } from "@/lib/keyboard"
import { AREA_COLORS } from "@/lib/district-colors"
import { COLOR_SCALES, NOT_CODE } from "@/lib/visualization/color-utils"
import { AppIcon } from "@/components/ui/app-icon"
import { Button } from "@/components/base/buttons/button"
import { MENU_DIVIDER, MENU_PANEL, MENU_ROW } from "@/components/base/dropdown/menu-styles"
import { ChoiceMenu, type Choice } from "@/components/ui/choice-menu"
import { Loader } from "@/components/ui/loader"
import { BAR_BUTTON, BAR_MENU_BUTTON, NETWORK_TOOLS_ID } from "./network-tools"
import { useCityStore, type VisualizationMode } from "./use-city-store"
import { useAgentActivity } from "./use-agent-activity"
import { useEditorStore } from "./use-editor-store"
import { AgentsPanel } from "./agents-panel"
import { FileTree } from "./file-tree"
import { GitPanel } from "./git-panel"
import { SearchModal } from "./search-modal"
import { FOLDER_DEPTHS, TERRAIN_STYLES, useCodyName, useSettings, type IslandFolderDepth, type TerrainStyle } from "@/lib/settings"
import { SidePanel } from "./side-panel"
import { HelpDialog } from "./help-dialog"
import { CityTooltip } from "./city-tooltip"
import { EditorPane, EditorTabStrip, FileDialogs, useEditorBridge } from "./editor-pane"
import { ProjectIcon } from "@/components/project-icon"
import { AssistantMascot, LogoMark } from "@/components/logo"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { FrameNav, PANEL_TOGGLE, SidebarToggle, WindowBar } from "@/components/window-frame"
import { useKeyLabel } from "@/lib/use-key-label"
import { ResizeHandle, SidebarFooter } from "./shell-parts"

/** A text button of the title bar. Its look when pressed comes from the button itself. */
const TITLE_BUTTON = "gap-1 text-[13px]"

/** The right end of the title bar: the two assistants and the details panel. */
export function TitleBarTools({
  assistantOpen,
  agentsOpen,
  detailsOpen,
  onAssistantClick,
  onAgentsClick,
  onDetailsClick,
}: {
  assistantOpen: boolean
  agentsOpen: boolean
  detailsOpen: boolean
  onAssistantClick: () => void
  onAgentsClick: () => void
  onDetailsClick: () => void
}) {
  const keyLabel = useKeyLabel()
  const codyName = useCodyName()
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <Button
        variant="quiet"
        size="small"
        leadingIcon={AssistantMascot}
        onClick={onAssistantClick}
        aria-pressed={assistantOpen}
        title={keyLabel(`Ask ${codyName} about this project (⌘J)`)}
        aria-label={codyName}
        className={TITLE_BUTTON}
      >
        <span className="hidden sm:inline">{codyName}</span>
      </Button>
      <AgentsButton pressed={agentsOpen} onClick={onAgentsClick} />
      <Button
        variant="quiet"
        size="small"
        leadingIcon={FileTextIcon}
        onClick={onDetailsClick}
        aria-pressed={detailsOpen}
        title={detailsOpen ? "File details open with a building. Click to keep them closed" : "Open file details with a building"}
        aria-label="File details"
        className={TITLE_BUTTON}
      >
        <span className="hidden sm:inline">Details</span>
      </Button>
    </div>
  )
}

function AgentsButton({ pressed, onClick }: { pressed: boolean; onClick: () => void }) {
  const agentMode = useCityStore((s) => s.agentMode)
  const { sessions } = useAgentActivity()
  const working = agentMode && sessions.some((s) => s.active)
  return (
    <Button
      variant="quiet"
      size="small"
      leadingIcon={AgentIcon}
      onClick={onClick}
      aria-pressed={pressed}
      title={working ? "An agent is working in this project" : "Follow coding agents through the city"}
      aria-label="Agents"
      className={TITLE_BUTTON}
    >
      <span className="hidden sm:inline">Agents</span>
      {working && <span className="size-1.5 shrink-0 rounded-full bg-(--sev-ok)" aria-hidden="true" />}
    </Button>
  )
}

// Loaded when the panel first opens: its renderer is large.
const AssistantPanel = dynamic(
  () => import("./assistant-panel").then((mod) => ({ default: mod.AssistantPanel })),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full items-center justify-center">
        <Loader size="sm" variant="inline" text="Loading" />
      </div>
    ),
  }
)

// ── Constants ───────────────────────────────────────────────────────────────

const MODES: (Choice<VisualizationMode> & { icon: AppIconType })[] = [
  { key: "dependencies", label: "Group", hint: "Each group in its own colour", shortcut: "1", icon: PaletteIcon, colors: AREA_COLORS.slice(0, 6) },
  { key: "complexity", label: "Complexity", hint: "Code with many branches stands out", shortcut: "2", icon: BrainIcon, colors: COLOR_SCALES.complexity.colors },
  { key: "unused", label: "Unused", hint: "Code that no other file imports", shortcut: "3", icon: UnlinkIcon, colors: COLOR_SCALES.unused.colors },
  { key: "filesize", label: "Size", hint: "Long files stand out", shortcut: "4", icon: RulerIcon, colors: COLOR_SCALES.filesize.colors },
  { key: "types", label: "Types", hint: "Files with many types stand out", shortcut: "5", icon: BracesIcon, colors: COLOR_SCALES.types.colors },
]

const LAYOUTS: (Choice<LayoutMode> & { icon: AppIconType })[] = [
  { key: "folder", label: "Folder", hint: "One district per top-level folder", icon: FolderIcon },
  { key: "extension", label: "Extension", hint: "One district per file type", icon: FileTypeIcon },
  { key: "semantic", label: "Cluster", hint: "Files that import each other", icon: ClusterIcon },
]

const GROUND_ICONS: Record<TerrainStyle, AppIconType> = { plain: InfinityIcon, seawall: AnchorIcon, organic: WaveIcon, plinth: MountainIcon }
const GROUNDS = TERRAIN_STYLES.map((style) => ({ ...style, icon: GROUND_ICONS[style.key] }))

const VIEWS = [
  { key: "3d", label: "3D", icon: BoxIcon },
  { key: "2d", label: "2D", icon: LayoutGridIcon },
  { key: "network", label: "Network", icon: WaypointsIcon },
] as const

const MIN_PANEL = 200
const MAX_PANEL = 420
const MIN_CANVAS = 360

function clampPanel(width: number, otherPanelWidth = 0) {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280
  const maxForViewport = Math.max(MIN_PANEL, vw - otherPanelWidth - MIN_CANVAS - 24)
  return Math.min(MAX_PANEL, maxForViewport, Math.max(MIN_PANEL, width))
}

interface ProjectShellProps {
  snapshot: CitySnapshot
  explorerSnapshot?: CitySnapshot
  projectName: string
  projectId?: string
  projectRoot?: string
  repoUrl?: string
  sidebarActions?: ReactNode
  onFilesChanged?: () => void
  onChangeFolder?: () => void
  respectGitignore: boolean
  onRespectGitignoreChange?: (respect: boolean) => void
  children: ReactNode
}

// ── Right-hand File Details Panel ───────────────────────────────────────────

function SecondaryPanel({
  snapshot,
  width,
  onWidthChange,
}: {
  snapshot: CitySnapshot
  width: number
  onWidthChange: (w: number) => void
}) {
  const selectedFile = useCityStore((s) => s.selectedFile)
  const activeTab = useEditorStore((s) => s.active)
  const detailsOpen = useSettings((s) => s.detailsOpen)
  if (!detailsOpen || !selectedFile || activeTab !== null) return null

  return (
    <>
      <ResizeHandle side="right" width={width} onWidthChange={onWidthChange} label="Resize details panel" />
      <aside
        style={{ width }}
        className="hidden shrink-0 flex-col overflow-hidden md:flex"
      >
        <SidePanel snapshot={snapshot} />
      </aside>
    </>
  )
}

// ── Canvas Toolbar (floating over City view only) ───────────────────────────

/** A menu of the bar: its button shows the choice made, its name is read out and in the tooltip. */
function ToolbarMenu<K extends string>({ label, icon, value, items, onChange }: {
  label: string
  /** For choices that have no icon of their own. */
  icon?: AppIconType
  value: K
  items: Choice<K>[]
  onChange: (key: K) => void
}) {
  const current = items.find((item) => item.key === value)
  return (
    <ChoiceMenu label={label} value={value} groups={[{ label, items }]} align="center" onChange={onChange}>
      <Button
        variant="quiet"
        size="xs"
        leadingIcon={current?.icon ?? icon}
        trailingIcon={ChevronDownIcon}
        aria-label={`${label}: ${current?.label}`}
        title={label}
        className={cx(BAR_MENU_BUTTON, "@max-[520px]:[&>span]:hidden")}
      >
        <span className="hidden @[520px]:inline">{current?.label}</span>
      </Button>
    </ChoiceMenu>
  )
}

const BarDivider = () => <span className="mx-0.5 h-4 w-px shrink-0 bg-(--border-pixel)" aria-hidden="true" />

/** What the building colours mean while they show something else than the folders. */
export function ColorLegend({ mode }: { mode: VisualizationMode }) {
  if (mode === "dependencies") return null
  const { from, to, colors } = COLOR_SCALES[mode]
  return (
    <div className="glass-float flex items-center gap-2 rounded-full px-3 py-1.5 text-[12px] leading-none text-(--cream-dark)">
      {from}
      <span className="flex overflow-hidden rounded-[3px]" aria-hidden="true">
        {colors.map((color) => (
          <span key={color} className="h-2 w-5" style={{ backgroundColor: color }} />
        ))}
      </span>
      {to}
      {mode !== "filesize" && (
        <span className="ml-1.5 flex items-center gap-1.5">
          <span className="size-2 rounded-[3px]" style={{ backgroundColor: NOT_CODE }} aria-hidden="true" />
          Not code
        </span>
      )}
    </div>
  )
}

function CanvasToolbar() {
  const visualizationMode = useCityStore((s) => s.visualizationMode)
  const setMode = useCityStore((s) => s.setMode)
  const layoutMode = useCityStore((s) => s.layoutMode)
  const setLayoutMode = useCityStore((s) => s.setLayoutMode)
  const viewDimension = useCityStore((s) => s.viewDimension)
  const setViewDimension = useCityStore((s) => s.setViewDimension)
  const showTrees = useSettings((s) => s.showTrees)
  const setShowTrees = useSettings((s) => s.setShowTrees)
  const terrainStyle = useSettings((s) => s.terrainStyle)
  const setTerrainStyle = useSettings((s) => s.setTerrainStyle)
  const hasTrees = terrainStyle !== "plain" && viewDimension === "3d"
  const hasFolderIslands = useSettings((s) => s.islandLayout === "archipelago") && hasTrees && layoutMode === "folder"
  const folderDepth = useSettings((s) => s.islandFolderDepth)
  const setFolderDepth = useSettings((s) => s.setIslandFolderDepth)

  return (
    <div className="pointer-events-none absolute inset-x-0 top-3 z-20 flex flex-col items-center gap-1.5 px-3">
      <div className="pointer-events-auto flex max-w-full items-center gap-1 overflow-x-auto glass-float rounded-full p-1 [scrollbar-width:none] [&>*]:shrink-0">
        <SegmentedControl
          aria-label="View"
          className="bg-transparent p-0 shadow-none"
          selectedKeys={new Set([viewDimension])}
          onSelectionChange={(keys) => {
            const first = [...keys][0]
            if (first === "3d" || first === "2d" || first === "network") setViewDimension(first)
          }}
        >
          {VIEWS.map(({ key, label, icon }) => (
            <SegmentedControlItem key={key} id={key} className="h-7 gap-1.5 px-2.5 text-[12.5px]">
              <AppIcon icon={icon} className="size-3.5" />
              <span className="hidden @[640px]:inline">{label}</span>
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        {/* The network has its own arrangement and colours: neither menu changes it */}
        <BarDivider />
        {viewDimension === "network" ? (
          <div id={NETWORK_TOOLS_ID} className="contents" />
        ) : (
          <>
            <ToolbarMenu label="Group files by" value={layoutMode} items={LAYOUTS} onChange={setLayoutMode} />
            <ToolbarMenu label="Colour buildings by" value={visualizationMode} items={MODES} onChange={setMode} />
          </>
        )}
        {hasFolderIslands && (
          <ToolbarMenu
            label="Folder depth"
            icon={FolderTreeIcon}
            value={`${folderDepth}`}
            items={FOLDER_DEPTHS}
            onChange={(depth) => startTransition(() => setFolderDepth(Number(depth) as IslandFolderDepth))}
          />
        )}
        {viewDimension === "3d" && <BarDivider />}
        {viewDimension === "3d" && (
          <ToolbarMenu
            label="Ground"
            value={terrainStyle}
            items={GROUNDS}
            onChange={(style) => startTransition(() => setTerrainStyle(style))}
          />
        )}
        {hasTrees && (
          <Button
            variant="quiet"
            size="xs"
            aria-pressed={showTrees}
            aria-label="Trees"
            title={showTrees ? "Hide trees and parks" : "Show trees and parks"}
            onClick={() => startTransition(() => setShowTrees(!showTrees))}
            leadingIcon={TreesIcon}
            className={cx(BAR_BUTTON, "@max-[640px]:[&>span]:hidden")}
          >
            <span className="hidden @[640px]:inline">Trees</span>
          </Button>
        )}
      </div>
      {viewDimension !== "network" && <ColorLegend mode={visualizationMode} />}
    </div>
  )
}

// ── Project Shell ───────────────────────────────────────────────────────────

export function ProjectShell({
  snapshot,
  explorerSnapshot = snapshot,
  projectName,
  projectId,
  projectRoot,
  repoUrl,
  sidebarActions,
  onFilesChanged,
  onChangeFolder,
  respectGitignore,
  onRespectGitignoreChange,
  children,
}: ProjectShellProps) {
  const keyLabel = useKeyLabel()
  useEditorBridge(onFilesChanged)
  const router = useRouter()
  // Remembered, so a sidebar you closed stays closed in the next project too
  const sidebarOpen = useSettings((s) => s.sidebarOpen)
  const setSidebarOpen = useSettings((s) => s.setSidebarOpen)
  const detailsOpen = useSettings((s) => s.detailsOpen)
  const setDetailsOpen = useSettings((s) => s.setDetailsOpen)
  const [sidebarView, setSidebarView] = useState<"files" | "git">("files")
  useEffect(() => {
    const openSidebar = () => {
      setSidebarOpen(true)
      setSidebarView("files")
    }
    window.addEventListener("codecity:reveal-folder", openSidebar)
    window.addEventListener("codecity:reveal-file", openSidebar)
    return () => {
      window.removeEventListener("codecity:reveal-folder", openSidebar)
      window.removeEventListener("codecity:reveal-file", openSidebar)
    }
  }, [setSidebarOpen])
  const [searchOpen, setSearchOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [primaryWidth, setPrimaryWidth] = useState(250)
  const [secondaryWidth, setSecondaryWidth] = useState(280)
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [assistantExpanded, setAssistantExpanded] = useState(false)
  const [assistantWidth, setAssistantWidth] = useState(420)
  const [agentsOpen, setAgentsOpen] = useState(false)
  const selectedFile = useCityStore((s) => s.selectedFile)
  const selectFile = useCityStore((s) => s.selectFile)
  const filePaths = useMemo(() => snapshot.files.map((f) => f.path), [snapshot.files])
  const openTabs = useEditorStore((s) => s.tabs)
  const activeTab = useEditorStore((s) => s.active)
  const activateTab = useEditorStore((s) => s.activate)
  const openTab = useEditorStore((s) => s.open)

  const { data: recentProjects = [] } = useQuery({
    queryKey: ["project-switcher-list"],
    queryFn: async () => {
      const list = await fetchProjects()
      return list.filter((p) => p.status === "COMPLETED").slice(0, 12)
    },
    staleTime: 30_000,
  })

  const isDesktop = isTauri()
  const { data: gitDirs = [] } = useQuery({
    queryKey: ["git-repos", repoUrl],
    queryFn: () => gitRepos(repoUrl!),
    enabled: isDesktop && Boolean(repoUrl),
    retry: false,
  })
  const showGit = sidebarView === "git" && gitDirs.length > 0

  const handleAgentsClick = useCallback(() => {
    setAgentsOpen((v) => {
      const next = !v
      if (next) {
        setAssistantOpen(false)
      }
      return next
    })
  }, [])

  const openSearch = useCallback(() => {
    setSearchOpen(true)
  }, [])

  const toggleSearch = useCallback(() => {
    setSearchOpen((v) => !v)
  }, [])

  const recentSearchPaths = useMemo(
    () => openTabs.filter((t) => !t.diff).map((t) => t.path),
    [openTabs],
  )

  const handleSearchSelect = useCallback(
    (relPath: string, line?: number) => {
      const idx = snapshot.files.findIndex((f) => f.path === relPath)
      selectFile(relPath, idx >= 0 ? idx : undefined)
      openTab(relPath, line ? `#L${line}` : null)
    },
    [snapshot.files, selectFile, openTab],
  )

  // Keyboard shortcuts
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        const key = e.key.toLowerCase()
        if (key === "b" || key === "e") { e.preventDefault(); setSidebarOpen(!sidebarOpen); return }
        if (key === "p") { e.preventDefault(); openSearch(); return }
        if (key === "f" && !(e.target instanceof Element && e.target.closest(".cm-editor"))) { e.preventDefault(); openSearch(); return }
        if (key === "j") {
          e.preventDefault()
          setAssistantOpen((v) => {
            const next = !v
            if (next) {
              setAgentsOpen(false)
            }
            return next
          })
          return
        }
      }
      if (isTypingTarget(e)) return
      if (e.key === "/") {
        e.preventDefault()
        openSearch()
        return
      }
      if (e.key === "?") {
        e.preventDefault()
        setHelpOpen((v) => !v)
        return
      }
      if (e.key === "l" || e.key === "L") {
        e.preventDefault()
        setSidebarOpen(!sidebarOpen)
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [openSearch, sidebarOpen, setSidebarOpen])

  const showDockedAssistant = assistantOpen && !assistantExpanded
  const rightOpen = showDockedAssistant || agentsOpen || (detailsOpen && Boolean(selectedFile))

  const clampAssistant = useCallback(
    (w: number) => {
      const vw = typeof window !== "undefined" ? window.innerWidth : 1280
      const other = sidebarOpen ? primaryWidth : 0
      const maxForViewport = Math.max(320, vw - other - MIN_CANVAS - 24)
      setAssistantWidth(Math.min(580, maxForViewport, Math.max(320, w)))
    },
    [sidebarOpen, primaryWidth]
  )
  const clampPrimary = useCallback(
    (w: number) => setPrimaryWidth(clampPanel(w, rightOpen ? (showDockedAssistant ? assistantWidth : secondaryWidth) : 0)),
    [assistantWidth, rightOpen, secondaryWidth, showDockedAssistant]
  )
  const clampSecondary = useCallback(
    (w: number) => setSecondaryWidth(clampPanel(w, sidebarOpen ? primaryWidth : 0)),
    [sidebarOpen, primaryWidth]
  )

  useEffect(() => {
    const onResize = () => {
      setPrimaryWidth((w) => clampPanel(w, rightOpen ? secondaryWidth : 0))
      setSecondaryWidth((w) => clampPanel(w, sidebarOpen ? primaryWidth : 0))
    }
    window.addEventListener("resize", onResize)
    return () => window.removeEventListener("resize", onResize)
  }, [sidebarOpen, primaryWidth, rightOpen, secondaryWidth])

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-(--bg-deep) text-(--cream)">
      <FileDialogs />
      <HelpDialog open={helpOpen} onOpenChange={setHelpOpen} />


      <WindowBar>
        <div className="flex shrink-0 items-center gap-0.5">
          <SidebarToggle shortcut="⌘B" />
          <FrameNav />
          <Button
            variant="quiet"
            size="small"
            iconOnly
            leadingIcon={SearchIcon}
            title={keyLabel("Search files and code (⌘K)")}
            aria-label="Search files and code"
            aria-pressed={searchOpen}
            onClick={toggleSearch}
          />
        </div>

        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <Button variant="quiet" size="small" title="Switch project" className="shrink-0 text-[13px] data-[state=open]:bg-(--selected)">
              <ProjectIcon name={projectName} repoUrl={repoUrl} className="size-[18px]" />
              <span className="max-w-[150px] truncate">{projectName}</span>
              <AppIcon icon={ChevronDownIcon} className="size-3 text-(--muted)" />
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="start"
              sideOffset={6}
              className={cx(MENU_PANEL, "max-h-[min(420px,var(--radix-dropdown-menu-content-available-height))] max-w-[280px]")}
            >
              {activeTab !== null && (
                <>
                  <DropdownMenu.Item onSelect={() => activateTab(null)} className={MENU_ROW}>
                    <LogoMark className="size-5" />
                    Back to the city
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator className={MENU_DIVIDER} />
                </>
              )}
              {recentProjects.map((p) => {
                const label = p.name.split("/").pop() || p.name
                const isCurrent = p.id === projectId
                return (
                  <DropdownMenu.Item
                    key={p.id}
                    onSelect={() => {
                      if (!isCurrent) router.push(`/project?id=${encodeURIComponent(p.id)}`)
                    }}
                    className={cx(MENU_ROW, isCurrent && "text-(--cream)")}
                  >
                    <ProjectIcon name={label} repoUrl={p.repoUrl} className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                    {isCurrent && <AppIcon icon={CheckIcon} className="size-3.5 shrink-0" />}
                  </DropdownMenu.Item>
                )
              })}
              <DropdownMenu.Separator className={MENU_DIVIDER} />
              {onChangeFolder && (
                <DropdownMenu.Item onSelect={onChangeFolder} className={MENU_ROW}>
                  <AppIcon icon={FolderOpenIcon} className="size-4" />
                  Change folder
                </DropdownMenu.Item>
              )}
              <DropdownMenu.CheckboxItem
                checked={respectGitignore}
                disabled={!onRespectGitignoreChange}
                onCheckedChange={(checked) => onRespectGitignoreChange?.(checked)}
                title="Leaves out the files .gitignore names. Changing it builds the city again"
                className={cx(MENU_ROW, "data-[disabled]:opacity-50")}
              >
                <AppIcon icon={EyeOffIcon} className="size-4" />
                <span className="min-w-0 flex-1">Respect .gitignore</span>
                {respectGitignore && <AppIcon icon={CheckIcon} className="size-3.5 shrink-0" />}
              </DropdownMenu.CheckboxItem>
              <DropdownMenu.Item asChild>
                <Link href="/dashboard" className={MENU_ROW}>
                  <AppIcon icon={LayoutGridIcon} className="size-4" />
                  All cities
                </Link>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        <div className="flex h-full min-w-0 flex-1 items-center overflow-hidden">
          <EditorTabStrip />
        </div>

        <TitleBarTools
          assistantOpen={assistantOpen}
          agentsOpen={agentsOpen}
          onAssistantClick={() => {
            setAssistantOpen((v) => {
              const next = !v
              if (next) {
                setAgentsOpen(false)
              }
              return next
            })
          }}
          onAgentsClick={handleAgentsClick}
          detailsOpen={detailsOpen}
          onDetailsClick={() => setDetailsOpen(!detailsOpen)}
        />
      </WindowBar>

      {/* The panels lie on the ground of the window, so the city is the one lit thing in it */}
      <div className="flex min-h-0 flex-1 px-2 pb-2">
        {sidebarOpen && (
          <>
            <div
              style={{ width: primaryWidth }}
              className="flex shrink-0 flex-col overflow-hidden"
            >
              {/* The file tree, and Git for a folder with a repository */}
              <aside className="flex min-h-0 flex-1 flex-col overflow-hidden">
                {gitDirs.length > 0 && (
                  <div className="shrink-0 pb-1.5">
                    <SegmentedControl
                      aria-label="Sidebar view"
                      className="w-full"
                      selectedKeys={new Set([showGit ? "git" : "files"])}
                      onSelectionChange={(keys) => setSidebarView([...keys][0] === "git" ? "git" : "files")}
                    >
                      <SegmentedControlItem id="files" className="h-7 flex-1 text-[13px]">
                        Files
                      </SegmentedControlItem>
                      <SegmentedControlItem id="git" className="h-7 flex-1 text-[13px]">
                        Git
                      </SegmentedControlItem>
                    </SegmentedControl>
                  </div>
                )}
                {showGit && repoUrl && (
                  <GitPanel key={repoUrl} repoUrl={repoUrl} projectName={projectName} dirs={gitDirs} snapshot={snapshot} />
                )}
                {/* Hidden rather than removed, so open folders and the scroll position are kept */}
                <div className={cx("flex min-h-0 flex-1 flex-col", showGit && "hidden")}>
                  <FileTree
                    snapshot={explorerSnapshot}
                    selectionSnapshot={snapshot}
                    rootName={projectName}
                    repoUrl={repoUrl}
                  />
                </div>
              </aside>

              <SidebarFooter actions={sidebarActions} />
            </div>
            <ResizeHandle side="left" width={primaryWidth} onWidthChange={clampPrimary} label="Resize explorer" />
          </>
        )}

        <section className="@container relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg)">
          <div className="relative flex-1 overflow-hidden">
            <CanvasToolbar />
            {children}
            <CityTooltip snapshot={snapshot} />
            <EditorPane projectName={projectName} />
            {assistantOpen && assistantExpanded && (
              <div className="absolute inset-0 z-30 flex flex-col bg-(--bg)">
                <AssistantPanel
                  projectId={projectId}
                  projectName={projectName}
                  filePaths={filePaths}
                  expanded
                  onToggleExpand={() => setAssistantExpanded(false)}
                  onClose={() => {
                    setAssistantOpen(false)
                    setAssistantExpanded(false)
                  }}
                />
              </div>
            )}
          </div>
        </section>

        {/* One panel at a time: Cody, the agents, or the file that is selected */}
        {showDockedAssistant ? (
          <>
            <ResizeHandle side="right" width={assistantWidth} onWidthChange={clampAssistant} label="Resize the chat" />
            <div key="dock-assistant" style={{ width: assistantWidth }} className="cc-drill-in hidden shrink-0 flex-col overflow-hidden rounded-[18px] md:flex">
              <AssistantPanel
                projectId={projectId}
                projectName={projectName}
                filePaths={filePaths}
                expanded={false}
                onToggleExpand={() => setAssistantExpanded(true)}
                onClose={() => setAssistantOpen(false)}
              />
            </div>
          </>
        ) : agentsOpen ? (
          <>
            <ResizeHandle side="right" width={secondaryWidth} onWidthChange={clampSecondary} label="Resize agents panel" />
            <aside key="dock-agents" style={{ width: secondaryWidth }} className="cc-drill-in hidden shrink-0 flex-col overflow-hidden md:flex">
              <AgentsPanel snapshot={snapshot} onClose={() => setAgentsOpen(false)} />
            </aside>
          </>
        ) : (
          <SecondaryPanel snapshot={snapshot} width={secondaryWidth} onWidthChange={clampSecondary} />
        )}
      </div>

      <SearchModal
        isOpen={searchOpen}
        onOpenChange={setSearchOpen}
        repoUrl={repoUrl}
        workspaceName={projectName}
        recentPaths={recentSearchPaths}
        onSelectFile={handleSearchSelect}
        onSelectFolder={(relPath) => {
          setSidebarOpen(true)
          window.dispatchEvent(new CustomEvent("codecity:reveal-folder", { detail: relPath }))
        }}
      />
    </div>
  )
}

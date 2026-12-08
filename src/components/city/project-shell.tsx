"use client"

import { useRef, useEffect, useMemo, useState, useCallback, type ReactNode } from "react"
import dynamic from "next/dynamic"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useQuery } from "@tanstack/react-query"
import { DropdownMenu } from "radix-ui"
import {
  CheckIcon,
  ChevronDownIcon,
  NetworkIcon,
  BoxIcon,
  FileCodeIcon,
  FolderIcon,
  LayoutGridIcon,
  WaypointsIcon,
  SearchIcon,
  ShieldCheckIcon,
  SettingsIcon,
  PanelLeftIcon,
  PaletteIcon,
  CircleHelpIcon,
  SparkleIcon,
  XIcon,
} from "@/components/ui/icons"
import type { AppIconType } from "@/components/ui/icons"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@codecity/ui/components/dialog"
import { cn } from "@codecity/ui/lib/utils"
import type { CitySnapshot, LayoutMode } from "@/lib/types/city"
import type { SecurityScanResult } from "@/lib/tauri"
import { startSecurityScan, isTauri, getProjects } from "@/lib/tauri"
import { normalizeProjectRecord } from "@/lib/projects"
import { pollSecurityScan } from "@/lib/security"
import { isTypingTarget } from "@/lib/keyboard"
import { AppIcon } from "@/components/ui/app-icon"
import { Loader } from "@/components/ui/loader"
import { useCityStore, type VisualizationMode } from "./use-city-store"
import { useEditorStore } from "./use-editor-store"
import { FileTree } from "./file-tree"
import { SidePanel } from "./side-panel"
import { SecuritySidebar } from "./security-sidebar"
import { HelpDialog } from "./help-dialog"
import { SettingsPanel } from "./settings-panel"
import { CityTooltip } from "./city-tooltip"
import { EditorPane, EditorTabStrip, FileDialogs, useEditorBridge } from "./editor-pane"
import { ProjectIcon } from "@/components/project-icon"
import { LogoMark } from "@/components/logo"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { FrameNav, shellIconButton, ThemeToggle, useReserveTrafficLights } from "@/components/window-frame"

// Lazy-load the OpenUI Assistant bundle only when opened so initial project load stays instant.
const AssistantPanel = dynamic(
  () => import("./assistant-panel").then((mod) => ({ default: mod.AssistantPanel })),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full items-center justify-center bg-(--bg)">
        <Loader size="sm" text="Loading Assistant…" />
      </div>
    ),
  }
)

// ── Resize Handle ───────────────────────────────────────────────────────────

function ResizeHandle({
  side,
  width,
  onWidthChange,
}: {
  side: "left" | "right"
  width: number
  onWidthChange: (width: number) => void
}) {
  const handleRef = useRef<HTMLDivElement>(null)
  const widthRef = useRef(width)
  widthRef.current = width

  useEffect(() => {
    const el = handleRef.current
    if (!el) return

    let startX = 0
    let startWidth = 0
    let dragging = false

    function endDrag() {
      dragging = false
      document.body.style.cursor = ""
      document.body.style.userSelect = ""
      window.removeEventListener("mousemove", onMouseMove)
      window.removeEventListener("mouseup", endDrag)
    }

    function onMouseDown(e: MouseEvent) {
      e.preventDefault()
      startX = e.clientX
      startWidth = widthRef.current
      dragging = true
      document.body.style.cursor = "col-resize"
      document.body.style.userSelect = "none"
      window.addEventListener("mousemove", onMouseMove)
      window.addEventListener("mouseup", endDrag)
    }

    function onMouseMove(e: MouseEvent) {
      if (!dragging) return
      const delta = e.clientX - startX
      onWidthChange(clampPanel(startWidth + (side === "left" ? delta : -delta)))
    }

    el.addEventListener("mousedown", onMouseDown)
    return () => {
      el.removeEventListener("mousedown", onMouseDown)
      if (dragging) endDrag()
    }
  }, [side, onWidthChange])

  return (
    <div
      ref={handleRef}
      role="separator"
      aria-orientation="vertical"
      aria-label={side === "left" ? "Resize explorer" : "Resize details panel"}
      className="group relative z-20 hidden w-2 shrink-0 cursor-col-resize items-center justify-center md:flex"
    >
      <span className="h-10 w-[3px] rounded-full bg-transparent transition-colors group-hover:bg-(--border-light) group-active:bg-primary" />
    </div>
  )
}

// ── Constants ───────────────────────────────────────────────────────────────

const MODES: { key: VisualizationMode; label: string; hint: string; shortcut: string }[] = [
  { key: "dependencies", label: "Dependencies", hint: "District colours, busier files stronger", shortcut: "1" },
  { key: "complexity", label: "Complexity", hint: "Green is simple, red is complex", shortcut: "2" },
  { key: "unused", label: "Unused", hint: "Files whose exports nothing imports", shortcut: "3" },
  { key: "filesize", label: "Size", hint: "Blue is small, red is large", shortcut: "4" },
  { key: "types", label: "Types", hint: "Files that declare many types", shortcut: "5" },
]

const LAYOUTS: { key: LayoutMode; label: string; hint: string; icon: AppIconType }[] = [
  { key: "folder", label: "Folder", hint: "One district per top-level folder", icon: FolderIcon },
  { key: "extension", label: "Extension", hint: "One district per file type", icon: FileCodeIcon },
  { key: "semantic", label: "Cluster", hint: "Files that import each other", icon: NetworkIcon },
]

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
  navbarActions?: ReactNode
  onFilesChanged?: () => void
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
  if (!selectedFile) return null

  return (
    <>
      <ResizeHandle side="right" width={width} onWidthChange={onWidthChange} />
      <aside
        style={{ width }}
        className="hidden shrink-0 flex-col overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg) md:flex"
      >
        <SidePanel snapshot={snapshot} />
      </aside>
    </>
  )
}

// ── Canvas Toolbar (floating over City view only) ───────────────────────────

const menuContent =
  "z-50 min-w-[232px] rounded-[12px] border border-(--border-pixel) bg-(--bg-card) p-1 shadow-(--shadow-lg) outline-none"
const menuItem =
  "flex cursor-pointer items-center gap-2.5 rounded-[8px] px-2 py-1.5 outline-none transition-colors data-[highlighted]:bg-(--bg-raised)"

function ToolbarMenu<K extends string>({
  label,
  icon,
  value,
  options,
  onChange,
}: {
  label: string
  icon: AppIconType
  value: K
  options: { key: K; label: string; hint: string; shortcut?: string; icon?: AppIconType }[]
  onChange: (key: K) => void
}) {
  const current = options.find((o) => o.key === value)
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={`${label}: ${current?.label}`}
          title={label}
          className="cc-seg-btn gap-1.5 pl-2.5 pr-2 data-[state=open]:bg-(--bg-on) data-[state=open]:text-(--cream)"
        >
          <AppIcon icon={current?.icon ?? icon} />
          <span className="hidden text-(--cream) @[520px]:inline">{current?.label}</span>
          <AppIcon icon={ChevronDownIcon} className="!size-3 text-(--muted)" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="center" sideOffset={8} className={menuContent}>
          <DropdownMenu.Label className="px-2 pb-1 pt-1.5 text-[11px] font-medium text-(--muted)">{label}</DropdownMenu.Label>
          <DropdownMenu.RadioGroup value={value} onValueChange={(key) => onChange(key as K)}>
            {options.map((o) => (
              <DropdownMenu.RadioItem key={o.key} value={o.key} className={menuItem}>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-[13px] font-medium text-(--cream)">{o.label}</span>
                  <span className="truncate text-[11.5px] text-(--muted)">{o.hint}</span>
                </span>
                {o.shortcut && <kbd className="shrink-0 rounded-[5px] bg-(--bg-raised) px-1.5 py-px font-sans text-[11px] text-(--cream-dark)">{o.shortcut}</kbd>}
                <span className="flex size-4 shrink-0 items-center justify-center text-(--cream)">
                  <DropdownMenu.ItemIndicator>
                    <AppIcon icon={CheckIcon} className="size-3.5" />
                  </DropdownMenu.ItemIndicator>
                </span>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

function CanvasToolbar() {
  const visualizationMode = useCityStore((s) => s.visualizationMode)
  const setMode = useCityStore((s) => s.setMode)
  const layoutMode = useCityStore((s) => s.layoutMode)
  const setLayoutMode = useCityStore((s) => s.setLayoutMode)
  const viewDimension = useCityStore((s) => s.viewDimension)
  const setViewDimension = useCityStore((s) => s.setViewDimension)
  const flat = { background: "transparent", padding: 0 }

  // Concentric curved floating pill toolbar with BoardUI sliding SegmentedControl.
  return (
    <div className="pointer-events-none absolute inset-x-0 top-3 z-20 flex justify-center px-3">
      <div className="pointer-events-auto flex max-w-full items-center gap-1 rounded-[14px] border border-(--border-pixel) bg-(--bg-card)/95 p-1 shadow-(--shadow-lg)">
        <SegmentedControl
          aria-label="View"
          variant="plain"
          selectedKeys={new Set([viewDimension])}
          onSelectionChange={(keys) => {
            const first = [...keys][0]
            if (first === "3d" || first === "2d" || first === "network") setViewDimension(first)
          }}
        >
          {VIEWS.map(({ key, label, icon }) => (
            <SegmentedControlItem key={key} id={key} className="h-7 gap-1.5 px-2.5 text-[12px]">
              <AppIcon icon={icon} className="size-3.5" active={viewDimension === key} />
              <span className="hidden @[640px]:inline">{label}</span>
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <span className="h-4 w-px shrink-0 bg-(--border-light)" aria-hidden="true" />
        <ToolbarMenu label="Group files by" icon={FolderIcon} value={layoutMode} options={LAYOUTS} onChange={setLayoutMode} />
        <ToolbarMenu label="Colour buildings by" icon={PaletteIcon} value={visualizationMode} options={MODES} onChange={setMode} />
      </div>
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
  navbarActions,
  onFilesChanged,
  children,
}: ProjectShellProps) {
  useEditorBridge(onFilesChanged)
  const router = useRouter()
  const reserveLights = useReserveTrafficLights()
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")
  const [firstSearchMatch, setFirstSearchMatch] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [primaryWidth, setPrimaryWidth] = useState(250)
  const [secondaryWidth, setSecondaryWidth] = useState(280)
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [assistantExpanded, setAssistantExpanded] = useState(false)
  const [assistantWidth, setAssistantWidth] = useState(400)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const selectedFile = useCityStore((s) => s.selectedFile)
  const selectFile = useCityStore((s) => s.selectFile)
  const setStoreSearch = useCityStore((s) => s.setSearch)
  const activeTab = useEditorStore((s) => s.active)
  const activateTab = useEditorStore((s) => s.activate)
  const openTab = useEditorStore((s) => s.open)

  const { data: recentProjects = [] } = useQuery({
    queryKey: ["project-switcher-list"],
    queryFn: async () => {
      const raw = await getProjects()
      return raw
        .map((r) => normalizeProjectRecord(r as unknown as Record<string, unknown>))
        .filter((p) => p.status === "COMPLETED")
        .slice(0, 12)
    },
    staleTime: 30_000,
  })

  // Security scan state
  const [securityOpen, setSecurityOpen] = useState(false)
  const [securityResult, setSecurityResult] = useState<SecurityScanResult | null>(null)
  const [securityLoading, setSecurityLoading] = useState(false)
  const [securityError, setSecurityError] = useState<string | null>(null)
  const stopPollRef = useRef<(() => void) | null>(null)

  const isDesktop = isTauri()
  const canScan = isDesktop && !!projectId && !!projectRoot

  const runSecurityScan = useCallback(async () => {
    if (!canScan || !projectId || !projectRoot || securityLoading) return
    stopPollRef.current?.()
    setSecurityLoading(true)
    setSecurityError(null)
    try {
      await startSecurityScan(projectId, projectRoot)
      stopPollRef.current = pollSecurityScan(
        projectId,
        (result) => setSecurityResult(result),
        (result) => { setSecurityResult(result); setSecurityLoading(false) },
        (err) => { setSecurityError(err.message); setSecurityLoading(false) }
      )
    } catch (err) {
      setSecurityError(err instanceof Error ? err.message : String(err))
      setSecurityLoading(false)
    }
  }, [securityLoading, canScan, projectId, projectRoot])

  const handleSecurityClick = useCallback(() => {
    if (securityOpen) {
      setSecurityOpen(false)
      return
    }
    setAssistantOpen(false)
    setSecurityOpen(true)
    void runSecurityScan()
  }, [securityOpen, runSecurityScan])

  const handleSecurityClose = useCallback(() => {
    setSecurityOpen(false)
  }, [])

  useEffect(() => {
    setSecurityResult(null)
    setSecurityLoading(false)
    setSecurityError(null)
    setSecurityOpen(false)
    return () => {
      stopPollRef.current?.()
      stopPollRef.current = null
    }
  }, [projectId])

  useEffect(() => {
    if (selectedFile) setSecurityOpen(false)
  }, [selectedFile])

  const updateSearch = useCallback(
    (q: string) => {
      setSearchQuery(q)
      setStoreSearch(q)
    },
    [setStoreSearch]
  )

  const openSearch = useCallback(() => {
    setSidebarOpen(true)
    setSearchOpen(true)
    window.setTimeout(() => {
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    }, 40)
  }, [])

  const closeSearch = useCallback(() => {
    setSearchOpen(false)
    updateSearch("")
  }, [updateSearch])

  const toggleSearch = useCallback(() => {
    if (searchOpen && sidebarOpen) {
      closeSearch()
    } else {
      openSearch()
    }
  }, [searchOpen, sidebarOpen, closeSearch, openSearch])

  // Keyboard shortcuts
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        const key = e.key.toLowerCase()
        if (key === "b" || key === "e") { e.preventDefault(); setSidebarOpen((v) => !v); return }
        if (key === "f" && !(e.target instanceof Element && e.target.closest(".cm-editor"))) { e.preventDefault(); openSearch(); return }
        if (key === ",") { e.preventDefault(); setSettingsOpen((v) => !v); return }
        if (key === "j") { e.preventDefault(); setAssistantOpen((v) => !v); return }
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
        setSidebarOpen((v) => !v)
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [openSearch])

  const showSecurityPanel = securityOpen && canScan
  const showDockedAssistant = assistantOpen && !assistantExpanded
  const rightOpen = showDockedAssistant || showSecurityPanel || Boolean(selectedFile)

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

      {/* Settings Dialog (opened from bottom-left Settings button or ⌘,) */}
      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent className="max-w-[420px] p-0">
          <DialogHeader className="border-b border-(--border-pixel) px-4 py-3">
            <DialogTitle className="text-[14px] font-medium">Settings</DialogTitle>
          </DialogHeader>
          <div className="max-h-[70vh] overflow-y-auto p-1">
            <SettingsPanel />
          </div>
        </DialogContent>
      </Dialog>

      {/* Sculpted macOS titlebar with top-right pill dock */}
      <header
        data-tauri-drag-region
        className="flex h-11 shrink-0 items-center gap-1.5 bg-(--bg-deep) pr-2.5"
        style={{ paddingLeft: reserveLights ? 80 : 12 }}
      >
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            className={shellIconButton}
            title={sidebarOpen ? "Hide explorer (⌘B)" : "Show explorer (⌘B)"}
            aria-label={sidebarOpen ? "Hide explorer" : "Show explorer"}
            aria-pressed={sidebarOpen}
            onClick={() => setSidebarOpen((v) => !v)}
          >
            <AppIcon icon={PanelLeftIcon} />
          </button>
          <FrameNav />
          <button
            type="button"
            className={cn(
              shellIconButton,
              "aria-pressed:bg-(--bg-raised) aria-pressed:text-(--cream)"
            )}
            title={searchOpen ? "Close search (Esc)" : "Search files & symbols (/)"}
            aria-label={searchOpen ? "Close search" : "Search files"}
            aria-pressed={searchOpen}
            onClick={toggleSearch}
          >
            <AppIcon icon={SearchIcon} />
          </button>
        </div>

        <span className="mx-1 h-4 w-px shrink-0 bg-(--border-pixel)" aria-hidden="true" />

        {/* Project switcher dropdown — never unexpectedly exits to main menu */}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              title="Switch project"
              className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[12.5px] font-medium text-(--cream) transition-colors hover:bg-(--bg-raised) data-[state=open]:bg-(--bg-raised)"
            >
              <ProjectIcon name={projectName} repoUrl={repoUrl} className="size-[18px]" />
              <span className="max-w-[150px] truncate">{projectName}</span>
              <AppIcon icon={ChevronDownIcon} className="size-3 text-(--muted)" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="start"
              sideOffset={6}
              className="z-50 min-w-[210px] max-w-[280px] rounded-[12px] border border-(--border-pixel) bg-(--bg) p-1 shadow-(--shadow-lg) outline-none"
            >
              {activeTab !== null && (
                <>
                  <DropdownMenu.Item
                    onSelect={() => activateTab(null)}
                    className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[12.5px] font-medium text-(--cream) outline-none data-[highlighted]:bg-(--bg-raised)"
                  >
                    <LogoMark className="size-4 rounded-[4px]" />
                    <span>Show 3D City</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator className="my-1 h-px bg-(--border-pixel)" />
                </>
              )}
              {recentProjects.length > 0 && (
                <div className="max-h-[240px] overflow-y-auto scroll-thin">
                  {recentProjects.map((p) => {
                    const label = p.name.includes("/") ? p.name.split("/").pop() ?? p.name : p.name
                    const isCurrent = p.id === projectId
                    return (
                      <DropdownMenu.Item
                        key={p.id}
                        onSelect={() => {
                          if (!isCurrent) router.push(`/project?id=${encodeURIComponent(p.id)}`)
                        }}
                        className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[12.5px] text-(--cream-dark) outline-none data-[highlighted]:bg-(--bg-raised) data-[highlighted]:text-(--cream)"
                      >
                        <ProjectIcon name={label} repoUrl={p.repoUrl} className="size-4 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">{label}</span>
                        {isCurrent && <AppIcon icon={CheckIcon} className="size-3.5 shrink-0 text-primary" />}
                      </DropdownMenu.Item>
                    )
                  })}
                </div>
              )}
              <DropdownMenu.Separator className="my-1 h-px bg-(--border-pixel)" />
              <DropdownMenu.Item asChild>
                <Link
                  href="/dashboard"
                  className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[12.5px] text-(--muted) outline-none data-[highlighted]:bg-(--bg-raised) data-[highlighted]:text-(--cream)"
                >
                  <AppIcon icon={LayoutGridIcon} className="size-3.5" />
                  <span>All cities</span>
                </Link>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        {/* Pill tab strip directly inside the unified titlebar */}
        <div className="flex min-w-0 flex-1 items-center overflow-hidden">
          <EditorTabStrip embedded />
        </div>

        {/* Sculpted top-right pill dock */}
        <div className="flex shrink-0 items-center gap-0.5 rounded-full border border-(--border-pixel) bg-(--bg) px-1.5 py-0.5">
          {navbarActions}
          <button
            type="button"
            onClick={() => setAssistantOpen((v) => !v)}
            aria-pressed={assistantOpen}
            title="CodeCity Assistant (⌘J)"
            aria-label="CodeCity Assistant"
            className={cn(
              shellIconButton,
              "w-auto gap-1.5 rounded-full px-2.5 text-[12px] font-medium aria-pressed:bg-(--bg-raised) aria-pressed:text-(--cream)"
            )}
          >
            <AppIcon icon={SparkleIcon} className="size-3.5" active={assistantOpen} />
            <span className="hidden sm:inline">Assistant</span>
          </button>
          {canScan && (
            <button
              type="button"
              onClick={handleSecurityClick}
              title={securityLoading ? "Security scan running" : "Security scan"}
              aria-label="Security scan"
              aria-pressed={securityOpen}
              className={cn(shellIconButton, "relative rounded-full aria-pressed:bg-(--bg-raised)")}
            >
              <AppIcon icon={ShieldCheckIcon} />
              {securityLoading && (
                <span aria-hidden="true" className="absolute right-1 top-1 size-1.5 rounded-full bg-primary motion-safe:animate-pulse" />
              )}
            </button>
          )}
          <button
            type="button"
            className={cn(shellIconButton, "rounded-full")}
            title="Shortcuts (?)"
            aria-label="Shortcuts"
            onClick={() => setHelpOpen(true)}
          >
            <AppIcon icon={CircleHelpIcon} />
          </button>
          <ThemeToggle className="rounded-full" />
        </div>
      </header>

      {/* Sculpted curved bento workspace: Stacked Left Capsules | Curved Stage | Curved Right Panel */}
      <div className="flex min-h-0 flex-1 px-2 pb-2">
        {sidebarOpen && (
          <>
            <div
              style={{ width: primaryWidth }}
              className="flex shrink-0 flex-col gap-2 overflow-hidden"
            >
              {/* Top left capsule: Clean file tree (search revealed only when toggled) */}
              <aside className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg)">
                {searchOpen && (
                  <div className="shrink-0 border-b border-(--border-pixel) p-2">
                    <div className="group relative">
                      <AppIcon icon={SearchIcon} className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-(--muted) transition-colors group-focus-within:text-(--cream)" />
                      <input
                        ref={searchInputRef}
                        type="search"
                        value={searchQuery}
                        onChange={(e) => updateSearch(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.stopPropagation()
                            closeSearch()
                          } else if (e.key === "Enter" && firstSearchMatch) {
                            e.preventDefault()
                            const idx = snapshot.files.findIndex((f) => f.path === firstSearchMatch)
                            selectFile(firstSearchMatch, idx >= 0 ? idx : undefined)
                            openTab(firstSearchMatch)
                          }
                        }}
                        placeholder="Search files & symbols…"
                        aria-label="Search files and symbols"
                        className="h-8 w-full rounded-lg border border-(--border-light) bg-(--bg-card) pl-8 pr-7 text-[12px] text-(--cream) outline-none transition-colors placeholder:text-(--muted) focus:border-primary [&::-webkit-search-cancel-button]:hidden"
                      />
                      <button
                        type="button"
                        onClick={closeSearch}
                        aria-label="Close search"
                        title="Close search (Esc)"
                        className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)"
                      >
                        <AppIcon icon={XIcon} className="size-3" />
                      </button>
                    </div>
                  </div>
                )}

                {/* File tree */}
                <div className="flex min-h-0 flex-1 flex-col">
                  <FileTree
                    snapshot={explorerSnapshot}
                    selectionSnapshot={snapshot}
                    rootName={projectName}
                    repoUrl={repoUrl}
                    filterQuery={searchOpen ? searchQuery : ""}
                    onFirstMatchChange={setFirstSearchMatch}
                  />
                </div>
              </aside>

              {/* Bottom left capsule: Settings */}
              <div className="shrink-0 rounded-[16px] border border-(--border-pixel) bg-(--bg) p-1.5">
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  className="flex h-8 w-full items-center gap-2 rounded-[10px] px-2.5 text-[12.5px] text-(--cream-dark) transition-colors hover:bg-(--bg-raised) hover:text-(--cream)"
                >
                  <AppIcon icon={SettingsIcon} className="size-4 text-(--muted)" />
                  <span>Settings</span>
                </button>
              </div>
            </div>
            <ResizeHandle side="left" width={primaryWidth} onWidthChange={clampPrimary} />
          </>
        )}

        {/* Main curved canvas / editor stage */}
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
                  expanded
                  onToggleExpand={() => setAssistantExpanded(false)}
                  onClose={() => {
                    setAssistantOpen(false)
                    setAssistantExpanded(false)
                  }}
                  onRunSecurityScan={canScan ? handleSecurityClick : undefined}
                />
              </div>
            )}
          </div>
        </section>

        {/* Right-hand sculpted panel: Assistant (docked), Security, or File Details */}
        {showDockedAssistant ? (
          <>
            <ResizeHandle side="right" width={assistantWidth} onWidthChange={clampAssistant} />
            <div style={{ width: assistantWidth }} className="hidden shrink-0 flex-col overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg) md:flex">
              <AssistantPanel
                projectId={projectId}
                projectName={projectName}
                expanded={false}
                onToggleExpand={() => setAssistantExpanded(true)}
                onClose={() => setAssistantOpen(false)}
                onRunSecurityScan={canScan ? handleSecurityClick : undefined}
              />
            </div>
          </>
        ) : !showSecurityPanel ? (
          <SecondaryPanel snapshot={snapshot} width={secondaryWidth} onWidthChange={clampSecondary} />
        ) : (
          <>
            <ResizeHandle side="right" width={secondaryWidth} onWidthChange={clampSecondary} />
            <div style={{ width: secondaryWidth }} className="hidden shrink-0 flex-col overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg) md:flex">
              <SecuritySidebar
                result={securityResult}
                loading={securityLoading}
                error={securityError}
                onRetry={canScan ? runSecurityScan : undefined}
                onClose={handleSecurityClose}
              />
            </div>
          </>
        )}
      </div>
    </div>
  )
}

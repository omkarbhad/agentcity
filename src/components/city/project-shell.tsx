"use client"

import {
  useRef,
  useEffect,
  useMemo,
  useState,
  useCallback,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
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
  RobotIcon,
} from "@/components/ui/icons"
import type { AppIconType } from "@/components/ui/icons"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@codecity/ui/components/dialog"
import { cx } from "@/utils/cx"
import type { CitySnapshot, LayoutMode } from "@/lib/types/city"
import type { SecurityScanResult } from "@/lib/tauri"
import { checkProjectStatus, startSecurityScan, isTauri } from "@/lib/tauri"
import { fetchProjects } from "@/lib/projects"
import { pollSecurityScan } from "@/lib/security"
import { isTypingTarget } from "@/lib/keyboard"
import { AppIcon } from "@/components/ui/app-icon"
import { Button } from "@/components/base/buttons/button"
import { StatusDot } from "@/components/base/badges/status-dot"
import { Kbd } from "@/components/base/kbd/kbd"
import { Loader } from "@/components/ui/loader"
import { useCityStore, type VisualizationMode } from "./use-city-store"
import { useAgentActivity } from "./use-agent-activity"
import { useEditorStore } from "./use-editor-store"
import { AgentsPanel } from "./agents-panel"
import { FileTree } from "./file-tree"
import { SearchModal } from "./search-modal"
import { SidePanel } from "./side-panel"
import { SecuritySidebar } from "./security-sidebar"
import { HelpDialog } from "./help-dialog"
import { SETTINGS_TABS, SettingsPanel, type SettingsTab } from "./settings-panel"
import { CityTooltip } from "./city-tooltip"
import { EditorPane, EditorTabStrip, FileDialogs, useEditorBridge } from "./editor-pane"
import { ProjectIcon } from "@/components/project-icon"
import { AssistantMascot, LogoMark } from "@/components/logo"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { FrameNav, ThemeToggle, useReserveTrafficLights } from "@/components/window-frame"

// Lazy-load the OpenUI Assistant bundle only when opened so initial project load stays instant.
const AssistantPanel = dynamic(
  () => import("./assistant-panel").then((mod) => ({ default: mod.AssistantPanel })),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full items-center justify-center bg-background-primary-default">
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
  label,
}: {
  side: "left" | "right"
  width: number
  onWidthChange: (width: number) => void
  label?: string
}) {
  const widthRef = useRef(width)
  widthRef.current = width
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
    rafId: number
    pendingClientX: number
  } | null>(null)
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    return () => {
      const drag = dragRef.current
      if (drag) {
        if (drag.rafId) cancelAnimationFrame(drag.rafId)
        dragRef.current = null
        document.body.style.cursor = ""
        document.body.style.userSelect = ""
      }
    }
  }, [])

  const endDrag = useCallback((el?: HTMLDivElement | null, pointerId?: number) => {
    const drag = dragRef.current
    if (!drag || (pointerId !== undefined && drag.pointerId !== pointerId)) return
    if (drag.rafId) cancelAnimationFrame(drag.rafId)
    dragRef.current = null
    setDragging(false)
    document.body.style.cursor = ""
    document.body.style.userSelect = ""
    if (el && pointerId !== undefined && el.hasPointerCapture(pointerId)) {
      try {
        el.releasePointerCapture(pointerId)
      } catch {
        // Ignore if capture was already released.
      }
    }
  }, [])

  const handlePointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startWidth: widthRef.current,
      rafId: 0,
      pendingClientX: e.clientX,
    }
    setDragging(true)
    document.body.style.cursor = "col-resize"
    document.body.style.userSelect = "none"
  }, [])

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== e.pointerId) return
      drag.pendingClientX = e.clientX
      if (drag.rafId) return
      drag.rafId = requestAnimationFrame(() => {
        const active = dragRef.current
        if (!active) return
        active.rafId = 0
        const delta = active.pendingClientX - active.startX
        onWidthChange(active.startWidth + (side === "left" ? delta : -delta))
      })
    },
    [side, onWidthChange]
  )

  const handleKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
      e.preventDefault()
      const step = e.key === "ArrowRight" ? 16 : -16
      onWidthChange(widthRef.current + (side === "left" ? step : -step))
    },
    [side, onWidthChange]
  )

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-valuenow={Math.round(width)}
      aria-label={label ?? (side === "left" ? "Resize explorer" : "Resize details panel")}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => endDrag(e.currentTarget, e.pointerId)}
      onPointerCancel={(e) => endDrag(e.currentTarget, e.pointerId)}
      onLostPointerCapture={(e) => endDrag(e.currentTarget, e.pointerId)}
      onKeyDown={handleKeyDown}
      className="group relative z-20 hidden w-2 shrink-0 cursor-col-resize touch-none items-center justify-center outline-none md:flex"
    >
      <span
        aria-hidden="true"
        className={cx(
          "pointer-events-none flex h-[25px] w-[15px] items-center justify-center gap-[2px] rounded-full border border-border-button-default bg-background-primary-default shadow-xs transition-opacity duration-150",
          dragging
            ? "border-primary/60 opacity-100"
            : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
        )}
      >
        <span className="h-2.5 w-px rounded-full bg-text-tertiary" />
        <span className="h-2.5 w-px rounded-full bg-text-tertiary" />
        <span className="h-2.5 w-px rounded-full bg-text-tertiary" />
      </span>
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
  const activeTab = useEditorStore((s) => s.active)
  if (!selectedFile || activeTab !== null) return null

  return (
    <>
      <ResizeHandle side="right" width={width} onWidthChange={onWidthChange} label="Resize details panel" />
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
        <Button
          variant="quiet"
          size="xs"
          leadingIcon={current?.icon ?? icon}
          trailingIcon={ChevronDownIcon}
          aria-label={`${label}: ${current?.label}`}
          title={label}
          className="h-7 rounded-lg px-2 data-[state=open]:bg-(--bg-on) data-[state=open]:text-(--cream)"
        >
          <span className="hidden @[520px]:inline">{current?.label}</span>
        </Button>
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
                {o.shortcut && <Kbd className="shrink-0">{o.shortcut}</Kbd>}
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
  useEffect(() => {
    const openSidebar = () => setSidebarOpen(true)
    window.addEventListener("codecity:reveal-folder", openSidebar)
    window.addEventListener("codecity:reveal-file", openSidebar)
    return () => {
      window.removeEventListener("codecity:reveal-folder", openSidebar)
      window.removeEventListener("codecity:reveal-file", openSidebar)
    }
  }, [])
  const [searchOpen, setSearchOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("appearance")
  useEffect(() => {
    const onOpenSettings = (event: Event) => {
      const tab = (event as CustomEvent<string | undefined>).detail
      const isValid = typeof tab === "string" && (SETTINGS_TABS as readonly string[]).includes(tab)
      setSettingsTab(isValid ? (tab as SettingsTab) : "appearance")
      setSettingsOpen(true)
    }
    window.addEventListener("codecity:open-settings", onOpenSettings)
    return () => window.removeEventListener("codecity:open-settings", onOpenSettings)
  }, [])
  const [helpOpen, setHelpOpen] = useState(false)
  const [primaryWidth, setPrimaryWidth] = useState(250)
  const [secondaryWidth, setSecondaryWidth] = useState(280)
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [assistantExpanded, setAssistantExpanded] = useState(false)
  const [assistantWidth, setAssistantWidth] = useState(420)
  const [agentsOpen, setAgentsOpen] = useState(false)
  const agentMode = useCityStore((s) => s.agentMode)
  const { sessions: agentSessions } = useAgentActivity()
  const hasActiveAgent = agentSessions.some((s) => s.active)
  const selectedFile = useCityStore((s) => s.selectedFile)
  const selectFile = useCityStore((s) => s.selectFile)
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

  // Security scan state
  const [securityOpen, setSecurityOpen] = useState(false)
  const [securityResult, setSecurityResult] = useState<SecurityScanResult | null>(null)
  const [securityLoading, setSecurityLoading] = useState(false)
  const [securityError, setSecurityError] = useState<string | null>(null)
  const stopPollRef = useRef<(() => void) | null>(null)

  const isDesktop = isTauri()
  const { data: projectStatus } = useQuery({
    queryKey: ["project-status", projectId],
    queryFn: () => checkProjectStatus(projectId!),
    enabled: isDesktop && Boolean(projectId),
    staleTime: 30_000,
  })
  const activeBranch = projectStatus?.branch || undefined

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
    setAgentsOpen(false)
    setSecurityOpen(true)
    void runSecurityScan()
  }, [securityOpen, runSecurityScan])

  const handleAgentsClick = useCallback(() => {
    setAgentsOpen((v) => {
      const next = !v
      if (next) {
        setAssistantOpen(false)
        setSecurityOpen(false)
      }
      return next
    })
  }, [])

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

  const openSearch = useCallback(() => {
    setSearchOpen(true)
  }, [])

  const toggleSearch = useCallback(() => {
    setSearchOpen((v) => !v)
  }, [])

  const recentSearchPaths = useMemo(
    () => openTabs.map((t) => t.path),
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
        if (key === "b" || key === "e") { e.preventDefault(); setSidebarOpen((v) => !v); return }
        if (key === "p") { e.preventDefault(); openSearch(); return }
        if (key === "f" && !(e.target instanceof Element && e.target.closest(".cm-editor"))) { e.preventDefault(); openSearch(); return }
        if (key === ",") { e.preventDefault(); setSettingsOpen((v) => !v); return }
        if (key === "j") {
          e.preventDefault()
          setAssistantOpen((v) => {
            const next = !v
            if (next) {
              setSecurityOpen(false)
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
        setSidebarOpen((v) => !v)
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [openSearch])

  const showSecurityPanel = securityOpen && canScan
  const showDockedAssistant = assistantOpen && !assistantExpanded
  const rightOpen = showDockedAssistant || agentsOpen || showSecurityPanel || Boolean(selectedFile)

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

      {/* BoardUI Settings Modal (opened from bottom-left Settings button, Cody, or ⌘,) */}
      <Dialog
        open={settingsOpen}
        onOpenChange={(open) => {
          setSettingsOpen(open)
          if (!open) setSettingsTab("appearance")
        }}
      >
        <DialogContent className="max-w-[660px] overflow-hidden p-0">
          <DialogHeader className="border-b border-separator-border px-4 py-3">
            <DialogTitle className="text-[14px] font-semibold text-text-primary">Settings</DialogTitle>
          </DialogHeader>
          <SettingsPanel initialTab={settingsTab} />
        </DialogContent>
      </Dialog>

      {/* Sculpted macOS titlebar with top-right pill dock */}
      <header
        data-tauri-drag-region
        className="flex h-11 shrink-0 items-center gap-1.5 bg-(--bg-deep) pr-2.5"
        style={{ paddingLeft: reserveLights ? 80 : 12 }}
      >
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            variant="quiet"
            size="small"
            iconOnly
            leadingIcon={PanelLeftIcon}
            title={sidebarOpen ? "Hide explorer (⌘B)" : "Show explorer (⌘B)"}
            aria-label={sidebarOpen ? "Hide explorer" : "Show explorer"}
            aria-pressed={sidebarOpen}
            onClick={() => setSidebarOpen((v) => !v)}
          />
          <FrameNav />
          <Button
            variant="quiet"
            size="small"
            iconOnly
            leadingIcon={SearchIcon}
            title="Search files & code (⌘K)"
            aria-label="Search files and code"
            aria-pressed={searchOpen}
            onClick={toggleSearch}
          />
        </div>

        <span className="mx-1 h-4 w-px shrink-0 bg-(--border-pixel)" aria-hidden="true" />

        {/* Project switcher dropdown — never unexpectedly exits to main menu */}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <Button variant="quiet" size="small" title="Switch project" className="shrink-0 data-[state=open]:bg-background-secondary-default">
              <ProjectIcon name={projectName} repoUrl={repoUrl} className="size-[18px]" />
              <span className="max-w-[150px] truncate">{projectName}</span>
              <AppIcon icon={ChevronDownIcon} className="size-3 text-(--muted)" />
            </Button>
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

        {/* Compact top-right pill dock */}
        <div className="flex h-7.5 shrink-0 items-center gap-0.5 rounded-full border border-(--border-pixel) bg-(--bg) p-0.5">
          {navbarActions}
          <Button
            variant="quiet"
            size="xs"
            onClick={() => {
              setAssistantOpen((v) => {
                const next = !v
                if (next) {
                  setSecurityOpen(false)
                  setAgentsOpen(false)
                }
                return next
              })
            }}
            aria-pressed={assistantOpen}
            title="Cody · Agentcity Assistant (⌘J)"
            aria-label="Cody Assistant"
            className={cx(
              "h-6 gap-1.5 rounded-full px-2 text-[12px] font-medium",
              assistantOpen && "bg-primary/12 text-text-primary hover:bg-primary/16"
            )}
          >
            <AssistantMascot className="size-3.5 rounded-[4px]" />
            <span className="hidden sm:inline">Cody</span>
          </Button>
          <Button
            variant="quiet"
            size="xs"
            onClick={handleAgentsClick}
            aria-pressed={agentsOpen}
            title="Agents · Live activity & trails"
            aria-label="Agents"
            className={cx(
              "h-6 gap-1.5 rounded-full px-2 text-[12px] font-medium",
              agentsOpen && "bg-primary/12 text-text-primary hover:bg-primary/16"
            )}
          >
            <AppIcon icon={RobotIcon} active={agentsOpen} className="size-3.5" />
            <span className="hidden sm:inline">Agents</span>
            {agentMode && (
              <StatusDot color={hasActiveAgent ? "green" : "yellow"} halo={false} />
            )}
          </Button>
          {canScan && (
            <Button
              variant="quiet"
              size="xs"
              iconOnly
              leadingIcon={ShieldCheckIcon}
              onClick={handleSecurityClick}
              title={securityLoading ? "Security scan running" : "Security scan"}
              aria-label="Security scan"
              aria-pressed={securityOpen}
              className={cx("relative rounded-full overflow-visible", securityOpen && "bg-background-tertiary-default")}
            >
              {securityLoading && (
                <span aria-hidden="true" className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-primary" />
              )}
            </Button>
          )}
          <ThemeToggle size="xs" className="rounded-full" />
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
              {/* Top left capsule: Clean file tree */}
              <aside className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg)">
                {/* File tree */}
                <div className="flex min-h-0 flex-1 flex-col">
                  <FileTree
                    snapshot={explorerSnapshot}
                    selectionSnapshot={snapshot}
                    rootName={projectName}
                    repoUrl={repoUrl}
                  />
                </div>
              </aside>

              {/* Bottom left capsule: Settings */}
              <div className="shrink-0 rounded-[16px] border border-(--border-pixel) bg-(--bg) p-1.5">
                <Button
                  variant="quiet"
                  size="small"
                  leadingIcon={SettingsIcon}
                  onClick={() => setSettingsOpen(true)}
                  className="w-full justify-start"
                >
                  Settings
                </Button>
              </div>
            </div>
            <ResizeHandle side="left" width={primaryWidth} onWidthChange={clampPrimary} label="Resize explorer" />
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
              <div className="absolute inset-0 z-30 flex flex-col bg-background-primary-default">
                <AssistantPanel
                  projectId={projectId}
                  projectName={projectName}
                  branch={activeBranch}
                  filePaths={snapshot.files.map((f) => f.path)}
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

        {/* Right-hand sculpted panel: Assistant (docked) > Agents > Security > File Details */}
        {showDockedAssistant ? (
          <>
            <ResizeHandle side="right" width={assistantWidth} onWidthChange={clampAssistant} label="Resize Cody panel" />
            <div style={{ width: assistantWidth }} className="hidden shrink-0 flex-col overflow-hidden rounded-[18px] border border-separator-border bg-background-primary-default md:flex">
              <AssistantPanel
                projectId={projectId}
                projectName={projectName}
                branch={activeBranch}
                filePaths={snapshot.files.map((f) => f.path)}
                expanded={false}
                onToggleExpand={() => setAssistantExpanded(true)}
                onClose={() => setAssistantOpen(false)}
                onRunSecurityScan={canScan ? handleSecurityClick : undefined}
              />
            </div>
          </>
        ) : agentsOpen ? (
          <>
            <ResizeHandle side="right" width={secondaryWidth} onWidthChange={clampSecondary} label="Resize agents panel" />
            <aside style={{ width: secondaryWidth }} className="hidden shrink-0 flex-col overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg) md:flex">
              <AgentsPanel snapshot={snapshot} onClose={() => setAgentsOpen(false)} />
            </aside>
          </>
        ) : showSecurityPanel ? (
          <>
            <ResizeHandle side="right" width={secondaryWidth} onWidthChange={clampSecondary} label="Resize details panel" />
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

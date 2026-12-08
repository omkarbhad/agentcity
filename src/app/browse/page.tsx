"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { useQueryClient } from "@tanstack/react-query"
import CodeMirror, { EditorView, type Extension } from "@uiw/react-codemirror"
import { languages } from "@codemirror/language-data"
import { LanguageDescription } from "@codemirror/language"
import { DropdownMenu } from "radix-ui"
import {
  RiAlertLine,
  RiArrowUpLine,
  RiBuilding2Line,
  RiCheckLine,
  RiEyeLine,
  RiEyeOffLine,
  RiFolderOpenLine,
  RiMoreLine,
} from "@remixicon/react"
import {
  ChevronDownIcon,
  ChevronRightIcon,
  PanelLeftIcon,
  SearchIcon,
  SettingsIcon,
  TriangleAlertIcon,
  XIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@codecity/ui/components/dialog"
import { editorSyntax } from "@/components/city/editor-pane"
import { getFileKind, hasPreviewMode, isMediaKind, isStructuredBinaryKind } from "@/components/city/editor-utils"
import { ArchiveViewer } from "@/components/city/archive-viewer"
import { FileIcon } from "@/components/city/file-icons"
import { JsonViewer } from "@/components/city/json-viewer"
import { JsonlViewer } from "@/components/city/jsonl-viewer"
import { MarkdownPreview } from "@/components/city/markdown-preview"
import { MediaViewer } from "@/components/city/media-viewer"
import { MermaidDiagram } from "@/components/city/mermaid-diagram"
import { SpeakButton } from "@/components/city/speak-button"
import { SqliteViewer } from "@/components/city/sqlite-viewer"
import { TableViewer } from "@/components/city/table-viewer"
import { WebpageViewer } from "@/components/city/webpage-viewer"
import { SettingsPanel } from "@/components/city/settings-panel"
import { LogoMark } from "@/components/logo"
import { ProjectIcon } from "@/components/project-icon"
import { Breadcrumb, BreadcrumbItem } from "@/components/base/breadcrumb/breadcrumb"
import { Button as BuiButton } from "@/components/base/buttons/button"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { FrameNav, shellIconButton, ThemeToggle, useReserveTrafficLights } from "@/components/window-frame"
import { isTypingTarget } from "@/lib/keyboard"
import {
  readOpenedFile,
  statOpenedFile,
  type FileStat,
} from "@/lib/opened-files"
import {
  browseLocalDir,
  enqueueAnalysis,
  estimateFolderSize,
  openLocalFileInViewer,
  type BrowseEntry,
  type BrowseShortcut,
  type FolderEstimate,
} from "@/lib/tauri"
import { cn } from "@codecity/ui/lib/utils"

const viewerTheme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--bg)", color: "var(--cream)", fontSize: "13px" },
  ".cm-scroller": { fontFamily: "var(--font-mono-stack)", lineHeight: "1.65" },
  ".cm-gutters": { backgroundColor: "var(--bg)", color: "var(--dim)", border: "none", paddingLeft: "6px" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--cream-dark)" },
  ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--cream) 4%, transparent)" },
})

interface OpenFileTab {
  path: string
  name: string
  loading: boolean
  error: string | null
  content: string
  stat: FileStat | null
}

function baseName(p: string) {
  return p.split("/").filter(Boolean).pop() ?? p
}

function formatSize(bytes: number): string {
  if (bytes <= 0) return "—"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function useCodeLanguage(path: string | null) {
  const [ext, setExt] = useState<Extension | null>(null)
  useEffect(() => {
    setExt(null)
    if (!path) return
    const desc = LanguageDescription.matchFilename(languages, path)
    if (!desc) return
    let live = true
    desc.load().then((lang) => {
      if (live) setExt(lang)
    }).catch(() => {})
    return () => {
      live = false
    }
  }, [path])
  return ext
}

export default function BrowseWorkspacePage() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const reserveLights = useReserveTrafficLights()

  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [sidebarWidth, setSidebarWidth] = useState(260)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")
  const [showHidden, setShowHidden] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)

  // Local directory state + lazy children map
  const [rootPath, setRootPath] = useState<string>("")
  const [homePath, setHomePath] = useState<string>("")
  const [parentPath, setParentPath] = useState<string | null>(null)
  const [shortcuts, setShortcuts] = useState<BrowseShortcut[]>([])
  const [childrenByDir, setChildrenByDir] = useState<Record<string, BrowseEntry[]>>({})
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set())
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set())
  const [activeFolder, setActiveFolder] = useState<string>("")
  const [rootLoading, setRootLoading] = useState(true)
  const [rootError, setRootError] = useState<string | null>(null)

  // Open file tabs in the center universal viewer
  const [tabs, setTabs] = useState<OpenFileTab[]>([])
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null)
  const [previewByPath, setPreviewByPath] = useState<Record<string, boolean>>({})

  // Create City + large-folder warning state
  const [checkingPath, setCheckingPath] = useState<string | null>(null)
  const [pendingWarning, setPendingWarning] = useState<FolderEstimate | null>(null)
  const [enqueueing, setEnqueueing] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const loadRoot = useCallback(async (dir?: string) => {
    setRootLoading(true)
    setRootError(null)
    try {
      const res = await browseLocalDir(dir)
      if (!res) {
        setRootError("Desktop app is required to browse local folders.")
        return
      }
      setRootPath(res.path)
      setHomePath(res.home)
      setParentPath(res.parent)
      setShortcuts(res.shortcuts)
      setActiveFolder(res.path)
      setChildrenByDir({ [res.path]: res.entries })
      setExpandedDirs(new Set([res.path]))
    } catch (err) {
      setRootError(err instanceof Error ? err.message : "Could not open folder")
    } finally {
      setRootLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadRoot(undefined)
  }, [loadRoot])

  const toggleFolder = useCallback(
    async (dirPath: string) => {
      setActiveFolder(dirPath)
      const isOpen = expandedDirs.has(dirPath)
      if (isOpen) {
        setExpandedDirs((prev) => {
          const next = new Set(prev)
          next.delete(dirPath)
          return next
        })
        return
      }
      setExpandedDirs((prev) => new Set(prev).add(dirPath))
      if (childrenByDir[dirPath]) return
      setLoadingDirs((prev) => new Set(prev).add(dirPath))
      try {
        const res = await browseLocalDir(dirPath)
        if (res) {
          setChildrenByDir((prev) => ({ ...prev, [dirPath]: res.entries }))
        }
      } finally {
        setLoadingDirs((prev) => {
          const next = new Set(prev)
          next.delete(dirPath)
          return next
        })
      }
    },
    [expandedDirs, childrenByDir]
  )

  const openFile = useCallback(async (filePath: string) => {
    setActiveTabPath(filePath)
    const name = baseName(filePath)
    const kind = getFileKind(name)
    setPreviewByPath((prev) => (filePath in prev ? prev : { ...prev, [filePath]: hasPreviewMode(kind) }))

    let alreadyLoaded = false
    setTabs((prev) => {
      const existing = prev.find((t) => t.path === filePath)
      if (existing && !existing.error) {
        alreadyLoaded = true
        return prev
      }
      const nextTab: OpenFileTab = {
        path: filePath,
        name,
        loading: true,
        error: null,
        content: "",
        stat: null,
      }
      return existing ? prev.map((t) => (t.path === filePath ? nextTab : t)) : [...prev, nextTab]
    })
    if (alreadyLoaded) return

    try {
      const canonical = (await openLocalFileInViewer(filePath)) ?? filePath
      const stat = await statOpenedFile(canonical).catch(() => null)
      const shouldReadText = !isMediaKind(kind) && !isStructuredBinaryKind(kind) && !(stat && stat.isBinary)
      const content = shouldReadText ? await readOpenedFile(canonical) : ""
      setTabs((prev) =>
        prev.map((t) =>
          t.path === filePath
            ? { ...t, loading: false, error: null, content, stat }
            : t
        )
      )
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setTabs((prev) =>
        prev.map((t) =>
          t.path === filePath ? { ...t, loading: false, error: message } : t
        )
      )
    }
  }, [])

  const closeTab = useCallback((path: string) => {
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.path === path)
      const next = prev.filter((t) => t.path !== path)
      setActiveTabPath((curr) => {
        if (curr !== path) return curr
        if (next.length === 0) return null
        return next[Math.min(idx, next.length - 1)].path
      })
      return next
    })
  }, [])

  const startCityAnalysis = useCallback(
    async (folderPath: string) => {
      setEnqueueing(true)
      setActionError(null)
      try {
        const res = await enqueueAnalysis(folderPath)
        await queryClient.invalidateQueries({ queryKey: ["projects"] })
        setPendingWarning(null)
        router.push(`/analyze?id=${encodeURIComponent(res.projectId)}`)
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Could not create city")
      } finally {
        setEnqueueing(false)
      }
    },
    [queryClient, router]
  )

  const handleCreateCity = useCallback(
    async (folderPath: string) => {
      if (!folderPath) return
      setCheckingPath(folderPath)
      setActionError(null)
      try {
        const estimate = await estimateFolderSize(folderPath)
        if (estimate.isLarge) {
          setPendingWarning(estimate)
        } else {
          await startCityAnalysis(folderPath)
        }
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Could not inspect folder size")
      } finally {
        setCheckingPath(null)
      }
    },
    [startCityAnalysis]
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
    setSearchQuery("")
  }, [])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        const key = e.key.toLowerCase()
        if (key === "b") { e.preventDefault(); setSidebarOpen((v) => !v); return }
        if (key === "f" && !(e.target instanceof Element && e.target.closest(".cm-editor"))) { e.preventDefault(); openSearch(); return }
        if (key === ",") { e.preventDefault(); setSettingsOpen((v) => !v); return }
      }
      if (isTypingTarget(e)) return
      if (e.key === "/") {
        e.preventDefault()
        openSearch()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [openSearch])

  const activeTab = useMemo(
    () => tabs.find((t) => t.path === activeTabPath) ?? null,
    [tabs, activeTabPath]
  )
  const activeKind = activeTab ? getFileKind(activeTab.name) : "code"
  const activeIsMedia = isMediaKind(activeKind)
  const activeIsStructured = isStructuredBinaryKind(activeKind)
  const activeIsBinary = Boolean(activeTab?.stat?.isBinary && !activeIsMedia && !activeIsStructured)
  const activeHasPreview = activeTab && !activeIsMedia && !activeIsStructured && !activeIsBinary ? hasPreviewMode(activeKind) : false
  const activePreview = activeTab ? (previewByPath[activeTab.path] ?? activeHasPreview) : false
  const langExt = useCodeLanguage(activeTab && !activePreview && !activeIsMedia && !activeIsStructured ? activeTab.path : null)
  const cmExtensions = useMemo(
    () => (langExt ? [viewerTheme, editorSyntax, langExt] : [viewerTheme, editorSyntax]),
    [langExt]
  )

  const activeBreadcrumbs = useMemo(() => {
    if (!activeTab) return []
    const rel = rootPath && activeTab.path.startsWith(`${rootPath}/`)
      ? activeTab.path.slice(rootPath.length + 1)
      : activeTab.path
    return rel.split("/").filter(Boolean)
  }, [activeTab, rootPath])

  const cityTargetFolder = activeFolder || rootPath
  const cityTargetName = baseName(cityTargetFolder || "Folder")
  const rootLabel = rootPath === homePath ? "Home" : baseName(rootPath || "Files")
  const needle = searchQuery.trim().toLowerCase()

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = sidebarWidth
    const onMove = (ev: PointerEvent) => {
      setSidebarWidth(Math.max(200, Math.min(440, startW + (ev.clientX - startX))))
    }
    const onUp = () => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
  }

  const renderDirRows = (dirPath: string, depth: number): React.ReactNode => {
    const entries = childrenByDir[dirPath] ?? []
    const visible = entries.filter((e) => {
      if (!showHidden && e.isHidden) return false
      if (needle && !e.isDir && !e.name.toLowerCase().includes(needle)) return false
      return true
    })

    return visible.map((entry) => {
      const indent = depth * 14 + 8
      if (entry.isDir) {
        const expanded = expandedDirs.has(entry.path)
        const loading = loadingDirs.has(entry.path)
        const isTarget = activeFolder === entry.path
        return (
          <div key={entry.path}>
            <div
              role="treeitem"
              aria-expanded={expanded}
              tabIndex={0}
              onClick={() => void toggleFolder(entry.path)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault()
                  void toggleFolder(entry.path)
                }
              }}
              style={{ paddingLeft: indent }}
              className={cn(
                "group relative mx-1.5 flex h-7 cursor-pointer select-none items-center rounded-md pr-1.5 text-[12px] transition-colors",
                isTarget && !activeTabPath
                  ? "bg-(--bg-on) text-(--cream)"
                  : "text-(--cream-dark) hover:bg-(--bg-raised) hover:text-(--cream)"
              )}
            >
              <span className="flex w-4 shrink-0 items-center justify-center text-(--muted)">
                <AppIcon icon={expanded ? ChevronDownIcon : ChevronRightIcon} className="size-3.5" />
              </span>
              <FileIcon name={entry.name} folder expanded={expanded} className="mr-1.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate font-medium">{entry.name}</span>
              {loading && <span className="mr-1 text-[10px] text-(--muted)">…</span>}
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    onClick={(e) => e.stopPropagation()}
                    aria-label={`Actions for ${entry.name}`}
                    className="ml-1 flex size-5 shrink-0 items-center justify-center rounded-[5px] text-(--muted) opacity-0 transition-colors hover:bg-(--bg-card) hover:text-(--cream) focus:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
                  >
                    <RiMoreLine className="size-3.5" />
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    align="end"
                    sideOffset={4}
                    onClick={(e) => e.stopPropagation()}
                    className="z-50 min-w-[175px] rounded-[12px] border border-(--border-pixel) bg-(--bg) p-1 shadow-(--shadow-lg) outline-none"
                  >
                    <DropdownMenu.Item
                      onSelect={() => void handleCreateCity(entry.path)}
                      className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[12px] font-medium text-(--cream) outline-none data-[highlighted]:bg-(--bg-raised)"
                    >
                      <RiBuilding2Line className="size-3.5 text-primary" />
                      Create City from folder
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onSelect={() => void loadRoot(entry.path)}
                      className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[12px] text-(--cream-dark) outline-none data-[highlighted]:bg-(--bg-raised) data-[highlighted]:text-(--cream)"
                    >
                      <RiFolderOpenLine className="size-3.5 text-(--muted)" />
                      Open as root folder
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator className="my-1 h-px bg-(--border-pixel)" />
                    <DropdownMenu.Item
                      onSelect={() => void navigator.clipboard.writeText(entry.path)}
                      className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[12px] text-(--cream-dark) outline-none data-[highlighted]:bg-(--bg-raised) data-[highlighted]:text-(--cream)"
                    >
                      Copy path
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </div>
            {expanded && renderDirRows(entry.path, depth + 1)}
          </div>
        )
      }

      const isActive = activeTabPath === entry.path
      return (
        <div
          key={entry.path}
          role="treeitem"
          aria-selected={isActive}
          tabIndex={0}
          onClick={() => void openFile(entry.path)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault()
              void openFile(entry.path)
            }
          }}
          style={{ paddingLeft: indent }}
          title={entry.path}
          className={cn(
            "group relative mx-1.5 flex h-7 cursor-pointer select-none items-center rounded-md pr-2 text-[12px] transition-colors",
            isActive
              ? "bg-(--bg-on) text-(--cream) shadow-[inset_0_0_0_1px_var(--border-light)]"
              : "text-(--cream-dark) hover:bg-(--bg-raised) hover:text-(--cream)"
          )}
        >
          <span className="w-4 shrink-0" aria-hidden="true" />
          <FileIcon name={entry.name} className="mr-1.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{entry.name}</span>
        </div>
      )
    })
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-(--bg-deep) text-(--cream)">
      {/* Settings Dialog */}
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

      {/* Large-folder warning dialog */}
      <Dialog open={pendingWarning !== null} onOpenChange={(open) => { if (!open && !enqueueing) setPendingWarning(null) }}>
        <DialogContent className="max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[15px]">
              <RiAlertLine className="size-4.5 text-(--sev-med)" />
              Large folder warning
            </DialogTitle>
            <DialogDescription className="pt-1 text-[13px] leading-relaxed">
              {pendingWarning?.reason ??
                "This folder is large and may take extra time and memory to build as a 3D City."}
            </DialogDescription>
          </DialogHeader>
          {pendingWarning && (
            <div className="rounded-lg border border-(--border-pixel) bg-(--bg-card) px-3 py-2.5 text-[12px]">
              <div className="truncate font-mono text-(--cream)" title={pendingWarning.path}>
                {pendingWarning.path}
              </div>
              <div className="mt-1 flex items-center gap-3 text-(--muted)">
                <span>
                  {pendingWarning.fileCount.toLocaleString()}
                  {pendingWarning.capped ? "+" : ""} files
                </span>
                <span>·</span>
                <span>{formatSize(pendingWarning.totalBytes)}</span>
              </div>
            </div>
          )}
          <DialogFooter className="gap-2 pt-2">
            <BuiButton variant="secondary" size="small" disabled={enqueueing} onClick={() => setPendingWarning(null)}>
              Cancel
            </BuiButton>
            <BuiButton
              variant="primary"
              size="small"
              disabled={enqueueing}
              onClick={() => pendingWarning && void startCityAnalysis(pendingWarning.path)}
            >
              {enqueueing ? "Creating…" : "Create City anyway"}
            </BuiButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Unified macOS titlebar matching ProjectShell */}
      <header
        data-tauri-drag-region
        className="flex h-11 shrink-0 items-center gap-1.5 bg-(--bg-deep) pr-2.5"
        style={{ paddingLeft: reserveLights ? 80 : 12 }}
      >
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            className={shellIconButton}
            title={sidebarOpen ? "Hide sidebar (⌘B)" : "Show sidebar (⌘B)"}
            aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
            aria-pressed={sidebarOpen}
            onClick={() => setSidebarOpen((v) => !v)}
          >
            <AppIcon icon={PanelLeftIcon} />
          </button>
          <FrameNav />
          <button
            type="button"
            className={cn(shellIconButton, "aria-pressed:bg-(--bg-raised) aria-pressed:text-(--cream)")}
            title={searchOpen ? "Close search (Esc)" : "Search files (/)"}
            aria-label={searchOpen ? "Close search" : "Search files"}
            aria-pressed={searchOpen}
            onClick={() => (searchOpen ? closeSearch() : openSearch())}
          >
            <AppIcon icon={SearchIcon} />
          </button>
        </div>

        <span className="mx-1 h-4 w-px shrink-0 bg-(--border-pixel)" aria-hidden="true" />

        {/* Folder root switcher */}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              title={rootPath || "Switch folder"}
              className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[12.5px] font-medium text-(--cream) transition-colors hover:bg-(--bg-raised) data-[state=open]:bg-(--bg-raised)"
            >
              <ProjectIcon name={rootLabel} repoUrl={rootPath || undefined} className="size-[18px]" />
              <span className="max-w-[150px] truncate">{rootLabel}</span>
              <AppIcon icon={ChevronDownIcon} className="size-3 text-(--muted)" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="start"
              sideOffset={6}
              className="z-50 min-w-[210px] rounded-[12px] border border-(--border-pixel) bg-(--bg) p-1 shadow-(--shadow-lg) outline-none"
            >
              {parentPath && (
                <>
                  <DropdownMenu.Item
                    onSelect={() => void loadRoot(parentPath)}
                    className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[12.5px] text-(--cream-dark) outline-none data-[highlighted]:bg-(--bg-raised) data-[highlighted]:text-(--cream)"
                  >
                    <RiArrowUpLine className="size-3.5 text-(--muted)" />
                    <span>Up to {baseName(parentPath)}</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator className="my-1 h-px bg-(--border-pixel)" />
                </>
              )}
              {shortcuts.map((s) => (
                <DropdownMenu.Item
                  key={s.path}
                  onSelect={() => void loadRoot(s.path)}
                  className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[12.5px] text-(--cream-dark) outline-none data-[highlighted]:bg-(--bg-raised) data-[highlighted]:text-(--cream)"
                >
                  <RiFolderOpenLine className="size-3.5 text-(--muted)" />
                  <span className="flex-1 truncate">{s.label}</span>
                  {rootPath === s.path && <RiCheckLine className="size-3.5 text-primary" />}
                </DropdownMenu.Item>
              ))}
              <DropdownMenu.Separator className="my-1 h-px bg-(--border-pixel)" />
              <DropdownMenu.Item
                onSelect={() => setShowHidden((v) => !v)}
                className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[12.5px] text-(--cream-dark) outline-none data-[highlighted]:bg-(--bg-raised) data-[highlighted]:text-(--cream)"
              >
                {showHidden ? <RiEyeOffLine className="size-3.5 text-(--muted)" /> : <RiEyeLine className="size-3.5 text-(--muted)" />}
                <span>{showHidden ? "Hide dotfiles" : "Show dotfiles"}</span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        {/* Open file tabs in the titlebar */}
        <div
          data-tauri-drag-region
          role="tablist"
          aria-label="Open files"
          className="flex h-10 min-w-0 flex-1 items-center gap-1 overflow-x-auto px-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {tabs.map((tab) => {
            const on = activeTabPath === tab.path
            return (
              <div
                key={tab.path}
                role="presentation"
                title={tab.path}
                onClick={() => setActiveTabPath(tab.path)}
                onAuxClick={(e) => e.button === 1 && closeTab(tab.path)}
                className={cn(
                  "group flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] pl-2 pr-1 text-[12.5px] transition-colors",
                  on ? "bg-(--bg-raised) font-medium text-(--cream)" : "text-(--muted) hover:bg-(--bg-card) hover:text-(--cream)"
                )}
              >
                <FileIcon name={tab.name} className="!size-3.5 shrink-0" />
                <span className="max-w-[160px] truncate">{tab.name}</span>
                <button
                  type="button"
                  aria-label={`Close ${tab.name}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    closeTab(tab.path)
                  }}
                  className="ml-0.5 flex size-4 items-center justify-center rounded text-(--muted) opacity-0 transition-opacity hover:bg-(--bg-card) hover:text-(--cream) group-hover:opacity-100"
                >
                  <AppIcon icon={XIcon} className="size-3" />
                </button>
              </div>
            )
          })}
        </div>

        {/* Right pill dock: Create City CTA + Theme toggle */}
        <div className="flex shrink-0 items-center gap-1 rounded-full border border-(--border-pixel) bg-(--bg) px-1.5 py-0.5">
          <BuiButton
            variant="primary"
            size="xs"
            disabled={!cityTargetFolder || checkingPath !== null || enqueueing}
            onClick={() => void handleCreateCity(cityTargetFolder)}
            title={`Create a 3D City from ${cityTargetFolder}`}
            className="rounded-full px-2.5"
          >
            <LogoMark className="size-3 rounded-[3px]" />
            {checkingPath ? "Checking…" : "Create City"}
          </BuiButton>
          <ThemeToggle className="rounded-full" />
        </div>
      </header>

      {/* Main sculpted bento workspace: Left tree capsule + Center universal viewer stage */}
      <div className="flex min-h-0 flex-1 px-2 pb-2">
        {sidebarOpen && (
          <>
            <div style={{ width: sidebarWidth }} className="flex shrink-0 flex-col gap-2 overflow-hidden">
              <aside className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg)">
                {searchOpen && (
                  <div className="shrink-0 border-b border-(--border-pixel) p-2">
                    <div className="group relative">
                      <AppIcon icon={SearchIcon} className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-(--muted) group-focus-within:text-(--cream)" />
                      <input
                        ref={searchInputRef}
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.stopPropagation()
                            closeSearch()
                          }
                        }}
                        placeholder="Search files…"
                        aria-label="Search files"
                        className="h-8 w-full rounded-lg border border-(--border-light) bg-(--bg-card) pl-8 pr-7 text-[12px] text-(--cream) outline-none placeholder:text-(--muted) focus:border-primary [&::-webkit-search-cancel-button]:hidden"
                      />
                      <button
                        type="button"
                        onClick={closeSearch}
                        aria-label="Close search"
                        className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)"
                      >
                        <AppIcon icon={XIcon} className="size-3" />
                      </button>
                    </div>
                  </div>
                )}

                <div role="tree" aria-label="Local files" className="min-h-0 flex-1 overflow-y-auto py-1.5 scroll-thin">
                  {rootLoading && (
                    <p className="px-3.5 py-6 text-[12px] text-(--muted)">Loading folder…</p>
                  )}
                  {rootError && (
                    <p className="px-3.5 py-6 text-[12px] text-(--sev-high)">{rootError}</p>
                  )}
                  {!rootLoading && !rootError && rootPath && (
                    <div>
                      <div
                        role="treeitem"
                        aria-expanded={expandedDirs.has(rootPath)}
                        tabIndex={0}
                        onClick={() => void toggleFolder(rootPath)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault()
                            void toggleFolder(rootPath)
                          }
                        }}
                        style={{ paddingLeft: 8 }}
                        title={rootPath}
                        className={cn(
                          "group relative mx-1.5 flex h-7 cursor-pointer select-none items-center rounded-md pr-1.5 text-[12px] transition-colors",
                          activeFolder === rootPath && !activeTabPath
                            ? "bg-(--bg-on) text-(--cream)"
                            : "text-(--cream) hover:bg-(--bg-raised)"
                        )}
                      >
                        <span className="flex w-4 shrink-0 items-center justify-center text-(--muted)">
                          <AppIcon icon={expandedDirs.has(rootPath) ? ChevronDownIcon : ChevronRightIcon} className="size-3.5" />
                        </span>
                        <FileIcon name={rootLabel} folder expanded={expandedDirs.has(rootPath)} className="mr-1.5 shrink-0" />
                        <span className="min-w-0 flex-1 truncate font-semibold">{rootLabel}</span>
                        <DropdownMenu.Root>
                          <DropdownMenu.Trigger asChild>
                            <button
                              type="button"
                              onClick={(e) => e.stopPropagation()}
                              aria-label={`Actions for ${rootLabel}`}
                              className="ml-1 flex size-5 shrink-0 items-center justify-center rounded-[5px] text-(--muted) opacity-0 transition-colors hover:bg-(--bg-card) hover:text-(--cream) focus:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
                            >
                              <RiMoreLine className="size-3.5" />
                            </button>
                          </DropdownMenu.Trigger>
                          <DropdownMenu.Portal>
                            <DropdownMenu.Content
                              align="end"
                              sideOffset={4}
                              onClick={(e) => e.stopPropagation()}
                              className="z-50 min-w-[175px] rounded-[12px] border border-(--border-pixel) bg-(--bg) p-1 shadow-(--shadow-lg) outline-none"
                            >
                              <DropdownMenu.Item
                                onSelect={() => void handleCreateCity(rootPath)}
                                className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[12px] font-medium text-(--cream) outline-none data-[highlighted]:bg-(--bg-raised)"
                              >
                                <RiBuilding2Line className="size-3.5 text-primary" />
                                Create City from folder
                              </DropdownMenu.Item>
                              <DropdownMenu.Separator className="my-1 h-px bg-(--border-pixel)" />
                              <DropdownMenu.Item
                                onSelect={() => void navigator.clipboard.writeText(rootPath)}
                                className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[12px] text-(--cream-dark) outline-none data-[highlighted]:bg-(--bg-raised) data-[highlighted]:text-(--cream)"
                              >
                                Copy path
                              </DropdownMenu.Item>
                            </DropdownMenu.Content>
                          </DropdownMenu.Portal>
                        </DropdownMenu.Root>
                      </div>
                      {expandedDirs.has(rootPath) && renderDirRows(rootPath, 1)}
                    </div>
                  )}
                </div>
              </aside>

              {/* Separate bottom Settings capsule */}
              <div className="shrink-0 rounded-[18px] border border-(--border-pixel) bg-(--bg) p-1.5">
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  className="flex h-8 w-full items-center gap-2 rounded-[12px] px-2.5 text-[12px] font-medium text-(--cream-dark) transition-colors hover:bg-(--bg-raised) hover:text-(--cream)"
                >
                  <AppIcon icon={SettingsIcon} className="size-3.5 text-(--muted)" />
                  Settings
                </button>
              </div>
            </div>

            <div
              role="separator"
              aria-orientation="vertical"
              onPointerDown={startResize}
              className="group relative flex w-2 shrink-0 cursor-col-resize items-center justify-center"
            >
              <span className="h-8 w-[3px] rounded-full bg-transparent transition-colors group-hover:bg-(--border-light)" />
            </div>
          </>
        )}

        {/* Center universal file viewer stage */}
        <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg)">
          {actionError && (
            <div className="mx-4 mt-3 flex items-center gap-2 rounded-lg border border-(--sev-high)/30 bg-(--sev-high)/10 px-3 py-2 text-[12px] text-(--sev-high)">
              <RiAlertLine className="size-4 shrink-0" />
              <span className="flex-1">{actionError}</span>
              <button type="button" onClick={() => setActionError(null)} className="text-(--sev-high)/80 hover:text-(--sev-high)">
                <AppIcon icon={XIcon} className="size-3.5" />
              </button>
            </div>
          )}

          {activeTab ? (
            <>
              {/* File viewer breadcrumb + mode bar */}
              <div className="flex h-10 shrink-0 items-center gap-2 border-b border-(--border-pixel) px-3.5">
                <div className="min-w-0 flex-1 overflow-hidden" title={activeTab.path}>
                  <Breadcrumb aria-label="File path">
                    <BreadcrumbItem>{rootLabel}</BreadcrumbItem>
                    {activeBreadcrumbs.slice(0, -1).map((seg, i) => (
                      <BreadcrumbItem key={`${seg}-${i}`}>{seg}</BreadcrumbItem>
                    ))}
                    <BreadcrumbItem current>
                      <FileIcon name={activeTab.name} className="!size-3.5 shrink-0" />
                      <span className="truncate">{activeTab.name}</span>
                    </BreadcrumbItem>
                  </Breadcrumb>
                </div>

                {!activeTab.loading && !activeTab.error && !activeIsMedia && !activeIsStructured && !activeIsBinary && activeTab.content.trim().length > 0 && (
                  <SpeakButton text={activeTab.content} fileKey={activeTab.path} />
                )}

                {activeHasPreview && (
                  <SegmentedControl
                    aria-label="File view mode"
                    variant="solid"
                    selectedKeys={new Set([activePreview ? "preview" : "source"])}
                    onSelectionChange={(keys) => {
                      const first = [...keys][0]
                      if (first === "preview" || first === "source") {
                        setPreviewByPath((prev) => ({ ...prev, [activeTab.path]: first === "preview" }))
                      }
                    }}
                  >
                    <SegmentedControlItem id="preview" className="h-6 px-2.5 text-[12px]">
                      {activeKind === "table" ? "Table" : activeKind === "json" || activeKind === "jsonl" ? "Viewer" : "Preview"}
                    </SegmentedControlItem>
                    <SegmentedControlItem id="source" className="h-6 px-2.5 text-[12px]">
                      {activeKind === "table" || activeKind === "json" || activeKind === "jsonl" ? "Text" : "Source"}
                    </SegmentedControlItem>
                  </SegmentedControl>
                )}
              </div>

              {/* Universal viewer body */}
              <div
                className={cn(
                  "relative min-h-0 flex-1 scroll-thin",
                  activePreview && (activeKind === "markdown" || activeKind === "mdx") ? "overflow-auto" : "overflow-hidden"
                )}
              >
                {activeTab.loading && (
                  <p className="p-6 text-[13px] text-(--muted)">Loading {activeTab.name}…</p>
                )}
                {activeTab.error && (
                  <div className="m-6 flex max-w-lg items-start gap-2 rounded-[10px] bg-[color-mix(in_srgb,var(--sev-high)_12%,transparent)] px-4 py-3 text-[13px] text-(--sev-high)">
                    <AppIcon icon={TriangleAlertIcon} className="mt-0.5 size-4 shrink-0" />
                    {activeTab.error}
                  </div>
                )}
                {!activeTab.loading && !activeTab.error && (
                  activeKind === "sqlite" ? (
                    <SqliteViewer path={activeTab.stat?.absolutePath ?? activeTab.path} />
                  ) : activeKind === "archive" ? (
                    <ArchiveViewer path={activeTab.stat?.absolutePath ?? activeTab.path} />
                  ) : activeIsMedia && activeTab.stat ? (
                    <MediaViewer
                      kind={activeKind}
                      name={activeTab.name}
                      absolutePath={activeTab.stat.absolutePath}
                      size={activeTab.stat.size}
                      mime={activeTab.stat.mime}
                    />
                  ) : activeIsBinary && activeTab.stat ? (
                    <MediaViewer
                      kind="binary"
                      name={activeTab.name}
                      absolutePath={activeTab.stat.absolutePath}
                      size={activeTab.stat.size}
                      mime={activeTab.stat.mime}
                    />
                  ) : activePreview && activeKind === "table" ? (
                    <TableViewer source={activeTab.content} fileName={activeTab.name} />
                  ) : activePreview && (activeKind === "markdown" || activeKind === "mdx") ? (
                    <MarkdownPreview source={activeTab.content} mdx={activeKind === "mdx"} />
                  ) : activePreview && activeKind === "mermaid" ? (
                    <MermaidDiagram code={activeTab.content} variant="standalone" />
                  ) : activePreview && activeKind === "jsonl" ? (
                    <div className="h-full min-h-0 flex-1 overflow-hidden">
                      <JsonlViewer source={activeTab.content} />
                    </div>
                  ) : activePreview && activeKind === "json" ? (
                    <JsonViewer source={activeTab.content} editable={false} />
                  ) : activePreview && (activeKind === "webpage" || activeKind === "svg") ? (
                    <WebpageViewer source={activeTab.content} isSvg={activeKind === "svg"} />
                  ) : (
                    <CodeMirror
                      value={activeTab.content}
                      height="100%"
                      className="h-full"
                      theme="none"
                      editable={false}
                      readOnly
                      extensions={cmExtensions}
                      basicSetup={{ foldGutter: true, highlightActiveLine: true, autocompletion: false }}
                    />
                  )
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <div className="flex size-12 items-center justify-center rounded-2xl border border-(--border-pixel) bg-(--bg-card) text-(--cream)">
                <RiFolderOpenLine className="size-6" />
              </div>
              <h2 className="mt-4 text-[16px] font-semibold tracking-[-0.015em] text-(--cream)">
                {cityTargetName}
              </h2>
              <p className="mt-1 max-w-[360px] text-[12.5px] leading-relaxed text-(--muted)">
                Pick any file in the sidebar to view code, Markdown, CSV/TSV tables, SQLite databases, archives, JSON, or media — or turn this folder into a 3D City whenever you want.
              </p>

              {shortcuts.length > 0 && (
                <div className="mt-5 flex flex-wrap justify-center gap-1.5">
                  {shortcuts.map((s) => (
                    <button
                      key={s.path}
                      type="button"
                      onClick={() => void loadRoot(s.path)}
                      className={cn(
                        "h-7 rounded-lg border px-2.5 text-[12px] font-medium transition-colors",
                        rootPath === s.path
                          ? "border-primary/50 bg-primary/10 text-(--cream)"
                          : "border-(--border-pixel) bg-(--bg-card) text-(--cream-dark) hover:border-(--border-light) hover:text-(--cream)"
                      )}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              )}

              {cityTargetFolder && (
                <div className="mt-5">
                  <BuiButton
                    variant="primary"
                    size="small"
                    disabled={checkingPath !== null || enqueueing}
                    onClick={() => void handleCreateCity(cityTargetFolder)}
                  >
                    <LogoMark className="size-3.5 rounded-[3px]" />
                    {checkingPath ? "Checking folder size…" : `Create City from "${cityTargetName}"`}
                  </BuiButton>
                </div>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  )
}

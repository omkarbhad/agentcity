"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { useQueryClient } from "@tanstack/react-query"
import CodeMirror, { EditorView, type Extension } from "@uiw/react-codemirror"
import { languages } from "@codemirror/language-data"
import { LanguageDescription } from "@codemirror/language"
import { DropdownMenu } from "radix-ui"
import {
  ArrowUpIcon,
  Building2Icon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  FolderOpenIcon,
  PanelLeftIcon,
  SearchIcon,
  SettingsIcon,
  Trash2Icon,
  TriangleAlertIcon,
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
import { getFileKind, hasPreviewMode, isMediaKind, isStructuredBinaryKind, languageFilenameFor } from "@/components/city/editor-utils"
import { ArchiveViewer } from "@/components/city/archive-viewer"
import { DiffViewer } from "@/components/city/diff-viewer"
import { DocViewer } from "@/components/city/doc-viewer"
import { EpubViewer } from "@/components/city/epub-viewer"
import { FontViewer } from "@/components/city/font-viewer"
import { HarViewer } from "@/components/city/har-viewer"
import { HexViewer } from "@/components/city/hex-viewer"
import { LogViewer } from "@/components/city/log-viewer"
import { Model3DViewer } from "@/components/city/model-3d-viewer"
import { TensorViewer } from "@/components/city/tensor-viewer"
import { JsonViewer } from "@/components/city/json-viewer"
import { JsonlViewer } from "@/components/city/jsonl-viewer"
import { TranslatableMarkdown } from "@/components/city/translatable-markdown"
import { MediaViewer } from "@/components/city/media-viewer"
import { MermaidDiagram } from "@/components/city/mermaid-diagram"
import { NotebookViewer } from "@/components/city/notebook-viewer"
import { PdfViewer } from "@/components/city/pdf-viewer"
import { SpeakButton } from "@/components/city/speak-button"
import { SqliteViewer } from "@/components/city/sqlite-viewer"
import { TableViewer } from "@/components/city/table-viewer"
import { ViewerBarProvider } from "@/components/city/viewer-bar"
import { WebpageViewer } from "@/components/city/webpage-viewer"
import { SearchModal } from "@/components/city/search-modal"
import { SettingsPanel, type SettingsTab } from "@/components/city/settings-panel"
import { ProjectIcon } from "@/components/project-icon"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { Input } from "@/components/base/input/input"
import { BrowseFileTree } from "@/components/city/browse-file-tree"
import { BrowsePlacesSidebar } from "@/components/city/browse-places-sidebar"
import { ChromeTabs } from "@/components/city/chrome-tabs"
import { FolderExplorer } from "@/components/city/folder-explorer"
import { PathBar } from "@/components/city/path-bar"
import { useHorizontalWheel } from "@/lib/use-horizontal-wheel"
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
  moveLocalPaths,
  renameLocalPath,
  trashLocalPaths,
  writeLocalFile,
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
  savedContent: string
  saving?: boolean
  stat: FileStat | null
}

function baseName(p: string) {
  return p.split("/").filter(Boolean).pop() ?? p
}

function formatSize(bytes: number): string {
  if (bytes <= 0) return "-"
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
    const desc = LanguageDescription.matchFilename(languages, languageFilenameFor(path))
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
  const [sidebarMode, setSidebarMode] = useState<"places" | "tree">("places")
  const [sidebarWidth, setSidebarWidth] = useState(232)
  const [pinnedFolders, setPinnedFolders] = useState<string[]>([])
  const [recentFolders, setRecentFolders] = useState<string[]>([])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("appearance")
  useEffect(() => {
    const onOpenSettings = (event: Event) => {
      const tab = (event as CustomEvent<SettingsTab | undefined>).detail
      setSettingsTab(tab === "appearance" || tab === "explorer" || tab === "ai" ? tab : "appearance")
      setSettingsOpen(true)
    }
    window.addEventListener("codecity:open-settings", onOpenSettings)
    return () => window.removeEventListener("codecity:open-settings", onOpenSettings)
  }, [])
  const [searchOpen, setSearchOpen] = useState(false)
  const [showHidden, setShowHidden] = useState(false)
  const [viewerBarTarget, setViewerBarTarget] = useState<HTMLDivElement | null>(null)
  useHorizontalWheel(viewerBarTarget)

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
  const [pinnedPaths, setPinnedPaths] = useState<string[]>([])
  const [previewByPath, setPreviewByPath] = useState<Record<string, boolean>>({})

  useEffect(() => {
    try {
      const raw = localStorage.getItem("codecity:browse-pinned-tabs")
      if (raw) {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) setPinnedPaths(parsed.filter((p): p is string => typeof p === "string"))
      }
      const rawPins = localStorage.getItem("codecity:browse-pinned-folders")
      if (rawPins) {
        const parsed = JSON.parse(rawPins)
        if (Array.isArray(parsed)) setPinnedFolders(parsed.filter((p): p is string => typeof p === "string"))
      }
      const rawRecents = localStorage.getItem("codecity:browse-recent-folders")
      if (rawRecents) {
        const parsed = JSON.parse(rawRecents)
        if (Array.isArray(parsed)) setRecentFolders(parsed.filter((p): p is string => typeof p === "string"))
      }
    } catch {
      // ignore storage errors
    }
  }, [])

  const recordRecentFolder = useCallback((dirPath: string) => {
    if (!dirPath) return
    setRecentFolders((prev) => {
      const next = [dirPath, ...prev.filter((p) => p !== dirPath)].slice(0, 8)
      try {
        localStorage.setItem("codecity:browse-recent-folders", JSON.stringify(next))
      } catch {
        // ignore
      }
      return next
    })
  }, [])

  const togglePinFolder = useCallback((dirPath: string) => {
    setPinnedFolders((prev) => {
      const next = prev.includes(dirPath) ? prev.filter((p) => p !== dirPath) : [...prev, dirPath]
      try {
        localStorage.setItem("codecity:browse-pinned-folders", JSON.stringify(next))
      } catch {
        // ignore
      }
      return next
    })
  }, [])

  // Create City + large-folder warning state
  const [checkingPath, setCheckingPath] = useState<string | null>(null)
  const [pendingWarning, setPendingWarning] = useState<FolderEstimate | null>(null)
  const [enqueueing, setEnqueueing] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  // Move to Trash confirmation state
  const [pendingTrash, setPendingTrash] = useState<string[] | null>(null)
  const [trashing, setTrashing] = useState(false)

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
    setSidebarOpen(true)
    setSidebarMode("tree")
    setActiveTabPath(filePath)
    const name = baseName(filePath)
    const kind = getFileKind(name)
    setPreviewByPath((prev) => (filePath in prev ? prev : { ...prev, [filePath]: hasPreviewMode(kind) }))

    let alreadyLoaded = false
    setTabs((prev) => {
      const existing = prev.find((t) => t.path === filePath)
      if (existing && !existing.error) {
        alreadyLoaded = true
        return [existing, ...prev.filter((t) => t.path !== filePath)]
      }
      const nextTab: OpenFileTab = {
        path: filePath,
        name,
        loading: true,
        error: null,
        content: "",
        savedContent: "",
        stat: null,
      }
      return [nextTab, ...prev.filter((t) => t.path !== filePath)]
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
            ? { ...t, loading: false, error: null, content, savedContent: content, stat }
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

  const switchFile = useCallback(
    async (filePath: string) => {
      setSidebarOpen(true)
      setSidebarMode("tree")
      const prevActive = activeTabPath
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
          savedContent: "",
          stat: null,
        }
        const prevTab = prevActive ? prev.find((t) => t.path === prevActive) : null
        const prevDirty = Boolean(prevTab && !prevTab.loading && !prevTab.error && prevTab.content !== prevTab.savedContent)
        const canReplace = Boolean(prevActive && !pinnedPaths.includes(prevActive) && !prevDirty)
        if (canReplace) {
          const idx = prev.findIndex((t) => t.path === prevActive)
          if (idx >= 0) {
            const copy = prev.filter((t) => t.path !== filePath)
            const targetIdx = copy.findIndex((t) => t.path === prevActive)
            if (targetIdx >= 0) {
              copy[targetIdx] = nextTab
              return copy
            }
          }
        }
        return [nextTab, ...prev.filter((t) => t.path !== filePath)]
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
              ? { ...t, loading: false, error: null, content, savedContent: content, stat }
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
    },
    [activeTabPath, pinnedPaths],
  )

  const editTabContent = useCallback((filePath: string, nextContent: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.path === filePath ? { ...t, content: nextContent } : t))
    )
  }, [])

  const saveTab = useCallback(async (filePath: string) => {
    const target = tabs.find((t) => t.path === filePath)
    if (!target || target.loading || target.error || target.saving) return
    if (target.content === target.savedContent) return
    const diskPath = target.stat?.absolutePath ?? target.path
    setTabs((prev) => prev.map((t) => (t.path === filePath ? { ...t, saving: true } : t)))
    setActionError(null)
    try {
      await writeLocalFile(diskPath, target.content)
      setTabs((prev) =>
        prev.map((t) =>
          t.path === filePath ? { ...t, savedContent: target.content, saving: false } : t
        )
      )
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not save file")
      setTabs((prev) => prev.map((t) => (t.path === filePath ? { ...t, saving: false } : t)))
    }
  }, [tabs])

  const activateTab = useCallback((path: string) => {
    setActiveTabPath(path)
  }, [])

  const togglePinTab = useCallback((path: string) => {
    setPinnedPaths((prev) => {
      const next = prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]
      try {
        localStorage.setItem("codecity:browse-pinned-tabs", JSON.stringify(next))
      } catch {
        // ignore storage errors
      }
      return next
    })
  }, [])

  const closeAllTabs = useCallback(() => {
    setTabs((prev) => {
      const pinned = new Set(pinnedPaths)
      const kept = prev.filter((t) => pinned.has(t.path))
      // If only pinned tabs remain, close them all; otherwise keep pinned tabs open.
      const next = kept.length === prev.length ? [] : kept
      setActiveTabPath((curr) => (curr && next.some((t) => t.path === curr) ? curr : next[0]?.path ?? null))
      return next
    })
  }, [pinnedPaths])

  const closeOtherTabs = useCallback(
    (path: string) => {
      const pinned = new Set(pinnedPaths)
      setTabs((prev) => prev.filter((t) => t.path === path || pinned.has(t.path)))
      setActiveTabPath(path)
    },
    [pinnedPaths],
  )

  /** Opens every folder from the root down to `dirPath` in the sidebar and scrolls to it. */
  const revealFolder = useCallback(
    async (dirPath: string) => {
      const root = rootPath.replace(/\/$/, "")
      const target = dirPath.replace(/\/$/, "") || "/"
      if (!root || !(target === root || target.startsWith(`${root}/`))) {
        await loadRoot(target)
        return
      }
      const chain = [root]
      let cur = root
      for (const seg of target.slice(root.length).split("/").filter(Boolean)) {
        cur = `${cur}/${seg}`
        chain.push(cur)
      }
      const loaded: Record<string, BrowseEntry[]> = {}
      for (const dir of chain) {
        if (childrenByDir[dir]) continue
        const res = await browseLocalDir(dir).catch(() => null)
        if (res) loaded[dir] = res.entries
      }
      setChildrenByDir((prev) => ({ ...prev, ...loaded }))
      setExpandedDirs((prev) => {
        const next = new Set(prev)
        for (const dir of chain) next.add(dir)
        return next
      })
      setActiveFolder(target)
      window.setTimeout(() => {
        document
          .querySelector<HTMLElement>(`[data-dir-path="${CSS.escape(target)}"]`)
          ?.scrollIntoView({ block: "center", behavior: "smooth" })
      }, 80)
    },
    [rootPath, childrenByDir, loadRoot]
  )

  /** Path typed into the path bar: a folder is revealed (or opened as the root), a file is opened. */
  const goToTypedPath = useCallback(
    async (typed: string): Promise<string | null> => {
      let value = typed.trim()
      if (value.startsWith("~") && homePath) value = homePath + value.slice(1)
      if (!value.startsWith("/") && rootPath) value = `${rootPath.replace(/\/$/, "")}/${value}`
      value = value.replace(/\/+$/, "") || "/"
      const asDir = await browseLocalDir(value).catch(() => null)
      if (asDir) {
        await revealFolder(asDir.path)
        return null
      }
      const name = baseName(value)
      if (!name.includes(".")) return "That folder doesn't exist"
      const parent = value.slice(0, value.lastIndexOf("/")) || "/"
      const parentListing = await browseLocalDir(parent).catch(() => null)
      if (!parentListing) return "That path doesn't exist"
      if (!parentListing.entries.some((e) => e.path === value || e.name === name)) return "That file doesn't exist"
      void openFile(value)
      void revealFolder(parentListing.path)
      return null
    },
    [homePath, rootPath, revealFolder, openFile]
  )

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
        const respectGitignore =
          typeof window === "undefined"
            ? true
            : window.localStorage.getItem("codecity:respect-gitignore") !== "0"
        const res = await enqueueAnalysis(folderPath, { respectGitignore })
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

  useEffect(() => {
    if (activeFolder) recordRecentFolder(activeFolder)
  }, [activeFolder, recordRecentFolder])

  // Switch sidebar to Places automatically when returning to FolderExplorer (no open tab)
  useEffect(() => {
    setSidebarMode(activeTabPath ? "tree" : "places")
  }, [activeTabPath])

  const openSearch = useCallback(() => {
    setSearchOpen(true)
  }, [])

  const closeSearch = useCallback(() => {
    setSearchOpen(false)
  }, [])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        const key = e.key.toLowerCase()
        if (key === "s" && activeTabPath) {
          e.preventDefault()
          void saveTab(activeTabPath)
          return
        }
        if (key === "b") { e.preventDefault(); setSidebarOpen((v) => !v); return }
        if (key === "p") { e.preventDefault(); openSearch(); return }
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
  }, [openSearch, activeTabPath, saveTab])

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
  const recentSearchPaths = useMemo(() => {
    if (!rootPath) return []
    const prefix = rootPath.endsWith("/") ? rootPath : `${rootPath}/`
    return tabs
      .map((t) => (t.path.startsWith(prefix) ? t.path.slice(prefix.length) : t.path))
  }, [tabs, rootPath])

  const handleSearchSelect = useCallback(
    (relPath: string) => {
      const fullPath = rootPath
        ? `${rootPath.replace(/\/$/, "")}/${relPath}`
        : relPath
      void openFile(fullPath)
    },
    [rootPath, openFile],
  )

  const [pendingRename, setPendingRename] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState("")
  const [renaming, setRenaming] = useState(false)
  const [renameError, setRenameError] = useState<string | null>(null)

  const requestRename = useCallback((targetPath: string) => {
    setPendingRename(targetPath)
    setRenameValue(baseName(targetPath))
    setRenameError(null)
  }, [])

  /** After a rename or move: point open tabs, pins, recents and cached listings at the new paths. */
  const applyPathMoves = useCallback(
    async (pairs: Array<[string, string]>) => {
      const moves = pairs.map(([from, to]) => [from.replace(/\/+$/, ""), to.replace(/\/+$/, "")] as const)
      const remapPath = (p: string) => {
        for (const [from, to] of moves) {
          if (p === from) return to
          if (p.startsWith(`${from}/`)) return `${to}${p.slice(from.length)}`
        }
        return p
      }

      // Re-register any open file tabs at their new paths
      setTabs((prev) =>
        prev.map((t) => {
          const nextP = remapPath(t.path)
          if (nextP === t.path) return t
          void openLocalFileInViewer(nextP).catch(() => {})
          return {
            ...t,
            path: nextP,
            name: baseName(nextP),
            stat: t.stat ? { ...t.stat, absolutePath: remapPath(t.stat.absolutePath) } : t.stat,
          }
        })
      )
      setActiveTabPath((curr) => (curr ? remapPath(curr) : curr))
      const remapStored = (key: string) => (prev: string[]) => {
        const next = prev.map(remapPath)
        try {
          localStorage.setItem(key, JSON.stringify(next))
        } catch {}
        return next
      }
      setPinnedPaths(remapStored("codecity:browse-pinned-tabs"))
      setPinnedFolders(remapStored("codecity:browse-pinned-folders"))
      setRecentFolders(remapStored("codecity:browse-recent-folders"))
      setPreviewByPath((prev) => {
        const next: Record<string, boolean> = {}
        for (const [k, v] of Object.entries(prev)) next[remapPath(k)] = v
        return next
      })
      setExpandedDirs((prev) => new Set([...prev].map(remapPath)))
      setActiveFolder((curr) => (curr ? remapPath(curr) : curr))

      // Refresh the folders items left and arrived in, and remap cached child folders
      const parentDir = (p: string) => {
        const slash = p.lastIndexOf("/")
        return slash > 0 ? p.slice(0, slash) : "/"
      }
      const dirs = new Set(moves.flatMap(([from, to]) => [parentDir(from), parentDir(to)]))
      const refreshed: Record<string, BrowseEntry[]> = {}
      for (const dir of dirs) {
        const res = await browseLocalDir(dir).catch(() => null)
        if (res) refreshed[dir] = res.entries
      }
      setChildrenByDir((prev) => {
        const next: Record<string, BrowseEntry[]> = {}
        for (const [dir, list] of Object.entries(prev)) {
          next[remapPath(dir)] = list.map((e) => {
            const mp = remapPath(e.path)
            return mp === e.path ? e : { ...e, path: mp, name: baseName(mp) }
          })
        }
        return { ...next, ...refreshed }
      })
    },
    [],
  )

  const handleConfirmRename = useCallback(async () => {
    if (!pendingRename || renaming) return
    const nextName = renameValue.trim()
    if (!nextName) return
    const oldPath = pendingRename
    setRenaming(true)
    setRenameError(null)
    try {
      const newPath = await renameLocalPath(oldPath, nextName)
      if (newPath.replace(/\/+$/, "") !== oldPath.replace(/\/+$/, "")) {
        await applyPathMoves([[oldPath, newPath]])
      }
      setPendingRename(null)
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : "Could not rename item")
    } finally {
      setRenaming(false)
    }
  }, [pendingRename, renameValue, renaming, applyPathMoves])

  /** Drag and drop: move items into a folder. */
  const handleMovePaths = useCallback(
    async (paths: string[], destDir: string) => {
      setActionError(null)
      try {
        const moved = await moveLocalPaths(paths, destDir)
        const pairs = moved.flatMap((to): Array<[string, string]> => {
          const from = paths.find((p) => baseName(p) === baseName(to))
          return from ? [[from, to]] : []
        })
        if (pairs.length) await applyPathMoves(pairs)
      } catch (err) {
        setActionError(err instanceof Error ? err.message.replace(/ \(-?\d+\)$/, "") : "Could not move")
      }
    },
    [applyPathMoves],
  )

  const handleConfirmTrash = useCallback(async () => {
    if (!pendingTrash || pendingTrash.length === 0 || trashing) return
    const targets = pendingTrash
    setTrashing(true)
    setActionError(null)
    try {
      const trashed = await trashLocalPaths(targets)
      const trashedSet = new Set(trashed)
      const isTrashed = (p: string) =>
        trashedSet.has(p) || trashed.some((t) => p.startsWith(`${t.replace(/\/+$/, "")}/`))

      // Close any open tabs that were trashed or lived inside a trashed folder
      setTabs((prev) => {
        const next = prev.filter((t) => !isTrashed(t.path))
        setActiveTabPath((curr) => {
          if (!curr || !isTrashed(curr)) return curr
          return next[0]?.path ?? null
        })
        return next
      })

      // Refresh affected parent directories in childrenByDir
      const parents = new Set<string>()
      for (const p of trashed) {
        const clean = p.replace(/\/+$/, "")
        const idx = clean.lastIndexOf("/")
        if (idx > 0) parents.add(clean.slice(0, idx))
      }
      const updates: Record<string, BrowseEntry[]> = {}
      for (const parent of parents) {
        const res = await browseLocalDir(parent).catch(() => null)
        if (res) updates[parent] = res.entries
      }
      setChildrenByDir((prev) => {
        const next: Record<string, BrowseEntry[]> = {}
        for (const [dir, list] of Object.entries(prev)) {
          if (isTrashed(dir)) continue
          next[dir] = updates[dir] ?? list.filter((e) => !isTrashed(e.path))
        }
        return { ...next, ...updates }
      })
      if (activeFolder && isTrashed(activeFolder)) {
        setActiveFolder(rootPath)
      }
      setPendingTrash(null)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not move to Trash")
      setPendingTrash(null)
    } finally {
      setTrashing(false)
    }
  }, [pendingTrash, trashing, activeFolder, rootPath])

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

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-(--bg-deep) text-(--cream)">
      {/* Rename dialog */}
      <Dialog
        open={pendingRename !== null}
        onOpenChange={(open) => {
          if (!open && !renaming) setPendingRename(null)
        }}
      >
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="text-[15px]">Rename</DialogTitle>
            <DialogDescription className="pt-0.5 text-[12.5px] text-(--muted)">
              Enter a new name for <span className="text-(--cream-dark)">{pendingRename ? baseName(pendingRename) :""}</span>.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void handleConfirmRename()
            }}
            className="space-y-3"
          >
            <Input
              autoFocus
              value={renameValue}
              onChange={setRenameValue}
              aria-label="New name"

              placeholder="new-name"
            />
            {renameError && (
              <p className="rounded-lg bg-[color-mix(in_srgb,var(--sev-high)_12%,transparent)] px-3 py-2 text-[12.5px] text-(--sev-high)">
                {renameError}
              </p>
            )}
            <DialogFooter className="gap-2 pt-1">
              <BuiButton type="button" variant="secondary" size="small" disabled={renaming} onClick={() => setPendingRename(null)}>
                Cancel
              </BuiButton>
              <BuiButton type="submit" variant="primary" size="small" disabled={renaming || !renameValue.trim()}>
                {renaming ? "Renaming…" : "Rename"}
              </BuiButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Move to Trash confirmation dialog */}
      <Dialog
        open={pendingTrash !== null}
        onOpenChange={(open) => {
          if (!open && !trashing) setPendingTrash(null)
        }}
      >
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[15px]">
              <AppIcon icon={Trash2Icon} className="size-4 text-(--sev-high)" />
              {pendingTrash && pendingTrash.length === 1
                ? `Move ${baseName(pendingTrash[0])} to the Trash?`
                : `Move ${pendingTrash?.length ?? 0} items to the Trash?`}
            </DialogTitle>
            <DialogDescription className="pt-1 text-[13px] leading-relaxed">
              You can restore {pendingTrash && pendingTrash.length === 1 ? "it" : "them"} from the Trash.
            </DialogDescription>
          </DialogHeader>
          {pendingTrash && pendingTrash.length > 0 && (
            <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-(--border-pixel) bg-(--bg-card) px-3 py-2 text-[11.5px] text-(--cream-dark)">
              {pendingTrash.slice(0, 8).map((p) => (
                <div key={p} className="truncate" title={p}>
                  {p}
                </div>
              ))}
              {pendingTrash.length > 8 && (
                <div className="text-(--muted)">+{pendingTrash.length - 8} more</div>
              )}
            </div>
          )}
          <DialogFooter className="gap-2 pt-2">
            <BuiButton variant="secondary" size="small" disabled={trashing} onClick={() => setPendingTrash(null)}>
              Cancel
            </BuiButton>
            <BuiButton
              variant="danger"
              size="small"
              disabled={trashing}
              onClick={() => void handleConfirmTrash()}
            >
              {trashing ? "Moving…" : "Move to Trash"}
            </BuiButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* BoardUI Settings Modal */}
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

      {/* Large-folder warning dialog */}
      <Dialog open={pendingWarning !== null} onOpenChange={(open) => { if (!open && !enqueueing) setPendingWarning(null) }}>
        <DialogContent className="max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[15px]">
              <AppIcon icon={TriangleAlertIcon} className="size-4.5 text-(--sev-med)" />
              Large folder warning
            </DialogTitle>
            <DialogDescription className="pt-1 text-[13px] leading-relaxed">
              {pendingWarning?.reason ??
                "This folder is large and may take extra time and memory to build as a 3D City."}
            </DialogDescription>
          </DialogHeader>
          {pendingWarning && (
            <div className="rounded-lg border border-(--border-pixel) bg-(--bg-card) px-3 py-2.5 text-[12px]">
              <div className="truncate text-(--cream)" title={pendingWarning.path}>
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
        className="flex h-11 shrink-0 items-center gap-1.5 bg-(--bg-deep) py-1.5 pr-2.5"
        style={{ paddingLeft: reserveLights ? 80 : 12 }}
      >
        <div className="flex shrink-0 items-center gap-0.5">
          <BuiButton
            variant="quiet"
            size="small"
            iconOnly
            leadingIcon={PanelLeftIcon}
            className={shellIconButton}
            title={sidebarOpen ? "Hide sidebar (⌘B)" : "Show sidebar (⌘B)"}
            aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
            aria-pressed={sidebarOpen}
            onClick={() => setSidebarOpen((v) => !v)}
          />
          <FrameNav />
          <BuiButton
            variant="quiet"
            size="small"
            iconOnly
            leadingIcon={SearchIcon}
            className={cn(shellIconButton, "aria-pressed:bg-(--bg-raised) aria-pressed:text-(--cream)")}
            title="Search files & code (⌘K)"
            aria-label="Search files and code"
            aria-pressed={searchOpen}
            onClick={() => (searchOpen ? closeSearch() : openSearch())}
          />
        </div>

        <span className="mx-1 h-4 w-px shrink-0 bg-(--border-pixel)" aria-hidden="true" />

        {/* Folder root switcher */}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <BuiButton
              variant="quiet"
              size="xs"
              title={rootPath || "Switch folder"}
              className="h-7 shrink-0 gap-1.5 rounded-lg px-2 py-1 text-[12.5px] font-medium text-(--cream) hover:bg-(--bg-raised) data-[state=open]:bg-(--bg-raised)"
            >
              <ProjectIcon name={rootLabel} repoUrl={rootPath || undefined} className="size-[18px]" />
              <span className="max-w-[150px] truncate">{rootLabel}</span>
              <AppIcon icon={ChevronDownIcon} className="size-3 text-(--muted)" />
            </BuiButton>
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
                    <AppIcon icon={ArrowUpIcon} className="size-3.5 text-(--muted)" />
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
                  <AppIcon icon={FolderOpenIcon} className="size-3.5 text-(--muted)" />
                  <span className="flex-1 truncate">{s.label}</span>
                  {rootPath === s.path && <AppIcon icon={CheckIcon} className="size-3.5 text-primary" />}
                </DropdownMenu.Item>
              ))}
              <DropdownMenu.Separator className="my-1 h-px bg-(--border-pixel)" />
              <DropdownMenu.Item
                onSelect={() => setShowHidden((v) => !v)}
                className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[12.5px] text-(--cream-dark) outline-none data-[highlighted]:bg-(--bg-raised) data-[highlighted]:text-(--cream)"
              >
                {showHidden ? <AppIcon icon={EyeOffIcon} className="size-3.5 text-(--muted)" /> : <AppIcon icon={EyeIcon} className="size-3.5 text-(--muted)" />}
                <span>{showHidden ? "Hide dotfiles" : "Show dotfiles"}</span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        {/* Open file tabs in the titlebar */}
        <ChromeTabs
          items={tabs.map((t) => ({
            id: t.path,
            name: t.name,
            title: t.path,
            pinned: pinnedPaths.includes(t.path),
            dirty: !t.loading && !t.error && t.content !== t.savedContent,
            loading: t.loading,
          }))}
          activeId={activeTabPath}
          onActivate={activateTab}
          onClose={closeTab}
          onCloseOthers={closeOtherTabs}
          onCloseAll={closeAllTabs}
          onTogglePin={togglePinTab}
          leading={
            tabs.length > 0 ? (
              <>
                <BuiButton
                  variant="quiet"
                  size="xs"
                  role="tab"
                  aria-selected={activeTabPath === null}
                  onClick={() => setActiveTabPath(null)}
                  className={cn(
                    "h-8 shrink-0 gap-1.5 rounded-[10px] pl-2 pr-2.5 text-[12.5px]",
                    activeTabPath === null
                      ? "bg-(--bg) font-medium text-(--cream) shadow-[0_0_0_1px_var(--border-pixel)]"
                      : "text-(--muted) hover:bg-(--bg-card) hover:text-(--cream)",
                  )}
                >
                  <AppIcon icon={FolderOpenIcon} className="size-3.5" />
                  Files
                </BuiButton>
                <span className="mx-0.5 h-4 w-px shrink-0 bg-(--border-pixel)" aria-hidden="true" />
              </>
            ) : undefined
          }
        />

        {/* Compact right pill dock: Create City CTA + Theme toggle */}
        <div className="flex h-7.5 shrink-0 items-center gap-0.5 rounded-full border border-(--border-pixel) bg-(--bg) p-0.5">
          <BuiButton
            variant="primary"
            size="xs"
            disabled={!cityTargetFolder || checkingPath !== null || enqueueing}
            onClick={() => void handleCreateCity(cityTargetFolder)}
            title={`Create a 3D City from ${cityTargetFolder}`}
            className="h-6 rounded-full px-2.5"
          >
            <AppIcon icon={Building2Icon} className="size-3.5" />
            {checkingPath ? "Checking…" : "Create City"}
          </BuiButton>
          <ThemeToggle size="xs" className="rounded-full" />
        </div>
      </header>

      {/* Main sculpted bento workspace: Left tree capsule + Center universal viewer stage */}
      <div className="flex min-h-0 flex-1 px-2 pb-2">
        {sidebarOpen && (
          <>
            <div style={{ width: sidebarWidth }} className="flex shrink-0 flex-col gap-2 overflow-hidden">
              <aside className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg)">
                <div className="flex shrink-0 items-center justify-center border-b border-(--border-pixel) p-1.5">
                  <SegmentedControl
                    aria-label="Sidebar view"
                    variant="solid"
                    selectedKeys={new Set([sidebarMode])}
                    onSelectionChange={(keys) => {
                      const first = [...keys][0]
                      if (first === "places" || first === "tree") setSidebarMode(first)
                    }}
                    className="w-full"
                  >
                    <SegmentedControlItem id="places" className="h-6 flex-1 justify-center text-[11.5px]">
                      Places
                    </SegmentedControlItem>
                    <SegmentedControlItem id="tree" className="h-6 flex-1 justify-center text-[11.5px]">
                      Files
                    </SegmentedControlItem>
                  </SegmentedControl>
                </div>

                {sidebarMode === "places" ? (
                  <BrowsePlacesSidebar
                    currentPath={cityTargetFolder}
                    shortcuts={shortcuts}
                    pinnedFolders={pinnedFolders}
                    recentFolders={recentFolders}
                    onOpenFolder={(dirPath) => {
                      setActiveTabPath(null)
                      void loadRoot(dirPath)
                    }}
                    onCreateCity={(dirPath) => void handleCreateCity(dirPath)}
                    onTogglePinFolder={togglePinFolder}
                  />
                ) : (
                  <BrowseFileTree
                    rootPath={rootPath}
                    rootLabel={rootLabel}
                    loading={rootLoading}
                    error={rootError}
                    childrenByDir={childrenByDir}
                    expandedDirs={expandedDirs}
                    loadingDirs={loadingDirs}
                    activeFolder={activeFolder}
                    activeTabPath={activeTabPath}
                    showHidden={showHidden}
                    onToggleFolder={(dirPath) => void toggleFolder(dirPath)}
                    onOpenFile={(filePath) => void openFile(filePath)}
                    onSwitchFile={(filePath) => void switchFile(filePath)}
                    onOpenRoot={(dirPath) => void loadRoot(dirPath)}
                    onCreateCity={(dirPath) => void handleCreateCity(dirPath)}
                    onRequestRename={requestRename}
                    onMovePaths={(paths, dest) => void handleMovePaths(paths, dest)}
                    onRequestTrash={(paths) => setPendingTrash(paths)}
                  />
                )}
              </aside>

              {/* Separate bottom Settings capsule */}
              <div className="shrink-0 rounded-[18px] border border-(--border-pixel) bg-(--bg) p-1.5">
                <BuiButton
                  variant="quiet"
                  size="small"
                  onClick={() => setSettingsOpen(true)}
                  className="w-full justify-start gap-2 rounded-[12px] px-2.5 text-[12px] font-medium text-(--cream-dark) hover:bg-(--bg-raised) hover:text-(--cream)"
                >
                  <AppIcon icon={SettingsIcon} className="size-3.5 text-(--muted)" />
                  Settings
                </BuiButton>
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
              <AppIcon icon={TriangleAlertIcon} className="size-4 shrink-0" />
              <span className="flex-1">{actionError}</span>
              <CloseButton
                size="xs"
                aria-label="Dismiss error"
                onClick={() => setActionError(null)}
                className="bg-transparent text-(--sev-high)/80 hover:bg-(--sev-high)/15 hover:text-(--sev-high)"
              />
            </div>
          )}

          {activeTab ? (
            <>
              {/* Single unified viewer bar */}
              <div className="@container/vbar flex h-9.5 shrink-0 items-center gap-1.5 border-b border-(--border-pixel) px-3">
                <div className="min-w-0 max-w-[34%] shrink" title={activeTab.path}>
                  <PathBar
                    rootLabel={activeTab.path.startsWith(`${rootPath}/`) ? rootLabel : undefined}
                    folders={activeBreadcrumbs.slice(0, -1)}
                    fileName={activeTab.name}
                    fullPath={activeTab.path}
                    onFolderClick={(index) => {
                      const inRoot = rootPath && activeTab.path.startsWith(`${rootPath}/`)
                      const base = inRoot ? rootPath.replace(/\/$/, "") : ""
                      const segs = activeBreadcrumbs.slice(0, -1).slice(0, index + 1)
                      const target = index < 0 ? base : `${base}/${segs.join("/")}`
                      if (target) {
                        setSidebarOpen(true)
                        setActiveTabPath(null)
                        void revealFolder(target)
                      }
                    }}
                    onFileClick={() => {
                      setSidebarOpen(true)
                      const parent = activeTab.path.slice(0, activeTab.path.lastIndexOf("/")) || "/"
                      void revealFolder(parent).then(() => {
                        window.setTimeout(() => {
                          const row = document.querySelector<HTMLElement>(
                            `[data-file-path="${CSS.escape(activeTab.path)}"]`
                          )
                          row?.scrollIntoView({ block: "center", behavior: "smooth" })
                          row?.focus({ preventScroll: true })
                        }, 90)
                      })
                    }}
                    onSubmitPath={goToTypedPath}
                  />
                </div>

                <div ref={setViewerBarTarget} className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto" />

                <CopyPathButton path={activeTab.path} />

                {!activeTab.loading && !activeTab.error && !activeIsMedia && !activeIsStructured && !activeIsBinary && (
                  activeTab.content !== activeTab.savedContent ? (
                    <BuiButton
                      variant="primary"
                      size="xs"
                      disabled={activeTab.saving}
                      onClick={() => void saveTab(activeTab.path)}
                      title="Save file (⌘S)"
                      className="h-6.5 shrink-0 px-2.5 text-[11.5px]"
                    >
                      {activeTab.saving ? "Saving…" : "Save"}
                    </BuiButton>
                  ) : (
                    <span className="hidden shrink-0 items-center gap-1 px-1 text-[11px] text-(--muted) @[760px]/vbar:inline-flex">
                      <AppIcon icon={CheckIcon} className="size-3 text-(--sev-ok)" />
                      Saved
                    </span>
                  )
                )}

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
                      {activeKind === "notebook" ? "Notebook" : activeKind === "table" ? "Table" : activeKind === "json" || activeKind === "jsonl" ? "Viewer" : "Preview"}
                    </SegmentedControlItem>
                    <SegmentedControlItem id="source" className="h-6 px-2.5 text-[12px]">
                      {activeKind === "table" || activeKind === "json" || activeKind === "jsonl" ? "Text" : "Source"}
                    </SegmentedControlItem>
                  </SegmentedControl>
                )}
              </div>

              {/* Universal viewer body */}
              <ViewerBarProvider target={viewerBarTarget}>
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
                  ) : activeKind === "document" ? (
                    <DocViewer path={activeTab.stat?.absolutePath ?? activeTab.path} displayPath={activeTab.path} />
                  ) : activeKind === "epub" ? (
                    <EpubViewer path={activeTab.stat?.absolutePath ?? activeTab.path} displayPath={activeTab.path} />
                  ) : activeKind === "tensor" ? (
                    <TensorViewer path={activeTab.stat?.absolutePath ?? activeTab.path} displayPath={activeTab.path} />
                  ) : activeKind === "model3d" ? (
                    <Model3DViewer path={activeTab.stat?.absolutePath ?? activeTab.path} fileName={activeTab.name} size={activeTab.stat?.size} />
                  ) : activeKind === "font" ? (
                    <FontViewer path={activeTab.stat?.absolutePath ?? activeTab.path} fileName={activeTab.name} size={activeTab.stat?.size} />
                  ) : activeKind === "hex" ? (
                    <HexViewer path={activeTab.stat?.absolutePath ?? activeTab.path} fileName={activeTab.name} />
                  ) : activeKind === "pdf" && activeTab.stat ? (
                    <PdfViewer
                      name={activeTab.name}
                      absolutePath={activeTab.stat.absolutePath}
                      displayPath={activeTab.path}
                      size={activeTab.stat.size}
                    />
                  ) : activeIsMedia && activeKind !== "pdf" && activeTab.stat ? (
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
                  ) : activePreview && activeKind === "notebook" ? (
                    <NotebookViewer
                      source={activeTab.content}
                      fileName={activeTab.name}
                      displayPath={activeTab.path}
                      absolutePath={activeTab.path}
                    />
                  ) : activePreview && activeKind === "table" ? (
                    <TableViewer source={activeTab.content} fileName={activeTab.name} />
                  ) : activePreview && activeKind === "diff" ? (
                    <DiffViewer source={activeTab.content} fileName={activeTab.name} />
                  ) : activePreview && activeKind === "log" ? (
                    <LogViewer source={activeTab.content} fileName={activeTab.name} />
                  ) : activePreview && activeKind === "har" ? (
                    <HarViewer source={activeTab.content} fileName={activeTab.name} />
                  ) : activePreview && (activeKind === "markdown" || activeKind === "mdx") ? (
                    <TranslatableMarkdown source={activeTab.content} mdx={activeKind === "mdx"} absolutePath={activeTab.path} />
                  ) : activePreview && activeKind === "mermaid" ? (
                    <MermaidDiagram code={activeTab.content} variant="standalone" />
                  ) : activePreview && activeKind === "jsonl" ? (
                    <div className="h-full min-h-0 flex-1 overflow-hidden">
                      <JsonlViewer source={activeTab.content} />
                    </div>
                  ) : activePreview && activeKind === "json" ? (
                    <JsonViewer
                      source={activeTab.content}
                      editable
                      onChange={(val) => editTabContent(activeTab.path, val)}
                    />
                  ) : activePreview && (activeKind === "webpage" || activeKind === "svg") ? (
                    <WebpageViewer source={activeTab.content} isSvg={activeKind === "svg"} />
                  ) : (
                    <CodeMirror
                      value={activeTab.content}
                      height="100%"
                      className="h-full"
                      theme="none"
                      editable
                      extensions={cmExtensions}
                      basicSetup={{ foldGutter: true, highlightActiveLine: true, autocompletion: false }}
                      onChange={(val) => editTabContent(activeTab.path, val)}
                    />
                  )
                )}
              </div>
              </ViewerBarProvider>
            </>
          ) : (
            <FolderExplorer
              folderPath={cityTargetFolder}
              rootPath={rootPath}
              rootLabel={rootLabel}
              homePath={homePath}
              entries={childrenByDir[cityTargetFolder] ?? []}
              loading={rootLoading || loadingDirs.has(cityTargetFolder)}
              error={rootError}
              shortcuts={shortcuts}
              showHidden={showHidden}
              onToggleHidden={() => setShowHidden((v) => !v)}
              onOpenFolder={(dirPath) => {
                setActiveTabPath(null)
                void revealFolder(dirPath)
              }}
              onOpenRoot={(dirPath) => {
                setActiveTabPath(null)
                void loadRoot(dirPath)
              }}
              onOpenFile={(filePath) => void openFile(filePath)}
              onCreateCity={(dirPath) => void handleCreateCity(dirPath)}
              onRequestRename={requestRename}
              onMovePaths={(paths, dest) => void handleMovePaths(paths, dest)}
              onRequestTrash={(paths) => setPendingTrash(paths)}
              onTogglePinFolder={togglePinFolder}
              pinnedFolders={pinnedFolders}
              onSubmitPath={goToTypedPath}
              checkingCityPath={checkingPath}
            />
          )}
        </main>
      </div>

      <SearchModal
        isOpen={searchOpen}
        onOpenChange={setSearchOpen}
        rootPath={rootPath || undefined}
        workspaceName={rootLabel}
        recentPaths={recentSearchPaths}
        onSelectFile={handleSearchSelect}
        onSelectFolder={(relPath) => {
          const fullFolder = rootPath
            ? `${rootPath.replace(/\/$/, "")}/${relPath}`
            : relPath
          setActiveTabPath(null)
          void revealFolder(fullFolder)
        }}
      />
    </div>
  )
}

function CopyPathButton({ path }: { path: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <BuiButton
      variant="quiet"
      size="xs"
      onClick={() => {
        void navigator.clipboard.writeText(path).then(() => {
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1500)
        })
      }}
      title={`Copy path (${path})`}
      aria-label="Copy file path"
      className="shrink-0 px-1.5 text-[11.5px] font-normal text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)"
    >
      <AppIcon icon={copied ? CheckIcon : CopyIcon} className={copied ? "size-3.5 text-(--sev-ok)" : "size-3.5"} />
      <span className="hidden @[680px]/vbar:inline">{copied ? "Copied" : "Copy path"}</span>
    </BuiButton>
  )
}

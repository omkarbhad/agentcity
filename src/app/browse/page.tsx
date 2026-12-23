"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { useQueryClient } from "@tanstack/react-query"
import CodeMirror, { EditorView, type Extension } from "@uiw/react-codemirror"
import { languages } from "@codemirror/language-data"
import { LanguageDescription } from "@codemirror/language"
import {
  FolderOpenIcon,
  SearchIcon,
} from "@/components/ui/icons"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@codecity/ui/components/dialog"
import { editorSyntax } from "@/components/city/editor-pane"
import { cleanErrorMessage, getFileKind, hasPreviewMode } from "@/components/city/editor-utils"
import { languageFilenameFor } from "@/components/city/file-language"
import { FileFrame } from "@/components/city/file-frame"
import { FileView } from "@/components/city/file-view"
import { isEditableText, loadFile } from "@/components/city/load-file"
import { SearchModal } from "@/components/city/search-modal"
import { ResizeHandle, SidebarFooter } from "@/components/city/shell-parts"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { BrowseFileTree } from "@/components/city/browse-file-tree"
import { BrowsePlacesSidebar } from "@/components/city/browse-places-sidebar"
import { ChromeTabs } from "@/components/city/chrome-tabs"
import { parentPath } from "@/components/city/drag-move"
import { FolderExplorer } from "@/components/city/folder-explorer"
import type { FileActions } from "@/components/city/local-files"
import type { FileClipboard } from "@/components/city/use-editor-store"
import { PathBar } from "@/components/city/path-bar"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { fullPath } from "@/components/dashboard/new-city"
import { FrameNav, SidebarToggle, WindowBar, WindowDragArea } from "@/components/window-frame"
import { isTypingTarget } from "@/lib/keyboard"
import { topPaths } from "@/lib/file-selection"
import { useSettings } from "@/lib/settings"
import { holdsUnsavedFiles } from "@/lib/unsaved-files"
import {
  readOpenedFile,
  statOpenedFile,
  type FileStat,
} from "@/lib/opened-files"
import {
  browseLocalDir,
  copyLocalPaths,
  createLocalFolder,
  enqueueAnalysis,
  estimateFolderSize,
  openLocalFileInViewer,
  moveLocalPaths,
  renameLocalPath,
  revealLocalPath,
  trashLocalPaths,
  writeLocalFile,
  type BrowseEntry,
  type BrowseShortcut,
  type FolderEstimate,
} from "@/lib/tauri"
import { useKeyLabel } from "@/lib/use-key-label"
import { cx } from "@/utils/cx"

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
  stat: FileStat | null
}

const isUnsaved = (tab: OpenFileTab) => !tab.loading && !tab.error && tab.content !== tab.savedContent

/** Unsaved files, so going to another page and back does not lose an edit. */
let unsavedTabs: OpenFileTab[] = []
holdsUnsavedFiles(() => unsavedTabs.length > 0)

const reason = (err: unknown, fallback: string) =>
  err instanceof Error && err.message ? cleanErrorMessage(err.message) : fallback

const items = (n: number) => (n === 1 ? "1 item" : `${n} items`)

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
  const keyLabel = useKeyLabel()
  const router = useRouter()
  const queryClient = useQueryClient()

  const sidebarOpen = useSettings((s) => s.sidebarOpen)
  const setSidebarOpen = useSettings((s) => s.setSidebarOpen)
  const [sidebarMode, setSidebarMode] = useState<"places" | "tree">("places")
  const [sidebarWidth, setSidebarWidth] = useState(232)
  const [pinnedFolders, setPinnedFolders] = useState<string[]>([])
  const [recentFolders, setRecentFolders] = useState<string[]>([])
  const [unsavedPath, setUnsavedPath] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [showHidden, setShowHidden] = useState(false)

  // Local directory state + lazy children map
  const [rootPath, setRootPath] = useState<string>("")
  const [homePath, setHomePath] = useState<string>("")
  const [shortcuts, setShortcuts] = useState<BrowseShortcut[]>([])
  const [childrenByDir, setChildrenByDir] = useState<Record<string, BrowseEntry[]>>({})
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set())
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set())
  const [activeFolder, setActiveFolder] = useState<string>("")
  const [rootLoading, setRootLoading] = useState(true)
  const [rootError, setRootError] = useState<string | null>(null)

  // Open file tabs in the center universal viewer
  const [tabs, setTabs] = useState<OpenFileTab[]>(unsavedTabs)
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null)
  const [pinnedPaths, setPinnedPaths] = useState<string[]>([])
  const [previewByPath, setPreviewByPath] = useState<Record<string, boolean>>({})

  useEffect(() => {
    unsavedTabs = tabs.filter(isUnsaved)
  }, [tabs])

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

  // Building a city from a folder, and the question before a large one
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
      const { stat, text: content } = await loadFile(kind, () => statOpenedFile(canonical), () => readOpenedFile(canonical))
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
        const canReplace = Boolean(prevActive && !pinnedPaths.includes(prevActive) && !(prevTab && isUnsaved(prevTab)))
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
        const { stat, text: content } = await loadFile(kind, () => statOpenedFile(canonical), () => readOpenedFile(canonical))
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
    if (!target || target.content === target.savedContent) return
    await writeLocalFile(target.stat?.absolutePath ?? target.path, target.content)
    setTabs((prev) => prev.map((t) => (t.path === filePath ? { ...t, savedContent: target.content } : t)))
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
      const kept = prev.filter((t) => pinned.has(t.path) || isUnsaved(t))
      // If only pinned tabs remain, close them too. Tabs with unsaved changes always stay.
      const next = kept.length === prev.length ? prev.filter(isUnsaved) : kept
      setActiveTabPath((curr) => (curr && next.some((t) => t.path === curr) ? curr : next[0]?.path ?? null))
      return next
    })
  }, [pinnedPaths])

  const closeOtherTabs = useCallback(
    (path: string) => {
      const pinned = new Set(pinnedPaths)
      setTabs((prev) => prev.filter((t) => t.path === path || pinned.has(t.path) || isUnsaved(t)))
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
        if (childrenByDir[dir] && dir !== target) continue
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
      const value = fullPath(typed, rootPath, homePath)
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

  function requestCloseTab(path: string) {
    const tab = tabs.find((t) => t.path === path)
    if (tab && isUnsaved(tab)) {
      setSaveError(null)
      setUnsavedPath(path)
    } else closeTab(path)
  }

  async function saveAndClose(path: string) {
    try {
      await saveTab(path)
      closeTab(path)
      setUnsavedPath(null)
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Could not save the file")
    }
  }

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
        setActionError(err instanceof Error ? err.message : "Could not build the city")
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
        if (key === "b") { e.preventDefault(); setSidebarOpen(!sidebarOpen); return }
        if (key === "p") { e.preventDefault(); openSearch(); return }
        if (key === "f" && !(e.target instanceof Element && e.target.closest(".cm-editor"))) { e.preventDefault(); openSearch(); return }
      }
      if (isTypingTarget(e)) return
      if (e.key === "/") {
        e.preventDefault()
        openSearch()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [openSearch, sidebarOpen, setSidebarOpen])

  const activeTab = useMemo(
    () => tabs.find((t) => t.path === activeTabPath) ?? null,
    [tabs, activeTabPath]
  )
  const activeKind = activeTab ? getFileKind(activeTab.name) : "code"
  const activeIsText = isEditableText(activeKind, activeTab?.stat)
  const activeHasPreview = activeIsText && hasPreviewMode(activeKind)
  const activePreview = activeTab ? (previewByPath[activeTab.path] ?? activeHasPreview) : false
  const langExt = useCodeLanguage(activeTab && !activePreview && activeIsText ? activeTab.path : null)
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

  const refreshDirs = useCallback(async (dirs: Iterable<string>) => {
    const fresh: Record<string, BrowseEntry[]> = {}
    await Promise.all(
      [...new Set(dirs)].map(async (dir) => {
        const res = await browseLocalDir(dir).catch(() => null)
        if (res) fresh[dir] = res.entries
      }),
    )
    setChildrenByDir((prev) => ({ ...prev, ...fresh }))
  }, [])

  // Files also change in other programs: look again when the window comes back to the front.
  const shownDirs = useRef<string[]>([])
  shownDirs.current = [...new Set([activeFolder, ...expandedDirs])].filter((dir) => dir && childrenByDir[dir])
  useEffect(() => {
    const onFocus = () => void refreshDirs(shownDirs.current)
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [refreshDirs])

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
      const dirs = new Set(moves.flatMap(([from, to]) => [parentPath(from), parentPath(to)]))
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

  const [clipboard, setClipboard] = useState<FileClipboard | null>(null)
  /** The last move or rename, as from and to, while it can be taken back. */
  const lastMove = useRef<Array<[string, string]>>([])
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 8000)
    return () => window.clearTimeout(timer)
  }, [notice])

  const renameItem = useCallback(async (path: string, name: string) => {
    setActionError(null)
    try {
      const to = await renameLocalPath(path, name)
      if (to !== path) {
        await applyPathMoves([[path, to]])
        lastMove.current = [[path, to]]
        setNotice(null)
      }
      return true
    } catch (err) {
      setActionError(reason(err, "Could not rename it"))
      return false
    }
  }, [applyPathMoves])

  const copyInto = useCallback(async (paths: string[], destDir: string) => {
    setActionError(null)
    try {
      await copyLocalPaths(paths, destDir)
      lastMove.current = []
      setNotice(null)
    } catch (err) {
      setActionError(reason(err, "Could not copy"))
    } finally {
      await refreshDirs([destDir])
    }
  }, [refreshDirs])

  const moveInto = useCallback(async (paths: string[], destDir: string) => {
    setActionError(null)
    try {
      const moved = await moveLocalPaths(paths, destDir)
      const pairs = moved.flatMap((to): Array<[string, string]> => {
        const from = paths.find((p) => baseName(p) === baseName(to))
        return from ? [[from, to]] : []
      })
      if (pairs.length === 0) return
      await applyPathMoves(pairs)
      lastMove.current = pairs
      setNotice(`Moved ${pairs.length === 1 ? baseName(pairs[0][1]) : items(pairs.length)} to ${baseName(destDir)}`)
    } catch (err) {
      setActionError(reason(err, "Could not move"))
      await refreshDirs([destDir, ...paths.map(parentPath)])
    }
  }, [applyPathMoves, refreshDirs])

  const undoMove = useCallback(async () => {
    const pairs = lastMove.current
    lastMove.current = []
    setNotice(null)
    try {
      for (const [from, to] of pairs) {
        if (parentPath(from) === parentPath(to)) await renameLocalPath(to, baseName(from))
        else await moveLocalPaths([to], parentPath(from))
        await applyPathMoves([[to, from]])
      }
    } catch (err) {
      setActionError(reason(err, "Could not undo it"))
    }
  }, [applyPathMoves])

  const fileActions = useMemo<FileActions>(() => ({
    clipboard,
    setClipboard: (next) => setClipboard({ ...next, paths: topPaths(next.paths) }),
    paste: (destDir, move) => {
      if (!clipboard || clipboard.paths.length === 0) return
      if (clipboard.mode === "copy" && !move) {
        void copyInto(clipboard.paths, destDir)
        return
      }
      setClipboard(null)
      void moveInto(clipboard.paths, destDir)
    },
    transfer: (paths, destDir, copy) => void (copy ? copyInto : moveInto)(paths, destDir),
    duplicate: (paths) => {
      const tops = topPaths(paths)
      // Each copy goes next to its original.
      const byFolder = new Map<string, string[]>()
      for (const p of tops) byFolder.set(parentPath(p), [...(byFolder.get(parentPath(p)) ?? []), p])
      void (async () => {
        for (const [dir, list] of byFolder) await copyInto(list, dir)
      })()
    },
    rename: renameItem,
    newFolder: async (dir) => {
      setActionError(null)
      try {
        const path = await createLocalFolder(dir)
        await refreshDirs([dir])
        return path
      } catch (err) {
        setActionError(reason(err, "Could not make a folder"))
        return null
      }
    },
    trash: (paths) => setPendingTrash(topPaths(paths)),
    undo: () => void undoMove(),
    reveal: (path) => void revealLocalPath(path).catch((err) => setActionError(reason(err, "Could not show it"))),
    createCity: (dir) => void handleCreateCity(dir),
    togglePin: togglePinFolder,
    pinnedFolders,
  }), [clipboard, copyInto, moveInto, renameItem, refreshDirs, undoMove, handleCreateCity, togglePinFolder, pinnedFolders])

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
      lastMove.current = []
      setNotice(null)
      setClipboard((prev) => (prev?.paths.some(isTrashed) ? null : prev))
      setRecentFolders((prev) => prev.filter((p) => !isTrashed(p)))
      for (const p of pinnedFolders.filter(isTrashed)) togglePinFolder(p)

      // Close any open tabs that were trashed or lived inside a trashed folder
      setTabs((prev) => {
        const next = prev.filter((t) => !isTrashed(t.path))
        setActiveTabPath((curr) => {
          if (!curr || !isTrashed(curr)) return curr
          return next[0]?.path ?? null
        })
        return next
      })

      setChildrenByDir((prev) => Object.fromEntries(Object.entries(prev).filter(([dir]) => !isTrashed(dir))))
      setExpandedDirs((prev) => new Set([...prev].filter((dir) => !isTrashed(dir))))
      if (activeFolder && isTrashed(activeFolder)) {
        setActiveFolder(rootPath)
      }
      setPendingTrash(null)
    } catch (err) {
      setActionError(reason(err, "Could not move to Trash"))
      setPendingTrash(null)
    } finally {
      // Also after an error: some of them may be gone.
      await refreshDirs(targets.map(parentPath))
      setTrashing(false)
    }
  }, [pendingTrash, trashing, activeFolder, rootPath, pinnedFolders, togglePinFolder, refreshDirs])

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-(--bg-deep) text-(--cream)">
      <Dialog open={pendingTrash !== null} onOpenChange={(open) => !open && !trashing && setPendingTrash(null)}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>
              {pendingTrash?.length === 1
                ? `Move ${baseName(pendingTrash[0])} to the Trash?`
                : `Move ${pendingTrash?.length ?? 0} items to the Trash?`}
            </DialogTitle>
            <DialogDescription>
              You can restore {pendingTrash?.length === 1 ? "it" : "them"} from the Trash.
            </DialogDescription>
          </DialogHeader>
          {pendingTrash && pendingTrash.length > 1 && (
            <ul className="scroll-thin max-h-40 overflow-y-auto text-[13px] leading-6 text-(--cream-dark)">
              {pendingTrash.map((p) => (
                <li key={p} className="truncate" title={p}>{baseName(p)}</li>
              ))}
            </ul>
          )}
          <DialogFooter>
            <Button variant="secondary" size="small" disabled={trashing} onClick={() => setPendingTrash(null)}>
              Cancel
            </Button>
            <Button variant="danger" size="small" disabled={trashing} onClick={() => void handleConfirmTrash()}>
              {trashing ? "Moving…" : "Move to Trash"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {unsavedPath && (
        <Dialog open onOpenChange={(open) => !open && setUnsavedPath(null)}>
          <DialogContent className="sm:max-w-[420px]">
            <DialogHeader>
              <DialogTitle>Save changes to {baseName(unsavedPath)}?</DialogTitle>
              <DialogDescription>Your changes will be lost if you don&apos;t save them.</DialogDescription>
            </DialogHeader>
            {saveError && <p role="alert" className="text-[13px] text-(--sev-high)">{saveError}</p>}
            <DialogFooter>
              <Button variant="quiet" size="small" onClick={() => { closeTab(unsavedPath); setUnsavedPath(null) }}>
                Don&apos;t save
              </Button>
              <Button variant="secondary" size="small" onClick={() => setUnsavedPath(null)}>
                Cancel
              </Button>
              <Button size="small" onClick={() => void saveAndClose(unsavedPath)}>
                Save
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      <Dialog open={pendingWarning !== null} onOpenChange={(open) => !open && !enqueueing && setPendingWarning(null)}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>{pendingWarning ? `${baseName(pendingWarning.path)} is large` : ""}</DialogTitle>
            <DialogDescription>
              {pendingWarning?.reason ?? "Building a city from it can take a while and needs more memory."}
            </DialogDescription>
          </DialogHeader>
          {pendingWarning && (
            <p className="flex gap-4 text-[13px] tabular-nums text-(--cream-dark)">
              <span>{pendingWarning.fileCount.toLocaleString()}{pendingWarning.capped ? "+" : ""} files</span>
              <span>{formatSize(pendingWarning.totalBytes)}</span>
            </p>
          )}
          <DialogFooter>
            <Button variant="secondary" size="small" disabled={enqueueing} onClick={() => setPendingWarning(null)}>
              Cancel
            </Button>
            <Button size="small" disabled={enqueueing} onClick={() => pendingWarning && void startCityAnalysis(pendingWarning.path)}>
              {enqueueing ? "Starting…" : "Build it anyway"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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
            onClick={() => (searchOpen ? closeSearch() : openSearch())}
          />
        </div>

        {tabs.length > 0 ? (
          <ChromeTabs
            home={{ label: "Files", icon: FolderOpenIcon, onActivate: () => setActiveTabPath(null) }}
            items={tabs.map((t) => ({
              id: t.path,
              name: t.name,
              title: t.path,
              pinned: pinnedPaths.includes(t.path),
              dirty: isUnsaved(t),
              loading: t.loading,
            }))}
            activeId={activeTabPath}
            onActivate={activateTab}
            onClose={requestCloseTab}
            onCloseOthers={closeOtherTabs}
            onCloseAll={closeAllTabs}
            onTogglePin={togglePinTab}
          />
        ) : (
          <WindowDragArea />
        )}
      </WindowBar>

      <div className="flex min-h-0 flex-1 px-2 pb-2">
        {sidebarOpen && (
          <>
            <aside style={{ width: sidebarWidth }} className="flex shrink-0 flex-col overflow-hidden">
              <SegmentedControl
                aria-label="Sidebar view"
                selectedKeys={new Set([sidebarMode])}
                onSelectionChange={(keys) => setSidebarMode([...keys][0] === "tree" ? "tree" : "places")}
                className="mb-1.5 w-full shrink-0"
              >
                <SegmentedControlItem id="places" className="h-7 flex-1 text-[13px]">
                  Places
                </SegmentedControlItem>
                <SegmentedControlItem id="tree" className="h-7 flex-1 text-[13px]">
                  Files
                </SegmentedControlItem>
              </SegmentedControl>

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
                  onDropFiles={fileActions.transfer}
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
                  actions={fileActions}
                />
              )}
              <SidebarFooter />
            </aside>
            <ResizeHandle
              side="left"
              width={sidebarWidth}
              onWidthChange={(width) => setSidebarWidth(Math.max(200, Math.min(440, width)))}
              label="Resize sidebar"
            />
          </>
        )}

        {/* A file lies on a sheet of its own; a folder is part of the window, like the other pages. */}
        <main className={cx("relative flex min-w-0 flex-1 flex-col overflow-hidden", activeTab && "rounded-[18px] border border-(--border-pixel) bg-(--bg)")}>
          {actionError && (
            <div role="alert" className="m-2 flex shrink-0 items-center gap-2 rounded-[10px] bg-[color-mix(in_srgb,var(--sev-high)_10%,transparent)] py-1 pr-1 pl-3.5 text-[13px] text-(--sev-high)">
              <span className="min-w-0 flex-1">{actionError}</span>
              <CloseButton size="sm" aria-label="Dismiss" onClick={() => setActionError(null)} />
            </div>
          )}

          {activeTab ? (
            <FileFrame
              key={activeTab.path}
              name={activeTab.name}
              path={activeTab.path}
              kind={activeKind}
              loading={activeTab.loading}
              error={activeTab.error}
              text={activeIsText ? activeTab.content : undefined}
              dirty={activeTab.content !== activeTab.savedContent}
              onSave={activeIsText ? () => saveTab(activeTab.path) : undefined}
              preview={activeHasPreview ? activePreview : undefined}
              onPreviewChange={(preview) => setPreviewByPath((prev) => ({ ...prev, [activeTab.path]: preview }))}
              trail={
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
                        const row = document.querySelector<HTMLElement>(`[data-file-path="${CSS.escape(activeTab.path)}"]`)
                        row?.scrollIntoView({ block: "center", behavior: "smooth" })
                        row?.focus({ preventScroll: true })
                      }, 90)
                    })
                  }}
                  onSubmitPath={goToTypedPath}
                />
              }
            >
              <FileView
                name={activeTab.name}
                file={{ path: activeTab.stat?.absolutePath ?? activeTab.path }}
                displayPath={activeTab.path}
                stat={activeTab.stat}
                text={activeTab.content}
                preview={activePreview}
                onChange={(text) => editTabContent(activeTab.path, text)}
              >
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
              </FileView>
            </FileFrame>
          ) : (
            <FolderExplorer
              folderPath={cityTargetFolder}
              homePath={homePath}
              entries={childrenByDir[cityTargetFolder] ?? []}
              loading={rootLoading || loadingDirs.has(cityTargetFolder)}
              error={rootError}
              showHidden={showHidden}
              onToggleHidden={() => setShowHidden((v) => !v)}
              onOpenFolder={(dirPath) => {
                setActiveTabPath(null)
                void revealFolder(dirPath)
              }}
              onOpenFile={(filePath) => void openFile(filePath)}
              actions={fileActions}
              onSubmitPath={goToTypedPath}
              checkingCityPath={checkingPath ?? (enqueueing ? cityTargetFolder : null)}
            />
          )}
          {notice && (
            <div role="status" className="glass-float absolute bottom-12 left-1/2 z-40 flex max-w-[80%] -translate-x-1/2 items-center gap-2 rounded-full py-1 pr-1 pl-4 text-[13px] text-(--cream)">
              <span className="truncate">{notice}</span>
              <Button variant="quiet" size="xs" onClick={() => void undoMove()}>Undo</Button>
            </div>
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

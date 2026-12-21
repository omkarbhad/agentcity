"use client"

/**
 * A lightweight viewer for files opened with Agentcity from the OS, with an
 * Explorer sidebar showing the file's location and full directory tree.
 * No city and no WebGL: opening a README should not spin up the 3D renderer.
 */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import CodeMirror, { EditorView, type Extension } from "@uiw/react-codemirror"
import { languages } from "@codemirror/language-data"
import { LanguageDescription } from "@codemirror/language"
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  FolderOpenIcon,
  FolderTreeIcon,
  PanelLeftIcon,
  TriangleAlertIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Button } from "@/components/base/buttons/button"
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/base/context-menu/context-menu"
import { Input } from "@/components/base/input/input"
import { SearchField } from "@/components/base/search-field/search-field"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@codecity/ui/components/dialog"
import { PageLoader } from "@/components/ui/loader"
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
import { FileIcon } from "@/components/city/file-icons"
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
import { shellIconButton, ThemeToggle, useReserveTrafficLights } from "@/components/window-frame"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import {
  fileViewerHref,
  getOpenedFileTree,
  listOpenedDir,
  pickFileToOpen,
  readOpenedFile,
  statOpenedFile,
  type FileStat,
  type OpenedFileTree,
} from "@/lib/opened-files"
import { openLocalFileInViewer, renameLocalPath, writeLocalFile } from "@/lib/tauri"
import { cn } from "@codecity/ui/lib/utils"

const viewerTheme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--bg)", color: "var(--cream)", fontSize: "13.5px" },
  ".cm-scroller": { fontFamily: "var(--font-mono-stack)", lineHeight: "1.68" },
  ".cm-gutters": { backgroundColor: "var(--bg)", color: "var(--dim)", border: "none" },
})

interface TreeNode {
  name: string
  path: string
  isFile: boolean
  lazy?: boolean
  children: TreeNode[]
}

function buildExplorerTree(entries: OpenedFileTree["entries"], query: string): { root: TreeNode; matchCount: number } {
  const needle = query.trim().toLowerCase()
  const root: TreeNode = { name: "", path: "", isFile: false, children: [] }
  const byPath = new Map<string, TreeNode>()
  let matchCount = 0

  for (const entry of entries) {
    if (needle && (!entry.isFile || !entry.path.toLowerCase().includes(needle))) {
      continue
    }
    if (entry.isFile) matchCount++
    const parts = entry.path.split("/").filter(Boolean)
    let cur = root
    let acc = ""
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      const isLast = i === parts.length - 1
      acc = acc ? `${acc}/${part}` : part
      let child = byPath.get(acc)
      if (!child) {
        child = {
          name: part,
          path: acc,
          isFile: isLast ? entry.isFile : false,
          lazy: isLast ? entry.lazy : false,
          children: [],
        }
        cur.children.push(child)
        byPath.set(acc, child)
      } else if (isLast) {
        child.isFile = entry.isFile
        if (entry.lazy !== undefined) child.lazy = entry.lazy
      }
      cur = child
    }
  }

  function sortTree(node: TreeNode) {
    node.children.sort((a, b) => {
      if (a.isFile !== b.isFile) return a.isFile ? 1 : -1
      return a.name.localeCompare(b.name)
    })
    for (const child of node.children) {
      if (!child.isFile) sortTree(child)
    }
  }
  sortTree(root)

  return { root, matchCount }
}

function ancestorDirs(relPath: string): string[] {
  const parts = relPath.split("/").filter(Boolean)
  const dirs: string[] = []
  let acc = ""
  for (let i = 0; i < parts.length - 1; i++) {
    acc = acc ? `${acc}/${parts[i]}` : parts[i]
    dirs.push(acc)
  }
  return dirs
}

function joinPath(root: string, rel: string): string {
  const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/"
  const cleanRoot = root.replace(/[\\/]+$/, "")
  const cleanRel = rel.replace(/^[/\\]+/, "").replace(/\//g, sep)
  return `${cleanRoot}${sep}${cleanRel}`
}

function relativeInsideRoot(root: string, fullPath: string): string | null {
  const normRoot = root.replace(/\\/g, "/").replace(/\/+$/, "")
  const normFull = fullPath.replace(/\\/g, "/")
  if (normFull === normRoot) return ""
  if (normFull.startsWith(`${normRoot}/`)) {
    return normFull.slice(normRoot.length + 1)
  }
  return null
}

function shortenLocation(fullPath: string): string {
  return fullPath.replace(/^\/Users\/[^/]+/, "~").replace(/^\/home\/[^/]+/, "~")
}

export default function FilePage() {
  return (
    <Suspense fallback={<PageLoader text="Opening file..." />}>
      <FileViewer />
    </Suspense>
  )
}

function FileViewer() {
  const router = useRouter()
  const path = useSearchParams().get("path") ?? ""
  const name = path.split(/[\\/]/).pop() ?? path
  const ext = name.includes(".") ? name.split(".").pop()?.toUpperCase() ?? "" : ""
  const kind = getFileKind(path)
  const isMedia = isMediaKind(kind)
  const isStructured = isStructuredBinaryKind(kind)
  const reserveLights = useReserveTrafficLights()

  const [content, setContent] = useState<string | null>(null)
  const [savedContent, setSavedContent] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [stat, setStat] = useState<FileStat | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState(true)
  const [language, setLanguage] = useState<Extension[]>([])
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [tree, setTree] = useState<OpenedFileTree | null>(null)
  const [treeLoading, setTreeLoading] = useState(false)
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(() => new Set())
  const [filter, setFilter] = useState("")
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [copiedLocation, setCopiedLocation] = useState(false)
  const [copiedFilePath, setCopiedFilePath] = useState(false)
  const [viewerBarTarget, setViewerBarTarget] = useState<HTMLDivElement | null>(null)
  const activeItemRef = useRef<HTMLButtonElement | null>(null)
  const treeRootRef = useRef<string | null>(null)
  const isBinaryFallback = !isMedia && !isStructured && Boolean(stat?.isBinary)
  const hasPreview = !isMedia && !isStructured && !isBinaryFallback && hasPreviewMode(kind)

  useEffect(() => {
    let live = true
    setContent(null)
    setSavedContent(null)
    setSaveError(null)
    setStat(null)
    setError(null)
    if (!path) return

    if (isMedia || isStructured) {
      statOpenedFile(path)
        .then((info) => live && setStat(info))
        .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)))
      return () => {
        live = false
      }
    }

    readOpenedFile(path)
      .then((text) => {
        if (!live) return
        setContent(text)
        setSavedContent(text)
      })
      .catch((e: unknown) => {
        if (!live) return
        const msg = e instanceof Error ? e.message : String(e)
        if (/utf-?8/i.test(msg)) {
          statOpenedFile(path)
            .then((info) => live && setStat({ ...info, isBinary: true }))
            .catch(() => live && setError(msg))
          return
        }
        setError(msg)
      })
    return () => {
      live = false
    }
  }, [path, isMedia, isStructured])

  // Load the folder/project tree once per root, and auto-expand ancestors of the active file.
  useEffect(() => {
    if (!path) {
      setTree(null)
      treeRootRef.current = null
      return
    }
    const existingRoot = treeRootRef.current
    if (existingRoot) {
      const rel = relativeInsideRoot(existingRoot, path)
      if (rel !== null) {
        setTree((prev) => (prev ? { ...prev, activeRelative: rel } : prev))
        setExpanded((prev) => {
          const next = new Set(prev)
          for (const dir of ancestorDirs(rel)) next.add(dir)
          return next
        })
        return
      }
    }

    let live = true
    setTreeLoading(true)
    getOpenedFileTree(path)
      .then((loaded) => {
        if (!live) return
        treeRootRef.current = loaded.root
        setTree(loaded)
        setExpanded(new Set(ancestorDirs(loaded.activeRelative)))
      })
      .catch(() => {
        if (!live) return
        treeRootRef.current = null
        setTree(null)
      })
      .finally(() => {
        if (live) setTreeLoading(false)
      })
    return () => {
      live = false
    }
  }, [path])

  // Keep the active file visible in the Explorer tree when switching files.
  useEffect(() => {
    if (!sidebarOpen || !tree?.activeRelative) return
    const id = requestAnimationFrame(() => {
      activeItemRef.current?.scrollIntoView({ block: "nearest" })
    })
    return () => cancelAnimationFrame(id)
  }, [sidebarOpen, tree?.activeRelative])

  useEffect(() => {
    let live = true
    setLanguage([])
    LanguageDescription.matchFilename(languages, languageFilenameFor(name))
      ?.load()
      .then((support) => live && setLanguage([support]))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [name])

  // ⌘B / Ctrl+B toggles the Explorer sidebar (matches Dashboard and Project views).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        e.preventDefault()
        setSidebarOpen((open) => !open)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const extensions = useMemo(() => [viewerTheme, editorSyntax, EditorView.lineWrapping, ...language], [language])

  const { root: rootNode, matchCount } = useMemo(
    () => (tree ? buildExplorerTree(tree.entries, filter) : { root: null, matchCount: 0 }),
    [tree, filter]
  )

  const totalFiles = useMemo(
    () => (tree ? tree.entries.filter((e) => e.isFile).length : 0),
    [tree]
  )

  const toggleDir = useCallback(
    (node: TreeNode) => {
      const willOpen = !expanded.has(node.path)
      setExpanded((prev) => {
        const next = new Set(prev)
        if (next.has(node.path)) next.delete(node.path)
        else next.add(node.path)
        return next
      })
      if (willOpen && node.lazy && path) {
        setLoadingDirs((prev) => new Set(prev).add(node.path))
        listOpenedDir(path, node.path)
          .then((children) => {
            setTree((prev) => {
              if (!prev) return prev
              const existing = new Set(prev.entries.map((e) => e.path))
              const updated = prev.entries.map((e) => (e.path === node.path ? { ...e, lazy: false } : e))
              for (const c of children) {
                if (!existing.has(c.path)) updated.push(c)
              }
              return { ...prev, entries: updated }
            })
          })
          .catch(() => {})
          .finally(() => {
            setLoadingDirs((prev) => {
              const next = new Set(prev)
              next.delete(node.path)
              return next
            })
          })
      }
    },
    [expanded, path]
  )

  const collapseAll = useCallback(() => {
    setExpanded(tree?.activeRelative ? new Set(ancestorDirs(tree.activeRelative)) : new Set())
  }, [tree?.activeRelative])

  const openTreeFile = useCallback(
    (relPath: string) => {
      if (!tree) return
      const full = joinPath(tree.root, relPath)
      if (full === path) return
      setPreview(true)
      router.replace(fileViewerHref(full))
    },
    [tree, path, router]
  )

  const [pendingRename, setPendingRename] = useState<{ fullPath: string; name: string } | null>(null)
  const [renameValue, setRenameValue] = useState("")
  const [renaming, setRenaming] = useState(false)
  const [renameError, setRenameError] = useState<string | null>(null)

  const requestRename = useCallback((relPath: string, itemName: string) => {
    if (!tree) return
    setPendingRename({ fullPath: joinPath(tree.root, relPath), name: itemName })
    setRenameValue(itemName)
    setRenameError(null)
  }, [tree])

  const confirmRename = useCallback(async () => {
    if (!pendingRename || renaming) return
    const nextName = renameValue.trim()
    if (!nextName) return
    const oldClean = pendingRename.fullPath.replace(/\/+$/, "")
    setRenaming(true)
    setRenameError(null)
    try {
      const newPath = await renameLocalPath(pendingRename.fullPath, nextName)
      const newClean = newPath.replace(/\/+$/, "")
      setPendingRename(null)
      if (newClean === oldClean) return

      const nextActive =
        path === oldClean
          ? newClean
          : path.startsWith(`${oldClean}/`)
            ? `${newClean}${path.slice(oldClean.length)}`
            : path
      if (nextActive !== path) {
        await openLocalFileInViewer(nextActive).catch(() => {})
        router.replace(fileViewerHref(nextActive))
      } else {
        const refreshed = await getOpenedFileTree(path).catch(() => null)
        if (refreshed) setTree(refreshed)
      }
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : "Could not rename item")
    } finally {
      setRenaming(false)
    }
  }, [pendingRename, renameValue, renaming, path, router])

  const copyLocation = useCallback(() => {
    if (!tree) return
    void navigator.clipboard.writeText(tree.root)
    setCopiedLocation(true)
    setTimeout(() => setCopiedLocation(false), 1500)
  }, [tree])

  const isEditableText = !isMedia && !isStructured && !isBinaryFallback && content !== null && !error
  const isDirty = isEditableText && content !== savedContent

  const saveCurrentFile = useCallback(async () => {
    if (!path || !isEditableText || !isDirty || saving || content === null) return
    setSaving(true)
    setSaveError(null)
    try {
      await writeLocalFile(stat?.absolutePath ?? path, content)
      setSavedContent(content)
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Could not save file")
    } finally {
      setSaving(false)
    }
  }, [path, isEditableText, isDirty, saving, content, stat?.absolutePath])

  useEffect(() => {
    if (!isEditableText) return
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "s") {
        e.preventDefault()
        void saveCurrentFile()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [isEditableText, saveCurrentFile])

  const activeRelative = tree?.activeRelative ?? ""
  const activeFolderParts = activeRelative ? activeRelative.split("/").slice(0, -1) : []

  const renderNodes = (nodes: TreeNode[], depth: number): React.ReactNode =>
    nodes.map((node) => {
      if (!node.isFile) {
        const isOpen = filter.trim().length > 0 || expanded.has(node.path)
        const fullDirPath = tree ? joinPath(tree.root, node.path) : node.path
        return (
          <div key={node.path}>
            <ContextMenuTrigger>
              <button
                type="button"
                onClick={() => toggleDir(node)}
                onKeyDown={(e) => {
                  if (e.key === "F2") {
                    e.preventDefault()
                    requestRename(node.path, node.name)
                  }
                }}
                className="group flex h-7 w-full items-center gap-1.5 rounded-[7px] px-2 text-left text-[12.5px] text-(--cream-dark) transition-colors hover:bg-(--bg-card) hover:text-(--cream)"
                title={node.path}
              >
                <AppIcon
                  icon={isOpen ? ChevronDownIcon : ChevronRightIcon}
                  className="size-3 shrink-0 text-(--dim) transition-colors group-hover:text-(--muted)"
                />
                <FileIcon name={node.name} folder expanded={isOpen} className="!size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{node.name}</span>
                {loadingDirs.has(node.path) && (
                  <span className="text-[10px] text-(--dim)">…</span>
                )}
              </button>
              <ContextMenu
                aria-label={`${node.name} actions`}
                onAction={(key) => {
                  if (key === "rename") requestRename(node.path, node.name)
                  else if (key === "copy") void navigator.clipboard.writeText(fullDirPath)
                }}
              >
                <ContextMenuItem id="rename" shortcut="F2">Rename…</ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem id="copy">Copy path</ContextMenuItem>
              </ContextMenu>
            </ContextMenuTrigger>
            {isOpen && node.children.length > 0 && (
              <div className="ml-[13px] border-l border-[color-mix(in_srgb,var(--border-pixel)_85%,transparent)] pl-1.5">
                {renderNodes(node.children, depth + 1)}
              </div>
            )}
          </div>
        )
      }

      const isActive = node.path === activeRelative
      const fullFilePath = tree ? joinPath(tree.root, node.path) : node.path
      return (
        <ContextMenuTrigger key={node.path}>
          <button
            ref={isActive ? activeItemRef : null}
            type="button"
            onClick={() => openTreeFile(node.path)}
            onKeyDown={(e) => {
              if (e.key === "F2") {
                e.preventDefault()
                requestRename(node.path, node.name)
              }
            }}
            className={cn(
              "relative flex h-7 w-full items-center gap-2 rounded-[7px] pr-2 pl-5.5 text-left text-[12.5px] transition-colors",
              isActive
                ? "bg-(--bg-raised) font-medium text-(--cream)"
                : "text-(--cream-dark) hover:bg-(--bg-card) hover:text-(--cream)"
            )}
            title={node.path}
          >
            <FileIcon name={node.name} className="!size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{node.name}</span>
          </button>
          <ContextMenu
            aria-label={`${node.name} actions`}
            onAction={(key) => {
              if (key === "open") openTreeFile(node.path)
              else if (key === "rename") requestRename(node.path, node.name)
              else if (key === "copy") void navigator.clipboard.writeText(fullFilePath)
            }}
          >
            <ContextMenuItem id="open">Open</ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem id="rename" shortcut="F2">Rename…</ContextMenuItem>
            <ContextMenuItem id="copy">Copy path</ContextMenuItem>
          </ContextMenu>
        </ContextMenuTrigger>
      )
    })

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-background">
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
              Enter a new name for <span className="text-(--cream-dark)">{pendingRename?.name ??""}</span>.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void confirmRename()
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
              <Button type="button" variant="secondary" size="small" disabled={renaming} onClick={() => setPendingRename(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="small" disabled={renaming || !renameValue.trim()}>
                {renaming ? "Renaming…" : "Rename"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <header
        data-tauri-drag-region
        className={cn(
          "flex h-12 shrink-0 items-center gap-2 border-b border-(--border-pixel) bg-(--bg) pr-3",
          reserveLights ? "pl-[92px]" : "pl-3"
        )}
      >
        <Button
          variant="quiet"
          size="small"
          iconOnly
          leadingIcon={PanelLeftIcon}
          className={cn(shellIconButton, sidebarOpen && "bg-(--bg-raised) text-(--cream)")}
          title={sidebarOpen ? "Hide Explorer" : "Show Explorer"}
          aria-label={sidebarOpen ? "Hide Explorer" : "Show Explorer"}
          aria-pressed={sidebarOpen}
          onClick={() => setSidebarOpen((open) => !open)}
        />
        <Button
          variant="quiet"
          size="small"
          iconOnly
          leadingIcon={ChevronLeftIcon}
          className={shellIconButton}
          title="Back"
          aria-label="Back"
          onClick={() => router.back()}
        />

        <div className="flex min-w-0 max-w-[260px] shrink items-center gap-1.5 text-[13px]" title={path}>
          {name && <FileIcon name={name} className="!size-4 shrink-0" />}
          {activeFolderParts.length > 0 && (
            <>
              <span className="min-w-0 shrink truncate text-(--muted)">{activeFolderParts.join(" / ")}</span>
              <span className="shrink-0 text-(--dim)">/</span>
            </>
          )}
          <span className="shrink-0 font-medium text-(--cream)">{name || "No file"}</span>
          {!tree && path && (
            <span className="ml-1 min-w-0 truncate text-[12px] text-(--muted)">{shortenLocation(path)}</span>
          )}
        </div>

        <div ref={setViewerBarTarget} className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto" />

        {path && (
          <Button
            variant="quiet"
            size="xs"
            onClick={() => {
              void navigator.clipboard.writeText(path).then(() => {
                setCopiedFilePath(true)
                window.setTimeout(() => setCopiedFilePath(false), 1500)
              })
            }}
            title={`Copy file path (${path})`}
            aria-label="Copy file path"
            className="h-7 shrink-0 px-2 text-[12px] font-normal text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)"
          >
            <AppIcon icon={copiedFilePath ? CheckIcon : CopyIcon} className={copiedFilePath ? "size-3.5 text-(--sev-ok)" : "size-3.5"} />
            <span className="hidden sm:inline">{copiedFilePath ? "Copied" : "Copy path"}</span>
          </Button>
        )}

        {!isMedia && !isStructured && !isBinaryFallback && content && content.trim().length > 0 && (
          <SpeakButton text={content} fileKey={path} />
        )}

        {hasPreview && content !== null && (
          <SegmentedControl
            aria-label="File view mode"
            variant="solid"
            selectedKeys={new Set([preview ? "preview" : "source"])}
            onSelectionChange={(keys) => {
              const first = [...keys][0]
              if (first === "preview" || first === "source") setPreview(first === "preview")
            }}
          >
            <SegmentedControlItem id="preview" className="h-6 px-2.5 text-[12px]">
              {kind === "notebook" ? "Notebook" : kind === "table" ? "Table" : kind === "json" || kind === "jsonl" ? "Viewer" : "Preview"}
            </SegmentedControlItem>
            <SegmentedControlItem id="source" className="h-6 px-2.5 text-[12px]">
              {kind === "table" || kind === "json" || kind === "jsonl" ? "Text" : "Source"}
            </SegmentedControlItem>
          </SegmentedControl>
        )}
        {isEditableText && (
          isDirty ? (
            <Button
              variant="primary"
              size="xs"
              disabled={saving}
              onClick={() => void saveCurrentFile()}
              title="Save file (⌘S)"
              className="h-6.5 shrink-0 px-2.5 text-[11.5px]"
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          ) : (
            <span className="inline-flex shrink-0 items-center gap-1 px-1 text-[11px] text-(--muted)">
              <AppIcon icon={CheckIcon} className="size-3 text-(--sev-ok)" />
              Saved
            </span>
          )
        )}
        {saveError && (
          <span className="max-w-[180px] truncate text-[11px] text-(--sev-high)" title={saveError}>
            {saveError}
          </span>
        )}
        <ThemeToggle />
        <Button
          variant="quiet"
          size="small"
          iconOnly
          leadingIcon={FolderOpenIcon}
          className={shellIconButton}
          title="Open a file"
          aria-label="Open a file"
          onClick={() => void pickFileToOpen().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))}
        />
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {sidebarOpen && (
          <aside
            aria-label="File Explorer"
            className="flex w-[264px] shrink-0 flex-col border-r border-(--border-pixel) bg-(--bg-deep)"
          >
            {/* Location card */}
            <div className="border-b border-(--border-pixel) p-3">
              <div className="flex items-start gap-2.5">
                <div className="flex size-8 shrink-0 items-center justify-center rounded-[8px] border border-(--border-pixel) bg-(--bg-card) text-(--cream-dark)">
                  <AppIcon icon={FolderOpenIcon} className="size-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate text-[13px] font-semibold text-(--cream)" title={tree?.rootName ?? ""}>
                      {tree?.rootName ?? "Explorer"}
                    </span>
                    <div className="flex shrink-0 items-center gap-0.5">
                      {tree && (
                        <>
                          <Button
                            variant="quiet"
                            size="xs"
                            iconOnly
                            leadingIcon={FolderTreeIcon}
                            onClick={collapseAll}
                            title="Collapse folders"
                            aria-label="Collapse folders"
                            className="size-6 p-0 text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)"
                          />
                          <Button
                            variant="quiet"
                            size="xs"
                            iconOnly
                            leadingIcon={copiedLocation ? CheckIcon : CopyIcon}
                            onClick={copyLocation}
                            title="Copy folder path"
                            aria-label="Copy folder path"
                            className="size-6 p-0 text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)"
                          />
                        </>
                      )}
                    </div>
                  </div>
                  {tree && (
                    <div
                      className="mt-0.5 truncate text-[11px] text-(--muted)"
                      title={tree.root}
                    >
                      {shortenLocation(tree.root)}
                    </div>
                  )}
                </div>
              </div>

              {/* Filter input */}
              <SearchField
                aria-label="Filter files"
                placeholder="Filter files…"
                size="small"
                shape="rounded"
                value={filter}
                onChange={setFilter}
                className="mt-2.5"
              />
            </div>

            {/* Full directory tree */}
            <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 py-2 scroll-thin">
              {treeLoading && !tree ? (
                <p className="px-2 py-2 text-[12px] text-(--muted)">Loading files…</p>
              ) : !rootNode || rootNode.children.length === 0 ? (
                <p className="px-2 py-2 text-[12px] text-(--muted)">
                  {filter ? "No matching files." : "No files found."}
                </p>
              ) : (
                renderNodes(rootNode.children, 0)
              )}
              {tree?.truncated && (
                <p className="px-2 pt-2 text-[11px] text-(--dim)">
                  Showing first {tree.entries.length.toLocaleString()} items.
                </p>
              )}
            </div>

            {/* Quiet footer */}
            {tree && (
              <div className="flex h-8 shrink-0 items-center justify-between border-t border-(--border-pixel) px-3 text-[11px] text-(--muted) tabular-nums">
                <span>
                  {filter ? `${matchCount.toLocaleString()} / ${totalFiles.toLocaleString()} files` : `${totalFiles.toLocaleString()} files`}
                </span>
                {ext && <span className="text-[10.5px] text-(--dim)">{ext}</span>}
              </div>
            )}
          </aside>
        )}

        <ViewerBarProvider target={viewerBarTarget}>
        <main className="min-h-0 flex-1 overflow-auto bg-(--bg) scroll-thin">
          {error ? (
            <div className="flex h-full items-center justify-center gap-2 px-6 text-[13px] text-(--muted)">
              <AppIcon icon={TriangleAlertIcon} className="size-4 shrink-0 text-(--accent)" />
              {error}
            </div>
          ) : !path ? (
            <div className="flex h-full items-center justify-center text-[13px] text-(--muted)">
              Open a file to view it here.
            </div>
          ) : kind === "sqlite" ? (
            <SqliteViewer path={stat?.absolutePath ?? path} />
          ) : kind === "archive" ? (
            <ArchiveViewer path={stat?.absolutePath ?? path} />
          ) : kind === "document" ? (
            <DocViewer path={stat?.absolutePath ?? path} displayPath={path} />
          ) : kind === "epub" ? (
            <EpubViewer path={stat?.absolutePath ?? path} displayPath={path} />
          ) : kind === "tensor" ? (
            <TensorViewer path={stat?.absolutePath ?? path} displayPath={path} />
          ) : kind === "model3d" ? (
            <Model3DViewer path={stat?.absolutePath ?? path} fileName={name} size={stat?.size} />
          ) : kind === "font" ? (
            <FontViewer path={stat?.absolutePath ?? path} fileName={name} size={stat?.size} />
          ) : kind === "hex" ? (
            <HexViewer path={stat?.absolutePath ?? path} fileName={name} />
          ) : kind === "pdf" ? (
            stat ? (
              <PdfViewer name={name} absolutePath={stat.absolutePath} displayPath={path} size={stat.size} />
            ) : (
              <PageLoader fullScreen={false} text="Opening PDF..." />
            )
          ) : isMedia ? (
            stat ? (
              <MediaViewer kind={kind} name={name} absolutePath={stat.absolutePath} size={stat.size} mime={stat.mime} />
            ) : (
              <PageLoader fullScreen={false} text="Opening media..." />
            )
          ) : isBinaryFallback && stat ? (
            <MediaViewer kind="binary" name={name} absolutePath={stat.absolutePath} size={stat.size} mime={stat.mime} />
          ) : content === null ? (
            <PageLoader fullScreen={false} text="Opening file..." />
          ) : kind === "notebook" && preview ? (
            <NotebookViewer
              source={content}
              fileName={name}
              displayPath={path}
              absolutePath={path}
            />
          ) : kind === "table" && preview ? (
            <TableViewer source={content} fileName={name} />
          ) : kind === "diff" && preview ? (
            <DiffViewer source={content} fileName={name} />
          ) : kind === "log" && preview ? (
            <LogViewer source={content} fileName={name} />
          ) : kind === "har" && preview ? (
            <HarViewer source={content} fileName={name} />
          ) : (kind === "markdown" || kind === "mdx") && preview ? (
            <TranslatableMarkdown source={content} mdx={kind === "mdx"} absolutePath={path} />
          ) : kind === "mermaid" && preview ? (
            <MermaidDiagram code={content} variant="standalone" />
          ) : kind === "jsonl" && preview ? (
            <div className="h-full min-h-0 flex-1 overflow-hidden">
              <JsonlViewer source={content} />
            </div>
          ) : kind === "json" && preview ? (
            <JsonViewer source={content} editable onChange={setContent} />
          ) : (kind === "webpage" || kind === "svg") && preview ? (
            <WebpageViewer source={content} isSvg={kind === "svg"} />
          ) : (
            <CodeMirror
              value={content}
              editable
              theme="none"
              height="100%"
              className="h-full"
              extensions={extensions}
              basicSetup={{ foldGutter: true, highlightActiveLine: true, autocompletion: false }}
              onChange={setContent}
            />
          )}
        </main>
        </ViewerBarProvider>
      </div>
    </div>
  )
}

"use client"

/**
 * A lightweight viewer for files opened with Agentcity from the OS, with the
 * folder around the file in the sidebar.
 * No city and no WebGL: opening a README should not spin up the 3D renderer.
 */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import CodeMirror, { EditorView, type Extension } from "@uiw/react-codemirror"
import { languages } from "@codemirror/language-data"
import { LanguageDescription } from "@codemirror/language"
import { Button } from "@/components/base/buttons/button"
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/base/context-menu/context-menu"
import { SearchField } from "@/components/base/search-field/search-field"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { editorSyntax } from "@/components/city/editor-pane"
import { getFileKind, hasPreviewMode } from "@/components/city/editor-utils"
import { languageFilenameFor } from "@/components/city/file-language"
import { CopyPathButton, FileFrame } from "@/components/city/file-frame"
import { FileIcon } from "@/components/city/file-icons"
import { FileView } from "@/components/city/file-view"
import { isEditableText, loadFile } from "@/components/city/load-file"
import { PathBar } from "@/components/city/path-bar"
import { RenameDialog } from "@/components/city/rename-dialog"
import { treeRow } from "@/components/city/tree-row"
import { AppIcon } from "@/components/ui/app-icon"
import { EmptyState } from "@/components/ui/empty-state"
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, FolderTreeIcon } from "@/components/ui/icons"
import { PageLoader } from "@/components/ui/loader"
import { SidebarToggle, ThemeToggle, WindowBar, WindowDragArea } from "@/components/window-frame"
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
import { useSettings } from "@/lib/settings"
import { openLocalFileInViewer, renameLocalPath, writeLocalFile } from "@/lib/tauri"
import { cx } from "@/utils/cx"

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
  const kind = getFileKind(path)

  const [content, setContent] = useState<string | null>(null)
  const [savedContent, setSavedContent] = useState<string | null>(null)
  const [stat, setStat] = useState<FileStat | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState(true)
  const [language, setLanguage] = useState<Extension[]>([])
  const sidebarOpen = useSettings((s) => s.sidebarOpen)
  const setSidebarOpen = useSettings((s) => s.setSidebarOpen)
  const [tree, setTree] = useState<OpenedFileTree | null>(null)
  const [treeLoading, setTreeLoading] = useState(false)
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(() => new Set())
  const [filter, setFilter] = useState("")
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const activeItemRef = useRef<HTMLButtonElement | null>(null)
  const treeRootRef = useRef<string | null>(null)
  const isText = isEditableText(kind, stat)
  const loading = content === null && !error

  useEffect(() => {
    let live = true
    setContent(null)
    setSavedContent(null)
    setStat(null)
    setError(null)
    if (!path) return

    loadFile(kind, () => statOpenedFile(path), () => readOpenedFile(path))
      .then((loaded) => {
        if (!live) return
        setStat(loaded.stat)
        setContent(loaded.text)
        setSavedContent(loaded.text)
      })
      .catch((e: Error) => live && setError(e.message))
    return () => {
      live = false
    }
  }, [path, kind])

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

  // Keep the active file visible in the tree when switching files.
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

  // ⌘B / Ctrl+B toggles the sidebar, as on every page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        e.preventDefault()
        setSidebarOpen(!sidebarOpen)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [sidebarOpen, setSidebarOpen])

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

  const requestRename = (node: TreeNode) => {
    if (tree) setPendingRename({ fullPath: joinPath(tree.root, node.path), name: node.name })
  }

  const rename = async (fullPath: string, nextName: string) => {
    const from = fullPath.replace(/\/+$/, "")
    const to = (await renameLocalPath(fullPath, nextName)).replace(/\/+$/, "")
    if (to === from) return
    const nextPath = path === from ? to : path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}` : path
    if (nextPath !== path) {
      await openLocalFileInViewer(nextPath).catch(() => {})
      router.replace(fileViewerHref(nextPath))
      return
    }
    const refreshed = await getOpenedFileTree(path).catch(() => null)
    if (refreshed) setTree(refreshed)
  }

  const save = async () => {
    if (content === null) return
    await writeLocalFile(stat?.absolutePath ?? path, content)
    setSavedContent(content)
  }

  const activeRelative = tree?.activeRelative ?? ""
  const activeFolders = activeRelative.split("/").slice(0, -1)

  /** Shows a folder of the path in the tree; `-1` is the top folder. */
  const revealFolder = (index: number) => {
    setSidebarOpen(true)
    setFilter("")
    setExpanded((prev) => new Set([...prev, ...ancestorDirs(activeRelative).slice(0, index + 1)]))
  }

  const renderNodes = (nodes: TreeNode[], depth = 0): React.ReactNode =>
    nodes.map((node) => {
      const isOpen = !node.isFile && (filter.trim() !== "" || expanded.has(node.path))
      const isActive = node.isFile && node.path === activeRelative
      return (
        <div key={node.path}>
          <ContextMenuTrigger>
            <button
              ref={isActive ? activeItemRef : null}
              type="button"
              aria-expanded={node.isFile ? undefined : isOpen}
              aria-current={isActive ? "page" : undefined}
              onClick={() => (node.isFile ? openTreeFile(node.path) : toggleDir(node))}
              onKeyDown={(e) => {
                if (e.key !== "F2") return
                e.preventDefault()
                requestRename(node)
              }}
              title={node.path}
              style={{ paddingLeft: 8 + depth * 14 }}
              className={cx(treeRow(isActive), "w-[calc(100%-8px)] gap-1 text-left")}
            >
              <span className="flex w-3.5 shrink-0 items-center justify-center text-(--muted)">
                {!node.isFile && <AppIcon icon={isOpen ? ChevronDownIcon : ChevronRightIcon} className="size-3" />}
              </span>
              <FileIcon name={node.name} folder={!node.isFile} expanded={isOpen} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">{node.name}</span>
              {loadingDirs.has(node.path) && <SpinnerGlyph size="xs" />}
            </button>
            <ContextMenu
              aria-label={`${node.name} actions`}
              onAction={(key) => {
                if (key === "open") openTreeFile(node.path)
                else if (key === "rename") requestRename(node)
                else if (key === "copy" && tree) void navigator.clipboard.writeText(joinPath(tree.root, node.path))
              }}
            >
              {node.isFile && <ContextMenuItem id="open">Open</ContextMenuItem>}
              {node.isFile && <ContextMenuSeparator />}
              <ContextMenuItem id="rename" shortcut="F2">Rename…</ContextMenuItem>
              <ContextMenuItem id="copy">Copy path</ContextMenuItem>
            </ContextMenu>
          </ContextMenuTrigger>
          {isOpen && renderNodes(node.children, depth + 1)}
        </div>
      )
    })

  const openButton = (variant: "quiet" | "primary") => (
    <Button
      variant={variant}
      size="small"
      onClick={() => void pickFileToOpen().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))}
      className="text-[13px]"
    >
      Open file
    </Button>
  )

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-(--bg-deep)">
      {pendingRename && (
        <RenameDialog
          key={pendingRename.fullPath}
          name={pendingRename.name}
          onRename={(next) => rename(pendingRename.fullPath, next)}
          onClose={() => setPendingRename(null)}
        />
      )}

      <WindowBar>
        <SidebarToggle shortcut="⌘B" />
        <Button
          variant="quiet"
          size="small"
          iconOnly
          leadingIcon={ChevronLeftIcon}
          title="Back"
          aria-label="Back"
          onClick={() => router.back()}
        />
        <WindowDragArea />
        {path && openButton("quiet")}
        <ThemeToggle />
      </WindowBar>

      <div className="flex min-h-0 flex-1 gap-3 px-2 pb-2">
        {sidebarOpen && (
          <aside aria-label="Files" className="flex w-[264px] shrink-0 flex-col overflow-hidden">
            <div className="flex h-8 shrink-0 items-center gap-0.5 pl-3 pr-1">
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-(--cream)" title={tree?.root}>
                {tree?.rootName ?? "Files"}
              </span>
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
                    className="size-7"
                  />
                  <CopyPathButton path={tree.root} />
                </>
              )}
            </div>
            <SearchField
              aria-label="Filter files"
              placeholder="Filter files"
              size="small"
              value={filter}
              onChange={setFilter}
              className="mx-1 my-1.5"
            />

            <div className="scroll-thin min-h-0 flex-1 overflow-y-auto py-1">
              {rootNode && rootNode.children.length > 0 ? (
                renderNodes(rootNode.children)
              ) : (
                <p className="px-3 py-2 text-[13px] text-(--muted)">
                  {treeLoading ? "Loading files…" : filter ? "No matching files" : "No files here"}
                </p>
              )}
            </div>

            {tree && (
              <p className="shrink-0 px-3 pb-1 pt-2 text-[12px] tabular-nums text-(--dim)">
                {filter
                  ? `${matchCount.toLocaleString()} of ${totalFiles.toLocaleString()} files`
                  : `${totalFiles.toLocaleString()} ${totalFiles === 1 ? "file" : "files"}`}
                {tree.truncated && ". There are more than can be listed."}
              </p>
            )}
          </aside>
        )}

        <main className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg)">
          {!path ? (
            <div className="m-auto">
              <EmptyState title="No file open" description={error ?? "Open a file to read or edit it here."} action={openButton("primary")} />
            </div>
          ) : (
            <FileFrame
              key={path}
              name={name}
              path={path}
              kind={kind}
              loading={loading}
              error={error}
              text={isText ? (content ?? undefined) : undefined}
              dirty={isText && content !== savedContent}
              onSave={isText ? save : undefined}
              preview={isText && hasPreviewMode(kind) ? preview : undefined}
              onPreviewChange={setPreview}
              trail={
                <PathBar
                  rootLabel={tree?.rootName}
                  folders={activeFolders}
                  fileName={name}
                  fullPath={path}
                  onFolderClick={revealFolder}
                  onFileClick={() => revealFolder(activeFolders.length)}
                />
              }
            >
              <FileView
                name={name}
                file={{ path }}
                displayPath={path}
                stat={stat}
                text={content}
                preview={preview}
                onChange={setContent}
              >
                <CodeMirror
                  value={content ?? ""}
                  editable
                  theme="none"
                  height="100%"
                  className="h-full"
                  extensions={extensions}
                  basicSetup={{ foldGutter: true, highlightActiveLine: true, autocompletion: false }}
                  onChange={setContent}
                />
              </FileView>
            </FileFrame>
          )}
        </main>
      </div>
    </div>
  )
}

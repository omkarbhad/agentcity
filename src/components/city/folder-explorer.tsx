"use client"

import { useMemo, useState } from "react"
import { Chip } from "@/components/base/badges/chip"
import { Button } from "@/components/base/buttons/button"
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/base/context-menu/context-menu"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { FileIcon } from "@/components/city/file-icons"
import { PathBar } from "@/components/city/path-bar"
import { AppIcon } from "@/components/ui/app-icon"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  Building2Icon,
  CheckIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  FolderOpenIcon,
  LayoutGridIcon,
  ListIcon,
} from "@/components/ui/icons"
import type { BrowseEntry, BrowseShortcut } from "@/lib/tauri"
import { cx } from "@/utils/cx"

type ViewMode = "list" | "grid"
type SortKey = "name" | "kind" | "size"

export interface FolderExplorerProps {
  folderPath: string
  rootPath: string
  rootLabel: string
  homePath: string
  entries: BrowseEntry[]
  loading: boolean
  error: string | null
  shortcuts: BrowseShortcut[]
  showHidden: boolean
  onToggleHidden: () => void
  onOpenFolder: (dirPath: string) => void
  onOpenRoot: (dirPath: string) => void
  onOpenFile: (filePath: string) => void
  onCreateCity: (dirPath: string) => void
  onRequestRename?: (path: string) => void
  onRequestTrash?: (paths: string[]) => void
  onTogglePinFolder?: (dirPath: string) => void
  pinnedFolders?: string[]
  onSubmitPath: (typed: string) => Promise<string | null>
  checkingCityPath: string | null
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ""
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function fileKindLabel(entry: BrowseEntry): string {
  if (entry.isDir) return ""
  const dot = entry.name.lastIndexOf(".")
  if (dot <= 0 || dot === entry.name.length - 1) return "File"
  const ext = entry.name.slice(dot + 1).toLowerCase()
  const map: Record<string, string> = {
    ts: "TypeScript",
    tsx: "TSX",
    js: "JavaScript",
    jsx: "JSX",
    py: "Python",
    rs: "Rust",
    go: "Go",
    md: "Markdown",
    mdx: "MDX",
    json: "JSON",
    jsonl: "JSONL",
    yaml: "YAML",
    yml: "YAML",
    toml: "TOML",
    pdf: "PDF",
    epub: "EPUB Book",
    safetensors: "Safetensors",
    gguf: "GGUF Model",
    parquet: "Parquet",
    npy: "NumPy Array",
    npz: "NumPy Archive",
    glb: "3D Model",
    gltf: "3D Model",
    stl: "3D Mesh",
    obj: "3D Model",
    ply: "3D Mesh",
    ttf: "Font",
    otf: "Font",
    woff: "Web Font",
    woff2: "Web Font",
    diff: "Diff",
    patch: "Patch",
    log: "Log",
    har: "HAR Trace",
    wasm: "WebAssembly",
    ipynb: "Notebook",
    docx: "Document",
    doc: "Document",
    xlsx: "Spreadsheet",
    csv: "CSV",
    tsv: "TSV",
    zip: "Archive",
    tar: "Archive",
    gz: "Archive",
    tgz: "Archive",
    db: "SQLite",
    sqlite: "SQLite",
    sqlite3: "SQLite",
    html: "HTML",
    css: "CSS",
    svg: "SVG",
    png: "Image",
    jpg: "Image",
    jpeg: "Image",
    webp: "Image",
    gif: "Image",
    mp4: "Video",
    mov: "Video",
    mp3: "Audio",
    wav: "Audio",
    sh: "Shell",
    sql: "SQL",
    txt: "Text",
  }
  return map[ext] ?? ext.toUpperCase()
}

function parentOf(p: string): string | null {
  const clean = p.replace(/\/+$/, "")
  if (!clean || clean === "/") return null
  const idx = clean.lastIndexOf("/")
  if (idx <= 0) return "/"
  return clean.slice(0, idx)
}

export function FolderExplorer({
  folderPath,
  rootPath,
  rootLabel,
  homePath,
  entries,
  loading,
  error,
  shortcuts,
  showHidden,
  onToggleHidden,
  onOpenFolder,
  onOpenRoot,
  onOpenFile,
  onCreateCity,
  onRequestRename,
  onRequestTrash,
  onTogglePinFolder,
  pinnedFolders,
  onSubmitPath,
  checkingCityPath,
}: FolderExplorerProps) {
  const [viewMode, setViewMode] = useState<ViewMode>("list")
  const [sortKey, setSortKey] = useState<SortKey>("name")
  const [sortAsc, setSortAsc] = useState(true)
  const [copiedPath, setCopiedPath] = useState<string | null>(null)

  const visibleEntries = useMemo(() => {
    const filtered = showHidden ? entries : entries.filter((e) => !e.isHidden)
    const mult = sortAsc ? 1 : -1
    return [...filtered].sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
      if (sortKey === "size" && a.size !== b.size) return (a.size - b.size) * mult
      if (sortKey === "kind") {
        const cmp = fileKindLabel(a).localeCompare(fileKindLabel(b))
        if (cmp !== 0) return cmp * mult
      }
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) * mult
    })
  }, [entries, showHidden, sortKey, sortAsc])

  const stats = useMemo(() => {
    let folders = 0
    let files = 0
    let repos = 0
    let totalBytes = 0
    for (const e of visibleEntries) {
      if (e.isDir) {
        folders += 1
        if (e.isRepo) repos += 1
      } else {
        files += 1
        totalBytes += e.size
      }
    }
    return { folders, files, repos, totalBytes }
  }, [visibleEntries])

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc((v) => !v)
    else {
      setSortKey(key)
      setSortAsc(key !== "size")
    }
  }

  const copyPath = (p: string) => {
    void navigator.clipboard.writeText(p).then(() => {
      setCopiedPath(p)
      window.setTimeout(() => setCopiedPath((curr) => (curr === p ? null : curr)), 1400)
    })
  }

  const { crumbRootLabel, crumbFolders, crumbCurrent } = useMemo(() => {
    const normRoot = rootPath.replace(/\/+$/, "")
    const normFolder = folderPath.replace(/\/+$/, "")
    if (!normFolder) return { crumbRootLabel: undefined, crumbFolders: [] as string[], crumbCurrent: rootLabel }
    if (normRoot && normFolder === normRoot) {
      return { crumbRootLabel: undefined, crumbFolders: [] as string[], crumbCurrent: rootLabel }
    }
    if (normRoot && normFolder.startsWith(`${normRoot}/`)) {
      const rel = normFolder.slice(normRoot.length + 1).split("/").filter(Boolean)
      return {
        crumbRootLabel: rootLabel,
        crumbFolders: rel.slice(0, -1),
        crumbCurrent: rel[rel.length - 1] ?? rootLabel,
      }
    }
    const parts = normFolder.split("/").filter(Boolean)
    return {
      crumbRootLabel: "/",
      crumbFolders: parts.slice(0, -1),
      crumbCurrent: parts[parts.length - 1] ?? "/",
    }
  }, [folderPath, rootPath, rootLabel])

  const upDir = parentOf(folderPath)
  const displayFolder =
    homePath && folderPath.startsWith(homePath) ? `~${folderPath.slice(homePath.length)}` : folderPath

  const handleBreadcrumbClick = (index: number) => {
    const normRoot = rootPath.replace(/\/+$/, "")
    const normFolder = folderPath.replace(/\/+$/, "")
    if (normRoot && normFolder.startsWith(`${normRoot}/`)) {
      if (index < 0) onOpenFolder(normRoot)
      else onOpenFolder(`${normRoot}/${crumbFolders.slice(0, index + 1).join("/")}`)
      return
    }
    if (index < 0) onOpenFolder("/")
    else onOpenFolder(`/${crumbFolders.slice(0, index + 1).join("/")}`)
  }

  const SortIcon = sortAsc ? ArrowUpIcon : ArrowDownIcon

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background-primary-default">
      {/* Single clean top bar */}
      <div className="flex min-h-10 shrink-0 items-center gap-2 border-b border-separator-border px-3 py-1.5">
        <Button
          variant="quiet"
          size="xs"
          iconOnly
          leadingIcon={ArrowUpIcon}
          disabled={!upDir}
          onClick={() => upDir && onOpenFolder(upDir)}
          title={upDir ? `Up to ${upDir}` : "At root"}
          aria-label="Go to parent folder"
          className="size-7 shrink-0"
        />

        <div className="min-w-0 flex-1">
          <PathBar
            rootLabel={crumbRootLabel}
            folders={crumbFolders}
            fileName={crumbCurrent}
            fullPath={folderPath}
            onFolderClick={handleBreadcrumbClick}
            onSubmitPath={onSubmitPath}
          />
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={showHidden ? EyeIcon : EyeOffIcon}
            onClick={onToggleHidden}
            title={showHidden ? "Hide dotfiles" : "Show dotfiles"}
            aria-label={showHidden ? "Hide dotfiles" : "Show dotfiles"}
            aria-pressed={showHidden}
            className="size-7"
          />

          <SegmentedControl
            aria-label="Folder view layout"
            variant="solid"
            selectedKeys={new Set([viewMode])}
            onSelectionChange={(keys) => {
              const next = [...keys][0] as ViewMode | undefined
              if (next) setViewMode(next)
            }}
            className="h-7 p-0.5"
          >
            <SegmentedControlItem id="list" aria-label="List view" className="h-6 px-2">
              <AppIcon icon={ListIcon} className="size-3.5" />
            </SegmentedControlItem>
            <SegmentedControlItem id="grid" aria-label="Grid view" className="h-6 px-2">
              <AppIcon icon={LayoutGridIcon} className="size-3.5" />
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
      </div>

      {/* Main file list / grid */}
      <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex h-48 items-center justify-center gap-2 text-body-medium text-text-tertiary">
            <SpinnerGlyph size="sm" />
            Loading folder…
          </div>
        ) : error ? (
          <div className="flex h-48 flex-col items-center justify-center gap-2 px-6 text-center">
            <p className="text-body-medium text-(--sev-high)">{error}</p>
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="flex h-48 flex-col items-center justify-center gap-1.5 text-center">
            <AppIcon icon={FolderOpenIcon} className="size-7 text-foreground-icon-tertiary" />
            <p className="text-body-medium text-text-secondary">This folder is empty</p>
            {!showHidden && entries.length > 0 && (
              <Button variant="quiet" size="xs" onClick={onToggleHidden} className="mt-1">
                Show {entries.length} hidden {entries.length === 1 ? "item" : "items"}
              </Button>
            )}
          </div>
        ) : viewMode === "list" ? (
          <div className="mx-auto w-full px-3 py-1.5">
            {/* Subtle column header */}
            <div className="grid grid-cols-[minmax(0,1fr)_104px_80px_64px] items-center gap-3 border-b border-separator-border px-2.5 pb-1.5 pt-1 text-[11px] font-medium text-text-tertiary">
              <Button
                variant="quiet"
                size="xs"
                onClick={() => toggleSort("name")}
                className="-ml-1.5 h-6 justify-start gap-1 px-1.5 text-[11px] font-medium text-text-tertiary hover:text-text-primary"
              >
                Name
                {sortKey === "name" && <AppIcon icon={SortIcon} className="size-3" />}
              </Button>
              <Button
                variant="quiet"
                size="xs"
                onClick={() => toggleSort("kind")}
                className="-ml-1.5 h-6 justify-start gap-1 px-1.5 text-[11px] font-medium text-text-tertiary hover:text-text-primary"
              >
                Kind
                {sortKey === "kind" && <AppIcon icon={SortIcon} className="size-3" />}
              </Button>
              <Button
                variant="quiet"
                size="xs"
                onClick={() => toggleSort("size")}
                className="-mr-1.5 h-6 justify-end gap-1 px-1.5 text-[11px] font-medium text-text-tertiary hover:text-text-primary"
              >
                Size
                {sortKey === "size" && <AppIcon icon={SortIcon} className="size-3" />}
              </Button>
              <span className="sr-only">Actions</span>
            </div>

            <div className="py-1">
              {visibleEntries.map((entry) => {
                const kind = fileKindLabel(entry)
                const sizeText = entry.isDir ? "" : formatBytes(entry.size)
                const isCopied = copiedPath === entry.path
                return (
                  <ContextMenuTrigger key={entry.path}>
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => (entry.isDir ? onOpenFolder(entry.path) : onOpenFile(entry.path))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault()
                          if (entry.isDir) onOpenFolder(entry.path)
                          else onOpenFile(entry.path)
                        }
                      }}
                      title={entry.path}
                      className="group grid h-8.5 cursor-pointer grid-cols-[minmax(0,1fr)_104px_80px_64px] items-center gap-3 rounded-2lg px-2.5 text-[13px] transition-colors hover:bg-background-primary-hover focus-visible:bg-background-primary-hover focus-visible:outline-none"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <FileIcon name={entry.name} folder={entry.isDir} className="!size-4 shrink-0" />
                        <span
                          className={cx(
                            "truncate",
                            entry.isDir
                              ? "font-medium text-text-primary"
                              : "text-text-secondary group-hover:text-text-primary",
                          )}
                        >
                          {entry.name}
                        </span>
                        {entry.isRepo ? (
                          <Chip variant="caption" color="blue" className="py-0 text-[10px]">
                            Git
                          </Chip>
                        ) : null}
                      </div>

                      <span className="truncate text-[12px] text-text-tertiary">{kind}</span>

                      <span className="whitespace-nowrap text-right text-[11.5px] tabular-nums text-text-tertiary">
                        {sizeText}
                      </span>

                      <div className="flex items-center justify-end gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                        {entry.isDir && (
                          <Button
                            variant="quiet"
                            size="xs"
                            iconOnly
                            leadingIcon={Building2Icon}
                            disabled={checkingCityPath !== null}
                            onClick={(e) => {
                              e.stopPropagation()
                              onCreateCity(entry.path)
                            }}
                            title={`Create 3D City from ${entry.name}`}
                            aria-label={`Create 3D City from ${entry.name}`}
                            className="size-6 text-primary"
                          />
                        )}
                        <Button
                          variant="quiet"
                          size="xs"
                          iconOnly
                          leadingIcon={isCopied ? CheckIcon : CopyIcon}
                          onClick={(e) => {
                            e.stopPropagation()
                            copyPath(entry.path)
                          }}
                          title="Copy path"
                          aria-label={`Copy path for ${entry.name}`}
                          className={cx("size-6", isCopied && "text-(--sev-ok)")}
                        />
                      </div>
                    </div>

                    <ContextMenu
                      aria-label={`${entry.name} actions`}
                      onAction={(key) => {
                        if (key === "open") {
                          if (entry.isDir) onOpenFolder(entry.path)
                          else onOpenFile(entry.path)
                        } else if (key === "pin") {
                          onTogglePinFolder?.(entry.path)
                        } else if (key === "city") {
                          onCreateCity(entry.path)
                        } else if (key === "rename") {
                          onRequestRename?.(entry.path)
                        } else if (key === "copy") {
                          copyPath(entry.path)
                        } else if (key === "trash") {
                          onRequestTrash?.([entry.path])
                        }
                      }}
                    >
                      <ContextMenuItem id="open">{entry.isDir ? "Open folder" : "Open in viewer"}</ContextMenuItem>
                      {entry.isDir && onTogglePinFolder ? (
                        <ContextMenuItem id="pin">
                          {pinnedFolders?.includes(entry.path) ? "Remove from Favorites" : "Pin to Favorites"}
                        </ContextMenuItem>
                      ) : null}
                      {entry.isDir ? <ContextMenuItem id="city">Create City from folder</ContextMenuItem> : null}
                      <ContextMenuSeparator />
                      {onRequestRename ? <ContextMenuItem id="rename">Rename…</ContextMenuItem> : null}
                      <ContextMenuItem id="copy">Copy path</ContextMenuItem>
                      {onRequestTrash ? (
                        <ContextMenuItem id="trash" variant="danger">
                          Move to Trash
                        </ContextMenuItem>
                      ) : null}
                    </ContextMenu>
                  </ContextMenuTrigger>
                )
              })}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-2 p-3.5">
            {visibleEntries.map((entry) => {
              const kind = fileKindLabel(entry)
              const sizeText = entry.isDir ? "" : formatBytes(entry.size)
              const subtitle = [kind, sizeText].filter(Boolean).join(" · ")
              return (
                <ContextMenuTrigger key={entry.path}>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => (entry.isDir ? onOpenFolder(entry.path) : onOpenFile(entry.path))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault()
                        if (entry.isDir) onOpenFolder(entry.path)
                        else onOpenFile(entry.path)
                      }
                    }}
                    title={entry.path}
                    className="group relative flex cursor-pointer flex-col items-center gap-2 rounded-2xl border border-transparent p-3 text-center transition-colors hover:border-separator-border hover:bg-background-secondary-default focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:outline-none"
                  >
                    <div className="relative flex size-12 items-center justify-center rounded-2xl bg-background-secondary-default transition-colors group-hover:bg-background-tertiary-default">
                      <FileIcon name={entry.name} folder={entry.isDir} className="!size-7" />
                      {entry.isRepo ? (
                        <Chip variant="caption" color="blue" className="absolute -right-2 -top-1.5 py-0 text-[9.5px]">
                          Git
                        </Chip>
                      ) : null}
                    </div>
                    <div className="min-w-0 w-full">
                      <p className="truncate text-[12.5px] font-medium text-text-primary">{entry.name}</p>
                      {subtitle ? (
                        <p className="mt-0.5 truncate text-[11px] tabular-nums text-text-tertiary">{subtitle}</p>
                      ) : null}
                    </div>
                  </div>

                  <ContextMenu
                    aria-label={`${entry.name} actions`}
                    onAction={(key) => {
                      if (key === "open") {
                        if (entry.isDir) onOpenFolder(entry.path)
                        else onOpenFile(entry.path)
                      } else if (key === "pin") {
                        onTogglePinFolder?.(entry.path)
                      } else if (key === "city") {
                        onCreateCity(entry.path)
                      } else if (key === "rename") {
                        onRequestRename?.(entry.path)
                      } else if (key === "copy") {
                        copyPath(entry.path)
                      } else if (key === "trash") {
                        onRequestTrash?.([entry.path])
                      }
                    }}
                  >
                    <ContextMenuItem id="open">{entry.isDir ? "Open folder" : "Open in viewer"}</ContextMenuItem>
                    {entry.isDir && onTogglePinFolder ? (
                      <ContextMenuItem id="pin">
                        {pinnedFolders?.includes(entry.path) ? "Remove from Favorites" : "Pin to Favorites"}
                      </ContextMenuItem>
                    ) : null}
                    {entry.isDir ? <ContextMenuItem id="city">Create City from folder</ContextMenuItem> : null}
                    <ContextMenuSeparator />
                    {onRequestRename ? <ContextMenuItem id="rename">Rename…</ContextMenuItem> : null}
                    <ContextMenuItem id="copy">Copy path</ContextMenuItem>
                    {onRequestTrash ? (
                      <ContextMenuItem id="trash" variant="danger">
                        Move to Trash
                      </ContextMenuItem>
                    ) : null}
                  </ContextMenu>
                </ContextMenuTrigger>
              )
            })}
          </div>
        )}
      </div>

      {/* Quiet Finder-style status footer */}
      <div className="flex min-h-8.5 shrink-0 items-center justify-between gap-3 border-t border-separator-border px-3.5 py-1.5 text-[11.5px] text-text-tertiary">
        <div className="flex min-w-0 items-center gap-2 tabular-nums">
          <span>
            {stats.folders} {stats.folders === 1 ? "folder" : "folders"}
          </span>
          <span aria-hidden>·</span>
          <span>
            {stats.files} {stats.files === 1 ? "file" : "files"}
          </span>
          {stats.totalBytes > 0 && (
            <>
              <span aria-hidden>·</span>
              <span className="">{formatBytes(stats.totalBytes)}</span>
            </>
          )}
        </div>

        <Button
          variant="quiet"
          size="xs"
          onClick={() => copyPath(folderPath)}
          title={`Click to copy ${folderPath}`}
          className="h-6 max-w-[45%] truncate px-1.5 text-[11px] font-normal text-text-tertiary hover:text-text-primary"
        >
          {copiedPath === folderPath ? "Copied" : displayFolder}
        </Button>
      </div>
    </div>
  )
}

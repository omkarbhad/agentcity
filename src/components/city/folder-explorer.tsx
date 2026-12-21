"use client"

import { useEffect, useMemo, useState, type ReactNode } from "react"
import { DropdownMenu } from "radix-ui"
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
import { SearchField } from "@/components/base/search-field/search-field"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { FileIcon } from "@/components/city/file-icons"
import { PathBar } from "@/components/city/path-bar"
import { AppIcon } from "@/components/ui/app-icon"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  Building2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  FolderOpenIcon,
  LayoutGridIcon,
  ListFilterIcon,
  ListIcon,
} from "@/components/ui/icons"
import type { BrowseEntry, BrowseShortcut } from "@/lib/tauri"
import { cx } from "@/utils/cx"
import { DROP_HIGHLIGHT, useDragMove } from "./drag-move"

type ViewMode = "list" | "grid"
type SortKey = "name" | "kind" | "size"
type GroupBy = "none" | "kind" | "size" | "name"

export const BROWSE_VIEW_MODE_KEY = "codecity:browse-view-mode"

type StorageLike = Pick<Storage, "getItem" | "setItem">

export function readStoredViewMode(storage?: StorageLike): ViewMode {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined)
    const raw = store?.getItem(BROWSE_VIEW_MODE_KEY)
    return raw === "grid" || raw === "list" ? raw : "list"
  } catch {
    return "list"
  }
}

export function writeStoredViewMode(mode: ViewMode, storage?: StorageLike): void {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined)
    store?.setItem(BROWSE_VIEW_MODE_KEY, mode)
  } catch {
    // Ignore storage quota/access errors.
  }
}

/** Finder-style kinds, in the order groups and filter chips appear. */
const KIND_CATEGORIES = [
  "Folders",
  "Code",
  "Documents",
  "Images",
  "Audio & Video",
  "Data",
  "Archives",
  "3D & Models",
  "Fonts",
  "Other",
] as const
type KindCategory = (typeof KIND_CATEGORIES)[number]

const EXT_CATEGORY: Record<string, KindCategory> = {}
const register = (category: KindCategory, exts: string) => {
  for (const ext of exts.split(" ")) EXT_CATEGORY[ext] = category
}
register(
  "Code",
  "ts tsx js jsx mjs cjs py rs go java kt swift c h cc cpp hpp cs rb php lua sh bash zsh fish sql html css scss sass less vue svelte astro dart scala ex exs erl hs ml clj r jl zig nim wasm",
)
register("Documents", "md mdx txt rtf pdf doc docx odt pages epub tex rst org key ppt pptx")
register("Images", "png jpg jpeg gif webp avif bmp ico tif tiff heic svg psd")
register("Audio & Video", "mp3 wav flac aac ogg m4a mp4 mov mkv webm avi m4v")
register("Data", "json jsonl ndjson yaml yml toml xml csv tsv xls xlsx parquet db sqlite sqlite3 npy npz har log ipynb ini env lock")
register("Archives", "zip tar gz tgz bz2 xz 7z rar dmg iso")
register("3D & Models", "glb gltf obj stl ply fbx usdz safetensors gguf onnx pt pth ckpt bin")
register("Fonts", "ttf otf woff woff2")

function kindCategory(entry: BrowseEntry): KindCategory {
  if (entry.isDir) return "Folders"
  const dot = entry.name.lastIndexOf(".")
  if (dot <= 0) return "Other"
  return EXT_CATEGORY[entry.name.slice(dot + 1).toLowerCase()] ?? "Other"
}

const SIZE_GROUPS = [
  { label: "Folders", test: (e: BrowseEntry) => e.isDir },
  { label: "Huge (over 1 GB)", test: (e: BrowseEntry) => e.size >= 1024 ** 3 },
  { label: "Large (100 MB – 1 GB)", test: (e: BrowseEntry) => e.size >= 100 * 1024 ** 2 },
  { label: "Medium (1 – 100 MB)", test: (e: BrowseEntry) => e.size >= 1024 ** 2 },
  { label: "Small (100 KB – 1 MB)", test: (e: BrowseEntry) => e.size >= 100 * 1024 },
  { label: "Tiny (under 100 KB)", test: (e: BrowseEntry) => e.size > 0 },
  { label: "Empty", test: () => true },
]

const GROUP_BY_LABEL: Record<GroupBy, string> = { none: "None", kind: "Kind", size: "Size", name: "Name" }

interface EntryGroup {
  key: string
  label: string
  entries: BrowseEntry[]
}

function groupEntries(entries: BrowseEntry[], groupBy: GroupBy): EntryGroup[] {
  if (groupBy === "none") return [{ key: "all", label: "", entries }]
  const buckets = new Map<string, BrowseEntry[]>()
  const keyOf = (e: BrowseEntry): string => {
    if (groupBy === "kind") return kindCategory(e)
    if (groupBy === "size") return SIZE_GROUPS.find((g) => g.test(e))!.label
    const first = e.name.replace(/^\./, "").charAt(0).toUpperCase()
    return /[A-Z]/.test(first) ? first : "#"
  }
  for (const e of entries) {
    const key = keyOf(e)
    const list = buckets.get(key)
    if (list) list.push(e)
    else buckets.set(key, [e])
  }
  const order: string[] =
    groupBy === "kind"
      ? [...KIND_CATEGORIES]
      : groupBy === "size"
        ? SIZE_GROUPS.map((g) => g.label)
        : [...buckets.keys()].sort((a, b) => (a === "#" ? 1 : b === "#" ? -1 : a.localeCompare(b)))
  return order.filter((k) => buckets.has(k)).map((k) => ({ key: k, label: k, entries: buckets.get(k)! }))
}

/** Collapsible Finder-style group header; renders children bare when not grouping. */
function GroupSection({
  group,
  grouped,
  collapsed,
  onToggle,
  children,
}: {
  group: EntryGroup
  grouped: boolean
  collapsed: boolean
  onToggle: () => void
  children: ReactNode
}) {
  if (!grouped) return <>{children}</>
  return (
    <section className="pb-1">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        className="sticky top-0 z-10 flex h-7 w-full cursor-pointer items-center gap-1.5 border-b border-separator-border bg-background-primary-default px-1.5 text-left text-[11.5px] font-semibold text-text-secondary hover:text-text-primary"
      >
        <AppIcon icon={collapsed ? ChevronRightIcon : ChevronDownIcon} className="size-3 text-text-tertiary" />
        {group.label}
        <span className="font-normal tabular-nums text-text-tertiary">{group.entries.length}</span>
      </button>
      {!collapsed && <div className="pt-1">{children}</div>}
    </section>
  )
}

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
  /** Drag and drop: move items into a folder. */
  onMovePaths?: (paths: string[], destDir: string) => void
  onTogglePinFolder?: (dirPath: string) => void
  pinnedFolders?: string[]
  onSubmitPath: (typed: string) => Promise<string | null>
  checkingCityPath: string | null
  initialViewMode?: ViewMode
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
  onMovePaths,
  onTogglePinFolder,
  pinnedFolders,
  onSubmitPath,
  checkingCityPath,
  initialViewMode,
}: FolderExplorerProps) {
  const drag = useDragMove(onMovePaths)
  const [viewMode, setViewMode] = useState<ViewMode>(initialViewMode ?? "list")

  useEffect(() => {
    if (initialViewMode) return
    setViewMode(readStoredViewMode())
  }, [initialViewMode])

  const changeViewMode = (mode: ViewMode) => {
    setViewMode(mode)
    writeStoredViewMode(mode)
  }
  const [sortKey, setSortKey] = useState<SortKey>("name")
  const [sortAsc, setSortAsc] = useState(true)
  const [copiedPath, setCopiedPath] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [kindFilter, setKindFilter] = useState<KindCategory | "all">("all")
  const [groupBy, setGroupBy] = useState<GroupBy>("none")
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())

  const toggleGroup = (key: string) =>
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  // Kinds present in this folder (before the kind filter), for the filter chips.
  const shownEntries = useMemo(() => (showHidden ? entries : entries.filter((e) => !e.isHidden)), [entries, showHidden])
  const kindCounts = useMemo(() => {
    const counts = new Map<KindCategory, number>()
    for (const e of shownEntries) counts.set(kindCategory(e), (counts.get(kindCategory(e)) ?? 0) + 1)
    return KIND_CATEGORIES.filter((k) => counts.has(k)).map((k) => ({ kind: k, count: counts.get(k)! }))
  }, [shownEntries])
  const activeKind = kindFilter !== "all" && kindCounts.some((k) => k.kind === kindFilter) ? kindFilter : "all"
  const isFiltering = query.trim() !== "" || activeKind !== "all"

  const visibleEntries = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const filtered = shownEntries.filter(
      (e) =>
        (activeKind === "all" || kindCategory(e) === activeKind) &&
        (!needle || e.name.toLowerCase().includes(needle)),
    )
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
  }, [shownEntries, query, activeKind, sortKey, sortAsc])

  const groups = useMemo(() => groupEntries(visibleEntries, groupBy), [visibleEntries, groupBy])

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

  const renderRow = (entry: BrowseEntry) => {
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
          {...drag.source(() => [entry.path])}
          {...(entry.isDir ? drag.target(entry.path) : {})}
          className={cx(
            "group grid h-8.5 cursor-pointer grid-cols-[minmax(0,1fr)_104px_80px_64px] items-center gap-3 rounded-2lg px-2.5 text-[13px] transition-[transform,opacity,background-color,box-shadow] duration-150 ease-out hover:bg-background-primary-hover focus-visible:bg-background-primary-hover focus-visible:outline-none",
            drag.isDragging(entry.path) && "scale-[0.98] opacity-45",
            drag.over === entry.path && DROP_HIGHLIGHT,
          )}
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
  }

  const renderTile = (entry: BrowseEntry) => {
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
          {...drag.source(() => [entry.path])}
          {...(entry.isDir ? drag.target(entry.path) : {})}
          className={cx(
            "group relative flex cursor-pointer flex-col items-center gap-2 rounded-2lg border border-transparent p-3 text-center transition-[transform,opacity,background-color,box-shadow] duration-150 ease-out hover:border-separator-border hover:bg-background-secondary-default focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:outline-none",
            drag.isDragging(entry.path) && "scale-[0.97] opacity-45",
            drag.over === entry.path && DROP_HIGHLIGHT,
          )}
        >
          <div className="flex size-12 items-center justify-center">
            <FileIcon name={entry.name} folder={entry.isDir} className="!size-11 shrink-0" />
          </div>
          <div className="w-full min-w-0">
            <div className="flex min-w-0 items-center justify-center gap-1">
              <p className="truncate text-[12.5px] font-medium text-text-primary">{entry.name}</p>
              {entry.isRepo ? (
                <Chip variant="caption" color="blue" className="shrink-0 py-0 text-[9.5px]">
                  Git
                </Chip>
              ) : null}
            </div>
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
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background-primary-default">
      {/* Single unified header bar */}
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-separator-border px-3">
        <Button
          variant="quiet"
          size="xs"
          iconOnly
          leadingIcon={ArrowUpIcon}
          disabled={!upDir}
          onClick={() => upDir && onOpenFolder(upDir)}
          {...(upDir ? drag.target(upDir) : {})}
          title={upDir ? `Up to ${upDir}` : "At root"}
          aria-label="Go to parent folder"
          className={cx("size-7 shrink-0", upDir && drag.over === upDir && DROP_HIGHLIGHT)}
        />

        <div className="min-w-0 flex-1">
          <PathBar
            rootLabel={crumbRootLabel}
            folders={crumbFolders}
            fileName={crumbCurrent}
            fullPath={folderPath}
            currentIsFolder
            onFolderClick={handleBreadcrumbClick}
            onSubmitPath={onSubmitPath}
          />
        </div>

        <SearchField
          aria-label="Filter this folder"
          placeholder="Filter by name"
          size="small"
          shape="pill"
          value={query}
          onChange={setQuery}
          className="w-[160px] shrink-0"
          fieldClassName="!h-7 !text-[12px]"
        />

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

          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button
                variant="quiet"
                size="xs"
                leadingIcon={ListFilterIcon}
                className="h-7 shrink-0 gap-1 px-2 text-[12px] font-normal text-text-secondary data-[state=open]:bg-background-primary-hover"
              >
                {groupBy === "none" ? "Group" : `Group: ${GROUP_BY_LABEL[groupBy]}`}
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                sideOffset={6}
                className="z-50 min-w-[170px] rounded-[12px] border border-(--border-pixel) bg-(--bg) p-1 shadow-(--shadow-lg) outline-none"
              >
                <DropdownMenu.Label className="px-2 pb-1 pt-1.5 text-[11px] font-medium text-(--muted)">Group by</DropdownMenu.Label>
                <DropdownMenu.RadioGroup value={groupBy} onValueChange={(v) => setGroupBy(v as GroupBy)}>
                  {(Object.keys(GROUP_BY_LABEL) as GroupBy[]).map((g) => (
                    <DropdownMenu.RadioItem
                      key={g}
                      value={g}
                      className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[12.5px] text-(--cream-dark) outline-none data-[highlighted]:bg-(--bg-raised) data-[highlighted]:text-(--cream)"
                    >
                      <span className="flex size-3.5 items-center justify-center">
                        <DropdownMenu.ItemIndicator>
                          <AppIcon icon={CheckIcon} className="size-3.5 text-primary" />
                        </DropdownMenu.ItemIndicator>
                      </span>
                      {GROUP_BY_LABEL[g]}
                    </DropdownMenu.RadioItem>
                  ))}
                </DropdownMenu.RadioGroup>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>

          <SegmentedControl
            aria-label="Folder view layout"
            variant="solid"
            selectedKeys={new Set([viewMode])}
            onSelectionChange={(keys) => {
              const next = [...keys][0] as ViewMode | undefined
              if (next) changeViewMode(next)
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
        {kindCounts.length > 1 && (
          <div className="no-scrollbar flex items-center gap-1 overflow-x-auto px-3 pt-2.5 pb-1" role="group" aria-label="Filter by kind">
            {[{ kind: "all" as const, count: shownEntries.length }, ...kindCounts].map(({ kind, count }) => {
              const selected = activeKind === kind
              return (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setKindFilter(selected && kind !== "all" ? "all" : kind)}
                  className={cx(
                    "flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[11.5px] transition-colors",
                    selected
                      ? "border-border-button-hover bg-background-tertiary-default text-text-primary"
                      : "border-transparent text-text-secondary hover:bg-background-primary-hover hover:text-text-primary",
                  )}
                >
                  {kind === "all" ? "All" : kind}
                  <span className="tabular-nums text-text-tertiary">{count}</span>
                </button>
              )
            })}
          </div>
        )}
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
            <p className="text-body-medium text-text-secondary">
              {isFiltering ? "Nothing here matches the filter" : "This folder is empty"}
            </p>
            {isFiltering ? (
              <Button
                variant="quiet"
                size="xs"
                onClick={() => {
                  setQuery("")
                  setKindFilter("all")
                }}
                className="mt-1"
              >
                Clear filter
              </Button>
            ) : !showHidden && entries.length > 0 && (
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

            <div {...drag.target(folderPath)} className={cx("min-h-24 py-1", drag.over === folderPath && DROP_HIGHLIGHT)}>
              {groups.map((group) => (
                <GroupSection key={group.key} group={group} grouped={groupBy !== "none"} collapsed={collapsedGroups.has(group.key)} onToggle={() => toggleGroup(group.key)}>
                  {group.entries.map(renderRow)}
                </GroupSection>
              ))}
            </div>
          </div>
        ) : (
          <div {...drag.target(folderPath)} className={cx("flex min-h-32 flex-col gap-1 p-3.5", drag.over === folderPath && DROP_HIGHLIGHT)}>
            {groups.map((group) => (
              <GroupSection key={group.key} group={group} grouped={groupBy !== "none"} collapsed={collapsedGroups.has(group.key)} onToggle={() => toggleGroup(group.key)}>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-2">{group.entries.map(renderTile)}</div>
              </GroupSection>
            ))}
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

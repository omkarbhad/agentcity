"use client"

import { useEffect, useMemo, useState, type ReactNode } from "react"
import { DropdownMenu } from "radix-ui"
import { Button } from "@/components/base/buttons/button"
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/base/context-menu/context-menu"
import { MENU_DIVIDER, MENU_LABEL, MENU_PANEL, MENU_ROW } from "@/components/base/dropdown/menu-styles"
import { SearchField } from "@/components/base/search-field/search-field"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { AppIcon } from "@/components/ui/app-icon"
import { EmptyState } from "@/components/ui/empty-state"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  Building2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  LayoutGridIcon,
  ListIcon,
} from "@/components/ui/icons"
import type { BrowseEntry } from "@/lib/tauri"
import { cx } from "@/utils/cx"
import { DROP_HIGHLIGHT, useDragMove } from "./drag-move"
import { CopyPathButton } from "./file-frame"
import { FileIcon } from "./file-icons"
import { PathBar } from "./path-bar"
import { ROW_TOOL } from "./tree-row"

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

/** Finder-style kinds, in the order the groups and the menu show them. */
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

const GROUP_BY_LABEL: Record<GroupBy, string> = { none: "No groups", kind: "By kind", size: "By size", name: "By name" }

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

/** The columns of the list and its header. */
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_120px_72px] items-center gap-3 px-3"

/** A group under a heading that folds it; without grouping, just its items. */
function GroupSection({
  group,
  grouped,
  collapsed,
  belowColumns,
  onToggle,
  children,
}: {
  group: EntryGroup
  grouped: boolean
  collapsed: boolean
  /** The names of the columns stay on top, so the heading stops under them. */
  belowColumns: boolean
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
        className={cx("sticky z-10 flex h-8 w-full cursor-pointer items-center gap-1.5 bg-(--bg-deep) px-3 text-left text-[13px] text-(--muted) hover:text-(--cream)", belowColumns ? "top-8" : "top-0")}
      >
        <AppIcon icon={collapsed ? ChevronRightIcon : ChevronDownIcon} className="size-3" />
        {group.label}
        <span className="tabular-nums text-(--dim)">{group.entries.length}</span>
      </button>
      {!collapsed && children}
    </section>
  )
}

export interface FolderExplorerProps {
  folderPath: string
  homePath: string
  entries: BrowseEntry[]
  loading: boolean
  error: string | null
  showHidden: boolean
  onToggleHidden: () => void
  onOpenFolder: (dirPath: string) => void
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
  if (entry.isDir) return "Folder"
  if (entry.name === ".env" || entry.name.startsWith(".env.")) return "Environment"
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
  homePath,
  entries,
  loading,
  error,
  showHidden,
  onToggleHidden,
  onOpenFolder,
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

  // The kinds of file in this folder, for the menu that picks one.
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
    let totalBytes = 0
    for (const e of visibleEntries) {
      if (e.isDir) {
        folders += 1
      } else {
        files += 1
        totalBytes += e.size
      }
    }
    return { folders, files, totalBytes }
  }, [visibleEntries])

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc((v) => !v)
    else {
      setSortKey(key)
      setSortAsc(key !== "size")
    }
  }

  // The trail starts at the home folder, or at the disk for a path outside it.
  const home = homePath.replace(/\/+$/, "")
  const inHome = home !== "" && (folderPath === home || folderPath.startsWith(`${home}/`))
  const trailRoot = inHome ? home : ""
  const trail = folderPath.slice(trailRoot.length).split("/").filter(Boolean)
  const trailRootLabel = inHome ? "Home" : "/"

  const upDir = parentOf(folderPath)

  const handleBreadcrumbClick = (index: number) =>
    onOpenFolder([trailRoot, ...trail.slice(0, index + 1)].join("/") || "/")

  const open = (entry: BrowseEntry) => (entry.isDir ? onOpenFolder(entry.path) : onOpenFile(entry.path))

  /** What a row and a tile have in common: open, drag, drop and the menu under the pointer. */
  const renderEntry = (entry: BrowseEntry, className: string, children: ReactNode) => (
    <ContextMenuTrigger key={entry.path}>
      <div
        role="button"
        tabIndex={0}
        onClick={() => open(entry)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return
          e.preventDefault()
          open(entry)
        }}
        title={entry.path}
        {...drag.source(() => [entry.path])}
        {...(entry.isDir ? drag.target(entry.path) : {})}
        className={cx(
          "group cursor-pointer transition-colors duration-100 hover:bg-(--hover)",
          className,
          drag.isDragging(entry.path) && "opacity-45",
          drag.over === entry.path && DROP_HIGHLIGHT,
        )}
      >
        {children}
      </div>

      <ContextMenu
        aria-label={`${entry.name} actions`}
        onAction={(key) => {
          if (key === "open") open(entry)
          else if (key === "pin") onTogglePinFolder?.(entry.path)
          else if (key === "city") onCreateCity(entry.path)
          else if (key === "rename") onRequestRename?.(entry.path)
          else if (key === "copy") void navigator.clipboard.writeText(entry.path)
          else if (key === "trash") onRequestTrash?.([entry.path])
        }}
      >
        <ContextMenuItem id="open">{entry.isDir ? "Open folder" : "Open in viewer"}</ContextMenuItem>
        {entry.isDir && <ContextMenuItem id="city">Build a city from it</ContextMenuItem>}
        {entry.isDir && onTogglePinFolder && (
          <ContextMenuItem id="pin">{pinnedFolders?.includes(entry.path) ? "Unpin" : "Pin"}</ContextMenuItem>
        )}
        <ContextMenuSeparator />
        {onRequestRename && <ContextMenuItem id="rename">Rename…</ContextMenuItem>}
        <ContextMenuItem id="copy">Copy path</ContextMenuItem>
        {onRequestTrash && (
          <ContextMenuItem id="trash" variant="danger">
            Move to Trash
          </ContextMenuItem>
        )}
      </ContextMenu>
    </ContextMenuTrigger>
  )

  const cityButton = (entry: BrowseEntry, className?: string) =>
    entry.isDir && (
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
        title={`Build a city from ${entry.name}`}
        aria-label={`Build a city from ${entry.name}`}
        className={cx("size-6", ROW_TOOL, className)}
      />
    )

  const renderRow = (entry: BrowseEntry) =>
    renderEntry(
      entry,
      cx(COLUMNS, "h-9 rounded-[10px] text-[13px]"),
      <>
        <span className="flex min-w-0 items-center gap-2.5">
          <FileIcon name={entry.name} folder={entry.isDir} className="!size-[18px] shrink-0" />
          <span className="truncate text-(--cream)">{entry.name}</span>
          {entry.isRepo && <span className="shrink-0 text-[12px] text-(--dim)">Git</span>}
          <span className="ml-auto flex shrink-0 items-center">
            {cityButton(entry)}
            <CopyPathButton path={entry.path} className={cx("size-6", ROW_TOOL)} />
          </span>
        </span>
        <span className="truncate text-(--muted)">{fileKindLabel(entry)}</span>
        <span className="text-right tabular-nums text-(--muted)">{entry.isDir ? "" : formatBytes(entry.size)}</span>
      </>,
    )

  const renderTile = (entry: BrowseEntry) =>
    renderEntry(
      entry,
      "relative flex flex-col items-center gap-3 rounded-[18px] px-3 pt-5 pb-3.5 text-center",
      <>
        <FileIcon name={entry.name} folder={entry.isDir} className="!size-14 shrink-0" />
        <span className="w-full min-w-0">
          <span className="block truncate text-[13px] text-(--cream)">{entry.name}</span>
          <span className="mt-0.5 flex h-4 justify-center gap-2 text-[12px] tabular-nums text-(--dim)">
            {entry.isRepo && <span>Git</span>}
            {!entry.isDir && <span className="truncate">{fileKindLabel(entry)}</span>}
            {!entry.isDir && <span className="shrink-0">{formatBytes(entry.size)}</span>}
          </span>
        </span>
        {cityButton(entry, "absolute top-2 right-2")}
      </>,
    )

  const listed = groups.map((group) => (
    <GroupSection
      key={group.key}
      group={group}
      grouped={groupBy !== "none"}
      collapsed={collapsedGroups.has(group.key)}
      belowColumns={viewMode === "list"}
      onToggle={() => toggleGroup(group.key)}
    >
      {viewMode === "list" ? (
        group.entries.map(renderRow)
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(148px,1fr))] gap-1">{group.entries.map(renderTile)}</div>
      )}
    </GroupSection>
  ))

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-4 pt-3 pb-1">
        <div className="flex min-w-0 flex-1 basis-60 items-center gap-1">
          <Button
            variant="quiet"
            size="small"
            iconOnly
            leadingIcon={ArrowUpIcon}
            disabled={!upDir}
            onClick={() => upDir && onOpenFolder(upDir)}
            {...(upDir ? drag.target(upDir) : {})}
            title={upDir ? `Up to ${upDir}` : "This is the top folder"}
            aria-label="Go to parent folder"
            className={cx("shrink-0", upDir && drag.over === upDir && DROP_HIGHLIGHT)}
          />
          <PathBar
            title
            rootLabel={trail.length > 0 ? trailRootLabel : undefined}
            folders={trail.slice(0, -1)}
            fileName={trail[trail.length - 1] ?? trailRootLabel}
            fullPath={folderPath}
            currentIsFolder
            onFolderClick={handleBreadcrumbClick}
            onSubmitPath={onSubmitPath}
          />
          <p className="hidden shrink-0 gap-4 pt-1 pl-3 text-[13px] tabular-nums text-(--dim) @[1000px]:flex">
            {stats.folders > 0 && <span>{stats.folders.toLocaleString()} {stats.folders === 1 ? "folder" : "folders"}</span>}
            {stats.files > 0 && <span>{stats.files.toLocaleString()} {stats.files === 1 ? "file" : "files"}</span>}
            {stats.totalBytes > 0 && <span>{formatBytes(stats.totalBytes)}</span>}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <SearchField
            aria-label="Filter this folder"
            placeholder="Filter"
            size="small"
            value={query}
            onChange={setQuery}
            className="w-36 shrink-0"
          />

          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button variant="quiet" size="small" title="What is listed, and how" className="data-[state=open]:bg-(--selected)">
                {activeKind === "all" ? "View" : activeKind}
                <AppIcon icon={ChevronDownIcon} className="size-3 text-(--muted)" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="end" sideOffset={6} className={MENU_PANEL}>
                <DropdownMenu.RadioGroup aria-label="Group items" value={groupBy} onValueChange={(v) => setGroupBy(v as GroupBy)}>
                  {(Object.keys(GROUP_BY_LABEL) as GroupBy[]).map((g) => (
                    <MenuRadio key={g} value={g} label={GROUP_BY_LABEL[g]} />
                  ))}
                </DropdownMenu.RadioGroup>
                {kindCounts.length > 1 && (
                  <>
                    <DropdownMenu.Separator className={MENU_DIVIDER} />
                    <DropdownMenu.Label className={MENU_LABEL}>Show only</DropdownMenu.Label>
                    <DropdownMenu.RadioGroup
                      aria-label="Filter by kind"
                      value={activeKind}
                      onValueChange={(v) => setKindFilter(v as KindCategory | "all")}
                    >
                      <MenuRadio value="all" label="Everything" count={shownEntries.length} />
                      {kindCounts.map(({ kind, count }) => (
                        <MenuRadio key={kind} value={kind} label={kind} count={count} />
                      ))}
                    </DropdownMenu.RadioGroup>
                  </>
                )}
                <DropdownMenu.Separator className={MENU_DIVIDER} />
                <DropdownMenu.Item onSelect={onToggleHidden} className={MENU_ROW}>
                  {showHidden ? "Hide hidden files" : "Show hidden files"}
                </DropdownMenu.Item>
                <DropdownMenu.Item onSelect={() => void navigator.clipboard.writeText(folderPath)} className={MENU_ROW}>
                  Copy path of this folder
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>

          <SegmentedControl
            aria-label="Folder layout"
            selectedKeys={new Set([viewMode])}
            onSelectionChange={(keys) => {
              const next = [...keys][0] as ViewMode | undefined
              if (next) changeViewMode(next)
            }}
            className="shrink-0"
          >
            <SegmentedControlItem id="grid" aria-label="Grid" className="h-7 px-2.5">
              <AppIcon icon={LayoutGridIcon} className="size-3.5" active={viewMode === "grid"} />
            </SegmentedControlItem>
            <SegmentedControlItem id="list" aria-label="List" className="h-7 px-2.5">
              <AppIcon icon={ListIcon} className="size-3.5" />
            </SegmentedControlItem>
          </SegmentedControl>

          <Button size="small" disabled={checkingCityPath !== null} onClick={() => onCreateCity(folderPath)} title={`Build a city from ${folderPath}`}>
            {checkingCityPath ? "Starting" : "Build city"}
          </Button>
        </div>
      </header>

      <div className="scroll-thin flex min-h-0 flex-1 flex-col overflow-y-auto">
        {loading ? (
          <p className="m-auto flex items-center gap-2 text-[13px] text-(--muted)">
            <SpinnerGlyph size="sm" />
            Loading folder…
          </p>
        ) : error ? (
          <div className="m-auto">
            <EmptyState tone="danger" title="This folder cannot be opened" description={error} />
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="m-auto">
            <EmptyState
              title={isFiltering ? "Nothing here matches" : "This folder is empty"}
              action={
                isFiltering ? (
                  <Button
                    variant="secondary"
                    size="small"
                    onClick={() => {
                      setQuery("")
                      setKindFilter("all")
                    }}
                  >
                    Show everything
                  </Button>
                ) : (
                  !showHidden &&
                  entries.length > 0 && (
                    <Button variant="secondary" size="small" onClick={onToggleHidden}>
                      Show {entries.length} hidden {entries.length === 1 ? "item" : "items"}
                    </Button>
                  )
                )
              }
            />
          </div>
        ) : (
          <div {...drag.target(folderPath)} className={cx("flex-1 px-4 pb-6", drag.over === folderPath && DROP_HIGHLIGHT)}>
            {viewMode === "list" && (
              <div className={cx(COLUMNS, "sticky top-0 z-20 h-8 bg-(--bg-deep) text-[12px] text-(--dim)")}>
                {(["name", "kind", "size"] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => toggleSort(key)}
                    title={`Sort by ${key}`}
                    className={cx(
                      "flex cursor-pointer items-center gap-1 capitalize transition-colors hover:text-(--cream)",
                      key === "size" && "justify-end",
                      sortKey === key && "text-(--cream-dark)",
                    )}
                  >
                    {key}
                    {sortKey === key && <AppIcon icon={sortAsc ? ArrowUpIcon : ArrowDownIcon} className="size-3" />}
                  </button>
                ))}
              </div>
            )}
            {listed}
          </div>
        )}
      </div>
    </div>
  )
}

function MenuRadio({ value, label, count }: { value: string; label: string; count?: number }) {
  return (
    <DropdownMenu.RadioItem value={value} className={MENU_ROW}>
      <span className="flex-1">{label}</span>
      {count !== undefined && <span className="tabular-nums text-(--dim)">{count.toLocaleString()}</span>}
      <span className="flex size-4 items-center justify-center">
        <DropdownMenu.ItemIndicator>
          <AppIcon icon={CheckIcon} className="size-3.5" />
        </DropdownMenu.ItemIndicator>
      </span>
    </DropdownMenu.RadioItem>
  )
}

"use client"

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { DropdownMenu } from "radix-ui"
import { Button } from "@/components/base/buttons/button"
import { ContextMenuTrigger } from "@/components/base/context-menu/context-menu"
import { MENU_DIVIDER, MENU_PANEL, MENU_ROW } from "@/components/base/dropdown/menu-styles"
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
  FolderPlusIcon,
  LayoutGridIcon,
  ListIcon,
} from "@/components/ui/icons"
import {
  fileKindLabel,
  GROUP_LABEL,
  groupEntries,
  KIND_CATEGORIES,
  kindCategory,
  orderBy,
  SORT_LABEL,
  sortEntries,
  startsAscending,
  type EntryGroup,
  type GroupBy,
  type KindCategory,
  type SortKey,
} from "@/lib/file-order"
import { useFileSelection } from "@/lib/file-selection"
import { fileCommand, shortcutLabel } from "@/lib/file-shortcuts"
import { isTypingTarget } from "@/lib/keyboard"
import { useSettings } from "@/lib/settings"
import type { BrowseEntry } from "@/lib/tauri"
import { cx } from "@/utils/cx"
import { DROP_HIGHLIGHT, useDragMove } from "./drag-move"
import { CopyPathButton } from "./file-frame"
import { FileIcon } from "./file-icons"
import { LocalFileMenu, RenameField, runFileCommand, type FileActions } from "./local-files"
import { PathBar } from "./path-bar"
import { JOINED, ROW_TOOL } from "./tree-row"
import { useMarquee } from "./use-marquee"

type ViewMode = "list" | "grid"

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

/** The columns of the list and its header; a narrow window keeps the name and the size. */
const COLUMNS =
  "grid grid-cols-[minmax(0,1fr)_72px] items-center gap-4 px-3 @[640px]:grid-cols-[minmax(0,1fr)_136px_72px_112px]"
const WIDE_ONLY = "hidden @[640px]:block"
const COLUMN_KEYS: SortKey[] = ["name", "modified", "size", "kind"]

/** A group under a heading that folds it; without grouping, just its items. */
function GroupSection({
  group,
  collapsed,
  belowColumns,
  onToggle,
  children,
}: {
  group: EntryGroup
  collapsed: boolean
  /** The names of the columns stay on top, so the heading stops under them. */
  belowColumns: boolean
  onToggle: () => void
  children: ReactNode
}) {
  if (!group.label) return <>{children}</>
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
  actions: FileActions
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

const time = (date: Date) => date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })

function formatDate(ms: number): string {
  if (ms <= 0) return ""
  const date = new Date(ms)
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86_400_000)
  if (days === 0) return `Today, ${time(date)}`
  if (days === 1) return `Yesterday, ${time(date)}`
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
}

function parentOf(p: string): string | null {
  const clean = p.replace(/\/+$/, "")
  if (!clean || clean === "/") return null
  const idx = clean.lastIndexOf("/")
  if (idx <= 0) return "/"
  return clean.slice(0, idx)
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`

/** The nearest item above or below in a grid or a list, by where they are on the page. */
function verticalNeighbour(items: HTMLElement[], from: HTMLElement, down: boolean): HTMLElement | null {
  const start = from.getBoundingClientRect()
  let best: { el: HTMLElement; rows: number; aside: number } | null = null
  for (const el of items) {
    const r = el.getBoundingClientRect()
    const rows = down ? r.top - start.top : start.top - r.top
    if (rows < 4) continue
    const aside = Math.abs(r.left - start.left)
    if (!best || rows < best.rows - 4 || (rows < best.rows + 4 && aside < best.aside)) best = { el, rows, aside }
  }
  return best?.el ?? null
}

/** The files of one folder, to work with as in the file manager of the system. */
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
  actions,
  onSubmitPath,
  checkingCityPath,
  initialViewMode,
}: FolderExplorerProps) {
  const drag = useDragMove(actions.transfer)
  const order = useSettings((s) => s.fileOrder)
  const setOrder = useSettings((s) => s.setFileOrder)
  const groupBy = useSettings((s) => s.fileGroups)
  const setGroupBy = useSettings((s) => s.setFileGroups)
  const [viewMode, setViewMode] = useState<ViewMode>(initialViewMode ?? "list")
  const [query, setQuery] = useState("")
  const [kindFilter, setKindFilter] = useState<KindCategory | "all">("all")
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())
  const [renaming, setRenaming] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  /** Where the arrow keys go on from. */
  const cursor = useRef<string | null>(null)
  const typed = useRef({ text: "", at: 0 })

  useEffect(() => {
    if (initialViewMode) return
    setViewMode(readStoredViewMode())
  }, [initialViewMode])

  const changeViewMode = (mode: ViewMode) => {
    setViewMode(mode)
    writeStoredViewMode(mode)
  }

  const toggleGroup = (key: string) =>
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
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
    return sortEntries(
      shownEntries.filter(
        (e) => (activeKind === "all" || kindCategory(e) === activeKind) && (!needle || e.name.toLowerCase().includes(needle)),
      ),
      order,
    )
  }, [shownEntries, query, activeKind, order])
  const groups = useMemo(() => groupEntries(visibleEntries, groupBy), [visibleEntries, groupBy])

  // What is on the page from top to bottom; a folded group has nothing to select.
  const listed = useMemo(() => groups.flatMap((g) => (collapsedGroups.has(g.key) ? [] : g.entries)), [groups, collapsedGroups])
  const paths = useMemo(() => listed.map((e) => e.path), [listed])
  const selection = useFileSelection(paths)
  const selected = useMemo(() => listed.filter((e) => selection.paths.has(e.path)), [listed, selection.paths])
  const selectedPaths = useMemo(() => selected.map((e) => e.path), [selected])
  const { clear, set } = selection

  useEffect(() => {
    clear()
    setRenaming(null)
    setQuery("")
    cursor.current = null
    listRef.current?.scrollTo({ top: 0 })
  }, [folderPath, clear])

  const summary = useMemo(() => {
    const of = selected.length > 0 ? selected : visibleEntries
    const folders = of.filter((e) => e.isDir).length
    const bytes = formatBytes(of.reduce((sum, e) => sum + e.size, 0))
    const parts =
      selected.length > 0
        ? [`${selected.length.toLocaleString()} of ${visibleEntries.length.toLocaleString()} selected`]
        : [
            ...(folders > 0 ? [plural(folders, "folder")] : []),
            ...(of.length > folders ? [plural(of.length - folders, "file")] : []),
          ]
    return bytes ? [...parts, bytes] : parts
  }, [selected, visibleEntries])

  // The trail starts at the home folder, or at the disk for a path outside it.
  const home = homePath.replace(/\/+$/, "")
  const inHome = home !== "" && (folderPath === home || folderPath.startsWith(`${home}/`))
  const trailRoot = inHome ? home : ""
  const trail = folderPath.slice(trailRoot.length).split("/").filter(Boolean)
  const trailRootLabel = inHome ? "Home" : "/"
  const upDir = parentOf(folderPath)

  const handleBreadcrumbClick = (index: number) =>
    onOpenFolder([trailRoot, ...trail.slice(0, index + 1)].join("/") || "/")

  /** One folder is entered. Of several items only the files open, a dozen at most. */
  const open = (items: BrowseEntry[]) => {
    if (items.length === 1 && items[0].isDir) onOpenFolder(items[0].path)
    else for (const item of items.filter((i) => !i.isDir).slice(0, 12)) onOpenFile(item.path)
  }

  const goTo = (path: string, range = false) => {
    cursor.current = path
    selection.click(path, { range })
    listRef.current?.querySelector(`[data-entry="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "nearest" })
  }

  const newFolder = async (dir: string) => {
    const path = await actions.newFolder(dir)
    if (!path || dir !== folderPath) return
    set([path], path)
    cursor.current = path
    setRenaming(path)
    requestAnimationFrame(() => listRef.current?.querySelector(`[data-entry="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "nearest" }))
  }

  const marquee = useMarquee(
    listRef,
    (touched, add) => set(add ? [...selection.paths, ...touched] : touched, touched[0] ?? null),
    clear,
  )

  // Keys work wherever the focus is on this page, as long as nothing else has a use for them.
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || loading) return
    const target = e.target instanceof Element ? e.target : null
    if (target?.closest("input, textarea, [contenteditable=true], [role=tree], [role=menu]")) return
    if (document.querySelector("[role=dialog], [role=menu]")) return

    const command = fileCommand(e)
    if (command) {
      if (command === "copy" && window.getSelection()?.toString()) return
      if (command === "selectAll") selection.all()
      else if (command === "clear") clear()
      else if (command === "newFolder") void newFolder(folderPath)
      else if (command === "rename") selected.length === 1 && setRenaming(selected[0].path)
      else if (command === "open") open(selected)
      else if (command === "up") upDir && onOpenFolder(upDir)
      else if (!runFileCommand(command, actions, selectedPaths, folderPath)) return
      e.preventDefault()
      return
    }
    if (isTypingTarget(e) || target?.closest("button, a, [role=radio]")) return

    if (e.key === "Enter" || e.key === " ") {
      if (selected.length === 0) return
      e.preventDefault()
      // As in the Finder: Return names the file, the space bar shows it.
      if (e.key === "Enter" && selected.length === 1 && /mac/i.test(navigator.platform)) setRenaming(selected[0].path)
      else open(selected)
      return
    }
    if (/^(Arrow|Home$|End$)/.test(e.key)) {
      if (paths.length === 0) return
      e.preventDefault()
      const at = cursor.current ? paths.indexOf(cursor.current) : -1
      const back = e.key === "ArrowUp" || e.key === "ArrowLeft"
      let next: string | undefined
      if (e.key === "Home") next = paths[0]
      else if (e.key === "End") next = paths[paths.length - 1]
      else if (at < 0) next = back ? paths[paths.length - 1] : paths[0]
      else if (viewMode === "list" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) return
      else if (viewMode === "list" || e.key === "ArrowLeft" || e.key === "ArrowRight") next = paths[at + (back ? -1 : 1)]
      else {
        const items = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-entry]") ?? [])]
        const from = items.find((el) => el.dataset.entry === cursor.current)
        next = from && verticalNeighbour(items, from, !back)?.dataset.entry
      }
      if (next) goTo(next, e.shiftKey)
      return
    }
    // Typing the start of a name goes to it.
    if (/^[\p{L}\p{N}._-]$/u.test(e.key)) {
      const now = Date.now()
      typed.current = { text: (now - typed.current.at < 800 ? typed.current.text : "") + e.key.toLowerCase(), at: now }
      const match = listed.find((entry) => entry.name.toLowerCase().startsWith(typed.current.text))
      if (match) goTo(match.path)
    }
  }
  const latestOnKey = useRef(onKey)
  latestOnKey.current = onKey
  useEffect(() => {
    const listener = (e: KeyboardEvent) => latestOnKey.current(e)
    window.addEventListener("keydown", listener)
    return () => window.removeEventListener("keydown", listener)
  }, [])

  /** What a row and a tile have in common: select, open, drag, drop and the name. */
  const renderEntry = (entry: BrowseEntry, className: string, children: ReactNode) => {
    const isSelected = selection.paths.has(entry.path)
    const isCut = actions.clipboard?.mode === "cut" && actions.clipboard.paths.includes(entry.path)
    return (
      <div
        key={entry.path}
        role="option"
        aria-selected={isSelected}
        data-entry={entry.path}
        title={entry.path}
        onClick={(e) => {
          cursor.current = entry.path
          selection.click(entry.path, { toggle: e.metaKey || e.ctrlKey, range: e.shiftKey })
        }}
        onDoubleClick={(e) => {
          if (!e.metaKey && !e.ctrlKey && !e.shiftKey) open([entry])
        }}
        {...(renaming === entry.path ? {} : drag.source(() => (isSelected ? selectedPaths : [entry.path])))}
        {...(entry.isDir ? drag.target(entry.path) : {})}
        className={cx(
          "group scroll-mt-16 cursor-default select-none",
          isSelected ? "bg-(--selected)" : "hover:bg-(--hover)",
          className,
          (isCut || drag.isDragging(entry.path)) && "opacity-45",
          drag.over === entry.path && DROP_HIGHLIGHT,
        )}
      >
        {children}
      </div>
    )
  }

  const nameOf = (entry: BrowseEntry, className: string) =>
    renaming === entry.path ? (
      <RenameField name={entry.name} onRename={(name) => actions.rename(entry.path, name)} onClose={() => setRenaming(null)} />
    ) : (
      <span className={cx("truncate text-(--cream)", className)}>{entry.name}</span>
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
          actions.createCity(entry.path)
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        title={`Build a city from ${entry.name}`}
        aria-label={`Build a city from ${entry.name}`}
        className={cx("size-6", ROW_TOOL, className)}
      />
    )

  const renderRow = (entry: BrowseEntry) =>
    renderEntry(
      entry,
      cx(COLUMNS, "h-9 rounded-[10px] text-[13px]", selection.paths.has(entry.path) && JOINED),
      <>
        <span className="flex min-w-0 items-center gap-2.5">
          <FileIcon name={entry.name} folder={entry.isDir} className="!size-[18px] shrink-0" />
          {nameOf(entry, "")}
          {entry.isRepo && <span className="shrink-0 text-[12px] text-(--dim)">Git</span>}
          <span className="ml-auto flex shrink-0 items-center" onDoubleClick={(e) => e.stopPropagation()}>
            {cityButton(entry)}
            <CopyPathButton path={entry.path} className={cx("size-6", ROW_TOOL)} />
          </span>
        </span>
        <span className={cx("truncate tabular-nums text-(--muted)", WIDE_ONLY)}>{formatDate(entry.modified)}</span>
        <span className="text-right tabular-nums text-(--muted)">{entry.isDir ? "" : formatBytes(entry.size)}</span>
        <span className={cx("truncate text-(--muted)", WIDE_ONLY)}>{fileKindLabel(entry)}</span>
      </>,
    )

  const renderTile = (entry: BrowseEntry) =>
    renderEntry(
      entry,
      "relative flex flex-col items-center gap-3 rounded-[18px] px-3 pt-5 pb-3.5 text-center",
      <>
        <FileIcon name={entry.name} folder={entry.isDir} className="!size-14 shrink-0" />
        <span className="w-full min-w-0">
          <span className="flex justify-center text-[13px]">{nameOf(entry, "block")}</span>
          <span className="mt-0.5 flex h-4 justify-center gap-2 text-[12px] tabular-nums text-(--dim)">
            {entry.isRepo && <span>Git</span>}
            {!entry.isDir && <span className="truncate">{fileKindLabel(entry)}</span>}
            {!entry.isDir && <span className="shrink-0">{formatBytes(entry.size)}</span>}
          </span>
        </span>
        {cityButton(entry, "absolute top-2 right-2")}
      </>,
    )

  const sections = groups.map((group) => (
    <GroupSection
      key={group.key}
      group={group}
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

  const waiting = actions.clipboard?.paths.length ?? 0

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

          <Button
            variant="quiet"
            size="small"
            iconOnly
            leadingIcon={FolderPlusIcon}
            onClick={() => void newFolder(folderPath)}
            title={`New folder (${shortcutLabel("newFolder")})`}
            aria-label="New folder"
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
                <SubMenu label="Sort by" value={SORT_LABEL[order.sort]}>
                  <DropdownMenu.RadioGroup
                    value={order.sort}
                    onValueChange={(key) => setOrder({ ...order, sort: key as SortKey, ascending: startsAscending(key as SortKey) })}
                  >
                    {COLUMN_KEYS.map((key) => <MenuRadio key={key} value={key} label={SORT_LABEL[key]} />)}
                  </DropdownMenu.RadioGroup>
                  <DropdownMenu.Separator className={MENU_DIVIDER} />
                  <DropdownMenu.RadioGroup
                    value={String(order.ascending)}
                    onValueChange={(up) => setOrder({ ...order, ascending: up === "true" })}
                  >
                    <MenuRadio value="true" label="Ascending" />
                    <MenuRadio value="false" label="Descending" />
                  </DropdownMenu.RadioGroup>
                </SubMenu>
                <SubMenu label="Group by" value={GROUP_LABEL[groupBy]}>
                  <DropdownMenu.RadioGroup value={groupBy} onValueChange={(v) => setGroupBy(v as GroupBy)}>
                    {(Object.keys(GROUP_LABEL) as GroupBy[]).map((g) => <MenuRadio key={g} value={g} label={GROUP_LABEL[g]} />)}
                  </DropdownMenu.RadioGroup>
                </SubMenu>
                {kindCounts.length > 1 && (
                  <SubMenu label="Show only" value={activeKind === "all" ? "Everything" : activeKind}>
                    <DropdownMenu.RadioGroup value={activeKind} onValueChange={(v) => setKindFilter(v as KindCategory | "all")}>
                      <MenuRadio value="all" label="Everything" count={shownEntries.length} />
                      {kindCounts.map(({ kind, count }) => <MenuRadio key={kind} value={kind} label={kind} count={count} />)}
                    </DropdownMenu.RadioGroup>
                  </SubMenu>
                )}
                <DropdownMenu.Separator className={MENU_DIVIDER} />
                <DropdownMenu.CheckboxItem
                  checked={order.foldersFirst}
                  onCheckedChange={(on) => setOrder({ ...order, foldersFirst: on === true })}
                  className={MENU_ROW}
                >
                  <span className="flex-1">Folders on top</span>
                  <MenuCheck />
                </DropdownMenu.CheckboxItem>
                <DropdownMenu.CheckboxItem checked={showHidden} onCheckedChange={onToggleHidden} className={MENU_ROW}>
                  <span className="flex-1">Hidden files</span>
                  <MenuCheck />
                </DropdownMenu.CheckboxItem>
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
              <AppIcon icon={LayoutGridIcon} className="size-3.5" />
            </SegmentedControlItem>
            <SegmentedControlItem id="list" aria-label="List" className="h-7 px-2.5">
              <AppIcon icon={ListIcon} className="size-3.5" />
            </SegmentedControlItem>
          </SegmentedControl>

          <Button size="small" disabled={checkingCityPath !== null} onClick={() => actions.createCity(folderPath)} title={`Build a city from ${folderPath}`}>
            {checkingCityPath ? "Starting" : "Build city"}
          </Button>
        </div>
      </header>

      <ContextMenuTrigger isDisabled={loading || Boolean(error)}>
        <div
          ref={listRef}
          onPointerDown={marquee.onPointerDown}
          onContextMenuCapture={(e) => {
            // A menu opened with the keyboard is about what is selected.
            if (e.clientX === 0 && e.clientY === 0) return
            const path = (e.target as Element).closest<HTMLElement>("[data-entry]")?.dataset.entry
            if (!path) clear()
            else if (!selection.paths.has(path)) set([path], path)
          }}
          className="scroll-thin relative flex min-h-0 flex-1 flex-col overflow-y-auto"
        >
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
            <div {...drag.target(folderPath)} className={cx("flex flex-1", drag.over === folderPath && DROP_HIGHLIGHT)}>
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
                          Show {plural(entries.length, "hidden item")}
                        </Button>
                      )
                    )
                  }
                />
              </div>
            </div>
          ) : (
            <div
              {...drag.target(folderPath)}
              role="listbox"
              aria-label={trail[trail.length - 1] ?? trailRootLabel}
              aria-multiselectable="true"
              tabIndex={0}
              className={cx("flex-1 px-4 pb-10 outline-none", drag.over === folderPath && DROP_HIGHLIGHT)}
            >
              {viewMode === "list" && (
                <div role="presentation" className={cx(COLUMNS, "sticky top-0 z-20 h-8 bg-(--bg-deep) text-[12px] text-(--dim)")}>
                  {COLUMN_KEYS.map((key) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setOrder(orderBy(order, key))}
                      title={`Sort by ${SORT_LABEL[key].toLowerCase()}`}
                      className={cx(
                        "cursor-pointer items-center gap-1 transition-colors hover:text-(--cream)",
                        key === "modified" || key === "kind" ? "hidden @[640px]:flex" : "flex",
                        key === "size" && "justify-end",
                        order.sort === key && "text-(--cream-dark)",
                      )}
                    >
                      {SORT_LABEL[key]}
                      {order.sort === key && <AppIcon icon={order.ascending ? ArrowUpIcon : ArrowDownIcon} className="size-3" />}
                    </button>
                  ))}
                </div>
              )}
              {sections}
            </div>
          )}
          {marquee.box && (
            <div aria-hidden className="pointer-events-none absolute z-30 rounded-[4px] bg-(--cream)/10" style={marquee.box} />
          )}
        </div>
        <LocalFileMenu
          targets={selected}
          folder={folderPath}
          actions={actions}
          onOpen={open}
          onRename={setRenaming}
          onNewFolder={(dir) => void newFolder(dir)}
          onSelectAll={selection.all}
        />
      </ContextMenuTrigger>

      <footer className="flex h-10 shrink-0 items-center gap-1 px-4 text-[12px] tabular-nums text-(--dim)">
        <p aria-live="polite" className="mr-auto flex min-w-0 gap-4 truncate pl-3">
          {!loading && !error && summary.map((part) => <span key={part}>{part}</span>)}
        </p>
        {selected.length > 0 && (
          <>
            <Button variant="quiet" size="xs" onClick={() => actions.setClipboard({ mode: "copy", paths: selectedPaths })} title={`Copy (${shortcutLabel("copy")})`}>Copy</Button>
            <Button variant="quiet" size="xs" onClick={() => actions.setClipboard({ mode: "cut", paths: selectedPaths })} title={`Cut (${shortcutLabel("cut")})`}>Cut</Button>
            <Button variant="quiet" size="xs" onClick={() => actions.duplicate(selectedPaths)} title={`Duplicate (${shortcutLabel("duplicate")})`}>Duplicate</Button>
            <Button variant="quiet" size="xs" onClick={() => actions.trash(selectedPaths)} title={`Move to Trash (${shortcutLabel("trash")})`} className="hover:text-(--sev-high)">Move to Trash</Button>
          </>
        )}
        {waiting > 0 && (
          <Button variant="quiet" size="xs" onClick={() => actions.paste(folderPath)} title={`Paste (${shortcutLabel("paste")})`}>
            {actions.clipboard?.mode === "cut" ? "Move" : "Paste"} {plural(waiting, "item")} here
          </Button>
        )}
      </footer>
    </div>
  )
}

function SubMenu({ label, value, children }: { label: string; value: string; children: ReactNode }) {
  return (
    <DropdownMenu.Sub>
      <DropdownMenu.SubTrigger className={cx(MENU_ROW, "data-[state=open]:bg-(--hover)")}>
        <span className="flex-1">{label}</span>
        <span className="pl-6 text-(--dim)">{value}</span>
        <AppIcon icon={ChevronRightIcon} className="size-3 text-(--muted)" />
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal>
        <DropdownMenu.SubContent sideOffset={6} alignOffset={-6} className={MENU_PANEL}>
          {children}
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  )
}

const MenuCheck = () => (
  <span className="flex size-4 items-center justify-center">
    <DropdownMenu.ItemIndicator>
      <AppIcon icon={CheckIcon} className="size-3.5" />
    </DropdownMenu.ItemIndicator>
  </span>
)

function MenuRadio({ value, label, count }: { value: string; label: string; count?: number }) {
  return (
    <DropdownMenu.RadioItem value={value} className={MENU_ROW}>
      <span className="flex-1">{label}</span>
      {count !== undefined && <span className="tabular-nums text-(--dim)">{count.toLocaleString()}</span>}
      <MenuCheck />
    </DropdownMenu.RadioItem>
  )
}

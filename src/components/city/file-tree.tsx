"use client"

import { useMemo, useState, useEffect, useCallback, memo, useRef } from "react"
import { DropdownMenu } from "radix-ui"
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CollapseIcon,
  CopyIcon,
  ExpandIcon,
  EyeOffIcon,
  FileSearchIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  MultiSelectIcon,
  PinIcon,
  Trash2Icon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Counter } from "@/components/base/badges/counter"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { FileIcon } from "./file-icons"
import { compareTreeEntries, getExpandCollapseState, getHiddenItemsSummary, getRootHeaderModel, getRootToggleAction, type FileTreeSortMode, type HiddenItemEntry, type HiddenItemsSummary, type RootHeaderModel, type RootToggleAction } from "./file-tree-helpers"
import { FileContextMenu, FileRowActionsMenu, NewFileButton, NewFolderButton, useFileCapabilities } from "./editor-pane"
import { useEditorStore, type FileGroup } from "./use-editor-store"
import { listProjectDir, type OpenedTreeEntry } from "@/lib/opened-files"
import { useSettings } from "@/lib/settings"
import type { CitySnapshot } from "@/lib/types/city"
import { isPathHidden as isStorePathHidden, useCityStore } from "./use-city-store"
import { getExtension } from "./extension-filter"
import { DROP_HIGHLIGHT, useDragMove } from "./drag-move"

interface FileTreeProps {
  snapshot: CitySnapshot
  selectionSnapshot?: CitySnapshot
  /** Optional root folder display name rendered at the top of the tree. */
  rootName?: string
  /** Repository URL or local path used to lazily expand heavy directories on click. */
  repoUrl?: string
  /** When set, only files matching path or symbol names are listed. */
  filterQuery?: string
  /** Called with the first matching file path when searching (for Enter-to-open). */
  onFirstMatchChange?: (path: string | null) => void
}

interface TreeNode {
  name: string
  path: string
  isFile: boolean
  parsed: boolean
  children: TreeNode[]
  districtColor?: string
  fileCount: number
}

function buildTree(
  snapshot: CitySnapshot,
  hiddenExtensions: Set<string>,
  filterQuery = "",
  lazyEntries: OpenedTreeEntry[] = [],
  sortMode: FileTreeSortMode = "name-asc"
): TreeNode {
  const tokens = filterQuery.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const needle = tokens.join(" ")
  const root: TreeNode = { name: "root", path: "", isFile: false, parsed: false, children: [], fileCount: 0 }

  const colorByDistrict = new Map(snapshot.districts.map((d) => [d.name, d.color]))
  const districtColorMap = new Map<string, string>()
  const symbolIndex = new Map<string, string>()
  const parsedPaths = new Set(snapshot.files.map((file) => file.path))
  for (const file of snapshot.files) {
    const color = colorByDistrict.get(file.district)
    if (color) districtColorMap.set(file.path, color)
    if (tokens.length > 0) {
      const syms = [
        ...file.functions.map((f) => f.name),
        ...file.types.map((t) => t.name),
        ...(file.classes ?? []).map((c) => c.name),
      ]
      if (syms.length > 0) symbolIndex.set(file.path, syms.join(" ").toLowerCase())
    }
  }
  // Every node by its path, so each path segment is a map lookup, not a scan of siblings.
  const nodesByPath = new Map<string, TreeNode>()

  const baseEntries =
    snapshot.sourceTree && snapshot.sourceTree.length > 0
      ? snapshot.sourceTree
      : snapshot.files.map((file) => ({ path: file.path, isFile: true, parsed: true }))

  const entries =
    lazyEntries.length > 0
      ? [
          ...baseEntries,
          ...lazyEntries.map((e) => ({ path: e.path, isFile: e.isFile, parsed: false })),
        ]
      : baseEntries

  for (const entry of entries) {
    if (entry.isFile && hiddenExtensions.has(getExtension(entry.path))) {
      continue
    }
    if (tokens.length > 0) {
      if (!entry.isFile) continue
      const haystack = `${entry.path.toLowerCase()} ${symbolIndex.get(entry.path) ?? ""}`
      if (!tokens.every((tok) => haystack.includes(tok))) {
        continue
      }
    }

    const parts = entry.path.split("/").filter(Boolean)
    let current = root
    let currentPath = ""

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      const isLast = i === parts.length - 1
      currentPath = currentPath ? `${currentPath}/${part}` : part
      const isFile = isLast ? entry.isFile : false

      let child = nodesByPath.get(currentPath)
      if (!child) {
        child = {
          name: part,
          path: currentPath,
          isFile,
          parsed: isFile ? parsedPaths.has(currentPath) || entry.parsed : false,
          children: [],
          districtColor: isFile ? districtColorMap.get(currentPath) : undefined,
          fileCount: 0,
        }
        current.children.push(child)
        nodesByPath.set(currentPath, child)
      } else if (isLast) {
        child.isFile = isFile
        child.parsed = isFile ? parsedPaths.has(currentPath) || entry.parsed : child.parsed
      }
      current = child
    }
  }

  function sortAndCount(node: TreeNode): number {
    if (node.isFile) {
      node.parsed = parsedPaths.has(node.path) || node.parsed
      node.fileCount = 1
      return 1
    }
    node.children.sort((a, b) => compareTreeEntries(a, b, sortMode))
    let total = 0
    for (const child of node.children) {
      total += sortAndCount(child)
    }
    node.fileCount = total
    node.parsed = total > 0
    return total
  }
  sortAndCount(root)

  // Only prune empty folders when filtering by search query or hidden extensions;
  // otherwise keep every folder (including lazy-loaded folders like node_modules/.git) visible.
  if (needle || hiddenExtensions.size > 0) {
    function pruneEmptyFolders(node: TreeNode): boolean {
      if (node.isFile) return true
      node.children = node.children.filter(pruneEmptyFolders)
      node.fileCount = node.children.reduce((total, child) => total + child.fileCount, 0)
      node.parsed = node.fileCount > 0
      return node.children.length > 0
    }
    pruneEmptyFolders(root)
  }

  return root
}

function getAllFolderPaths(node: TreeNode): string[] {
  const paths: string[] = []
  if (!node.isFile && node.path) paths.push(node.path)
  for (const child of node.children) {
    paths.push(...getAllFolderPaths(child))
  }
  return paths
}

function getAncestorPaths(filePath: string): Set<string> {
  const parts = filePath.split("/")
  const paths = new Set<string>()
  for (let i = 1; i < parts.length; i++) {
    paths.add(parts.slice(0, i).join("/"))
  }
  return paths
}

/** One faint vertical line per ancestor level, centred on that level's chevron. */
function IndentGuides({ depth, show }: { depth: number; show: boolean }) {
  if (!show || depth === 0) return null
  return (
    <>
      {Array.from({ length: depth }, (_, i) => (
        <span
          key={i}
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 w-px bg-(--border-pixel)/60"
          style={{ left: 8 + i * 14 + 7 }}
        />
      ))}
    </>
  )
}

const EMPTY_PINNED: string[] = []
const EMPTY_GROUPS: FileGroup[] = []
const ROW_HEIGHT_PX = 28
const VIRTUAL_OVERSCAN = 14

interface FlatTreeRow {
  node: TreeNode
  depth: number
  isExpanded: boolean
}

function flattenTreeRows(
  node: TreeNode,
  expandedFolders: Set<string>,
  isFiltering: boolean
): FlatTreeRow[] {
  const out: FlatTreeRow[] = []
  function walk(n: TreeNode, depth: number) {
    for (const child of n.children) {
      const isExpanded = !child.isFile && (isFiltering || expandedFolders.has(child.path))
      out.push({ node: child, depth, isExpanded })
      if (!child.isFile && isExpanded) {
        walk(child, depth + 1)
      }
    }
  }
  walk(node, 0)
  return out
}

const TreeNodeItem = memo(function TreeNodeItem({
  node,
  depth,
  isExpanded,
  isRowActive,
  isPinned,
  isHidden,
  isInCity,
  selectableIndex,
  isMultiChecked,
  showCheckbox,
  hasOpenTab,
  multiSelectMode,
  isMatch,
  showIndentGuides,
  toggleFolder,
  selectFile,
  openCodeViewer,
  togglePathVisibility,
  onMultiSelectClick,
  onMove,
  getDragPaths,
}: {
  node: TreeNode
  depth: number
  isExpanded: boolean
  isRowActive: boolean
  isPinned: boolean
  isHidden: boolean
  isInCity: boolean
  selectableIndex: number | undefined
  isMultiChecked: boolean
  showCheckbox: boolean
  hasOpenTab: boolean
  multiSelectMode: boolean
  isMatch: boolean
  showIndentGuides: boolean
  toggleFolder: (path: string) => void
  selectFile: (path: string | null, index?: number | null) => void
  openCodeViewer: (path: string) => void
  togglePathVisibility: (path: string) => void
  onMultiSelectClick: (path: string, shiftKey: boolean) => void
  onMove?: (paths: string[], destDir: string) => void
  getDragPaths: (path: string) => string[]
}) {
  // Indent: 8px base + 14px per depth level.
  const indent = depth * 14 + 8
  const drag = useDragMove(onMove)
  const isCut = useEditorStore(
    (s) => s.clipboard?.mode === "cut" && s.clipboard.paths.includes(node.path)
  )

  const checkbox = showCheckbox && (
    <button
      type="button"
      aria-label={isMultiChecked ? `Deselect ${node.name}` : `Select ${node.name}`}
      aria-pressed={isMultiChecked}
      onClick={(e) => {
        e.stopPropagation()
        onMultiSelectClick(node.path, e.shiftKey)
      }}
      className={`flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors ${
        isMultiChecked
          ? "border-primary bg-primary text-primary-foreground"
          : "border-(--border-light) bg-transparent text-transparent hover:border-(--cream-dark)"
      }`}
    >
      <AppIcon icon={CheckIcon} className="size-2.5" />
    </button>
  )

  if (node.isFile) {
    return (
      <FileContextMenu path={node.path} isFile>
      <div
        className={`group relative mx-1.5 flex h-7 cursor-pointer select-none items-center gap-1 rounded-[7px] pr-1.5 text-[12px] outline-none transition-colors duration-100 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-border-focus-ring ${isCut ? "opacity-50 " : ""}${
          isMultiChecked
            ? "bg-primary/12 text-(--cream)"
            : isRowActive
              ? "bg-(--bg-raised) font-medium text-(--cream)"
              : isHidden
                ? "text-(--muted)"
                : isMatch
                  ? "bg-[color-mix(in_srgb,var(--lime)_6%,transparent)] text-primary"
                  : "text-(--cream-dark) hover:bg-(--bg-card) hover:text-(--cream)"
        }`}
        style={{ paddingLeft: indent }}
        role="treeitem"
        tabIndex={0}
        aria-selected={isRowActive}
        title={node.path}
        data-file-path={node.path}
        data-selected-file={isRowActive ? "true" : undefined}
        {...drag.source(() => getDragPaths(node.path))}
        onClick={(e) => {
          e.currentTarget.focus({ preventScroll: true })
          if (e.metaKey || e.ctrlKey || e.shiftKey || multiSelectMode) {
            e.preventDefault()
            onMultiSelectClick(node.path, e.shiftKey)
            return
          }
          if (isInCity) selectFile(node.path, selectableIndex)
          if (hasOpenTab || !isInCity) openCodeViewer(node.path)
        }}
        onDoubleClick={() => {
          if (!multiSelectMode) openCodeViewer(node.path)
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return
          if (e.key === "Enter") {
            e.preventDefault()
            if (multiSelectMode) onMultiSelectClick(node.path, e.shiftKey)
            else openCodeViewer(node.path)
          } else if (e.key === " ") {
            e.preventDefault()
            if (multiSelectMode) onMultiSelectClick(node.path, e.shiftKey)
            else if (isInCity) selectFile(node.path, selectableIndex)
            else openCodeViewer(node.path)
          }
        }}
      >
        {!isRowActive && <IndentGuides depth={depth} show={showIndentGuides} />}
        <span className="w-3.5 shrink-0" aria-hidden="true" />
        {checkbox}
        <FileIcon
          name={node.name}
          color={node.districtColor}
          className={`shrink-0 ${isHidden ? "opacity-30" : ""}`}
        />
        <span className={`min-w-0 flex-1 truncate ${isHidden ? "line-through" : ""}`}>{node.name}</span>
        {isPinned && (
          <AppIcon icon={PinIcon} className="size-3 shrink-0 text-primary" active />
        )}
        <FileRowActionsMenu
          path={node.path}
          name={node.name}
          isFile
          isHidden={isHidden}
          onToggleVisibility={() => togglePathVisibility(node.path)}
        />
      </div>
      </FileContextMenu>
    )
  }

  return (
    <FileContextMenu path={node.path} isFile={false}>
      <div
        className={`group relative mx-1.5 flex h-7 cursor-pointer select-none items-center gap-1 rounded-[7px] pr-1.5 text-[12px] outline-none transition-colors duration-100 focus:bg-(--bg-raised) focus:text-(--cream) focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-border-focus-ring ${
          isMultiChecked
            ? "bg-primary/12 text-(--cream)"
            : isHidden
              ? "text-(--muted)"
              : isMatch
                ? "text-primary"
                : "text-(--cream-dark) hover:bg-(--bg-card) hover:text-(--cream)"
        } ${drag.over === node.path ? DROP_HIGHLIGHT : ""}`}
        style={{ paddingLeft: indent }}
        role="treeitem"
        tabIndex={0}
        aria-expanded={isExpanded}
        aria-selected={isMultiChecked}
        title={node.path}
        data-folder-path={node.path}
        {...drag.source(() => getDragPaths(node.path))}
        {...drag.target(node.path)}
        onClick={(e) => {
          e.currentTarget.focus({ preventScroll: true })
          if (e.metaKey || e.ctrlKey || e.shiftKey) {
            e.preventDefault()
            onMultiSelectClick(node.path, e.shiftKey)
            return
          }
          toggleFolder(node.path)
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            toggleFolder(node.path)
          }
        }}
      >
        <IndentGuides depth={depth} show={showIndentGuides} />
        <span className="flex w-3.5 shrink-0 items-center justify-center text-(--muted) group-hover:text-(--cream-dark)">
          <AppIcon icon={isExpanded ? ChevronDownIcon : ChevronRightIcon} className="size-3" />
        </span>
        {checkbox}
        <FileIcon
          name={node.name}
          folder
          expanded={isExpanded}
          className={`shrink-0 ${isHidden ? "opacity-30" : ""}`}
        />
        <span className={`min-w-0 flex-1 truncate font-medium ${isHidden ? "line-through" : ""}`}>{node.name}</span>
        {node.fileCount > 0 && (
          <span className="pointer-events-none absolute right-2.5 text-[11px] tabular-nums text-(--muted) transition-opacity group-hover:opacity-0 group-focus-within:opacity-0">
            {node.fileCount}
          </span>
        )}
        <FileRowActionsMenu
          path={node.path}
          name={node.name}
          isFile={false}
          isHidden={isHidden}
          onToggleVisibility={() => togglePathVisibility(node.path)}
        />
      </div>
    </FileContextMenu>
  )
})

const rootMenuItem = "flex cursor-pointer select-none items-center gap-2 rounded-md px-2 py-1.5 text-[12px] text-(--cream-dark) outline-none data-[highlighted]:bg-(--bg-raised) data-[highlighted]:text-(--cream) data-[disabled]:pointer-events-none data-[disabled]:opacity-40"

export function FileTreeRootHeader(props: {
  rootName: string; rootExpanded: boolean; hiddenSummary: HiddenItemsSummary; headerModel: RootHeaderModel; toggleAction: RootToggleAction
  multiSelectMode: boolean; multiSelectedCount: number; sortMode?: FileTreeSortMode; onSortModeChange?: (mode: FileTreeSortMode) => void
  hiddenMenuOpen?: boolean; onHiddenMenuOpenChange?: (open: boolean) => void
  onToggleRoot: () => void; onToggleExpandCollapse: () => void; onExpandAll: () => void; onCollapseAll: () => void
  onToggleMultiSelect: () => void; onUnhideItem: (item: HiddenItemEntry) => void; onShowAll: () => void
}) {
  const { rootName, rootExpanded, hiddenSummary, headerModel, toggleAction, multiSelectMode, multiSelectedCount, sortMode = "name-asc", onSortModeChange, hiddenMenuOpen, onHiddenMenuOpenChange, onToggleRoot, onToggleExpandCollapse, onExpandAll, onCollapseAll, onToggleMultiSelect, onUnhideItem, onShowAll } = props
  const toolbarVisibility = headerModel.toolbarSticky ? "opacity-100" : "opacity-0 transition-opacity duration-150 ease-out group-hover:opacity-100 group-focus-within:opacity-100"
  return (
    <div role="treeitem" aria-expanded={rootExpanded} data-root-folder="true" tabIndex={0} onClick={(e) => { e.currentTarget.focus({ preventScroll: true }); onToggleRoot() }} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onToggleRoot() } }} className="group flex h-8 shrink-0 cursor-pointer select-none items-center gap-0.5 border-b border-(--border-pixel) px-2.5 text-[12px] text-(--cream) outline-none transition-colors hover:bg-(--bg-raised)/70 focus:bg-(--bg-raised)/70 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-border-focus-ring">
      <span className="flex w-4 shrink-0 items-center justify-center text-(--muted)"><AppIcon icon={rootExpanded ? ChevronDownIcon : ChevronRightIcon} className="size-3.5" /></span>
      <FileIcon name={rootName} folder expanded={rootExpanded} className="mr-1 shrink-0" />
      <span className="min-w-0 flex-1 truncate font-semibold">{rootName}</span>
      {headerModel.showHiddenBadge && (
        <DropdownMenu.Root open={hiddenMenuOpen} onOpenChange={onHiddenMenuOpenChange}>
          <DropdownMenu.Trigger asChild>
            <Button variant="quiet" size="xs" leadingIcon={EyeOffIcon} aria-label={`Inspect ${hiddenSummary.totalCount} hidden items`} title={`${hiddenSummary.totalCount} hidden`} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} className="h-5 shrink-0 gap-1 rounded-full bg-(--bg-raised) px-1.5 text-[10.5px] font-medium text-(--cream-dark) opacity-100 hover:text-(--cream)">
              <span className="tabular-nums">{hiddenSummary.totalCount}</span>
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="end" sideOffset={4} aria-label="Hidden files and extensions" onClick={(e) => e.stopPropagation()} className="z-50 max-h-64 w-64 overflow-y-auto rounded-[12px] border border-(--border-pixel) bg-(--bg) p-1 shadow-(--shadow-lg) outline-none">
              {hiddenSummary.items.map((item) => (
                <DropdownMenu.Item key={`${item.kind}:${item.value}`} className={rootMenuItem} onSelect={() => onUnhideItem(item)}>
                  <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">{item.label}</span>
                  <span className="shrink-0 text-[11px] text-(--muted)">Unhide</span>
                </DropdownMenu.Item>
              ))}
              <DropdownMenu.Separator className="my-1 h-px bg-(--border-pixel)" />
              <DropdownMenu.Item className={rootMenuItem} onSelect={onShowAll}><span className="flex-1 font-medium text-(--cream)">Show all</span><span className="tabular-nums text-(--muted)">{hiddenSummary.totalCount}</span></DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
      <div className={`flex shrink-0 items-center gap-0.5 transition-opacity ${toolbarVisibility}`} onClick={(e) => e.stopPropagation()}>
        <NewFileButton className="size-5" />
        <NewFolderButton className="size-5" />
        <Button variant="quiet" size="xs" iconOnly leadingIcon={toggleAction.action === "collapse" ? CollapseIcon : ExpandIcon} disabled={toggleAction.disabled} title={toggleAction.title} aria-label={toggleAction.title} onClick={onToggleExpandCollapse} className="size-5 p-0 text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)" />
        <Button variant="quiet" size="xs" iconOnly leadingIcon={MultiSelectIcon} onClick={onToggleMultiSelect} title={multiSelectMode ? "Exit multi-select (Esc)" : "Multi-select files (or ⌘/Shift+Click)"} aria-label={multiSelectMode ? "Exit multi-select" : "Multi-select files"} aria-pressed={multiSelectMode} className={`size-5 p-0 ${multiSelectMode || multiSelectedCount > 0 ? "bg-primary/15 text-primary opacity-100" : "text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)"}`} />
      </div>
      <FileRowActionsMenu path="" name={rootName} isFile={false} isHidden={false} onToggleVisibility={onShowAll} extraItems={
        <>
          <DropdownMenu.Separator className="my-1 h-px bg-(--border-pixel)" />
          <DropdownMenu.Item className={rootMenuItem} disabled={toggleAction.disabled && toggleAction.action === "expand"} onSelect={onExpandAll}>Expand all folders</DropdownMenu.Item>
          <DropdownMenu.Item className={rootMenuItem} onSelect={onCollapseAll}>Collapse all folders</DropdownMenu.Item>
          {onSortModeChange && (
            <>
              <DropdownMenu.Separator className="my-1 h-px bg-(--border-pixel)" />
              <DropdownMenu.Item className={rootMenuItem} onSelect={() => onSortModeChange("name-asc")}><span className="flex-1">Sort: Name A–Z</span>{sortMode === "name-asc" && <AppIcon icon={CheckIcon} className="size-3.5 text-primary" />}</DropdownMenu.Item>
              <DropdownMenu.Item className={rootMenuItem} onSelect={() => onSortModeChange("name-desc")}><span className="flex-1">Sort: Name Z–A</span>{sortMode === "name-desc" && <AppIcon icon={CheckIcon} className="size-3.5 text-primary" />}</DropdownMenu.Item>
              <DropdownMenu.Item className={rootMenuItem} onSelect={() => onSortModeChange("type")}><span className="flex-1">Sort: Type</span>{sortMode === "type" && <AppIcon icon={CheckIcon} className="size-3.5 text-primary" />}</DropdownMenu.Item>
            </>
          )}
          {hiddenSummary.totalCount > 0 && <DropdownMenu.Separator className="my-1 h-px bg-(--border-pixel)" />}
          {hiddenSummary.totalCount > 0 && <DropdownMenu.Item className={rootMenuItem} onSelect={onShowAll}>Show all hidden ({hiddenSummary.totalCount})</DropdownMenu.Item>}
        </>
      } />
    </div>
  )
}

export function FileTree({ snapshot, selectionSnapshot = snapshot, rootName, repoUrl, filterQuery, onFirstMatchChange }: FileTreeProps) {
  const [rootExpanded, setRootExpanded] = useState(true)
  const [hiddenMenuOpen, setHiddenMenuOpen] = useState(false)
  const [sortMode, setSortMode] = useState<FileTreeSortMode>("name-asc")
  const clipboard = useEditorStore((s) => s.clipboard)
  const setClipboard = useEditorStore((s) => s.setClipboard)
  const selectedFile = useCityStore((s) => s.selectedFile)
  const searchQuery = useCityStore((s) => s.searchQuery)
  const hiddenPaths = useCityStore((s) => s.hiddenPaths)
  const hiddenExtensions = useCityStore((s) => s.hiddenExtensions)
  const showAllPaths = useCityStore((s) => s.showAllPaths)
  const togglePathVisibility = useCityStore((s) => s.togglePathVisibility)
  const showAllExtensions = useCityStore((s) => s.showAllExtensions)
  const toggleExtension = useCityStore((s) => s.toggleExtension)
  const selectFile = useCityStore((s) => s.selectFile)
  const openCodeViewer = useCityStore((s) => s.openCodeViewer)
  const openTab = useEditorStore((s) => s.open)
  const togglePin = useEditorStore((s) => s.togglePin)
  const pinPaths = useEditorStore((s) => s.pinPaths)
  const requestDialog = useEditorStore((s) => s.requestDialog)
  const removePathFromGroup = useEditorStore((s) => s.removePathFromGroup)
  const deleteGroup = useEditorStore((s) => s.deleteGroup)
  const pinnedPaths = useEditorStore((s) => s.pinnedByRepo[s.repoUrl] ?? EMPTY_PINNED)
  const fileGroups = useEditorStore((s) => s.groupsByRepo[s.repoUrl] ?? EMPTY_GROUPS)
  const activeTab = useEditorStore((s) => s.active)
  const showIndentGuides = useSettings((s) => s.indentGuides)
  const [pinnedOpen, setPinnedOpen] = useState(true)
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => new Set())
  const { editable } = useFileCapabilities()
  const scrollRef = useRef<HTMLDivElement>(null)
  const treeListRef = useRef<HTMLDivElement>(null)
  const [scrollState, setScrollState] = useState({ scrollTop: 0, viewportHeight: 600, treeOffsetTop: 0 })
  const [lazyEntries, setLazyEntries] = useState<OpenedTreeEntry[]>([])
  const loadedDirsRef = useRef<Set<string>>(new Set())
  const [multiSelectMode, setMultiSelectMode] = useState(false)
  const [multiSelected, setMultiSelected] = useState<Set<string>>(() => new Set())
  const [copiedMulti, setCopiedMulti] = useState(false)
  const anchorPathRef = useRef<string | null>(null)

  const pinnedSet = useMemo(() => new Set(pinnedPaths), [pinnedPaths])
  const hasOpenTab = activeTab !== null
  const activeHighlightPath = activeTab ?? selectedFile
  const showCheckboxes = multiSelectMode || multiSelected.size > 0
  const searchLower = searchQuery.toLowerCase()

  useEffect(() => {
    setLazyEntries([])
    loadedDirsRef.current.clear()
    setMultiSelected(new Set())
    setMultiSelectMode(false)
    anchorPathRef.current = null
  }, [snapshot, repoUrl])

  const tree = useMemo(
    () => buildTree(snapshot, hiddenExtensions, filterQuery, lazyEntries, sortMode),
    [hiddenExtensions, snapshot, filterQuery, lazyEntries, sortMode]
  )
  const isFiltering = !!filterQuery?.trim()
  const selectableFiles = useMemo(() => {
    const files = new Map<string, number>()
    selectionSnapshot.files.forEach((file, index) => files.set(file.path, index))
    return files
  }, [selectionSnapshot.files])
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set<string>())

  const allFolderPaths = useMemo(() => getAllFolderPaths(tree), [tree])

  // Auto-expand parent folders when a file is selected
  useEffect(() => {
    if (selectedFile) {
      const ancestors = getAncestorPaths(selectedFile)
      setExpandedFolders((prev) => {
        const next = new Set(prev)
        let changed = false
        ancestors.forEach((p) => {
          if (!next.has(p)) {
            next.add(p)
            changed = true
          }
        })
        return changed ? next : prev
      })
    }
  }, [selectedFile])

  const treeVisible = rootExpanded || isFiltering || !rootName
  const flatTreeRows = useMemo(
    () => (treeVisible ? flattenTreeRows(tree, expandedFolders, isFiltering) : []),
    [treeVisible, tree, expandedFolders, isFiltering]
  )
  const flatIndexByPath = useMemo(() => {
    const map = new Map<string, number>()
    flatTreeRows.forEach((row, idx) => map.set(row.node.path, idx))
    return map
  }, [flatTreeRows])
  const flatIndexByPathRef = useRef(flatIndexByPath)
  flatIndexByPathRef.current = flatIndexByPath

  useEffect(() => {
    const container = scrollRef.current
    if (!container) return
    let rafId = 0
    const sync = () => {
      const nextTop = container.scrollTop
      const nextHeight = container.clientHeight
      const nextOffset = treeListRef.current?.offsetTop ?? 0
      setScrollState((prev) =>
        prev.scrollTop === nextTop && prev.viewportHeight === nextHeight && prev.treeOffsetTop === nextOffset
          ? prev
          : { scrollTop: nextTop, viewportHeight: nextHeight, treeOffsetTop: nextOffset }
      )
    }
    const onScroll = () => {
      if (rafId) return
      rafId = requestAnimationFrame(() => {
        rafId = 0
        sync()
      })
    }
    sync()
    container.addEventListener("scroll", onScroll, { passive: true })
    const ro = new ResizeObserver(sync)
    ro.observe(container)
    return () => {
      container.removeEventListener("scroll", onScroll)
      ro.disconnect()
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [])

  useEffect(() => {
    const container = scrollRef.current
    const listEl = treeListRef.current
    if (!container || !listEl) return
    const nextOffset = listEl.offsetTop
    setScrollState((prev) => (prev.treeOffsetTop === nextOffset ? prev : { ...prev, treeOffsetTop: nextOffset }))
  }, [pinnedOpen, pinnedPaths.length, fileGroups.length, openGroups, isFiltering, rootExpanded, rootName])

  const scrollToFlatIndex = useCallback(
    (idx: number, behavior: ScrollBehavior = "auto", align: "nearest" | "center" = "nearest") => {
      const container = scrollRef.current
      if (!container || idx < 0) return
      const offsetTop = treeListRef.current?.offsetTop ?? 0
      const top = offsetTop + idx * ROW_HEIGHT_PX
      const bottom = top + ROW_HEIGHT_PX
      const cTop = container.scrollTop
      const cBottom = cTop + container.clientHeight
      if (align === "center") {
        container.scrollTo({ top: Math.max(0, top - container.clientHeight / 2 + ROW_HEIGHT_PX / 2), behavior })
      } else if (top < cTop) {
        container.scrollTo({ top, behavior })
      } else if (bottom > cBottom) {
        container.scrollTo({ top: bottom - container.clientHeight, behavior })
      }
    },
    []
  )

  useEffect(() => {
    if (!selectedFile) return

    const timeoutId = window.setTimeout(() => {
      const idx = flatIndexByPathRef.current.get(selectedFile)
      if (idx !== undefined) {
        scrollToFlatIndex(idx, "auto", "nearest")
      }
    }, 30)

    return () => window.clearTimeout(timeoutId)
  }, [selectedFile, scrollToFlatIndex])

  // Path bar folder & file clicks: expand ancestors and scroll the target row into view.
  useEffect(() => {
    const onRevealFolder = (event: Event) => {
      const folder = (event as CustomEvent<string>).detail
      if (typeof folder !== "string") return
      if (!folder) {
        setRootExpanded(true)
        window.setTimeout(() => scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" }), 60)
        return
      }
      setRootExpanded(true)
      setExpandedFolders((prev) => {
        const next = new Set(prev)
        for (const p of getAncestorPaths(`${folder}/_`)) next.add(p)
        next.add(folder)
        return next
      })
      window.setTimeout(() => {
        const idx = flatIndexByPathRef.current.get(folder)
        if (idx !== undefined) scrollToFlatIndex(idx, "smooth", "center")
        window.setTimeout(() => {
          const row = scrollRef.current?.querySelector<HTMLElement>(`[data-folder-path="${CSS.escape(folder)}"]`)
          row?.focus({ preventScroll: true })
        }, 60)
      }, 60)
    }
    const onRevealFile = (event: Event) => {
      const filePath = (event as CustomEvent<string>).detail
      if (typeof filePath !== "string" || !filePath) return
      setRootExpanded(true)
      setExpandedFolders((prev) => {
        const next = new Set(prev)
        for (const p of getAncestorPaths(filePath)) next.add(p)
        return next
      })
      window.setTimeout(() => {
        const idx = flatIndexByPathRef.current.get(filePath)
        if (idx !== undefined) scrollToFlatIndex(idx, "smooth", "center")
        window.setTimeout(() => {
          const row = scrollRef.current?.querySelector<HTMLElement>(`[data-file-path="${CSS.escape(filePath)}"]`)
          row?.focus({ preventScroll: true })
        }, 60)
      }, 60)
    }
    window.addEventListener("codecity:reveal-folder", onRevealFolder)
    window.addEventListener("codecity:reveal-file", onRevealFile)
    return () => {
      window.removeEventListener("codecity:reveal-folder", onRevealFolder)
      window.removeEventListener("codecity:reveal-file", onRevealFile)
    }
  }, [scrollToFlatIndex])

  // Auto-expand all folders when searching, and report the first matching file for Enter-to-open
  const activeQuery = (filterQuery ?? searchQuery).trim()
  useEffect(() => {
    if (activeQuery) {
      setExpandedFolders(new Set(allFolderPaths))
    }
  }, [activeQuery, allFolderPaths])

  useEffect(() => {
    if (!onFirstMatchChange) return
    if (!activeQuery) {
      onFirstMatchChange(null)
      return
    }
    function findFirstFile(node: TreeNode): string | null {
      for (const child of node.children) {
        if (child.isFile) return child.path
        const nested = findFirstFile(child)
        if (nested) return nested
      }
      return null
    }
    onFirstMatchChange(findFirstFile(tree))
  }, [activeQuery, tree, onFirstMatchChange])

  const emptyFolderPaths = useMemo(() => {
    const empty = new Set<string>()
    function walk(node: TreeNode) {
      if (!node.isFile && node.path && node.children.length === 0) {
        empty.add(node.path)
      }
      for (const child of node.children) walk(child)
    }
    walk(tree)
    return empty
  }, [tree])

  const toggleFolder = useCallback(
    (path: string) => {
      setExpandedFolders((prev) => {
        const next = new Set(prev)
        const opening = !next.has(path)
        if (opening) {
          next.add(path)
          if (repoUrl && emptyFolderPaths.has(path) && !loadedDirsRef.current.has(path)) {
            loadedDirsRef.current.add(path)
            void listProjectDir(repoUrl, path)
              .then((entries) => {
                if (entries.length > 0) {
                  setLazyEntries((curr) => [...curr, ...entries])
                }
              })
              .catch(() => {
                loadedDirsRef.current.delete(path)
              })
          }
        } else {
          next.delete(path)
        }
        return next
      })
    },
    [repoUrl, emptyFolderPaths]
  )

  // Drag and drop: move files/folders into a folder ("" is the project root).
  const [moveError, setMoveError] = useState<string | null>(null)
  const moveInto = useCallback(async (paths: string[], destDir: string) => {
    const { rename, filesChanged } = useEditorStore.getState()
    // A child of a folder that is also moving goes along with it.
    const tops = paths.filter((p) => !paths.some((q) => q !== p && p.startsWith(`${q}/`)))
    setMoveError(null)
    try {
      for (const from of tops) {
        const name = from.slice(from.lastIndexOf("/") + 1)
        const to = destDir ? `${destDir}/${name}` : name
        if (to !== from) await rename(from, to)
      }
    } catch (e) {
      setMoveError(e instanceof Error ? e.message.replace(/ \(-?\d+\)$/, "") : "Could not move")
    } finally {
      filesChanged?.()
    }
  }, [])
  const getDragPaths = useCallback(
    (path: string) => (multiSelected.has(path) && multiSelected.size > 1 ? [...multiSelected] : [path]),
    [multiSelected],
  )
  const rootDrag = useDragMove(repoUrl ? moveInto : undefined)

  const handleMultiSelectClick = useCallback(
    (path: string, shiftKey: boolean) => {
      setMultiSelected((prev) => {
        const next = new Set(prev)
        if (shiftKey && anchorPathRef.current) {
          const a = flatIndexByPath.get(anchorPathRef.current) ?? -1
          const b = flatIndexByPath.get(path) ?? -1
          if (a >= 0 && b >= 0) {
            const [lo, hi] = a < b ? [a, b] : [b, a]
            for (let i = lo; i <= hi; i++) next.add(flatTreeRows[i].node.path)
            return next
          }
        }
        if (next.has(path)) next.delete(path)
        else next.add(path)
        anchorPathRef.current = path
        return next
      })
    },
    [flatIndexByPath, flatTreeRows]
  )

  useEffect(() => {
    if (!multiSelectMode && multiSelected.size === 0) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMultiSelected(new Set())
        setMultiSelectMode(false)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [multiSelectMode, multiSelected.size])

  const selectedFilePaths = useMemo(() => {
    const fileSet = new Set(flatTreeRows.filter((r) => r.node.isFile).map((r) => r.node.path))
    return [...multiSelected].filter((p) => fileSet.has(p))
  }, [multiSelected, flatTreeRows])

  const activateFileFromCursor = useCallback(
    (filePath: string) => {
      const cityState = useCityStore.getState()
      const idx = selectableFiles.get(filePath)
      const hidden = isStorePathHidden(filePath, cityState.hiddenPaths)
      if (idx !== undefined && !hidden) {
        cityState.selectFile(filePath, idx)
      }
      const editorState = useEditorStore.getState()
      if (editorState.active !== null) {
        editorState.switchTo(filePath)
      }
    },
    [selectableFiles]
  )

  const handleTreeKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (target && target.closest('input, textarea, select, [contenteditable="true"], [role="menu"]')) return

      const key = e.key
      if (key === "F2" && editable) {
        const container = scrollRef.current
        const activeEl = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[role="treeitem"]')
        const itemPath = activeEl?.dataset.filePath ?? activeEl?.dataset.folderPath
        if (container && activeEl && container.contains(activeEl) && itemPath) {
          e.preventDefault()
          e.stopPropagation()
          requestDialog({ kind: "rename", path: itemPath })
        }
        return
      }
      if (
        key !== "ArrowDown" &&
        key !== "ArrowUp" &&
        key !== "ArrowRight" &&
        key !== "ArrowLeft" &&
        key !== "Home" &&
        key !== "End"
      ) {
        return
      }

      const container = scrollRef.current
      if (!container) return
      const hasRootRow = Boolean(rootName && !isFiltering)
      const minIdx = hasRootRow ? -1 : 0
      const maxIdx = flatTreeRows.length - 1
      if (maxIdx < minIdx) return

      e.preventDefault()
      e.stopPropagation()

      const activeEl = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[role="treeitem"]')
      let currentIdx = -2
      if (activeEl) {
        if (activeEl.dataset.rootFolder === "true") {
          currentIdx = -1
        } else {
          const itemPath = activeEl.dataset.filePath ?? activeEl.dataset.folderPath
          if (itemPath) currentIdx = flatIndexByPath.get(itemPath) ?? -2
        }
      }
      if (currentIdx === -2) {
        currentIdx = activeHighlightPath ? (flatIndexByPath.get(activeHighlightPath) ?? minIdx) : minIdx
      }

      const focusDomTarget = (idx: number) => {
        const selector =
          idx === -1
            ? '[data-root-folder="true"]'
            : flatTreeRows[idx]?.node.isFile
              ? `[data-file-path="${CSS.escape(flatTreeRows[idx].node.path)}"]`
              : `[data-folder-path="${CSS.escape(flatTreeRows[idx]?.node.path ?? "")}"]`
        const row = (idx === -1 ? container.parentElement : container)?.querySelector<HTMLElement>(selector)
        if (row) {
          row.focus({ preventScroll: true })
          return true
        }
        return false
      }

      const focusIndex = (idx: number) => {
        if (idx < minIdx || idx > maxIdx) return
        if (idx === -1) {
          const rootRow = container.parentElement?.querySelector<HTMLElement>('[data-root-folder="true"]')
          rootRow?.focus({ preventScroll: true })
          rootRow?.scrollIntoView({ block: "nearest", behavior: "auto" })
          return
        }
        scrollToFlatIndex(idx, "auto", "nearest")
        if (!focusDomTarget(idx)) {
          requestAnimationFrame(() => focusDomTarget(idx))
        }
        const row = flatTreeRows[idx]
        if (row?.node.isFile) {
          if (e.shiftKey && (multiSelectMode || multiSelected.size > 0)) {
            handleMultiSelectClick(row.node.path, true)
          } else if (!multiSelectMode) {
            activateFileFromCursor(row.node.path)
          }
        }
      }

      if (key === "ArrowDown" || key === "ArrowUp") {
        const delta = key === "ArrowDown" ? 1 : -1
        const nextIdx = Math.max(minIdx, Math.min(maxIdx, currentIdx + delta))
        focusIndex(nextIdx)
        return
      }

      if (key === "Home") {
        focusIndex(minIdx)
        return
      }

      if (key === "End") {
        focusIndex(maxIdx)
        return
      }

      if (key === "ArrowRight") {
        if (currentIdx === -1) {
          if (!rootExpanded) setRootExpanded(true)
          else if (flatTreeRows.length > 0) focusIndex(0)
          return
        }
        const row = flatTreeRows[currentIdx]
        if (!row || row.node.isFile) return
        if (!row.isExpanded) toggleFolder(row.node.path)
        else if (currentIdx + 1 <= maxIdx) focusIndex(currentIdx + 1)
        return
      }

      if (key === "ArrowLeft") {
        if (currentIdx === -1) {
          if (rootExpanded) setRootExpanded(false)
          return
        }
        const row = flatTreeRows[currentIdx]
        if (!row) return
        if (!row.node.isFile && row.isExpanded) {
          toggleFolder(row.node.path)
          return
        }
        const slash = row.node.path.lastIndexOf("/")
        if (slash > 0) {
          const parentPath = row.node.path.slice(0, slash)
          const parentIdx = flatIndexByPath.get(parentPath)
          if (parentIdx !== undefined) {
            focusIndex(parentIdx)
            return
          }
        }
        if (hasRootRow) focusIndex(-1)
      }
    },
    [
      activateFileFromCursor,
      activeHighlightPath,
      editable,
      flatIndexByPath,
      flatTreeRows,
      handleMultiSelectClick,
      isFiltering,
      multiSelectMode,
      multiSelected.size,
      requestDialog,
      rootExpanded,
      rootName,
      scrollToFlatIndex,
      toggleFolder,
    ]
  )

  const relScrollTop = Math.max(0, scrollState.scrollTop - scrollState.treeOffsetTop)
  const visibleStart = Math.max(0, Math.floor(relScrollTop / ROW_HEIGHT_PX) - VIRTUAL_OVERSCAN)
  const visibleEnd = Math.min(
    flatTreeRows.length,
    Math.ceil((relScrollTop + scrollState.viewportHeight) / ROW_HEIGHT_PX) + VIRTUAL_OVERSCAN
  )
  const visibleRows = flatTreeRows.slice(visibleStart, visibleEnd)
  const topSpacerPx = visibleStart * ROW_HEIGHT_PX
  const bottomSpacerPx = Math.max(0, (flatTreeRows.length - visibleEnd) * ROW_HEIGHT_PX)

  const hiddenSummary = useMemo(
    () => getHiddenItemsSummary(hiddenPaths, hiddenExtensions),
    [hiddenPaths, hiddenExtensions]
  )
  const expandCollapseState = useMemo(
    () => getExpandCollapseState(allFolderPaths, expandedFolders, rootExpanded),
    [allFolderPaths, expandedFolders, rootExpanded]
  )
  const toggleAction = useMemo(() => getRootToggleAction(expandCollapseState), [expandCollapseState])
  const headerModel = useMemo(() => getRootHeaderModel({ hiddenCount: hiddenSummary.totalCount, multiSelectMode, multiSelectedCount: multiSelected.size, hiddenMenuOpen }), [hiddenSummary.totalCount, multiSelectMode, multiSelected.size, hiddenMenuOpen])
  const expandAll = () => { setRootExpanded(true); setExpandedFolders(new Set(allFolderPaths)) }
  const collapseAll = () => { setRootExpanded(false); setExpandedFolders(new Set()) }

  return (
    <div role="tree" aria-label="Project files" aria-multiselectable="true" onKeyDown={handleTreeKeyDown} {...rootDrag.target("")} className={`flex h-full min-h-0 select-none flex-1 flex-col overflow-hidden ${rootDrag.over === "" ? DROP_HIGHLIGHT : ""}`}>
      {rootName && !isFiltering && (
        <FileTreeRootHeader rootName={rootName} rootExpanded={rootExpanded} hiddenSummary={hiddenSummary} headerModel={headerModel} toggleAction={toggleAction} multiSelectMode={multiSelectMode} multiSelectedCount={multiSelected.size} sortMode={sortMode} onSortModeChange={setSortMode} hiddenMenuOpen={hiddenMenuOpen} onHiddenMenuOpenChange={setHiddenMenuOpen} onToggleRoot={() => setRootExpanded((v) => !v)} onToggleExpandCollapse={() => (toggleAction.action === "collapse" ? collapseAll() : expandAll())} onExpandAll={expandAll} onCollapseAll={collapseAll} onToggleMultiSelect={() => setMultiSelectMode((v) => { if (v) setMultiSelected(new Set()); return !v })} onUnhideItem={(item) => (item.kind === "extension" ? toggleExtension(item.value) : togglePathVisibility(item.value))} onShowAll={() => { showAllPaths(); showAllExtensions(); setHiddenMenuOpen(false) }} />
      )}
      {isFiltering && tree.children.length > 0 && (
        <div className="shrink-0 px-3.5 pb-1.5 text-[12px] text-(--muted)">
          <span className="tabular-nums text-(--cream-dark)">{tree.fileCount}</span> {tree.fileCount === 1 ? "match" : "matches"}
        </div>
      )}
      {hiddenSummary.totalCount > 0 && (!rootName || isFiltering) && (
        <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-card) px-2.5 text-[11px] text-(--cream-dark)">
          <span className="flex min-w-0 items-center gap-1.5 truncate">
            <AppIcon icon={EyeOffIcon} className="size-3 shrink-0 text-(--muted)" />
            <span className="tabular-nums">{hiddenSummary.totalCount}</span> hidden
          </span>
          <Button
            variant="quiet"
            size="xs"
            onClick={() => { showAllPaths(); showAllExtensions(); setHiddenMenuOpen(false) }}
            className="h-5 rounded-full px-2 text-[11px]"
          >
            Show all
          </Button>
        </div>
      )}
      <div ref={scrollRef} className="no-scrollbar relative flex-1 overflow-y-auto overscroll-contain py-1.5">
        {moveError && (
          <button
            type="button"
            onClick={() => setMoveError(null)}
            className="mx-3 mb-1.5 block w-[calc(100%-1.5rem)] rounded-md bg-(--sev-high)/10 px-2.5 py-1.5 text-left text-[11.5px] text-(--sev-high)"
            title="Dismiss"
          >
            {moveError}
          </button>
        )}
        {isFiltering && tree.children.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
            <AppIcon icon={FileSearchIcon} className="size-5 text-(--dim)" />
            <p className="text-[12px] text-(--muted)">No files match</p>
          </div>
        )}

        {/* Pinned files section */}
        {!isFiltering && pinnedPaths.length > 0 && (
          <div className="mb-1.5 border-b border-(--border-pixel)/70 pb-1.5">
            <button
              type="button"
              onClick={() => setPinnedOpen((v) => !v)}
              className="mx-1.5 flex h-6 w-[calc(100%-12px)] items-center gap-1.5 rounded-md px-2 text-[11.5px] font-medium text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)"
            >
              <AppIcon icon={pinnedOpen ? ChevronDownIcon : ChevronRightIcon} className="size-3 shrink-0" />
              <AppIcon icon={PinIcon} className="size-3 shrink-0 text-primary" active />
              <span className="flex-1 text-left">Pinned</span>
              <Counter color="neutral">{pinnedPaths.length}</Counter>
            </button>
            {pinnedOpen && (
              <div className="mt-0.5 space-y-0.5">
                {pinnedPaths.map((p) => {
                  const name = p.split("/").pop() ?? p
                  return (
                    <div
                      key={p}
                      onClick={() => openTab(p)}
                      title={p}
                      className="group mx-1.5 flex h-6.5 cursor-pointer items-center gap-1.5 rounded-md pl-5 pr-1.5 text-[12px] text-(--cream-dark) transition-colors hover:bg-(--bg-raised) hover:text-(--cream)"
                    >
                      <FileIcon name={name} className="!size-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{name}</span>
                      <CloseButton
                        size="2xs"
                        onClick={(e) => {
                          e.stopPropagation()
                          togglePin(p)
                        }}
                        title="Unpin"
                        aria-label={`Unpin ${name}`}
                        className="opacity-0 transition-opacity duration-150 ease-out group-hover:opacity-100 group-focus-within:opacity-100"
                      />
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {/* File groups section */}
        {!isFiltering && fileGroups.length > 0 && (
          <div className="mb-1.5 border-b border-(--border-pixel)/70 pb-1.5">
            <div className="mx-1.5 flex h-6 items-center gap-1.5 px-2 text-[11.5px] font-medium text-(--muted)">
              <AppIcon icon={FolderPlusIcon} className="size-3 shrink-0" />
              <span className="flex-1">Groups</span>
              <Counter color="neutral">{fileGroups.length}</Counter>
            </div>
            <div className="mt-0.5 space-y-0.5">
              {fileGroups.map((g) => {
                const isOpen = openGroups.has(g.id)
                return (
                  <div key={g.id}>
                    <div
                      onClick={() =>
                        setOpenGroups((prev) => {
                          const next = new Set(prev)
                          if (next.has(g.id)) next.delete(g.id)
                          else next.add(g.id)
                          return next
                        })
                      }
                      className="group mx-1.5 flex h-6.5 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[12px] text-(--cream-dark) transition-colors hover:bg-(--bg-raised) hover:text-(--cream)"
                    >
                      <AppIcon icon={isOpen ? ChevronDownIcon : ChevronRightIcon} className="size-3 shrink-0 text-(--muted)" />
                      <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: g.color }} />
                      <span className="min-w-0 flex-1 truncate font-medium">{g.name}</span>
                      <Counter color="neutral">{g.paths.length}</Counter>
                      {g.paths.length > 0 && (
                        <Button
                          variant="quiet"
                          size="xs"
                          iconOnly
                          leadingIcon={FolderOpenIcon}
                          onClick={(e) => {
                            e.stopPropagation()
                            for (const p of g.paths.slice(0, 12)) openTab(p)
                          }}
                          title="Open all files in group"
                          aria-label={`Open all files in ${g.name}`}
                          className="size-5 opacity-0 transition-opacity duration-150 ease-out group-hover:opacity-100 group-focus-within:opacity-100"
                        />
                      )}
                      <Button
                        variant="quiet"
                        size="xs"
                        iconOnly
                        leadingIcon={Trash2Icon}
                        onClick={(e) => {
                          e.stopPropagation()
                          deleteGroup(g.id)
                        }}
                        title="Delete group"
                        aria-label={`Delete group ${g.name}`}
                        className="size-5 opacity-0 transition-opacity duration-150 ease-out hover:text-(--sev-high) group-hover:opacity-100 group-focus-within:opacity-100"
                      />
                    </div>
                    {isOpen && (
                      <div className="space-y-0.5 pl-4">
                        {g.paths.map((p) => {
                          const name = p.split("/").pop() ?? p
                          return (
                            <div
                              key={p}
                              onClick={() => openTab(p)}
                              title={p}
                              className="group mx-1.5 flex h-6 cursor-pointer items-center gap-1.5 rounded-md pl-3 pr-1.5 text-[11.5px] text-(--cream-dark) transition-colors hover:bg-(--bg-raised) hover:text-(--cream)"
                            >
                              <FileIcon name={name} className="!size-3 shrink-0" />
                              <span className="min-w-0 flex-1 truncate">{name}</span>
                              <CloseButton
                                size="2xs"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  removePathFromGroup(g.id, p)
                                }}
                                title="Remove from group"
                                aria-label={`Remove ${name} from ${g.name}`}
                                className="opacity-0 transition-opacity duration-150 ease-out group-hover:opacity-100 group-focus-within:opacity-100"
                              />
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}
        <div ref={treeListRef}>
          {treeVisible && (
            <div style={{ paddingTop: topSpacerPx, paddingBottom: bottomSpacerPx }}>
              {visibleRows.map(({ node, depth, isExpanded }) => {
                const isHidden = isStorePathHidden(node.path, hiddenPaths)
                const selectableIndex = node.isFile ? selectableFiles.get(node.path) : undefined
                const isInCity = selectableIndex !== undefined && !isHidden
                const isMultiChecked = multiSelected.has(node.path)
                const isRowActive = (node.isFile && activeHighlightPath === node.path) || isMultiChecked
                const isPinned = node.isFile && pinnedSet.has(node.path)
                const isMatch = Boolean(searchLower && node.name.toLowerCase().includes(searchLower))

                return (
                  <TreeNodeItem
                    key={node.path}
                    node={node}
                    depth={depth}
                    isExpanded={isExpanded}
                    isRowActive={isRowActive}
                    isPinned={isPinned}
                    isHidden={isHidden}
                    isInCity={isInCity}
                    selectableIndex={selectableIndex}
                    isMultiChecked={isMultiChecked}
                    showCheckbox={showCheckboxes}
                    hasOpenTab={hasOpenTab}
                    multiSelectMode={multiSelectMode}
                    isMatch={isMatch}
                    showIndentGuides={showIndentGuides}
                    toggleFolder={toggleFolder}
                    selectFile={selectFile}
                    openCodeViewer={openCodeViewer}
                    togglePathVisibility={togglePathVisibility}
                    onMultiSelectClick={handleMultiSelectClick}
                    onMove={repoUrl ? moveInto : undefined}
                    getDragPaths={getDragPaths}
                  />
                )
              })}
            </div>
          )}
        </div>
      </div>
      {multiSelected.size > 0 && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-t border-(--border-pixel) bg-(--bg-card)/80 px-2.5 py-2">
          <span className="text-[11.5px] font-medium tabular-nums text-(--cream)">
            {multiSelected.size} selected
          </span>
          <div className="flex items-center gap-1">
            <Button
              variant="secondary"
              size="xs"
              leadingIcon={copiedMulti ? CheckIcon : CopyIcon}
              onClick={() => {
                const paths = [...multiSelected].join("\n")
                void navigator.clipboard.writeText(paths).then(() => {
                  setCopiedMulti(true)
                  window.setTimeout(() => setCopiedMulti(false), 1500)
                })
              }}
              title="Copy selected paths"
            >
              {copiedMulti ? "Copied" : "Copy"}
            </Button>
            {selectedFilePaths.length > 0 && (
              <>
                <Button
                  variant="secondary"
                  size="xs"
                  leadingIcon={PinIcon}
                  onClick={() => {
                    pinPaths(selectedFilePaths)
                    setMultiSelected(new Set())
                    setMultiSelectMode(false)
                  }}
                  title={`Pin ${selectedFilePaths.length} selected file(s) & tabs`}
                >
                  Pin
                </Button>
                <Button
                  variant="secondary"
                  size="xs"
                  leadingIcon={FolderPlusIcon}
                  onClick={() => {
                    requestDialog({ kind: "group", paths: selectedFilePaths })
                    setMultiSelected(new Set())
                    setMultiSelectMode(false)
                  }}
                  title={`Group ${selectedFilePaths.length} selected file(s)`}
                >
                  Group
                </Button>
                <Button
                  variant="secondary"
                  size="xs"
                  leadingIcon={FolderOpenIcon}
                  onClick={() => {
                    for (const p of selectedFilePaths.slice(0, 12)) openTab(p)
                  }}
                  title={`Open ${Math.min(selectedFilePaths.length, 12)} selected file(s)`}
                >
                  Open
                </Button>
                {editable && (
                  <Button
                    variant="danger"
                    size="xs"
                    iconOnly
                    leadingIcon={Trash2Icon}
                    onClick={() => {
                      if (selectedFilePaths.length === 1) {
                        requestDialog({ kind: "delete", path: selectedFilePaths[0] })
                      } else {
                        requestDialog({ kind: "deleteMany", paths: selectedFilePaths })
                      }
                      setMultiSelected(new Set())
                      setMultiSelectMode(false)
                    }}
                    title={`Move ${selectedFilePaths.length} selected ${selectedFilePaths.length === 1 ? "file" : "files"} to Trash`}
                    aria-label="Move selected files to Trash"
                  />
                )}
              </>
            )}
            <Button
              variant="secondary"
              size="xs"
              iconOnly
              leadingIcon={EyeOffIcon}
              onClick={() => {
                for (const p of multiSelected) togglePathVisibility(p)
              }}
              title="Toggle visibility in 3D city"
              aria-label="Toggle visibility in 3D city"
            />
            <CloseButton
              size="sm"
              onClick={() => {
                setMultiSelected(new Set())
                setMultiSelectMode(false)
              }}
              title="Clear selection (Esc)"
              aria-label="Clear selection"
            />
          </div>
        </div>
      )}
      {clipboard && clipboard.paths.length > 0 && multiSelected.size === 0 && (
        <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-t border-(--border-pixel) bg-(--bg-card) px-2.5 text-[11px] text-(--cream-dark)">
          <span className="min-w-0 truncate tabular-nums">
            {clipboard.mode === "cut" ? "Cutting" : "Copied"}{" "}
            {clipboard.paths.length} {clipboard.paths.length === 1 ? "item" : "items"}
          </span>
          <CloseButton
            size="sm"
            onClick={() => setClipboard(null)}
            title="Clear clipboard"
            aria-label="Clear clipboard"
          />
        </div>
      )}
    </div>
  )
}

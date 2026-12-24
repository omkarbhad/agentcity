"use client"

import { useMemo, useState, useEffect, useCallback, memo, useRef } from "react"
import { DropdownMenu } from "radix-ui"
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CollapseIcon,
  ExpandIcon,
  EyeOffIcon,
  FolderOpenIcon,
  MultiSelectIcon,
  PinIcon,
  Trash2Icon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { MENU_DIVIDER, MENU_LABEL, MENU_PANEL, MENU_ROW } from "@/components/base/dropdown/menu-styles"
import { FileIcon } from "./file-icons"
import type { FileTreeSortMode } from "@/lib/file-order"
import { topPaths, useFileSelection, type ClickKeys } from "@/lib/file-selection"
import { fileCommand } from "@/lib/file-shortcuts"
import { compareTreeEntries, getExpandCollapseState, getRootHeaderModel, getRootToggleAction, type RootHeaderModel, type RootToggleAction } from "./file-tree-helpers"
import { useFileCapabilities } from "@/lib/use-file-capabilities"
import { FileContextMenu, FileRowActionsMenu, NewFileButton, NewFolderButton, type TreeItem } from "./editor-pane"
import { useEditorStore, type FileGroup } from "./use-editor-store"
import { getFileColor } from "@/lib/district-colors"
import { listProjectDir, type OpenedTreeEntry } from "@/lib/opened-files"
import { useSettings } from "@/lib/settings"
import type { CitySnapshot } from "@/lib/types/city"
import { isPathHidden as isStorePathHidden, useCityStore } from "./use-city-store"
import { DROP_HIGHLIGHT, parentPath, useDragMove, type MoveFiles } from "./drag-move"
import { ROW_TOOL, RowCheckbox, SelectionBar, SIDEBAR_LABEL, treeRow } from "./tree-row"
import { useKeyLabel } from "@/lib/use-key-label"
import { cx } from "@/utils/cx"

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
  color?: string
  fileCount: number
  /** Lines of code, of a folder those of all its files. */
  lines: number
}

function buildTree(
  snapshot: CitySnapshot,
  filterQuery = "",
  lazyEntries: OpenedTreeEntry[] = [],
  sortMode: FileTreeSortMode = "name-asc"
): TreeNode {
  const tokens = filterQuery.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const needle = tokens.join(" ")
  const root: TreeNode = { name: "root", path: "", isFile: false, parsed: false, children: [], fileCount: 0, lines: 0 }

  const colors = new Map<string, string>()
  const symbolIndex = new Map<string, string>()
  const parsedPaths = new Set(snapshot.files.map((file) => file.path))
  const linesOf = new Map(snapshot.files.map((file) => [file.path, file.lines]))
  for (const file of snapshot.files) {
    colors.set(file.path, getFileColor(snapshot, file))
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
          color: isFile ? colors.get(currentPath) : undefined,
          fileCount: 0,
          lines: linesOf.get(currentPath) ?? 0,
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
    let total = 0
    for (const child of node.children) {
      total += sortAndCount(child)
      node.lines += child.lines
    }
    node.children.sort((a, b) => compareTreeEntries(a, b, sortMode))
    node.fileCount = total
    node.parsed = total > 0
    return total
  }
  sortAndCount(root)

  // Only prune empty folders when filtering by a query;
  // otherwise keep every folder (including lazy-loaded folders like node_modules/.git) visible.
  if (needle) {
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
  showIndentGuides,
  toggleFolder,
  selectFile,
  openCodeViewer,
  togglePathVisibility,
  onSelectClick,
  onOpened,
  onMove,
  getItems,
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
  showIndentGuides: boolean
  toggleFolder: (path: string) => void
  selectFile: (path: string | null, index?: number | null) => void
  openCodeViewer: (path: string) => void
  togglePathVisibility: (path: string) => void
  onSelectClick: (path: string, keys: ClickKeys) => void
  /** A plain click: nothing else is selected, and ranges start here. */
  onOpened: (path: string) => void
  onMove?: MoveFiles
  /** The selected items when this row is one of them, else this row. */
  getItems: (path: string, isFile: boolean) => TreeItem[]
}) {
  // Indent: 8px base + 14px per depth level.
  const indent = depth * 14 + 8
  const drag = useDragMove(onMove)
  const isCut = useEditorStore(
    (s) => s.clipboard?.mode === "cut" && s.clipboard.paths.includes(node.path)
  )

  const checkbox = showCheckbox && (
    <RowCheckbox name={node.name} checked={isMultiChecked} onClick={(e) => onSelectClick(node.path, { toggle: true, range: e.shiftKey })} />
  )
  const items = () => getItems(node.path, node.isFile)
  /** Handles a click that selects; false for one that opens. */
  const selectWith = (e: React.MouseEvent | React.KeyboardEvent) => {
    const toggle = e.metaKey || e.ctrlKey || (multiSelectMode && !e.shiftKey)
    if (!toggle && !e.shiftKey) {
      onOpened(node.path)
      return false
    }
    e.preventDefault()
    onSelectClick(node.path, { toggle, range: e.shiftKey })
    return true
  }

  if (node.isFile) {
    return (
      <FileContextMenu getItems={items}>
      <div
        className={cx(treeRow(isRowActive), "gap-1 pr-1.5", isCut && "opacity-50", isHidden && "text-(--muted)")}
        style={{ paddingLeft: indent }}
        role="treeitem"
        tabIndex={0}
        aria-selected={isRowActive}
        title={node.path}
        data-file-path={node.path}
        data-selected-file={isRowActive ? "true" : undefined}
        // Its name comes up in the city. Without the path: the card at the pointer would cover the list.
        onPointerEnter={() => useCityStore.getState().hoverFile(null, selectableIndex)}
        onPointerLeave={() => useCityStore.getState().hoverFile(null)}
        {...drag.source(() => items().map((item) => item.path))}
        onClick={(e) => {
          e.currentTarget.focus({ preventScroll: true })
          if (selectWith(e)) return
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
            if (multiSelectMode) selectWith(e)
            else openCodeViewer(node.path)
          } else if (e.key === " ") {
            e.preventDefault()
            if (multiSelectMode) selectWith(e)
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
          color={node.color}
          className={`shrink-0 ${isHidden ? "opacity-30" : ""}`}
        />
        <span className={`min-w-0 flex-1 truncate ${isHidden ? "line-through" : ""}`}>{node.name}</span>
        {isPinned && (
          <AppIcon icon={PinIcon} className="size-3 shrink-0 text-(--dim)" />
        )}
        <FileRowActionsMenu
          items={[{ path: node.path, isFile: true }]}
          name={node.name}
          isHidden={isHidden}
          onToggleVisibility={() => togglePathVisibility(node.path)}
        />
      </div>
      </FileContextMenu>
    )
  }

  return (
    <FileContextMenu getItems={items}>
      <div
        className={cx(treeRow(isMultiChecked), "gap-1 pr-1.5", isHidden && "text-(--muted)", drag.over === node.path && DROP_HIGHLIGHT)}
        style={{ paddingLeft: indent }}
        role="treeitem"
        tabIndex={0}
        aria-expanded={isExpanded}
        aria-selected={isMultiChecked}
        title={node.path}
        data-folder-path={node.path}
        {...drag.source(() => items().map((item) => item.path))}
        {...drag.target(node.path, isExpanded ? undefined : () => toggleFolder(node.path))}
        onClick={(e) => {
          e.currentTarget.focus({ preventScroll: true })
          if (!selectWith(e)) toggleFolder(node.path)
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
        <span
          onClick={(e) => {
            // While picking, a click on the row selects it and only the arrow opens it.
            if (!multiSelectMode) return
            e.stopPropagation()
            toggleFolder(node.path)
          }}
          className="flex w-3.5 shrink-0 items-center justify-center text-(--muted) group-hover:text-(--cream-dark)"
        >
          <AppIcon icon={isExpanded ? ChevronDownIcon : ChevronRightIcon} className="size-3" />
        </span>
        {checkbox}
        <FileIcon
          name={node.name}
          folder
          expanded={isExpanded}
          className={`shrink-0 ${isHidden ? "opacity-30" : ""}`}
        />
        <span className={`min-w-0 flex-1 truncate ${isHidden ? "line-through" : ""}`}>{node.name}</span>
        {/* The row's menu button takes the place of the count, also while its menu is open */}
        {node.fileCount > 0 && !isHidden && (
          <span className="pointer-events-none absolute right-2.5 text-[12px] tabular-nums text-(--dim) transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 group-has-[button[data-state=open]]:opacity-0">
            {node.fileCount}
          </span>
        )}
        <FileRowActionsMenu
          items={[{ path: node.path, isFile: false }]}
          name={node.name}
          isHidden={isHidden}
          onToggleVisibility={() => togglePathVisibility(node.path)}
        />
      </div>
    </FileContextMenu>
  )
})

const ROOT_ITEM: TreeItem[] = [{ path: "", isFile: false }]

const SORT_MODES: [FileTreeSortMode, string][] = [["name-asc", "Name, A to Z"], ["name-desc", "Name, Z to A"], ["type", "Kind"], ["lines", "Lines, most first"]]

export function FileTreeRootHeader(props: {
  rootName: string; rootExpanded: boolean; hiddenItems: string[]; headerModel: RootHeaderModel; toggleAction: RootToggleAction
  multiSelectMode: boolean; multiSelectedCount: number; sortMode?: FileTreeSortMode; onSortModeChange?: (mode: FileTreeSortMode) => void
  hiddenMenuOpen?: boolean; onHiddenMenuOpenChange?: (open: boolean) => void
  onToggleRoot: () => void; onToggleExpandCollapse: () => void; onExpandAll: () => void; onCollapseAll: () => void
  onToggleMultiSelect: () => void; onUnhideItem: (path: string) => void; onShowAll: () => void
}) {
  const keyLabel = useKeyLabel()
  const { rootName, rootExpanded, hiddenItems, headerModel, toggleAction, multiSelectMode, multiSelectedCount, sortMode = "name-asc", onSortModeChange, hiddenMenuOpen, onHiddenMenuOpenChange, onToggleRoot, onToggleExpandCollapse, onExpandAll, onCollapseAll, onToggleMultiSelect, onUnhideItem, onShowAll } = props
  const toolbarVisibility = headerModel.toolbarSticky ? "" : ROW_TOOL
  return (
    <div role="treeitem" aria-expanded={rootExpanded} data-root-folder="true" tabIndex={0} onClick={(e) => { e.currentTarget.focus({ preventScroll: true }); onToggleRoot() }} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onToggleRoot() } }} className={cx(treeRow(), "h-8 shrink-0 gap-0.5 pr-1.5 text-(--cream)")}>
      <span className="flex w-4 shrink-0 items-center justify-center text-(--muted)"><AppIcon icon={rootExpanded ? ChevronDownIcon : ChevronRightIcon} className="size-3.5" /></span>
      <FileIcon name={rootName} folder expanded={rootExpanded} className="mr-1 shrink-0" />
      <span className="min-w-0 flex-1 truncate font-medium">{rootName}</span>
      {headerModel.showHiddenBadge && (
        <DropdownMenu.Root open={hiddenMenuOpen} onOpenChange={onHiddenMenuOpenChange}>
          <DropdownMenu.Trigger asChild>
            <Button variant="quiet" size="xs" leadingIcon={EyeOffIcon} aria-label={`Inspect ${hiddenItems.length} hidden items`} title={`${hiddenItems.length} hidden`} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} className="shrink-0 text-[12px]">
              <span className="tabular-nums">{hiddenItems.length}</span>
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="end" sideOffset={4} aria-label="Hidden files" onClick={(e) => e.stopPropagation()} className={cx(MENU_PANEL, "max-h-64 w-64")}>
              {hiddenItems.map((path) => (
                <DropdownMenu.Item key={path} className={MENU_ROW} onSelect={() => onUnhideItem(path)}>
                  <span className="min-w-0 flex-1 truncate">{path}</span>
                  <span className="shrink-0 text-[12px] text-(--dim)">Show</span>
                </DropdownMenu.Item>
              ))}
              <DropdownMenu.Separator className={MENU_DIVIDER} />
              <DropdownMenu.Item className={MENU_ROW} onSelect={onShowAll}>Show all</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
      <div className={cx("flex shrink-0 items-center gap-0.5", toolbarVisibility)} onClick={(e) => e.stopPropagation()}>
        <NewFileButton className="size-5" />
        <NewFolderButton className="size-5" />
        <Button variant="quiet" size="xs" iconOnly leadingIcon={toggleAction.action === "collapse" ? CollapseIcon : ExpandIcon} disabled={toggleAction.disabled} title={toggleAction.title} aria-label={toggleAction.title} onClick={onToggleExpandCollapse} className="size-5" />
        <Button variant="quiet" size="xs" iconOnly leadingIcon={MultiSelectIcon} onClick={onToggleMultiSelect} title={multiSelectMode ? "Exit multi-select (Esc)" : keyLabel("Multi-select files (or ⌘/Shift+Click)")} aria-label={multiSelectMode ? "Exit multi-select" : "Multi-select files"} aria-pressed={multiSelectMode || multiSelectedCount > 0} className="size-5" />
      </div>
      <FileRowActionsMenu items={ROOT_ITEM} name={rootName} isHidden={false} onToggleVisibility={onShowAll} extraItems={
        <>
          <DropdownMenu.Separator className={MENU_DIVIDER} />
          <DropdownMenu.Item className={MENU_ROW} disabled={toggleAction.disabled && toggleAction.action === "expand"} onSelect={onExpandAll}>Expand all folders</DropdownMenu.Item>
          <DropdownMenu.Item className={MENU_ROW} onSelect={onCollapseAll}>Collapse all folders</DropdownMenu.Item>
          {onSortModeChange && (
            <>
              <DropdownMenu.Separator className={MENU_DIVIDER} />
              <DropdownMenu.RadioGroup value={sortMode} onValueChange={(mode) => onSortModeChange(mode as FileTreeSortMode)}>
                <DropdownMenu.Label className={MENU_LABEL}>Sort by</DropdownMenu.Label>
                {SORT_MODES.map(([mode, label]) => (
                  <DropdownMenu.RadioItem key={mode} value={mode} className={MENU_ROW}>
                    <span className="flex-1">{label}</span>
                    <DropdownMenu.ItemIndicator>
                      <AppIcon icon={CheckIcon} className="size-3.5" />
                    </DropdownMenu.ItemIndicator>
                  </DropdownMenu.RadioItem>
                ))}
              </DropdownMenu.RadioGroup>
            </>
          )}
          {hiddenItems.length > 0 && <DropdownMenu.Separator className={MENU_DIVIDER} />}
          {hiddenItems.length > 0 && <DropdownMenu.Item className={MENU_ROW} onSelect={onShowAll}>Show all hidden ({hiddenItems.length})</DropdownMenu.Item>}
        </>
      } />
    </div>
  )
}

export function FileTree({ snapshot, selectionSnapshot = snapshot, rootName, repoUrl, filterQuery, onFirstMatchChange }: FileTreeProps) {
  const [rootExpanded, setRootExpanded] = useState(true)
  const [hiddenMenuOpen, setHiddenMenuOpen] = useState(false)
  const sortMode = useSettings((s) => s.treeSort)
  const setSortMode = useSettings((s) => s.setTreeSort)
  const clipboard = useEditorStore((s) => s.clipboard)
  const setClipboard = useEditorStore((s) => s.setClipboard)
  const selectedFile = useCityStore((s) => s.selectedFile)
  const hiddenPaths = useCityStore((s) => s.hiddenPaths)
  const showAllPaths = useCityStore((s) => s.showAllPaths)
  const togglePathVisibility = useCityStore((s) => s.togglePathVisibility)
  const selectFile = useCityStore((s) => s.selectFile)
  const openCodeViewer = useCityStore((s) => s.openCodeViewer)
  const openTab = useEditorStore((s) => s.open)
  const togglePin = useEditorStore((s) => s.togglePin)
  const pinPaths = useEditorStore((s) => s.pinPaths)
  const requestDialog = useEditorStore((s) => s.requestDialog)
  const setFileError = useEditorStore((s) => s.setFileError)
  const fileError = useEditorStore((s) => s.fileError)
  const removePathFromGroup = useEditorStore((s) => s.removePathFromGroup)
  const deleteGroup = useEditorStore((s) => s.deleteGroup)
  const pinnedPaths = useEditorStore((s) => s.pinnedByRepo[s.repoUrl] ?? EMPTY_PINNED)
  const fileGroups = useEditorStore((s) => s.groupsByRepo[s.repoUrl] ?? EMPTY_GROUPS)
  const activeTab = useEditorStore((s) => s.active)
  const showIndentGuides = useSettings((s) => s.indentGuides)
  const [pinnedOpen, setPinnedOpen] = useState(true)
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => new Set())
  const { editable } = useFileCapabilities(useCityStore((s) => s.repoUrl))
  const scrollRef = useRef<HTMLDivElement>(null)
  const treeListRef = useRef<HTMLDivElement>(null)
  const [scrollState, setScrollState] = useState({ scrollTop: 0, viewportHeight: 600, treeOffsetTop: 0 })
  const [lazyEntries, setLazyEntries] = useState<OpenedTreeEntry[]>([])
  const loadedDirsRef = useRef<Set<string>>(new Set())
  const [multiSelectMode, setMultiSelectMode] = useState(false)

  const pinnedSet = useMemo(() => new Set(pinnedPaths), [pinnedPaths])
  const hasOpenTab = activeTab !== null
  const activeHighlightPath = activeTab ?? selectedFile

  useEffect(() => {
    setLazyEntries([])
    loadedDirsRef.current.clear()
    setMultiSelectMode(false)
  }, [snapshot, repoUrl])

  const tree = useMemo(
    () => buildTree(snapshot, filterQuery, lazyEntries, sortMode),
    [snapshot, filterQuery, lazyEntries, sortMode]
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
  const rowPaths = useMemo(() => flatTreeRows.map((row) => row.node.path), [flatTreeRows])
  const selection = useFileSelection(rowPaths)
  const { paths: multiSelected, click: selectClick, set: setSelection, all: selectAll, anchor: selectionAnchor } = selection
  const showCheckboxes = multiSelectMode || multiSelected.size > 1
  const markOpened = useCallback((path: string) => setSelection([], path), [setSelection])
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
  const activeQuery = (filterQuery ?? "").trim()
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

  const moveInto = useCallback<MoveFiles>((paths, destDir, copy) => {
    setFileError(null)
    void useEditorStore.getState().transfer(paths, destDir, copy).catch((e) => {
      setFileError(e instanceof Error ? e.message.replace(/ \(-?\d+\)$/, "") : "Could not move")
    })
  }, [setFileError])
  const rootDrag = useDragMove(editable ? moveInto : undefined)

  const selectedItems = useMemo<TreeItem[]>(
    () => [...multiSelected].map((path) => ({ path, isFile: flatTreeRows[flatIndexByPath.get(path)!].node.isFile })),
    [multiSelected, flatTreeRows, flatIndexByPath],
  )
  const getItems = useCallback(
    (path: string, isFile: boolean) => (multiSelected.has(path) ? selectedItems : [{ path, isFile }]),
    [multiSelected, selectedItems],
  )

  const leaveMultiSelect = useCallback(() => {
    setSelection([])
    setMultiSelectMode(false)
  }, [setSelection])

  useEffect(() => {
    if (!multiSelectMode && multiSelected.size === 0) return
    const onKey = (e: KeyboardEvent) => {
      // In a menu, Escape closes the menu
      if (e.key === "Escape" && !(e.target as Element | null)?.closest?.("[role=menu]")) leaveMultiSelect()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [multiSelectMode, multiSelected.size, leaveMultiSelect])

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

  /** The commands of a file manager, on the selection or else on the row that has the focus. */
  const runCommand = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>): boolean => {
      const command = fileCommand(e.nativeEvent)
      if (!command) return false
      const row = (e.target as Element).closest<HTMLElement>('[role="treeitem"]')
      const focused = row?.dataset.filePath ?? row?.dataset.folderPath
      const paths = multiSelected.size > 0 ? [...multiSelected] : focused ? [focused] : []
      const folder = row?.dataset.folderPath ?? (focused ? parentPath(focused) : "")
      const editor = useEditorStore.getState()
      const attempt = (task: Promise<unknown>) => void task.catch((err) => setFileError(err instanceof Error ? err.message : "That did not work"))
      if (command === "selectAll") selectAll()
      else if (command === "clear") leaveMultiSelect()
      else if (command === "copy" && paths.length > 0) editor.setClipboard({ mode: "copy", paths })
      else if (command === "open") for (const { path, isFile } of selectedItems.slice(0, 12)) isFile && editor.open(path)
      else if (!editable) return false
      else if (command === "cut" && paths.length > 0) editor.setClipboard({ mode: "cut", paths })
      else if (command === "paste") attempt(editor.pasteInto(folder))
      else if (command === "duplicate") attempt((async () => { for (const p of topPaths(paths)) await editor.duplicate(p) })())
      else if (command === "trash" && paths.length > 0) requestDialog({ kind: "delete", paths: topPaths(paths) })
      else if (command === "rename" && paths.length === 1) requestDialog({ kind: "rename", path: paths[0] })
      else if (command === "newFolder") requestDialog({ kind: "createDir", path: folder })
      else return false
      e.preventDefault()
      e.stopPropagation()
      return true
    },
    [editable, leaveMultiSelect, multiSelected, requestDialog, selectAll, selectedItems, setFileError],
  )

  const handleTreeKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null
      if (target && target.closest('input, textarea, select, [contenteditable="true"], [role="menu"]')) return

      if (runCommand(e) || e.metaKey || e.ctrlKey || e.altKey) return

      const key = e.key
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
        if (!row) return
        if (e.shiftKey) {
          const from = flatTreeRows[currentIdx]?.node.path
          if (selectionAnchor === null && from) setSelection([from], from)
          selectClick(row.node.path, { range: true })
        } else if (!multiSelectMode) {
          markOpened(row.node.path)
          if (row.node.isFile) activateFileFromCursor(row.node.path)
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
      flatIndexByPath,
      flatTreeRows,
      isFiltering,
      markOpened,
      multiSelectMode,
      runCommand,
      selectClick,
      selectionAnchor,
      setSelection,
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

  const hiddenItems = useMemo(() => [...hiddenPaths].sort((a, b) => a.localeCompare(b)), [hiddenPaths])
  const expandCollapseState = useMemo(
    () => getExpandCollapseState(allFolderPaths, expandedFolders, rootExpanded),
    [allFolderPaths, expandedFolders, rootExpanded]
  )
  const toggleAction = useMemo(() => getRootToggleAction(expandCollapseState), [expandCollapseState])
  const headerModel = useMemo(() => getRootHeaderModel({ hiddenCount: hiddenItems.length, multiSelectMode, multiSelectedCount: multiSelected.size, hiddenMenuOpen }), [hiddenItems.length, multiSelectMode, multiSelected.size, hiddenMenuOpen])
  const expandAll = () => { setRootExpanded(true); setExpandedFolders(new Set(allFolderPaths)) }
  const collapseAll = () => { setRootExpanded(false); setExpandedFolders(new Set()) }

  return (
    <div role="tree" aria-label="Project files" aria-multiselectable="true" onKeyDown={handleTreeKeyDown} {...rootDrag.target("")} className={`flex h-full min-h-0 select-none flex-1 flex-col overflow-hidden ${rootDrag.over === "" ? DROP_HIGHLIGHT : ""}`}>
      {rootName && !isFiltering && (
        <FileTreeRootHeader rootName={rootName} rootExpanded={rootExpanded} hiddenItems={hiddenItems} headerModel={headerModel} toggleAction={toggleAction} multiSelectMode={multiSelectMode} multiSelectedCount={multiSelected.size} sortMode={sortMode} onSortModeChange={setSortMode} hiddenMenuOpen={hiddenMenuOpen} onHiddenMenuOpenChange={setHiddenMenuOpen} onToggleRoot={() => setRootExpanded((v) => !v)} onToggleExpandCollapse={() => (toggleAction.action === "collapse" ? collapseAll() : expandAll())} onExpandAll={expandAll} onCollapseAll={collapseAll} onToggleMultiSelect={() => (multiSelectMode ? leaveMultiSelect() : setMultiSelectMode(true))} onUnhideItem={togglePathVisibility} onShowAll={() => { showAllPaths(); setHiddenMenuOpen(false) }} />
      )}
      {isFiltering && tree.children.length > 0 && (
        <div className="shrink-0 px-3.5 pb-1.5 text-[12px] text-(--muted)">
          <span className="tabular-nums text-(--cream-dark)">{tree.fileCount}</span> {tree.fileCount === 1 ? "match" : "matches"}
        </div>
      )}
      {hiddenItems.length > 0 && (!rootName || isFiltering) && (
        <div className="flex h-7 shrink-0 items-center justify-between gap-2 pl-3 pr-1.5 text-[12px] text-(--muted)">
          <span className="min-w-0 truncate tabular-nums">{hiddenItems.length} hidden</span>
          <Button
            variant="quiet"
            size="xs"
            onClick={() => { showAllPaths(); setHiddenMenuOpen(false) }}
          >
            Show all
          </Button>
        </div>
      )}
      <div ref={scrollRef} className="no-scrollbar relative flex-1 overflow-y-auto overscroll-contain py-1.5">
        {fileError && (
          <button
            type="button"
            onClick={() => setFileError(null)}
            className="mb-1.5 block w-full px-3 py-1 text-left text-[12px] text-(--sev-high)"
            title="Dismiss"
          >
            {fileError}
          </button>
        )}
        {isFiltering && tree.children.length === 0 && (
          <p className="px-4 py-10 text-center text-[13px] text-(--muted)">No files match</p>
        )}

        {/* Pinned files section */}
        {!isFiltering && pinnedPaths.length > 0 && (
          <div className="pb-3">
            <button
              type="button"
              aria-expanded={pinnedOpen}
              onClick={() => setPinnedOpen((v) => !v)}
              className={cx(SIDEBAR_LABEL, "flex w-full items-center gap-1 text-left hover:text-(--cream)")}
            >
              Pinned
              <AppIcon icon={pinnedOpen ? ChevronDownIcon : ChevronRightIcon} className="size-3" />
            </button>
            {pinnedOpen && (
              <div>
                {pinnedPaths.map((p) => {
                  const name = p.split("/").pop() ?? p
                  return (
                    <div
                      key={p}
                      onClick={() => openTab(p)}
                      title={p}
                      className={treeRow(activeHighlightPath === p)}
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
                        className={ROW_TOOL}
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
          <div className="pb-3">
            <div className={SIDEBAR_LABEL}>Groups</div>
            <div>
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
                      className={treeRow()}
                    >
                      <AppIcon icon={isOpen ? ChevronDownIcon : ChevronRightIcon} className="size-3 shrink-0 text-(--muted)" />
                      <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: g.color }} />
                      <span className="min-w-0 flex-1 truncate">{g.name}</span>
                      <span className="text-[12px] tabular-nums text-(--dim)">{g.paths.length}</span>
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
                          className={cx("size-5", ROW_TOOL)}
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
                        className={cx("size-5 hover:text-(--sev-high)", ROW_TOOL)}
                      />
                    </div>
                    {isOpen && (
                      <div className="pl-4">
                        {g.paths.map((p) => {
                          const name = p.split("/").pop() ?? p
                          return (
                            <div
                              key={p}
                              onClick={() => openTab(p)}
                              title={p}
                              className={treeRow(activeHighlightPath === p)}
                            >
                              <FileIcon name={name} className="!size-3.5 shrink-0" />
                              <span className="min-w-0 flex-1 truncate">{name}</span>
                              <CloseButton
                                size="2xs"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  removePathFromGroup(g.id, p)
                                }}
                                title="Remove from group"
                                aria-label={`Remove ${name} from ${g.name}`}
                                className={ROW_TOOL}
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
                    showIndentGuides={showIndentGuides}
                    toggleFolder={toggleFolder}
                    selectFile={selectFile}
                    openCodeViewer={openCodeViewer}
                    togglePathVisibility={togglePathVisibility}
                    onSelectClick={selectClick}
                    onOpened={markOpened}
                    onMove={editable ? moveInto : undefined}
                    getItems={getItems}
                  />
                )
              })}
            </div>
          )}
        </div>
      </div>
      {(multiSelectMode || multiSelected.size > 1) && (
        <SelectionBar count={multiSelected.size} onClear={leaveMultiSelect}>
          <Button variant="quiet" size="xs" onClick={selectAll} title="Select everything that is listed">All</Button>
          {multiSelected.size > 0 && (
            <>
              <FileRowActionsMenu
                items={selectedItems}
                name="the selected items"
                isHidden={selectedItems.every((item) => isStorePathHidden(item.path, hiddenPaths))}
                onToggleVisibility={() => {
                  const hide = !selectedItems.every((item) => isStorePathHidden(item.path, hiddenPaths))
                  for (const { path } of selectedItems) if (isStorePathHidden(path, hiddenPaths) !== hide) togglePathVisibility(path)
                }}
                alwaysShown
              />
              {editable && (
                <Button
                  variant="quiet"
                  size="xs"
                  iconOnly
                  leadingIcon={Trash2Icon}
                  onClick={() => requestDialog({ kind: "delete", paths: topPaths([...multiSelected]) })}
                  className="hover:text-(--sev-high)"
                  title="Move the selected items to the Trash"
                  aria-label="Move the selected items to the Trash"
                />
              )}
            </>
          )}
        </SelectionBar>
      )}
      {clipboard && clipboard.paths.length > 0 && multiSelected.size < 2 && (
        <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-t border-(--border-pixel) pl-3 pr-1.5 text-[12px] text-(--muted)">
          <span className="min-w-0 truncate tabular-nums">
            {clipboard.mode === "cut" ? "Cut" : "Copied"}{" "}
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

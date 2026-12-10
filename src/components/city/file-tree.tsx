"use client"

import { useMemo, useState, useEffect, useCallback, memo, useRef } from "react"
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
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
import { FileContextMenu, FileRowActionsMenu, useFileCapabilities } from "./editor-pane"
import { useEditorStore, type FileGroup } from "./use-editor-store"
import { listProjectDir, type OpenedTreeEntry } from "@/lib/opened-files"
import { useSettings } from "@/lib/settings"
import type { CitySnapshot } from "@/lib/types/city"
import { isPathHidden as isStorePathHidden, useCityStore } from "./use-city-store"
import { getExtension } from "./extension-filter"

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
  lazyEntries: OpenedTreeEntry[] = []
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
    node.children.sort((a, b) => {
      if (a.isFile !== b.isFile) return a.isFile ? 1 : -1
      return a.name.localeCompare(b.name)
    })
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
function IndentGuides({ depth }: { depth: number }) {
  const show = useSettings((s) => s.indentGuides)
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

function flattenVisibleNodes(node: TreeNode, expandedFolders: Set<string>, isFiltering: boolean): { path: string; isFile: boolean }[] {
  const out: { path: string; isFile: boolean }[] = []
  function walk(n: TreeNode) {
    for (const child of n.children) {
      out.push({ path: child.path, isFile: child.isFile })
      if (!child.isFile && (isFiltering || expandedFolders.has(child.path))) {
        walk(child)
      }
    }
  }
  walk(node)
  return out
}

const TreeNodeItem = memo(function TreeNodeItem({
  node,
  depth,
  expandedFolders,
  toggleFolder,
  searchQuery,
  selectableFiles,
  multiSelectMode,
  multiSelected,
  onMultiSelectClick,
}: {
  node: TreeNode
  depth: number
  expandedFolders: Set<string>
  toggleFolder: (path: string) => void
  searchQuery: string
  selectableFiles: Map<string, number>
  multiSelectMode: boolean
  multiSelected: Set<string>
  onMultiSelectClick: (path: string, shiftKey: boolean) => void
}) {
  // Boolean selectors: a selection or visibility change re-renders only the rows it affects.
  // When an editor tab is open, highlight ONLY the active tab; on the 3D City tab, highlight selectedFile.
  const isHighlighted = useCityStore((s) => {
    const activeTab = useEditorStore.getState().active
    return activeTab ? activeTab === node.path : s.selectedFile === node.path
  })
  const isActiveTab = useEditorStore((s) => s.active === node.path)
  const hasOpenTab = useEditorStore((s) => s.active !== null)
  const isPinned = useEditorStore((s) => node.isFile && (s.pinnedByRepo[s.repoUrl] ?? EMPTY_PINNED).includes(node.path))
  const selectFile = useCityStore((s) => s.selectFile)
  const openCodeViewer = useCityStore((s) => s.openCodeViewer)
  const isPathHidden = useCityStore((s) => isStorePathHidden(node.path, s.hiddenPaths))
  const togglePathVisibility = useCityStore((s) => s.togglePathVisibility)
  const isExpanded = expandedFolders.has(node.path)
  const isHidden = isPathHidden
  const selectableIndex = node.isFile ? selectableFiles.get(node.path) : undefined
  const isInCity = selectableIndex !== undefined && !isHidden
  const isMultiChecked = multiSelected.has(node.path)
  const isRowActive = (hasOpenTab ? isActiveTab : isHighlighted) || isMultiChecked

  // Highlight search matches
  const isMatch = searchQuery && node.name.toLowerCase().includes(searchQuery.toLowerCase())

  // Indent: 8px base + 14px per depth level.
  const indent = depth * 14 + 8

  const checkbox = (multiSelectMode || multiSelected.size > 0) && (
    <button
      type="button"
      aria-label={isMultiChecked ? `Deselect ${node.name}` : `Select ${node.name}`}
      aria-pressed={isMultiChecked}
      onClick={(e) => {
        e.stopPropagation()
        onMultiSelectClick(node.path, e.shiftKey)
      }}
      className={`mr-1.5 flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors ${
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
        className={`group relative mx-1.5 flex h-7 cursor-pointer select-none items-center gap-1 rounded-[7px] pr-1.5 text-[12px] outline-none transition-colors duration-100 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-border-focus-ring ${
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
        {!isRowActive && <IndentGuides depth={depth} />}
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
          isHidden={isPathHidden}
          onToggleVisibility={() => togglePathVisibility(node.path)}
        />
      </div>
      </FileContextMenu>
    )
  }

  return (
    <div>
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
        }`}
        style={{ paddingLeft: indent }}
        role="treeitem"
        tabIndex={0}
        aria-expanded={isExpanded}
        aria-selected={isMultiChecked}
        title={node.path}
        data-folder-path={node.path}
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
        <IndentGuides depth={depth} />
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
          <span className="ml-1 shrink-0 text-[10.5px] tabular-nums text-(--muted)">
            {node.fileCount}
          </span>
        )}
        <FileRowActionsMenu
          path={node.path}
          name={node.name}
          isFile={false}
          isHidden={isPathHidden}
          onToggleVisibility={() => togglePathVisibility(node.path)}
        />
      </div>
      </FileContextMenu>
      {isExpanded &&
        node.children.map((child) => (
          <TreeNodeItem
            key={child.path}
            node={child}
            depth={depth + 1}
            expandedFolders={expandedFolders}
            toggleFolder={toggleFolder}
            searchQuery={searchQuery}
            selectableFiles={selectableFiles}
            multiSelectMode={multiSelectMode}
            multiSelected={multiSelected}
            onMultiSelectClick={onMultiSelectClick}
          />
        ))}
    </div>
  )
})

export function FileTree({ snapshot, selectionSnapshot = snapshot, rootName, repoUrl, filterQuery, onFirstMatchChange }: FileTreeProps) {
  const [rootExpanded, setRootExpanded] = useState(true)
  const selectedFile = useCityStore((s) => s.selectedFile)
  const searchQuery = useCityStore((s) => s.searchQuery)
  const hiddenPaths = useCityStore((s) => s.hiddenPaths)
  const hiddenExtensions = useCityStore((s) => s.hiddenExtensions)
  const showAllPaths = useCityStore((s) => s.showAllPaths)
  const togglePathVisibility = useCityStore((s) => s.togglePathVisibility)
  const openTab = useEditorStore((s) => s.open)
  const togglePin = useEditorStore((s) => s.togglePin)
  const pinPaths = useEditorStore((s) => s.pinPaths)
  const requestDialog = useEditorStore((s) => s.requestDialog)
  const removePathFromGroup = useEditorStore((s) => s.removePathFromGroup)
  const deleteGroup = useEditorStore((s) => s.deleteGroup)
  const pinnedPaths = useEditorStore((s) => s.pinnedByRepo[s.repoUrl] ?? EMPTY_PINNED)
  const fileGroups = useEditorStore((s) => s.groupsByRepo[s.repoUrl] ?? EMPTY_GROUPS)
  const [pinnedOpen, setPinnedOpen] = useState(true)
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => new Set())
  const { editable } = useFileCapabilities()
  const scrollRef = useRef<HTMLDivElement>(null)
  const [lazyEntries, setLazyEntries] = useState<OpenedTreeEntry[]>([])
  const loadedDirsRef = useRef<Set<string>>(new Set())
  const [multiSelectMode, setMultiSelectMode] = useState(false)
  const [multiSelected, setMultiSelected] = useState<Set<string>>(() => new Set())
  const [copiedMulti, setCopiedMulti] = useState(false)
  const anchorPathRef = useRef<string | null>(null)

  useEffect(() => {
    setLazyEntries([])
    loadedDirsRef.current.clear()
    setMultiSelected(new Set())
    setMultiSelectMode(false)
    anchorPathRef.current = null
  }, [snapshot, repoUrl])

  const tree = useMemo(
    () => buildTree(snapshot, hiddenExtensions, filterQuery, lazyEntries),
    [hiddenExtensions, snapshot, filterQuery, lazyEntries]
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

  useEffect(() => {
    if (!selectedFile) return

    const timeoutId = window.setTimeout(() => {
      const container = scrollRef.current
      const selectedRow = container?.querySelector<HTMLElement>('[data-selected-file="true"]')
      if (!selectedRow || !container) return
      const cRect = container.getBoundingClientRect()
      const rRect = selectedRow.getBoundingClientRect()
      // Only scroll if the row is actually outside the visible scroll area (avoids jank on direct tree clicks).
      if (rRect.top < cRect.top || rRect.bottom > cRect.bottom) {
        selectedRow.scrollIntoView({ block: "nearest", behavior: "auto" })
      }
    }, 30)

    return () => window.clearTimeout(timeoutId)
  }, [selectedFile])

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
        const row = scrollRef.current?.querySelector<HTMLElement>(`[data-folder-path="${CSS.escape(folder)}"]`)
        row?.scrollIntoView({ block: "center", behavior: "smooth" })
        row?.focus({ preventScroll: true })
      }, 90)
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
        const row = scrollRef.current?.querySelector<HTMLElement>(`[data-file-path="${CSS.escape(filePath)}"]`)
        row?.scrollIntoView({ block: "center", behavior: "smooth" })
        row?.focus({ preventScroll: true })
      }, 90)
    }
    window.addEventListener("codecity:reveal-folder", onRevealFolder)
    window.addEventListener("codecity:reveal-file", onRevealFile)
    return () => {
      window.removeEventListener("codecity:reveal-folder", onRevealFolder)
      window.removeEventListener("codecity:reveal-file", onRevealFile)
    }
  }, [])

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

  const visibleFlat = useMemo(
    () => flattenVisibleNodes(tree, expandedFolders, isFiltering),
    [tree, expandedFolders, isFiltering]
  )

  const handleMultiSelectClick = useCallback(
    (path: string, shiftKey: boolean) => {
      setMultiSelected((prev) => {
        const next = new Set(prev)
        if (shiftKey && anchorPathRef.current) {
          const a = visibleFlat.findIndex((n) => n.path === anchorPathRef.current)
          const b = visibleFlat.findIndex((n) => n.path === path)
          if (a >= 0 && b >= 0) {
            const [lo, hi] = a < b ? [a, b] : [b, a]
            for (let i = lo; i <= hi; i++) next.add(visibleFlat[i].path)
            return next
          }
        }
        if (next.has(path)) next.delete(path)
        else next.add(path)
        anchorPathRef.current = path
        return next
      })
    },
    [visibleFlat]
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
    const fileSet = new Set(visibleFlat.filter((n) => n.isFile).map((n) => n.path))
    return [...multiSelected].filter((p) => fileSet.has(p))
  }, [multiSelected, visibleFlat])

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
      const rows = Array.from(container.querySelectorAll<HTMLElement>('[role="treeitem"]'))
      if (rows.length === 0) return

      e.preventDefault()
      e.stopPropagation()

      const activeEl = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[role="treeitem"]')
      let currentIdx = activeEl ? rows.indexOf(activeEl) : -1
      if (currentIdx === -1) {
        const selectedRow = container.querySelector<HTMLElement>('[data-selected-file="true"]')
        currentIdx = selectedRow ? rows.indexOf(selectedRow) : 0
      }
      const currentRow = rows[currentIdx]

      const focusRow = (row: HTMLElement | undefined) => {
        if (!row) return
        row.focus({ preventScroll: true })
        row.scrollIntoView({ block: "nearest", behavior: "auto" })
        const filePath = row.dataset.filePath
        if (filePath) {
          if (e.shiftKey && (multiSelectMode || multiSelected.size > 0)) {
            handleMultiSelectClick(filePath, true)
          } else if (!multiSelectMode) {
            activateFileFromCursor(filePath)
          }
        }
      }

      if (key === "ArrowDown" || key === "ArrowUp") {
        const delta = key === "ArrowDown" ? 1 : -1
        const nextIdx = Math.max(0, Math.min(rows.length - 1, currentIdx + delta))
        if (nextIdx !== currentIdx || document.activeElement !== rows[nextIdx]) {
          focusRow(rows[nextIdx])
        }
        return
      }

      if (key === "Home") {
        focusRow(rows[0])
        return
      }

      if (key === "End") {
        focusRow(rows[rows.length - 1])
        return
      }

      if (key === "ArrowRight") {
        if (!currentRow) return
        const folderPath = currentRow.dataset.folderPath
        const isRoot = currentRow.dataset.rootFolder === "true"
        const expanded = currentRow.getAttribute("aria-expanded") === "true"
        if (isRoot) {
          if (!expanded) setRootExpanded(true)
          else if (currentIdx + 1 < rows.length) focusRow(rows[currentIdx + 1])
        } else if (folderPath) {
          if (!expanded) toggleFolder(folderPath)
          else if (currentIdx + 1 < rows.length) focusRow(rows[currentIdx + 1])
        }
        return
      }

      if (key === "ArrowLeft") {
        if (!currentRow) return
        const folderPath = currentRow.dataset.folderPath
        const isRoot = currentRow.dataset.rootFolder === "true"
        const expanded = currentRow.getAttribute("aria-expanded") === "true"
        if (isRoot) {
          if (expanded) setRootExpanded(false)
          return
        }
        if (folderPath && expanded) {
          toggleFolder(folderPath)
          return
        }
        const itemPath = folderPath ?? currentRow.dataset.filePath
        if (itemPath) {
          const slash = itemPath.lastIndexOf("/")
          if (slash > 0) {
            const parentPath = itemPath.slice(0, slash)
            const parentRow = container.querySelector<HTMLElement>(`[data-folder-path="${CSS.escape(parentPath)}"]`)
            if (parentRow) {
              focusRow(parentRow)
              return
            }
          }
          const rootRow = container.querySelector<HTMLElement>('[data-root-folder="true"]')
          if (rootRow) focusRow(rootRow)
        }
      }
    },
    [activateFileFromCursor, editable, handleMultiSelectClick, multiSelectMode, multiSelected.size, requestDialog, toggleFolder]
  )

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      {isFiltering && tree.children.length > 0 && (
        <div className="shrink-0 px-3.5 pb-1.5 text-[12px] text-(--muted)">
          <span className="tabular-nums text-(--cream-dark)">{tree.fileCount}</span> {tree.fileCount === 1 ? "match" : "matches"}
        </div>
      )}
      <div
        ref={scrollRef}
        role="tree"
        aria-label="Project files"
        aria-multiselectable="true"
        onKeyDown={handleTreeKeyDown}
        className="no-scrollbar flex-1 overflow-y-auto overscroll-contain py-1.5"
      >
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
                        className="opacity-0 transition-opacity group-hover:opacity-100"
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
                          className="size-5 opacity-0 transition-opacity group-hover:opacity-100"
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
                        className="size-5 opacity-0 transition-opacity hover:text-(--sev-high) group-hover:opacity-100"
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
                                className="opacity-0 transition-opacity group-hover:opacity-100"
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
        {rootName && !isFiltering && (
          <div
            role="treeitem"
            aria-expanded={rootExpanded}
            data-root-folder="true"
            tabIndex={0}
            onClick={(e) => {
              e.currentTarget.focus({ preventScroll: true })
              setRootExpanded((v) => !v)
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault()
                setRootExpanded((v) => !v)
              }
            }}
            className="group mx-1.5 mb-0.5 flex h-7 cursor-pointer select-none items-center rounded-md px-2 text-[12px] text-(--cream) outline-none transition-colors hover:bg-(--bg-raised) focus:bg-(--bg-raised) focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-border-focus-ring"
          >
            <span className="flex w-4 shrink-0 items-center justify-center text-(--muted)">
              <AppIcon icon={rootExpanded ? ChevronDownIcon : ChevronRightIcon} className="size-3.5" />
            </span>
            <FileIcon name={rootName} folder expanded={rootExpanded} className="mr-1.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate font-semibold">{rootName}</span>
            <Button
              variant="quiet"
              size="xs"
              iconOnly
              leadingIcon={MultiSelectIcon}
              onClick={(e) => {
                e.stopPropagation()
                setMultiSelectMode((v) => {
                  if (v) setMultiSelected(new Set())
                  return !v
                })
              }}
              title={multiSelectMode ? "Exit multi-select (Esc)" : "Multi-select files (or ⌘/Shift+Click)"}
              aria-label={multiSelectMode ? "Exit multi-select" : "Multi-select files"}
              aria-pressed={multiSelectMode}
              className={`mr-0.5 size-5 ${
                multiSelectMode || multiSelected.size > 0
                  ? "bg-primary/15 text-primary opacity-100"
                  : "opacity-0 group-hover:opacity-100 focus:opacity-100"
              }`}
            />
            <FileRowActionsMenu
              path=""
              name={rootName}
              isFile={false}
              isHidden={false}
              onToggleVisibility={showAllPaths}
            />
          </div>
        )}
        {(rootExpanded || isFiltering || !rootName) &&
          tree.children.map((child) => (
            <TreeNodeItem
              key={child.path}
              node={child}
              depth={rootName && !isFiltering ? 1 : 0}
              expandedFolders={expandedFolders}
              toggleFolder={toggleFolder}
              searchQuery={searchQuery}
              selectableFiles={selectableFiles}
              multiSelectMode={multiSelectMode}
              multiSelected={multiSelected}
              onMultiSelectClick={handleMultiSelectClick}
            />
          ))}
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
      {hiddenPaths.size > 0 && (
        <div className="flex shrink-0 items-center justify-between border-t border-(--border-pixel) px-3.5 py-2">
          <span className="text-[12px] text-(--sev-med)">
            <span className="tabular-nums">{hiddenPaths.size}</span> hidden
          </span>
          <Button variant="secondary" size="xs" onClick={showAllPaths}>
            Show all
          </Button>
        </div>
      )}
    </div>
  )
}

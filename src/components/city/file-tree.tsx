"use client"

import { useMemo, useState, useEffect, useCallback, memo, useRef } from "react"
import { ChevronDownIcon, ChevronRightIcon, FileSearchIcon } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { FileIcon } from "./file-icons"
import { FileContextMenu, FileRowActionsMenu } from "./editor-pane"
import { useEditorStore } from "./use-editor-store"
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
          className="pointer-events-none absolute inset-y-0 w-px bg-(--border-pixel)"
          style={{ left: 8 + i * 16 + 7 }}
        />
      ))}
    </>
  )
}

const TreeNodeItem = memo(function TreeNodeItem({
  node,
  depth,
  expandedFolders,
  toggleFolder,
  searchQuery,
  selectableFiles,
}: {
  node: TreeNode
  depth: number
  expandedFolders: Set<string>
  toggleFolder: (path: string) => void
  searchQuery: string
  selectableFiles: Map<string, number>
}) {
  // Boolean selectors: a selection or visibility change re-renders only the rows it affects.
  const isSelected = useCityStore((s) => s.selectedFile === node.path)
  const isActiveTab = useEditorStore((s) => s.active === node.path)
  const selectFile = useCityStore((s) => s.selectFile)
  const openCodeViewer = useCityStore((s) => s.openCodeViewer)
  const isPathHidden = useCityStore((s) => isStorePathHidden(node.path, s.hiddenPaths))
  const togglePathVisibility = useCityStore((s) => s.togglePathVisibility)
  const isExpanded = expandedFolders.has(node.path)
  const isHidden = isPathHidden
  const selectableIndex = node.isFile ? selectableFiles.get(node.path) : undefined
  const isInCity = selectableIndex !== undefined && !isHidden
  const isHighlighted = isSelected || isActiveTab

  // Highlight search matches
  const isMatch = searchQuery && node.name.toLowerCase().includes(searchQuery.toLowerCase())

  // Indent: 8px base + 16px per depth level. Files and folders share one
  // column grid: a 16px chevron slot (empty for files), then the icon.
  const indent = depth * 16 + 8

  if (node.isFile) {
    return (
      <FileContextMenu path={node.path} isFile>
      <div
        className={`group relative mx-1.5 flex h-7 cursor-pointer select-none items-center rounded-md pr-2 text-[12px] transition-colors ${
          isHighlighted
            ? "bg-(--bg-on) text-(--cream) shadow-[inset_0_0_0_1px_var(--border-light)]"
            : isHidden
              ? "text-(--muted)"
              : isMatch
                ? "bg-[color-mix(in_srgb,var(--lime)_6%,transparent)] text-primary"
                : "text-(--cream-dark) hover:bg-(--bg-raised) hover:text-(--cream)"
        }`}
        style={{ paddingLeft: indent }}
        role="treeitem"
        tabIndex={0}
        aria-selected={isHighlighted}
        title={node.path}
        data-file-path={node.path}
        data-selected-file={isHighlighted ? "true" : undefined}
        onClick={() => {
          if (isInCity) selectFile(node.path, selectableIndex)
          else openCodeViewer(node.path)
        }}
        onDoubleClick={() => {
          openCodeViewer(node.path)
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return
          if (e.key === "Enter") {
            e.preventDefault()
            if (isInCity && !isSelected) selectFile(node.path, selectableIndex)
            else openCodeViewer(node.path)
          } else if (e.key === " ") {
            e.preventDefault()
            if (isInCity) selectFile(node.path, selectableIndex)
            else openCodeViewer(node.path)
          }
        }}
      >
        <IndentGuides depth={depth} />
        <span className="w-4 shrink-0" aria-hidden="true" />
        <FileIcon
          name={node.name}
          color={node.districtColor}
          className={`mr-1.5 ${isHidden ? "opacity-30" : ""}`}
        />
        <span className={`flex-1 truncate ${isHidden ? "line-through" : ""}`}>{node.name}</span>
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
        className={`group relative mx-1.5 flex h-7 cursor-pointer select-none items-center rounded-md pr-2 text-[12px] transition-colors ${
          isHidden
            ? "text-(--muted)"
            : isMatch
              ? "text-primary"
              : "text-(--cream-dark) hover:bg-(--bg-raised) hover:text-(--cream)"
        }`}
        style={{ paddingLeft: indent }}
        role="treeitem"
        tabIndex={0}
        aria-expanded={isExpanded}
        title={node.path}
        onClick={() => toggleFolder(node.path)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            toggleFolder(node.path)
          } else if ((e.key === "ArrowRight" && !isExpanded) || (e.key === "ArrowLeft" && isExpanded)) {
            e.preventDefault()
            toggleFolder(node.path)
          }
        }}
      >
        <IndentGuides depth={depth} />
        <span className="flex w-4 shrink-0 items-center justify-center text-(--muted) group-hover:text-(--cream-dark)">
          <AppIcon icon={isExpanded ? ChevronDownIcon : ChevronRightIcon} className="size-3.5" />
        </span>
        <FileIcon
          name={node.name}
          folder
          expanded={isExpanded}
          className={`mr-1.5 ${isHidden ? "opacity-30" : ""}`}
        />
        <span className={`flex-1 truncate font-semibold ${isHidden ? "line-through" : ""}`}>{node.name}</span>
        {node.fileCount > 0 && (
          <span className="mr-1 text-[11px] tabular-nums text-(--muted)">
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
  const scrollRef = useRef<HTMLDivElement>(null)
  const [lazyEntries, setLazyEntries] = useState<OpenedTreeEntry[]>([])
  const loadedDirsRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    setLazyEntries([])
    loadedDirsRef.current.clear()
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
      selectedRow?.scrollIntoView({ block: "nearest", behavior: "smooth" })
    }, 40)

    return () => window.clearTimeout(timeoutId)
    // Not keyed on expandedFolders: opening or closing a folder must not scroll
    // back to the selection. Ancestors are expanded in the same commit, before this runs.
  }, [selectedFile])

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

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      {isFiltering && tree.children.length > 0 && (
        <div className="shrink-0 px-3.5 pb-1.5 text-[12px] text-(--muted)">
          <span className="tabular-nums text-(--cream-dark)">{tree.fileCount}</span> {tree.fileCount === 1 ? "match" : "matches"}
        </div>
      )}
      <div ref={scrollRef} role="tree" aria-label="Project files" className="flex-1 overflow-y-auto overscroll-contain py-1.5 scroll-thin">
        {isFiltering && tree.children.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
            <AppIcon icon={FileSearchIcon} className="size-5 text-(--dim)" />
            <p className="text-[12px] text-(--muted)">No files match</p>
          </div>
        )}
        {rootName && !isFiltering && (
          <div
            role="treeitem"
            aria-expanded={rootExpanded}
            tabIndex={0}
            onClick={() => setRootExpanded((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault()
                setRootExpanded((v) => !v)
              }
            }}
            className="group mx-1.5 mb-0.5 flex h-7 cursor-pointer select-none items-center rounded-md px-2 text-[12px] text-(--cream) transition-colors hover:bg-(--bg-raised)"
          >
            <span className="flex w-4 shrink-0 items-center justify-center text-(--muted)">
              <AppIcon icon={rootExpanded ? ChevronDownIcon : ChevronRightIcon} className="size-3.5" />
            </span>
            <FileIcon name={rootName} folder expanded={rootExpanded} className="mr-1.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate font-semibold">{rootName}</span>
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
            />
          ))}
      </div>
      {hiddenPaths.size > 0 && (
        <div className="flex shrink-0 items-center justify-between border-t border-(--border-pixel) px-3.5 py-2">
          <span className="text-[12px] text-(--sev-med)">
            <span className="tabular-nums">{hiddenPaths.size}</span> hidden
          </span>
          <button
            onClick={showAllPaths}
            className="h-6 rounded-full bg-[color-mix(in_srgb,var(--sev-med)_14%,transparent)] px-2.5 text-[12px] text-(--sev-med) transition-colors active:translate-y-px hover:bg-[color-mix(in_srgb,var(--sev-med)_22%,transparent)] rounded-full"
          >
            Show all
          </button>
        </div>
      )}
    </div>
  )
}

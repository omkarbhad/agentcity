"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Button } from "@/components/base/buttons/button"
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/base/context-menu/context-menu"
import { FileIcon } from "@/components/city/file-icons"
import { AppIcon } from "@/components/ui/app-icon"
import {
  Building2Icon,
  CheckIcon,
  CheckSquareIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  FolderOpenIcon,
  MultiSelectIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
} from "@/components/ui/icons"
import type { BrowseEntry } from "@/lib/tauri"
import { cn } from "@codecity/ui/lib/utils"
import { DROP_HIGHLIGHT, parentPath, useDragMove } from "./drag-move"

export interface BrowseFileTreeProps {
  rootPath: string
  rootLabel: string
  childrenByDir: Record<string, BrowseEntry[]>
  expandedDirs: Set<string>
  loadingDirs: Set<string>
  activeFolder: string
  activeTabPath: string | null
  showHidden: boolean
  loading: boolean
  error: string | null
  onToggleFolder: (dirPath: string) => void
  onOpenFile: (filePath: string) => void
  /** Switch the active file tab in-place during keyboard navigation (falls back to onOpenFile). */
  onSwitchFile?: (filePath: string) => void
  onOpenRoot: (dirPath: string) => void
  onCreateCity: (dirPath: string) => void
  onRequestRename?: (path: string) => void
  onRequestTrash: (paths: string[]) => void
  /** Drag and drop: move items into a folder. */
  onMovePaths?: (paths: string[], destDir: string) => void
}

/**
 * Local filesystem sidebar tree using the exact same compact row design,
 * multi-select checkboxes, Shift-range selection, and bulk action bar as
 * City's `FileTree`: plus `Move to Trash` support for single or bulk items.
 */
export function BrowseFileTree({
  rootPath,
  rootLabel,
  childrenByDir,
  expandedDirs,
  loadingDirs,
  activeFolder,
  activeTabPath,
  showHidden,
  loading,
  error,
  onToggleFolder,
  onOpenFile,
  onSwitchFile,
  onOpenRoot,
  onCreateCity,
  onRequestRename,
  onRequestTrash,
  onMovePaths,
}: BrowseFileTreeProps) {
  const drag = useDragMove(onMovePaths)
  const [multiSelectMode, setMultiSelectMode] = useState(false)
  const [multiSelected, setMultiSelected] = useState<Set<string>>(() => new Set())
  const [copiedMulti, setCopiedMulti] = useState(false)
  const lastClickedRef = useRef<string | null>(null)
  const treeRef = useRef<HTMLDivElement>(null)

  // Clear selection when switching root folder
  useEffect(() => {
    setMultiSelected(new Set())
    setMultiSelectMode(false)
    lastClickedRef.current = null
  }, [rootPath])

  // Flatten visible entries in tree order for Shift+click range selection
  const { visibleOrder, entryByPath } = useMemo(() => {
    const order: string[] = []
    const map = new Map<string, BrowseEntry>()
    const walk = (dirPath: string) => {
      if (!expandedDirs.has(dirPath)) return
      const entries = childrenByDir[dirPath] ?? []
      for (const entry of entries) {
        if (!showHidden && entry.isHidden) continue
        order.push(entry.path)
        map.set(entry.path, entry)
        if (entry.isDir) walk(entry.path)
      }
    }
    if (rootPath) walk(rootPath)
    return { visibleOrder: order, entryByPath: map }
  }, [rootPath, childrenByDir, expandedDirs, showHidden])

  const handleMultiSelectClick = useCallback(
    (path: string, shiftKey: boolean) => {
      setMultiSelected((prev) => {
        const next = new Set(prev)
        if (shiftKey && lastClickedRef.current && lastClickedRef.current !== path) {
          const a = visibleOrder.indexOf(lastClickedRef.current)
          const b = visibleOrder.indexOf(path)
          if (a !== -1 && b !== -1) {
            const [start, end] = a < b ? [a, b] : [b, a]
            for (let i = start; i <= end; i++) {
              next.add(visibleOrder[i])
            }
            return next
          }
        }
        if (next.has(path)) next.delete(path)
        else next.add(path)
        return next
      })
      lastClickedRef.current = path
    },
    [visibleOrder],
  )

  const selectedPaths = useMemo(() => [...multiSelected], [multiSelected])
  const selectedFilePaths = useMemo(
    () => selectedPaths.filter((p) => {
      const e = entryByPath.get(p)
      return e && !e.isDir
    }),
    [selectedPaths, entryByPath],
  )

  const clearSelection = useCallback(() => {
    setMultiSelected(new Set())
    setMultiSelectMode(false)
  }, [])

  const handleTreeKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (target && target.closest('input, textarea, select, [contenteditable="true"], [role="menu"]')) return

      const key = e.key
      if (key === "F2" && onRequestRename) {
        const container = treeRef.current
        const activeEl = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[role="treeitem"]')
        const itemPath = activeEl?.dataset.filePath ?? activeEl?.dataset.dirPath
        if (container && activeEl && container.contains(activeEl) && itemPath && itemPath !== rootPath) {
          e.preventDefault()
          e.stopPropagation()
          onRequestRename(itemPath)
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

      const container = treeRef.current
      if (!container) return
      const rows = Array.from(container.querySelectorAll<HTMLElement>('[role="treeitem"]'))
      if (rows.length === 0) return

      e.preventDefault()
      e.stopPropagation()

      const activeEl = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[role="treeitem"]')
      let currentIdx = activeEl ? rows.indexOf(activeEl) : -1
      if (currentIdx === -1) {
        const selectedRow =
          (activeTabPath
            ? container.querySelector<HTMLElement>(`[data-file-path="${CSS.escape(activeTabPath)}"]`)
            : null) ?? container.querySelector<HTMLElement>('[aria-selected="true"]')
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
            ;(onSwitchFile ?? onOpenFile)(filePath)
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
        const dirPath = currentRow.dataset.dirPath
        if (!dirPath) return
        const expanded = currentRow.getAttribute("aria-expanded") === "true"
        if (!expanded) onToggleFolder(dirPath)
        else if (currentIdx + 1 < rows.length) focusRow(rows[currentIdx + 1])
        return
      }

      if (key === "ArrowLeft") {
        if (!currentRow) return
        const dirPath = currentRow.dataset.dirPath
        const expanded = currentRow.getAttribute("aria-expanded") === "true"
        if (dirPath && expanded) {
          onToggleFolder(dirPath)
          return
        }
        const itemPath = dirPath ?? currentRow.dataset.filePath
        if (itemPath && itemPath !== rootPath) {
          const slash = itemPath.lastIndexOf("/")
          if (slash > 0) {
            const parentPath = itemPath.slice(0, slash)
            const parentRow = container.querySelector<HTMLElement>(`[data-dir-path="${CSS.escape(parentPath)}"]`)
            if (parentRow) {
              focusRow(parentRow)
              return
            }
          }
        }
      }
    },
    [activeTabPath, handleMultiSelectClick, multiSelectMode, multiSelected.size, onOpenFile, onRequestRename, onSwitchFile, onToggleFolder, rootPath],
  )

  const renderRows = (dirPath: string, depth: number): React.ReactNode => {
    const entries = childrenByDir[dirPath] ?? []
    const visible = showHidden ? entries : entries.filter((e) => !e.isHidden)

    return visible.map((entry) => {
      const indent = depth * 14 + 8
      const isChecked = multiSelected.has(entry.path)

      if (entry.isDir) {
        const expanded = expandedDirs.has(entry.path)
        const isLoading = loadingDirs.has(entry.path)
        const isTarget = activeFolder === entry.path && !activeTabPath
        return (
          <div key={entry.path}>
            <ContextMenuTrigger>
              <div
                role="treeitem"
                aria-expanded={expanded}
                aria-selected={isChecked || isTarget}
                data-dir-path={entry.path}
                tabIndex={0}
                {...drag.source(() => (isChecked && selectedPaths.length > 1 ? selectedPaths : [entry.path]))}
                {...drag.target(entry.path)}
                onClick={(e) => {
                  e.currentTarget.focus({ preventScroll: true })
                  if (e.metaKey || e.ctrlKey || e.shiftKey || multiSelectMode) {
                    e.preventDefault()
                    handleMultiSelectClick(entry.path, e.shiftKey)
                    return
                  }
                  onToggleFolder(entry.path)
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault()
                    if (multiSelectMode) handleMultiSelectClick(entry.path, e.shiftKey)
                    else onToggleFolder(entry.path)
                  }
                }}
                style={{ paddingLeft: indent }}
                title={entry.path}
                className={cn(
                  "group relative mx-1.5 flex h-7 cursor-pointer select-none items-center rounded-md pr-1.5 text-[12px] outline-none transition-colors focus:bg-(--bg-raised) focus:text-(--cream) focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-border-focus-ring",
                  isChecked
                    ? "bg-primary/12 text-(--cream)"
                    : isTarget
                      ? "bg-(--bg-on) text-(--cream)"
                      : "text-(--cream-dark) hover:bg-(--bg-raised) hover:text-(--cream)",
                  drag.isDragging(entry.path) && "scale-[0.98] opacity-45",
                  drag.over === entry.path && DROP_HIGHLIGHT,
                )}
              >
                {multiSelectMode ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={isChecked ? `Deselect ${entry.name}` : `Select ${entry.name}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      handleMultiSelectClick(entry.path, e.shiftKey)
                    }}
                    className="mr-1 flex size-4 shrink-0 items-center justify-center text-(--muted) hover:text-(--cream)"
                  >
                    <AppIcon
                      icon={isChecked ? CheckSquareIcon : SquareIcon}
                      className={isChecked ? "size-3.5 text-primary" : "size-3.5"}
                    />
                  </button>
                ) : null}
                <span
                  onClick={(e) => {
                    if (!multiSelectMode) return
                    e.stopPropagation()
                    onToggleFolder(entry.path)
                  }}
                  className="flex w-4 shrink-0 items-center justify-center text-(--muted)"
                >
                  <AppIcon icon={expanded ? ChevronDownIcon : ChevronRightIcon} className="size-3.5" />
                </span>
                <FileIcon name={entry.name} folder expanded={expanded} className="mr-1.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate font-medium">{entry.name}</span>
                {isLoading && <span className="mr-1 text-[10px] text-(--muted)">…</span>}
              </div>

              <ContextMenu
                aria-label={`${entry.name} actions`}
                onAction={(key) => {
                  if (key === "city") onCreateCity(entry.path)
                  else if (key === "root") onOpenRoot(entry.path)
                  else if (key === "rename") onRequestRename?.(entry.path)
                  else if (key === "copy") void navigator.clipboard.writeText(entry.path)
                  else if (key === "trash") {
                    const targets = isChecked && selectedPaths.length > 1 ? selectedPaths : [entry.path]
                    onRequestTrash(targets)
                  }
                }}
              >
                <ContextMenuItem id="city">Create City from folder</ContextMenuItem>
                <ContextMenuItem id="root">Open as root folder</ContextMenuItem>
                <ContextMenuSeparator />
                {onRequestRename && <ContextMenuItem id="rename" shortcut="F2">Rename…</ContextMenuItem>}
                <ContextMenuItem id="copy">Copy path</ContextMenuItem>
                <ContextMenuItem id="trash" variant="danger">
                  {isChecked && selectedPaths.length > 1
                    ? `Move ${selectedPaths.length} items to Trash`
                    : "Move to Trash"}
                </ContextMenuItem>
              </ContextMenu>
            </ContextMenuTrigger>
            {expanded && renderRows(entry.path, depth + 1)}
          </div>
        )
      }

      const isActive = activeTabPath === entry.path
      return (
        <ContextMenuTrigger key={entry.path}>
          <div
            role="treeitem"
            aria-selected={isChecked || isActive}
            tabIndex={0}
            {...drag.source(() => (isChecked && selectedPaths.length > 1 ? selectedPaths : [entry.path]))}
            {...drag.target(parentPath(entry.path))}
            onClick={(e) => {
              e.currentTarget.focus({ preventScroll: true })
              if (e.metaKey || e.ctrlKey || e.shiftKey || multiSelectMode) {
                e.preventDefault()
                handleMultiSelectClick(entry.path, e.shiftKey)
                return
              }
              onOpenFile(entry.path)
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault()
                if (multiSelectMode) handleMultiSelectClick(entry.path, e.shiftKey)
                else onOpenFile(entry.path)
              }
            }}
            style={{ paddingLeft: indent }}
            data-file-path={entry.path}
            title={entry.path}
            className={cn(
              "group relative mx-1.5 flex h-7 cursor-pointer select-none items-center rounded-md pr-2 text-[12px] outline-none transition-[transform,opacity,background-color,box-shadow] duration-150 ease-out focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-border-focus-ring",
              drag.isDragging(entry.path) && "scale-[0.98] opacity-45",
              isChecked
                ? "bg-primary/12 text-(--cream)"
                : isActive
                  ? "bg-(--bg-on) text-(--cream) shadow-[inset_0_0_0_1px_var(--border-light)]"
                  : "text-(--cream-dark) hover:bg-(--bg-raised) hover:text-(--cream)",
            )}
          >
            {multiSelectMode ? (
              <button
                type="button"
                tabIndex={-1}
                aria-label={isChecked ? `Deselect ${entry.name}` : `Select ${entry.name}`}
                onClick={(e) => {
                  e.stopPropagation()
                  handleMultiSelectClick(entry.path, e.shiftKey)
                }}
                className="mr-1 flex size-4 shrink-0 items-center justify-center text-(--muted) hover:text-(--cream)"
              >
                <AppIcon
                  icon={isChecked ? CheckSquareIcon : SquareIcon}
                  className={isChecked ? "size-3.5 text-primary" : "size-3.5"}
                />
              </button>
            ) : (
              <span className="w-4 shrink-0" aria-hidden="true" />
            )}
            <FileIcon name={entry.name} className="mr-1.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
          </div>

          <ContextMenu
            aria-label={`${entry.name} actions`}
            onAction={(key) => {
              if (key === "open") onOpenFile(entry.path)
              else if (key === "rename") onRequestRename?.(entry.path)
              else if (key === "copy") void navigator.clipboard.writeText(entry.path)
              else if (key === "trash") {
                const targets = isChecked && selectedPaths.length > 1 ? selectedPaths : [entry.path]
                onRequestTrash(targets)
              }
            }}
          >
            <ContextMenuItem id="open">Open in viewer</ContextMenuItem>
            <ContextMenuSeparator />
            {onRequestRename && <ContextMenuItem id="rename" shortcut="F2">Rename…</ContextMenuItem>}
            <ContextMenuItem id="copy">Copy path</ContextMenuItem>
            <ContextMenuItem id="trash" variant="danger">
              {isChecked && selectedPaths.length > 1
                ? `Move ${selectedPaths.length} items to Trash`
                : "Move to Trash"}
            </ContextMenuItem>
          </ContextMenu>
        </ContextMenuTrigger>
      )
    })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={treeRef}
        role="tree"
        aria-label="Local files"
        aria-multiselectable="true"
        onKeyDown={handleTreeKeyDown}
        className="no-scrollbar min-h-0 flex-1 select-none overflow-y-auto py-1.5"
      >
        {loading && <p className="px-3.5 py-6 text-[12px] text-(--muted)">Loading folder…</p>}
        {error && <p className="px-3.5 py-6 text-[12px] text-(--sev-high)">{error}</p>}
        {!loading && !error && rootPath && (
          <div>
            <ContextMenuTrigger>
              <div
                role="treeitem"
                aria-expanded={expandedDirs.has(rootPath)}
                data-dir-path={rootPath}
                tabIndex={0}
                {...drag.target(rootPath)}
                onClick={(e) => {
                  e.currentTarget.focus({ preventScroll: true })
                  onToggleFolder(rootPath)
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault()
                    onToggleFolder(rootPath)
                  }
                }}
                style={{ paddingLeft: 8 }}
                title={rootPath}
                className={cn(
                  "group relative mx-1.5 flex h-7 cursor-pointer select-none items-center rounded-md pr-1 text-[12px] outline-none transition-colors focus:bg-(--bg-raised) focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-border-focus-ring",
                  activeFolder === rootPath && !activeTabPath
                    ? "bg-(--bg-on) text-(--cream)"
                    : "text-(--cream) hover:bg-(--bg-raised)",
                  drag.over === rootPath && DROP_HIGHLIGHT,
                )}
              >
                <span className="flex w-4 shrink-0 items-center justify-center text-(--muted)">
                  <AppIcon
                    icon={expandedDirs.has(rootPath) ? ChevronDownIcon : ChevronRightIcon}
                    className="size-3.5"
                  />
                </span>
                <FileIcon
                  name={rootLabel}
                  folder
                  expanded={expandedDirs.has(rootPath)}
                  className="mr-1.5 shrink-0"
                />
                <span className="min-w-0 flex-1 truncate font-semibold">{rootLabel}</span>
                <Button
                  variant="quiet"
                  size="xs"
                  iconOnly
                  leadingIcon={MultiSelectIcon}
                  aria-label={multiSelectMode ? "Exit multi-select" : "Select multiple files"}
                  aria-pressed={multiSelectMode}
                  title={multiSelectMode ? "Exit multi-select" : "Select multiple files (or ⌘/Shift-click)"}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (multiSelectMode) clearSelection()
                    else setMultiSelectMode(true)
                  }}
                  className={cn(
                    "size-5.5 p-0 transition-opacity",
                    multiSelectMode
                      ? "bg-primary/15 text-primary opacity-100"
                      : "opacity-0 group-hover:opacity-100 focus:opacity-100",
                  )}
                />
              </div>

              <ContextMenu
                aria-label={`${rootLabel} actions`}
                onAction={(key) => {
                  if (key === "city") onCreateCity(rootPath)
                  else if (key === "copy") void navigator.clipboard.writeText(rootPath)
                }}
              >
                <ContextMenuItem id="city">Create City from folder</ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem id="copy">Copy path</ContextMenuItem>
              </ContextMenu>
            </ContextMenuTrigger>

            {expandedDirs.has(rootPath) && renderRows(rootPath, 1)}
          </div>
        )}
      </div>

      {/* Multi-select bulk action bar: identical pattern to City FileTree */}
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
                void navigator.clipboard.writeText(selectedPaths.join("\n")).then(() => {
                  setCopiedMulti(true)
                  window.setTimeout(() => setCopiedMulti(false), 1500)
                })
              }}
              title="Copy selected paths"
            >
              {copiedMulti ? "Copied" : "Copy"}
            </Button>
            {selectedFilePaths.length > 0 && (
              <Button
                variant="secondary"
                size="xs"
                leadingIcon={FolderOpenIcon}
                onClick={() => {
                  for (const p of selectedFilePaths.slice(0, 12)) onOpenFile(p)
                  clearSelection()
                }}
                title={`Open ${Math.min(selectedFilePaths.length, 12)} selected file(s)`}
              >
                Open
              </Button>
            )}
            <Button
              variant="danger"
              size="xs"
              iconOnly
              leadingIcon={Trash2Icon}
              onClick={() => {
                onRequestTrash(selectedPaths)
                clearSelection()
              }}
              title={`Move ${multiSelected.size} item(s) to Trash`}
              aria-label={`Move ${multiSelected.size} item(s) to Trash`}
            />
            <Button
              variant="quiet"
              size="xs"
              iconOnly
              leadingIcon={XIcon}
              onClick={clearSelection}
              title="Clear selection"
              aria-label="Clear selection"
            />
          </div>
        </div>
      )}
    </div>
  )
}

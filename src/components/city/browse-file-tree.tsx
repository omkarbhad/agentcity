"use client"

import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { Button } from "@/components/base/buttons/button"
import { ContextMenuTrigger } from "@/components/base/context-menu/context-menu"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { FileIcon } from "@/components/city/file-icons"
import { AppIcon } from "@/components/ui/app-icon"
import { ChevronDownIcon, ChevronRightIcon, CopyIcon, MultiSelectIcon, Trash2Icon } from "@/components/ui/icons"
import { sortEntries } from "@/lib/file-order"
import { useFileSelection } from "@/lib/file-selection"
import { fileCommand } from "@/lib/file-shortcuts"
import { useSettings } from "@/lib/settings"
import type { BrowseEntry } from "@/lib/tauri"
import { cn } from "@codecity/ui/lib/utils"
import { DROP_HIGHLIGHT, parentPath, useDragMove } from "./drag-move"
import { LocalFileMenu, RenameField, runFileCommand, type FileActions } from "./local-files"
import { useKeyLabel } from "@/lib/use-key-label"
import { ROW_TOOL, RowCheckbox, SelectionBar, treeRow } from "./tree-row"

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
  actions: FileActions
}

/** The folders and files of this computer as a tree, with the selection and tools of the project's own tree. */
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
  actions,
}: BrowseFileTreeProps) {
  const keyLabel = useKeyLabel()
  const drag = useDragMove(actions.transfer)
  const order = useSettings((s) => s.fileOrder)
  const [picking, setPicking] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const treeRef = useRef<HTMLDivElement>(null)

  /** What a folder lists, in the order the file manager uses. */
  const listed = useMemo(() => {
    const out: Record<string, BrowseEntry[]> = {}
    for (const dir of expandedDirs) {
      out[dir] = sortEntries((childrenByDir[dir] ?? []).filter((e) => showHidden || !e.isHidden), order)
    }
    return out
  }, [childrenByDir, expandedDirs, showHidden, order])

  // The rows from top to bottom, for ranges and for "select all".
  const { visibleOrder, entryByPath } = useMemo(() => {
    const rows: string[] = []
    const map = new Map<string, BrowseEntry>()
    const walk = (dirPath: string) => {
      for (const entry of listed[dirPath] ?? []) {
        rows.push(entry.path)
        map.set(entry.path, entry)
        if (entry.isDir) walk(entry.path)
      }
    }
    if (rootPath) walk(rootPath)
    return { visibleOrder: rows, entryByPath: map }
  }, [rootPath, listed])

  const selection = useFileSelection(visibleOrder)
  const { click, set } = selection
  const selectedPaths = useMemo(() => [...selection.paths], [selection.paths])
  const targets = useMemo(() => selectedPaths.map((p) => entryByPath.get(p)!), [selectedPaths, entryByPath])

  const clearSelection = useCallback(() => {
    set([])
    setPicking(false)
  }, [set])

  const newFolder = async (dir: string) => {
    if (!expandedDirs.has(dir)) onToggleFolder(dir)
    const path = await actions.newFolder(dir)
    if (path) setRenaming(path)
  }

  /** Commands work on the selection or, without one, on the row that has the focus. */
  const runCommand = (e: KeyboardEvent<HTMLDivElement>): boolean => {
    const command = fileCommand(e.nativeEvent)
    if (!command) return false
    const row = (e.target as Element).closest<HTMLElement>('[role="treeitem"]')
    const focused = row?.dataset.filePath ?? row?.dataset.dirPath
    const own = focused && focused !== rootPath ? [focused] : []
    const paths = selectedPaths.length > 0 ? selectedPaths : own
    const folder = row?.dataset.dirPath ?? (focused ? parentPath(focused) : rootPath)
    if (command === "selectAll") selection.all()
    else if (command === "clear") clearSelection()
    else if (command === "rename") paths.length === 1 && setRenaming(paths[0])
    else if (command === "newFolder") void newFolder(folder)
    else if (command === "open") for (const p of paths.slice(0, 12)) !entryByPath.get(p)?.isDir && onOpenFile(p)
    else if (!runFileCommand(command, actions, paths, folder)) return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }

  const handleTreeKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null
    if (target?.closest('input, textarea, select, [contenteditable="true"], [role="menu"]')) return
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
      const path = filePath ?? row.dataset.dirPath
      if (!path || path === rootPath) return
      if (e.shiftKey) {
        const from = currentRow?.dataset.filePath ?? currentRow?.dataset.dirPath
        if (selection.anchor === null && from) set([from], from)
        click(path, { range: true })
      } else if (!picking) {
        set([], path)
        if (filePath) (onSwitchFile ?? onOpenFile)(filePath)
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
          const parentRow = container.querySelector<HTMLElement>(`[data-dir-path="${CSS.escape(itemPath.slice(0, slash))}"]`)
          if (parentRow) {
            focusRow(parentRow)
            return
          }
        }
      }
    }
  }

  const renderRow = (entry: BrowseEntry, depth: number): ReactNode => {
    const expanded = entry.isDir && expandedDirs.has(entry.path)
    const isChecked = selection.paths.has(entry.path)
    const isOpen = entry.isDir ? activeFolder === entry.path && !activeTabPath : activeTabPath === entry.path
    const isCut = actions.clipboard?.mode === "cut" && actions.clipboard.paths.includes(entry.path)
    const activate = () => (entry.isDir ? onToggleFolder(entry.path) : onOpenFile(entry.path))
    return (
      <div key={entry.path}>
        <div
          role="treeitem"
          aria-expanded={entry.isDir ? expanded : undefined}
          aria-selected={isChecked || isOpen}
          {...(entry.isDir ? { "data-dir-path": entry.path } : { "data-file-path": entry.path })}
          tabIndex={0}
          title={entry.path}
          {...(renaming === entry.path ? {} : drag.source(() => (isChecked ? selectedPaths : [entry.path])))}
          {...(entry.isDir
            ? drag.target(entry.path, expanded ? undefined : () => onToggleFolder(entry.path))
            : drag.target(parentPath(entry.path)))}
          onClick={(e) => {
            e.currentTarget.focus({ preventScroll: true })
            const toggle = e.metaKey || e.ctrlKey || (picking && !e.shiftKey)
            if (toggle || e.shiftKey) {
              e.preventDefault()
              click(entry.path, { toggle, range: e.shiftKey })
              return
            }
            // A plain click opens. It also is where a range starts.
            set([], entry.path)
            activate()
          }}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return
            e.preventDefault()
            if (picking) click(entry.path, { toggle: true, range: e.shiftKey })
            else activate()
          }}
          style={{ paddingLeft: depth * 14 + 8 }}
          className={cn(
            treeRow(isChecked || isOpen),
            "gap-1",
            (isCut || drag.isDragging(entry.path)) && "opacity-45",
            entry.isDir && drag.over === entry.path && DROP_HIGHLIGHT,
          )}
        >
          <span
            onClick={(e) => {
              if (!picking || !entry.isDir) return
              e.stopPropagation()
              onToggleFolder(entry.path)
            }}
            className="flex w-3.5 shrink-0 items-center justify-center text-(--muted)"
          >
            {entry.isDir && <AppIcon icon={expanded ? ChevronDownIcon : ChevronRightIcon} className="size-3" />}
          </span>
          {picking && (
            <RowCheckbox name={entry.name} checked={isChecked} onClick={(e) => click(entry.path, { toggle: true, range: e.shiftKey })} />
          )}
          <FileIcon name={entry.name} folder={entry.isDir} expanded={expanded} className="shrink-0" />
          {renaming === entry.path ? (
            <RenameField name={entry.name} onRename={(name) => actions.rename(entry.path, name)} onClose={() => setRenaming(null)} />
          ) : (
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
          )}
          {loadingDirs.has(entry.path) && <SpinnerGlyph size="xs" />}
        </div>
        {expanded && listed[entry.path]?.map((child) => renderRow(child, depth + 1))}
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ContextMenuTrigger isDisabled={loading || Boolean(error)}>
        <div
          ref={treeRef}
          role="tree"
          aria-label="Local files"
          aria-multiselectable="true"
          onKeyDown={handleTreeKeyDown}
          onContextMenuCapture={(e) => {
            if (e.clientX === 0 && e.clientY === 0) return
            const row = (e.target as Element).closest<HTMLElement>('[role="treeitem"]')
            const path = row?.dataset.filePath ?? row?.dataset.dirPath
            if (!path || path === rootPath) set([])
            else if (!selection.paths.has(path)) set([path], path)
          }}
          {...(rootPath ? drag.target(rootPath) : {})}
          className="no-scrollbar min-h-0 flex-1 select-none overflow-y-auto py-1.5"
        >
          {loading && <p className="px-3 py-6 text-[13px] text-(--muted)">Loading folder…</p>}
          {error && <p className="px-3 py-6 text-[13px] text-(--sev-high)">{error}</p>}
          {!loading && !error && rootPath && (
            <div>
              <div
                role="treeitem"
                aria-expanded={expandedDirs.has(rootPath)}
                data-dir-path={rootPath}
                tabIndex={0}
                onClick={(e) => {
                  e.currentTarget.focus({ preventScroll: true })
                  onToggleFolder(rootPath)
                }}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return
                  e.preventDefault()
                  onToggleFolder(rootPath)
                }}
                style={{ paddingLeft: 8 }}
                title={rootPath}
                className={cn(
                  treeRow(activeFolder === rootPath && !activeTabPath),
                  "gap-1 pr-1.5 text-(--cream)",
                  drag.over === rootPath && DROP_HIGHLIGHT,
                )}
              >
                <span className="flex w-3.5 shrink-0 items-center justify-center text-(--muted)">
                  <AppIcon icon={expandedDirs.has(rootPath) ? ChevronDownIcon : ChevronRightIcon} className="size-3" />
                </span>
                <FileIcon name={rootLabel} folder expanded={expandedDirs.has(rootPath)} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate font-medium">{rootLabel}</span>
                <Button
                  variant="quiet"
                  size="xs"
                  iconOnly
                  leadingIcon={MultiSelectIcon}
                  aria-label={picking ? "Exit multi-select" : "Select multiple files"}
                  aria-pressed={picking}
                  title={picking ? "Exit multi-select" : keyLabel("Select multiple files (or ⌘/Shift-click)")}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (picking) clearSelection()
                    else setPicking(true)
                  }}
                  className={cn("size-5", !picking && ROW_TOOL)}
                />
              </div>
              {listed[rootPath]?.map((entry) => renderRow(entry, 1))}
            </div>
          )}
        </div>
        <LocalFileMenu
          targets={targets}
          folder={rootPath}
          actions={actions}
          onOpen={(items) => {
            if (items.length === 1 && items[0].isDir) onToggleFolder(items[0].path)
            else for (const item of items.filter((i) => !i.isDir).slice(0, 12)) onOpenFile(item.path)
          }}
          onOpenAsRoot={onOpenRoot}
          onRename={setRenaming}
          onNewFolder={(dir) => void newFolder(dir)}
          onSelectAll={selection.all}
        />
      </ContextMenuTrigger>

      {(picking || selectedPaths.length > 1) && (
        <SelectionBar count={selectedPaths.length} onClear={clearSelection}>
          <Button variant="quiet" size="xs" onClick={selection.all} title="Select everything that is listed">All</Button>
          <Button
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={CopyIcon}
            disabled={selectedPaths.length === 0}
            onClick={() => actions.setClipboard({ mode: "copy", paths: selectedPaths })}
            title="Copy the selected items"
            aria-label="Copy the selected items"
          />
          <Button
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={Trash2Icon}
            disabled={selectedPaths.length === 0}
            onClick={() => actions.trash(selectedPaths)}
            className="hover:text-(--sev-high)"
            title="Move the selected items to the Trash"
            aria-label="Move the selected items to the Trash"
          />
        </SelectionBar>
      )}
    </div>
  )
}

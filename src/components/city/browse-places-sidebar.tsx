"use client"

import type { ReactNode } from "react"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/base/context-menu/context-menu"
import { FileIcon } from "@/components/city/file-icons"
import { AppIcon } from "@/components/ui/app-icon"
import {
  DownloadIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  HomeIcon,
  LayoutGridIcon,
  PinIcon,
} from "@/components/ui/icons"
import type { BrowseShortcut } from "@/lib/tauri"
import { cx } from "@/utils/cx"
import { DROP_HIGHLIGHT, useDragMove, type MoveFiles } from "./drag-move"
import { ROW_TOOL, SIDEBAR_LABEL, treeRow } from "./tree-row"

export interface BrowsePlacesSidebarProps {
  currentPath: string
  shortcuts: BrowseShortcut[]
  pinnedFolders: string[]
  recentFolders: string[]
  onOpenFolder: (path: string) => void
  onCreateCity: (path: string) => void
  onTogglePinFolder: (path: string) => void
  /** Files dropped on a place go into that folder. */
  onDropFiles?: MoveFiles
}

function normalizePath(p: string) {
  return p.replace(/\/+$/, "") || "/"
}

function baseName(p: string) {
  return p.split("/").filter(Boolean).pop() ?? p
}

function shortcutIcon(label: string) {
  const key = label.toLowerCase()
  if (key === "home") return HomeIcon
  if (key === "desktop") return LayoutGridIcon
  if (key === "documents") return FileTextIcon
  if (key === "downloads") return DownloadIcon
  if (key === "workspace") return FolderOpenIcon
  return FolderIcon
}

/** Where to look for a folder: the usual places, what you pinned, and what you opened last. */
export function BrowsePlacesSidebar({
  currentPath,
  shortcuts,
  pinnedFolders,
  recentFolders,
  onOpenFolder,
  onCreateCity,
  onTogglePinFolder,
  onDropFiles,
}: BrowsePlacesSidebarProps) {
  const drag = useDragMove(onDropFiles)
  const current = normalizePath(currentPath)
  const shortcutSet = new Set(shortcuts.map((s) => normalizePath(s.path)))
  const pinnedSet = new Set(pinnedFolders.map(normalizePath))
  const pins = pinnedFolders.filter((p) => !shortcutSet.has(normalizePath(p)))
  // A folder is listed once.
  const recents = recentFolders.filter((p) => !shortcutSet.has(normalizePath(p)) && !pinnedSet.has(normalizePath(p)))

  const place = (path: string, label: string, icon: ReactNode, pin?: "add" | "remove") => (
    <ContextMenuTrigger key={path}>
      <div
        role="button"
        tabIndex={0}
        aria-current={current === normalizePath(path) ? "true" : undefined}
        onClick={() => onOpenFolder(path)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return
          e.preventDefault()
          onOpenFolder(path)
        }}
        title={path}
        {...drag.target(path)}
        className={cx(treeRow(current === normalizePath(path)), drag.over === path && DROP_HIGHLIGHT)}
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {pin === "remove" && (
          <CloseButton
            size="xs"
            aria-label={`Unpin ${label}`}
            title="Unpin"
            onClick={(e) => {
              e.stopPropagation()
              onTogglePinFolder(path)
            }}
            className={ROW_TOOL}
          />
        )}
        {pin === "add" && (
          <Button
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={PinIcon}
            aria-label={`Pin ${label}`}
            title="Pin"
            onClick={(e) => {
              e.stopPropagation()
              onTogglePinFolder(path)
            }}
            className={`size-5 ${ROW_TOOL}`}
          />
        )}
      </div>
      <ContextMenu
        aria-label={`${label} actions`}
        onAction={(key) => {
          if (key === "open") onOpenFolder(path)
          else if (key === "city") onCreateCity(path)
          else if (key === "pin") onTogglePinFolder(path)
          else if (key === "copy") void navigator.clipboard.writeText(path)
        }}
      >
        <ContextMenuItem id="open">Open folder</ContextMenuItem>
        <ContextMenuItem id="city">Build a city from it</ContextMenuItem>
        <ContextMenuSeparator />
        {pin ? <ContextMenuItem id="pin">{pin === "add" ? "Pin" : "Unpin"}</ContextMenuItem> : null}
        <ContextMenuItem id="copy">Copy path</ContextMenuItem>
      </ContextMenu>
    </ContextMenuTrigger>
  )
  const folderIcon = (path: string) => <FileIcon name={baseName(path)} folder className="!size-4 shrink-0" />

  return (
    <nav aria-label="Places" className="no-scrollbar flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto py-2">
      <div>
        {shortcuts.map((s) => place(s.path, s.label, <AppIcon icon={shortcutIcon(s.label)} className="size-4 shrink-0 text-(--muted)" />))}
        {pins.map((path) => place(path, baseName(path), folderIcon(path), "remove"))}
      </div>
      {recents.length > 0 && (
        <div>
          <div className={SIDEBAR_LABEL}>Recent</div>
          {recents.map((path) => place(path, baseName(path), folderIcon(path), "add"))}
        </div>
      )}
    </nav>
  )
}

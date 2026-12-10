"use client"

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
  ClockIcon,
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

export interface BrowsePlacesSidebarProps {
  currentPath: string
  shortcuts: BrowseShortcut[]
  pinnedFolders: string[]
  recentFolders: string[]
  onOpenFolder: (path: string) => void
  onCreateCity: (path: string) => void
  onTogglePinFolder: (path: string) => void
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

/**
 * Finder-inspired Places sidebar for `/browse` when viewing folders,
 * built with BoardUI surfaces, Phosphor icons, and ContextMenus.
 */
export function BrowsePlacesSidebar({
  currentPath,
  shortcuts,
  pinnedFolders,
  recentFolders,
  onOpenFolder,
  onCreateCity,
  onTogglePinFolder,
}: BrowsePlacesSidebarProps) {
  const activeNorm = normalizePath(currentPath)
  const shortcutSet = new Set(shortcuts.map((s) => normalizePath(s.path)))
  const customPins = pinnedFolders.filter((p) => !shortcutSet.has(normalizePath(p)))
  const pinnedSet = new Set(pinnedFolders.map(normalizePath))

  // Keep Recents free of items already listed in Favorites
  const filteredRecents = recentFolders.filter((p) => {
    const norm = normalizePath(p)
    return !shortcutSet.has(norm) && !pinnedSet.has(norm)
  })

  return (
    <nav
      aria-label="Favorite locations"
      className="no-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2 py-2.5"
    >
      {/* Favorites */}
      <div>
        <div className="px-2 pb-1 text-[11px] font-medium tracking-[0.01em] text-text-tertiary">
          Favorites
        </div>
        <div className="flex flex-col gap-0.5">
          {shortcuts.map((s) => {
            const norm = normalizePath(s.path)
            const active = activeNorm === norm
            const Icon = shortcutIcon(s.label)
            return (
              <ContextMenuTrigger key={s.path}>
                <button
                  type="button"
                  onClick={() => onOpenFolder(s.path)}
                  title={s.path}
                  className={cx(
                    "group flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-2lg px-2 text-left text-[13px] transition-colors outline-none",
                    "focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                    active
                      ? "bg-background-tertiary-default font-medium text-text-primary"
                      : "text-text-secondary hover:bg-background-primary-hover hover:text-text-primary",
                  )}
                >
                  <AppIcon
                    icon={Icon}
                    active={active}
                    className={cx(
                      "size-4 shrink-0",
                      active ? "text-primary" : "text-text-tertiary group-hover:text-text-secondary",
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate">{s.label}</span>
                </button>

                <ContextMenu
                  aria-label={`${s.label} actions`}
                  onAction={(key) => {
                    if (key === "open") onOpenFolder(s.path)
                    else if (key === "city") onCreateCity(s.path)
                    else if (key === "copy") void navigator.clipboard.writeText(s.path)
                  }}
                >
                  <ContextMenuItem id="open">Open folder</ContextMenuItem>
                  <ContextMenuItem id="city">Create City from folder</ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem id="copy">Copy path</ContextMenuItem>
                </ContextMenu>
              </ContextMenuTrigger>
            )
          })}

          {customPins.map((folderPath) => {
            const norm = normalizePath(folderPath)
            const active = activeNorm === norm
            const name = baseName(folderPath)
            return (
              <ContextMenuTrigger key={folderPath}>
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => onOpenFolder(folderPath)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault()
                      onOpenFolder(folderPath)
                    }
                  }}
                  title={folderPath}
                  className={cx(
                    "group flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-2lg px-2 text-left text-[13px] transition-colors outline-none",
                    "focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                    active
                      ? "bg-background-tertiary-default font-medium text-text-primary"
                      : "text-text-secondary hover:bg-background-primary-hover hover:text-text-primary",
                  )}
                >
                  <FileIcon name={name} folder className="!size-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  <CloseButton
                    size="2xs"
                    aria-label={`Remove ${name} from Favorites`}
                    title="Remove from Favorites"
                    onClick={(e) => {
                      e.stopPropagation()
                      onTogglePinFolder(folderPath)
                    }}
                    className="bg-transparent opacity-0 transition-opacity group-hover:opacity-100"
                  />
                </div>

                <ContextMenu
                  aria-label={`${name} actions`}
                  onAction={(key) => {
                    if (key === "open") onOpenFolder(folderPath)
                    else if (key === "city") onCreateCity(folderPath)
                    else if (key === "unpin") onTogglePinFolder(folderPath)
                    else if (key === "copy") void navigator.clipboard.writeText(folderPath)
                  }}
                >
                  <ContextMenuItem id="open">Open folder</ContextMenuItem>
                  <ContextMenuItem id="city">Create City from folder</ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem id="unpin">Remove from Favorites</ContextMenuItem>
                  <ContextMenuItem id="copy">Copy path</ContextMenuItem>
                </ContextMenu>
              </ContextMenuTrigger>
            )
          })}
        </div>
      </div>

      {/* Recents */}
      {filteredRecents.length > 0 && (
        <div>
          <div className="flex items-center gap-1.5 px-2 pb-1 text-[11px] font-medium tracking-[0.01em] text-text-tertiary">
            <AppIcon icon={ClockIcon} className="size-3" />
            <span>Recents</span>
          </div>
          <div className="flex flex-col gap-0.5">
            {filteredRecents.map((folderPath) => {
              const norm = normalizePath(folderPath)
              const active = activeNorm === norm
              const name = baseName(folderPath)
              return (
                <ContextMenuTrigger key={folderPath}>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => onOpenFolder(folderPath)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault()
                        onOpenFolder(folderPath)
                      }
                    }}
                    title={folderPath}
                    className={cx(
                      "group flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-2lg px-2 text-left text-[13px] transition-colors outline-none",
                      "focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                      active
                        ? "bg-background-tertiary-default font-medium text-text-primary"
                        : "text-text-secondary hover:bg-background-primary-hover hover:text-text-primary",
                    )}
                  >
                    <FileIcon name={name} folder className="!size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    <button
                      type="button"
                      aria-label={`Pin ${name} to Favorites`}
                      title="Pin to Favorites"
                      onClick={(e) => {
                        e.stopPropagation()
                        onTogglePinFolder(folderPath)
                      }}
                      className="flex size-5 shrink-0 items-center justify-center rounded-md text-text-tertiary opacity-0 transition-opacity hover:bg-background-tertiary-default hover:text-text-primary group-hover:opacity-100"
                    >
                      <AppIcon icon={PinIcon} className="size-3" />
                    </button>
                  </div>

                  <ContextMenu
                    aria-label={`${name} actions`}
                    onAction={(key) => {
                      if (key === "open") onOpenFolder(folderPath)
                      else if (key === "pin") onTogglePinFolder(folderPath)
                      else if (key === "city") onCreateCity(folderPath)
                      else if (key === "copy") void navigator.clipboard.writeText(folderPath)
                    }}
                  >
                    <ContextMenuItem id="open">Open folder</ContextMenuItem>
                    <ContextMenuItem id="pin">Pin to Favorites</ContextMenuItem>
                    <ContextMenuItem id="city">Create City from folder</ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem id="copy">Copy path</ContextMenuItem>
                  </ContextMenu>
                </ContextMenuTrigger>
              )
            })}
          </div>
        </div>
      )}
    </nav>
  )
}

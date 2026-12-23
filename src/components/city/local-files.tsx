"use client"

import { useRef, useState } from "react"
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "@/components/base/context-menu/context-menu"
import { shortcutLabel, type FileCommand } from "@/lib/file-shortcuts"
import type { BrowseEntry } from "@/lib/tauri"
import type { MoveFiles } from "./drag-move"
import { getRevealLabel } from "./file-tree-helpers"
import type { FileClipboard } from "./use-editor-store"

/** What the file manager and its tree can do with files of this computer. */
export interface FileActions {
  clipboard: FileClipboard | null
  setClipboard: (clipboard: FileClipboard) => void
  /** Puts the clipboard into a folder. `move` also moves what was only copied. */
  paste: (destDir: string, move?: boolean) => void
  transfer: MoveFiles
  duplicate: (paths: string[]) => void
  /** Resolves to false, with the reason shown, when the name cannot be used. */
  rename: (path: string, name: string) => Promise<boolean>
  /** Resolves to the new folder, to give it a name. */
  newFolder: (dir: string) => Promise<string | null>
  trash: (paths: string[]) => void
  /** Takes back the last move or rename. */
  undo: () => void
  reveal: (path: string) => void
  createCity: (dir: string) => void
  togglePin: (dir: string) => void
  pinnedFolders: string[]
}

/** Runs a command on the selected files; false when it is not one about files. */
export function runFileCommand(command: FileCommand, actions: FileActions, paths: string[], folder: string): boolean {
  const some = paths.length > 0
  switch (command) {
    case "copy":
    case "cut":
      if (some) actions.setClipboard({ mode: command, paths })
      return some
    case "paste":
      actions.paste(folder)
      return true
    case "moveHere":
      actions.paste(folder, true)
      return true
    case "duplicate":
      if (some) actions.duplicate(paths)
      return true
    case "trash":
      if (some) actions.trash(paths)
      return some
    case "undo":
      actions.undo()
      return true
    default:
      return false
  }
}

/** The right-click menu for the selected files or, with none, for the folder they are in. */
export function LocalFileMenu({ targets, folder, actions, onOpen, onRename, onNewFolder, onSelectAll, onOpenAsRoot }: {
  targets: BrowseEntry[]
  folder: string
  actions: FileActions
  onOpen: (entries: BrowseEntry[]) => void
  onRename: (path: string) => void
  onNewFolder: (dir: string) => void
  onSelectAll: () => void
  onOpenAsRoot?: (dir: string) => void
}) {
  const paths = targets.map((t) => t.path)
  const one = targets.length === 1 ? targets[0] : null
  const dir = one?.isDir ? one.path : null
  const many = targets.length > 1 ? ` ${targets.length} items` : ""
  const waiting = actions.clipboard?.paths.length ?? 0
  const pasteLabel = waiting > 1 ? `Paste ${waiting} items` : "Paste"

  const run = (key: string) => {
    if (key === "open") onOpen(targets)
    else if (key === "root" && dir) onOpenAsRoot?.(dir)
    else if (key === "city") actions.createCity(dir ?? folder)
    else if (key === "pin" && dir) actions.togglePin(dir)
    else if (key === "rename" && one) onRename(one.path)
    else if (key === "newFolder") onNewFolder(dir ?? folder)
    else if (key === "selectAll") onSelectAll()
    else if (key === "reveal") actions.reveal(one?.path ?? folder)
    else if (key === "path") void navigator.clipboard.writeText((paths.length ? paths : [folder]).join("\n"))
    else runFileCommand(key as FileCommand, actions, paths, dir ?? folder)
  }

  if (targets.length === 0) {
    return (
      <ContextMenu aria-label="Folder actions" onAction={(key) => run(String(key))}>
        <ContextMenuItem id="newFolder" shortcut={shortcutLabel("newFolder")}>New folder</ContextMenuItem>
        <ContextMenuItem id="paste" isDisabled={!waiting} shortcut={shortcutLabel("paste")}>{pasteLabel}</ContextMenuItem>
        <ContextMenuItem id="selectAll" shortcut={shortcutLabel("selectAll")}>Select all</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem id="city">Build a city from it</ContextMenuItem>
        <ContextMenuItem id="reveal">{getRevealLabel()}</ContextMenuItem>
        <ContextMenuItem id="path">Copy path</ContextMenuItem>
      </ContextMenu>
    )
  }
  return (
    <ContextMenu aria-label={one ? `${one.name} actions` : `Actions for ${targets.length} items`} onAction={(key) => run(String(key))}>
      <ContextMenuItem id="open" shortcut={shortcutLabel("open")}>Open{many}</ContextMenuItem>
      {dir && onOpenAsRoot && <ContextMenuItem id="root">Open as root folder</ContextMenuItem>}
      {dir && <ContextMenuItem id="city">Build a city from it</ContextMenuItem>}
      {dir && <ContextMenuItem id="pin">{actions.pinnedFolders.includes(dir) ? "Unpin" : "Pin"}</ContextMenuItem>}
      <ContextMenuSeparator />
      {one && <ContextMenuItem id="rename" shortcut={shortcutLabel("rename")}>Rename</ContextMenuItem>}
      <ContextMenuItem id="duplicate" shortcut={shortcutLabel("duplicate")}>Duplicate{many}</ContextMenuItem>
      <ContextMenuItem id="cut" shortcut={shortcutLabel("cut")}>Cut</ContextMenuItem>
      <ContextMenuItem id="copy" shortcut={shortcutLabel("copy")}>Copy</ContextMenuItem>
      {(dir || !one) && waiting > 0 && <ContextMenuItem id="paste" shortcut={shortcutLabel("paste")}>{pasteLabel}</ContextMenuItem>}
      {dir && <ContextMenuItem id="newFolder">New folder inside</ContextMenuItem>}
      <ContextMenuSeparator />
      {one && <ContextMenuItem id="reveal">{getRevealLabel()}</ContextMenuItem>}
      <ContextMenuItem id="path">{many ? "Copy paths" : "Copy path"}</ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem id="trash" variant="danger" shortcut={shortcutLabel("trash")}>
        {many ? `Move${many} to Trash` : "Move to Trash"}
      </ContextMenuItem>
    </ContextMenu>
  )
}

/** The name of a file as a field, in the place of the name. Enter or a click elsewhere keeps it, Esc does not. */
export function RenameField({ name, onRename, onClose }: {
  name: string
  onRename: (name: string) => Promise<boolean>
  onClose: () => void
}) {
  const [value, setValue] = useState(name)
  const [invalid, setInvalid] = useState(false)
  const done = useRef(false)

  const commit = async (stay: boolean) => {
    if (done.current) return
    const next = value.trim()
    done.current = true
    if (next && next !== name && !(await onRename(next)) && stay) {
      done.current = false
      setInvalid(true)
      return
    }
    onClose()
  }

  return (
    <input
      aria-label={`New name for ${name}`}
      aria-invalid={invalid}
      autoFocus
      value={value}
      spellCheck={false}
      onChange={(e) => { setValue(e.target.value); setInvalid(false) }}
      // The part before the ending is what usually changes
      onFocus={(e) => e.currentTarget.setSelectionRange(0, name.lastIndexOf(".") > 0 ? name.lastIndexOf(".") : name.length)}
      onBlur={() => void commit(false)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === "Enter") void commit(true)
        else if (e.key === "Escape") {
          done.current = true
          onClose()
        }
      }}
      className="min-w-0 flex-1 rounded-[6px] bg-(--bg) px-1.5 py-0.5 text-(--cream) outline-none aria-invalid:text-(--sev-high)"
    />
  )
}

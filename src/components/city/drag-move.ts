"use client"

import { useState, type DragEvent } from "react"

/**
 * Drag files/folders onto a folder to move them, shared by the file manager,
 * the Browse sidebar tree and the project file tree. Paths can be absolute
 * (local files) or project-relative ("" is the project root).
 */

const MIME = "application/x-agentcity-paths"

// dataTransfer can't be read during dragover, so the dragged paths live here.
let dragging: string[] | null = null

export function parentPath(path: string): string {
  const clean = path.replace(/\/+$/, "")
  const i = clean.lastIndexOf("/")
  if (i < 0) return ""
  return i === 0 ? "/" : clean.slice(0, i)
}

/** False for a no-op (already there) or a folder dropped into itself. */
export function canDropInto(paths: string[], dest: string): boolean {
  return (
    paths.length > 0 &&
    paths.every((p) => p !== dest && !dest.startsWith(`${p}/`)) &&
    paths.some((p) => parentPath(p) !== dest)
  )
}

export function useDragMove(onMove?: (paths: string[], destDir: string) => void) {
  const [over, setOver] = useState<string | null>(null)

  /** Props for a draggable row. `paths` is what moves (the row, or the whole selection). */
  function source(paths: () => string[]) {
    if (!onMove) return {}
    return {
      draggable: true,
      onDragStart: (e: DragEvent) => {
        const list = paths()
        dragging = list
        e.dataTransfer.effectAllowed = "move"
        e.dataTransfer.setData(MIME, JSON.stringify(list))
        e.dataTransfer.setData("text/plain", list.join("\n"))
      },
      onDragEnd: () => {
        dragging = null
        setOver(null)
      },
    }
  }

  /** Props for a folder (or area) that accepts drops into `dest`. */
  function target(dest: string) {
    if (!onMove) return {}
    return {
      onDragOver: (e: DragEvent) => {
        if (!dragging || !canDropInto(dragging, dest)) return
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = "move"
        setOver((cur) => (cur === dest ? cur : dest))
      },
      onDragLeave: (e: DragEvent) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
        setOver((cur) => (cur === dest ? null : cur))
      },
      onDrop: (e: DragEvent) => {
        const paths = dragging
        dragging = null
        setOver(null)
        if (!paths || !canDropInto(paths, dest)) return
        e.preventDefault()
        e.stopPropagation()
        onMove(paths, dest)
      },
    }
  }

  return { source, target, over }
}

/** Highlight for the folder under the pointer. */
export const DROP_HIGHLIGHT = "bg-background-tertiary-default ring-1 ring-inset ring-border-focus-ring"

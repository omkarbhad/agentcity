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

function mountDragGhost(e: DragEvent, paths: string[]) {
  if (typeof document === "undefined" || typeof e.dataTransfer.setDragImage !== "function") return
  const label =
    paths.length === 1
      ? paths[0].replace(/\/+$/, "").split("/").pop() || paths[0]
      : `${paths.length} items`
  const ghost = document.createElement("div")
  ghost.textContent = label
  Object.assign(ghost.style, {
    position: "fixed",
    top: "-9999px",
    left: "-9999px",
    padding: "5px 10px",
    borderRadius: "999px",
    background: "var(--bg-card, #262626)",
    color: "var(--cream, #fafafa)",
    border: "1px solid var(--border-light, #404040)",
    boxShadow: "0 8px 24px rgba(0,0,0,0.32)",
    fontSize: "12px",
    fontWeight: "600",
    fontFamily: "var(--font-sans, system-ui, sans-serif)",
    maxWidth: "220px",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    pointerEvents: "none",
    zIndex: "9999",
  })
  document.body.appendChild(ghost)
  e.dataTransfer.setDragImage(ghost, 14, 14)
  const cleanup = () => ghost.remove()
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(cleanup)
  } else {
    setTimeout(cleanup, 0)
  }
}

export function useDragMove(onMove?: (paths: string[], destDir: string) => void) {
  const [over, setOver] = useState<string | null>(null)
  const [activePaths, setActivePaths] = useState<string[]>([])

  const clearDrag = () => {
    dragging = null
    setOver(null)
    setActivePaths([])
  }

  /** Props for a draggable row. `paths` is what moves (the row, or the whole selection). */
  function source(paths: () => string[]) {
    if (!onMove) return {}
    return {
      draggable: true,
      onDragStart: (e: DragEvent) => {
        const list = paths()
        dragging = list
        setActivePaths(list)
        e.dataTransfer.effectAllowed = "move"
        e.dataTransfer.setData(MIME, JSON.stringify(list))
        e.dataTransfer.setData("text/plain", list.join("\n"))
        mountDragGhost(e, list)
      },
      onDragEnd: clearDrag,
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
        clearDrag()
        if (!paths || !canDropInto(paths, dest)) return
        e.preventDefault()
        e.stopPropagation()
        onMove(paths, dest)
      },
    }
  }

  function isDragging(path: string): boolean {
    return activePaths.includes(path)
  }

  return { source, target, over, activePaths, isDragging, isAnyDragging: activePaths.length > 0 }
}

/** Animated highlight for the folder under the pointer during drag-and-drop. */
export const DROP_HIGHLIGHT =
  "bg-primary/10 ring-2 ring-inset ring-primary/60 scale-[1.01] transition-[transform,background-color,box-shadow] duration-150 ease-out"

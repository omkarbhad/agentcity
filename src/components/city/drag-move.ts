"use client"

import { useEffect, useRef, useState, type DragEvent } from "react"
import { topPaths } from "@/lib/file-selection"

/**
 * Drag files/folders onto a folder to move them, or to copy them with ⌥ (Ctrl elsewhere) held down.
 * Shared by the file manager, its sidebar and the project file tree. Paths can be absolute (local files)
 * or project-relative ("" is the project root).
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

/** False for a folder dropped into itself, and for a move to where things already are. */
export function canDropInto(paths: string[], dest: string, copy = false): boolean {
  return (
    paths.length > 0 &&
    paths.every((p) => p !== dest && !dest.startsWith(`${p}/`)) &&
    (copy || paths.some((p) => parentPath(p) !== dest))
  )
}

export type MoveFiles = (paths: string[], destDir: string, copy: boolean) => void

const wantsCopy = (e: DragEvent) => (/mac/i.test(navigator.platform) ? e.altKey : e.ctrlKey)

/** How long a closed folder waits under the pointer before it opens. */
const SPRING_MS = 650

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

export function useDragMove(onMove?: MoveFiles) {
  const [over, setOver] = useState<string | null>(null)
  const [activePaths, setActivePaths] = useState<string[]>([])
  const spring = useRef<{ dest: string; timer: number } | null>(null)

  const unwind = () => {
    if (spring.current) window.clearTimeout(spring.current.timer)
    spring.current = null
  }
  useEffect(() => unwind, [])

  const clearDrag = () => {
    unwind()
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
        e.dataTransfer.effectAllowed = "copyMove"
        e.dataTransfer.setData(MIME, JSON.stringify(list))
        e.dataTransfer.setData("text/plain", list.join("\n"))
        mountDragGhost(e, list)
      },
      onDragEnd: clearDrag,
    }
  }

  /** Props for a folder (or area) that accepts drops into `dest`. `onRest` opens a closed one. */
  function target(dest: string, onRest?: () => void) {
    if (!onMove) return {}
    return {
      onDragOver: (e: DragEvent) => {
        const copy = wantsCopy(e)
        if (onRest && dragging && !dragging.includes(dest) && spring.current?.dest !== dest) {
          unwind()
          spring.current = { dest, timer: window.setTimeout(onRest, SPRING_MS) }
        }
        if (!dragging || !canDropInto(dragging, dest, copy)) return
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = copy ? "copy" : "move"
        setOver((cur) => (cur === dest ? cur : dest))
      },
      onDragLeave: (e: DragEvent) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
        if (spring.current?.dest === dest) unwind()
        setOver((cur) => (cur === dest ? null : cur))
      },
      onDrop: (e: DragEvent) => {
        const paths = dragging
        const copy = wantsCopy(e)
        clearDrag()
        if (!paths || !canDropInto(paths, dest, copy)) return
        e.preventDefault()
        e.stopPropagation()
        onMove(topPaths(paths), dest, copy)
      },
    }
  }

  function isDragging(path: string): boolean {
    return activePaths.includes(path)
  }

  return { source, target, over, activePaths, isDragging, isAnyDragging: activePaths.length > 0 }
}

/** The folder under the pointer while something is dragged. */
export const DROP_HIGHLIGHT = "bg-(--selected) ring-1 ring-inset ring-(--cream-dark)"

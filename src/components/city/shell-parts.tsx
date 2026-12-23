"use client"

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react"
import { Button } from "@/components/base/buttons/button"
import { SettingsIcon } from "@/components/ui/icons"
import { ThemeToggle } from "@/components/window-frame"
import { openSettings } from "@/lib/open-settings"
import { cx } from "@/utils/cx"

/** The row under the file tree: Settings, what `actions` adds (refreshing the city) and the theme. */
export function SidebarFooter({ actions }: { actions?: ReactNode }) {
  return (
    <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center border-t border-(--border-pixel) px-1 pt-1.5">
      <Button
        variant="quiet"
        size="small"
        leadingIcon={SettingsIcon}
        onClick={() => openSettings()}
        title="Settings (⌘,)"
        className="min-w-0 justify-start text-[13px]"
      >
        <span className="truncate">Settings</span>
      </Button>
      {actions}
      <ThemeToggle size="xs" className="col-start-3" />
    </div>
  )
}

/** The line between a panel and the stage: drag it, or use the arrow keys. */
export function ResizeHandle({
  side,
  width,
  onWidthChange,
  label,
}: {
  side: "left" | "right"
  width: number
  onWidthChange: (width: number) => void
  label: string
}) {
  const widthRef = useRef(width)
  widthRef.current = width
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
    rafId: number
    pendingClientX: number
  } | null>(null)
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    return () => {
      const drag = dragRef.current
      if (drag) {
        if (drag.rafId) cancelAnimationFrame(drag.rafId)
        dragRef.current = null
        document.body.style.cursor = ""
        document.body.style.userSelect = ""
      }
    }
  }, [])

  const endDrag = useCallback((el?: HTMLDivElement | null, pointerId?: number) => {
    const drag = dragRef.current
    if (!drag || (pointerId !== undefined && drag.pointerId !== pointerId)) return
    if (drag.rafId) cancelAnimationFrame(drag.rafId)
    dragRef.current = null
    setDragging(false)
    document.body.style.cursor = ""
    document.body.style.userSelect = ""
    if (el && pointerId !== undefined && el.hasPointerCapture(pointerId)) {
      try {
        el.releasePointerCapture(pointerId)
      } catch {
        // Ignore if capture was already released.
      }
    }
  }, [])

  const handlePointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startWidth: widthRef.current,
      rafId: 0,
      pendingClientX: e.clientX,
    }
    setDragging(true)
    document.body.style.cursor = "col-resize"
    document.body.style.userSelect = "none"
  }, [])

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== e.pointerId) return
      drag.pendingClientX = e.clientX
      if (drag.rafId) return
      drag.rafId = requestAnimationFrame(() => {
        const active = dragRef.current
        if (!active) return
        active.rafId = 0
        const delta = active.pendingClientX - active.startX
        onWidthChange(active.startWidth + (side === "left" ? delta : -delta))
      })
    },
    [side, onWidthChange]
  )

  const handleKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
      e.preventDefault()
      const step = e.key === "ArrowRight" ? 16 : -16
      onWidthChange(widthRef.current + (side === "left" ? step : -step))
    },
    [side, onWidthChange]
  )

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-valuenow={Math.round(width)}
      aria-label={label}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => endDrag(e.currentTarget, e.pointerId)}
      onPointerCancel={(e) => endDrag(e.currentTarget, e.pointerId)}
      onLostPointerCapture={(e) => endDrag(e.currentTarget, e.pointerId)}
      onKeyDown={handleKeyDown}
      className="group relative z-20 hidden w-3 shrink-0 cursor-col-resize touch-none justify-center py-5 md:flex"
    >
      <span
        aria-hidden="true"
        className={cx(
          "pointer-events-none w-0.5 rounded-full transition-colors duration-150",
          dragging ? "bg-(--cream-dark)" : "group-hover:bg-(--border-light) group-focus-visible:bg-(--cream-dark)",
        )}
      />
    </div>
  )
}

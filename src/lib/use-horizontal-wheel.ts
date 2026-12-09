"use client"

import { useEffect, type RefObject } from "react"

/**
 * Lets a horizontally scrolling row (hidden scrollbar) scroll with a normal
 * vertical mouse wheel. Attached as a native non-passive listener so the
 * page doesn't also scroll.
 */
export function useHorizontalWheel(target: RefObject<HTMLElement | null> | HTMLElement | null) {
  useEffect(() => {
    const el = target && "current" in target ? target.current : target
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
      e.preventDefault()
      el.scrollLeft += e.deltaY
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [target])
}

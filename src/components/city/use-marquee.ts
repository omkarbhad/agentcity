"use client"

import { useEffect, useRef, useState, type PointerEvent, type RefObject } from "react"

export interface Box {
  left: number
  top: number
  width: number
  height: number
}

const touches = (a: Box, b: Box) =>
  a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height

/** Shorter than this is a click, not a box. */
const SLOP = 4
/** How close to the edge of the list the pointer scrolls it. */
const EDGE = 28

/**
 * A box drawn over a scrolling list to select what it touches. It starts on empty space; the items are the
 * elements with `data-entry`. `onSelect` gets their paths, `onEmptyClick` a click beside every item.
 */
export function useMarquee(listRef: RefObject<HTMLElement | null>, onSelect: (paths: string[], add: boolean) => void, onEmptyClick: () => void) {
  const [box, setBox] = useState<Box | null>(null)
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])

  const onPointerDown = (e: PointerEvent) => {
    const list = listRef.current
    if (!list || e.button !== 0 || e.pointerType === "touch") return
    if ((e.target as Element).closest("[data-entry], button, input, a")) return
    const area = list.getBoundingClientRect()
    // A press on the scroll bar scrolls.
    if (e.clientX > area.left + list.clientWidth) return
    const add = e.metaKey || e.ctrlKey || e.shiftKey

    // Places in the list itself, so they hold while it scrolls.
    const inList = (x: number, y: number) => ({ x: x - area.left + list.scrollLeft, y: y - area.top + list.scrollTop })
    const from = inList(e.clientX, e.clientY)
    const items = [...list.querySelectorAll<HTMLElement>("[data-entry]")].map((el) => {
      const r = el.getBoundingClientRect()
      const { x, y } = inList(r.left, r.top)
      return { path: el.dataset.entry!, box: { left: x, top: y, width: r.width, height: r.height } }
    })
    let drawn = false
    let last = ""

    const move = (event: globalThis.PointerEvent) => {
      if (event.clientY < area.top + EDGE) list.scrollTop -= 12
      else if (event.clientY > area.bottom - EDGE) list.scrollTop += 12
      const to = inList(
        Math.min(Math.max(event.clientX, area.left), area.left + list.clientWidth),
        Math.min(Math.max(event.clientY, area.top), area.bottom),
      )
      const next = { left: Math.min(from.x, to.x), top: Math.min(from.y, to.y), width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) }
      if (!drawn && next.width < SLOP && next.height < SLOP) return
      drawn = true
      setBox(next)
      const paths = items.filter((item) => touches(item.box, next)).map((item) => item.path)
      const key = paths.join("\n")
      if (key !== last) onSelect(paths, add)
      last = key
    }
    const end = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", end)
      window.removeEventListener("pointercancel", end)
      stop.current = null
      setBox(null)
      if (!drawn && !add) onEmptyClick()
    }
    stop.current = end
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", end)
    window.addEventListener("pointercancel", end)
  }

  return { box, onPointerDown }
}

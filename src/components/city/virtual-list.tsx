"use client"

import {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
} from "react"
import { cn } from "@codecity/ui/lib/utils"
import { rowsAt, scrollForTop, scrollHeight, topAfterScroll, type RowSpace } from "@/lib/virtual-rows"

export interface VirtualListHandle {
  /** Brings a row into view; does nothing when it already is. */
  showRow: (row: number) => void
}

interface VirtualListProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  count: number
  rowHeight: number
  /** Draws one row; it must be exactly `rowHeight` tall. */
  children: (row: number) => ReactNode
  /** Stays at the top while the rows scroll under it. */
  header?: ReactNode
  headerHeight?: number
  /** Width of the rows when they are wider than the list, as CSS. */
  contentWidth?: string | number
  /** The list goes back to the top when this changes. */
  resetKey?: string
  /** Told which rows are drawn, so they can be loaded. */
  onRows?: (first: number, end: number) => void
  ref?: Ref<VirtualListHandle>
}

const RESYNC_AFTER_MS = 200

/** A list that draws only the rows on screen, however long it is. */
export function VirtualList({
  count,
  rowHeight,
  children,
  header,
  headerHeight = 0,
  contentWidth = "100%",
  resetKey,
  onRows,
  ref,
  className,
  ...rest
}: VirtualListProps) {
  const scroller = useRef<HTMLDivElement>(null)
  const resync = useRef(0)
  // Before it is measured, assume a height that fills most windows.
  const [viewport, setViewport] = useState(600)
  // `scroll` is where the browser is, `top` where the list is; they differ in very long lists.
  const [position, setPosition] = useState({ scroll: 0, top: 0 })
  const space: RowSpace = { count, rowHeight, viewport }

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const measure = () => setViewport(Math.max(0, el.clientHeight - headerHeight))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => {
      observer.disconnect()
      window.clearTimeout(resync.current)
    }
  }, [headerHeight])

  const moveTo = useCallback(
    (top: number) => {
      const el = scroller.current
      if (!el) return
      el.scrollTop = scrollForTop({ count, rowHeight, viewport }, top)
      setPosition({ scroll: el.scrollTop, top })
    },
    [count, rowHeight, viewport],
  )

  const shownKey = useRef(resetKey)
  useLayoutEffect(() => {
    if (shownKey.current === resetKey) return
    shownKey.current = resetKey
    moveTo(0)
  }, [moveTo, resetKey])

  const top = Math.min(position.top, Math.max(0, count * rowHeight - viewport))
  const { first, end, offset } = rowsAt(space, top)

  useLayoutEffect(() => {
    if (end > first) onRows?.(first, end)
  })

  useImperativeHandle(
    ref,
    () => ({
      showRow: (row) => {
        const start = row * rowHeight
        if (start >= top && start + rowHeight <= top + viewport) return
        moveTo(Math.max(0, Math.min(start - viewport / 3, count * rowHeight - viewport)))
      },
    }),
    [count, moveTo, rowHeight, top, viewport],
  )

  const onScroll = () => {
    const el = scroller.current
    if (!el || el.scrollTop === position.scroll) return
    const next = topAfterScroll(space, top, position.scroll, el.scrollTop)
    setPosition({ scroll: el.scrollTop, top: next })
    // Wheel steps in a very long list leave the scrollbar slightly off; put it right once it rests.
    window.clearTimeout(resync.current)
    if (count * rowHeight > scrollHeight(space)) resync.current = window.setTimeout(() => moveTo(next), RESYNC_AFTER_MS)
  }

  return (
    <div
      ref={scroller}
      tabIndex={0}
      onScroll={onScroll}
      className={cn("scroll-thin min-h-0 overflow-auto outline-none", className)}
      {...rest}
    >
      {header && (
        <div className="sticky top-0 z-10" style={{ height: headerHeight, width: contentWidth, minWidth: "100%" }}>
          {header}
        </div>
      )}
      <div className="relative" style={{ height: scrollHeight(space), width: contentWidth, minWidth: "100%" }}>
        <div className="absolute inset-x-0" style={{ top: position.scroll + offset }}>
          {Array.from({ length: end - first }, (_, i) => children(first + i))}
        </div>
      </div>
    </div>
  )
}

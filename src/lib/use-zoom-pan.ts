import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react"

export interface Size {
  width: number
  height: number
}

/** Where the content's top left corner is in the stage, and how large the content is drawn. */
export interface View {
  x: number
  y: number
  zoom: number
}

const MIN_ZOOM = 0.1
const MAX_ZOOM = 6
/** How much of the content always stays in the stage. */
const KEPT = 60
/** Time in which the view covers two thirds of the way to where it is going. */
const GLIDE_MS = 55
/** Rest after a movement before the content is drawn again in its new size. */
const SETTLE_MS = 140

/** The whole content in the middle of the stage. Content that would get smaller than `minZoom` shows its start instead. */
export function fitView(stage: Size, content: Size, padding: number, maxZoom: number, minZoom = MIN_ZOOM): View {
  const room = Math.min((stage.width - 2 * padding) / content.width, (stage.height - 2 * padding) / content.height)
  const zoom = Math.max(minZoom, Math.min(maxZoom, room))
  const place = (space: number, length: number) => {
    const middle = (space - length * zoom) / 2
    return room < minZoom ? Math.max(padding, middle) : middle
  }
  return { x: place(stage.width, content.width), y: place(stage.height, content.height), zoom }
}

/** The view `factor` times as large, with the point (x, y) of the stage staying where it is. */
export function zoomAt(view: View, factor: number, x: number, y: number): View {
  const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, view.zoom * factor))
  const change = zoom / view.zoom
  return { x: x - (x - view.x) * change, y: y - (y - view.y) * change, zoom }
}

/** The view, moved back when the content would leave the stage. */
export function keepInside(view: View, stage: Size, content: Size): View {
  const within = (at: number, room: number, length: number) => {
    const kept = Math.min(KEPT, length, room)
    return Math.max(kept - length, Math.min(room - kept, at))
  }
  return {
    x: within(view.x, stage.width, content.width * view.zoom),
    y: within(view.y, stage.height, content.height * view.zoom),
    zoom: view.zoom,
  }
}

/** WebKit reports a pinch on the trackpad with events of its own. */
type GestureEvent = UIEvent & { scale: number; clientX: number; clientY: number }

/**
 * Zoom and pan for an SVG inside a stage: pinch or ⌘ and scroll zoom at the pointer, dragging
 * moves, and every step glides. While it moves the picture is only stretched; at rest the SVG
 * gets its real size, so lines and text stay sharp.
 *
 * `scrollPans` moves the content with a plain scroll. Leave it off inside a page that scrolls.
 */
export function useZoomPan({
  size,
  content: drawing,
  padding = 32,
  maxFit = 1,
  minFit = MIN_ZOOM,
  scrollPans = false,
}: {
  size: Size | null
  /** What is shown. A new value is drawn at the size in use. */
  content: string | null
  padding?: number
  maxFit?: number
  /** The smallest the content gets to fit. Beyond it only a part shows, and dragging brings the rest. */
  minFit?: number
  scrollPans?: boolean
}) {
  const [stage, stageRef] = useState<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const view = useRef<View>({ x: 0, y: 0, zoom: 1 })
  const goal = useRef<View>(view.current)
  /** The zoom the SVG was last sized for. */
  const sized = useRef(1)
  const fitted = useRef(true)
  const frame = useRef(0)
  const settling = useRef(0)
  const drag = useRef<{ x: number; y: number; from: View } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [percent, setPercent] = useState(100)
  const [isFit, setIsFit] = useState(true)
  const width = size?.width ?? 0
  const height = size?.height ?? 0

  const draw = useCallback(() => {
    const node = contentRef.current
    if (!node) return
    const { x, y, zoom } = view.current
    node.style.transform = `translate(${x}px, ${y}px) scale(${zoom / sized.current})`
    setPercent(Math.round(zoom * 100))
  }, [])

  const settle = useCallback(() => {
    const node = contentRef.current
    const svg = node?.querySelector("svg")
    if (!node || !svg || !width) return
    sized.current = view.current.zoom
    svg.style.cssText = `display:block;max-width:none;width:${width * sized.current}px;height:${height * sized.current}px`
    node.style.willChange = ""
    draw()
  }, [draw, width, height])

  const moveTo = useCallback(
    (next: View, how: "glide" | "jump", isTheFit = false) => {
      if (!stage || !width) return
      goal.current = isTheFit ? next : keepInside(next, { width: stage.clientWidth, height: stage.clientHeight }, { width, height })
      fitted.current = isTheFit
      setIsFit(isTheFit)
      if (contentRef.current) contentRef.current.style.willChange = "transform"
      window.clearTimeout(settling.current)
      const rest = () => {
        settling.current = window.setTimeout(settle, SETTLE_MS)
      }
      if (how === "jump" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        cancelAnimationFrame(frame.current)
        frame.current = 0
        view.current = goal.current
        draw()
        return rest()
      }
      if (frame.current) return
      let last = performance.now()
      const step = (now: number) => {
        const { x, y, zoom } = goal.current
        const from = view.current
        const near = Math.abs(x - from.x) < 0.3 && Math.abs(y - from.y) < 0.3 && Math.abs(zoom / from.zoom - 1) < 0.001
        const part = near ? 1 : 1 - Math.exp(-Math.max(1, now - last) / GLIDE_MS)
        last = now
        // One share for all three keeps the point under the pointer in place on the way
        view.current = { x: from.x + (x - from.x) * part, y: from.y + (y - from.y) * part, zoom: from.zoom + (zoom - from.zoom) * part }
        draw()
        frame.current = near ? 0 : requestAnimationFrame(step)
        if (near) rest()
      }
      frame.current = requestAnimationFrame(step)
    },
    [stage, width, height, draw, settle],
  )

  const fit = useCallback(
    (how: "glide" | "jump" = "glide") => {
      if (!stage || !width || !stage.clientWidth) return
      moveTo(fitView({ width: stage.clientWidth, height: stage.clientHeight }, { width, height }, padding, maxFit, minFit), how, true)
    },
    [stage, width, height, padding, maxFit, minFit, moveTo],
  )

  /** Zooms around the middle of the stage. */
  const zoomBy = useCallback(
    (factor: number) => {
      if (stage) moveTo(zoomAt(goal.current, factor, stage.clientWidth / 2, stage.clientHeight / 2), "glide")
    },
    [stage, moveTo],
  )

  // Fitted content stays fitted when the stage or the content changes its size
  useLayoutEffect(() => {
    if (!stage || !width) return
    if (fitted.current) {
      fit("jump")
      settle()
    }
    const observer = new ResizeObserver(() => fitted.current && fit("jump"))
    observer.observe(stage)
    return () => observer.disconnect()
  }, [stage, width, fit, settle])

  // A new drawing, as after a change of theme, comes in its own size
  useLayoutEffect(settle, [drawing, settle])

  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current)
      window.clearTimeout(settling.current)
    },
    [],
  )

  useEffect(() => {
    if (!stage) return
    const at = (event: { clientX: number; clientY: number }) => {
      const box = stage.getBoundingClientRect()
      return [event.clientX - box.left, event.clientY - box.top] as const
    }
    const onWheel = (event: WheelEvent) => {
      const zooms = event.ctrlKey || event.metaKey
      if (!zooms && !scrollPans) return
      event.preventDefault()
      const lines = event.deltaMode === 1 ? 16 : 1
      if (zooms) {
        // A notch of a mouse wheel is about 100, a pinch sends many steps of a few pixels
        const delta = Math.max(-40, Math.min(40, event.deltaY * lines))
        moveTo(zoomAt(goal.current, Math.exp(-delta * 0.008), ...at(event)), "glide")
      } else {
        const { x, y, zoom } = goal.current
        moveTo({ x: x - event.deltaX * lines, y: y - event.deltaY * lines, zoom }, "glide")
      }
    }
    let pinched = 1
    const onPinchStart = (event: Event) => {
      event.preventDefault()
      pinched = 1
    }
    const onPinch = (event: Event) => {
      event.preventDefault()
      const gesture = event as GestureEvent
      moveTo(zoomAt(goal.current, gesture.scale / pinched, ...at(gesture)), "glide")
      pinched = gesture.scale
    }
    stage.addEventListener("wheel", onWheel, { passive: false })
    stage.addEventListener("gesturestart", onPinchStart)
    stage.addEventListener("gesturechange", onPinch)
    return () => {
      stage.removeEventListener("wheel", onWheel)
      stage.removeEventListener("gesturestart", onPinchStart)
      stage.removeEventListener("gesturechange", onPinch)
    }
  }, [stage, scrollPans, moveTo])

  const stop = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return
    drag.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  return {
    stageRef,
    contentRef,
    dragging,
    percent,
    isFit,
    zoomBy,
    fit,
    /** Dragging, for the stage. */
    dragProps: {
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { x: event.clientX, y: event.clientY, from: view.current }
      },
      onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
        const start = drag.current
        if (!start) return
        const [dx, dy] = [event.clientX - start.x, event.clientY - start.y]
        // A click is not a move
        if (!dragging && Math.hypot(dx, dy) < 3) return
        setDragging(true)
        moveTo({ ...start.from, x: start.from.x + dx, y: start.from.y + dy }, "jump")
      },
      onPointerUp: stop,
      onPointerCancel: stop,
    },
  }
}

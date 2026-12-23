"use client"

import { useEffect, useRef } from "react"
import { useResolvedTheme } from "@/lib/settings"

/** Pixels from one window to the next, and how often they are redrawn while they move. */
const STEP = 7
const FRAME_MS = 50

/** Half the side of the lit window at a point: smaller further down, swelling slowly with time. */
export function windowSize(x: number, y: number, height: number, seconds: number): number {
  const reach = Math.max(0, 1 - y / height)
  const swell =
    0.5 +
    0.28 * Math.sin(x / 88 - y / 64 + seconds * 0.8) +
    0.22 * Math.sin(x / 37 + y / 50 - seconds * 0.5)
  return STEP * 0.4 * reach * Math.max(0, swell)
}

function drawWindows(canvas: HTMLCanvasElement, seconds: number) {
  const ctx = canvas.getContext("2d")
  const { clientWidth: width, clientHeight: height } = canvas
  if (!ctx || !width || !height) return
  const scale = window.devicePixelRatio || 1
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  ctx.scale(scale, scale)
  ctx.fillStyle = getComputedStyle(canvas).color
  for (let y = 0; y < height; y += STEP) {
    for (let x = STEP / 2; x < width; x += STEP) {
      const half = windowSize(x, y, height, seconds)
      if (half > 0.35) ctx.fillRect(x - half, y - half, half * 2, half * 2)
    }
  }
}

/**
 * Light that falls from the top edge, over small lit windows. They move only while something is
 * being worked on (`moving`). Place it first in a positioned, isolated parent.
 */
export function TopLight({ on, moving = false }: { on: boolean; moving?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const theme = useResolvedTheme()

  useEffect(() => {
    const canvas = ref.current
    if (!canvas || !on) return
    const moves = moving && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    const draw = () => drawWindows(canvas, moves ? performance.now() / 1000 : 0)
    draw()
    const timer = moves ? window.setInterval(draw, FRAME_MS) : undefined
    const sizes = new ResizeObserver(draw)
    sizes.observe(canvas)
    return () => {
      window.clearInterval(timer)
      sizes.disconnect()
    }
  }, [on, moving, theme])

  return (
    <div className="top-light" data-on={on ? "" : undefined} aria-hidden="true">
      <canvas ref={ref} />
    </div>
  )
}

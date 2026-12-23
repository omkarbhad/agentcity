"use client"

import { useLayoutEffect, useMemo, useRef } from "react"
import { useStore } from "@xyflow/react"
import type { Rect } from "@/lib/visualization/treemap"
import { usePalette } from "@/lib/theme"
import { useCityStore } from "./use-city-store"

export interface MapTile {
  path: string
  label: string
  rect: Rect
  color: string
  /** Colour of the name on the tile. */
  ink: string
}

export interface MapPanel {
  rect: Rect
  color: string
}

const MAX_LABEL = 12
const MIN_LABEL = 7
/** Average width of a letter, as a share of the font size. */
const LETTER = 0.58
/** A tile smaller than this gets square corners; rounded ones would not show. */
const ROUND_FROM = 8

/** Adds a rounded box to the path; square where the web view is too old to round it (macOS 11). */
function box(ctx: CanvasRenderingContext2D, { x, y, w, h }: Rect, radius: number) {
  ctx.beginPath()
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, radius)
  else ctx.rect(x, y, w, h)
}

/** The name to write on a tile of this size on screen, or null when none fits. */
export function tileLabel(name: string, width: number, height: number): { text: string; size: number } | null {
  const room = width - 6
  const most = Math.min(MAX_LABEL, height * 0.5)
  if (most < MIN_LABEL) return null
  const size = Math.min(most, room / (name.length * LETTER))
  if (size >= MIN_LABEL) return { text: name, size }
  const letters = Math.floor(room / (MIN_LABEL * LETTER))
  return letters < 6 ? null : { text: `${name.slice(0, letters - 1)}…`, size: MIN_LABEL }
}

/** The tile under a point of the map. */
export function tileAt(tiles: readonly MapTile[], x: number, y: number): MapTile | null {
  for (const tile of tiles) {
    const { rect } = tile
    if (x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h) return tile
  }
  return null
}

interface Props {
  tiles: MapTile[]
  panels: MapPanel[]
  /** The files that stay bright while the others are dimmed; null when none are. */
  bright: ReadonlySet<string> | null
}

/**
 * Paints every file under React Flow, which then only holds headings and lines:
 * an element per file takes over a gigabyte in a project of 80,000 files.
 */
export function TileLayer({ tiles, panels, bright }: Props) {
  const palette = usePalette()
  const [panX, panY, zoom] = useStore((s) => s.transform)
  const width = useStore((s) => s.width)
  const height = useStore((s) => s.height)
  const selectedFile = useCityStore((s) => s.selectedFile)
  const hoveredFile = useCityStore((s) => s.hoveredFile)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const tileByPath = useMemo(() => new Map(tiles.map((tile) => [tile.path, tile])), [tiles])

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext("2d")
    if (!canvas || !ctx || width === 0) return
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    ctx.scale(ratio, ratio)

    const onScreen = ({ x, y, w, h }: Rect): Rect | null => {
      const rect = { x: x * zoom + panX, y: y * zoom + panY, w: w * zoom, h: h * zoom }
      return rect.x > width || rect.y > height || rect.x + rect.w < 0 || rect.y + rect.h < 0 ? null : rect
    }

    for (const panel of panels) {
      const rect = onScreen(panel.rect)
      if (!rect) continue
      box(ctx, rect, Math.min(8, rect.w / 8))
      for (const [color, fill, stroke] of [[palette.bg, 1, 0], [palette.borderLight, 0, 1], [panel.color, 0.05, 0.25]] as const) {
        ctx.fillStyle = ctx.strokeStyle = color
        ctx.globalAlpha = fill
        ctx.fill()
        ctx.globalAlpha = stroke
        ctx.stroke()
      }
    }

    const named: [MapTile, Rect][] = []
    for (const tile of tiles) {
      const rect = onScreen(tile.rect)
      if (!rect) continue
      ctx.globalAlpha = !bright || bright.has(tile.path) ? 1 : 0.12
      ctx.fillStyle = tile.color
      if (rect.w < ROUND_FROM || rect.h < ROUND_FROM) {
        ctx.fillRect(rect.x, rect.y, rect.w, rect.h)
        continue
      }
      box(ctx, rect, 2.5)
      ctx.fill()
      named.push([tile, rect])
    }

    const font = getComputedStyle(canvas).fontFamily
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    for (const [tile, rect] of named) {
      const label = tileLabel(tile.label, rect.w, rect.h)
      if (!label) continue
      ctx.globalAlpha = !bright || bright.has(tile.path) ? 1 : 0.12
      ctx.fillStyle = tile.ink
      ctx.font = `600 ${label.size}px ${font}`
      ctx.fillText(label.text, rect.x + rect.w / 2, rect.y + rect.h / 2)
    }
  }, [tiles, panels, bright, palette, panX, panY, zoom, width, height])

  const outline = (path: string | null, className: string) => {
    const tile = path && tileByPath.get(path)
    if (!tile) return null
    const { x, y, w, h } = tile.rect
    return (
      <div
        className={`city2d-outline ${className}`}
        style={{ transform: `translate(${x * zoom + panX}px, ${y * zoom + panY}px)`, width: w * zoom, height: h * zoom }}
      />
    )
  }

  return (
    <div className="city2d-tiles" aria-hidden>
      <canvas ref={canvasRef} />
      {outline(hoveredFile, "city2d-outline-hover")}
      {outline(selectedFile, "city2d-outline-selected")}
    </div>
  )
}

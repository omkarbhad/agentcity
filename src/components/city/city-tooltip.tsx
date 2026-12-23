"use client"

import { useEffect, useMemo, useRef } from "react"
import type { CitySnapshot } from "@/lib/types/city"
import { useCityStore } from "./use-city-store"
import { getFileColor } from "@/lib/district-colors"
import { isUnused } from "@/lib/unused-files"

interface CityTooltipProps {
  snapshot: CitySnapshot
}

function computeTooltipTransform(x: number, y: number): string {
  const offsetX = x > window.innerWidth - 280 ? -240 : 16
  const offsetY = y > window.innerHeight - 140 ? -120 : 16
  return `translate3d(${x + offsetX}px, ${y + offsetY}px, 0)`
}

export function CityTooltip({ snapshot }: CityTooltipProps) {
  const hoveredFile = useCityStore((s) => s.hoveredFile)
  const selectedFile = useCityStore((s) => s.selectedFile)
  const mousePosRef = useRef({ x: 0, y: 0 })
  const tooltipRef = useRef<HTMLDivElement>(null)
  const hoveredFileRef = useRef(hoveredFile)
  hoveredFileRef.current = hoveredFile

  useEffect(() => {
    let rafId = 0
    function handleMouseMove(e: MouseEvent) {
      mousePosRef.current.x = e.clientX
      mousePosRef.current.y = e.clientY
      if (!hoveredFileRef.current) return
      cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        if (tooltipRef.current) {
          tooltipRef.current.style.transform = computeTooltipTransform(
            mousePosRef.current.x,
            mousePosRef.current.y
          )
        }
      })
    }
    window.addEventListener("mousemove", handleMouseMove, { passive: true })
    return () => {
      window.removeEventListener("mousemove", handleMouseMove)
      cancelAnimationFrame(rafId)
    }
  }, [])

  const filesByPath = useMemo(() => {
    const map = new Map<string, CitySnapshot["files"][number]>()
    for (const f of snapshot.files) map.set(f.path, f)
    return map
  }, [snapshot.files])

  const file = hoveredFile ? filesByPath.get(hoveredFile) ?? null : null

  if (!file || file.path === selectedFile) return null

  const initialTransform =
    typeof window !== "undefined"
      ? computeTooltipTransform(mousePosRef.current.x, mousePosRef.current.y)
      : "translate3d(16px, 16px, 0)"

  const slash = file.path.lastIndexOf("/")

  return (
    <div
      ref={tooltipRef}
      className="glass-float pointer-events-none fixed left-0 top-0 z-[100] max-w-[300px] rounded-[14px] px-3 py-2 cc-fade-fast will-change-transform"
      style={{ transform: initialTransform }}
    >
      <p className="flex items-center gap-2 text-[13px] text-(--cream)">
        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: getFileColor(snapshot, file) }} />
        <span className="truncate font-medium">{file.path.slice(slash + 1)}</span>
      </p>
      {slash > 0 && <p className="truncate pl-4 text-[12px] text-(--muted)">{file.path.slice(0, slash)}</p>}
      <p className="mt-1 flex gap-3 pl-4 text-[12px] tabular-nums text-(--cream-dark)">
        <span>{file.lines.toLocaleString()} {file.lines === 1 ? "line" : "lines"}</span>
        {file.functions.length > 0 && (
          <span>{file.functions.length.toLocaleString()} {file.functions.length === 1 ? "function" : "functions"}</span>
        )}
        {isUnused(file) && <span className="text-(--sev-high)">Unused</span>}
      </p>
    </div>
  )
}

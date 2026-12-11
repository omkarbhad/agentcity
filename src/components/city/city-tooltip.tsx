"use client"

import { useEffect, useMemo, useRef } from "react"
import { CodeXmlIcon, FileTextIcon, PulseIcon, WaypointsIcon } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { FileIcon } from "./file-icons"
import type { CitySnapshot } from "@/lib/types/city"
import { useCityStore } from "./use-city-store"
import { UNKNOWN_COLOR } from "@/lib/theme"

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

  const districtColorByName = useMemo(() => {
    const map = new Map<string, string>()
    for (const d of snapshot.districts) map.set(d.name, d.color)
    return map
  }, [snapshot.districts])

  const file = hoveredFile ? filesByPath.get(hoveredFile) ?? null : null
  const districtColor = file ? districtColorByName.get(file.district) ?? UNKNOWN_COLOR : UNKNOWN_COLOR

  if (!file || file.path === selectedFile) return null

  const initialTransform =
    typeof window !== "undefined"
      ? computeTooltipTransform(mousePosRef.current.x, mousePosRef.current.y)
      : "translate3d(16px, 16px, 0)"

  const cplxClass = file.complexity <= 10 ? "text-(--sev-ok)" : file.complexity <= 25 ? "text-(--sev-med)" : "text-(--sev-high)"
  const fileName = file.path.split("/").pop() ?? file.path
  const ext = fileName.includes(".") ? fileName.slice(fileName.lastIndexOf(".")) : ""

  return (
    <div
      ref={tooltipRef}
      className="pointer-events-none fixed left-0 top-0 z-[100] min-w-[220px] max-w-[300px] overflow-hidden rounded-[10px] border border-(--border-pixel) bg-(--bg-card) shadow-(--shadow-lg) cc-fade-fast will-change-transform"
      style={{
        transform: initialTransform,
      }}
    >
      {/* Header */}
      <div className="flex items-center gap-2 border-b border-(--border-pixel) px-3 py-2">
        <FileIcon name={fileName} className="!size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-(--cream)">
          {fileName}
        </span>
        {ext && (
          <span className="shrink-0 rounded-full bg-(--bg-raised) px-2 py-px text-[11px] text-(--cream-dark)">
            {ext}
          </span>
        )}
      </div>

      <div className="px-3 py-2.5">
        {/* Path */}
        <p className="mb-2.5 flex items-center gap-1.5 truncate text-[12px] text-(--muted)">
          <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: districtColor }} />
          <span className="truncate">{file.path}</span>
        </p>

        {/* Stats grid */}
        <div className="grid grid-cols-4 gap-1">
          {[
            { v: file.lines, l: "Lines", c: "text-(--cream)", icon: FileTextIcon },
            { v: file.functions.length, l: "Fns", c: "text-(--cream)", icon: CodeXmlIcon },
            { v: file.complexity, l: "Cplx", c: cplxClass, icon: PulseIcon },
            { v: file.imports.length, l: "Deps", c: "text-(--sev-low)", icon: WaypointsIcon },
          ].map((s, i) => (
            <div key={i} className="rounded-[8px] bg-(--bg-raised) px-1 py-1.5 text-center">
              <div className={`text-[13px] font-semibold tabular-nums leading-none ${s.c}`}>
                {s.v.toLocaleString()}
              </div>
              <div className="mt-1 flex items-center justify-center gap-0.5 text-[10px] text-(--muted)">
                <AppIcon icon={s.icon} className="size-2.5 shrink-0 opacity-75" />
                <span>{s.l}</span>
              </div>
            </div>
          ))}
        </div>

        {/* Badges */}
        {(file.isReactComponent || file.hasUnusedExports || file.types.length > 0) && (
          <div className="mt-2.5 flex gap-1 border-t border-(--border-pixel) pt-2.5">
            {file.isReactComponent && (
              <span className="rounded-[6px] bg-[color-mix(in_srgb,var(--sev-low)_14%,transparent)] px-2 py-0.5 text-[11px] font-medium text-(--sev-low)">
                React
              </span>
            )}
            {file.hasUnusedExports && (
              <span className="rounded-[6px] bg-[color-mix(in_srgb,var(--sev-high)_14%,transparent)] px-2 py-0.5 text-[11px] font-medium text-(--sev-high)">
                Unused
              </span>
            )}
            {file.types.length > 0 && (
              <span className="rounded-[6px] bg-[color-mix(in_srgb,var(--sev-med)_14%,transparent)] px-2 py-0.5 text-[11px] font-medium text-(--sev-med)">
                {file.types.length} types
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

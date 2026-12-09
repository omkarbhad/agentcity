"use client"

import { useRouter } from "next/navigation"
import { cn } from "@codecity/ui/lib/utils"
import { ProgressTrack } from "@/components/base/progress/progress"
import { Spinner } from "@/components/base/spinner/spinner"
import { Button as BuiButton } from "@/components/base/buttons/button"

interface LoaderProps {
  size?: "sm" | "md" | "lg"
  text?: string
  className?: string
}

const sizes = {
  sm: { spinner: "sm" as const, text: "text-[12px]", gap: "gap-2" },
  md: { spinner: "md" as const, text: "text-[13px]", gap: "gap-2.5" },
  lg: { spinner: "lg" as const, text: "text-[13.5px]", gap: "gap-3" },
}

export function Loader({ size = "md", text, className }: LoaderProps) {
  const s = sizes[size]

  return (
    <div className={cn("flex items-center", s.gap, className)}>
      <Spinner size={s.spinner} className="shrink-0 text-primary" />
      {text && (
        <span className={cn("font-medium text-text-secondary", s.text)}>{text}</span>
      )}
    </div>
  )
}

interface TowerSpec {
  x: number
  baseY: number
  h: number
  top: string
  left: string
  right: string
  delay: string
}

const TOWERS: TowerSpec[] = [
  // Back row
  { x: 36, baseY: 34, h: 16, top: "#93c5fd", left: "#60a5fa", right: "#3b82f6", delay: "0ms" },
  { x: 52, baseY: 38, h: 22, top: "#a5b4fc", left: "#818cf8", right: "#6366f1", delay: "140ms" },
  { x: 20, baseY: 38, h: 13, top: "#6ee7b7", left: "#34d399", right: "#10b981", delay: "220ms" },
  // Center hero tower
  { x: 36, baseY: 44, h: 28, top: "#fca5a5", left: "#f87171", right: "#dc2626", delay: "80ms" },
  // Front row
  { x: 22, baseY: 48, h: 15, top: "#fde047", left: "#facc15", right: "#eab308", delay: "300ms" },
  { x: 50, baseY: 48, h: 17, top: "#fdba74", left: "#fb923c", right: "#ea580c", delay: "180ms" },
  { x: 36, baseY: 54, h: 11, top: "#67e8f9", left: "#38bdf8", right: "#0284c7", delay: "260ms" },
]

/** Crisp isometric 3D mini-skyline that rises in a gentle GPU-composited wave. */
function CitySkylineMark() {
  const hw = 7 // half-width of isometric diamond
  const hh = 3.8 // half-height of isometric diamond

  return (
    <svg
      width="72"
      height="62"
      viewBox="0 0 72 62"
      fill="none"
      aria-hidden="true"
      className="overflow-visible"
    >
      {/* Subtle isometric ground diamond */}
      <polygon
        points="36,24 66,40 36,56 6,40"
        className="fill-background-tertiary-default/80 stroke-separator-border"
        strokeWidth="1"
      />
      {TOWERS.map((t, i) => {
        const topY = t.baseY - t.h
        const topFace = `${t.x},${topY - hh} ${t.x + hw},${topY} ${t.x},${topY + hh} ${t.x - hw},${topY}`
        const leftFace = `${t.x - hw},${topY} ${t.x},${topY + hh} ${t.x},${t.baseY + hh} ${t.x - hw},${t.baseY}`
        const rightFace = `${t.x},${topY + hh} ${t.x + hw},${topY} ${t.x + hw},${t.baseY} ${t.x},${t.baseY + hh}`
        return (
          <g key={i} className="cc-tower" style={{ animationDelay: t.delay }}>
            <polygon points={leftFace} fill={t.left} />
            <polygon points={rightFace} fill={t.right} />
            <polygon points={topFace} fill={t.top} />
          </g>
        )
      })}
    </svg>
  )
}

export function PageLoader({
  text = "Loading...",
  fullScreen = true,
  onCancel,
  showCancel = true,
}: {
  text?: string
  fullScreen?: boolean
  onCancel?: () => void
  showCancel?: boolean
}) {
  const router = useRouter()
  const handleCancel = () => {
    if (onCancel) {
      onCancel()
    } else {
      router.replace("/dashboard")
    }
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex items-center justify-center bg-(--bg-deep) px-4",
        fullScreen ? "h-screen w-screen" : "h-full w-full"
      )}
    >
      <div className="flex w-full max-w-[240px] flex-col items-center gap-4 text-center">
        <CitySkylineMark />

        <div className="flex w-full flex-col items-center gap-2.5">
          <p className="text-[13px] font-medium tracking-[-0.01em] text-text-primary">
            {text}
          </p>
          <ProgressTrack percentage={0} size="sm" isIndeterminate className="w-[180px]" />
        </div>

        {showCancel && fullScreen && (
          <BuiButton
            type="button"
            variant="quiet"
            size="xs"
            onClick={handleCancel}
            className="mt-0.5 text-text-tertiary hover:text-text-primary"
          >
            Cancel
          </BuiButton>
        )}
      </div>
    </div>
  )
}

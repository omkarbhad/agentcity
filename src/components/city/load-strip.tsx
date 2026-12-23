"use client"

import { ProgressTrack } from "@/components/base/progress/progress"
import { cx } from "@/utils/cx"

/**
 * Progress at the bottom centre of a view: used for long-running background
 * tasks inside a project view (city geometry chunk loading, network
 * stabilization, incremental analyses). Detail text is optional.
 */
export function LoadStrip({
  label,
  percent,
  detail,
  leaving,
}: {
  label: string
  /** 0-100. Clamped before rendering. At 0 the bar moves without a number. */
  percent: number
  /** Optional right-aligned text, e.g. "1,234 / 3,000 files". */
  detail?: string | null
  /** Fade-out animation hook: pass `true` for one render before unmounting. */
  leaving?: boolean
}) {
  const clamped = Math.max(0, Math.min(100, percent))
  const percentLabel = Math.round(clamped)
  const isIndeterminate = clamped <= 0

  return (
    <div
      role="status"
      aria-live="polite"
      className={cx(
        "pointer-events-none absolute bottom-4 left-1/2 z-40 w-[min(340px,calc(100%-32px))] -translate-x-1/2",
        "glass-float rounded-[18px] px-4 py-3",
        "transition-[transform,opacity] duration-150 ease-out",
        leaving ? "translate-y-2 opacity-0" : "translate-y-0 opacity-100",
      )}
    >
      <div className="mb-2 flex items-center justify-between gap-3">
        <span className="min-w-0 truncate text-[12px] font-medium text-text-primary">{label}</span>
        <div className="flex shrink-0 items-center gap-2 tabular-nums">
          {detail ? (
            <span className="text-[11.5px] text-text-tertiary">{detail}</span>
          ) : null}
          {!isIndeterminate && <span className="text-[11.5px] font-medium text-text-secondary">{percentLabel}%</span>}
        </div>
      </div>
      <ProgressTrack
        percentage={clamped}
        size="sm"
        isIndeterminate={isIndeterminate}
      />
    </div>
  )
}

"use client"

import { ProgressTrack } from "@/components/base/progress/progress"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { cx } from "@/utils/cx"

/**
 * Bottom-center progress strip — used for any long-running background task
 * inside a project view (city geometry chunk loading, network stabilization,
 * future incremental analyses). Detail text is optional; pass `null` to hide it.
 */
export function LoadStrip({
  label,
  percent,
  detail,
  leaving,
}: {
  label: string
  /** 0-100. Clamped before rendering. */
  percent: number
  /** Optional right-aligned text, e.g. "1,234 / 3,000 files". */
  detail?: string | null
  /** Fade-out animation hook — pass `true` for one render before unmounting. */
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
        "pointer-events-none absolute bottom-4 left-1/2 z-40 w-[min(360px,calc(100%-32px))] -translate-x-1/2",
        "rounded-[14px] border border-(--border-pixel) bg-(--bg) px-3.5 py-2.5 shadow-(--shadow-lg)",
        "transition-all duration-300 ease-out",
        leaving ? "translate-y-1.5 opacity-0" : "translate-y-0 opacity-100",
      )}
    >
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <SpinnerGlyph size="xs" />
          <span className="truncate text-[12px] font-medium text-(--cream)">
            {label}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2 tabular-nums">
          {detail ? (
            <span className="text-[11px] text-(--muted)">{detail}</span>
          ) : null}
          <span className="font-mono text-[11px] font-medium text-(--cream)">
            {percentLabel}%
          </span>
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

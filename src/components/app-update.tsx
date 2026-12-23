"use client"

import { ProgressTrack } from "@/components/base/progress/progress"
import { AppIcon } from "@/components/ui/app-icon"
import { DownloadIcon, RotateCcwIcon } from "@/components/ui/icons"
import { SIDEBAR_RAIL_ITEM, SIDEBAR_ROW } from "@/components/window-frame"
import { useAppUpdate } from "@/lib/app-updater"
import { cx } from "@/utils/cx"

/** The newer version, once there is one: download it, then restart. `rail` is its round icon in a closed sidebar. */
export function UpdateRow({ rail }: { rail?: boolean }) {
  const { phase, version, progress, problem, download, restart } = useAppUpdate()
  if (phase !== "available" && phase !== "downloading" && phase !== "ready") return null

  const downloading = phase === "downloading"
  const label = downloading ? `Downloading ${version}` : phase === "ready" ? "Restart to update" : `Update to ${version}`
  const button = {
    type: "button" as const,
    disabled: downloading,
    onClick: () => void (phase === "ready" ? restart() : download()),
  }
  const icon = <AppIcon icon={phase === "ready" ? RotateCcwIcon : DownloadIcon} className={rail ? "size-[17px]" : "size-4 shrink-0"} />

  if (rail) {
    return (
      <button {...button} title={problem ?? label} aria-label={label} className={cx(SIDEBAR_RAIL_ITEM, "cursor-pointer text-(--cream)")}>
        {icon}
      </button>
    )
  }
  return (
    <>
      {problem && <p role="alert" className="px-3 py-1 text-[12px] leading-snug text-(--sev-high)">{problem}</p>}
      <button {...button} className={cx(SIDEBAR_ROW, "text-(--cream) disabled:opacity-100")}>
        {icon}
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {downloading && <span className="text-[12px] tabular-nums text-(--muted)">{progress}%</span>}
          </span>
          {downloading && <ProgressTrack percentage={progress} size="sm" className="mt-1" />}
        </span>
      </button>
    </>
  )
}

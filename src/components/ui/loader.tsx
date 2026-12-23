"use client"

import { useRouter } from "next/navigation"
import { cn } from "@codecity/ui/lib/utils"
import { useSettings } from "@/lib/settings"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { RisingCity } from "@/components/ui/rising-city"
import { FrameNav, ThemeToggle, WindowBar, WindowDragArea } from "@/components/window-frame"

interface LoaderProps {
  size?: "sm" | "md" | "lg"
  text?: string
  variant?: "card" | "inline"
  className?: string
}

const sizes = {
  sm: { spinner: "sm" as const, text: "text-[12px]", gap: "gap-2" },
  md: { spinner: "md" as const, text: "text-[13px]", gap: "gap-2.5" },
  lg: { spinner: "lg" as const, text: "text-[13.5px]", gap: "gap-3" },
}

export function Loader({ size = "md", text, variant = "card", className }: LoaderProps) {
  const s = sizes[size]

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex items-center",
        s.gap,
        variant === "card" &&
          "glass-float cc-pop-in rounded-full px-4 py-2.5",
        className
      )}
    >
      <SpinnerGlyph size={s.spinner} className="shrink-0 text-text-tertiary" />
      {text && (
        <span className={cn("font-medium text-text-secondary", s.text)}>{text}</span>
      )}
    </div>
  )
}

/** Indent and width of the bars that stand for the file tree. */
const TREE_ROWS = [
  [0, 96], [1, 112], [2, 128], [2, 96], [2, 112], [1, 80], [2, 144], [2, 96], [1, 112], [1, 80], [1, 128],
]

/** The project window before its city is there: the same bar, tree and stage, so nothing jumps when it arrives. */
export function CityLoadingSkeleton({
  projectName,
  text = "Loading city",
  onCancel,
}: {
  projectName?: string
  text?: string
  onCancel?: () => void
}) {
  const router = useRouter()
  const sidebarOpen = useSettings((s) => s.sidebarOpen)

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex h-screen w-screen flex-col overflow-hidden bg-(--bg-deep) text-(--cream)"
    >
      <WindowBar>
        <FrameNav />
        {projectName && <span className="truncate px-2 text-[13px] font-medium">{projectName}</span>}
        <WindowDragArea />
        <ThemeToggle />
      </WindowBar>

      <div className="flex min-h-0 flex-1 gap-3 px-2 pb-2">
        {sidebarOpen && (
          <div className="flex w-[250px] shrink-0 flex-col gap-3 pt-3" aria-hidden="true">
            {TREE_ROWS.map(([indent, width], i) => (
              <div
                key={i}
                className="h-3 shrink-0 animate-pulse rounded-full bg-(--bg-raised)"
                style={{ marginLeft: indent * 14 + 12, width, animationDelay: `${i * 45}ms` }}
              />
            ))}
          </div>
        )}
        <main className="flex min-w-0 flex-1 items-center justify-center rounded-[18px] border border-(--border-pixel) bg-(--bg)">
          <LoadingStatus
            text={projectName ? `Opening ${projectName}` : text}
            onCancel={onCancel ?? (() => router.replace("/dashboard"))}
          />
        </main>
      </div>
    </div>
  )
}

/** A city that rises over and over, what is loading, and a way out. */
export function LoadingStatus({ text, onCancel }: { text: string; onCancel?: () => void }) {
  return (
    <div className="flex w-full max-w-[220px] flex-col items-center gap-3 text-center">
      <RisingCity className="w-[180px]" />
      <p className="max-w-full truncate text-[13px] font-medium text-text-primary">{text}</p>
      {onCancel && (
        <BuiButton type="button" variant="quiet" size="xs" onClick={onCancel}>
          Cancel
        </BuiButton>
      )}
    </div>
  )
}

export function PageLoader({
  text = "Loading…",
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
        "flex items-center justify-center px-4",
        fullScreen ? "h-screen w-screen bg-(--bg-deep)" : "h-full w-full"
      )}
    >
      <LoadingStatus text={text} onCancel={showCancel && fullScreen ? handleCancel : undefined} />
    </div>
  )
}

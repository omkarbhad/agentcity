"use client"

import { useRouter } from "next/navigation"
import { cn } from "@codecity/ui/lib/utils"
import { ProgressTrack } from "@/components/base/progress/progress"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { LogoMark } from "@/components/logo"
import { FrameNav, ThemeToggle, useReserveTrafficLights } from "@/components/window-frame"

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
          "rounded-[18px] border border-(--border-pixel) bg-(--bg)/92 px-4 py-2.5 shadow-(--shadow-lg) backdrop-blur-md cc-pop-in",
        className
      )}
    >
      <SpinnerGlyph size={s.spinner} className="shrink-0 text-primary" />
      {text && (
        <span className={cn("font-medium text-text-secondary", s.text)}>{text}</span>
      )}
    </div>
  )
}

const TREE_SKELETON_ROWS = [
  { indent: 0, w: "w-24", folder: true },
  { indent: 1, w: "w-28", folder: true },
  { indent: 2, w: "w-32", folder: false },
  { indent: 2, w: "w-24", folder: false },
  { indent: 2, w: "w-28", folder: false },
  { indent: 1, w: "w-20", folder: true },
  { indent: 2, w: "w-36", folder: false },
  { indent: 2, w: "w-24", folder: false },
  { indent: 1, w: "w-28", folder: false },
  { indent: 1, w: "w-20", folder: false },
  { indent: 1, w: "w-32", folder: false },
]

/**
 * Full workspace skeleton for `/project` — preserves the exact sculpted bento
 * shell (macOS titlebar, left file-tree capsule, center 3D stage capsule) so
 * opening a city feels seamless instead of flashing a blank screen.
 */
export function CityLoadingSkeleton({
  projectName,
  text = "Loading city…",
  onCancel,
}: {
  projectName?: string
  text?: string
  onCancel?: () => void
}) {
  const router = useRouter()
  const reserveLights = useReserveTrafficLights()
  const handleCancel = () => {
    if (onCancel) onCancel()
    else router.replace("/dashboard")
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex h-screen w-screen flex-col overflow-hidden bg-(--bg-deep) text-(--cream)"
    >
      {/* Unified macOS titlebar matching ProjectShell */}
      <header
        className="flex h-11 shrink-0 items-center justify-between gap-2 bg-(--bg-deep) pr-2.5"
        style={{ paddingLeft: reserveLights ? 80 : 12 }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <FrameNav />
          <span className="mx-0.5 h-4 w-px shrink-0 bg-(--border-pixel)" aria-hidden="true" />
          {projectName ? (
            <div className="flex h-7 items-center gap-2 rounded-lg px-2 text-[12.5px] font-medium text-(--cream)">
              <LogoMark className="size-[18px] rounded-[5px]" />
              <span className="max-w-[180px] truncate">{projectName}</span>
            </div>
          ) : (
            <div className="flex items-center gap-2 px-1">
              <div className="size-[18px] animate-pulse rounded-[5px] bg-(--bg-raised)" />
              <div className="h-3.5 w-24 animate-pulse rounded-md bg-(--bg-raised)" />
            </div>
          )}
        </div>

        <div data-tauri-drag-region className="h-full min-h-8 min-w-4 flex-1 self-stretch" />

        <div className="flex h-7.5 shrink-0 items-center gap-1 rounded-full border border-(--border-pixel) bg-(--bg) p-0.5">
          <div className="mx-1.5 h-3.5 w-16 animate-pulse rounded-full bg-(--bg-raised)" />
          <ThemeToggle size="xs" className="rounded-full" />
        </div>
      </header>

      {/* Main sculpted bento workspace */}
      <div className="flex min-h-0 flex-1 gap-2 px-2 pb-2">
        {/* Left file-tree capsule skeleton */}
        <div className="hidden w-[260px] shrink-0 flex-col gap-2 md:flex">
          <aside className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg) p-2.5">
            <div className="space-y-1.5">
              {TREE_SKELETON_ROWS.map((row, idx) => (
                <div
                  key={idx}
                  className="flex h-6 items-center gap-2"
                  style={{ paddingLeft: row.indent * 14 + 4 }}
                >
                  <div
                    className={cn(
                      "size-3.5 shrink-0 animate-pulse rounded-[4px]",
                      row.folder ? "bg-(--bg-on)" : "bg-(--bg-raised)"
                    )}
                    style={{ animationDelay: `${idx * 45}ms` }}
                  />
                  <div
                    className={cn(
                      "h-2.5 animate-pulse rounded-full",
                      row.w,
                      row.folder ? "bg-(--bg-on)" : "bg-(--bg-raised)"
                    )}
                    style={{ animationDelay: `${idx * 45}ms` }}
                  />
                </div>
              ))}
            </div>
          </aside>

          {/* Bottom Settings capsule skeleton */}
          <div className="flex h-10 shrink-0 items-center gap-2 rounded-[18px] border border-(--border-pixel) bg-(--bg) px-3.5">
            <div className="size-3.5 animate-pulse rounded-full bg-(--bg-raised)" />
            <div className="h-2.5 w-14 animate-pulse rounded-full bg-(--bg-raised)" />
          </div>
        </div>

        {/* Center 3D city stage capsule */}
        <main className="relative flex min-w-0 flex-1 items-center justify-center overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg)">
          {/* Subtle architectural dot grid */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-45"
            style={{
              backgroundImage:
                "radial-gradient(circle at 1px 1px, var(--border-light) 1px, transparent 0)",
              backgroundSize: "24px 24px",
              maskImage: "radial-gradient(ellipse 68% 68% at 50% 50%, black 20%, transparent 100%)",
              WebkitMaskImage:
                "radial-gradient(ellipse 68% 68% at 50% 50%, black 20%, transparent 100%)",
            }}
          />

          {/* Centered minimal BoardUI status card */}
          <div className="relative z-10 flex w-full max-w-[300px] flex-col items-center gap-4 rounded-[18px] border border-(--border-pixel) bg-(--bg)/92 px-6 py-5 text-center shadow-(--shadow-lg) backdrop-blur-md cc-pop-in">
            <div className="flex size-10 items-center justify-center rounded-[12px] border border-(--border-pixel) bg-(--bg-card) shadow-2xs">
              <LogoMark className="size-6 rounded-[6px]" />
            </div>

            <div className="flex w-full flex-col items-center gap-1">
              <div className="flex items-center gap-2">
                <SpinnerGlyph size="xs" className="text-primary" />
                <p className="truncate text-[13px] font-medium tracking-[-0.01em] text-text-primary">
                  {projectName ? `Opening ${projectName}` : text}
                </p>
              </div>
              <p className="text-[11.5px] text-text-tertiary">
                Preparing layout &amp; file graph
              </p>
            </div>

            <ProgressTrack percentage={0} size="sm" isIndeterminate className="w-full" />

            <BuiButton
              type="button"
              variant="quiet"
              size="xs"
              onClick={handleCancel}
              className="-mt-1 text-text-tertiary hover:text-text-primary"
            >
              Cancel
            </BuiButton>
          </div>
        </main>
      </div>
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
      <div className="flex w-full max-w-[260px] flex-col items-center gap-3.5 text-center">
        {fullScreen && (
          <div className="flex size-9 items-center justify-center rounded-[11px] border border-(--border-pixel) bg-(--bg) shadow-2xs">
            <LogoMark className="size-5 rounded-[5px]" />
          </div>
        )}

        <div className="flex w-full flex-col items-center gap-2.5">
          <div className="flex items-center gap-2">
            <SpinnerGlyph size="xs" className="text-primary" />
            <p className="text-[12.5px] font-medium tracking-[-0.01em] text-text-primary">
              {text}
            </p>
          </div>
          <ProgressTrack percentage={0} size="sm" isIndeterminate className="w-[180px]" />
        </div>

        {showCancel && fullScreen && (
          <BuiButton
            type="button"
            variant="quiet"
            size="xs"
            onClick={handleCancel}
            className="text-text-tertiary hover:text-text-primary"
          >
            Cancel
          </BuiButton>
        )}
      </div>
    </div>
  )
}

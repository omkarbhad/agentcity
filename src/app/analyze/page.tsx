"use client"

import { Suspense, useEffect, useState } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { TriangleAlertIcon, ChevronLeftIcon, CircleStopIcon, CheckIcon } from "@/components/ui/icons"
import { cancelProject, getProject } from "@/lib/tauri"
import { normalizeProjectRecord, type Project } from "@/lib/projects"
import { PageLoader } from "@/components/ui/loader"
import { ProjectIcon } from "@/components/project-icon"
import { AppIcon } from "@/components/ui/app-icon"
import { ProgressBar } from "@/components/base/progress/progress"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { Chip } from "@/components/base/badges/chip"
import { StatusDot } from "@/components/base/badges/status-dot"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { AgentThinking } from "@/components/application/agent-thinking/agent-thinking"
import { FrameNav, ThemeToggle, useReserveTrafficLights } from "@/components/window-frame"

const POLL_MS = 1000
/** Consecutive backend errors tolerated before the page stops polling and shows an error. */
const MAX_POLL_FAILURES = 5

// Stages the Rust pipeline reports in progress_stage (src-tauri/src/analysis/pipeline), in order.
// "downloaded" means the download finished, so it counts as the start of the scan step.
const STAGES = [
  { keys: ["download"], label: "Download repository" },
  { keys: ["downloaded", "scan"], label: "Find source files" },
  { keys: ["parse"], label: "Parse files" },
  { keys: ["resolve"], label: "Resolve imports" },
  { keys: ["persist"], label: "Store results" },
  { keys: ["layout"], label: "Lay out city" },
  { keys: ["save"], label: "Save snapshot" },
]

export default function AnalyzePage() {
  return (
    <Suspense fallback={<PageLoader text="Preparing city..." />}>
      <AnalyzeContent />
    </Suspense>
  )
}

function repoLabel(project: Project | null) {
  const source = project?.repoUrl || project?.name || ""
  return source.replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "") || "repository"
}

export interface AnalyzeLoaderCardProps {
  project: Project | null
  error: string | null
  cancelling: boolean
  onCancel: () => void
  percent?: number
}

export function AnalyzeLoaderCard({
  project,
  error,
  cancelling,
  onCancel,
  percent: percentProp,
}: AnalyzeLoaderCardProps) {
  const rawPercent = percentProp ?? project?.progress ?? 0
  const isFinitePercent = Number.isFinite(rawPercent)
  const percent = isFinitePercent ? Math.min(100, Math.max(0, Math.round(rawPercent))) : 0
  const isIndeterminate = !isFinitePercent || percent <= 0
  const message = project?.progressMessage?.trim() || "Preparing city…"
  const stageIndex = STAGES.findIndex((s) => s.keys.includes(project?.progressStage ?? ""))
  const discovered = project?.filesDiscovered ?? 0
  const parsed = project?.filesParsed ?? 0
  const label = repoLabel(project)

  return (
    <section
      aria-labelledby="analyze-title"
      className="w-full max-w-[460px] overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg) shadow-(--shadow-lg)"
    >
      {/* Header */}
      <header className="flex items-center gap-3 border-b border-(--border-pixel) px-5 py-4">
        <ProjectIcon
          name={project?.name || label}
          repoUrl={project?.repoUrl}
          className="size-9 shrink-0 rounded-[10px]"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h1 id="analyze-title" className="truncate text-[14px] font-semibold tracking-[-0.01em] text-(--cream)">
              {error ? "City build stopped" : "Building city"}
            </h1>
            <Chip variant="caption" color={error ? "rose" : "neutral"} className="shrink-0 gap-1.5">
              <StatusDot color={error ? "red" : "green"} />
              {error ? "Stopped" : "Running"}
            </Chip>
          </div>
          <p className="mt-0.5 truncate text-[11.5px] text-(--muted)">{label}</p>
        </div>
      </header>

      {error ? (
        <div className="space-y-4 p-5">
          <div className="flex items-start gap-2.5 rounded-[12px] border border-(--sev-high)/25 bg-(--sev-high)/8 px-3.5 py-3 text-[12.5px] leading-[1.5] text-(--sev-high)">
            <AppIcon icon={TriangleAlertIcon} className="mt-0.5 size-4 shrink-0" />
            <span>{error}</span>
          </div>
          <div className="flex items-center justify-end">
            <Link
              href="/dashboard"
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-button-primary px-3.5 text-body-medium text-text-white shadow-xs button-press-motion"
            >
              <AppIcon icon={ChevronLeftIcon} className="size-3.5" />
              Back to dashboard
            </Link>
          </div>
        </div>
      ) : (
        <div className="space-y-5 p-5">
          {/* Live status + progress */}
          <div className="space-y-2.5 rounded-[14px] border border-(--border-pixel) bg-(--bg-card)/60 p-3.5">
            <div className="flex items-center justify-between gap-3">
              <AgentThinking
                variant="wave"
                label={message}
                showTimer={false}
                className="min-w-0 flex-1 [&>span]:truncate [&>span]:text-[12.5px]"
              />
              <span className="shrink-0 text-[13px] font-semibold tabular-nums text-(--cream)">
                {percent}%
              </span>
            </div>
            <ProgressBar
              aria-label="Analysis progress"
              value={percent}
              isIndeterminate={isIndeterminate}
              size="sm"
            />
            {discovered > 0 && (
              <p className="text-[11px] tabular-nums text-(--muted)">
                {parsed.toLocaleString()} / {discovered.toLocaleString()} files parsed
              </p>
            )}
          </div>

          {/* Pipeline stages */}
          <ol className="space-y-1" aria-label="Pipeline stages">
            {STAGES.map((stage, i) => {
              const state =
                stageIndex < 0 ? "pending" : i < stageIndex ? "done" : i === stageIndex ? "current" : "pending"
              return (
                <li
                  key={stage.label}
                  className={`flex items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-[12.5px] transition-colors ${
                    state === "current"
                      ? "bg-(--bg-card) font-medium text-(--cream)"
                      : state === "done"
                        ? "text-(--cream-dark)"
                        : "text-(--muted)"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
                      state === "done"
                        ? "border-(--sev-ok)/40 bg-(--sev-ok)/15 text-(--sev-ok)"
                        : state === "current"
                          ? "border-primary/60 bg-primary/12"
                          : "border-(--border-light) bg-transparent"
                    }`}
                  >
                    {state === "done" && <AppIcon icon={CheckIcon} className="size-2.5" />}
                    {state === "current" && <SpinnerGlyph size="xs" className="text-primary" />}
                  </span>
                  <span className="flex-1 truncate">{stage.label}</span>
                  {state === "done" && (
                    <span className="text-[10.5px] text-(--dim)">Done</span>
                  )}
                  {state === "current" && (
                    <span className="text-[10.5px] text-primary">Running</span>
                  )}
                </li>
              )
            })}
          </ol>

          {/* Footer actions */}
          <div className="flex items-center justify-between gap-2 border-t border-(--border-pixel) pt-4">
            <p className="text-[11.5px] text-(--muted)">Runs in background if you leave.</p>
            <div className="flex shrink-0 items-center gap-2">
              <Link
                href="/dashboard"
                className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-border-button-default bg-background-primary-default px-3 text-[12.5px] font-medium text-text-primary button-press-motion hover:border-border-button-hover hover:bg-background-primary-hover"
              >
                <AppIcon icon={ChevronLeftIcon} className="size-3.5" />
                Dashboard
              </Link>
              <BuiButton
                type="button"
                variant="secondary"
                size="small"
                onClick={onCancel}
                disabled={cancelling || !project}
                className="gap-1.5 text-(--sev-high) hover:border-(--sev-high)/40 hover:bg-(--sev-high)/8"
              >
                <AppIcon icon={CircleStopIcon} className="size-3.5" />
                {cancelling ? "Cancelling…" : "Cancel"}
              </BuiButton>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

function AnalyzeContent() {
  const searchParams = useSearchParams()
  const id = searchParams.get("id") ?? ""
  const router = useRouter()
  const reserveLights = useReserveTrafficLights()
  const [project, setProject] = useState<Project | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState(false)

  useEffect(() => {
    setProject(null)
    setError(null)
    setCancelling(false)
    if (!id) {
      setError("No project id was given.")
      return
    }
    // setTimeout chain (not setInterval) so a slow backend call never overlaps the next poll.
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let failures = 0

    async function poll() {
      if (stopped) return
      try {
        const record = await getProject(id)
        if (stopped) return
        failures = 0
        if (!record) {
          setError("Project not found. It may have been deleted.")
          return
        }
        const next = normalizeProjectRecord(record as unknown as Record<string, unknown>)
        setProject(next)
        if (next.status === "COMPLETED") {
          router.replace(`/project?id=${encodeURIComponent(id)}`)
          return
        }
        if (next.status === "FAILED" || next.status === "CANCELLED") {
          setError(next.error || (next.status === "CANCELLED" ? "Analysis was cancelled." : "Analysis failed."))
          return
        }
      } catch (err) {
        if (stopped) return
        failures += 1
        if (failures >= MAX_POLL_FAILURES) {
          const detail = err instanceof Error && err.message ? ` (${err.message})` : ""
          setError(`Lost contact with the analysis backend${detail}. It may still be running. Check the dashboard.`)
          return
        }
      }
      timer = setTimeout(poll, POLL_MS)
    }

    poll()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
    }
  }, [id, router])

  async function handleCancel() {
    setCancelling(true)
    try {
      await cancelProject(id)
    } finally {
      router.replace("/dashboard")
    }
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-(--bg-deep) text-(--cream)">
      {/* Unified macOS titlebar */}
      <header
        className="flex h-11 shrink-0 items-center justify-between gap-2 bg-(--bg-deep) pr-3"
        style={{ paddingLeft: reserveLights ? 80 : 12 }}
      >
        <FrameNav />
        <div className="flex h-7.5 items-center rounded-full border border-(--border-pixel) bg-(--bg) p-0.5">
          <ThemeToggle size="xs" className="rounded-full" />
        </div>
      </header>

      {/* Sculpted curved bento canvas */}
      <main className="flex min-h-0 flex-1 items-center justify-center px-4 pb-4">
        <AnalyzeLoaderCard
          project={project}
          error={error}
          cancelling={cancelling}
          onCancel={handleCancel}
        />
      </main>
    </div>
  )
}

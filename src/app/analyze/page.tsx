"use client"

import { Suspense, useEffect, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { Button } from "@/components/base/buttons/button"
import { ProgressBar } from "@/components/base/progress/progress"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { ProjectIcon } from "@/components/project-icon"
import { AppIcon } from "@/components/ui/app-icon"
import { EmptyState } from "@/components/ui/empty-state"
import { CheckIcon } from "@/components/ui/icons"
import { PageLoader } from "@/components/ui/loader"
import { RisingCity } from "@/components/ui/rising-city"
import { FrameNav, ThemeToggle, WindowBar, WindowDragArea } from "@/components/window-frame"
import { normalizeProjectRecord, type Project } from "@/lib/projects"
import { cancelProject, getProject } from "@/lib/tauri"
import { cx } from "@/utils/cx"

const POLL_MS = 400
/** Consecutive backend errors tolerated before the page stops polling and shows an error. */
const MAX_POLL_FAILURES = 5

// Stages the Rust pipeline reports in progress_stage (src-tauri/src/analysis/pipeline), in order.
// "downloaded" means the download finished, so it counts as the start of the scan step.
const STAGES = [
  { keys: ["download"], label: "Download repository" },
  { keys: ["downloaded", "scan"], label: "Find source files" },
  { keys: ["parse"], label: "Parse files" },
  { keys: ["resolve"], label: "Resolve imports" },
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
  return source.replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "")
}

/** How far the city is: the step it is at and the ones still to come. Or why it stopped. */
export function BuildProgress({
  project,
  error,
  cancelling,
  onCancel,
}: {
  project: Project | null
  error: string | null
  cancelling: boolean
  onCancel: () => void
}) {
  const router = useRouter()
  const toCities = (variant: "primary" | "secondary") => (
    <Button variant={variant} size="small" onClick={() => router.push("/dashboard")}>
      My cities
    </Button>
  )

  if (error) return <EmptyState title="The city was not built" description={error} action={toCities("primary")} />

  const percent = Math.min(100, Math.round(project?.progress ?? 0))
  const started = percent > 0
  const current = STAGES.findIndex((stage) => stage.keys.includes(project?.progressStage ?? ""))
  const discovered = project?.filesDiscovered ?? 0
  const repo = repoLabel(project)
  const isFolder = /^[/~]/.test(project?.repoUrl ?? "")
  const name = project?.name || repo

  return (
    <section aria-labelledby="build-title" className="w-full max-w-[420px]">
      <RisingCity progress={started ? percent : undefined} className="mx-auto mb-7 w-[300px]" />
      <header className="flex items-center gap-3.5">
        {project && <ProjectIcon name={name} repoUrl={project.repoUrl} className="size-10 shrink-0" />}
        <div className="min-w-0 flex-1">
          <h1 id="build-title" className="truncate text-[22px] font-medium tracking-[-0.02em]">
            {name ? `Building ${name}` : "Building your city"}
          </h1>
          {repo !== name && <p className="truncate text-[13px] text-(--muted)">{repo}</p>}
        </div>
      </header>

      <div className="mt-7 space-y-2.5">
        <div className="flex items-baseline justify-between gap-3 text-[13px]">
          <p className="min-w-0 truncate text-(--cream-dark)">{project?.progressMessage?.trim() || "Getting ready…"}</p>
          {started && <span className="tabular-nums">{percent}%</span>}
        </div>
        <ProgressBar aria-label="Analysis progress" value={started ? percent : 0} isIndeterminate={!started} size="sm" />
        {discovered > 0 && (
          <p className="text-[12px] tabular-nums text-(--dim)">
            {(project?.filesParsed ?? 0).toLocaleString()} of {discovered.toLocaleString()} files read
          </p>
        )}
      </div>

      <ol className="mt-6" aria-label="Steps">
        {STAGES.map((stage, i) => {
          // A folder of this computer is not downloaded
          if (isFolder && i === 0) return null
          const state = i === current ? "current" : i < current ? "done" : "pending"
          return (
            <li
              key={stage.label}
              data-state={state}
              aria-current={state === "current" ? "step" : undefined}
              className={cx(
                "flex h-8 items-center gap-2.5 text-[13px]",
                state === "current" ? "text-(--cream)" : state === "done" ? "text-(--cream-dark)" : "text-(--dim)",
              )}
            >
              <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
                {state === "done" && <AppIcon icon={CheckIcon} className="size-3.5 text-(--muted)" />}
                {state === "current" && <SpinnerGlyph size="xs" />}
              </span>
              {stage.label}
            </li>
          )
        })}
      </ol>

      <footer className="mt-6 flex items-center gap-2">
        <p className="mr-auto text-[13px] text-(--muted)">It keeps building if you leave.</p>
        <Button variant="quiet" size="small" onClick={onCancel} disabled={cancelling || !project}>
          {cancelling ? "Cancelling…" : "Cancel"}
        </Button>
        {toCities("secondary")}
      </footer>
    </section>
  )
}

function AnalyzeContent() {
  const searchParams = useSearchParams()
  const id = searchParams.get("id") ?? ""
  const router = useRouter()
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
          setError(next.error || (next.status === "CANCELLED" ? "You cancelled it." : "Something went wrong while reading the code."))
          return
        }
      } catch (err) {
        if (stopped) return
        failures += 1
        if (failures >= MAX_POLL_FAILURES) {
          const detail = err instanceof Error && err.message ? ` (${err.message})` : ""
          setError(`Lost contact with the analysis backend${detail}. It may still be running. My cities shows whether it is.`)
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
      <WindowBar>
        <FrameNav />
        <WindowDragArea />
        <ThemeToggle />
      </WindowBar>
      <main className="scroll-thin flex min-h-0 flex-1 overflow-y-auto px-6 pb-11">
        <div className="m-auto flex w-full justify-center py-4">
          <BuildProgress project={project} error={error} cancelling={cancelling} onCancel={handleCancel} />
        </div>
      </main>
    </div>
  )
}

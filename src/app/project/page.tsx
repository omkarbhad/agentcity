"use client"

import { Suspense, useCallback, useEffect, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useRouter, useSearchParams } from "next/navigation"
import { ProjectVisualization } from "@/components/city/project-visualization"
import {
  AUTO_REFRESH_STORAGE_KEY,
  createAutoRefreshController,
} from "@/components/city/auto-refresh"
import { useEditorStore } from "@/components/city/use-editor-store"

const RESPECT_GITIGNORE_STORAGE_KEY = "codecity:respect-gitignore"
import { TriangleAlertIcon, ChevronLeftIcon, FolderOpenIcon, RefreshCwIcon } from "@/components/ui/icons"
import { CityLoadingSkeleton } from "@/components/ui/loader"
import type { CitySnapshot } from "@/lib/types/city"
import {
  checkProjectStatus,
  listenAutoRefresh,
  setAutoRefreshProject,
  getProject,
  getProjectSnapshot,
  pickFolderDialog,
  refreshAnalysis,
  updateProjectPath,
  type ProjectRecord,
  type ProjectStatusResult,
} from "@/lib/tauri"
import { AppIcon } from "@/components/ui/app-icon"
import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@codecity/ui/components/dialog"

type RefreshState = {
  status: "idle" | "running" | "failed"
  progress: number
  message: string
}

export default function ProjectPage() {
  return (
    <Suspense fallback={<CityLoadingSkeleton />}>
      <ProjectContent />
    </Suspense>
  )
}

function ProjectContent() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const queryClient = useQueryClient()
  const id = searchParams.get("id") ?? ""

  const [snapshot, setSnapshot] = useState<CitySnapshot | null>(null)
  const [projectName, setProjectName] = useState("")
  const [repoUrl, setRepoUrl] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshState, setRefreshState] = useState<RefreshState>({
    status: "idle",
    progress: 0,
    message: "",
  })
  const [repoStatus, setRepoStatus] = useState<ProjectStatusResult | null>(null)
  const [pathDialogOpen, setPathDialogOpen] = useState(false)
  const [pathDraft, setPathDraft] = useState("")
  const [pathSaving, setPathSaving] = useState(false)
  const [pathError, setPathError] = useState<string | null>(null)
  const refreshPollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // Id whose snapshot a finished refresh already put on screen; the load effect skips it.
  const loadedIdRef = useRef<string | null>(null)

  const checkStatus = useCallback(async (projectId: string) => {
    if (!projectId) return
    const status = await checkProjectStatus(projectId)
    setRepoStatus(status)
  }, [])

  // Re-check path existence & staleness on load and whenever the window regains focus
  useEffect(() => {
    if (!id) return
    void checkStatus(id)
    const onFocus = () => { void checkStatus(id) }
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [id, checkStatus])

  useEffect(() => {
    return () => {
      if (refreshPollRef.current) {
        clearInterval(refreshPollRef.current)
        refreshPollRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (id && id === loadedIdRef.current) return
    loadedIdRef.current = null
    let cancelled = false
    if (refreshPollRef.current) clearInterval(refreshPollRef.current)
    refreshPollRef.current = null
    setLoading(true)
    setError(null)
    setSnapshot(null)
    setProjectName("")
    setRepoUrl("")
    setRefreshState({ status: "idle", progress: 0, message: "" })

    async function load() {
      try {
        if (!id) {
          setError("Project id missing.")
          return
        }
        const projectData = await getProject(id)
        if (cancelled) return
        if (!projectData) {
          setError("Project not found. It may have been deleted. Try analyzing it again.")
          return
        }
        setProjectName(projectData.name)
        setRepoUrl(projectData.repo_url)

        if (projectData.status === "PROCESSING") {
          router.replace(`/analyze?id=${encodeURIComponent(id)}`)
          return
        }

        if (projectData.status === "FAILED") {
          setError(`Analysis failed: ${projectData.error ?? "Unknown error"}`)
          return
        }

        const data = await getProjectSnapshot(id)
        if (cancelled) return
        if (!data) {
          setError("Snapshot not found. Try re-analyzing the repository.")
          return
        }
        loadedIdRef.current = id
        setSnapshot(data as unknown as CitySnapshot)
      } catch {
        if (!cancelled) setError("Failed to load project. Try again later.")
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => {
      cancelled = true
      if (refreshPollRef.current) clearInterval(refreshPollRef.current)
      refreshPollRef.current = null
    }
  }, [id, router])

  async function loadCompletedProject(project: ProjectRecord, isCurrent: () => boolean) {
    const data = await getProjectSnapshot(project.id)
    if (!isCurrent()) return
    if (!data) {
      throw new Error("Refresh finished but no snapshot was saved.")
    }

    loadedIdRef.current = project.id
    setProjectName(project.name)
    setRepoUrl(project.repo_url)
    setSnapshot(data as unknown as CitySnapshot)
    queryClient.setQueryData(["project-snapshot", project.id], data)
    void queryClient.invalidateQueries({ queryKey: ["projects"] })
    // A re-analyze started from the error card must leave the error screen once it succeeds.
    setError(null)
    setRefreshState({ status: "idle", progress: 100, message: "" })
    void checkStatus(project.id)
    router.replace(`/project?id=${encodeURIComponent(project.id)}`)
  }

  function startRefreshPolling(projectId: string) {
    if (refreshPollRef.current) clearInterval(refreshPollRef.current)

    // A tick that resolves after the poll was cleared (page left, other project opened) must do nothing.
    const handle = setInterval(async () => {
      const isCurrent = () => refreshPollRef.current === handle
      try {
        const project = await getProject(projectId)
        if (!isCurrent()) return
        if (!project) {
          throw new Error("Refresh project disappeared.")
        }

        setRefreshState({
          status: "running",
          progress: Math.round(project.progress ?? 0),
          message: project.progress_message || "Refreshing city",
        })

        if (project.status === "COMPLETED") {
          clearInterval(handle)
          // Keep the ref on this handle while the snapshot loads so a later id change still cancels it.
          await loadCompletedProject(project, isCurrent)
          if (isCurrent()) refreshPollRef.current = null
          return
        }

        if (project.status === "FAILED") {
          if (refreshPollRef.current) clearInterval(refreshPollRef.current)
          refreshPollRef.current = null
          setRefreshState({
            status: "failed",
            progress: Math.round(project.progress ?? 0),
            message: project.error || "Refresh failed.",
          })
        }
      } catch (err) {
        if (!isCurrent()) return
        clearInterval(handle)
        refreshPollRef.current = null
        setRefreshState({
          status: "failed",
          progress: 0,
          message: err instanceof Error ? err.message : "Refresh failed.",
        })
      }
    }, 1200)
    refreshPollRef.current = handle
  }

  async function handleReanalyze() {
    if (!id) return
    // If local folder is missing on disk, prompt user to relocate it instead of failing
    if (repoStatus && !repoStatus.exists) {
      openPathDialog()
      return
    }
    setRefreshState({ status: "running", progress: 1, message: "Queued refresh" })
    try {
      const result = await refreshAnalysis(id, { respectGitignore })
      startRefreshPolling(result.projectId)
    } catch (err) {
      setRefreshState({
        status: "failed",
        progress: 0,
        message: err instanceof Error ? err.message : "Analysis error. Try again.",
      })
      void checkStatus(id)
    }
  }

  function openPathDialog() {
    setPathDraft(repoUrl)
    setPathError(null)
    setPathDialogOpen(true)
  }

  async function handlePickFolder() {
    const picked = await pickFolderDialog()
    if (picked) {
      setPathDraft(picked)
      setPathError(null)
    }
  }

  async function handleSavePath(andRefresh: boolean) {
    if (!id) return
    const next = pathDraft.trim()
    if (!next) {
      setPathError("Enter a folder path or repository URL.")
      return
    }
    setPathSaving(true)
    setPathError(null)
    try {
      const updated = await updateProjectPath(id, next)
      setRepoUrl(updated.repo_url)
      setPathDialogOpen(false)
      void queryClient.invalidateQueries({ queryKey: ["projects"] })
      const nextStatus = await checkProjectStatus(id)
      setRepoStatus(nextStatus)
      if (andRefresh) {
        setRefreshState({ status: "running", progress: 1, message: "Queued refresh" })
        const result = await refreshAnalysis(id, { respectGitignore })
        startRefreshPolling(result.projectId)
      }
    } catch (err) {
      setPathError(err instanceof Error ? err.message : String(err))
    } finally {
      setPathSaving(false)
    }
  }

  const [respectGitignore, setRespectGitignore] = useState<boolean>(() => {
    if (typeof window === "undefined") return true
    return window.localStorage.getItem(RESPECT_GITIGNORE_STORAGE_KEY) !== "0"
  })

  const pathDialog = (
    <Dialog open={pathDialogOpen} onOpenChange={setPathDialogOpen}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Repository path</DialogTitle>
          <DialogDescription>
            {repoStatus && !repoStatus.exists
              ? "The original folder was moved or deleted. Pick its new location to keep this city up to date."
              : "Update the local folder path or GitHub URL linked to this city."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3 py-2">
          <div className="flex items-end gap-2">
            <Input
              label="Folder path or URL"
              size="small"
              value={pathDraft}
              onChange={setPathDraft}
              placeholder="/path/to/repository"
              isInvalid={Boolean(pathError)}
              hint={pathError ?? undefined}
              className="min-w-0 flex-1"
            />
            <Button
              variant="secondary"
              size="small"
              leadingIcon={FolderOpenIcon}
              onClick={() => void handlePickFolder()}
              className="shrink-0"
            >
              Browse
            </Button>
          </div>
          <label className="flex cursor-pointer items-center justify-between gap-3 rounded-[10px] border border-(--border-pixel) bg-(--bg-card) px-3 py-2 text-[12px]">
            <span className="min-w-0">
              <span className="block font-medium text-(--cream)">Respect .gitignore</span>
              <span className="block text-[11px] text-(--muted)">
                Turn off to include gitignored files (heavy folders like node_modules stay skipped).
              </span>
            </span>
            <input
              type="checkbox"
              checked={respectGitignore}
              onChange={(e) => setRespectGitignore(e.target.checked)}
              className="size-4 shrink-0 accent-primary"
            />
          </label>
        </div>
        <DialogFooter>
          <Button variant="quiet" size="small" onClick={() => setPathDialogOpen(false)} disabled={pathSaving}>
            Cancel
          </Button>
          <Button variant="secondary" size="small" onClick={() => void handleSavePath(false)} disabled={pathSaving}>
            Save path
          </Button>
          <Button variant="primary" size="small" onClick={() => void handleSavePath(true)} disabled={pathSaving}>
            {pathSaving ? <SpinnerGlyph size="xs" className="text-white" /> : null}
            Save &amp; Refresh
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )

  const [autoRefresh, setAutoRefresh] = useState<boolean>(() => {
    if (typeof window === "undefined") return false
    return window.localStorage.getItem(AUTO_REFRESH_STORAGE_KEY) === "1"
  })
  // Remote URLs (github, ssh) have no local folder to watch; the toggle and
  // the controller stay off for them, matching the backend's local check.
  const isLocalProject = Boolean(
    repoUrl &&
      !repoUrl.startsWith("http://") &&
      !repoUrl.startsWith("https://") &&
      !repoUrl.startsWith("git@")
  )
  const checkStatusRef = useRef<((projectId: string) => Promise<void>) | null>(null)

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(RESPECT_GITIGNORE_STORAGE_KEY, respectGitignore ? "1" : "0")
    }
  }, [respectGitignore])

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(AUTO_REFRESH_STORAGE_KEY, autoRefresh ? "1" : "0")
    }
    if (!id || !isLocalProject || !autoRefresh) return
    const controller = createAutoRefreshController({
      projectId: id,
      setAutoRefresh: setAutoRefreshProject,
      listen: (_event, cb) => listenAutoRefresh(cb),
      refresh: async () => {
        // Incremental live refresh: reload clean open tabs and update Stale pill
        // without rebuilding the whole city on every file change.
        await useEditorStore.getState().reloadCleanOpenTabs()
        await checkStatusRef.current?.(id)
      },
    })
    void controller.enable().catch(() => {
      // Arming failed (e.g. remote-shaped URL the backend rejects): revert
      // the toggle so UI/persistence never claim Auto is on while disarmed.
      // The manual refresh path stays untouched.
      setAutoRefresh(false)
    })
    return () => {
      void controller.dispose()
    }
  }, [autoRefresh, id, isLocalProject])

  useEffect(() => {
    checkStatusRef.current = checkStatus
  })

  if (loading) {
    return <CityLoadingSkeleton projectName={projectName || undefined} />
  }

  if (error) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-background px-4">
        <div className="w-full max-w-sm">
          <div className="border border-(--border-light) bg-(--bg-card) p-6 text-center rounded-[16px]">
            <div className="mx-auto mb-4 flex size-12 items-center justify-center bg-[color-mix(in_srgb,var(--sev-high)_14%,transparent)] rounded-full">
              <AppIcon icon={TriangleAlertIcon} className="size-5 text-(--sev-high)" />
            </div>
            <h2 className="mb-2 text-[13px] font-semibold text-(--cream)">Something went wrong</h2>
            <p className="mb-6 text-[12px] leading-[1.5] text-(--cream-dark)">{error}</p>
            {refreshState.status === "running" && (
              <div className="mb-4 text-left" aria-live="polite">
                <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
                  <span className="min-w-0 truncate text-(--cream-dark)">{refreshState.message || "Refreshing city"}</span>
                  <span className="shrink-0 tabular-nums text-(--cream)">{Math.round(refreshState.progress)}%</span>
                </div>
                <div
                  role="progressbar"
                  aria-label="Re-analysis progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(refreshState.progress)}
                  className="h-1.5 w-full overflow-hidden rounded-full bg-(--bg-raised)"
                >
                  <div
                    className="h-full bg-primary transition-[width] duration-300"
                    style={{ width: `${Math.max(4, Math.min(100, refreshState.progress))}%` }}
                  />
                </div>
              </div>
            )}
            {refreshState.status === "failed" && refreshState.message && (
              <p role="alert" className="mb-4 bg-[color-mix(in_srgb,var(--sev-high)_14%,transparent)] px-3 py-2 text-left text-[12px] leading-[1.4] text-(--sev-high) rounded-full">
                {refreshState.message}
              </p>
            )}
            <div className="flex flex-col gap-2">
              {repoUrl && (
                <Button
                  variant="primary"
                  size="medium"
                  onClick={handleReanalyze}
                  disabled={refreshState.status === "running"}
                  leadingIcon={refreshState.status === "running" ? undefined : RefreshCwIcon}
                  className="w-full"
                >
                  {refreshState.status === "running" && <SpinnerGlyph size="sm" className="text-white" />}
                  {refreshState.status === "running" ? "Re-analyzing…" : "Re-analyze"}
                </Button>
              )}
              {id && (
                <Button
                  variant="secondary"
                  size="medium"
                  leadingIcon={FolderOpenIcon}
                  onClick={openPathDialog}
                  className="w-full"
                >
                  Change repo path…
                </Button>
              )}
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  size="medium"
                  leadingIcon={ChevronLeftIcon}
                  onClick={() => router.back()}
                  className="flex-1"
                >
                  Back
                </Button>
                <Button
                  variant="secondary"
                  size="medium"
                  leadingIcon={RefreshCwIcon}
                  onClick={() => window.location.reload()}
                  className="flex-1"
                >
                  Retry
                </Button>
              </div>
            </div>
          </div>
        </div>
        {pathDialog}
      </div>
    )
  }

  if (!snapshot) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-background px-4">
        <div className="text-center">
          <p className="mb-3 text-[12px] leading-[1.5] text-(--cream-dark)">No visualization data available.</p>
          <Button
            variant="primary"
            size="medium"
            onClick={handleReanalyze}
            disabled={refreshState.status === "running"}
            leadingIcon={refreshState.status === "running" ? undefined : RefreshCwIcon}
            className="mx-auto"
          >
            {refreshState.status === "running" && <SpinnerGlyph size="sm" className="text-white" />}
            {refreshState.status === "running" ? `Re-analyzing… ${Math.round(refreshState.progress)}%` : "Re-analyze"}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="relative">
      <ProjectVisualization
        snapshot={snapshot}
        projectName={projectName}
        projectId={id}
        projectRoot={repoUrl}
        repoUrl={repoUrl}
        onFilesChanged={repoUrl ? handleReanalyze : undefined}
        navbarActions={
          <ProjectRefreshControl
            state={refreshState}
            repoStatus={repoStatus}
            disabled={!repoUrl}
            autoRefresh={autoRefresh}
            autoRefreshDisabled={!isLocalProject || !repoUrl}
            onToggleAutoRefresh={() => setAutoRefresh((v) => !v)}
            onRefresh={handleReanalyze}
            onRelocate={openPathDialog}
          />
        }
      />
      {pathDialog}
    </div>
  )
}

export function ProjectRefreshControl({
  state,
  repoStatus,
  disabled,
  autoRefresh,
  autoRefreshDisabled,
  onToggleAutoRefresh,
  onRefresh,
  onRelocate,
}: {
  state: RefreshState
  repoStatus: ProjectStatusResult | null
  disabled: boolean
  autoRefresh: boolean
  autoRefreshDisabled: boolean
  onToggleAutoRefresh: () => void
  onRefresh: () => void
  onRelocate: () => void
}) {
  const isRunning = state.status === "running"
  const isFailed = state.status === "failed"
  const isMissing = Boolean(repoStatus && !repoStatus.exists)
  const isStale = Boolean(repoStatus && repoStatus.exists && repoStatus.stale)
  const autoActive = autoRefresh && !autoRefreshDisabled

  const refreshTitle = isFailed
    ? state.message || "Refresh failed"
    : isMissing
      ? "Repository folder not found on disk — click to relocate"
      : isStale
        ? `${repoStatus?.reason || "City is out of date"} · Click to refresh`
        : "City is up to date · Click to refresh"

  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <Button
        variant="quiet"
        size="xs"
        disabled={autoRefreshDisabled}
        aria-pressed={autoActive}
        onClick={onToggleAutoRefresh}
        title={
          autoRefreshDisabled
            ? "Auto-refresh is only available for local repositories"
            : autoRefresh
              ? "Auto-refresh city is on · Click to turn off"
              : "Auto-refresh city is off · Click to turn on"
        }
        className={
          autoActive
            ? "h-6 gap-1.5 rounded-full bg-primary/12 px-2 text-[12px] font-medium text-text-primary hover:bg-primary/16"
            : "h-6 gap-1.5 rounded-full px-2 text-[12px] font-medium"
        }
      >
        {autoActive && (
          <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
        )}
        Auto
      </Button>
      {isRunning && (
        <div className="hidden h-6 min-w-[140px] max-w-[200px] items-center gap-2 rounded-full bg-(--bg-card) px-2.5 sm:flex">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[10.5px] font-medium leading-none text-(--cream-dark)">{state.message || "Refreshing city"}</span>
            <span className="mt-0.5 block h-1 overflow-hidden rounded-full bg-(--bg-raised)">
              <span
                className="block h-full rounded-full bg-primary transition-[width] duration-300"
                style={{ width: `${Math.max(4, Math.min(100, state.progress))}%` }}
              />
            </span>
          </span>
          <span className="text-[10.5px] leading-none text-(--cream-dark) tabular-nums">{Math.round(state.progress)}%</span>
        </div>
      )}
      {isFailed && (
        <span className="hidden h-6 max-w-[220px] items-center truncate rounded-full bg-[color-mix(in_srgb,var(--sev-high)_12%,transparent)] px-2.5 text-[11.5px] font-medium leading-none text-(--sev-high) sm:inline-flex">
          {state.message || "Refresh failed"}
        </span>
      )}
      {!isRunning && isMissing && (
        <Button
          variant="quiet"
          size="xs"
          leadingIcon={TriangleAlertIcon}
          onClick={onRelocate}
          title="Repository folder not found on disk — click to update path"
          className="h-6 rounded-full bg-[color-mix(in_srgb,var(--sev-high)_10%,transparent)] px-2 text-[11.5px] font-medium text-(--sev-high) hover:bg-[color-mix(in_srgb,var(--sev-high)_16%,transparent)]"
        >
          Path missing
        </Button>
      )}
      {!isRunning && !isMissing && isStale && (
        <Button
          variant="quiet"
          size="xs"
          onClick={onRefresh}
          disabled={disabled}
          title={refreshTitle}
          className="h-6 gap-1.5 rounded-full bg-[color-mix(in_srgb,var(--sev-med)_12%,transparent)] px-2 text-[11.5px] font-medium text-(--sev-med) hover:bg-[color-mix(in_srgb,var(--sev-med)_20%,transparent)]"
        >
          <span className="size-1.5 rounded-full bg-(--sev-med)" aria-hidden="true" />
          Stale
        </Button>
      )}
      {!isRunning && repoStatus?.isLocal && !isMissing && (
        <Button
          variant="quiet"
          size="xs"
          iconOnly
          leadingIcon={FolderOpenIcon}
          onClick={onRelocate}
          title={`Repository path: ${repoStatus.resolvedPath ?? ""} · Click to change`}
          aria-label="Change repository path"
          className="size-6 rounded-full"
        />
      )}
      {isRunning ? (
        <span
          role="status"
          aria-label="Refreshing analysis"
          title="Refreshing analysis"
          className="flex size-6 shrink-0 items-center justify-center"
        >
          <SpinnerGlyph size="xs" />
        </span>
      ) : (
        <Button
          variant="quiet"
          size="xs"
          iconOnly
          leadingIcon={RefreshCwIcon}
          onClick={onRefresh}
          disabled={disabled}
          title={refreshTitle}
          aria-label={refreshTitle}
          className={isFailed ? "size-6 rounded-full text-(--sev-high) hover:text-(--sev-high)" : "size-6 rounded-full"}
        />
      )}
      <span className="mx-0.5 h-3.5 w-px shrink-0 bg-(--border-pixel)" aria-hidden="true" />
    </div>
  )
}

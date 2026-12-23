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
import { FolderOpenIcon, RefreshCwIcon } from "@/components/ui/icons"
import { FrameNav, WindowBar, WindowDragArea } from "@/components/window-frame"
import { EmptyState } from "@/components/ui/empty-state"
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
import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { ProgressTrack } from "@/components/base/progress/progress"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { Switch } from "@/components/base/switch/switch"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@codecity/ui/components/dialog"

const RESPECT_GITIGNORE_STORAGE_KEY = "codecity:respect-gitignore"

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
          setError("It is not on this computer. It may have been deleted.")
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
          <DialogTitle>Folder of this city</DialogTitle>
          <DialogDescription>
            {repoStatus && !repoStatus.exists
              ? "It was moved or deleted. Choose where it is now to keep the city up to date."
              : "The folder on this computer or the GitHub address the city is built from."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4 py-2">
          <div className="flex items-end gap-2">
            <Input
              label="Folder or address"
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
          <Switch
            isSelected={respectGitignore}
            onChange={setRespectGitignore}
            className="w-full justify-between gap-4 text-[13px] text-text-primary"
          >
            <span className="min-w-0">
              Respect .gitignore
              <span className="block text-[12px] text-(--dim)">Off also reads the files it ignores. Heavy folders like node_modules stay out.</span>
            </span>
          </Switch>
        </div>
        <DialogFooter>
          <Button variant="secondary" size="small" onClick={() => void handleSavePath(false)} disabled={pathSaving}>
            Save
          </Button>
          <Button variant="primary" size="small" onClick={() => void handleSavePath(true)} disabled={pathSaving}>
            {pathSaving ? <SpinnerGlyph size="xs" /> : null}
            Save and refresh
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

  if (error || !snapshot) {
    const running = refreshState.status === "running"
    return (
      <div className="flex h-screen w-screen flex-col bg-(--bg-deep)">
        <WindowBar>
          <FrameNav />
          <WindowDragArea />
        </WindowBar>
        <main className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto pb-11">
          <EmptyState
            title="This city can't be opened"
            description={error ?? "It has no buildings yet."}
            action={
              <div className="flex w-80 max-w-full flex-col items-center gap-4">
                {running && (
                  <div className="w-full text-[13px] text-(--cream-dark)" aria-live="polite">
                    <RefreshProgress state={refreshState} />
                  </div>
                )}
                {refreshState.status === "failed" && refreshState.message && (
                  <p role="alert" className="text-[13px] text-(--sev-high)">{refreshState.message}</p>
                )}
                <div className="flex items-center gap-2">
                  {repoUrl && (
                    <Button variant="primary" size="small" onClick={handleReanalyze} disabled={running}>
                      Build again
                    </Button>
                  )}
                  {repoUrl ? (
                    <>
                      <Button variant="secondary" size="small" onClick={openPathDialog}>
                        Change folder
                      </Button>
                      <Button variant="quiet" size="small" onClick={() => window.location.reload()}>
                        Try again
                      </Button>
                    </>
                  ) : (
                    <Button variant="secondary" size="small" onClick={() => router.push("/dashboard")}>
                      My cities
                    </Button>
                  )}
                </div>
              </div>
            }
          />
        </main>
        {pathDialog}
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
        sidebarActions={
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

/** What the refresh is doing, how far it is, and a bar. */
function RefreshProgress({ state }: { state: RefreshState }) {
  return (
    <>
      <span className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-left">{state.message || "Refreshing city"}</span>
        <span className="tabular-nums">{Math.round(state.progress)}%</span>
      </span>
      <ProgressTrack percentage={Math.max(4, state.progress)} size="sm" className="mt-1.5" />
    </>
  )
}

/** A line above Settings that says something about the city and does what helps. */
const FOOTER_LINE = "order-first col-span-full mb-1 min-w-0 text-[12.5px]"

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
      ? "The folder of this city is gone. Click to choose where it is now"
      : isStale
        ? `${repoStatus?.reason || "City is out of date"}. Click to refresh`
        : "City is up to date. Click to refresh"

  // Laid out by the sidebar footer: buttons beside Settings, and what needs saying on a line above them
  return (
    <>
      {isRunning && (
        <div className={`${FOOTER_LINE} px-3 pb-1.5 pt-1 text-(--cream-dark)`}>
          <RefreshProgress state={state} />
        </div>
      )}
      {isFailed && (
        <p title={state.message} className={`${FOOTER_LINE} truncate px-3 py-1 text-(--sev-high)`}>
          {state.message || "Refresh failed"}
        </p>
      )}
      {!isRunning && isMissing && (
        <FooterAction label="Folder not found" action="Find it" onClick={onRelocate} title={refreshTitle} />
      )}
      {!isRunning && !isMissing && isStale && (
        <FooterAction label="City is out of date" action="Refresh" onClick={onRefresh} disabled={disabled} title={refreshTitle} />
      )}
      <div className="flex items-center gap-0.5">
        <Button
          variant="quiet"
          size="xs"
          disabled={autoRefreshDisabled}
          aria-pressed={autoActive}
          onClick={onToggleAutoRefresh}
          title={
            autoRefreshDisabled
              ? "Only a folder on this computer can be watched"
              : autoRefresh
                ? "Watching the folder for changes. Click to stop"
                : "Watch the folder for changes"
          }
        >
          Auto
        </Button>
        {!isRunning && repoStatus?.isLocal && !isMissing && (
          <Button
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={FolderOpenIcon}
            onClick={onRelocate}
            title={`${repoStatus.resolvedPath ?? "Folder"}. Click to change`}
            aria-label="Change folder"
          />
        )}
        {isRunning ? (
          <span role="status" aria-label="Refreshing city" className="flex size-6 shrink-0 items-center justify-center">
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
          />
        )}
      </div>
    </>
  )
}

function FooterAction({ label, action, ...props }: {
  label: string
  action: string
  title: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      className={`${FOOTER_LINE} flex h-8 cursor-pointer items-center gap-2 rounded-full px-3 text-left text-(--cream-dark) transition-colors duration-150 hover:bg-(--hover) disabled:pointer-events-none disabled:opacity-50`}
      {...props}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="font-medium text-(--cream)">{action}</span>
    </button>
  )
}

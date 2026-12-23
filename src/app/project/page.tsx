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
import { AppIcon } from "@/components/ui/app-icon"
import { FrameNav, SIDEBAR_ROW, WindowBar, WindowDragArea } from "@/components/window-frame"
import { EmptyState } from "@/components/ui/empty-state"
import { CityLoadingSkeleton } from "@/components/ui/loader"
import type { CitySnapshot } from "@/lib/types/city"
import {
  checkProjectStatus,
  listenAutoRefresh,
  newerCommit,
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
import { cx } from "@/utils/cx"

/** How often Auto asks GitHub for new commits. */
const GITHUB_CHECK_MS = 5 * 60_000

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
  const [respectGitignore, setRespectGitignore] = useState(true)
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
    setRepoStatus(null)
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
        setRespectGitignore(projectData.respect_gitignore)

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
          // Cleared by a newer version of the app, so it is built again
          try {
            const { projectId } = await refreshAnalysis(id)
            if (!cancelled) router.replace(`/analyze?id=${encodeURIComponent(projectId)}`)
          } catch (err) {
            if (!cancelled) setError(err instanceof Error ? err.message : "It has to be built again.")
          }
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
    setRespectGitignore(project.respect_gitignore)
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

  /** Builds the city again. Without a choice about .gitignore the city keeps the one it has. */
  async function handleReanalyze(respectGitignore?: boolean) {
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
        const result = await refreshAnalysis(id)
        startRefreshPolling(result.projectId)
      }
    } catch (err) {
      setPathError(err instanceof Error ? err.message : String(err))
    } finally {
      setPathSaving(false)
    }
  }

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
  // Only the backend can tell: `owner/repo` is a GitHub address that looks like a path.
  const isLocalProject = repoStatus?.isLocal
  const reanalyzeRef = useRef<() => Promise<void>>(async () => {})
  // The commit Auto last asked for, so a refresh that fails is not repeated for the same one.
  const requestedCommitRef = useRef<string | null>(null)
  const checkStatusRef = useRef<((projectId: string) => Promise<void>) | null>(null)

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

  // A GitHub project has no folder to watch, so Auto asks GitHub for its newest commit instead.
  useEffect(() => {
    if (!id || isLocalProject !== false || !autoRefresh) return
    let active = true
    const check = async () => {
      const commit = await newerCommit(id).catch(() => null)
      if (!active || !commit || commit === requestedCommitRef.current || refreshPollRef.current) return
      requestedCommitRef.current = commit
      await reanalyzeRef.current()
    }
    void check()
    const timer = window.setInterval(() => void check(), GITHUB_CHECK_MS)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [autoRefresh, id, isLocalProject])

  useEffect(() => {
    checkStatusRef.current = checkStatus
    reanalyzeRef.current = () => handleReanalyze()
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
                    <Button variant="primary" size="small" onClick={() => void handleReanalyze()} disabled={running}>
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
        onFilesChanged={repoUrl ? () => void handleReanalyze() : undefined}
        onChangeFolder={repoStatus?.isLocal ? openPathDialog : undefined}
        respectGitignore={respectGitignore}
        onRespectGitignoreChange={refreshState.status === "running" ? undefined : (respect) => void handleReanalyze(respect)}
        sidebarActions={
          <ProjectRefreshControl
            state={refreshState}
            repoStatus={repoStatus}
            disabled={!repoUrl}
            autoRefresh={autoRefresh}
            autoRefreshDisabled={!repoStatus || !repoUrl}
            onToggleAutoRefresh={() => setAutoRefresh((v) => !v)}
            onRefresh={() => void handleReanalyze()}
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
      <ProgressTrack percentage={Math.max(4, state.progress)} size="sm" className="mt-1" />
    </>
  )
}

/** How the city is, on one row that does what helps, and whether it refreshes by itself. */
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
  const failed = state.status === "failed"
  const missing = repoStatus?.exists === false
  const stale = Boolean(repoStatus?.stale)

  return (
    <div className="flex items-center gap-2">
      {state.status === "running" ? (
        <div role="status" aria-label="Refreshing city" className="h-8 min-w-0 flex-1 px-3 pt-1 text-[12px] text-(--cream-dark)">
          <RefreshProgress state={state} />
        </div>
      ) : (
        <button
          type="button"
          disabled={disabled}
          onClick={missing ? onRelocate : onRefresh}
          title={
            failed
              ? state.message
              : missing
                ? "The folder of this city is gone. Click to choose where it is now"
                : stale
                  ? `${repoStatus?.reason || "The code has changed since"}. Click to refresh`
                  : "Click to refresh"
          }
          className={cx(SIDEBAR_ROW, "min-w-0 flex-1", failed ? "text-(--sev-high)" : (missing || stale) && "text-(--cream)")}
        >
          <AppIcon icon={missing ? FolderOpenIcon : RefreshCwIcon} className="size-4 shrink-0" />
          <span className="truncate">
            {missing
              ? "Folder not found, find it"
              : failed
                ? "Refresh failed, try again"
                : stale || !repoStatus
                  ? "Refresh city"
                  : "Up to date"}
          </span>
        </button>
      )}
      {!autoRefreshDisabled && !missing && (
        <span
          title={repoStatus?.isLocal === false ? "Update the city when GitHub has new commits, checked every five minutes" : "Follow changes in the folder as they happen"}
          className="shrink-0"
        >
          <Switch isSelected={autoRefresh} onChange={onToggleAutoRefresh} className="pr-2 text-[13px] text-(--muted)">
            Auto
          </Switch>
        </span>
      )}
    </div>
  )
}

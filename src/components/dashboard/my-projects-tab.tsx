"use client"

import { useState, useEffect, useMemo, useRef } from "react"
import Link from "next/link"
import {
  PlusIcon,
  CircleAlertIcon,
  TriangleAlertIcon,
  Building2Icon,
  Trash2Icon,
  GithubIcon,
  LayoutGridIcon,
  ListIcon,
  RefreshCwIcon,
  CircleStopIcon,
  SquareIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderPlusIcon,
  PencilIcon,
} from "@/components/ui/icons"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { Counter } from "@/components/base/badges/counter"
import { IconButton } from "@/components/base/buttons/icon-button"
import { CloseButton } from "@/components/base/buttons/close-button"
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/base/context-menu/context-menu"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { ProgressBar } from "@/components/base/progress/progress"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import {
  getCachedCityThumbnail,
  invalidateCityThumbnail,
  loadCityThumbnail,
} from "@/lib/city-thumbnail"
import { useCityGroups, type CityGroup } from "@/lib/city-groups"
import { LIGHT_THEME, usePalette } from "@/lib/theme"
import { deleteProject as deleteProjectTauri, refreshAnalysis, getProject, cancelProject } from "@/lib/tauri"
import { AppIcon } from "@/components/ui/app-icon"
import { ProjectIcon } from "@/components/project-icon"
import { fetchProjects, type Project } from "@/lib/projects"
import { EmptyState } from "@/components/ui/empty-state"
import { CityGroupDialog } from "./city-group-dialog"

function getProjectLabel(project: Project) {
  const source = project.repoUrl || project.name

  if (source.includes("github.com/")) {
    const repoPath = source.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "")
    const [owner, repo] = repoPath.split("/")
    return {
      owner: owner || "github",
      repo: repo || project.name,
      isExternal: true,
    }
  }

  if (source.includes("/") || source.includes("\\")) {
    const normalized = source.replace(/\\/g, "/").replace(/\/$/, "")
    const parts = normalized.split("/").filter(Boolean)
    return {
      owner: parts.slice(-2, -1)[0] ?? "local",
      repo: parts.at(-1) ?? project.name,
      isExternal: false,
    }
  }

  return {
    owner: "local",
    repo: project.name || source || "Untitled",
    isExternal: false,
  }
}

interface ProgressData {
  stage: string
  progress: number
  message: string
}

function useProjectProgress(projectId: string, enabled: boolean) {
  const [progress, setProgress] = useState<ProgressData | null>(null)
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    if (!enabled) {
      setProgress(null)
      if (intervalRef.current) clearInterval(intervalRef.current)
      return
    }

    async function fetchProgress() {
      try {
        const project = await getProject(projectId)
        if (project) {
          if (project.status === "COMPLETED") {
            setProgress({ stage: "complete", progress: 100, message: "Done" })
          } else if (project.status === "FAILED") {
            setProgress({ stage: "error", progress: 0, message: project.error ?? "Failed" })
          } else {
            setProgress({
              stage: project.progress_stage ?? "processing",
              progress: Math.max(0, Math.min(100, project.progress ?? 0)),
              message: project.progress_message ?? "Analyzing...",
            })
          }
        }
      } catch {
        // ignore
      }
    }

    fetchProgress()
    intervalRef.current = setInterval(fetchProgress, 5000)
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current)
    }
  }, [projectId, enabled])

  return progress
}

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return n.toString()
}

function timeAgo(dateStr: string): string {
  const t = new Date(dateStr).getTime()
  if (!Number.isFinite(t)) return ""
  const diff = Date.now() - t
  if (diff < 0) return "just now"
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return "just now"
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 30) return `${days}d ago`
  return new Date(t).toLocaleDateString()
}

/** A small square button on a card: over the preview in the grid, at the row's end in the list. */
const cardAction =
  "flex size-7 shrink-0 items-center justify-center rounded-[8px] border border-(--border-pixel) bg-(--bg) text-(--muted) transition-[color,background-color,transform] duration-150 hover:bg-(--bg-raised) hover:text-(--cream) active:translate-y-px disabled:pointer-events-none disabled:opacity-60"

function DeleteButton({
  projectId,
  onDelete,
}: {
  projectId: string
  onDelete: (id: string) => void
}) {
  const [confirmOpen, setConfirmOpen] = useState(false)
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  function openConfirm(e: React.MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    setConfirmOpen(true)
    timeoutRef.current = setTimeout(() => setConfirmOpen(false), 4000)
  }

  function cancel(e: React.MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    setConfirmOpen(false)
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
  }

  function confirm(e: React.MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
    setConfirmOpen(false)
    onDelete(projectId)
  }

  // Cleanup timeout on unmount
  useEffect(() => () => { if (timeoutRef.current) clearTimeout(timeoutRef.current) }, [])

  if (confirmOpen) {
    return (
      <div
        className="flex h-7 items-center gap-0.5 overflow-hidden rounded-[8px] border border-(--sev-high) bg-(--bg-card) pl-2"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="pr-1 text-[11px] font-medium leading-none text-(--cream)">Remove?</span>
        <BuiButton type="button" variant="quiet" size="xs" onClick={confirm} aria-label="Confirm remove" className="size-6 p-0 rounded-[6px] text-(--sev-high) hover:bg-[color-mix(in_srgb,var(--sev-high)_15%,transparent)]">
          <AppIcon icon={CheckIcon} className="size-3.5" />
        </BuiButton>
        <CloseButton size="sm" onClick={cancel} aria-label="Cancel remove" className="bg-transparent text-(--muted) hover:text-(--cream)" />
      </div>
    )
  }

  return (
    <IconButton icon={Trash2Icon} size="small" onClick={openConfirm} aria-label="Remove city" title="Remove city" className={`${cardAction} hover:text-(--sev-high)`} />
  )
}

function useCityThumbnail(
  projectId: string,
  version: string,
  theme: "light" | "dark",
  enabled: boolean,
) {
  const [src, setSrc] = useState<string | null>(() =>
    enabled ? getCachedCityThumbnail(projectId, version, theme) : null,
  )
  const [loading, setLoading] = useState<boolean>(false)

  useEffect(() => {
    if (!enabled) return
    const cached = getCachedCityThumbnail(projectId, version, theme)
    if (cached) {
      setSrc(cached)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    void loadCityThumbnail(projectId, version, theme).then((url) => {
      if (cancelled) return
      setSrc(url)
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [projectId, version, theme, enabled])

  return { src, loading }
}

function useNearViewport(enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)

  useEffect(() => {
    if (!enabled || near) return
    const el = ref.current
    if (!el || typeof IntersectionObserver === "undefined") {
      setNear(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true)
          observer.disconnect()
        }
      },
      { rootMargin: "200px 0px" }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [enabled, near])

  return { ref, near }
}

function ProjectCard({
  project,
  isQueued,
  onDelete,
  onCancel,
  onRetry,
  retrying,
  queryClient,
  view,
  allGroups,
  projectGroups,
  onToggleGroup,
  onCreateGroupForProject,
}: {
  project: Project
  isQueued: boolean
  onDelete: (id: string) => void
  onCancel: (id: string) => void
  onRetry: (project: Project) => void
  retrying: boolean
  queryClient: ReturnType<typeof useQueryClient>
  view: "grid" | "list"
  allGroups: CityGroup[]
  projectGroups: CityGroup[]
  onToggleGroup: (groupId: string, projectId: string) => void
  onCreateGroupForProject: (projectId: string) => void
}) {
  const palette = usePalette()
  const thumbTheme = palette === LIGHT_THEME ? "light" : "dark"
  const thumbVersion = `${project.fileCount ?? 0}-${project.lineCount ?? 0}-${project.createdAt ?? ""}`
  // Skip IPC streaming only for truly extreme (>25k-file) snapshots; normal & large repos use cached 2D isometric thumbnails (0 WebGL!).
  const isMegaCity = (project.fileCount ?? 0) > 25_000
  const wantsPreview = project.status === "COMPLETED" && view === "grid" && !isMegaCity
  const { ref: cardRef, near } = useNearViewport(wantsPreview)
  const { src: thumbnailSrc, loading: snapshotLoading } = useCityThumbnail(
    project.id,
    thumbVersion,
    thumbTheme,
    wantsPreview && near,
  )
  const isProcessing = project.status === "PROCESSING" || project.status === "PENDING"
  const isCompleted = project.status === "COMPLETED"
  const isFailed = project.status === "FAILED"
  // CANCELLED or any status the UI doesn't know yet — shown as a neutral "stopped" card.
  const isStopped = !isProcessing && !isCompleted && !isFailed
  const canRetry = isFailed || isStopped
  const isActive = isProcessing && !isQueued

  const { owner, repo, isExternal } = getProjectLabel(project)

  const retryButton = canRetry && (
    <BuiButton
      type="button"
      variant="secondary"
      size="xs"
      onClick={(e) => { e.preventDefault(); onRetry(project) }}
      disabled={retrying}
      className={`${cardAction} w-auto gap-1.5 px-2 text-[12px] font-medium text-(--cream-dark)`}
    >
      {retrying ? <SpinnerGlyph size="xs" /> : <AppIcon icon={RefreshCwIcon} className="size-3.5" />}
      {retrying ? "Queueing" : "Retry"}
    </BuiButton>
  )
  const stopButton = isProcessing && (
    <IconButton icon={SquareIcon} size="small" onClick={(e) => { e.preventDefault(); onCancel(project.id) }} title="Stop analysis" aria-label="Stop analysis" className={cardAction} />
  )
  const githubLink = isExternal && project.repoUrl && (
    <a href={project.repoUrl} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} title="Open on GitHub" aria-label="Open repository on GitHub" className={cardAction}>
      <AppIcon icon={GithubIcon} className="size-3.5" />
    </a>
  )
  const groupButton = (
    <IconButton
      icon={FolderPlusIcon}
      size="small"
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onCreateGroupForProject(project.id)
      }}
      title="Add to a new city group"
      aria-label={`Add ${repo} to a city group`}
      className={cardAction}
    />
  )
  const href = `/project?id=${encodeURIComponent(project.id)}`
  const statusWord = isActive ? "Building" : isQueued ? "Queued" : isFailed ? "Failed" : isStopped ? "Stopped" : null

  const progress = useProjectProgress(project.id, isActive)

  useEffect(() => {
    if (progress?.stage === "complete" || progress?.stage === "error") {
      queryClient.invalidateQueries({ queryKey: ["projects"] })
    }
  }, [progress?.stage, queryClient])

  const currentProgress = isActive && progress ? Math.round(progress.progress) : 0
  const currentMessage = isActive && progress
    ? progress.message
    : isQueued
      ? "Queued, waiting for the active job to finish"
      : null

  const contextMenu = (
    <ContextMenu
      aria-label={`${repo} actions`}
      onAction={(key) => {
        const k = String(key)
        if (k === "new-group") {
          onCreateGroupForProject(project.id)
        } else if (k.startsWith("toggle-group:")) {
          onToggleGroup(k.slice("toggle-group:".length), project.id)
        } else if (k === "delete") {
          onDelete(project.id)
        }
      }}
    >
      {allGroups.map((g) => {
        const inGroup = g.projectIds.includes(project.id)
        return (
          <ContextMenuItem key={g.id} id={`toggle-group:${g.id}`}>
            <span className="flex items-center gap-2">
              <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: g.color }} />
              <span className="truncate">{inGroup ? `Remove from ${g.name}` : `Add to ${g.name}`}</span>
            </span>
          </ContextMenuItem>
        )
      })}
      <ContextMenuItem id="new-group">New city group…</ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem id="delete" variant="danger">Remove city</ContextMenuItem>
    </ContextMenu>
  )

  if (view === "list") {
    return (
      <ContextMenuTrigger>
        <div className={`group/row relative grid min-h-12 grid-cols-[minmax(0,1.6fr)_88px_72px_72px_88px_auto] items-center gap-3 border-b border-(--border-pixel) px-3.5 py-2 transition-colors last:border-b-0 hover:bg-(--bg-card) ${isQueued ? "opacity-70" : ""}`}>
          {isCompleted && <Link href={href} aria-label={`Open ${repo}`} className="absolute inset-0 rounded-[inherit]" />}
          <div className="flex min-w-0 items-center gap-2 text-[13.5px]">
            <ProjectIcon name={repo} repoUrl={project.repoUrl} className="size-5 shrink-0" />
            <div className="min-w-0 truncate">
              <span className="text-(--muted)">{owner}/</span>
              <span className="font-medium text-(--cream)">{repo}</span>
            </div>
            {projectGroups.length > 0 && (
              <div className="flex shrink-0 items-center gap-1">
                {projectGroups.slice(0, 3).map((g) => (
                  <span
                    key={g.id}
                    title={g.name}
                    className="size-2 rounded-full"
                    style={{ backgroundColor: g.color }}
                  />
                ))}
              </div>
            )}
          </div>
          <span className={`text-[12px] ${isFailed ? "text-(--sev-high)" : isActive ? "text-primary" : "text-(--muted)"}`}>
            {isActive ? `${currentProgress}%` : statusWord ?? "Ready"}
          </span>
          <span className="text-[12px] tabular-nums text-(--cream-dark)">{isCompleted ? formatNumber(project.fileCount ?? 0) : ""}</span>
          <span className="text-[12px] tabular-nums text-(--cream-dark)">{isCompleted ? formatNumber(project.lineCount ?? 0) : ""}</span>
          <span className="text-[12px] text-(--muted)">{timeAgo(project.createdAt)}</span>
          <div className="relative z-10 flex min-w-[76px] justify-end gap-1.5">
            {retryButton}
            {stopButton}
            {groupButton}
            {githubLink}
            <DeleteButton projectId={project.id} onDelete={onDelete} />
          </div>
        </div>
        {contextMenu}
      </ContextMenuTrigger>
    )
  }

  // Grid card: the picture of the city, its name, one line of facts. A finished
  // city opens when the card is clicked; the other actions show on hover.
  return (
    <ContextMenuTrigger>
      <div ref={cardRef} className={`group/card relative flex flex-col gap-2.5 ${isQueued ? "opacity-70" : ""}`}>
      {isCompleted && <Link href={href} aria-label={`Open ${repo}`} className="absolute inset-0 z-10 rounded-[16px]" />}

      <div
        className={`relative aspect-[16/10] w-full overflow-hidden rounded-[16px] border bg-(--bg-deep) transition-colors duration-150 ${
          isFailed
            ? "border-[color-mix(in_srgb,var(--sev-high)_40%,transparent)]"
            : isActive
              ? "border-[color-mix(in_srgb,var(--lime)_45%,transparent)]"
              : "border-(--border-pixel) group-hover/card:border-(--border-light)"
        }`}
      >
        {isCompleted && thumbnailSrc && (
          <img
            src={thumbnailSrc}
            alt={`${repo} city preview`}
            draggable={false}
            className="pointer-events-none absolute inset-0 h-full w-full object-cover"
          />
        )}
        {isCompleted && !thumbnailSrc && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-4 text-center text-[12px] text-(--muted)">
            {isMegaCity ? (
              <>
                <ProjectIcon name={repo} repoUrl={project.repoUrl} className="size-8 rounded-[8px]" />
                <span className="font-medium text-(--cream-dark)">{formatNumber(project.fileCount ?? 0)} files</span>
                <span className="text-[11px] text-(--muted)">Large city · preview skipped</span>
              </>
            ) : snapshotLoading ? (
              <SpinnerGlyph size="sm" />
            ) : (
              "No preview"
            )}
          </div>
        )}

        {isActive && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-8">
            <span className="text-[30px] font-semibold leading-none tabular-nums text-(--cream)">{currentProgress}%</span>
            <ProgressBar
              aria-label="Analysis progress"
              value={currentProgress}
              isIndeterminate={currentProgress <= 0}
              size="sm"
              className="w-full max-w-[180px]"
            />
          </div>
        )}
        {isQueued && <div className="absolute inset-0 flex items-center justify-center text-[12px] text-(--muted)">Waiting for the city being built</div>}
        {isFailed && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
            <AppIcon icon={CircleAlertIcon} className="size-5 text-(--sev-high)" />
            <p className="line-clamp-3 text-[12px] leading-snug text-(--cream-dark)">{project.error || "The analysis failed."}</p>
          </div>
        )}
        {isStopped && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-[12px] text-(--muted)">
            <AppIcon icon={CircleStopIcon} className="size-5" />
            Analysis stopped
          </div>
        )}

        {/* Actions: always there for a city that needs one, on hover for a finished city */}
        <div className={`absolute right-2 top-2 z-20 flex items-center gap-1.5 transition-opacity duration-150 ${isCompleted ? "opacity-0 focus-within:opacity-100 group-hover/card:opacity-100" : ""}`}>
          {retryButton}
          {stopButton}
          {groupButton}
          {githubLink}
          <DeleteButton projectId={project.id} onDelete={onDelete} />
        </div>
      </div>

      <div className="flex min-w-0 items-start gap-2.5 px-1">
        <ProjectIcon name={repo} repoUrl={project.repoUrl} className="mt-0.5 size-6 shrink-0 rounded-[6px]" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <h3 className="min-w-0 flex-1 truncate text-[14px] leading-tight tracking-[-0.01em]">
              <span className="text-(--muted)">{owner}/</span>
              <span className="font-medium text-(--cream)">{repo}</span>
            </h3>
            {projectGroups.length > 0 && (
              <div className="flex shrink-0 items-center gap-1">
                {projectGroups.slice(0, 3).map((g) => (
                  <span
                    key={g.id}
                    title={g.name}
                    className="size-2 rounded-full"
                    style={{ backgroundColor: g.color }}
                  />
                ))}
              </div>
            )}
          </div>
          {/* One line of facts, spaced apart rather than punctuated */}
        <p className="mt-1 flex items-center gap-2.5 truncate text-[12px] tabular-nums text-(--muted)">
          {isCompleted && (
            <>
              <span>{formatNumber(project.fileCount ?? 0)} files</span>
              <span>{formatNumber(project.lineCount ?? 0)} lines</span>
            </>
          )}
          {isActive && (
            <>
              <span className="truncate">{currentMessage ?? "Building"}</span>
              {(project.filesDiscovered ?? 0) > 0 && <span className="shrink-0">{formatNumber(project.filesParsed ?? 0)} of {formatNumber(project.filesDiscovered ?? 0)} files</span>}
            </>
          )}
          {!isCompleted && !isActive && statusWord && <span className={isFailed ? "text-(--sev-high)" : undefined}>{statusWord}</span>}
          <span className="shrink-0">{timeAgo(project.createdAt)}</span>
        </p>
        </div>
      </div>
      </div>
      {contextMenu}
    </ContextMenuTrigger>
  )
}

export function MyProjectsTab({ onCreateCity }: { onCreateCity?: () => void }) {
  const queryClient = useQueryClient()
  const [view, setView] = useState<"grid" | "list">("grid")
  const [selectedGroupId, setSelectedGroupId] = useState<string>("all")
  const [groupDialogOpen, setGroupDialogOpen] = useState(false)
  const [editingGroup, setEditingGroup] = useState<CityGroup | null>(null)
  const [initialGroupProjects, setInitialGroupProjects] = useState<string[] | undefined>()

  const groups = useCityGroups((s) => s.groups)
  const hydrateGroups = useCityGroups((s) => s.hydrate)
  const createGroup = useCityGroups((s) => s.createGroup)
  const updateGroup = useCityGroups((s) => s.updateGroup)
  const deleteGroup = useCityGroups((s) => s.deleteGroup)
  const toggleProjectInGroup = useCityGroups((s) => s.toggleProjectInGroup)
  const toggleCollapsed = useCityGroups((s) => s.toggleCollapsed)
  const pruneDeletedProject = useCityGroups((s) => s.pruneDeletedProject)

  useEffect(() => {
    hydrateGroups()
  }, [hydrateGroups])

  const { data: projects = [], isLoading, isError, refetch } = useQuery<Project[]>({
    queryKey: ["projects"],
    queryFn: fetchProjects,
    refetchInterval: (query) => {
      const data = query.state.data as Project[] | undefined
      const hasActive = data?.some((p) => p.status === "PROCESSING" || p.status === "PENDING")
      return hasActive ? 5000 : false
    },
  })

  const processingProjects = projects.filter((p) => p.status === "PROCESSING" || p.status === "PENDING")
  const activeProjectId = processingProjects[0]?.id ?? null

  const [actionError, setActionError] = useState<string | null>(null)
  const [retryingIds, setRetryingIds] = useState<Set<string>>(() => new Set())

  const projectGroupsMap = useMemo(() => {
    const map = new Map<string, CityGroup[]>()
    for (const g of groups) {
      for (const pid of g.projectIds) {
        const list = map.get(pid)
        if (list) list.push(g)
        else map.set(pid, [g])
      }
    }
    return map
  }, [groups])

  function errorText(err: unknown, fallback: string) {
    return err instanceof Error && err.message ? err.message : fallback
  }

  async function handleDelete(id: string) {
    setActionError(null)
    try {
      await deleteProjectTauri(id)
      queryClient.setQueryData<Project[]>(["projects"], (old) =>
        old ? old.filter((p) => p.id !== id) : []
      )
      queryClient.removeQueries({ queryKey: ["project-snapshot", id] })
      invalidateCityThumbnail(id)
      pruneDeletedProject(id)
    } catch (err) {
      setActionError(`Could not remove city: ${errorText(err, "unknown error")}`)
    }
  }

  async function handleCancel(id: string) {
    setActionError(null)
    try {
      await cancelProject(id)
      // The backend keeps the project as CANCELLED — refetch so the card shows "stopped".
      await queryClient.invalidateQueries({ queryKey: ["projects"] })
    } catch (err) {
      setActionError(`Could not stop analysis: ${errorText(err, "unknown error")}`)
    }
  }

  async function handleRetry(project: Project) {
    setActionError(null)
    setRetryingIds((prev) => new Set(prev).add(project.id))
    try {
      await refreshAnalysis(project.id)
      queryClient.removeQueries({ queryKey: ["project-snapshot", project.id] })
      invalidateCityThumbnail(project.id)
      await queryClient.invalidateQueries({ queryKey: ["projects"] })
    } catch (err) {
      setActionError(`Could not retry ${project.name}: ${errorText(err, "unknown error")}`)
    } finally {
      setRetryingIds((prev) => {
        const next = new Set(prev)
        next.delete(project.id)
        return next
      })
    }
  }

  if (isLoading) {
    return (
      <div className="grid grid-cols-[repeat(auto-fill,minmax(270px,1fr))] gap-x-5 gap-y-7">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex flex-col gap-2.5">
            <div className="aspect-[16/10] animate-pulse rounded-[16px] bg-(--bg-card)" />
            <div className="h-3.5 w-36 animate-pulse rounded-full bg-(--bg-card)" />
            <div className="h-3 w-24 animate-pulse rounded-full bg-(--bg-card)" />
          </div>
        ))}
      </div>
    )
  }

  // A failed load must not look like an empty library
  if (isError && projects.length === 0) {
    return (
      <EmptyState
        tone="danger"
        icon={<AppIcon icon={TriangleAlertIcon} />}
        title="Couldn't load your cities"
        description="The project list didn't load. Your cities are still saved; try again."
        action={
          <BuiButton variant="secondary" size="small" onClick={() => refetch()}>
            <AppIcon icon={RefreshCwIcon} className="size-3.5" />
            Try again
          </BuiButton>
        }
      />
    )
  }

  if (projects.length === 0) {
    return (
      <EmptyState
        icon={<AppIcon icon={Building2Icon} />}
        title="No cities yet"
        description="Analyze a GitHub repo to generate an interactive 3D city from its codebase."
        action={
          <BuiButton
            variant="primary"
            size="small"
            onClick={() => onCreateCity?.()}
          >
            <AppIcon icon={PlusIcon} className="size-3.5" />
            New city
          </BuiButton>
        }
      />
    )
  }

  const settledProjects = projects.filter((p) => p.status !== "PROCESSING" && p.status !== "PENDING")
  const completedProjects = projects.filter((p) => p.status === "COMPLETED")
  const totalLines = completedProjects.reduce((sum, p) => sum + (p.lineCount ?? 0), 0)
  // Cities being built come first, then the rest, in one grid
  const ordered = [...processingProjects, ...settledProjects]

  const openNewGroupDialog = (seedProjectId?: string) => {
    setEditingGroup(null)
    setInitialGroupProjects(seedProjectId ? [seedProjectId] : [])
    setGroupDialogOpen(true)
  }

  const openEditGroupDialog = (group: CityGroup) => {
    setEditingGroup(group)
    setInitialGroupProjects(undefined)
    setGroupDialogOpen(true)
  }

  function renderProject(project: Project) {
    return (
      <ProjectCard
        key={project.id}
        project={project}
        isQueued={
          (project.status === "PROCESSING" || project.status === "PENDING") &&
          project.id !== activeProjectId
        }
        onDelete={handleDelete}
        onCancel={handleCancel}
        onRetry={handleRetry}
        retrying={retryingIds.has(project.id)}
        queryClient={queryClient}
        view={view}
        allGroups={groups}
        projectGroups={projectGroupsMap.get(project.id) ?? []}
        onToggleGroup={toggleProjectInGroup}
        onCreateGroupForProject={openNewGroupDialog}
      />
    )
  }

  function renderCollection(list: Project[]) {
    if (view === "grid") {
      return (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(270px,1fr))] gap-x-5 gap-y-7">
          {list.map(renderProject)}
        </div>
      )
    }
    return (
      <div className="overflow-x-auto rounded-[14px] border border-(--border-pixel) scroll-thin">
        <div className="min-w-[640px]">
          <div className="grid grid-cols-[minmax(0,1.6fr)_88px_72px_72px_88px_auto] gap-3 border-b border-(--border-pixel) px-3.5 py-2.5 text-[11.5px] font-medium leading-none text-(--muted)">
            <span>City</span>
            <span>Status</span>
            <span>Files</span>
            <span>Lines</span>
            <span>Added</span>
            <span className="min-w-[76px]" />
          </div>
          {list.map(renderProject)}
        </div>
      </div>
    )
  }

  const groupedIds = new Set(groups.flatMap((g) => g.projectIds))
  const ungroupedProjects = ordered.filter((p) => !groupedIds.has(p.id))
  const activeGroup = selectedGroupId !== "all" && selectedGroupId !== "ungrouped"
    ? groups.find((g) => g.id === selectedGroupId) ?? null
    : null

  return (
    <div className="space-y-5">
      {/* How many, how much code, then the view switch and the way to add one */}
      <div className="flex flex-wrap items-center gap-2.5">
        <p className="flex min-w-0 flex-1 items-center gap-3 truncate text-[13px] text-(--muted)">
          <span>{projects.length === 1 ? "1 city" : `${projects.length} cities`}</span>
          {totalLines > 0 && <span>{formatNumber(totalLines)} lines of code</span>}
          {groups.length > 0 && <span>{groups.length} {groups.length === 1 ? "group" : "groups"}</span>}
          {processingProjects.length > 0 && <span className="text-primary">{processingProjects.length} building</span>}
        </p>
        <SegmentedControl
          aria-label="Layout"
          variant="solid"
          selectedKeys={new Set([view])}
          onSelectionChange={(keys) => {
            const first = [...keys][0]
            if (first === "grid" || first === "list") setView(first)
          }}
        >
          <SegmentedControlItem id="grid" className="h-7 px-2.5" aria-label="Grid view">
            <AppIcon icon={LayoutGridIcon} className="size-3.5" active={view === "grid"} />
          </SegmentedControlItem>
          <SegmentedControlItem id="list" className="h-7 px-2.5" aria-label="List view">
            <AppIcon icon={ListIcon} className="size-3.5" active={view === "list"} />
          </SegmentedControlItem>
        </SegmentedControl>
        <BuiButton variant="secondary" size="small" onClick={() => openNewGroupDialog()}>
          <AppIcon icon={FolderPlusIcon} className="size-3.5" />
          New group
        </BuiButton>
        <BuiButton variant="primary" size="small" onClick={() => onCreateCity?.()}>
          <AppIcon icon={PlusIcon} className="size-3.5" />
          New city
        </BuiButton>
      </div>

      {/* Group filter bar */}
      {groups.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSelectedGroupId("all")}
            className={`inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium transition-colors ${
              selectedGroupId === "all"
                ? "border-(--border-light) bg-(--bg-raised) text-(--cream)"
                : "border-(--border-pixel) bg-(--bg) text-(--muted) hover:border-(--border-light) hover:text-(--cream)"
            }`}
          >
            All cities
            <Counter color="neutral">{ordered.length}</Counter>
          </button>

          {groups.map((g) => {
            const count = ordered.filter((p) => g.projectIds.includes(p.id)).length
            const active = selectedGroupId === g.id
            return (
              <button
                key={g.id}
                type="button"
                onClick={() => setSelectedGroupId(active ? "all" : g.id)}
                className={`inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium transition-colors ${
                  active
                    ? "border-(--border-light) bg-(--bg-raised) text-(--cream)"
                    : "border-(--border-pixel) bg-(--bg) text-(--muted) hover:border-(--border-light) hover:text-(--cream)"
                }`}
              >
                <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: g.color }} />
                <span>{g.name}</span>
                <Counter color="neutral">{count}</Counter>
              </button>
            )
          })}

          {ungroupedProjects.length > 0 && (
            <button
              type="button"
              onClick={() => setSelectedGroupId(selectedGroupId === "ungrouped" ? "all" : "ungrouped")}
              className={`inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium transition-colors ${
                selectedGroupId === "ungrouped"
                  ? "border-(--border-light) bg-(--bg-raised) text-(--cream)"
                  : "border-(--border-pixel) bg-(--bg) text-(--muted) hover:border-(--border-light) hover:text-(--cream)"
              }`}
            >
              Ungrouped
              <Counter color="neutral">{ungroupedProjects.length}</Counter>
            </button>
          )}
        </div>
      )}

      {actionError && (
        <div role="alert" className="flex items-start gap-2 rounded-[12px] bg-[color-mix(in_srgb,var(--sev-high)_8%,transparent)] px-3 py-2.5 text-[12.5px] leading-[1.4] text-(--sev-high)">
          <AppIcon icon={CircleAlertIcon} className="mt-px size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{actionError}</span>
          <CloseButton size="xs" onClick={() => setActionError(null)} aria-label="Dismiss error" title="Dismiss" className="bg-transparent text-(--sev-high) hover:bg-[color-mix(in_srgb,var(--sev-high)_14%,transparent)]" />
        </div>
      )}

      {/* Clustered view when groups exist and "All" is selected, or filtered view */}
      {activeGroup ? (
        <section className="space-y-4">
          <div className="flex items-center justify-between gap-2 border-b border-(--border-pixel) pb-2.5">
            <div className="flex items-center gap-2">
              <span className="size-2.5 rounded-full" style={{ backgroundColor: activeGroup.color }} />
              <h2 className="text-[14px] font-semibold text-(--cream)">{activeGroup.name}</h2>
              <Counter color="neutral">
                {ordered.filter((p) => activeGroup.projectIds.includes(p.id)).length}
              </Counter>
            </div>
            <div className="flex items-center gap-1">
              <BuiButton variant="quiet" size="xs" onClick={() => openEditGroupDialog(activeGroup)}>
                <AppIcon icon={PencilIcon} className="size-3" />
                Edit group
              </BuiButton>
              <BuiButton
                variant="quiet"
                size="xs"
                onClick={() => {
                  deleteGroup(activeGroup.id)
                  setSelectedGroupId("all")
                }}
                className="text-(--muted) hover:text-(--sev-high)"
              >
                <AppIcon icon={Trash2Icon} className="size-3" />
                Delete
              </BuiButton>
            </div>
          </div>
          {ordered.filter((p) => activeGroup.projectIds.includes(p.id)).length === 0 ? (
            <EmptyState
              icon={<AppIcon icon={FolderPlusIcon} />}
              title={`No cities in "${activeGroup.name}" yet`}
              description="Edit this group or right-click any city card to cluster it here."
              action={
                <BuiButton variant="secondary" size="small" onClick={() => openEditGroupDialog(activeGroup)}>
                  Add cities
                </BuiButton>
              }
            />
          ) : (
            renderCollection(ordered.filter((p) => activeGroup.projectIds.includes(p.id)))
          )}
        </section>
      ) : selectedGroupId === "ungrouped" ? (
        renderCollection(ungroupedProjects)
      ) : groups.length > 0 ? (
        <div className="space-y-7">
          {groups.map((g) => {
            const groupProjects = ordered.filter((p) => g.projectIds.includes(p.id))
            const isCollapsed = Boolean(g.collapsed)
            return (
              <section key={g.id} className="space-y-3.5">
                <div className="group/gh flex items-center justify-between gap-2 border-b border-(--border-pixel)/80 pb-2">
                  <button
                    type="button"
                    onClick={() => toggleCollapsed(g.id)}
                    className="flex cursor-pointer items-center gap-2 text-left"
                  >
                    <AppIcon
                      icon={isCollapsed ? ChevronRightIcon : ChevronDownIcon}
                      className="size-3.5 text-(--muted)"
                    />
                    <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: g.color }} />
                    <h2 className="text-[13.5px] font-semibold text-(--cream)">{g.name}</h2>
                    <Counter color="neutral">{groupProjects.length}</Counter>
                  </button>
                  <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/gh:opacity-100 focus-within:opacity-100">
                    <IconButton
                      icon={PencilIcon}
                      size="small"
                      onClick={() => openEditGroupDialog(g)}
                      title={`Edit ${g.name}`}
                      aria-label={`Edit ${g.name}`}
                      className="size-6.5 border-transparent bg-transparent text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)"
                    />
                    <IconButton
                      icon={Trash2Icon}
                      size="small"
                      onClick={() => deleteGroup(g.id)}
                      title={`Delete ${g.name}`}
                      aria-label={`Delete ${g.name}`}
                      className="size-6.5 border-transparent bg-transparent text-(--muted) hover:bg-(--bg-raised) hover:text-(--sev-high)"
                    />
                  </div>
                </div>
                {!isCollapsed &&
                  (groupProjects.length === 0 ? (
                    <p className="text-[12px] text-(--muted)">
                      No cities in this group yet — right-click any city or click{" "}
                      <button
                        type="button"
                        onClick={() => openEditGroupDialog(g)}
                        className="cursor-pointer font-medium text-(--cream) underline underline-offset-2"
                      >
                        Edit
                      </button>{" "}
                      to add some.
                    </p>
                  ) : (
                    renderCollection(groupProjects)
                  ))}
              </section>
            )
          })}

          {ungroupedProjects.length > 0 && (
            <section className="space-y-3.5">
              <div className="flex items-center gap-2 border-b border-(--border-pixel)/80 pb-2">
                <h2 className="text-[13px] font-medium text-(--muted)">Other cities</h2>
                <Counter color="neutral">{ungroupedProjects.length}</Counter>
              </div>
              {renderCollection(ungroupedProjects)}
            </section>
          )}
        </div>
      ) : (
        renderCollection(ordered)
      )}

      <CityGroupDialog
        open={groupDialogOpen}
        onOpenChange={setGroupDialogOpen}
        projects={ordered}
        editingGroup={editingGroup}
        initialProjectIds={initialGroupProjects}
        onSave={({ id, name, color, projectIds }) => {
          if (id) updateGroup(id, { name, color, projectIds })
          else createGroup(name, color, projectIds)
        }}
      />
    </div>
  )
}

"use client"

import Link from "next/link"
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/base/buttons/button"
import { IconButton, IconLinkButton } from "@/components/base/buttons/icon-button"
import { ContextMenu, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/base/context-menu/context-menu"
import { ProgressBar } from "@/components/base/progress/progress"
import { ProjectIcon } from "@/components/project-icon"
import { RisingCity } from "@/components/ui/rising-city"
import { FolderPlusIcon, GithubIcon, Trash2Icon } from "@/components/ui/icons"
import type { CityGroup } from "@/lib/city-groups"
import { getCityPicture, loadCityThumbnail, type CityPicture } from "@/lib/city-thumbnail"
import type { Project } from "@/lib/projects"
import { useResolvedTheme } from "@/lib/settings"
import { getProject } from "@/lib/tauri"
import { timeAgo } from "@/lib/time-ago"
import { cx } from "@/utils/cx"

export const LIST_COLUMNS = "grid grid-cols-[minmax(0,1fr)_72px_72px_96px_184px] items-center gap-4"

/** 1240 as "1.2k", 346_000 as "346k". */
export function shortNumber(n: number): string {
  if (n < 1000) return n.toString()
  const [value, unit] = n < 999_500 ? [n / 1000, "k"] : [n / 1_000_000, "M"]
  return `${value < 99.95 ? +value.toFixed(1) : Math.round(value)}${unit}`
}

/** The owner and name of a repository, or a folder and the one it is in. */
export function cityLabel({ repoUrl, name }: Pick<Project, "repoUrl" | "name">) {
  const source = repoUrl || name
  const onGitHub = source.includes("github.com/")
  const parts = (onGitHub ? source.split("github.com/")[1].replace(/\.git$/, "") : source.replace(/\\/g, "/")).split("/").filter(Boolean)
  const [owner, repo] = onGitHub ? parts : parts.slice(-2)
  return repo ? { owner, repo, onGitHub } : { owner: null, repo: name || source || "Untitled", onGitHub }
}

const isUnderway = ({ status }: Project) => status === "PROCESSING" || status === "PENDING"

/** How far the analysis is, asked every few seconds while it runs. */
function useProgress(project: Project, running: boolean) {
  const queryClient = useQueryClient()
  const [progress, setProgress] = useState({ percent: project.progress ?? 0, message: project.progressMessage })
  useEffect(() => {
    if (!running) return
    const ask = async () => {
      const now = await getProject(project.id).catch(() => null)
      if (!now) return
      setProgress({ percent: now.progress ?? 0, message: now.progress_message ?? undefined })
      if (now.status === "COMPLETED" || now.status === "FAILED") void queryClient.invalidateQueries({ queryKey: ["projects"] })
    }
    void ask()
    const timer = setInterval(ask, 5000)
    return () => clearInterval(timer)
  }, [project.id, running, queryClient])
  return { ...progress, percent: Math.round(Math.max(0, Math.min(100, progress.percent))) }
}

/** The picture of a finished city once its card comes near the screen. Null when there is none. */
function useCityPicture(project: Project, wanted: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const theme = useResolvedTheme()
  const version = `${project.fileCount ?? 0}-${project.lineCount ?? 0}-${project.createdAt}`
  const [near, setNear] = useState(false)
  const [picture, setPicture] = useState<CityPicture | null>()

  useEffect(() => {
    const card = ref.current
    if (!card || !wanted || near) return
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && setNear(true), { rootMargin: "200px 0px" })
    observer.observe(card)
    return () => observer.disconnect()
  }, [wanted, near])

  useEffect(() => {
    if (!wanted || !near) return
    const atHand = getCityPicture(project.id, version, theme)
    if (atHand) return setPicture(atHand)
    let current = true
    void loadCityThumbnail(project.id, version, theme).then((src) => current && setPicture(src ? { src, theme } : null))
    return () => {
      current = false
    }
  }, [project.id, version, theme, wanted, near])

  return { ref, picture }
}

/** Removes a city after a second click within four seconds. */
function RemoveButton({ name, onRemove }: { name: string; onRemove: () => void }) {
  const [asking, setAsking] = useState(false)
  useEffect(() => {
    if (!asking) return
    const timer = setTimeout(() => setAsking(false), 4000)
    return () => clearTimeout(timer)
  }, [asking])
  if (!asking) return <CardTool icon={Trash2Icon} label={`Remove ${name}`} onClick={() => setAsking(true)} />
  return (
    <>
      <Button variant="danger" size="xs" onClick={onRemove} className="h-7 bg-(--bg-card)">
        Remove
      </Button>
      <Button variant="secondary" size="xs" onClick={() => setAsking(false)} className="h-7 bg-(--bg-card)">
        Keep
      </Button>
    </>
  )
}

/** Solid, so a picture never shows through. */
const cardTool = "size-7 bg-(--bg-card) text-(--muted) hover:text-(--cream)"

function CardTool({ icon, label, onClick }: { icon: typeof Trash2Icon; label: string; onClick: () => void }) {
  return <IconButton icon={icon} size="small" title={label} aria-label={label} onClick={onClick} className={cardTool} />
}

export interface CityCardProps {
  project: Project
  /** It waits for the city that is being built. */
  queued: boolean
  view: "grid" | "list"
  /** The large card at the start of the page. */
  lead?: boolean
  groups: CityGroup[]
  retrying: boolean
  /** Its number on the page: the cards arrive one after another. */
  index: number
  onRemove: (id: string) => void
  onStop: (id: string) => void
  onRetry: (project: Project) => void
  onToggleGroup: (groupId: string, projectId: string) => void
  onNewGroup: (projectId: string) => void
}

/** One city on the home page, as a picture or as a row. A finished one opens with a click. */
export function CityCard({ project, queued, view, lead = false, groups, retrying, index, onRemove, onStop, onRetry, onToggleGroup, onNewGroup }: CityCardProps) {
  const { owner, repo, onGitHub } = cityLabel(project)
  const done = project.status === "COMPLETED"
  const failed = project.status === "FAILED"
  const building = isUnderway(project) && !queued
  const { percent, message } = useProgress(project, building)
  const { ref, picture } = useCityPicture(project, done && view === "grid")
  const age = timeAgo((Date.now() - Date.parse(project.createdAt)) / 1000)

  const link = done && (
    <Link href={`/project?id=${encodeURIComponent(project.id)}`} aria-label={`Open ${repo}`} className="absolute inset-0 rounded-[inherit]" />
  )
  const name = (
    <span className="min-w-0 truncate">
      {owner && <span className="opacity-60">{owner}/</span>}
      <span className="font-medium">{repo}</span>
    </span>
  )
  const dots = groups
    .filter(({ projectIds }) => projectIds.includes(project.id))
    .slice(0, 3)
    .map((group) => <span key={group.id} title={group.name} className="size-2 shrink-0 rounded-full" style={{ backgroundColor: group.color }} />)
  const action = isUnderway(project) ? (
    <Button variant="secondary" size="xs" onClick={() => onStop(project.id)} className="h-7">
      Stop
    </Button>
  ) : (
    !done && (
      <Button variant="secondary" size="xs" onClick={() => onRetry(project)} disabled={retrying} className="h-7">
        {retrying ? "Queueing" : "Retry"}
      </Button>
    )
  )
  const tools = (
    <>
      <CardTool icon={FolderPlusIcon} label={`Add ${repo} to a new group`} onClick={() => onNewGroup(project.id)} />
      {onGitHub && (
        <IconLinkButton icon={GithubIcon} size="small" href={project.repoUrl} target="_blank" rel="noopener noreferrer" title="Open on GitHub" aria-label={`Open ${repo} on GitHub`} className={cardTool} />
      )}
      <RemoveButton name={repo} onRemove={() => onRemove(project.id)} />
    </>
  )
  const menu = (
    <ContextMenu
      aria-label={`${repo} actions`}
      onAction={(key) => {
        const id = String(key)
        if (id === "new") onNewGroup(project.id)
        else if (id === "remove") onRemove(project.id)
        else onToggleGroup(id, project.id)
      }}
    >
      {groups.map((group) => (
        <ContextMenuItem key={group.id} id={group.id}>
          <span className="flex items-center gap-2">
            <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: group.color }} />
            <span className="truncate">{group.projectIds.includes(project.id) ? `Remove from ${group.name}` : `Add to ${group.name}`}</span>
          </span>
        </ContextMenuItem>
      ))}
      <ContextMenuItem id="new">New group…</ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem id="remove" variant="danger">
        Remove city
      </ContextMenuItem>
    </ContextMenu>
  )

  if (view === "list") {
    const state = building ? `Building, ${percent}%` : queued ? "Queued" : failed ? "Failed" : "Stopped"
    return (
      <ContextMenuTrigger>
        <div style={{ "--i": Math.min(index, 14) } as CSSProperties} className={cx("cc-arrive group/city relative h-11 rounded-[10px] px-3 text-[13px] text-(--cream) transition-colors hover:bg-(--hover)", LIST_COLUMNS, queued && "opacity-60")}>
          {link}
          <div className="flex min-w-0 items-center gap-2.5">
            <ProjectIcon name={repo} repoUrl={project.repoUrl} className="size-5 shrink-0" />
            {name}
            {dots}
          </div>
          {done ? (
            <>
              <span className="text-right tabular-nums text-(--muted)">{shortNumber(project.fileCount ?? 0)}</span>
              <span className="text-right tabular-nums text-(--muted)">{shortNumber(project.lineCount ?? 0)}</span>
            </>
          ) : (
            <span className={cx("col-span-2 truncate text-right tabular-nums", failed ? "text-(--sev-high)" : "text-(--muted)")} title={project.error ?? undefined}>
              {state}
            </span>
          )}
          <span className="text-right text-(--dim)">{age}</span>
          <div className="relative flex justify-end gap-1.5">
            <span className="flex items-center gap-1.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/city:opacity-100">{tools}</span>
            {action}
          </div>
        </div>
        {menu}
      </ContextMenuTrigger>
    )
  }

  let facts: ReactNode
  if (done) {
    facts = (
      <>
        <span>{shortNumber(project.fileCount ?? 0)} {project.fileCount === 1 ? "file" : "files"}</span>
        <span>{shortNumber(project.lineCount ?? 0)} {project.lineCount === 1 ? "line" : "lines"}</span>
        <span>{age}</span>
      </>
    )
  } else if (building) {
    facts = <span className="truncate">{message || "Building"}</span>
  } else {
    facts = <span className={cx("line-clamp-2", failed && "text-(--sev-high)")}>{failed ? project.error || "The analysis failed" : queued ? "Waits for the city being built" : "Stopped"}</span>
  }

  return (
    <ContextMenuTrigger>
      <div
        ref={ref}
        style={{ "--i": Math.min(index, 14) } as CSSProperties}
        className={cx(
          "cc-arrive group/city relative isolate aspect-[16/10] min-h-full w-full overflow-hidden rounded-[18px] bg-(--bg-card)",
          lead && "@[576px]:col-span-2 @[872px]:row-span-2",
          queued && "opacity-60",
        )}
      >
        {picture && <img src={picture.src} alt={`City of ${repo}`} draggable={false} className="animate-fade-in pointer-events-none absolute inset-0 size-full object-cover transition-[filter] duration-200 group-hover/city:brightness-110" />}
        {done && picture === undefined && <span className="absolute inset-0 animate-pulse bg-(--bg-raised)" />}
        {!done && <RisingCity progress={building ? percent || undefined : 0} className={cx("pointer-events-none absolute left-1/2 -translate-x-1/2", lead ? "top-[8%] w-[62%]" : "top-3 h-[56%]")} />}
        {link}
        <div
          className={cx(
            "pointer-events-none absolute inset-x-0 bottom-0 flex flex-col gap-3",
            lead ? "p-5" : "p-4",
            picture ? "bg-linear-to-t to-transparent pt-16" : "text-(--cream)",
            picture && (picture.theme === "dark" ? "from-black/80 via-black/45 text-white" : "from-white/90 via-white/60 text-neutral-950"),
          )}
        >
          <div className="flex items-end gap-3">
            <ProjectIcon name={repo} repoUrl={project.repoUrl} className={cx("shrink-0", lead ? "size-9" : "size-8")} />
            <div className="min-w-0 flex-1">
              <h3 className={cx("flex items-center gap-2 leading-tight tracking-[-0.01em]", lead ? "text-[18px]" : "text-[14px]")}>
                {name}
                {dots}
              </h3>
              <p className="mt-1 flex min-w-0 gap-3 text-[12px] leading-snug tabular-nums opacity-75">{facts}</p>
            </div>
            {building && <span className={cx("font-medium leading-none tabular-nums", lead ? "text-[28px]" : "text-[20px]")}>{percent}%</span>}
          </div>
          {building && <ProgressBar aria-label={`Building ${repo}`} value={percent} isIndeterminate={percent === 0} size="sm" />}
        </div>
        <div className="absolute top-3 right-3 flex items-center gap-1.5">
          <span className="flex items-center gap-1.5 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/city:opacity-100">{tools}</span>
          {action}
        </div>
      </div>
      {menu}
    </ContextMenuTrigger>
  )
}

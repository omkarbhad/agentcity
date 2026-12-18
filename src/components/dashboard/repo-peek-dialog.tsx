"use client"

import { useEffect, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@codecity/ui/components/dialog"
import { Button } from "@/components/base/buttons/button"
import { Chip } from "@/components/base/badges/chip"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { AppIcon } from "@/components/ui/app-icon"
import {
  ArrowLeftIcon,
  Building2Icon,
  ChevronRightIcon,
  ClockIcon,
  ExternalLinkIcon,
  GitForkIcon,
  GlobeIcon,
  IssueIcon,
  ScaleIcon,
  StarIcon,
} from "@/components/ui/icons"
import { FileIcon, LanguageIcon } from "@/components/city/file-icons"
import { MarkdownPreview } from "@/components/city/markdown-preview"
import { peekRepo, peekRepoContents, toOwnerRepo } from "@/lib/tauri"

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 })

function timeAgo(iso: string | null): string | null {
  if (!iso) return null
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)
  if (!Number.isFinite(days)) return null
  if (days < 1) return "today"
  if (days < 30) return `${days}d ago`
  if (days < 365) return `${Math.floor(days / 30)}mo ago`
  return `${Math.floor(days / 365)}y ago`
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/ \(-?\d+\)$/, "")

/**
 * Quick look at a GitHub repo (details, README, files) without building a city.
 * `repo` is anything that names one: a link, `owner/repo`, an SSH remote.
 */
export function RepoPeekDialog({
  repo,
  onOpenChange,
  onBuild,
}: {
  repo: string | null
  onOpenChange: (open: boolean) => void
  /** Build a city from it; the dialog closes when this resolves. */
  onBuild?: (repoUrl: string) => Promise<void> | void
}) {
  const name = repo ? toOwnerRepo(repo) : ""
  const [tab, setTab] = useState<"readme" | "files">("readme")
  const [path, setPath] = useState("")
  const [building, setBuilding] = useState(false)

  useEffect(() => {
    setTab("readme")
    setPath("")
    setBuilding(false)
  }, [name])

  const peek = useQuery({
    queryKey: ["repo-peek", name],
    enabled: Boolean(name),
    staleTime: 1000 * 60 * 10,
    retry: false,
    queryFn: () => peekRepo(name),
  })
  const contents = useQuery({
    queryKey: ["repo-peek-contents", name, path],
    enabled: Boolean(name) && tab === "files",
    staleTime: 1000 * 60 * 10,
    retry: false,
    queryFn: () => peekRepoContents(name, path),
  })

  const info = peek.data
  const totalBytes = info?.languages.reduce((sum, l) => sum + l.bytes, 0) ?? 0
  const crumbs = path ? path.split("/") : []
  const openPath = (next: string) => {
    setTab("files")
    setPath(next.replace(/^\/+|\/+$/g, ""))
  }

  async function build() {
    if (!info || !onBuild) return
    setBuilding(true)
    try {
      await onBuild(info.htmlUrl)
      onOpenChange(false)
    } finally {
      setBuilding(false)
    }
  }

  return (
    <Dialog open={Boolean(repo)} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(86vh,820px)] flex-col gap-0 overflow-hidden rounded-[16px] border border-border-button-default bg-background-primary-default p-0 shadow-(--shadow-lg) sm:max-w-[920px]">
        {/* Header */}
        <div className="shrink-0 border-b border-separator-border px-5 pt-4 pb-3.5">
          <div className="flex items-center gap-2.5 pr-8">
            {info?.ownerAvatar ? (
              <img src={info.ownerAvatar} alt="" className="size-7 shrink-0 rounded-md border border-border-button-default" />
            ) : (
              <span className="size-7 shrink-0 rounded-md bg-background-secondary-default" />
            )}
            <DialogTitle className="flex min-w-0 items-center gap-2 text-[15px] font-semibold text-text-primary">
              <span className="truncate">
                <span className="font-normal text-text-tertiary">{name.split("/")[0]} / </span>
                {name.split("/")[1]}
              </span>
              {info?.archived && (
                <Chip variant="caption" color="neutral" className="py-0 text-[10px]">
                  Archived
                </Chip>
              )}
            </DialogTitle>
          </div>

          <DialogDescription
            className="mt-2 line-clamp-2 text-[13px] leading-[1.45] text-text-secondary"
            title={info?.description ?? undefined}
          >
            {peek.isLoading ? "Loading…" : (info?.description ?? (peek.isError ? errorText(peek.error) : "No description"))}
          </DialogDescription>

          {info && (
            <div className="mt-2.5 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[12px] text-text-tertiary">
              <Stat icon={StarIcon} label={compact.format(info.stars)} title="Stars" />
              <Stat icon={GitForkIcon} label={compact.format(info.forks)} title="Forks" />
              <Stat icon={IssueIcon} label={compact.format(info.openIssues)} title="Open issues" />
              {info.license && <Stat icon={ScaleIcon} label={info.license} title="License" />}
              {timeAgo(info.pushedAt) && <Stat icon={ClockIcon} label={timeAgo(info.pushedAt)!} title="Last push" />}
              {info.homepage && (
                <a
                  href={info.homepage}
                  target="_blank"
                  rel="noreferrer"
                  className="flex min-w-0 items-center gap-1 hover:text-text-primary"
                >
                  <AppIcon icon={GlobeIcon} className="size-3.5" />
                  <span className="max-w-[200px] truncate">{info.homepage.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</span>
                </a>
              )}
              {totalBytes > 0 && <span className="h-3 w-px bg-separator-border" aria-hidden />}
              {info.languages.filter((l) => l.bytes / totalBytes >= 0.02).slice(0, 3).map((l) => (
                <span key={l.name} className="flex items-center gap-1" title={`${((l.bytes / totalBytes) * 100).toFixed(1)}%`}>
                  <LanguageIcon language={l.name} className="!size-3" />
                  <span className="text-text-secondary">{l.name}</span>
                  <span className="tabular-nums">{Math.max(1, Math.round((l.bytes / totalBytes) * 100))}%</span>
                </span>
              ))}
            </div>
          )}

          {info && info.topics.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-1">
              {info.topics.slice(0, 6).map((t) => (
                <Chip key={t} variant="caption" color="neutral" className="py-0 text-[10.5px]">
                  {t}
                </Chip>
              ))}
              {info.topics.length > 6 && (
                <span className="px-1 py-px text-[11px] text-text-tertiary">+{info.topics.length - 6}</span>
              )}
            </div>
          )}
        </div>

        {/* Toolbar */}
        <div className="flex shrink-0 items-center gap-2 border-b border-separator-border px-5 py-2">
          <SegmentedControl
            aria-label="Show"
            variant="solid"
            selectedKeys={new Set([tab])}
            onSelectionChange={(keys) => {
              const first = [...keys][0]
              if (first === "readme" || first === "files") setTab(first)
            }}
          >
            <SegmentedControlItem id="readme" className="h-6 px-2.5 text-[12px]">
              README
            </SegmentedControlItem>
            <SegmentedControlItem id="files" className="h-6 px-2.5 text-[12px]">
              Files
            </SegmentedControlItem>
          </SegmentedControl>
          <div className="ml-auto flex items-center gap-1.5">
            {info && (
              <Button
                variant="quiet"
                size="xs"
                leadingIcon={ExternalLinkIcon}
                onClick={() => window.open(info.htmlUrl, "_blank", "noreferrer")}
              >
                Open on GitHub
              </Button>
            )}
            {onBuild && (
              <Button
                variant="primary"
                size="xs"
                leadingIcon={building ? undefined : Building2Icon}
                disabled={!info || building}
                aria-busy={building}
                onClick={() => void build()}
              >
                {building && <SpinnerGlyph size="xs" />}
                Build city
              </Button>
            )}
          </div>
        </div>

        {/* Body */}
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
          {tab === "readme" ? (
            peek.isLoading ? (
              <Loading />
            ) : info?.readme ? (
              <MarkdownPreview
                source={info.readme}
                repoUrl={info.htmlUrl}
                filePath={info.readmePath ?? "README.md"}
                onOpenRelativeFile={openPath}
              />
            ) : (
              <Empty text={peek.isError ? errorText(peek.error) : "This repository has no README."} />
            )
          ) : (
            <div className="flex min-h-full flex-col">
              <nav className="sticky top-0 z-10 flex items-center gap-1 border-b border-separator-border bg-background-primary-default px-4 py-1.5 text-[12px]">
                {path && (
                  <Button
                    variant="quiet"
                    size="xs"
                    iconOnly
                    leadingIcon={ArrowLeftIcon}
                    aria-label="Up one folder"
                    onClick={() => setPath(crumbs.slice(0, -1).join("/"))}
                    className="mr-1"
                  />
                )}
                <Button variant="quiet" size="xs" onClick={() => setPath("")} className="font-normal">
                  {name.split("/")[1]}
                </Button>
                {crumbs.map((part, i) => (
                  <span key={i} className="flex items-center gap-1">
                    <AppIcon icon={ChevronRightIcon} className="size-3 text-text-tertiary" />
                    <Button
                      variant="quiet"
                      size="xs"
                      onClick={() => setPath(crumbs.slice(0, i + 1).join("/"))}
                      aria-current={i === crumbs.length - 1 ? "page" : undefined}
                      className={i === crumbs.length - 1 ? "" : "font-normal"}
                    >
                      {part}
                    </Button>
                  </span>
                ))}
              </nav>
              <FilesBody
                loading={contents.isLoading}
                error={contents.isError ? errorText(contents.error) : null}
                data={contents.data}
                path={path}
                repoUrl={info?.htmlUrl}
                onOpen={openPath}
              />
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function Stat({ icon, label, title }: { icon: typeof StarIcon; label: string; title: string }) {
  return (
    <span className="flex items-center gap-1 tabular-nums" title={title}>
      <AppIcon icon={icon} className="size-3.5" />
      {label}
    </span>
  )
}

function Loading() {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-[12.5px] text-text-tertiary">
      <SpinnerGlyph size="xs" /> Loading…
    </div>
  )
}

function Empty({ text }: { text: string }) {
  return <p className="px-6 py-16 text-center text-[12.5px] text-text-tertiary">{text}</p>
}

function FilesBody({
  loading,
  error,
  data,
  path,
  repoUrl,
  onOpen,
}: {
  loading: boolean
  error: string | null
  data: Awaited<ReturnType<typeof peekRepoContents>> | undefined
  path: string
  repoUrl?: string
  onOpen: (path: string) => void
}) {
  if (loading) return <Loading />
  if (error) return <Empty text={error} />
  if (!data) return null
  if (data.entries) {
    if (data.entries.length === 0) return <Empty text="This folder is empty." />
    return (
      <ul className="px-2 py-1.5">
        {data.entries.map((e) => (
          <li key={e.path}>
            <button
              type="button"
              onClick={() => onOpen(e.path)}
              className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] hover:bg-background-primary-hover"
            >
              <FileIcon name={e.name} folder={e.kind === "dir"} className="!size-4" />
              <span className={e.kind === "dir" ? "truncate font-medium text-text-primary" : "truncate text-text-secondary"}>
                {e.name}
              </span>
              {e.kind === "file" && (
                <span className="ml-auto shrink-0 text-[11.5px] tabular-nums text-text-tertiary">{formatSize(e.size)}</span>
              )}
            </button>
          </li>
        ))}
      </ul>
    )
  }
  const fileUrl = repoUrl ? `${repoUrl}/blob/HEAD/${path}` : undefined
  if (data.text === null) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-[12.5px] text-text-tertiary">
        <p>This file is binary or too large to show here ({formatSize(data.size)}).</p>
        {fileUrl && (
          <Button variant="secondary" size="small" leadingIcon={ExternalLinkIcon} onClick={() => window.open(fileUrl, "_blank", "noreferrer")}>
            Open on GitHub
          </Button>
        )}
      </div>
    )
  }
  if (/\.(md|mdx|markdown)$/i.test(path)) {
    return <MarkdownPreview source={data.text} repoUrl={repoUrl} filePath={path} onOpenRelativeFile={onOpen} />
  }
  const lines = data.text.split("\n")
  return (
    <pre className="overflow-x-auto px-4 py-3 font-mono text-[12.5px] leading-[1.55] text-text-primary">
      {lines.map((line, i) => (
        <div key={i} className="flex">
          <span className="w-10 shrink-0 select-none pr-3 text-right tabular-nums text-text-tertiary">{i + 1}</span>
          <span className="whitespace-pre">{line || " "}</span>
        </div>
      ))}
    </pre>
  )
}

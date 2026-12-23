"use client"

import { useEffect, useState, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { Button } from "@/components/base/buttons/button"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { AppIcon } from "@/components/ui/app-icon"
import { ArrowLeftIcon, ChevronRightIcon } from "@/components/ui/icons"
import { FileIcon, LanguageIcon } from "@/components/city/file-icons"
import { MarkdownPreview } from "@/components/city/markdown-preview"
import { ProjectIcon } from "@/components/project-icon"
import { formatBytes } from "@/lib/format-bytes"
import { peekRepo, peekRepoContents } from "@/lib/tauri"
import { timeAgo } from "@/lib/time-ago"

export const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 })

/** What went wrong, without the code the backend adds in brackets. */
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/ \(-?\d+\)$/, "")

/** The details of a GitHub repository, `name` as owner/repo. */
export const useRepoPeek = (name: string) =>
  useQuery({
    queryKey: ["repo-peek", name],
    enabled: Boolean(name),
    staleTime: 1000 * 60 * 10,
    retry: false,
    queryFn: () => peekRepo(name),
  })

/** Icon, name, one line about it and a row of facts: the top of what is shown before a city is built. */
export function PreviewHead({ icon, name, about, children }: { icon: ReactNode; name: ReactNode; about?: string | null; children?: ReactNode }) {
  return (
    <div className="flex shrink-0 gap-4 px-6 pt-5 pb-4">
      {icon}
      <div className="min-w-0 flex-1">
        <p className="truncate text-[17px] font-medium text-text-primary">{name}</p>
        {about && <p className="mt-0.5 line-clamp-2 text-[14px] text-text-secondary" title={about}>{about}</p>}
        {children && <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] tabular-nums text-text-tertiary">{children}</p>}
      </div>
    </div>
  )
}

/** A GitHub repository before it is a city: what it is, its README and its files. */
export function RepoPreview({ name }: { name: string }) {
  const [owner, repo] = name.split("/")
  const [tab, setTab] = useState<"readme" | "files">("readme")
  const [path, setPath] = useState("")
  useEffect(() => {
    setTab("readme")
    setPath("")
  }, [name])

  const { data: info, isLoading, isError, error } = useRepoPeek(name)
  const contents = useQuery({
    queryKey: ["repo-peek-contents", name, path],
    enabled: tab === "files",
    staleTime: 1000 * 60 * 10,
    retry: false,
    queryFn: () => peekRepoContents(name, path),
  })

  const totalBytes = info?.languages.reduce((sum, l) => sum + l.bytes, 0) ?? 0
  const crumbs = path ? path.split("/") : []
  const openPath = (next: string) => {
    setTab("files")
    setPath(next.replace(/^\/+|\/+$/g, ""))
  }

  return (
    <>
      <PreviewHead
        icon={<ProjectIcon name={repo ?? name} imageUrl={info?.ownerAvatar ?? undefined} className="mt-1 size-10" />}
        name={
          <>
            <span className="font-normal text-text-tertiary">{owner}/</span>
            {repo}
          </>
        }
        about={info?.description}
      >
        {info && (
          <>
            {info.archived && <span className="text-(--sev-med)">Archived</span>}
            <span>{compact.format(info.stars)} stars</span>
            <span>{compact.format(info.forks)} forks</span>
            {info.license && <span>{info.license}</span>}
            {info.pushedAt && <span>Pushed {timeAgo((Date.now() - Date.parse(info.pushedAt)) / 1000)}</span>}
            {info.languages.filter((l) => l.bytes / totalBytes >= 0.02).slice(0, 2).map((l) => (
              <span key={l.name} className="flex items-center gap-1.5">
                <LanguageIcon language={l.name} className="!size-3" />
                {l.name} {Math.max(1, Math.round((l.bytes / totalBytes) * 100))}%
              </span>
            ))}
          </>
        )}
      </PreviewHead>

      <div className="flex shrink-0 items-center gap-1 px-6 pb-3">
        <SegmentedControl
          aria-label="Show"
          selectedKeys={new Set([tab])}
          onSelectionChange={(keys) => {
            const first = [...keys][0]
            if (first === "readme" || first === "files") setTab(first)
          }}
        >
          <SegmentedControlItem id="readme" className="h-7 px-3 text-[13px]">README</SegmentedControlItem>
          <SegmentedControlItem id="files" className="h-7 px-3 text-[13px]">Files</SegmentedControlItem>
        </SegmentedControl>
        {info?.homepage && (
          <Button variant="quiet" size="small" onClick={() => window.open(info.homepage!, "_blank", "noreferrer")} className="ml-auto">
            Website
          </Button>
        )}
        {info && (
          <Button variant="quiet" size="small" onClick={() => window.open(info.htmlUrl, "_blank", "noreferrer")} className={info.homepage ? "" : "ml-auto"}>
            Open on GitHub
          </Button>
        )}
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        {tab === "readme" ? (
          isLoading ? (
            <Loading />
          ) : info?.readme ? (
            <MarkdownPreview source={info.readme} repoUrl={info.htmlUrl} filePath={info.readmePath ?? "README.md"} onOpenRelativeFile={openPath} />
          ) : (
            <Empty text={isError ? errorText(error) : "This repository has no README."} />
          )
        ) : (
          <>
            {path && (
              <nav className="sticky top-0 z-10 flex items-center gap-1 bg-(--bg-card) px-5 py-1.5">
                <Button
                  variant="quiet"
                  size="xs"
                  iconOnly
                  leadingIcon={ArrowLeftIcon}
                  aria-label="Up one folder"
                  onClick={() => setPath(crumbs.slice(0, -1).join("/"))}
                  className="mr-1"
                />
                <Button variant="quiet" size="xs" onClick={() => setPath("")} className="font-normal">
                  {repo}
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
            )}
            <FilesBody
              loading={contents.isLoading}
              error={contents.isError ? errorText(contents.error) : null}
              data={contents.data}
              path={path}
              repoUrl={info?.htmlUrl}
              onOpen={openPath}
            />
          </>
        )}
      </div>
    </>
  )
}

function Loading() {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-text-tertiary">
      <SpinnerGlyph size="xs" /> Loading…
    </div>
  )
}

function Empty({ text }: { text: string }) {
  return <p className="px-6 py-16 text-center text-[13px] text-text-tertiary">{text}</p>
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
      <ul className="px-3.5 pb-3">
        {data.entries.map((e) => (
          <li key={e.path}>
            <button
              type="button"
              onClick={() => onOpen(e.path)}
              className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 text-left text-[13px] hover:bg-(--hover)"
            >
              <FileIcon name={e.name} folder={e.kind === "dir"} className="!size-4" />
              <span className={e.kind === "dir" ? "truncate font-medium text-text-primary" : "truncate text-text-secondary"}>
                {e.name}
              </span>
              {e.kind === "file" && (
                <span className="ml-auto shrink-0 text-[12px] tabular-nums text-text-tertiary">{formatBytes(e.size)}</span>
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
      <div className="flex flex-col items-center gap-3 py-16 text-[13px] text-text-tertiary">
        <p>This file is binary or too large to show here ({formatBytes(data.size)}).</p>
        {fileUrl && (
          <Button variant="secondary" size="small" onClick={() => window.open(fileUrl, "_blank", "noreferrer")}>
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
    <pre className="overflow-x-auto px-4 py-3 font-mono text-[13px] leading-[1.55] text-text-primary">
      {lines.map((line, i) => (
        <div key={i} className="flex">
          <span className="w-10 shrink-0 select-none pr-3 text-right tabular-nums text-text-tertiary">{i + 1}</span>
          <span className="whitespace-pre">{line || " "}</span>
        </div>
      ))}
    </pre>
  )
}

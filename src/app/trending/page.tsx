"use client"

import { hasLanguageIcon, LanguageIcon } from "@/components/city/file-icons"
import { RepoPeekDialog } from "@/components/dashboard/repo-peek-dialog"

import { Suspense, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { SidebarInset } from "@codecity/ui/components/sidebar"
import { AppSidebar } from "@/components/dashboard/app-sidebar"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { Button } from "@/components/base/buttons/button"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { AppIcon } from "@/components/ui/app-icon"
import {
  ArrowUpRightIcon,
  Building2Icon,
  EyeIcon,
  GitForkIcon,
  RefreshCwIcon,
  StarIcon,
  UsersIcon,
} from "@/components/ui/icons"
import {
  enqueueAnalysis,
  isTauri,
  listTrending,
  listTrendingDevelopers,
  type TrendingDeveloper,
  type TrendingRepo,
  type TrendingSince,
} from "@/lib/tauri"

type Kind = "repositories" | "developers"

const SINCE_LABEL: Record<TrendingSince, string> = {
  daily: "today",
  weekly: "this week",
  monthly: "this month",
}

const numberFormat = new Intl.NumberFormat("en-US")

export default function TrendingPage() {
  return (
    <Suspense fallback={null}>
      <TrendingContent />
    </Suspense>
  )
}

function TrendingContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const kind: Kind = searchParams.get("kind") === "developers" ? "developers" : "repositories"
  const sinceParam = searchParams.get("since")
  const since: TrendingSince = sinceParam === "weekly" || sinceParam === "monthly" ? sinceParam : "daily"

  // Keep the view in the URL so the sidebar's "See all" and back/forward land on the same list.
  function setView(next: { kind?: Kind; since?: TrendingSince }) {
    const params = new URLSearchParams()
    const k = next.kind ?? kind
    const s = next.since ?? since
    if (k !== "repositories") params.set("kind", k)
    if (s !== "daily") params.set("since", s)
    const query = params.toString()
    router.replace(query ? `/trending?${query}` : "/trending")
  }

  return (
    <>
      <AppSidebar />
      <SidebarInset>
        <header data-tauri-drag-region className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-5 pt-5">
          <h1 className="text-[20px] font-medium tracking-[-0.015em] text-text-primary">Trending on GitHub</h1>
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              aria-label="Show"
              variant="solid"
              selectedKeys={new Set([kind])}
              onSelectionChange={(keys) => {
                const first = [...keys][0]
                if (first === "repositories" || first === "developers") setView({ kind: first })
              }}
            >
              <SegmentedControlItem id="repositories" className="h-6 px-2.5 text-[12px]">Repositories</SegmentedControlItem>
              <SegmentedControlItem id="developers" className="h-6 px-2.5 text-[12px]">Developers</SegmentedControlItem>
            </SegmentedControl>
            <SegmentedControl
              aria-label="Period"
              variant="solid"
              selectedKeys={new Set([since])}
              onSelectionChange={(keys) => {
                const first = [...keys][0]
                if (first === "daily" || first === "weekly" || first === "monthly") setView({ since: first })
              }}
            >
              <SegmentedControlItem id="daily" className="h-6 px-2.5 text-[12px]">Today</SegmentedControlItem>
              <SegmentedControlItem id="weekly" className="h-6 px-2.5 text-[12px]">This week</SegmentedControlItem>
              <SegmentedControlItem id="monthly" className="h-6 px-2.5 text-[12px]">This month</SegmentedControlItem>
            </SegmentedControl>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-4 sm:p-5 scroll-thin">
          {kind === "repositories" ? <RepoList since={since} /> : <DeveloperList since={since} />}
        </div>
      </SidebarInset>
    </>
  )
}

function RepoList({ since }: { since: TrendingSince }) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [building, setBuilding] = useState<string | null>(null)
  const [peeking, setPeeking] = useState<string | null>(null)
  const [buildError, setBuildError] = useState<string | null>(null)
  const query = useQuery({
    queryKey: ["github-trending", "repositories", since],
    enabled: isTauri(),
    staleTime: 1000 * 60 * 30,
    queryFn: () => listTrending(since),
  })

  async function buildCity(repo: TrendingRepo) {
    setBuilding(repo.fullName)
    setBuildError(null)
    try {
      const result = await enqueueAnalysis(repo.htmlUrl)
      await queryClient.invalidateQueries({ queryKey: ["projects"] })
      router.push(`/analyze?id=${encodeURIComponent(result.projectId)}`)
    } catch (err) {
      setBuildError(`${repo.fullName}: ${err instanceof Error ? err.message : "could not start the city"}`)
    } finally {
      setBuilding(null)
    }
  }

  return (
    <ListState query={query} empty="GitHub has no trending repositories for this period.">
      <RepoPeekDialog
        repo={peeking}
        onOpenChange={(next) => !next && setPeeking(null)}
        onBuild={async (url) => {
          const repo = query.data?.find((r) => r.htmlUrl === url)
          if (repo) await buildCity(repo)
        }}
      />
      {buildError && <p className="px-1 text-[12px] text-text-error-primary">{buildError}</p>}
      <ol className="flex flex-col gap-2">
        {query.data?.map((repo) => (
          <li
            key={repo.fullName}
            className="flex items-start gap-3 rounded-[12px] border border-border-button-default bg-background-primary-default/60 p-3.5 transition-colors hover:border-border-button-hover"
          >
            <span className="w-6 shrink-0 pt-0.5 text-right text-[12px] tabular-nums text-text-tertiary">{repo.rank}</span>
            <img
              src={`https://github.com/${encodeURIComponent(repo.owner)}.png?size=64`}
              alt=""
              className="size-8 shrink-0 rounded-[8px] border border-border-button-default bg-background-secondary-default object-cover"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <a
                href={repo.htmlUrl}
                target="_blank"
                rel="noreferrer"
                className="w-fit max-w-full truncate text-[14px] hover:underline"
              >
                <span className="text-text-tertiary">{repo.owner} / </span>
                <span className="font-semibold text-text-primary">{repo.name}</span>
              </a>
              {repo.description && (
                <p className="line-clamp-2 text-[12.5px] leading-[1.45] text-text-secondary">{repo.description}</p>
              )}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-text-tertiary">
                {repo.language && (
                  <span className="flex items-center gap-1.5">
                    {hasLanguageIcon(repo.language) ? (
                      <LanguageIcon language={repo.language} className="!size-3.5" />
                    ) : (
                      <span
                        className="size-2.5 rounded-full border border-border-button-default"
                        style={{ backgroundColor: repo.languageColor ?? "var(--color-neutral-400)" }}
                      />
                    )}
                    {repo.language}
                  </span>
                )}
                <span className="flex items-center gap-1 tabular-nums">
                  <AppIcon icon={StarIcon} className="size-3.5" />
                  {numberFormat.format(repo.stars)}
                </span>
                <span className="flex items-center gap-1 tabular-nums">
                  <AppIcon icon={GitForkIcon} className="size-3.5" />
                  {numberFormat.format(repo.forks)}
                </span>
                {repo.builtBy.length > 0 && (
                  <span className="flex items-center gap-1.5">
                    Built by
                    <span className="flex -space-x-1">
                      {repo.builtBy.map((src) => (
                        <img key={src} src={src} alt="" className="size-4 rounded-full border border-background-primary-default" />
                      ))}
                    </span>
                  </span>
                )}
                {repo.starsInPeriod > 0 && (
                  <span className="ml-auto flex items-center gap-1 font-medium tabular-nums text-primary">
                    <AppIcon icon={StarIcon} className="size-3.5" />
                    {numberFormat.format(repo.starsInPeriod)} {SINCE_LABEL[since]}
                  </span>
                )}
              </div>
            </div>
            <Button
              variant="quiet"
              size="xs"
              leadingIcon={EyeIcon}
              onClick={() => setPeeking(repo.htmlUrl)}
              className="shrink-0"
            >
              Peek
            </Button>
            <Button
              variant="secondary"
              size="xs"
              leadingIcon={building === repo.fullName ? undefined : Building2Icon}
              disabled={building !== null}
              aria-busy={building === repo.fullName}
              onClick={() => buildCity(repo)}
              className="shrink-0"
            >
              {building === repo.fullName ? <SpinnerGlyph size="xs" /> : null}
              Build city
            </Button>
          </li>
        ))}
      </ol>
    </ListState>
  )
}

function DeveloperList({ since }: { since: TrendingSince }) {
  const query = useQuery({
    queryKey: ["github-trending", "developers", since],
    enabled: isTauri(),
    staleTime: 1000 * 60 * 30,
    queryFn: () => listTrendingDevelopers(since),
  })

  return (
    <ListState query={query} empty="GitHub has no trending developers for this period.">
      <ol className="grid grid-cols-1 gap-2 lg:grid-cols-2">
        {query.data?.map((dev: TrendingDeveloper) => (
          <li
            key={dev.login}
            className="flex items-start gap-3 rounded-[12px] border border-border-button-default bg-background-primary-default/60 p-3.5 transition-colors hover:border-border-button-hover"
          >
            <span className="w-6 shrink-0 pt-1 text-right text-[12px] tabular-nums text-text-tertiary">{dev.rank}</span>
            {dev.avatarUrl ? (
              <img src={dev.avatarUrl} alt="" className="size-10 shrink-0 rounded-full border border-border-button-default object-cover" />
            ) : (
              <span className="flex size-10 shrink-0 items-center justify-center rounded-full border border-border-button-default bg-background-secondary-default">
                <AppIcon icon={UsersIcon} className="size-4 text-text-tertiary" />
              </span>
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <a href={dev.htmlUrl} target="_blank" rel="noreferrer" className="w-fit max-w-full truncate hover:underline">
                <span className="text-[14px] font-semibold text-text-primary">{dev.name ?? dev.login}</span>
                {dev.name && <span className="ml-1.5 text-[12px] text-text-tertiary">{dev.login}</span>}
              </a>
              {dev.popularRepo && (
                <div className="min-w-0 rounded-[8px] border border-border-button-default/70 bg-background-secondary-default/50 px-2.5 py-1.5">
                  <a
                    href={`https://github.com/${dev.popularRepo}`}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1 truncate text-[12.5px] font-medium text-text-secondary hover:text-text-primary hover:underline"
                  >
                    {dev.popularRepo.split("/")[1]}
                    <AppIcon icon={ArrowUpRightIcon} className="size-3 shrink-0" />
                  </a>
                  {dev.popularRepoDescription && (
                    <p className="line-clamp-2 text-[11.5px] leading-[1.4] text-text-tertiary">{dev.popularRepoDescription}</p>
                  )}
                </div>
              )}
            </div>
          </li>
        ))}
      </ol>
    </ListState>
  )
}

function ListState({
  query,
  empty,
  children,
}: {
  query: { isPending: boolean; isError: boolean; error: unknown; data?: unknown[]; refetch: () => unknown; isFetching: boolean }
  empty: string
  children: React.ReactNode
}) {
  if (!isTauri()) {
    return <p className="px-1 text-[12.5px] text-text-tertiary">Trending needs the desktop app.</p>
  }
  if (query.isPending) {
    return (
      <div className="flex flex-col gap-2">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="h-[86px] animate-pulse rounded-[12px] border border-border-button-default bg-background-secondary-default/60" />
        ))}
      </div>
    )
  }
  if (query.isError) {
    return (
      <div className="flex flex-col items-start gap-2 px-1">
        <p className="text-[12.5px] text-text-error-primary">
          Could not load GitHub Trending. {query.error instanceof Error ? query.error.message : ""}
        </p>
        <Button variant="secondary" size="xs" leadingIcon={RefreshCwIcon} disabled={query.isFetching} onClick={() => query.refetch()}>
          Try again
        </Button>
      </div>
    )
  }
  if (!query.data?.length) return <p className="px-1 text-[12.5px] text-text-tertiary">{empty}</p>
  return <>{children}</>
}

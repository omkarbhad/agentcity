"use client"

import { hasLanguageIcon, LanguageIcon } from "@/components/city/file-icons"
import { NewCityDialog } from "@/components/dashboard/new-city-dialog"

import { Suspense, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { AppSidebar } from "@/components/dashboard/app-sidebar"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { Button } from "@/components/base/buttons/button"
import { EmptyState } from "@/components/ui/empty-state"
import { SidebarPage } from "@/components/window-frame"
import { cx } from "@/utils/cx"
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
  daily: "Today",
  weekly: "This week",
  monthly: "This month",
}

const numberFormat = new Intl.NumberFormat("en-US")
const compactFormat = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 })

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
      <SidebarPage
        title="Trending on GitHub"
        tools={
          <>
            <SegmentedControl
              aria-label="Show"
              selectedKeys={new Set([kind])}
              onSelectionChange={(keys) => {
                const first = [...keys][0]
                if (first === "repositories" || first === "developers") setView({ kind: first })
              }}
            >
              <SegmentedControlItem id="repositories" className="h-7 text-[13px]">Repositories</SegmentedControlItem>
              <SegmentedControlItem id="developers" className="h-7 text-[13px]">Developers</SegmentedControlItem>
            </SegmentedControl>
            <SegmentedControl
              aria-label="Period"
              selectedKeys={new Set([since])}
              onSelectionChange={(keys) => {
                const first = [...keys][0]
                if (first === "daily" || first === "weekly" || first === "monthly") setView({ since: first })
              }}
            >
              <SegmentedControlItem id="daily" className="h-7 text-[13px]">Today</SegmentedControlItem>
              <SegmentedControlItem id="weekly" className="h-7 text-[13px]">This week</SegmentedControlItem>
              <SegmentedControlItem id="monthly" className="h-7 text-[13px]">This month</SegmentedControlItem>
            </SegmentedControl>
          </>
        }
      >
        {kind === "repositories" ? <RepoList since={since} /> : <DeveloperList since={since} />}
      </SidebarPage>
    </>
  )
}

// The language goes first when the window gets narrow.
const REPO_COLUMNS =
  "grid grid-cols-[20px_28px_minmax(0,1fr)_64px_56px_84px] items-center gap-x-3 @2xl:grid-cols-[20px_28px_minmax(0,1fr)_104px_72px_64px_84px]"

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

  const openCity = (projectId: string) => router.push(`/analyze?id=${encodeURIComponent(projectId)}`)

  async function buildCity(repo: TrendingRepo) {
    setBuilding(repo.fullName)
    setBuildError(null)
    try {
      const result = await enqueueAnalysis(repo.htmlUrl)
      await queryClient.invalidateQueries({ queryKey: ["projects"] })
      openCity(result.projectId)
    } catch (err) {
      setBuildError(`${repo.fullName}: ${err instanceof Error ? err.message : "could not start the city"}`)
    } finally {
      setBuilding(null)
    }
  }

  return (
    <ListState query={query} empty="GitHub has no trending repositories for this period.">
      <NewCityDialog
        open={peeking !== null}
        onOpenChange={(next) => !next && setPeeking(null)}
        initialInput={peeking ?? undefined}
        onBuilt={openCity}
      />
      {buildError && (
        <p role="alert" className="mb-3 text-[13px] text-(--sev-high)">
          {buildError}
        </p>
      )}
      <div className="@container -mx-3">
        <div className={cx("h-8 px-3 text-[12px] text-(--dim)", REPO_COLUMNS)}>
          <span className="col-start-3">Repository</span>
          <span className="hidden @2xl:block">Language</span>
          <span className="text-right">{SINCE_LABEL[since]}</span>
          <span className="text-right">Stars</span>
        </div>
        <ol>
          {query.data?.map((repo) => (
            <li
              key={repo.fullName}
              className={cx("relative min-h-15 rounded-[10px] px-3 py-2 text-[13px] transition-colors hover:bg-(--hover)", REPO_COLUMNS)}
            >
              <button
                type="button"
                onClick={() => setPeeking(repo.fullName)}
                aria-label={`Look at ${repo.fullName}`}
                className="absolute inset-0 cursor-pointer rounded-[inherit]"
              />
              <span className="text-right tabular-nums text-(--dim)">{repo.rank}</span>
              <img
                src={`https://github.com/${encodeURIComponent(repo.owner)}.png?size=64`}
                alt=""
                className="size-7 rounded-[7px] bg-(--bg-card) object-cover"
              />
              <div className="min-w-0">
                <p className="truncate text-[14px]">
                  <span className="text-(--dim)">{repo.owner}/</span>
                  <span className="font-medium text-(--cream)">{repo.name}</span>
                </p>
                {repo.description && <p className="truncate text-(--muted)" title={repo.description}>{repo.description}</p>}
              </div>
              <span className="hidden min-w-0 items-center gap-1.5 text-(--muted) @2xl:flex">
                {repo.language && <LanguageMark language={repo.language} color={repo.languageColor} />}
                <span className="truncate">{repo.language}</span>
              </span>
              <span className="text-right tabular-nums text-(--cream)">
                {repo.starsInPeriod > 0 ? `+${numberFormat.format(repo.starsInPeriod)}` : ""}
              </span>
              <span className="text-right tabular-nums text-(--muted)" title={`${numberFormat.format(repo.stars)} stars, ${numberFormat.format(repo.forks)} forks`}>
                {compactFormat.format(repo.stars)}
              </span>
              <Button
                variant="quiet"
                size="xs"
                disabled={building !== null}
                aria-busy={building === repo.fullName}
                aria-label={`Build a city from ${repo.fullName}`}
                onClick={() => buildCity(repo)}
                className="relative h-7 justify-self-end"
              >
                {building === repo.fullName ? "Starting" : "Build city"}
              </Button>
            </li>
          ))}
        </ol>
      </div>
    </ListState>
  )
}

function LanguageMark({ language, color }: { language: string; color?: string | null }) {
  return hasLanguageIcon(language) ? (
    <LanguageIcon language={language} className="!size-3.5 shrink-0" />
  ) : (
    <span className="mx-0.5 size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color ?? "var(--dim)" }} />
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
      <ol className="-mx-3 grid grid-cols-1 gap-x-6 lg:grid-cols-2">
        {query.data?.map((dev: TrendingDeveloper) => (
          <li key={dev.login} className="flex items-center gap-3 rounded-[10px] px-3 py-3 text-[13px] transition-colors hover:bg-(--hover)">
            <span className="w-5 shrink-0 text-right tabular-nums text-(--dim)">{dev.rank}</span>
            {dev.avatarUrl ? (
              <img src={dev.avatarUrl} alt="" className="size-9 shrink-0 rounded-full object-cover" />
            ) : (
              <span className="size-9 shrink-0 rounded-full bg-(--bg-card)" />
            )}
            <div className="min-w-0 flex-1">
              <a href={dev.htmlUrl} target="_blank" rel="noreferrer" className="block w-fit max-w-full truncate text-[14px] hover:underline">
                <span className="font-medium text-(--cream)">{dev.name ?? dev.login}</span>
                {dev.name && <span className="ml-2 text-[13px] text-(--dim)">{dev.login}</span>}
              </a>
              {dev.popularRepo && (
                <p className="truncate text-(--muted)" title={dev.popularRepoDescription ?? undefined}>
                  <a href={`https://github.com/${dev.popularRepo}`} target="_blank" rel="noreferrer" className="text-(--cream) hover:underline">
                    {dev.popularRepo.split("/")[1]}
                  </a>
                  {dev.popularRepoDescription && <span className="ml-2">{dev.popularRepoDescription}</span>}
                </p>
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
    return <EmptyState title="Desktop app needed" description="Trending loads through the Agentcity desktop app." />
  }
  if (query.isPending) {
    return (
      <div aria-busy="true" aria-label="Loading" className="space-y-1">
        {Array.from({ length: 10 }).map((_, i) => (
          <div key={i} className="h-14 animate-pulse rounded-[10px] bg-(--bg-card)" />
        ))}
      </div>
    )
  }
  if (query.isError) {
    return (
      <EmptyState
        tone="danger"
        title="Couldn't load GitHub Trending"
        description={query.error instanceof Error ? query.error.message : "GitHub did not respond."}
        action={
          <Button variant="secondary" size="small" disabled={query.isFetching} onClick={() => query.refetch()}>
            Try again
          </Button>
        }
      />
    )
  }
  if (!query.data?.length) return <EmptyState title="Nothing trending" description={empty} />
  return <>{children}</>
}

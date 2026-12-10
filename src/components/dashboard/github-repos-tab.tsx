"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import {
  ArrowUpRightIcon,
  BuildingIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ClockIcon,
  GitBranchIcon,
  GithubIcon,
  GlobeIcon,
  LayoutGridIcon,
  ListIcon,
  LockIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  UserIcon,
} from "@/components/ui/icons"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { SearchField } from "@/components/base/search-field/search-field"
import {
  SegmentedControl as BuiSegmentedControl,
  SegmentedControlItem as BuiSegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { Button } from "@/components/base/buttons/button"
import { Chip } from "@/components/base/badges/chip"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { GitHubAccount } from "./github-account"
import { ProjectIcon } from "@/components/project-icon"
import { fetchProjects, type Project } from "@/lib/projects"
import {
  enqueueAnalysis,
  githubGetUser,
  githubStatus,
  isTauri,
  listGithubRepos,
  type GitHubRepoSummary,
  type GitHubUser,
} from "@/lib/tauri"
import { AppIcon } from "@/components/ui/app-icon"
import { EmptyState } from "@/components/ui/empty-state"

type SortMode = "updated" | "name" | "owner"
type OwnerFilter = "all" | "user" | "org"
type VisibilityFilter = "all" | "public" | "private"
type QueueState = Record<number, "queued" | "queueing" | "failed">

const SORT_OPTIONS = [
  { value: "updated" as const, label: "Updated", icon: ClockIcon },
  { value: "name" as const, label: "A-Z", icon: ChevronDownIcon },
  { value: "owner" as const, label: "Owner", icon: UserIcon },
]

const VISIBILITY_FILTERS: { value: VisibilityFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "public", label: "Public" },
  { value: "private", label: "Private" },
]

const MS_PER_DAY = 86_400_000

function timeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime()
  const days = Math.max(0, Math.floor(diff / MS_PER_DAY))
  if (days === 0) return "today"
  if (days === 1) return "1d ago"
  if (days < 7) return `${days}d ago`
  if (days < 30) return `${Math.floor(days / 7)}w ago`
  return `${Math.floor(days / 30)}mo ago`
}

function sortRepos(repos: GitHubRepoSummary[], sort: SortMode): GitHubRepoSummary[] {
  switch (sort) {
    case "name":
      return [...repos].sort((a, b) => a.full_name.localeCompare(b.full_name))
    case "owner":
      return [...repos].sort(
        (a, b) => a.owner_login.localeCompare(b.owner_login) || a.full_name.localeCompare(b.full_name),
      )
    case "updated":
    default:
      return [...repos].sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())
  }
}

function getOwnerFilter(repo: GitHubRepoSummary): OwnerFilter {
  return repo.owner_type === "Organization" ? "org" : "user"
}

function matchesSearch(repo: GitHubRepoSummary, search: string): boolean {
  const needle = search.trim().toLowerCase()
  if (!needle) return true
  return [repo.full_name, repo.owner_login, repo.default_branch].some((value) =>
    value.toLowerCase().includes(needle),
  )
}

function normalizeRepoUrl(url: string | undefined): string {
  return (url ?? "").trim().toLowerCase().replace(/\.git$/, "").replace(/\/+$/, "")
}

export function GitHubReposTab() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const queryClient = useQueryClient()
  const [search, setSearch] = useState(() => searchParams.get("search") ?? "")
  const [sort, setSort] = useState<SortMode>("updated")
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilter>("all")
  const [visibilityFilter, setVisibilityFilter] = useState<VisibilityFilter>("all")
  const [view, setView] = useState<"grid" | "list">("grid")
  const [queueState, setQueueState] = useState<QueueState>({})
  const [error, setError] = useState<string | null>(null)

  const { data: user = null } = useQuery<GitHubUser | null>({
    queryKey: ["github-user"],
    enabled: isTauri(),
    queryFn: githubGetUser,
  })

  const { data: projects = [] } = useQuery<Project[]>({
    queryKey: ["projects"],
    queryFn: fetchProjects,
  })

  const {
    data: repos = [],
    isLoading,
    isError,
    error: loadError,
    isFetching,
    refetch,
  } = useQuery<GitHubRepoSummary[]>({
    queryKey: ["github-repos", "all", user?.login ?? "anon"],
    enabled: isTauri() && Boolean(user),
    retry: 1,
    queryFn: async () => {
      const { connected } = await githubStatus()
      if (!connected) return []
      return listGithubRepos("all")
    },
  })

  const builtCityByUrl = useMemo(() => {
    const map = new Map<string, Project>()
    for (const p of projects) {
      if (p.status === "COMPLETED" && p.repoUrl) {
        map.set(normalizeRepoUrl(p.repoUrl), p)
      }
    }
    return map
  }, [projects])

  const filteredRepos = useMemo(() => {
    const filtered = repos.filter((repo) => {
      const visibilityMatches =
        visibilityFilter === "all" || (visibilityFilter === "private" ? repo.private : !repo.private)
      const ownerMatches = ownerFilter === "all" || getOwnerFilter(repo) === ownerFilter
      return visibilityMatches && ownerMatches && matchesSearch(repo, search)
    })

    return sortRepos(filtered, sort)
  }, [ownerFilter, repos, search, sort, visibilityFilter])

  async function queueRepo(repo: GitHubRepoSummary) {
    setQueueState((current) => ({ ...current, [repo.id]: "queueing" }))
    setError(null)

    try {
      await enqueueAnalysis(repo.html_url)
      await queryClient.invalidateQueries({ queryKey: ["projects"] })
      setQueueState((current) => ({ ...current, [repo.id]: "queued" }))
      router.push("/dashboard")
    } catch (err) {
      setQueueState((current) => ({ ...current, [repo.id]: "failed" }))
      setError(err instanceof Error ? err.message : "Could not queue repository")
    }
  }

  if (!isTauri()) {
    return (
      <EmptyState
        icon={<AppIcon icon={GithubIcon} />}
        title="Desktop app needed"
        description="GitHub repositories load through the Agentcity desktop app. Open it to browse and build your repos."
      />
    )
  }

  return (
    <div className="space-y-6">
      <GitHubAccount
        user={user}
        repos={repos}
        projects={projects}
        refreshing={isFetching}
        onRefresh={() => void refetch()}
      />

      {/* Repositories section (when signed in) */}
      {user && (
        <section className="space-y-3.5">
          {/* Row 1: Title + count on left, Search + Grid/List switcher pinned right */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
              <h3 className="text-[14px] font-semibold text-(--cream)">Repositories</h3>
              <span className="text-[12px] tabular-nums text-(--muted)">
                {filteredRepos.length} / {repos.length}
              </span>
              {error && (
                <span role="alert" className="flex items-center gap-1 text-[11.5px] text-(--sev-high)">
                  <AppIcon icon={CircleAlertIcon} className="size-3.5 shrink-0" />
                  {error}
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <SearchField
                aria-label="Search repositories"
                placeholder="Search repos, orgs…"
                size="small"
                shape="pill"
                value={search}
                onChange={setSearch}
                className="w-56"
                fieldClassName="!h-8 !text-[12.5px]"
              />

              <BuiSegmentedControl
                aria-label="Layout"
                variant="solid"
                selectedKeys={new Set([view])}
                onSelectionChange={(keys) => {
                  const first = [...keys][0]
                  if (first === "grid" || first === "list") setView(first)
                }}
              >
                <BuiSegmentedControlItem id="grid" className="h-7 px-2.5" aria-label="Grid view">
                  <AppIcon icon={LayoutGridIcon} className="size-3.5" />
                </BuiSegmentedControlItem>
                <BuiSegmentedControlItem id="list" className="h-7 px-2.5" aria-label="List view">
                  <AppIcon icon={ListIcon} className="size-3.5" />
                </BuiSegmentedControlItem>
              </BuiSegmentedControl>
            </div>
          </div>

          {/* Row 2: Filters on left, Sort on right */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <BuiSegmentedControl
                aria-label="Visibility filter"
                variant="solid"
                selectedKeys={new Set([visibilityFilter])}
                onSelectionChange={(keys) => {
                  const first = [...keys][0]
                  if (typeof first === "string") setVisibilityFilter(first as VisibilityFilter)
                }}
              >
                {VISIBILITY_FILTERS.map((filter) => (
                  <BuiSegmentedControlItem key={filter.value} id={filter.value} className="h-7 px-2.5 text-[12px]">
                    {filter.label}
                  </BuiSegmentedControlItem>
                ))}
              </BuiSegmentedControl>

              <BuiSegmentedControl
                aria-label="Owner filter"
                variant="solid"
                selectedKeys={new Set([ownerFilter])}
                onSelectionChange={(keys) => {
                  const first = [...keys][0]
                  if (typeof first === "string") setOwnerFilter(first as OwnerFilter)
                }}
              >
                <BuiSegmentedControlItem id="all" className="h-7 px-2 text-[12px]">
                  All
                </BuiSegmentedControlItem>
                <BuiSegmentedControlItem id="user" className="h-7 gap-1 px-2 text-[12px]">
                  <AppIcon icon={UserIcon} className="size-3.5" />
                  Personal
                </BuiSegmentedControlItem>
                <BuiSegmentedControlItem id="org" className="h-7 gap-1 px-2 text-[12px]">
                  <AppIcon icon={BuildingIcon} className="size-3.5" />
                  Orgs
                </BuiSegmentedControlItem>
              </BuiSegmentedControl>
            </div>

            <BuiSegmentedControl
              aria-label="Sort repositories"
              variant="solid"
              selectedKeys={new Set([sort])}
              onSelectionChange={(keys) => {
                const first = [...keys][0]
                if (typeof first === "string") setSort(first as SortMode)
              }}
            >
              {SORT_OPTIONS.map((opt) => (
                <BuiSegmentedControlItem key={opt.value} id={opt.value} className="h-7 gap-1 px-2 text-[12px]">
                  <AppIcon icon={opt.icon} className="size-3.5" />
                  {opt.label}
                </BuiSegmentedControlItem>
              ))}
            </BuiSegmentedControl>
          </div>

          {isError ? (
            <EmptyState
              icon={<AppIcon icon={CircleAlertIcon} />}
              title="Couldn't load repositories"
              description={
                loadError instanceof Error && loadError.message
                  ? loadError.message
                  : "GitHub did not respond. Check your connection and try again."
              }
              action={
                <Button
                  type="button"
                  variant="secondary"
                  size="small"
                  onClick={() => void refetch()}
                  disabled={isFetching}
                >
                  {isFetching ? <SpinnerGlyph size="xs" /> : <AppIcon icon={RefreshCwIcon} className="size-3.5" />}
                  Try again
                </Button>
              }
            />
          ) : isLoading ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {Array.from({ length: 9 }).map((_, i) => (
                <div key={i} className="h-28 animate-pulse rounded-[16px] border border-(--border-pixel) bg-(--bg-raised) p-4" />
              ))}
            </div>
          ) : filteredRepos.length === 0 ? (
            <EmptyState
              icon={<AppIcon icon={SearchIcon} />}
              title="No matching repositories"
              description="Try another search, owner or visibility filter."
            />
          ) : view === "grid" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {filteredRepos.map((repo) => (
                <RepoCard
                  key={repo.id}
                  repo={repo}
                  builtCity={builtCityByUrl.get(normalizeRepoUrl(repo.html_url)) ?? null}
                  queueState={queueState[repo.id]}
                  view={view}
                  onQueue={() => queueRepo(repo)}
                />
              ))}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-[16px] border border-(--border-pixel) bg-(--bg-card) scroll-thin">
              <div className="min-w-[580px]">
                <div className="grid grid-cols-[minmax(0,1.6fr)_110px_90px_92px_88px] gap-3 border-b border-(--border-pixel) bg-(--bg-raised)/60 px-3.5 py-2.5 text-[11px] font-medium leading-none text-(--muted)">
                  <span>Repository</span>
                  <span>Owner</span>
                  <span>Access</span>
                  <span>Updated</span>
                  <span className="text-right">City</span>
                </div>
                {filteredRepos.map((repo) => (
                  <RepoCard
                    key={repo.id}
                    repo={repo}
                    builtCity={builtCityByUrl.get(normalizeRepoUrl(repo.html_url)) ?? null}
                    queueState={queueState[repo.id]}
                    view={view}
                    onQueue={() => queueRepo(repo)}
                  />
                ))}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  )
}

function RepoCard({
  repo,
  builtCity,
  queueState,
  view,
  onQueue,
}: {
  repo: GitHubRepoSummary
  builtCity: Project | null
  queueState?: "queued" | "queueing" | "failed"
  view: "grid" | "list"
  onQueue: () => void
}) {
  const isOrg = repo.owner_type === "Organization"
  const repoName = repo.full_name.split("/")[1] ?? repo.full_name
  const isQueued = queueState === "queued"
  const isQueueing = queueState === "queueing"
  const ownerAvatarUrl = `https://github.com/${encodeURIComponent(repo.owner_login)}.png?size=64`

  if (view === "list") {
    return (
      <div className="grid min-h-12 grid-cols-[minmax(0,1.6fr)_110px_90px_92px_88px] items-center gap-3 border-b border-(--border-pixel) px-3.5 py-2 transition-colors last:border-b-0 hover:bg-(--bg-raised)/60">
        <div className="flex min-w-0 items-center gap-2.5">
          <ProjectIcon
            name={repoName}
            repoUrl={repo.html_url}
            imageUrl={isOrg ? ownerAvatarUrl : undefined}
            allowGithubAvatar={isOrg}
            className="size-6 shrink-0 rounded-[7px] text-[11px]"
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[11px] text-(--muted)">{repo.owner_login}/</p>
            <h4 className="truncate text-[12.5px] font-medium leading-tight text-(--cream)">{repoName}</h4>
          </div>
        </div>

        <span className="inline-flex items-center gap-1.5 text-[11.5px] text-(--muted)">
          <AppIcon icon={isOrg ? BuildingIcon : UserIcon} className="size-3.5 shrink-0" />
          {isOrg ? "Org" : "Profile"}
        </span>

        <span className="inline-flex w-fit items-center gap-1 rounded-md border border-(--border-pixel) bg-(--bg-raised) px-1.5 py-0.5 text-[11px] text-(--muted)">
          <AppIcon icon={repo.private ? LockIcon : GlobeIcon} className="size-3" />
          {repo.private ? "Private" : "Public"}
        </span>

        <span className="truncate text-[11.5px] text-(--muted)">{timeAgo(repo.updated_at)}</span>

        <div className="flex justify-end">
          {builtCity ? (
            <Link
              href={`/project?id=${encodeURIComponent(builtCity.id)}`}
              className="inline-flex h-7 items-center gap-1 rounded-[8px] border border-(--border-pixel) bg-(--bg) px-2 text-[11.5px] font-medium text-(--cream) transition-colors hover:bg-(--bg-raised)"
            >
              Open
              <AppIcon icon={ArrowUpRightIcon} className="size-3" />
            </Link>
          ) : (
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={onQueue}
              disabled={isQueueing || isQueued}
              title={isQueued ? "Queued" : "Build 3D city"}
              aria-label={isQueued ? "Queued" : `Build 3D city for ${repo.full_name}`}
              className="h-7 gap-1 rounded-[8px] px-2 text-[11.5px]"
            >
              {isQueueing ? (
                <SpinnerGlyph size="xs" />
              ) : isQueued ? (
                <AppIcon icon={CircleCheckIcon} className="size-3.5" />
              ) : (
                <AppIcon icon={PlusIcon} className="size-3.5" />
              )}
              {isQueued ? "Queued" : "Build"}
            </Button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="group flex flex-col justify-between rounded-[16px] border border-(--border-pixel) bg-(--bg-card) p-4 transition-colors hover:border-(--border-light)">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <ProjectIcon
            name={repoName}
            repoUrl={repo.html_url}
            imageUrl={isOrg ? ownerAvatarUrl : undefined}
            allowGithubAvatar={isOrg}
            className="mt-0.5 size-8 shrink-0 rounded-[9px] text-[13px]"
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[11px] text-(--muted)">{repo.owner_login}/</p>
            <h4 className="truncate text-[13.5px] font-semibold leading-tight text-(--cream)">{repoName}</h4>
          </div>
        </div>
        <span
          title={isOrg ? "Organization repository" : "Personal profile repository"}
          className="flex size-7 shrink-0 items-center justify-center rounded-[8px] border border-(--border-pixel) bg-(--bg-raised) text-(--muted)"
        >
          <AppIcon icon={isOrg ? BuildingIcon : UserIcon} className="size-3.5" />
        </span>
      </div>

      <div className="mb-3.5 flex flex-wrap items-center gap-1.5 text-[11px] text-(--muted)">
        <Chip variant="caption" color="neutral" className="gap-1 py-0 text-[10.5px]">
          <AppIcon icon={repo.private ? LockIcon : GlobeIcon} className="size-3" />
          {repo.private ? "Private" : "Public"}
        </Chip>
        <Chip variant="caption" color="neutral" className="gap-1 py-0 text-[10.5px]">
          <AppIcon icon={GitBranchIcon} className="size-3" />
          <span className="max-w-[110px] truncate">{repo.default_branch}</span>
        </Chip>
        {builtCity && (
          <Chip variant="caption" color="blue" className="py-0 text-[10.5px]">
            Built
          </Chip>
        )}
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-(--border-pixel) pt-3">
        <span className="text-[11.5px] text-(--muted)">updated {timeAgo(repo.updated_at)}</span>
        {builtCity ? (
          <Link
            href={`/project?id=${encodeURIComponent(builtCity.id)}`}
            className="inline-flex h-7 items-center gap-1 rounded-[9px] border border-(--border-pixel) bg-(--bg) px-2.5 text-[11.5px] font-medium text-(--cream) transition-colors hover:border-(--border-light) hover:bg-(--bg-raised)"
          >
            Open city
            <AppIcon icon={ArrowUpRightIcon} className="size-3" />
          </Link>
        ) : (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            onClick={onQueue}
            disabled={isQueueing || isQueued}
            title={isQueued ? "Queued" : "Build 3D city"}
            aria-label={isQueued ? "Queued" : `Build 3D city for ${repo.full_name}`}
            className="h-7 gap-1 rounded-[9px] px-2.5 text-[11.5px]"
          >
            {isQueueing ? (
              <SpinnerGlyph size="xs" />
            ) : isQueued ? (
              <AppIcon icon={CircleCheckIcon} className="size-3.5" />
            ) : (
              <AppIcon icon={PlusIcon} className="size-3.5" />
            )}
            {isQueued ? "Queued" : "Build city"}
          </Button>
        )}
      </div>
    </div>
  )
}

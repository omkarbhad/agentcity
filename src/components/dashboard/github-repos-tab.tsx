"use client"

import { useMemo, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { ChevronDownIcon } from "@/components/ui/icons"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { SearchField } from "@/components/base/search-field/search-field"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { Button } from "@/components/base/buttons/button"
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
import { SidebarPage } from "@/components/window-frame"
import { cx } from "@/utils/cx"

type SortMode = "updated" | "name"
type OwnerFilter = "all" | "user" | "org"
type VisibilityFilter = "all" | "public" | "private"
type QueueState = Record<number, "queued" | "queueing" | "failed">

const VISIBILITY_FILTERS: { value: VisibilityFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "public", label: "Public" },
  { value: "private", label: "Private" },
]

const OWNER_FILTERS: { value: OwnerFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "user", label: "Yours" },
  { value: "org", label: "Organizations" },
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
  return [...repos].sort((a, b) =>
    sort === "name"
      ? a.full_name.localeCompare(b.full_name)
      : new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
  )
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
      <SidebarPage title="GitHub">
        <EmptyState
          title="Desktop app needed"
          description="GitHub repositories load through the Agentcity desktop app. Open it to browse and build your repos."
        />
      </SidebarPage>
    )
  }

  return (
    <SidebarPage title="GitHub">
      <GitHubAccount
        user={user}
        repos={repos}
        projects={projects}
        refreshing={isFetching}
        onRefresh={() => void refetch()}
      />

      {user && (
        <section aria-label="Repositories">
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <SearchField
              aria-label="Search repositories"
              placeholder="Search repositories"
              size="small"
              value={search}
              onChange={setSearch}
              className="w-60"
            />
            <SegmentedControl
              aria-label="Visibility filter"
              selectedKeys={new Set([visibilityFilter])}
              onSelectionChange={(keys) => {
                const first = [...keys][0]
                if (typeof first === "string") setVisibilityFilter(first as VisibilityFilter)
              }}
            >
              {VISIBILITY_FILTERS.map((filter) => (
                <SegmentedControlItem key={filter.value} id={filter.value} className="h-7 text-[13px]">
                  {filter.label}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
            <SegmentedControl
              aria-label="Owner filter"
              selectedKeys={new Set([ownerFilter])}
              onSelectionChange={(keys) => {
                const first = [...keys][0]
                if (typeof first === "string") setOwnerFilter(first as OwnerFilter)
              }}
            >
              {OWNER_FILTERS.map((filter) => (
                <SegmentedControlItem key={filter.value} id={filter.value} className="h-7 text-[13px]">
                  {filter.label}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
            {filteredRepos.length !== repos.length && (
              <span className="ml-auto text-[13px] tabular-nums text-(--dim)">
                {filteredRepos.length} of {repos.length}
              </span>
            )}
          </div>

          {error && (
            <p role="alert" className="mb-3 text-[13px] text-(--sev-high)">
              {error}
            </p>
          )}

          {isError ? (
            <EmptyState
              tone="danger"
              title="Couldn't load repositories"
              description={
                loadError instanceof Error && loadError.message
                  ? loadError.message
                  : "GitHub did not respond. Check your connection and try again."
              }
              action={
                <Button variant="secondary" size="small" onClick={() => void refetch()} disabled={isFetching}>
                  Try again
                </Button>
              }
            />
          ) : isLoading ? (
            <div aria-busy="true" aria-label="Loading repositories" className="space-y-1">
              {Array.from({ length: 9 }).map((_, i) => (
                <div key={i} className="h-10 animate-pulse rounded-[10px] bg-(--bg-card)" />
              ))}
            </div>
          ) : filteredRepos.length === 0 ? (
            <EmptyState title="No matching repositories" description="Try another search, owner or visibility filter." />
          ) : (
            <div className="scroll-thin -mx-3 overflow-x-auto">
              <div className="min-w-[560px]">
                <div className={cx("h-8 px-3 text-[12px] text-(--dim)", COLUMNS)}>
                  <SortButton active={sort === "name"} onClick={() => setSort("name")}>
                    Repository
                  </SortButton>
                  <span>Access</span>
                  <SortButton active={sort === "updated"} onClick={() => setSort("updated")} className="justify-end">
                    Updated
                  </SortButton>
                </div>
                {filteredRepos.map((repo) => (
                  <RepoRow
                    key={repo.id}
                    repo={repo}
                    builtCity={builtCityByUrl.get(normalizeRepoUrl(repo.html_url)) ?? null}
                    queueState={queueState[repo.id]}
                    onQueue={() => queueRepo(repo)}
                  />
                ))}
              </div>
            </div>
          )}
        </section>
      )}
    </SidebarPage>
  )
}

const COLUMNS = "grid grid-cols-[minmax(0,1fr)_72px_96px_112px] items-center gap-4"

/** A column head that sorts by its column. */
function SortButton({ active, onClick, className, children }: {
  active: boolean
  onClick: () => void
  className?: string
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cx("flex cursor-pointer items-center gap-1 hover:text-(--cream)", active && "text-(--cream)", className)}
    >
      {children}
      {active && <AppIcon icon={ChevronDownIcon} className="size-3" />}
    </button>
  )
}

function RepoRow({
  repo,
  builtCity,
  queueState,
  onQueue,
}: {
  repo: GitHubRepoSummary
  builtCity: Project | null
  queueState?: "queued" | "queueing" | "failed"
  onQueue: () => void
}) {
  const router = useRouter()
  const isOrg = repo.owner_type === "Organization"
  const repoName = repo.full_name.split("/")[1] ?? repo.full_name
  const label = queueState === "queued" ? "Queued" : queueState === "queueing" ? "Queueing" : "Build city"

  return (
    <div className={cx("h-11 rounded-[10px] px-3 text-[13px] transition-colors hover:bg-(--hover)", COLUMNS)}>
      <div className="flex min-w-0 items-center gap-2.5" title={`${repo.full_name}, ${repo.default_branch}`}>
        <ProjectIcon
          name={repoName}
          repoUrl={repo.html_url}
          imageUrl={isOrg ? `https://github.com/${encodeURIComponent(repo.owner_login)}.png?size=64` : undefined}
          allowGithubAvatar={isOrg}
          className="size-5 shrink-0"
        />
        <span className="min-w-0 truncate">
          <span className="text-(--dim)">{repo.owner_login}/</span>
          <span className="font-medium text-(--cream)">{repoName}</span>
        </span>
      </div>
      <span className="text-(--muted)">{repo.private ? "Private" : "Public"}</span>
      <span className="text-right text-(--dim)">{timeAgo(repo.updated_at)}</span>
      <div className="flex justify-end">
        {builtCity ? (
          <Button
            variant="secondary"
            size="xs"
            onClick={() => router.push(`/project?id=${encodeURIComponent(builtCity.id)}`)}
            aria-label={`Open the city of ${repo.full_name}`}
            className="h-7"
          >
            Open city
          </Button>
        ) : (
          <Button
            variant="quiet"
            size="xs"
            onClick={onQueue}
            disabled={queueState === "queueing" || queueState === "queued"}
            aria-label={`${label}: ${repo.full_name}`}
            className="h-7"
          >
            {label}
          </Button>
        )}
      </div>
    </div>
  )
}

"use client"

import { useMemo, useState } from "react"
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query"
import type { CitySnapshot } from "@/lib/types/city"
import { gitLog, gitOverview, type GitBranch, type GitChange, type GitRepo } from "@/lib/tauri"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { AppIcon } from "@/components/ui/app-icon"
import { ChoiceMenu } from "@/components/ui/choice-menu"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  FolderIcon,
  GitBranchIcon,
  ListFilterIcon,
  type AppIconType,
} from "@/components/ui/icons"
import { cleanErrorMessage } from "./editor-utils"
import { GitChangesPane } from "./git-changes-pane"
import { GitCommitPane } from "./git-commit-pane"
import { GitHistory, UNCOMMITTED } from "./git-history"
import { DIFF_TAB, useEditorStore } from "./use-editor-store"
import { ViewerMessage } from "./viewer-bar"

const PAGE = 200
/** Agents and terminals change a repository at any time. */
const POLL_MS = 4_000

interface GitPanelProps {
  repoUrl: string
  projectName: string
  /** Folders of the project that are repositories; "" is the project's own. */
  dirs: string[]
  snapshot: CitySnapshot
}

/** The sidebar's Git view: history on top, and the selected commit or changes below. */
export function GitPanel({ repoUrl, projectName, dirs, snapshot }: GitPanelProps) {
  const [dir, setDir] = useState(dirs[0])
  const cityPaths = useMemo(() => new Set(snapshot.files.map((file) => file.path)), [snapshot.files])
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {dirs.length > 1 && (
        <div className="shrink-0 px-1.5 pt-1.5">
          <ChoiceMenu
            label="Repository"
            value={dir}
            onChange={setDir}
            groups={[{ items: dirs.map((key) => ({ key, label: key || projectName })) }]}
          >
            <Button variant="quiet" size="xs" className="w-full justify-start text-[13px]">
              <AppIcon icon={FolderIcon} className="size-3.5" />
              <span className="min-w-0 truncate">{dir || projectName}</span>
              <AppIcon icon={ChevronDownIcon} className="size-3 text-(--muted)" />
            </Button>
          </ChoiceMenu>
        </div>
      )}
      <RepoView key={`${repoUrl}\n${dir}`} repoUrl={repoUrl} dir={dir} cityPaths={cityPaths} />
    </div>
  )
}

function RepoView({ repoUrl, dir, cityPaths }: { repoUrl: string; dir: string; cityPaths: ReadonlySet<string> }) {
  const repo = useMemo<GitRepo>(() => ({ repoUrl, dir }), [repoUrl, dir])
  const [picked, setPicked] = useState<string | null>(UNCOMMITTED)
  /** Full name of the one branch to list; null lists every branch. */
  const [branch, setBranch] = useState<string | null>(null)
  const openDiff = useEditorStore((s) => s.openDiff)

  const { data: overview, error } = useQuery({
    queryKey: ["git", repoUrl, dir, "overview"],
    queryFn: () => gitOverview(repo),
    staleTime: 0,
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: true,
  })
  const log = useInfiniteQuery({
    queryKey: ["git", repoUrl, dir, "log", branch, overview?.refsKey],
    queryFn: ({ pageParam }) => gitLog(repo, branch, pageParam, PAGE),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => (last.more ? pages.length * PAGE : undefined),
    enabled: overview !== undefined,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  })
  const commits = useMemo(() => log.data?.pages.flatMap((page) => page.commits) ?? [], [log.data])

  if (!overview) {
    return (
      <ViewerMessage error={Boolean(error)}>
        {error ? cleanErrorMessage(error.message) : "Reading the repository…"}
      </ViewerMessage>
    )
  }

  const hasChanges = overview.totalChanges > 0
  const selected = picked === UNCOMMITTED && !hasChanges ? null : picked
  const branchName = overview.branches.find((item) => item.id === branch)?.name
  // The changes belong to the checked-out branch, so other branches are listed without them.
  const showChanges = hasChanges && (!branch || branchName === overview.branch)

  const showCommit = (sha: string, file: GitChange | null = null) => {
    const subject = commits.find((commit) => commit.sha === sha)?.subject ?? ""
    openDiff({ dir, source: { kind: "commit", sha }, file, subject })
  }
  const select = (sha: string) => {
    setPicked(sha === selected ? null : sha)
    // While a diff is in front, it follows the selection.
    if (sha !== UNCOMMITTED && useEditorStore.getState().active === DIFF_TAB) showCommit(sha)
  }

  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-1.5 pl-3 pr-1.5">
        <AppIcon icon={GitBranchIcon} className="size-3.5 shrink-0 text-(--muted)" />
        <span className="min-w-0 truncate text-[13px] text-(--cream)" title={overview.branch ?? overview.head ?? undefined}>
          {overview.branch ?? `Detached at ${overview.head?.slice(0, 7)}`}
        </span>
        <Distance icon={ArrowUpIcon} count={overview.ahead} title={`not on ${overview.upstream} yet`} />
        <Distance icon={ArrowDownIcon} count={overview.behind} title={`on ${overview.upstream}, not here`} />
        <span className="flex-1" />
        <BranchPicker branches={overview.branches} value={branch} onChange={setBranch} />
      </div>
      {branch && (
        <div className="flex h-7 shrink-0 items-center gap-1.5 pl-3 pr-2.5 text-[12px] text-(--muted)">
          <span className="min-w-0 flex-1 truncate">Only {branchName ?? "this branch"}</span>
          <CloseButton size="2xs" aria-label="Show all branches" onClick={() => setBranch(null)} />
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col border-t border-(--border-pixel)">
        {commits.length === 0 && !showChanges ? (
          <ViewerMessage error={Boolean(log.error)}>
            {log.error ? cleanErrorMessage(log.error.message) : log.isPending ? "Reading the history…" : "No commits yet."}
          </ViewerMessage>
        ) : (
          <GitHistory
            commits={commits}
            uncommitted={showChanges ? { count: overview.totalChanges, head: overview.head } : null}
            selected={selected}
            onSelect={select}
            onLoadMore={() => {
              if (log.hasNextPage && !log.isFetching) void log.fetchNextPage()
            }}
          />
        )}
      </div>

      {selected && (
        <section
          aria-label={selected === UNCOMMITTED ? "Uncommitted changes" : "Commit"}
          className="flex h-[48%] shrink-0 flex-col border-t border-(--border-pixel)"
        >
          {selected === UNCOMMITTED ? (
            <GitChangesPane
              repo={repo}
              overview={overview}
              onOpenFile={(file) =>
                openDiff({ dir, source: { kind: file.staged ? "staged" : "unstaged" }, file, subject: "" })
              }
            />
          ) : (
            <GitCommitPane
              repo={repo}
              sha={selected}
              cityPaths={cityPaths}
              onOpenDiff={(file) => showCommit(selected, file)}
              onClose={() => setPicked(null)}
            />
          )}
        </section>
      )}
    </>
  )
}

/** Commits between the branch and the remote one it follows. */
function Distance({ icon, count, title }: { icon: AppIconType; count: number; title: string }) {
  if (count === 0) return null
  const text = `${count.toLocaleString()} ${count === 1 ? "commit" : "commits"} ${title}`
  return (
    <span title={text} aria-label={text} className="flex shrink-0 items-center text-[12px] tabular-nums text-(--muted)">
      <AppIcon icon={icon} className="size-3" />
      {count.toLocaleString()}
    </span>
  )
}

const ALL_BRANCHES = "all"

const choice = ({ id, name }: GitBranch) => ({ key: id, label: name })

function BranchPicker({
  branches,
  value,
  onChange,
}: {
  branches: GitBranch[]
  value: string | null
  onChange: (id: string | null) => void
}) {
  return (
    <ChoiceMenu
      label="Branches to show"
      value={value ?? ALL_BRANCHES}
      onChange={(id) => onChange(id === ALL_BRANCHES ? null : id)}
      groups={[
        { items: [{ key: ALL_BRANCHES, label: "All branches" }] },
        { label: "Branches", items: branches.filter((branch) => !branch.remote).map(choice) },
        { label: "Remote branches", items: branches.filter((branch) => branch.remote).map(choice) },
      ]}
    >
      <Button
        variant="quiet"
        size="xs"
        iconOnly
        leadingIcon={ListFilterIcon}
        aria-label="Choose which branches to show"
        title="Choose which branches to show"
        aria-pressed={value !== null}
        className="size-7"
      />
    </ChoiceMenu>
  )
}


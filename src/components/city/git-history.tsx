"use client"

import { useMemo, useRef } from "react"
import { layoutGraph, type GraphRow } from "@/lib/git-graph"
import type { GitCommit, GitRef } from "@/lib/tauri"
import { timeAgo } from "@/lib/time-ago"
import { cx } from "@/utils/cx"
import { VirtualList, type VirtualListHandle } from "./virtual-list"

/** Stands in for a commit's sha on the row of uncommitted changes. */
export const UNCOMMITTED = "uncommitted"

const ROW_HEIGHT = 42
const LANE_WIDTH = 12
/** Lanes past this one are drawn on top of it, so the text keeps its room. */
const MAX_LANES = 6
/** More commits are loaded once this few rows are left below. */
const LOAD_AHEAD = 40
const LANE_COLORS = [
  "var(--sev-low)",
  "var(--sev-high)",
  "var(--sev-ok)",
  "var(--sev-med)",
  "var(--syn-keyword)",
  "var(--syn-property)",
  "var(--syn-tag)",
]
const laneColor = (index: number) => LANE_COLORS[index % LANE_COLORS.length]
const laneX = (lane: number) => (Math.min(lane, MAX_LANES - 1) + 0.5) * LANE_WIDTH + 4

const sinceDate = (date: string) => timeAgo((Date.now() - Date.parse(date)) / 1000)

interface GitHistoryProps {
  commits: GitCommit[]
  /** Files changed since the last commit, shown as the first row; null leaves it out. */
  uncommitted: { count: number; head: string | null } | null
  selected: string | null
  onSelect: (sha: string) => void
  onLoadMore: () => void
}

/** The commits of a repository with their branches drawn beside them. */
export function GitHistory({ commits, uncommitted, selected, onSelect, onLoadMore }: GitHistoryProps) {
  const list = useRef<VirtualListHandle>(null)
  const head = uncommitted?.head
  const hasChanges = uncommitted !== null
  const shas = useMemo(
    () => [...(hasChanges ? [UNCOMMITTED] : []), ...commits.map((commit) => commit.sha)],
    [commits, hasChanges],
  )
  const graph = useMemo(
    () => layoutGraph([...(hasChanges ? [{ sha: UNCOMMITTED, parents: head ? [head] : [] }] : []), ...commits]),
    [commits, hasChanges, head],
  )
  const graphWidth = useMemo(() => {
    const widest = graph.reduce((max, row) => row.lines.reduce((m, l) => Math.max(m, l.from ?? 0, l.to ?? 0), Math.max(max, row.lane)), 0)
    return laneX(widest) + LANE_WIDTH / 2 + 4
  }, [graph])

  const step = (by: number) => {
    const next = Math.max(0, Math.min(shas.length - 1, selected === null ? 0 : shas.indexOf(selected) + by))
    onSelect(shas[next])
    list.current?.showRow(next)
  }

  return (
    <VirtualList
      ref={list}
      role="listbox"
      aria-label="Commits"
      aria-activedescendant={selected ? `git-row-${selected}` : undefined}
      count={shas.length}
      rowHeight={ROW_HEIGHT}
      onRows={(_, end) => {
        if (end > shas.length - LOAD_AHEAD) onLoadMore()
      }}
      onKeyDown={(event) => {
        const by = { ArrowDown: 1, ArrowUp: -1 }[event.key]
        if (!by) return
        event.preventDefault()
        step(by)
      }}
      className="flex-1   "
    >
      {(row) => {
        const sha = shas[row]
        const commit = commits[hasChanges ? row - 1 : row]
        return (
          <div
            key={sha}
            id={`git-row-${sha}`}
            role="option"
            aria-selected={sha === selected}
            title={commit?.subject}
            onClick={() => onSelect(sha)}
            style={{ height: ROW_HEIGHT }}
            className={cx(
              "flex cursor-pointer items-center overflow-hidden pr-2.5 transition-colors",
              sha === selected ? "bg-background-tertiary-default" : "hover:bg-background-primary-hover",
            )}
          >
            <GraphCell row={graph[row]} width={graphWidth} kind={!commit ? "changes" : commit.parents.length > 1 ? "merge" : "commit"} />
            {commit ? (
              <CommitText commit={commit} color={laneColor(graph[row].color)} />
            ) : (
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-medium text-(--cream)">Uncommitted changes</span>
                <span className="block truncate text-[11px] tabular-nums text-(--muted)">
                  {uncommitted?.count.toLocaleString()} {uncommitted?.count === 1 ? "change" : "changes"}
                </span>
              </span>
            )}
          </div>
        )
      }}
    </VirtualList>
  )
}

function CommitText({ commit, color }: { commit: GitCommit; color: string }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-[12.5px] text-(--cream)">{commit.subject || "(no message)"}</span>
      <span className="flex items-center gap-1.5 text-[11px] text-(--muted)">
        {commit.refs.length > 0 && <RefChips refs={commit.refs} color={color} />}
        <span className="min-w-0 truncate">{commit.author}</span>
        <time dateTime={commit.date} className="ml-auto shrink-0 tabular-nums">
          {sinceDate(commit.date)}
        </time>
      </span>
    </span>
  )
}

const REF_LABEL: Record<GitRef["kind"], string> = {
  head: "Checked out",
  branch: "Branch",
  remote: "Remote branch",
  tag: "Tag",
}

/** The first branch or tag on a commit, and how many more there are. */
function RefChips({ refs, color }: { refs: GitRef[]; color: string }) {
  const [first, ...others] = refs
  return (
    <span className="flex min-w-0 shrink-0 items-center gap-1" title={refs.map((ref) => `${REF_LABEL[ref.kind]}: ${ref.name}`).join("\n")}>
      <span
        className={cx(
          "max-w-[104px] truncate rounded-[5px] px-1.5 leading-[17px] text-(--cream)",
          first.kind === "head" && "font-semibold",
          first.kind === "tag" && "rounded-full px-2",
        )}
        style={{ backgroundColor: `color-mix(in srgb, ${color} ${first.kind === "head" ? 40 : 22}%, transparent)` }}
      >
        {first.name}
      </span>
      {others.length > 0 && <span className="tabular-nums">+{others.length}</span>}
    </span>
  )
}

function GraphCell({ row, width, kind }: { row: GraphRow; width: number; kind: "changes" | "merge" | "commit" }) {
  const middle = ROW_HEIGHT / 2
  const color = laneColor(row.color)
  return (
    <svg width={width} height={ROW_HEIGHT} aria-hidden="true" className="shrink-0">
      {row.lines.map((line, i) => {
        const [x1, x2] = [laneX(line.from ?? row.lane), laneX(line.to ?? row.lane)]
        const [y1, y2] = [line.from === null ? middle : 0, line.to === null ? middle : ROW_HEIGHT]
        const bend = (y1 + y2) / 2
        return (
          <path
            key={i}
            d={`M${x1} ${y1}C${x1} ${bend} ${x2} ${bend} ${x2} ${y2}`}
            fill="none"
            stroke={laneColor(line.color)}
            strokeWidth={1.5}
          />
        )
      })}
      <circle
        cx={laneX(row.lane)}
        cy={middle}
        r={kind === "commit" ? 3.5 : 4}
        fill={kind === "commit" ? color : "var(--bg)"}
        stroke={color}
        strokeWidth={1.5}
        strokeDasharray={kind === "changes" ? "2.5 1.7" : undefined}
      />
    </svg>
  )
}

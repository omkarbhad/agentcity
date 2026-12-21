"use client"

import { useEffect, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  EyeIcon,
  Building2Icon,
  FolderOpenIcon,
  GitBranchIcon,
  SearchIcon,
  StarIcon,
} from "@/components/ui/icons"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@codecity/ui/components/dialog"
import { Input } from "@/components/base/input/input"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { Chip } from "@/components/base/badges/chip"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { browseLocalDir, enqueueAnalysis, isTauri, searchGithubRepos, type BrowseEntry, type RepoSearchHit } from "@/lib/tauri"
import { AppIcon } from "@/components/ui/app-icon"
import { LogoMark } from "@/components/logo"
import { cx } from "@/utils/cx"
import { LanguageIcon } from "@/components/city/file-icons"
import { RepoPeekDialog } from "./repo-peek-dialog"

const QUICK_REPOS = ["vercel/next.js", "pmndrs/zustand", "trpc/trpc", "shadcn-ui/ui"]

const SEARCH_EXAMPLES = ["terminal file manager in rust", "popular python pdf parser", "react charts library"]

type InputKind = "empty" | "repo" | "folder" | "search"
export type SearchMode = "github" | "local"

/** Filter directory entries by trimmed case-insensitive name or path match. */
export function filterLocalFolders(entries: BrowseEntry[], query: string): BrowseEntry[] {
  const q = query.trim().toLowerCase()
  return entries.filter((e) => e.isDir && (!q || e.name.toLowerCase().includes(q) || e.path.toLowerCase().includes(q)))
}

/** Decide which search query should run for the current mode, open state, and input. */
export function getSearchQueryState(mode: SearchMode, open: boolean, value: string): { githubEnabled: boolean; localEnabled: boolean } {
  return {
    githubEnabled: open && mode === "github" && value.trim().length >= 3,
    localEnabled: open && mode === "local",
  }
}

/** What the user typed: a GitHub repo, a folder on this computer, or words to search GitHub with. */
export function detectInput(raw: string): InputKind {
  const value = raw.trim()
  if (!value) return "empty"
  if (/^(~|\/|\.{1,2}\/|[A-Za-z]:[\\/]|\\\\)/.test(value)) return "folder"
  if (/^(https?:\/\/|git@|ssh:\/\/|git:\/\/)/i.test(value) || /^(www\.)?github\.com\//i.test(value)) return "repo"
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(\.git)?\/?$/.test(value)) return "repo"
  return "search"
}

function repoLabel(value: string): string {
  return value
    .trim()
    .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "")
    .replace(/^git@github\.com:/i, "")
    .replace(/\.git$/i, "")
    .split(/[/?#]/)
    .slice(0, 2)
    .join("/")
}

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), ms)
    return () => window.clearTimeout(id)
  }, [value, ms])
  return debounced
}

const numberFormat = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 })

export function NewAnalysisDialog({
  open,
  onOpenChange,
  initialInput,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialInput?: string
}) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [mode, setMode] = useState<SearchMode>("github")
  const [value, setValue] = useState("")
  const [selected, setSelected] = useState<RepoSearchHit | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Radix only calls onOpenChange for its own open/close events, so a dialog the parent
  // opens through `open` must reset (and prefill) here, not in the onOpenChange handler.
  useEffect(() => {
    if (!open) return
    setMode("github")
    setValue(initialInput ?? "")
    setSelected(null)
    setError(null)
    setSubmitting(false)
  }, [open, initialInput])

  const kind = detectInput(value)
  const queryState = getSearchQueryState(mode, open, value)
  const searchText = useDebounced(mode === "github" && kind === "search" ? value.trim() : "", 450)
  const search = useQuery({
    queryKey: ["github-search", searchText],
    enabled: queryState.githubEnabled && kind === "search" && searchText.length >= 3,
    staleTime: 1000 * 60 * 5,
    retry: false,
    queryFn: () => searchGithubRepos(searchText),
  })
  const localDir = useQuery({
    queryKey: ["local-dir-search"],
    enabled: queryState.localEnabled,
    staleTime: 1000 * 30,
    retry: false,
    queryFn: () => browseLocalDir(),
  })
  const localFolders = useMemo(
    () => (mode === "local" ? filterLocalFolders(localDir.data?.entries ?? [], value) : []),
    [mode, localDir.data, value],
  )
  const hits = useMemo(() => (mode === "github" && kind === "search" ? (search.data?.hits ?? []) : []), [mode, kind, search.data])
  const searching = mode === "github" && kind === "search" && value.trim().length >= 3 && (search.isFetching || value.trim() !== searchText)

  // Typing new words drops a pick that no longer belongs to the list.
  useEffect(() => {
    if (selected && !hits.some((h) => h.fullName === selected.fullName)) setSelected(null)
  }, [hits, selected])

  const target = kind === "search" ? selected?.htmlUrl : kind === "empty" ? undefined : value.trim()
  const [peeking, setPeeking] = useState<string | null>(null)
  const [respectGitignore, setRespectGitignore] = useState<boolean>(() => {
    if (typeof window === "undefined") return true
    return window.localStorage.getItem("codecity:respect-gitignore") !== "0"
  })
  const peekTarget = kind === "repo" ? value.trim() : kind === "search" ? selected?.htmlUrl : undefined

  async function build(input = target) {
    if (!input) return
    setSubmitting(true)
    setError(null)
    try {
      if (typeof window !== "undefined") {
        window.localStorage.setItem("codecity:respect-gitignore", respectGitignore ? "1" : "0")
      }
      await enqueueAnalysis(input, { respectGitignore })
      await queryClient.invalidateQueries({ queryKey: ["projects"] })
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message.replace(/ \(-?\d+\)$/, "") : "Could not start the city")
    } finally {
      setSubmitting(false)
    }
  }

  function browse() {
    onOpenChange(false)
    router.push("/browse")
  }

  const leadingIcon = kind === "folder" ? FolderOpenIcon : kind === "search" ? SearchIcon : GitBranchIcon
  const primaryLabel =
    kind === "folder"
      ? "Build city from folder"
      : kind === "search"
        ? selected
          ? `Build ${selected.fullName.split("/")[1]}`
          : "Pick a repository"
        : "Build city"

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting) onOpenChange(next)
      }}
    >
      <DialogContent className="overflow-hidden rounded-[16px] border border-border-button-default bg-background-primary-default p-0 shadow-(--shadow-lg) sm:max-w-[560px]">
        <div className="p-5">
          <DialogHeader className="mb-4">
            <div className="flex items-center gap-3">
              <LogoMark className="size-9" />
              <div>
                <DialogTitle className="text-[15px] font-semibold leading-none text-text-primary">New city</DialogTitle>
                <DialogDescription className="mt-1.5 text-[13px] leading-snug text-text-tertiary">
                  Paste a GitHub link or a folder path, or describe the repo you&apos;re after.
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <SegmentedControl
            aria-label="Search source"
            selectedKeys={[mode]}
            onSelectionChange={(keys) => {
              const next = [...keys][0] as SearchMode | undefined
              if (!next || next === mode) return
              setMode(next)
              setSelected(null)
              setError(null)
            }}
            className="mb-3"
          >
            <SegmentedControlItem id="github">GitHub</SegmentedControlItem>
            <SegmentedControlItem id="local">Local</SegmentedControlItem>
          </SegmentedControl>

          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (kind === "search" && !selected && hits[0]) setSelected(hits[0])
              else void build()
            }}
            className="space-y-3"
          >
            <div className="flex items-end gap-2">
              <Input
                aria-label="GitHub link, folder path, or what to search for"
                placeholder="vercel/next.js, ~/code/app, or “rust terminal file manager”"
                leadingIcon={leadingIcon}
                value={value}
                onChange={(next) => {
                  setValue(next)
                  setError(null)
                }}
                isDisabled={submitting}
                autoFocus
                className="min-w-0 flex-1"
                fieldClassName="h-10"
              />
              {(isTauri() || mode === "local") && (
                <BuiButton
                  type="button"
                  variant="secondary"
                  size="medium"
                  leadingIcon={FolderOpenIcon}
                  onClick={browse}
                  disabled={submitting}
                  className="h-10 shrink-0"
                >
                  Browse
                </BuiButton>
              )}
            </div>

            {/* What we understood */}
            {mode === "github" && (
              <DetectionLine
                kind={kind}
                value={value}
                searching={searching}
                githubQuery={search.data?.githubQuery}
                correctedQuery={search.data?.correctedQuery ?? undefined}
                total={search.data?.totalCount}
              />
            )}

            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-[10px] border border-(--border-pixel) bg-(--bg-card) px-3 py-2 text-[12px]">
              <span className="min-w-0">
                <span className="block font-medium text-(--cream)">Respect .gitignore</span>
                <span className="block text-[11px] text-(--muted)">
                  Turn off to include gitignored files (heavy folders like node_modules stay skipped).
                </span>
              </span>
              <input
                type="checkbox"
                checked={respectGitignore}
                onChange={(e) => setRespectGitignore(e.target.checked)}
                disabled={submitting}
                className="size-4 shrink-0 accent-primary"
              />
            </label>

            {mode === "github" && kind === "empty" && (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_REPOS.map((repo) => (
                    <SuggestionChip key={repo} onClick={() => setValue(repo)} icon={GitBranchIcon}>
                      {repo}
                    </SuggestionChip>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {SEARCH_EXAMPLES.map((q) => (
                    <SuggestionChip key={q} onClick={() => setValue(q)} icon={SearchIcon}>
                      {q}
                    </SuggestionChip>
                  ))}
                </div>
              </div>
            )}

            {mode === "github" && kind === "search" && (
              <SearchResults
                key={search.data?.githubQuery ?? "none"}
                loading={searching && hits.length === 0}
                error={search.isError ? (search.error instanceof Error ? search.error.message : "Search failed") : null}
                tooShort={value.trim().length < 3}
                hits={hits}
                selected={selected}
                onSelect={setSelected}
                onBuild={(hit) => void build(hit.htmlUrl)}
                onPeek={(hit) => setPeeking(hit.htmlUrl)}
              />
            )}

            {mode === "local" && (
              localDir.isFetching && !localDir.data ? (
                <p className="px-0.5 text-[12px] text-text-tertiary">Loading local folders…</p>
              ) : localDir.isError || localDir.data === null ? (
                <p className="px-0.5 text-[12px] text-text-tertiary">Local folder search requires the desktop app. Paste a path or click Browse.</p>
              ) : localFolders.length === 0 ? (
                <p className="px-0.5 text-[12px] text-text-tertiary">No matching folders found.</p>
              ) : (
                <ul role="listbox" aria-label="Local folders" className="scroll-thin max-h-[240px] space-y-1 overflow-y-auto pr-0.5">
                  {localFolders.map((folder) => (
                    <li key={folder.path} role="option" aria-selected={value.trim() === folder.path}>
                      <button
                        type="button"
                        onClick={() => {
                          setValue(folder.path)
                          setError(null)
                        }}
                        className={cx(
                          "flex w-full cursor-pointer items-center gap-2 rounded-[10px] border px-2.5 py-1.5 text-left transition-colors",
                          value.trim() === folder.path
                            ? "border-border-button-hover bg-background-tertiary-default"
                            : "border-transparent hover:bg-background-secondary-default",
                        )}
                      >
                        <AppIcon icon={FolderOpenIcon} className="size-3.5 shrink-0 text-text-tertiary" />
                        <span className="min-w-0 truncate text-[12.5px] font-medium text-text-primary">{folder.name}</span>
                        <span className="ml-auto min-w-0 truncate font-mono text-[10.5px] text-text-tertiary">{folder.path}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )
            )}

            {error && (
              <p role="alert" className="rounded-[10px] border border-border-error-default bg-background-secondary-default px-3 py-2.5 text-[12px] text-text-error-primary">
                {error}
              </p>
            )}

            <div className="flex gap-2 pt-1">
              <BuiButton type="button" onClick={() => onOpenChange(false)} variant="secondary" size="medium" disabled={submitting} className="flex-1">
                Cancel
              </BuiButton>
              {peekTarget && (
                <BuiButton
                  type="button"
                  variant="secondary"
                  size="medium"
                  leadingIcon={EyeIcon}
                  onClick={() => setPeeking(peekTarget)}
                  disabled={submitting}
                  className="flex-1"
                >
                  Peek
                </BuiButton>
              )}
              <BuiButton
                type="submit"
                variant="primary"
                size="medium"
                disabled={submitting || !target}
                aria-busy={submitting}
                className="flex-[2]"
              >
                {submitting ? <SpinnerGlyph size="xs" /> : <AppIcon icon={Building2Icon} className="size-3.5" />}
                {submitting ? "Adding to queue…" : primaryLabel}
              </BuiButton>
            </div>
          </form>
        </div>
        <RepoPeekDialog
          repo={peeking}
          onOpenChange={(next) => !next && setPeeking(null)}
          onBuild={(url) => build(url)}
        />
      </DialogContent>
    </Dialog>
  )
}

function DetectionLine({
  kind,
  value,
  searching,
  githubQuery,
  correctedQuery,
  total,
}: {
  kind: InputKind
  value: string
  searching: boolean
  githubQuery?: string
  correctedQuery?: string
  total?: number
}) {
  if (kind === "empty") return null
  const text =
    kind === "repo"
      ? `GitHub repository · ${repoLabel(value)}`
      : kind === "folder"
        ? "Folder on this computer"
        : searching
          ? "Searching GitHub…"
          : correctedQuery
            ? `Showing results for “${correctedQuery}”`
            : total !== undefined
              ? `${numberFormat.format(total)} matches on GitHub, ranked by your words`
            : "Search GitHub"
  const icon = kind === "folder" ? FolderOpenIcon : kind === "search" ? SearchIcon : GitBranchIcon
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-0.5 text-[11.5px] text-text-tertiary">
      <span className="flex items-center gap-1.5 text-text-secondary">
        {searching ? <SpinnerGlyph size="xs" /> : <AppIcon icon={icon} className="size-3" />}
        {text}
      </span>
      {kind === "search" && githubQuery && !searching && (
        <code className="min-w-0 truncate font-mono text-[10.5px] text-text-tertiary" title={githubQuery}>
          {githubQuery}
        </code>
      )}
    </div>
  )
}

function SuggestionChip({
  icon,
  onClick,
  children,
}: {
  icon: typeof SearchIcon
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <BuiButton type="button" variant="secondary" size="xs" leadingIcon={icon} onClick={onClick} className="rounded-full font-normal">
      {children}
    </BuiButton>
  )
}

function SearchResults({
  loading,
  error,
  tooShort,
  hits,
  selected,
  onSelect,
  onBuild,
  onPeek,
}: {
  loading: boolean
  error: string | null
  tooShort: boolean
  hits: RepoSearchHit[]
  selected: RepoSearchHit | null
  onSelect: (hit: RepoSearchHit) => void
  onBuild: (hit: RepoSearchHit) => void
  onPeek: (hit: RepoSearchHit) => void
}) {
  if (tooShort) return <p className="px-0.5 text-[12px] text-text-tertiary">Keep typing to search GitHub…</p>
  if (error) return <p className="px-0.5 text-[12px] text-text-error-primary">{error.replace(/ \(-?\d+\)$/, "")}</p>
  if (loading) {
    return (
      <div className="space-y-1.5">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-[58px] animate-pulse rounded-[10px] bg-background-secondary-default" />
        ))}
      </div>
    )
  }
  if (hits.length === 0) return <p className="px-0.5 text-[12px] text-text-tertiary">No repositories match. Try other words.</p>
  return (
    <ul role="listbox" aria-label="Matching repositories" className="scroll-thin max-h-[300px] space-y-1 overflow-y-auto pr-0.5">
      {hits.map((hit) => {
        const isSelected = selected?.fullName === hit.fullName
        const [owner, name] = hit.fullName.split("/")
        return (
          <li key={hit.fullName} role="option" aria-selected={isSelected} className="group relative">
            <button
              type="button"
              onClick={() => onSelect(hit)}
              onDoubleClick={() => onBuild(hit)}
              className={cx(
                "flex w-full cursor-pointer items-start gap-2.5 rounded-[10px] border px-2.5 py-2 text-left transition-colors",
                isSelected
                  ? "border-border-button-hover bg-background-tertiary-default"
                  : "border-transparent hover:bg-background-secondary-default",
              )}
            >
              {hit.ownerAvatar ? (
                <img src={hit.ownerAvatar} alt="" className="mt-0.5 size-6 shrink-0 rounded-[6px] border border-border-button-default" />
              ) : (
                <span className="mt-0.5 size-6 shrink-0 rounded-[6px] bg-background-secondary-default" />
              )}
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="min-w-0 truncate text-[13px]">
                    <span className="text-text-tertiary">{owner}/</span>
                    <span className="font-semibold text-text-primary">{name}</span>
                  </span>
                  <span className="ml-auto flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-text-tertiary">
                    <AppIcon icon={StarIcon} className="size-3" />
                    {numberFormat.format(hit.stars)}
                  </span>
                </span>
                {hit.description && (
                  <span className="mt-0.5 line-clamp-1 block text-[12px] text-text-secondary">{hit.description}</span>
                )}
                <span className="mt-1 flex flex-wrap items-center gap-1 text-[10.5px] text-text-tertiary">
                  {hit.language && (
                    <span className="mr-1 flex items-center gap-1">
                      <LanguageIcon language={hit.language} className="!size-3" />
                      {hit.language}
                    </span>
                  )}
                  {hit.matched.map((word) => (
                    <Chip key={word} variant="caption" color="neutral" className="py-0 text-[10.5px]">
                      {word}
                    </Chip>
                  ))}
                </span>
              </span>
            </button>
            <BuiButton
              type="button"
              variant="secondary"
              size="xs"
              leadingIcon={EyeIcon}
              onClick={() => onPeek(hit)}
              aria-label={`Peek at ${hit.fullName}`}
              className="absolute right-2 bottom-2 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
            >
              Peek
            </BuiButton>
          </li>
        )
      })}
    </ul>
  )
}

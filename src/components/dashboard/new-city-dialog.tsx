"use client"

import { useEffect, useState } from "react"
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query"
import type { Key } from "react-aria-components"
import { Button } from "@/components/base/buttons/button"
import { CommandPalette, CommandPaletteItem, CommandPaletteSection } from "@/components/base/command-palette/command-palette"
import { Switch } from "@/components/base/switch/switch"
import { FileIcon, LanguageIcon } from "@/components/city/file-icons"
import { ProjectIcon } from "@/components/project-icon"
import { useRepoFolder } from "@/components/use-repo-folder"
import { FolderOpenIcon, GithubIcon, PlusIcon, SearchIcon } from "@/components/ui/icons"
import { formatBytes } from "@/lib/format-bytes"
import { browseLocalDir, enqueueAnalysis, estimateFolderSize, searchGithubRepos, toOwnerRepo, type BrowseEntry } from "@/lib/tauri"
import { detectInput, matchFolders, shortPath, splitPath, startFolders } from "./new-city"
import { compact, errorText, PreviewHead, RepoPreview, useRepoPeek } from "./repo-preview"

const WELL_KNOWN = ["vercel/next.js", "pmndrs/zustand", "trpc/trpc", "shadcn-ui/ui"]
const ICONS = { empty: PlusIcon, repo: GithubIcon, folder: FolderOpenIcon, search: SearchIcon }
const GITIGNORE_KEY = "codecity:respect-gitignore"

/** `value` once it has stood still for `ms`; at once without a wait. */
function useSettled(value: string, ms: number): string {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), ms)
    return () => window.clearTimeout(timer)
  }, [value, ms])
  return ms ? settled : value
}

const useFolder = (path: string | undefined, enabled: boolean) =>
  useQuery({
    queryKey: ["folder", path ?? ""],
    enabled,
    staleTime: 1000 * 30,
    retry: false,
    placeholderData: keepPreviousData,
    queryFn: () => browseLocalDir(path),
  })

/** A folder to pick. Its id is the text that shows it: a plain folder opens, a repository is ready to build. */
function FolderRow({ folder, home }: { folder: BrowseEntry; home?: string }) {
  const path = shortPath(folder.path, home)
  return (
    <CommandPaletteItem
      id={folder.isRepo ? path : `${path}/`}
      textValue={folder.name}
      leading={
        folder.isRepo ? (
          <ProjectIcon name={folder.name} repoUrl={folder.path} className="size-6" />
        ) : (
          <span className="flex size-6 shrink-0 items-center justify-center">
            <FileIcon name={folder.name} folder className="size-[18px]" />
          </span>
        )
      }
    >
      <span className="truncate">{folder.name}</span>
    </CommandPaletteItem>
  )
}

/** A folder before it is a city: where it is and how much is in it. */
function FolderPreview({ path }: { path: string }) {
  const { data, error } = useQuery({
    queryKey: ["folder-size", path],
    staleTime: 1000 * 60,
    retry: false,
    queryFn: () => estimateFolderSize(path),
  })
  return (
    <PreviewHead
      icon={<FileIcon name={splitPath(path).name} folder className="mt-1 size-10 shrink-0" />}
      name={splitPath(path).name || path}
      about={path}
    >
      {data && (
        <>
          <span>
            {data.capped && "More than "}
            {data.fileCount.toLocaleString("en-US")} files
          </span>
          <span>
            {data.capped && "over "}
            {formatBytes(data.totalBytes)}
          </span>
        </>
      )}
      {(data?.reason || error) && <span className="basis-full">{data?.reason ?? errorText(error)}</span>}
    </PreviewHead>
  )
}

/** Where the copy of a GitHub repository will be saved. */
function SaveIn({ isDisabled }: { isDisabled: boolean }) {
  const { folder, problem, choose } = useRepoFolder()
  if (!folder) return null
  return (
    <div className="flex shrink-0 items-center gap-2 px-6 pt-4 text-[13px] text-text-secondary">
      <span className="shrink-0">Save in</span>
      <span className="min-w-0 truncate" title={folder.path}>{folder.isDefault ? "the app's own folder" : folder.path}</span>
      <Button variant="quiet" size="xs" disabled={isDisabled} onClick={() => void choose()}>Change</Button>
      {problem && <p role="alert" className="min-w-0 flex-1 text-(--sev-high)">{problem}</p>}
    </div>
  )
}

/**
 * Starts a city. What is typed says what it is made from: words find folders and GitHub
 * repositories, a path walks through the folders, and a repository or a folder is shown before it
 * is built.
 */
export function NewCityDialog({
  open,
  onOpenChange,
  initialInput = "",
  onBuilt,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialInput?: string
  onBuilt?: (projectId: string) => void
}) {
  const queryClient = useQueryClient()
  const [value, setValue] = useState(initialInput)
  /** The texts before each pick, to go back to. */
  const [trail, setTrail] = useState<string[]>([])
  const [typing, setTyping] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [respectGitignore, setRespectGitignore] = useState(
    () => typeof window === "undefined" || window.localStorage.getItem(GITIGNORE_KEY) !== "0",
  )

  useEffect(() => {
    if (!open) return
    show(initialInput, [])
  }, [open, initialInput])

  /** Shows a text that was picked, not typed. */
  function show(next: string, before: string[]) {
    setValue(next)
    setTrail(before)
    setTyping(false)
    setError(null)
  }

  const text = value.trim()
  const kind = detectInput(value)

  const start = useFolder(undefined, open)
  const home = start.data?.home
  const typed = splitPath(text)
  const listing = useFolder(typed.dir, open && kind === "folder")
  const folders = listing.isError ? [] : matchFolders(listing.data?.entries ?? [], typed.name)
  // A folder is ready once its whole name is there. One that cannot be listed is left to the import.
  const folderReady =
    kind === "folder" &&
    typed.name !== "" &&
    (listing.isError || (!listing.isPlaceholderData && folders.some(({ name }) => name.toLowerCase() === typed.name.toLowerCase())))

  const words = useSettled(kind === "search" ? text : "", 450)
  const search = useQuery({
    queryKey: ["github-search", words],
    enabled: open && kind === "search" && words.length >= 3,
    staleTime: 1000 * 60 * 5,
    retry: false,
    placeholderData: keepPreviousData,
    queryFn: () => searchGithubRepos(words),
  })
  const searching = kind === "search" && text.length >= 3 && (search.isFetching || words !== text)

  const repo = useSettled(kind === "repo" ? toOwnerRepo(text) : "", typing ? 350 : 0)
  const peek = useRepoPeek(open && kind === "repo" ? repo : "")

  const ready = kind === "repo" ? repo !== "" : folderReady

  function onAction(key: Key): false {
    show(String(key), [...trail, value])
    return false
  }

  async function build() {
    if (submitting) return
    setSubmitting(true)
    setError(null)
    try {
      window.localStorage.setItem(GITIGNORE_KEY, respectGitignore ? "1" : "0")
      const { projectId } = await enqueueAnalysis(text, { respectGitignore })
      await queryClient.invalidateQueries({ queryKey: ["projects"] })
      onOpenChange(false)
      onBuilt?.(projectId)
    } catch (err) {
      setError(errorText(err) || "Could not start the city")
    } finally {
      setSubmitting(false)
    }
  }

  const near = kind === "search" ? matchFolders(start.data?.entries ?? [], text).slice(0, 4) : []
  const hits = kind === "search" && text.length >= 3 ? (search.data?.hits ?? []) : []

  return (
    <CommandPalette
      isOpen={open}
      onOpenChange={onOpenChange}
      aria-label="New city"
      placeholder="GitHub link, folder, or words to search for"
      icon={ICONS[kind]}
      inputValue={value}
      onInputChange={(next) => {
        setValue(next)
        setTyping(true)
        setError(null)
        if (!next) setTrail([])
      }}
      onAction={onAction}
      onBack={trail.length ? () => show(trail[trail.length - 1], trail.slice(0, -1)) : undefined}
      isLoading={submitting || searching || peek.isFetching || (kind === "folder" && listing.isFetching)}
      onSubmit={() => void build()}
      panel={ready && (
        <>
          {kind === "repo" ? <RepoPreview name={repo} /> : <FolderPreview path={text} />}
          {kind === "repo" && <SaveIn isDisabled={submitting} />}
          <div className="flex shrink-0 items-center gap-4 px-6 py-4">
            <Switch isSelected={respectGitignore} onChange={setRespectGitignore} isDisabled={submitting} className="flex-row-reverse gap-2.5 text-[13px] text-text-secondary">
              <span title="Turn off to include gitignored files. Heavy folders like node_modules stay skipped.">Respect .gitignore</span>
            </Switch>
            {error && <p role="alert" className="min-w-0 flex-1 text-[13px] text-(--sev-high)">{error}</p>}
            <Button disabled={submitting} aria-busy={submitting} onClick={() => void build()} className="ml-auto px-4">
              {submitting ? "Adding to queue" : "Build city"}
            </Button>
          </div>
        </>
      )}
      emptyState={
        kind === "repo" || searching || listing.isLoading ? "Looking…"
        : kind === "folder" ? (listing.isError ? errorText(listing.error) : "No folder with that name here")
        : search.isError ? errorText(search.error)
        : text.length < 3 ? "Keep typing to search GitHub"
        : `Nothing matches “${text}”`
      }
    >
      {kind === "empty" && start.data ? (
        <CommandPaletteSection title="In your home folder">
          {startFolders(start.data.entries).slice(0, 5).map((folder) => (
            <FolderRow key={folder.path} folder={folder} home={home} />
          ))}
          <CommandPaletteItem id="~/" textValue="Another folder" leading={<span className="size-6 shrink-0" />}>
            <span className="text-text-secondary">Another folder</span>
          </CommandPaletteItem>
        </CommandPaletteSection>
      ) : null}
      {kind === "empty" ? (
        <CommandPaletteSection title="On GitHub">
          {WELL_KNOWN.map((name) => (
            <CommandPaletteItem key={name} id={name} textValue={name} leading={<ProjectIcon name={name} imageUrl={`https://github.com/${name.split("/")[0]}.png?size=64`} className="size-6" />}>
              <span className="truncate">
                <span className="text-text-tertiary">{name.split("/")[0]}/</span>
                {name.split("/")[1]}
              </span>
            </CommandPaletteItem>
          ))}
        </CommandPaletteSection>
      ) : null}

      {kind === "folder" && (folders.length > 0 || (listing.isSuccess && !typed.name)) ? (
        <CommandPaletteSection title={`In ${typed.dir.replace(/(.)\/$/, "$1")}`}>
          {!typed.name && typed.dir !== "~/" ? (
            <CommandPaletteItem id={typed.dir.slice(0, -1)} textValue="All of it" leading={<span className="size-6 shrink-0" />}>
              <span className="text-text-secondary">All of {splitPath(typed.dir.slice(0, -1)).name} as one city</span>
            </CommandPaletteItem>
          ) : null}
          {folders.map((folder) => (
            <FolderRow key={folder.path} folder={folder} home={home} />
          ))}
        </CommandPaletteSection>
      ) : null}

      {near.length > 0 ? (
        <CommandPaletteSection title="In your home folder">
          {near.map((folder) => (
            <FolderRow key={folder.path} folder={folder} home={home} />
          ))}
        </CommandPaletteSection>
      ) : null}
      {hits.length > 0 ? (
        <CommandPaletteSection title={search.data?.correctedQuery ? `On GitHub, for “${search.data.correctedQuery}”` : "On GitHub"}>
          {hits.map((hit) => (
            <CommandPaletteItem
              key={hit.fullName}
              id={hit.fullName}
              textValue={hit.fullName}
              leading={<ProjectIcon name={hit.fullName} imageUrl={hit.ownerAvatar ?? undefined} className="mt-0.5 size-6 self-start" />}
              trailing={`${compact.format(hit.stars)} stars`}
              className="py-2"
            >
              <span className="flex min-w-0 flex-col">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate">
                    <span className="text-text-tertiary">{hit.fullName.split("/")[0]}/</span>
                    {hit.fullName.split("/")[1]}
                  </span>
                  {hit.language && <LanguageIcon language={hit.language} className="!size-3.5 shrink-0" />}
                </span>
                {hit.description && <span className="truncate text-[13px] text-text-secondary">{hit.description}</span>}
              </span>
            </CommandPaletteItem>
          ))}
        </CommandPaletteSection>
      ) : null}
    </CommandPalette>
  )
}

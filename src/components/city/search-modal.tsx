"use client"

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import type { Key } from "react-aria-components"
import {
  CommandPalette,
  CommandPaletteItem,
  CommandPaletteSection,
} from "@/components/base/command-palette/command-palette"
import { Button } from "@/components/base/buttons/button"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { FileIcon } from "@/components/city/file-icons"
import { groupByFile, markMatch } from "@/components/city/search-rows"
import {
  searchWorkspace,
  type ContentSearchHit,
  type FileSearchHit,
  type WorkspaceSearchMode,
  type WorkspaceSearchResult,
} from "@/lib/tauri"

export interface SearchModalProps {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  /** Project repoUrl (for analyzed projects): passed to Rust `files.search`. */
  repoUrl?: string
  /** Local directory rootPath (for `/browse`): passed to Rust `files.search`. */
  rootPath?: string
  /** Workspace display name for placeholder. */
  workspaceName?: string
  /** Open/recent relative file paths shown when the query is empty. */
  recentPaths?: string[]
  /** Called when a file or content match is selected (`line` is 1-based). */
  onSelectFile: (relativePath: string, line?: number) => void
  /** Called when a folder match is selected. */
  onSelectFolder?: (relativePath: string) => void
}

function splitPath(relPath: string): { name: string; dir: string } {
  const idx = relPath.lastIndexOf("/")
  if (idx === -1) return { name: relPath, dir: "" }
  return { name: relPath.slice(idx + 1), dir: relPath.slice(0, idx) }
}

const SCOPES: { id: WorkspaceSearchMode; label: string }[] = [
  { id: "all", label: "All" },
  { id: "files", label: "File names" },
  { id: "content", label: "Content" },
]

/** How many files and folders show next to the matches inside files. */
const FEW_FILES = 6
const FEW_FOLDERS = 3
const ALL_FILES = "all-files"

const mark = "rounded-[4px] bg-(--selected) text-text-primary"

/** A file or a folder: its name with the typed letters marked, and where it is. */
function PathRow({ id, path, name, dir, folder, query = "", caseSensitive = false }: {
  id: string
  path: string
  name: string
  dir: string
  folder?: boolean
  query?: string
  caseSensitive?: boolean
}): ReactNode {
  const [before, match, after] = markMatch(name, query, caseSensitive)
  return (
    <CommandPaletteItem id={id} textValue={path} leading={<FileIcon name={name} folder={folder} className="size-[18px] shrink-0" />}>
      <span className="shrink-0 truncate">
        {before}
        {match && <mark className={mark}>{match}</mark>}
        {after}
      </span>
      {/* A long path keeps its end, which is what tells two files apart. */}
      <span className="min-w-0 truncate text-[13px] text-text-tertiary [direction:rtl]"><bdi>{dir}</bdi></span>
    </CommandPaletteItem>
  )
}

export function SearchModal({
  isOpen,
  onOpenChange,
  repoUrl,
  rootPath,
  workspaceName,
  recentPaths = [],
  onSelectFile,
  onSelectFolder,
}: SearchModalProps) {
  const [query, setQuery] = useState("")
  const [mode, setMode] = useState<WorkspaceSearchMode>("all")
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<WorkspaceSearchResult | null>(null)

  const reqIdRef = useRef(0)

  const uniqueRecent = useMemo(
    () => Array.from(new Set(recentPaths)).slice(0, 12),
    [recentPaths],
  )

  useEffect(() => {
    setResult(null)
    setError(null)
  }, [repoUrl, rootPath])

  useEffect(() => {
    if (!isOpen) return
    const trimmed = query.trim()
    if (!trimmed) {
      reqIdRef.current += 1
      setLoading(false)
      setError(null)
      setResult(null)
      return
    }
    if (!repoUrl && !rootPath) {
      setError("No workspace folder available to search.")
      setLoading(false)
      return
    }

    const reqId = ++reqIdRef.current
    setLoading(true)
    setError(null)

    const timer = window.setTimeout(() => {
      searchWorkspace({
        repoUrl,
        rootPath,
        query: trimmed,
        mode,
        maxFiles: mode === "files" ? 45 : 25,
        maxContent: mode === "content" ? 60 : 30,
        caseSensitive,
      })
        .then((res) => {
          if (reqId !== reqIdRef.current) return
          setResult(res)
          setLoading(false)
        })
        .catch((err) => {
          if (reqId !== reqIdRef.current) return
          setError(err instanceof Error ? err.message : String(err))
          setResult(null)
          setLoading(false)
        })
    }, 100)

    return () => window.clearTimeout(timer)
  }, [isOpen, query, mode, caseSensitive, repoUrl, rootPath])

  const trimmedQuery = query.trim()
  const folders: FileSearchHit[] = trimmedQuery ? (result?.folders ?? []) : []
  const files: FileSearchHit[] = trimmedQuery ? (result?.files ?? []) : []
  const content: ContentSearchHit[] = useMemo(() => (trimmedQuery ? (result?.content ?? []) : []), [trimmedQuery, result])

  const few = mode === "all" && content.length > 0
  const shownFiles = few ? files.slice(0, FEW_FILES) : files
  const shownFolders = few ? folders.slice(0, FEW_FOLDERS) : folders
  const contentByFile = useMemo(() => groupByFile(content), [content])

  /** A row's id says what it opens: `file:path`, `folder:path` or `line:12:path`. */
  const handleAction = useCallback(
    (key: Key) => {
      if (key === ALL_FILES) {
        setMode("files")
        return false
      }
      const [, kind, line, path] = /^(file|folder|line):(?:(\d+):)?([^]*)$/.exec(String(key)) ?? []
      if (kind === "folder") onSelectFolder?.(path)
      else if (kind) onSelectFile(path, line ? Number(line) : undefined)
    },
    [onSelectFile, onSelectFolder],
  )

  const placeholder = workspaceName
    ? `Search ${workspaceName}`
    : "Search files and what is in them"

  const toolbar = (
    <div className="flex items-center gap-1">
      <SegmentedControl
        aria-label="Search in"
        selectedKeys={new Set([mode])}
        onSelectionChange={(keys) => {
          const next = Array.from(keys)[0] as WorkspaceSearchMode | undefined
          if (next) setMode(next)
          // Keep focus in the search input so typing & Backspace always edit the query
          requestAnimationFrame(() => {
            const input = document.querySelector<HTMLInputElement>('[role="dialog"][aria-label="Search workspace"] input')
            input?.focus()
          })
        }}
      >
        {SCOPES.map(({ id, label }) => (
          <SegmentedControlItem key={id} id={id} className="h-7 px-3 text-[13px]">
            {label}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <Button
        variant="quiet"
        size="small"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setCaseSensitive((v) => !v)}
        title={caseSensitive ? "Upper and lower case count. Click to ignore them" : "Match upper and lower case"}
        aria-label="Match case"
        aria-pressed={caseSensitive}
      >
        Aa
      </Button>
    </div>
  )

  const emptyState = error ? (
    <span className="text-(--sev-high)">{error}</span>
  ) : loading ? (
    "Searching…"
  ) : trimmedQuery ? (
    <span>Nothing matches &ldquo;{trimmedQuery}&rdquo;</span>
  ) : (
    "Type a file name, or words inside a file"
  )

  return (
    <CommandPalette
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      shortcut="k"
      aria-label="Search workspace"
      placeholder={placeholder}
      inputValue={query}
      onInputChange={setQuery}
      isLoading={loading}
      toolbar={toolbar}
      onAction={handleAction}
      emptyState={emptyState}
    >
      {!trimmedQuery && uniqueRecent.length > 0 ? (
        <CommandPaletteSection title="Open files">
          {uniqueRecent.map((path) => (
            <PathRow key={path} id={`file:${path}`} path={path} {...splitPath(path)} />
          ))}
        </CommandPaletteSection>
      ) : null}

      {files.length > 0 ? (
        <CommandPaletteSection title="Files">
          {shownFiles.map((hit) => (
            <PathRow key={hit.path} id={`file:${hit.path}`} {...hit} query={trimmedQuery} caseSensitive={caseSensitive} />
          ))}
          {shownFiles.length < files.length ? (
            <CommandPaletteItem id={ALL_FILES} textValue="Show all files" leading={<span className="size-[18px] shrink-0" />}>
              <span className="text-text-secondary">
                Show all {files.length}
                {result?.truncated && "+"} files
              </span>
            </CommandPaletteItem>
          ) : null}
        </CommandPaletteSection>
      ) : null}

      {folders.length > 0 ? (
        <CommandPaletteSection title="Folders">
          {shownFolders.map((hit) => (
            <PathRow key={hit.path} id={`folder:${hit.path}`} folder {...hit} query={trimmedQuery} caseSensitive={caseSensitive} />
          ))}
        </CommandPaletteSection>
      ) : null}

      {contentByFile.map(({ path, name, dir, hits }) => (
        <CommandPaletteSection
          key={path}
          title={
            <span className="flex items-center gap-3">
              <FileIcon name={name} className="size-[18px] shrink-0" />
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="shrink-0 text-text-secondary">{name}</span>
                <span className="truncate">{dir}</span>
              </span>
            </span>
          }
        >
          {hits.map((hit) => (
            <CommandPaletteItem
              key={hit.line}
              id={`line:${hit.line}:${path}`}
              textValue={`${path}:${hit.line} ${hit.before}${hit.matched}${hit.after}`}
              className="min-h-8 py-1"
            >
              <span className="w-[42px] shrink-0 text-right text-[12px] tabular-nums text-text-tertiary">{hit.line}</span>
              <span className="min-w-0 truncate whitespace-pre font-mono text-[12.5px] text-text-secondary">
                {hit.before.trimStart()}
                {hit.matched && <mark className={mark}>{hit.matched}</mark>}
                {hit.after}
              </span>
            </CommandPaletteItem>
          ))}
        </CommandPaletteSection>
      ))}
    </CommandPalette>
  )
}

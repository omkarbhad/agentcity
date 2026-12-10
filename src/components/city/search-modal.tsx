"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { Key } from "react-aria-components"
import {
  CommandPalette,
  CommandPaletteItem,
  CommandPaletteSection,
} from "@/components/base/command-palette/command-palette"
import { Kbd } from "@/components/base/kbd/kbd"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { FileIcon } from "@/components/city/file-icons"
import { AppIcon } from "@/components/ui/app-icon"
import {
  ClockIcon,
  FileCodeIcon,
  FileSearchIcon,
  FileTextIcon,
  FolderIcon,
  SearchIcon,
} from "@/components/ui/icons"
import {
  searchWorkspace,
  type ContentSearchHit,
  type FileSearchHit,
  type WorkspaceSearchMode,
  type WorkspaceSearchResult,
} from "@/lib/tauri"
import { cx } from "@/utils/cx"

export interface SearchModalProps {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  /** Project repoUrl (for analyzed projects) — passed to Rust `files.search`. */
  repoUrl?: string
  /** Local directory rootPath (for `/browse`) — passed to Rust `files.search`. */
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
  const content: ContentSearchHit[] = trimmedQuery ? (result?.content ?? []) : []

  const actionMap = useMemo(() => {
    const map = new Map<string, { kind: "file" | "folder"; path: string; line?: number }>()
    uniqueRecent.forEach((p, idx) => {
      map.set(`recent:${idx}:${p}`, { kind: "file", path: p })
    })
    folders.forEach((f, idx) => {
      map.set(`folder:${idx}:${f.path}`, { kind: "folder", path: f.path })
    })
    files.forEach((f, idx) => {
      map.set(`file:${idx}:${f.path}`, { kind: "file", path: f.path })
    })
    content.forEach((c, idx) => {
      map.set(`content:${idx}:${c.path}:${c.line}`, {
        kind: "file",
        path: c.path,
        line: c.line,
      })
    })
    return map
  }, [uniqueRecent, folders, files, content])

  const handleAction = useCallback(
    (key: Key) => {
      const target = actionMap.get(String(key))
      if (!target) return
      if (target.kind === "folder") {
        onSelectFolder?.(target.path)
      } else {
        onSelectFile(target.path, target.line)
      }
    },
    [actionMap, onSelectFile, onSelectFolder],
  )

  const placeholder = workspaceName
    ? `Search folders, files & content in ${workspaceName}…`
    : "Search folders, files & content…"

  const statsText = useMemo(() => {
    if (!trimmedQuery || !result) return null
    const parts: string[] = []
    if (mode !== "content") {
      if ((result.folders?.length ?? 0) > 0) parts.push(`${result.folders?.length} folders`)
      parts.push(`${result.files.length} files`)
    }
    if (mode !== "files") parts.push(`${result.content.length} matches`)
    parts.push(`${result.elapsedMs}ms`)
    return parts.join(" · ")
  }, [trimmedQuery, result, mode])

  const subHeader = (
    <div className="flex items-center justify-between gap-2">
      <div className="flex items-center gap-1.5">
        <SegmentedControl
          aria-label="Search scope"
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
          className="h-7 p-0.5 text-[11.5px]"
        >
          <SegmentedControlItem id="all" className="gap-1 px-2 py-0.5 text-[11.5px]">
            <AppIcon icon={SearchIcon} className="size-3.5" />
            All
          </SegmentedControlItem>
          <SegmentedControlItem id="files" className="gap-1 px-2 py-0.5 text-[11.5px]">
            <AppIcon icon={FileCodeIcon} className="size-3.5" />
            Files
          </SegmentedControlItem>
          <SegmentedControlItem id="content" className="gap-1 px-2 py-0.5 text-[11.5px]">
            <AppIcon icon={FileTextIcon} className="size-3.5" />
            Content
          </SegmentedControlItem>
        </SegmentedControl>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setCaseSensitive((v) => !v)}
          title={caseSensitive ? "Case-sensitive (on)" : "Case-sensitive (off)"}
          aria-pressed={caseSensitive}
          className={cx(
            "flex h-6 items-center justify-center rounded-md border px-1.5 text-[11px] font-medium transition-colors",
            caseSensitive
              ? "border-primary/40 bg-primary/12 text-primary"
              : "border-transparent text-text-tertiary hover:bg-background-tertiary-default hover:text-text-primary",
          )}
        >
          Aa
        </button>
      </div>
      {statsText ? (
        <span className="truncate text-[11px] tabular-nums text-text-tertiary">
          {statsText}
          {result?.truncated ? "+" : ""}
        </span>
      ) : null}
    </div>
  )

  const emptyState = error ? (
    <span className="text-(--sev-high)">{error}</span>
  ) : loading ? (
    <span className="flex items-center gap-2">
      <SpinnerGlyph size="xs" />
      Searching…
    </span>
  ) : trimmedQuery ? (
    <span className="flex flex-col items-center gap-1.5">
      <AppIcon icon={SearchIcon} className="size-5 text-text-tertiary/60" />
      <span>No matches for &ldquo;{trimmedQuery}&rdquo;</span>
    </span>
  ) : (
    <span className="flex flex-col items-center gap-1.5">
      <AppIcon icon={SearchIcon} className="size-5 text-text-tertiary/60" />
      <span>Type to search file names and content</span>
    </span>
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
      filter={null}
      isLoading={loading}
      subHeader={subHeader}
      modalClassName="max-w-[620px] max-h-[min(560px,78vh)]"
      onAction={handleAction}
      emptyState={emptyState}
      footer={
        <>
          <span className="flex items-center gap-1.5">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            Navigate
          </span>
          <span className="flex items-center gap-3">
            <span className="flex items-center gap-1.5">
              <Kbd>↵</Kbd>
              Open
            </span>
            <span className="flex items-center gap-1.5">
              <Kbd>Esc</Kbd>
              Close
            </span>
          </span>
        </>
      }
    >
      {!trimmedQuery && uniqueRecent.length > 0 ? (
        <CommandPaletteSection
          title={
            <span className="flex items-center gap-1.5">
              <AppIcon icon={ClockIcon} className="size-3.5" />
              Open tabs
            </span>
          }
        >
          {uniqueRecent.map((relPath, idx) => {
            const { name, dir } = splitPath(relPath)
            return (
              <CommandPaletteItem
                key={`recent:${idx}:${relPath}`}
                id={`recent:${idx}:${relPath}`}
                textValue={relPath}
                leading={<FileIcon name={name} className="size-4 shrink-0" />}
                description={dir || undefined}
              >
                <span className="truncate">{name}</span>
              </CommandPaletteItem>
            )
          })}
        </CommandPaletteSection>
      ) : null}

      {folders.length > 0 ? (
        <CommandPaletteSection
          title={
            <span className="flex items-center gap-1.5">
              <AppIcon icon={FolderIcon} className="size-3.5" />
              Folders ({folders.length})
            </span>
          }
        >
          {folders.map((hit, idx) => (
            <CommandPaletteItem
              key={`folder:${idx}:${hit.path}`}
              id={`folder:${idx}:${hit.path}`}
              textValue={hit.path}
              leading={<FileIcon name={hit.name} folder className="size-4 shrink-0" />}
              description={hit.dir || undefined}
            >
              <span className="truncate">{hit.name}</span>
            </CommandPaletteItem>
          ))}
        </CommandPaletteSection>
      ) : null}

      {files.length > 0 ? (
        <CommandPaletteSection
          title={
            <span className="flex items-center gap-1.5">
              <AppIcon icon={FileCodeIcon} className="size-3.5" />
              Files ({files.length})
            </span>
          }
        >
          {files.map((hit, idx) => (
            <CommandPaletteItem
              key={`file:${idx}:${hit.path}`}
              id={`file:${idx}:${hit.path}`}
              textValue={hit.path}
              leading={<FileIcon name={hit.name} className="size-4 shrink-0" />}
              description={hit.dir || undefined}
            >
              <span className="truncate">{hit.name}</span>
            </CommandPaletteItem>
          ))}
        </CommandPaletteSection>
      ) : null}

      {content.length > 0 ? (
        <CommandPaletteSection
          title={
            <span className="flex items-center gap-1.5">
              <AppIcon icon={FileSearchIcon} className="size-3.5" />
              Matches in files ({content.length})
            </span>
          }
        >
          {content.map((hit, idx) => (
            <CommandPaletteItem
              key={`content:${idx}:${hit.path}:${hit.line}`}
              id={`content:${idx}:${hit.path}:${hit.line}`}
              textValue={`${hit.path}:${hit.line} ${hit.before}${hit.matched}${hit.after}`}
              leading={<FileIcon name={hit.name} className="mt-0.5 size-4 shrink-0 self-start" />}
              className="items-start py-2"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex min-w-0 items-baseline gap-1.5">
                  <span className="truncate text-[12.5px] font-medium text-text-primary">
                    {hit.name}
                  </span>
                  <span className="shrink-0 text-[11px] tabular-nums text-primary">
                    :{hit.line}
                  </span>
                  {hit.dir ? (
                    <span className="min-w-0 truncate text-[11px] text-text-tertiary">
                      {hit.dir}
                    </span>
                  ) : null}
                </div>
                <div className="truncate text-[11.5px] leading-snug text-text-secondary">
                  <span>{hit.before}</span>
                  {hit.matched ? (
                    <mark className="rounded-[3px] bg-primary/18 px-0.5 text-text-primary">
                      {hit.matched}
                    </mark>
                  ) : null}
                  <span>{hit.after}</span>
                </div>
              </div>
            </CommandPaletteItem>
          ))}
        </CommandPaletteSection>
      ) : null}
    </CommandPalette>
  )
}

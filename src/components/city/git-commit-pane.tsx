"use client"

import { useEffect, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { pathInProject } from "@/lib/git-changes"
import { gitCommitDetail, type GitChange, type GitRepo } from "@/lib/tauri"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { CheckIcon, CopyIcon } from "@/components/ui/icons"
import { FILE_ROW_HEIGHT, GitFileRow } from "./git-files"
import { useCityStore } from "./use-city-store"
import { ViewerMessage } from "./viewer-bar"
import { VirtualList } from "./virtual-list"

/** One commit: its message and files, which also stand out in the city. */
export function GitCommitPane({
  repo,
  sha,
  cityPaths,
  onOpenDiff,
  onClose,
}: {
  repo: GitRepo
  sha: string
  /** The files that have a building. */
  cityPaths: ReadonlySet<string>
  /** Shows one file, or the whole commit. */
  onOpenDiff: (file: GitChange | null) => void
  onClose: () => void
}) {
  const setHighlightedFiles = useCityStore((s) => s.setHighlightedFiles)
  const [copied, setCopied] = useState(false)
  const { data: commit, error } = useQuery({
    queryKey: ["git-commit", repo.repoUrl, repo.dir, sha],
    queryFn: () => gitCommitDetail(repo, sha),
    staleTime: Infinity,
    retry: false,
  })

  useEffect(() => {
    if (!commit) return
    setHighlightedFiles(commit.files.map((file) => pathInProject(repo.dir, file.path)).filter((path) => cityPaths.has(path)))
    return () => setHighlightedFiles([])
  }, [commit, repo.dir, cityPaths, setHighlightedFiles])

  if (!commit) return <ViewerMessage error={Boolean(error)}>{error ? "This commit could not be read." : "Loading commit…"}</ViewerMessage>

  const [subject, ...body] = commit.message.split("\n")
  const text = body.join("\n").trim()
  const left = commit.totalFiles - commit.files.length

  return (
    <>
      <div className="flex shrink-0 flex-col gap-1.5 px-3 pb-2 pt-2.5">
        <div className="flex items-start gap-2">
          <h3 className="min-w-0 flex-1 break-words text-[12.5px] font-medium leading-[1.35] text-(--cream)">{subject}</h3>
          <CloseButton size="2xs" aria-label="Close commit" onClick={onClose} className="mt-px" />
        </div>
        {text && (
          <p className="scroll-thin max-h-20 overflow-y-auto whitespace-pre-wrap break-words text-[11.5px] leading-[1.45] text-(--cream-dark)">
            {text}
          </p>
        )}
        <p className="flex items-center gap-1.5 text-[11px] text-(--muted)">
          <span className="min-w-0 truncate">{commit.author}</span>
          <time dateTime={commit.date} className="shrink-0">
            {new Date(commit.date).toLocaleDateString(undefined, { dateStyle: "medium" })}
          </time>
        </p>
        <div className="flex items-center gap-1.5">
          <Button variant="secondary" size="xs" onClick={() => onOpenDiff(null)}>
            View changes
          </Button>
          <Button
            variant="quiet"
            size="xs"
            leadingIcon={copied ? CheckIcon : CopyIcon}
            title="Copy the full commit id"
            aria-label={`Copy commit id ${commit.sha}`}
            onClick={() =>
              void navigator.clipboard.writeText(commit.sha).then(() => {
                setCopied(true)
                window.setTimeout(() => setCopied(false), 1500)
              })
            }
          >
            <span className="font-mono font-normal">{commit.sha.slice(0, 7)}</span>
          </Button>
          <span className="ml-auto shrink-0 whitespace-nowrap text-[11px] tabular-nums text-(--muted)">
            {commit.totalFiles.toLocaleString()} {commit.totalFiles === 1 ? "file" : "files"}
          </span>
        </div>
      </div>
      <VirtualList
        aria-label="Files in this commit"
        count={commit.files.length}
        rowHeight={FILE_ROW_HEIGHT}
        resetKey={sha}
        className="flex-1 border-t border-(--border-pixel) px-1 py-1"
      >
        {(index) => {
          const file = commit.files[index]
          return <GitFileRow key={file.path} change={file} onOpen={() => onOpenDiff(file)} />
        }}
      </VirtualList>
      {left > 0 && <p className="shrink-0 px-3 py-1 text-[11px] text-(--muted)">And {left.toLocaleString()} more files</p>}
    </>
  )
}

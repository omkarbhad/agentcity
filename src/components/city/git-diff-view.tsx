"use client"

import { useState } from "react"
import dynamic from "next/dynamic"
import { useQuery } from "@tanstack/react-query"
import { changePaths, pathInProject, splitPath } from "@/lib/git-changes"
import { gitPatch } from "@/lib/tauri"
import { useHorizontalWheel } from "@/lib/use-horizontal-wheel"
import { Button } from "@/components/base/buttons/button"
import { cleanErrorMessage } from "./editor-utils"
import { useCityStore } from "./use-city-store"
import { useEditorStore, type GitDiff } from "./use-editor-store"
import { ViewerBarProvider, ViewerMessage } from "./viewer-bar"

const Loading = () => <ViewerMessage>Loading changes…</ViewerMessage>
const DiffViewer = dynamic(() => import("./diff-viewer").then((m) => m.DiffViewer), { ssr: false, loading: Loading })

/** Uncommitted files change while they are open. */
const POLL_MS = 3_000

/** The Git diff tab: a commit, or one file of a commit or of the uncommitted changes. */
export function GitDiffView({ diff }: { diff: GitDiff }) {
  const repoUrl = useCityStore((s) => s.repoUrl)
  const open = useEditorStore((s) => s.open)
  const [viewerBar, setViewerBar] = useState<HTMLDivElement | null>(null)
  useHorizontalWheel(viewerBar)
  const { dir, source, file, subject } = diff
  const isCommit = source.kind === "commit"
  const paths = file ? changePaths(file) : []
  const { data: patch, error } = useQuery({
    queryKey: ["git", repoUrl, dir, "patch", source, paths],
    queryFn: () => gitPatch({ repoUrl, dir }, source, paths),
    staleTime: isCommit ? Infinity : 0,
    refetchInterval: isCommit ? false : POLL_MS,
    retry: false,
  })

  const title = file ? splitPath(file.path).name : subject || "Commit"
  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-(--bg)">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-(--border-pixel) pl-3 pr-2">
        <h2 className="min-w-0 max-w-[38%] shrink truncate text-[13px] text-(--cream)" title={file?.path ?? subject}>
          {title}
        </h2>
        <span className="shrink-0 text-[12px] text-(--dim)">
          {source.kind === "commit" ? source.sha.slice(0, 7) : source.kind === "staged" ? "Staged" : "Not staged"}
        </span>
        <div ref={setViewerBar} className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" />
        {file && file.status !== "D" && (
          <Button variant="quiet" size="xs" className="shrink-0" onClick={() => open(pathInProject(dir, file.path))}>
            Open file
          </Button>
        )}
      </div>
      {patch?.truncated && (
        <p role="status" className="shrink-0 border-b border-(--border-pixel) px-3 py-1.5 text-[12px] text-(--muted)">
          These changes are too long to show in full. Open single files from the Git sidebar to see the rest.
        </p>
      )}
      <ViewerBarProvider target={viewerBar}>
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {patch ? (
            <DiffViewer key={JSON.stringify([source, paths])} source={patch.text} fileName={title} />
          ) : error ? (
            <ViewerMessage error>{cleanErrorMessage(error.message)}</ViewerMessage>
          ) : (
            <Loading />
          )}
        </div>
      </ViewerBarProvider>
    </div>
  )
}

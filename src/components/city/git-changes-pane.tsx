"use client"

import { useMemo, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { changePaths, changeRows } from "@/lib/git-changes"
import { gitCommit, gitStage, gitUnstage, type GitChange, type GitOverview, type GitRepo } from "@/lib/tauri"
import { Button } from "@/components/base/buttons/button"
import { MinusIcon, PlusIcon } from "@/components/ui/icons"
import { cleanErrorMessage } from "./editor-utils"
import { FILE_ROW_HEIGHT, GitFileRow, GitGroupRow } from "./git-files"
import { useKeyLabel } from "@/lib/use-key-label"
import { VirtualList } from "./virtual-list"

/** Unfinished commit messages, so closing the sidebar does not lose one. */
const drafts = new Map<string, string>()

/** What has changed since the last commit: stage files, write a message, commit. */
export function GitChangesPane({
  repo,
  overview,
  onOpenFile,
}: {
  repo: GitRepo
  overview: GitOverview
  onOpenFile: (change: GitChange) => void
}) {
  const keyLabel = useKeyLabel()
  const queryClient = useQueryClient()
  const draftKey = `${repo.repoUrl}\n${repo.dir}`
  const [message, setMessage] = useState(() => drafts.get(draftKey) ?? "")
  const [busy, setBusy] = useState<"index" | "commit" | null>(null)
  const [error, setError] = useState<string | null>(null)
  const rows = useMemo(() => changeRows(overview.changes), [overview.changes])
  const staged = overview.changes.filter((change) => change.staged).length
  const left = overview.totalChanges - overview.changes.length

  const write = (text: string) => {
    drafts.set(draftKey, text)
    setMessage(text)
  }

  const run = async (kind: "index" | "commit", action: () => Promise<void>) => {
    if (busy) return
    setBusy(kind)
    setError(null)
    try {
      await action()
    } catch (e) {
      setError(cleanErrorMessage(e instanceof Error ? e.message : String(e)))
    }
    await queryClient.invalidateQueries({ queryKey: ["git", repo.repoUrl, repo.dir] })
    setBusy(null)
  }

  const move = (isStaged: boolean, change?: GitChange) => ({
    icon: isStaged ? MinusIcon : PlusIcon,
    label: `${isStaged ? "Unstage" : "Stage"}${change ? "" : " all"}`,
    disabled: busy !== null,
    onClick: () => void run("index", () => (isStaged ? gitUnstage : gitStage)(repo, change && changePaths(change))),
  })

  const canCommit = staged > 0 && message.trim() !== "" && !busy
  const commit = () => {
    if (!canCommit) return
    void run("commit", async () => {
      await gitCommit(repo, message)
      write("")
    })
  }

  return (
    <>
      <VirtualList aria-label="Changed files" count={rows.length} rowHeight={FILE_ROW_HEIGHT} className="flex-1 px-1 pt-1">
        {(index) => {
          const row = rows[index]
          return row.kind === "group" ? (
            <GitGroupRow
              key={`group-${row.staged}`}
              label={row.staged ? "Staged" : "Not staged"}
              count={row.count}
              action={move(row.staged)}
            />
          ) : (
            <GitFileRow
              key={`${row.change.staged}-${row.change.path}`}
              change={row.change}
              onOpen={() => onOpenFile(row.change)}
              action={move(row.change.staged, row.change)}
            />
          )
        }}
      </VirtualList>
      {left > 0 && <p className="shrink-0 px-3 py-1 text-[11px] text-(--muted)">And {left.toLocaleString()} more files</p>}

      <form
        className="flex shrink-0 flex-col gap-2 border-t border-(--border-pixel) p-2"
        onSubmit={(event) => {
          event.preventDefault()
          commit()
        }}
      >
        {error && (
          <pre
            role="alert"
            className="scroll-thin max-h-28 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[color-mix(in_srgb,var(--sev-high)_12%,transparent)] px-2.5 py-1.5 font-sans text-[11.5px] text-(--sev-high)"
          >
            {error}
          </pre>
        )}
        <div className="glass-well flex rounded-[10px]">
          <textarea
            rows={2}
            value={message}
            placeholder="Commit message"
            aria-label="Commit message"
            onChange={(event) => write(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) commit()
            }}
            className="scroll-thin max-h-32 min-h-14 w-full resize-none bg-transparent px-2.5 py-2 text-[12.5px] text-text-primary [field-sizing:content] placeholder:text-text-tertiary"
          />
        </div>
        <Button type="submit" variant="primary" size="small" disabled={!canCommit} title={keyLabel("Commit (⌘Enter)")} className="w-full">
          {busy === "commit"
            ? "Committing…"
            : staged === 0
              ? "Stage files to commit"
              : `Commit ${staged.toLocaleString()} ${staged === 1 ? "file" : "files"}`}
        </Button>
      </form>
    </>
  )
}

"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Chip } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { Button as BuiButton } from "@/components/base/buttons/button"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { FileIcon } from "./file-icons"
import { ViewerBarSlot } from "./viewer-bar"

type DiffLineType = "context" | "add" | "del"

interface DiffLine {
  type: DiffLineType
  oldLine: number | null
  newLine: number | null
  content: string
}

interface DiffHunk {
  header: string
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  lines: DiffLine[]
}

interface DiffFile {
  id: string
  oldPath: string
  newPath: string
  additions: number
  deletions: number
  isBinary: boolean
  isNew: boolean
  isDeleted: boolean
  isRenamed: boolean
  hunks: DiffHunk[]
}

interface SplitRow {
  left: DiffLine | null
  right: DiffLine | null
}

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/

function stripGitPrefix(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/^"(.*)"$/, "$1")
  if (trimmed === "/dev/null") return "/dev/null"
  if (trimmed.startsWith("a/") || trimmed.startsWith("b/")) {
    return trimmed.slice(2)
  }
  return trimmed
}

function parseUnifiedDiff(source: string, fallbackFileName: string): DiffFile[] {
  const rawLines = source.split(/\r?\n/)
  const files: DiffFile[] = []

  let currentFile: DiffFile | null = null
  let currentHunk: DiffHunk | null = null
  let oldLineNum = 0
  let newLineNum = 0

  const ensureFile = (oldPath?: string, newPath?: string): DiffFile => {
    if (!currentFile) {
      const fallback = fallbackFileName || "patch.diff"
      currentFile = {
        id: `file-${files.length}`,
        oldPath: oldPath ?? fallback,
        newPath: newPath ?? fallback,
        additions: 0,
        deletions: 0,
        isBinary: false,
        isNew: false,
        isDeleted: false,
        isRenamed: false,
        hunks: [],
      }
      files.push(currentFile)
    }
    return currentFile
  }

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]

    if (line.startsWith("diff --git ")) {
      currentHunk = null
      const match = line.match(/^diff --git\s+(?:"?a\/(.+?)"?)\s+(?:"?b\/(.+?)"?)$/)
      const oldPath = match ? match[1] : fallbackFileName
      const newPath = match ? match[2] : fallbackFileName
      currentFile = {
        id: `file-${files.length}`,
        oldPath,
        newPath,
        additions: 0,
        deletions: 0,
        isBinary: false,
        isNew: false,
        isDeleted: false,
        isRenamed: oldPath !== newPath,
        hunks: [],
      }
      files.push(currentFile)
      continue
    }

    if (line.startsWith("new file mode ")) {
      ensureFile().isNew = true
      continue
    }

    if (line.startsWith("deleted file mode ")) {
      ensureFile().isDeleted = true
      continue
    }

    if (line.startsWith("rename from ")) {
      const f = ensureFile()
      f.oldPath = line.slice("rename from ".length).trim()
      f.isRenamed = true
      continue
    }

    if (line.startsWith("rename to ")) {
      const f = ensureFile()
      f.newPath = line.slice("rename to ".length).trim()
      f.isRenamed = f.oldPath !== f.newPath
      continue
    }

    if (line.startsWith("Binary files ") || line === "GIT binary patch") {
      ensureFile().isBinary = true
      currentHunk = null
      continue
    }

    if (line.startsWith("--- ") && !currentHunk) {
      const pathPart = line.slice(4).split("\t")[0]
      const cleaned = stripGitPrefix(pathPart)
      // If we already have a file with hunks and no `diff --git` header preceded this `--- `,
      // start a new file entry (handles multi-file non-git unified diffs).
      if (currentFile && currentFile.hunks.length > 0) {
        currentFile = null
      }
      const f = ensureFile(cleaned, cleaned)
      if (cleaned === "/dev/null") {
        f.isNew = true
      } else {
        f.oldPath = cleaned
      }
      continue
    }

    if (line.startsWith("+++ ") && !currentHunk) {
      const pathPart = line.slice(4).split("\t")[0]
      const cleaned = stripGitPrefix(pathPart)
      const f = ensureFile(cleaned, cleaned)
      if (cleaned === "/dev/null") {
        f.isDeleted = true
      } else {
        f.newPath = cleaned
        if (f.oldPath === fallbackFileName && f.isNew) {
          f.oldPath = cleaned
        }
        if (f.oldPath !== "/dev/null" && f.oldPath !== cleaned) {
          f.isRenamed = true
        }
      }
      continue
    }

    const hunkMatch = line.match(HUNK_HEADER_RE)
    if (hunkMatch) {
      const f = ensureFile()
      const oldStart = Number.parseInt(hunkMatch[1], 10)
      const oldCount = hunkMatch[2] !== undefined ? Number.parseInt(hunkMatch[2], 10) : 1
      const newStart = Number.parseInt(hunkMatch[3], 10)
      const newCount = hunkMatch[4] !== undefined ? Number.parseInt(hunkMatch[4], 10) : 1
      oldLineNum = oldStart
      newLineNum = newStart
      currentHunk = {
        header: line,
        oldStart,
        oldCount,
        newStart,
        newCount,
        lines: [],
      }
      f.hunks.push(currentHunk)
      continue
    }

    if (currentHunk && currentFile) {
      if (line.startsWith("\\ No newline at end of file")) {
        continue
      }
      if (line.startsWith("+")) {
        currentHunk.lines.push({
          type: "add",
          oldLine: null,
          newLine: newLineNum++,
          content: line.slice(1),
        })
        currentFile.additions += 1
        continue
      }
      if (line.startsWith("-")) {
        currentHunk.lines.push({
          type: "del",
          oldLine: oldLineNum++,
          newLine: null,
          content: line.slice(1),
        })
        currentFile.deletions += 1
        continue
      }
      if (line.startsWith(" ")) {
        currentHunk.lines.push({
          type: "context",
          oldLine: oldLineNum++,
          newLine: newLineNum++,
          content: line.slice(1),
        })
        continue
      }
      // Blank line inside a hunk (some editors strip trailing spaces on empty context lines)
      if (line === "" && i < rawLines.length - 1) {
        const consumedOld = oldLineNum - currentHunk.oldStart
        const consumedNew = newLineNum - currentHunk.newStart
        if (consumedOld < currentHunk.oldCount && consumedNew < currentHunk.newCount) {
          currentHunk.lines.push({
            type: "context",
            oldLine: oldLineNum++,
            newLine: newLineNum++,
            content: "",
          })
          continue
        }
      }
      // End of hunk if we encounter non-diff metadata
      if (
        line.startsWith("index ") ||
        line.startsWith("old mode ") ||
        line.startsWith("new mode ") ||
        line.startsWith("similarity index ")
      ) {
        currentHunk = null
      }
    }
  }

  return files
}

function buildSplitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line.type === "context") {
      rows.push({ left: line, right: line })
      i++
      continue
    }
    const dels: DiffLine[] = []
    const adds: DiffLine[] = []
    while (i < lines.length && lines[i].type === "del") {
      dels.push(lines[i])
      i++
    }
    while (i < lines.length && lines[i].type === "add") {
      adds.push(lines[i])
      i++
    }
    const count = Math.max(dels.length, adds.length)
    for (let k = 0; k < count; k++) {
      rows.push({
        left: dels[k] ?? null,
        right: adds[k] ?? null,
      })
    }
  }
  return rows
}

function displayPath(file: DiffFile): string {
  if (file.isRenamed && file.oldPath && file.newPath && file.oldPath !== file.newPath) {
    return `${file.oldPath} → ${file.newPath}`
  }
  if (file.isDeleted && file.oldPath && file.oldPath !== "/dev/null") {
    return file.oldPath
  }
  if (file.newPath && file.newPath !== "/dev/null") {
    return file.newPath
  }
  return file.oldPath
}

function fileBasename(path: string): string {
  const clean = path.split(" → ").pop() ?? path
  const parts = clean.split("/")
  return parts[parts.length - 1] || clean
}

export function DiffViewer({ source, fileName }: { source: string; fileName: string }) {
  const [viewMode, setViewMode] = useState<"unified" | "split">("unified")
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [copied, setCopied] = useState(false)

  const files = useMemo(() => parseUnifiedDiff(source, fileName), [source, fileName])

  const totals = useMemo(() => {
    let additions = 0
    let deletions = 0
    for (const f of files) {
      additions += f.additions
      deletions += f.deletions
    }
    return { additions, deletions }
  }, [files])

  useEffect(() => {
    setCollapsed(new Set())
  }, [source, fileName])

  const toggleFile = useCallback((id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const copyDiff = useCallback(() => {
    void navigator.clipboard.writeText(source).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }, [source])

  const controls = (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <SegmentedControl
          aria-label="Diff view mode"
          variant="solid"
          selectedKeys={new Set([viewMode])}
          onSelectionChange={(keys) => {
            const first = [...keys][0]
            if (first === "unified" || first === "split") setViewMode(first)
          }}
        >
          <SegmentedControlItem id="unified" className="h-6 px-2.5 text-[11.5px]">
            Unified
          </SegmentedControlItem>
          <SegmentedControlItem id="split" className="h-6 px-2.5 text-[11.5px]">
            Split
          </SegmentedControlItem>
        </SegmentedControl>

        <div className="flex items-center gap-1.5">
          <Chip variant="caption" color="lime" className="py-0 text-[11px] tabular-nums">
            +{totals.additions.toLocaleString()}
          </Chip>
          <Chip variant="caption" color="rose" className="py-0 text-[11px] tabular-nums">
            -{totals.deletions.toLocaleString()}
          </Chip>
        </div>

        <Counter color="neutral" className="shrink-0 tabular-nums">
          {files.length} {files.length === 1 ? "file" : "files"}
        </Counter>
      </div>

      <BuiButton
        type="button"
        variant="quiet"
        size="xs"
        onClick={copyDiff}
        className="h-7 shrink-0 gap-1.5 rounded-2lg px-2 text-[12px] font-medium text-text-secondary hover:text-text-primary"
      >
        <AppIcon
          icon={copied ? CheckIcon : CopyIcon}
          className={copied ? "size-3.5 text-(--sev-ok)" : "size-3.5"}
        />
        {copied ? "Copied" : "Copy diff"}
      </BuiButton>
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerBarSlot
        fallback={
          <div className="flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-deep)/40 px-3">
            {controls}
          </div>
        }
      >
        {controls}
      </ViewerBarSlot>

      <div className="min-h-0 flex-1 overflow-auto p-3 scroll-thin">
        {files.length === 0 ? (
          <div className="flex h-40 items-center justify-center rounded-[14px] border border-separator-border bg-background-primary-default text-[13px] text-text-tertiary">
            No diff hunks found in {fileName}.
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {files.map((file) => {
              const isCollapsed = collapsed.has(file.id)
              const label = displayPath(file)
              const iconName = fileBasename(label)

              return (
                <section
                  key={file.id}
                  className="overflow-hidden rounded-[14px] border border-separator-border bg-background-primary-default"
                >
                  <button
                    type="button"
                    onClick={() => toggleFile(file.id)}
                    aria-expanded={!isCollapsed}
                    className="flex w-full cursor-pointer items-center justify-between gap-3 border-b border-separator-border bg-background-secondary-default/70 px-3 py-2 text-left transition-colors hover:bg-background-secondary-default"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <AppIcon
                        icon={isCollapsed ? ChevronRightIcon : ChevronDownIcon}
                        className="size-3.5 shrink-0 text-text-tertiary"
                      />
                      <FileIcon name={iconName} className="size-4 shrink-0" />
                      <span
                        className="truncate text-[12.5px] font-medium text-text-primary"
                        title={label}
                      >
                        {label}
                      </span>
                      {file.isNew && (
                        <Chip variant="caption" color="lime" className="py-0 text-[10.5px]">
                          Added
                        </Chip>
                      )}
                      {file.isDeleted && (
                        <Chip variant="caption" color="rose" className="py-0 text-[10.5px]">
                          Deleted
                        </Chip>
                      )}
                      {file.isRenamed && (
                        <Chip variant="caption" color="blue" className="py-0 text-[10.5px]">
                          Renamed
                        </Chip>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {file.additions > 0 && (
                        <Chip variant="caption" color="lime" className="py-0 text-[11px] tabular-nums">
                          +{file.additions}
                        </Chip>
                      )}
                      {file.deletions > 0 && (
                        <Chip variant="caption" color="rose" className="py-0 text-[11px] tabular-nums">
                          -{file.deletions}
                        </Chip>
                      )}
                    </div>
                  </button>

                  {!isCollapsed && (
                    <div className="overflow-x-auto scroll-thin">
                      {file.isBinary ? (
                        <div className="px-4 py-3 text-[12.5px] text-text-tertiary">
                          Binary file changed — diff preview unavailable.
                        </div>
                      ) : file.hunks.length === 0 ? (
                        <div className="px-4 py-3 text-[12.5px] text-text-tertiary">
                          File metadata changed with no line hunks.
                        </div>
                      ) : viewMode === "unified" ? (
                        <table className="w-full border-collapse text-[12px] leading-[1.55]">
                          <tbody>
                            {file.hunks.map((hunk, hIdx) => (
                              <UnifiedHunkRows key={hIdx} hunk={hunk} />
                            ))}
                          </tbody>
                        </table>
                      ) : (
                        <table className="w-full table-fixed border-collapse text-[12px] leading-[1.55]">
                          <colgroup>
                            <col className="w-11" />
                            <col className="w-5" />
                            <col className="w-[calc(50%-64px)]" />
                            <col className="w-11" />
                            <col className="w-5" />
                            <col className="w-[calc(50%-64px)]" />
                          </colgroup>
                          <tbody>
                            {file.hunks.map((hunk, hIdx) => (
                              <SplitHunkRows key={hIdx} hunk={hunk} />
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  )}
                </section>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

function UnifiedHunkRows({ hunk }: { hunk: DiffHunk }) {
  return (
    <>
      <tr className="border-y border-separator-border/70 bg-status-blue-background/35">
        <td
          colSpan={2}
          className="select-none px-2 py-1 text-right text-[11px] text-status-blue-text/80"
        >
          ⋯
        </td>
        <td colSpan={2} className="px-2.5 py-1 text-[11.5px] text-status-blue-text">
          {hunk.header}
        </td>
      </tr>
      {hunk.lines.map((line, idx) => {
        const isAdd = line.type === "add"
        const isDel = line.type === "del"
        const rowBg = isAdd
          ? "bg-status-lime-background/45"
          : isDel
            ? "bg-status-rose-background/45"
            : ""
        const gutterBg = isAdd
          ? "bg-status-lime-background/70 text-status-lime-text"
          : isDel
            ? "bg-status-rose-background/70 text-status-rose-text"
            : "text-text-tertiary"
        const sign = isAdd ? "+" : isDel ? "-" : " "

        return (
          <tr key={idx} className={rowBg}>
            <td
              className={`w-11 select-none border-r border-separator-border/40 px-2 py-px text-right text-[11px] tabular-nums ${gutterBg}`}
            >
              {line.oldLine ?? ""}
            </td>
            <td
              className={`w-11 select-none border-r border-separator-border/50 px-2 py-px text-right text-[11px] tabular-nums ${gutterBg}`}
            >
              {line.newLine ?? ""}
            </td>
            <td
              className={`w-5 select-none pl-2 pr-1 py-px text-center font-mono text-[12px] ${
                isAdd
                  ? "text-status-lime-text"
                  : isDel
                    ? "text-status-rose-text"
                    : "text-text-tertiary"
              }`}
            >
              {sign}
            </td>
            <td className="whitespace-pre-wrap break-all pr-3 py-px font-mono text-[12px] text-text-primary">
              {line.content || " "}
            </td>
          </tr>
        )
      })}
    </>
  )
}

function SplitHunkRows({ hunk }: { hunk: DiffHunk }) {
  const rows = useMemo(() => buildSplitRows(hunk.lines), [hunk.lines])

  return (
    <>
      <tr className="border-y border-separator-border/70 bg-status-blue-background/35">
        <td className="select-none px-2 py-1 text-right text-[11px] text-status-blue-text/80">
          ⋯
        </td>
        <td colSpan={5} className="px-2.5 py-1 text-[11.5px] text-status-blue-text">
          {hunk.header}
        </td>
      </tr>
      {rows.map((row, idx) => {
        const left = row.left
        const right = row.right
        const leftDel = left?.type === "del"
        const rightAdd = right?.type === "add"

        return (
          <tr key={idx}>
            {/* Left side (old) */}
            <td
              className={`select-none border-r border-separator-border/40 px-2 py-px text-right text-[11px] tabular-nums ${
                leftDel
                  ? "bg-status-rose-background/70 text-status-rose-text"
                  : left
                    ? "text-text-tertiary"
                    : "bg-background-secondary-default/40"
              }`}
            >
              {left?.oldLine ?? ""}
            </td>
            <td
              className={`select-none px-1 py-px text-center font-mono text-[12px] ${
                leftDel
                  ? "bg-status-rose-background/45 text-status-rose-text"
                  : left
                    ? "text-text-tertiary"
                    : "bg-background-secondary-default/40"
              }`}
            >
              {leftDel ? "-" : left ? " " : ""}
            </td>
            <td
              className={`border-r border-separator-border whitespace-pre-wrap break-all pr-2 py-px font-mono text-[12px] text-text-primary ${
                leftDel
                  ? "bg-status-rose-background/45"
                  : left
                    ? ""
                    : "bg-background-secondary-default/40"
              }`}
            >
              {left ? left.content || " " : ""}
            </td>

            {/* Right side (new) */}
            <td
              className={`select-none border-r border-separator-border/40 px-2 py-px text-right text-[11px] tabular-nums ${
                rightAdd
                  ? "bg-status-lime-background/70 text-status-lime-text"
                  : right
                    ? "text-text-tertiary"
                    : "bg-background-secondary-default/40"
              }`}
            >
              {right?.newLine ?? ""}
            </td>
            <td
              className={`select-none px-1 py-px text-center font-mono text-[12px] ${
                rightAdd
                  ? "bg-status-lime-background/45 text-status-lime-text"
                  : right
                    ? "text-text-tertiary"
                    : "bg-background-secondary-default/40"
              }`}
            >
              {rightAdd ? "+" : right ? " " : ""}
            </td>
            <td
              className={`whitespace-pre-wrap break-all pr-2 py-px font-mono text-[12px] text-text-primary ${
                rightAdd
                  ? "bg-status-lime-background/45"
                  : right
                    ? ""
                    : "bg-background-secondary-default/40"
              }`}
            >
              {right ? right.content || " " : ""}
            </td>
          </tr>
        )
      })}
    </>
  )
}

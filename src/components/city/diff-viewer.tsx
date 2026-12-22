"use client"

import { useEffect, useMemo, useState } from "react"
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Counter } from "@/components/base/badges/counter"
import { Button } from "@/components/base/buttons/button"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { cn } from "@codecity/ui/lib/utils"
import { FileIcon } from "./file-icons"
import { ViewerMessage, ViewerToolbar } from "./viewer-bar"
import { VirtualList } from "./virtual-list"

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

type DiffRow =
  | { kind: "gap" }
  | { kind: "file"; file: DiffFile }
  | { kind: "note"; text: string }
  | { kind: "hunk"; header: string }
  | { kind: "unified"; line: DiffLine }
  | ({ kind: "split" } & SplitRow)

/** Every row of the diff in order, so the list can draw just the ones on screen. */
function diffRows(files: DiffFile[], split: boolean, collapsed: ReadonlySet<string>): DiffRow[] {
  const rows: DiffRow[] = []
  for (const file of files) {
    if (rows.length > 0) rows.push({ kind: "gap" })
    rows.push({ kind: "file", file })
    if (collapsed.has(file.id)) continue
    if (file.isBinary) rows.push({ kind: "note", text: "Binary file changed" })
    else if (file.hunks.length === 0) rows.push({ kind: "note", text: "Only the file's details changed" })
    for (const hunk of file.hunks) {
      rows.push({ kind: "hunk", header: hunk.header })
      if (split) for (const row of buildSplitRows(hunk.lines)) rows.push({ kind: "split", ...row })
      else for (const line of hunk.lines) rows.push({ kind: "unified", line })
    }
  }
  return rows
}

const ROW_HEIGHT = 22
/** Longer lines are cut off; the Source view has all of them. */
const MAX_LINE_CHARS = 2_000
const GUTTER = "w-12 shrink-0 select-none border-r border-(--border-pixel)/50 pr-2 text-right text-[11px] tabular-nums"

/** A unified diff or patch, one file after another. */
export function DiffViewer({ source, fileName }: { source: string; fileName: string }) {
  const [split, setSplit] = useState(false)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [copied, setCopied] = useState(false)

  const files = useMemo(() => parseUnifiedDiff(source, fileName), [source, fileName])
  useEffect(() => setCollapsed(new Set()), [files])
  const rows = useMemo(() => diffRows(files, split, collapsed), [files, split, collapsed])

  const totals = useMemo(() => {
    let additions = 0
    let deletions = 0
    let longest = 0
    for (const file of files) {
      additions += file.additions
      deletions += file.deletions
      for (const hunk of file.hunks) for (const line of hunk.lines) longest = Math.max(longest, line.content.length)
    }
    return { additions, deletions, longest: Math.min(longest, MAX_LINE_CHARS) }
  }, [files])

  const toggle = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  const allCollapsed = collapsed.size === files.length

  const copyDiff = () =>
    void navigator.clipboard.writeText(source).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })

  if (files.length === 0) return <ViewerMessage>No changes found in {fileName}.</ViewerMessage>

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerToolbar>
        <SegmentedControl
          aria-label="Diff layout"
          variant="solid"
          selectedKeys={new Set([split ? "split" : "unified"])}
          onSelectionChange={(keys) => setSplit([...keys][0] === "split")}
        >
          <SegmentedControlItem id="unified" className="h-6 px-2.5 text-[11.5px]">
            Unified
          </SegmentedControlItem>
          <SegmentedControlItem id="split" className="h-6 px-2.5 text-[11.5px]">
            Split
          </SegmentedControlItem>
        </SegmentedControl>
        <Changes additions={totals.additions} deletions={totals.deletions} />
        <Counter color="neutral" className="shrink-0 tabular-nums">
          {files.length.toLocaleString()} {files.length === 1 ? "file" : "files"}
        </Counter>
        <span className="flex-1" />
        {files.length > 1 && (
          <Button
            variant="quiet"
            size="xs"
            onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(files.map((file) => file.id)))}
          >
            {allCollapsed ? "Expand files" : "Collapse files"}
          </Button>
        )}
        <Button variant="quiet" size="xs" onClick={copyDiff}>
          <AppIcon icon={copied ? CheckIcon : CopyIcon} className={copied ? "size-3.5 text-(--sev-ok)" : "size-3.5"} />
          {copied ? "Copied" : "Copy diff"}
        </Button>
      </ViewerToolbar>

      <VirtualList
        role="list"
        aria-label={fileName}
        count={rows.length}
        rowHeight={ROW_HEIGHT}
        contentWidth={split ? `${2 * totals.longest + 24}ch` : `${totals.longest + 20}ch`}
        className="flex-1 font-mono text-[12px]"
      >
        {(index) => (
          <div key={index} role="listitem" className="flex overflow-hidden" style={{ height: ROW_HEIGHT, lineHeight: `${ROW_HEIGHT}px` }}>
            <DiffRowView row={rows[index]} collapsed={collapsed} onToggle={toggle} />
          </div>
        )}
      </VirtualList>
    </div>
  )
}

function DiffRowView({
  row,
  collapsed,
  onToggle,
}: {
  row: DiffRow
  collapsed: ReadonlySet<string>
  onToggle: (id: string) => void
}) {
  switch (row.kind) {
    case "gap":
      return null
    case "note":
      return <span className="sticky left-0 pl-4 font-sans text-(--muted)">{row.text}</span>
    case "hunk":
      return (
        <div className="flex-1 bg-status-blue-background/35 text-[11.5px] text-status-blue-text">
          <span className="sticky left-0 whitespace-pre pl-4">{row.header}</span>
        </div>
      )
    case "file": {
      const { file } = row
      const label = displayPath(file)
      const isOpen = !collapsed.has(file.id)
      return (
        <div className="flex-1 bg-(--bg-raised)">
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={() => onToggle(file.id)}
            className="sticky left-0 flex h-full cursor-pointer items-center gap-2 pl-3 pr-4 font-sans text-[12.5px] font-medium text-(--cream) hover:text-primary"
          >
            <AppIcon icon={isOpen ? ChevronDownIcon : ChevronRightIcon} className="size-3.5 shrink-0 text-(--muted)" />
            <FileIcon name={fileBasename(label)} className="size-3.5 shrink-0" />
            <span className="whitespace-pre">{label}</span>
            {file.isNew && <span className="font-normal text-status-lime-text">added</span>}
            {file.isDeleted && <span className="font-normal text-status-rose-text">deleted</span>}
            {file.isRenamed && <span className="font-normal text-status-blue-text">renamed</span>}
            <Changes additions={file.additions} deletions={file.deletions} />
          </button>
        </div>
      )
    }
    case "unified": {
      const { line } = row
      return (
        <div className={cn("flex flex-1", TINT[line.type])}>
          <span className={cn(GUTTER, GUTTER_TINT[line.type])}>{line.oldLine}</span>
          <span className={cn(GUTTER, GUTTER_TINT[line.type])}>{line.newLine}</span>
          <LineText line={line} />
        </div>
      )
    }
    case "split":
      return (
        <>
          <SplitSide line={row.left} number={row.left?.oldLine} />
          <SplitSide line={row.right} number={row.right?.newLine} />
        </>
      )
  }
}

const TINT: Record<DiffLineType, string> = {
  context: "",
  add: "bg-status-lime-background/45",
  del: "bg-status-rose-background/45",
}
const GUTTER_TINT: Record<DiffLineType, string> = {
  context: "text-(--muted)",
  add: "bg-status-lime-background/70 text-status-lime-text",
  del: "bg-status-rose-background/70 text-status-rose-text",
}

function SplitSide({ line, number }: { line: DiffLine | null; number?: number | null }) {
  return (
    <div className={cn("flex w-1/2 shrink-0 overflow-hidden border-r border-(--border-pixel)", line ? TINT[line.type] : "bg-(--bg-deep)/60")}>
      <span className={cn(GUTTER, line && GUTTER_TINT[line.type])}>{number}</span>
      {line && <LineText line={line} />}
    </div>
  )
}

function LineText({ line }: { line: DiffLine }) {
  return (
    <>
      <span className="w-6 shrink-0 select-none text-center text-(--muted)">
        {line.type === "add" ? "+" : line.type === "del" ? "-" : ""}
      </span>
      <span className="whitespace-pre text-(--cream)">{line.content.slice(0, MAX_LINE_CHARS)}</span>
    </>
  )
}

function Changes({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="flex shrink-0 gap-1.5 text-[11.5px] font-normal tabular-nums">
      <span className="text-status-lime-text">+{additions.toLocaleString()}</span>
      <span className="text-status-rose-text">-{deletions.toLocaleString()}</span>
    </span>
  )
}

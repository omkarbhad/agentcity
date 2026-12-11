"use client"

import { memo, useEffect, useMemo, useState } from "react"
import { Renderer, type ActionEvent } from "@openuidev/react-lang"
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CopyIcon,
  FileTextIcon,
  GitBranchIcon,
  SearchIcon,
  StopIcon,
  TerminalIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Chip } from "@/components/base/badges/chip"
import { AgentThinking } from "@/components/application/agent-thinking/agent-thinking"
import { library } from "@/lib/openui"
import { cx } from "@/utils/cx"
import { MarkdownPreview } from "./markdown-preview"
import { MermaidStreamingProvider } from "./mermaid-diagram"
import { useEditorStore } from "./use-editor-store"

export interface AgentToolStep {
  id: string
  name: string
  args?: string
  output?: string
  status: "running" | "done" | "error"
  startedAt?: number
  durationMs?: number
  outputBytes?: number
}

export interface AgentTurnData {
  id: string
  question: string
  content: string
  status: "running" | "done" | "stopped" | "error"
  error?: string
  startedAt: number
  elapsedMs?: number
  tools: AgentToolStep[]
}

type ToolKind = "repo" | "search" | "file" | "command"

const TOOL_META: Record<string, { kind: ToolKind; running: string; done: string }> = {
  overview: { kind: "repo", running: "Reading project overview", done: "Read project overview" },
  hubs: { kind: "repo", running: "Finding complexity hubs", done: "Found complexity hubs" },
  get_district: { kind: "repo", running: "Inspecting district", done: "Inspected district" },
  find_symbol: { kind: "search", running: "Finding symbol", done: "Found symbol" },
  read_files: { kind: "file", running: "Reading files", done: "Read files" },
  explain: { kind: "file", running: "Explaining file", done: "Explained file" },
  get_source: { kind: "file", running: "Reading source", done: "Read source" },
  find_callers: { kind: "repo", running: "Finding callers", done: "Found callers" },
  find_callees: { kind: "repo", running: "Finding callees", done: "Found callees" },
  find_path: { kind: "repo", running: "Tracing dependency path", done: "Traced dependency path" },
  search: { kind: "search", running: "Searching codebase", done: "Searched codebase" },
  list_files: { kind: "file", running: "Listing files", done: "Listed files" },
  grep: { kind: "search", running: "Searching file contents", done: "Searched file contents" },
}

function getToolMeta(name: string) {
  return (
    TOOL_META[name] ?? {
      kind: "command" as ToolKind,
      running: `Running ${name}`,
      done: `Ran ${name}`,
    }
  )
}

const TOOL_ICONS: Record<ToolKind, typeof SearchIcon> = {
  repo: GitBranchIcon,
  search: SearchIcon,
  file: FileTextIcon,
  command: TerminalIcon,
}

function extractFileArg(raw?: string): string | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const candidate = parsed.path ?? parsed.file
    if (typeof candidate === "string" && candidate.trim().length > 0 && !candidate.includes("\n")) {
      return candidate.trim()
    }
  } catch {
    // ignore
  }
  return null
}

function summarizeArgs(raw?: string): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed === "{}") return undefined
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    if (Array.isArray(parsed.paths) && parsed.paths.length > 0) {
      const firstObj = parsed.paths[0] as { path?: unknown } | string | undefined
      const firstPath =
        typeof firstObj === "string"
          ? firstObj
          : typeof firstObj?.path === "string"
            ? firstObj.path
            : ""
      const base = firstPath.split("/").pop() ?? firstPath
      if (base) {
        return parsed.paths.length > 1 ? `${base} +${parsed.paths.length - 1}` : base
      }
    }
    const first =
      parsed.path ??
      parsed.file ??
      parsed.name ??
      parsed.query ??
      parsed.pattern ??
      parsed.symbol ??
      parsed.dir ??
      Object.values(parsed)[0]
    if (first !== undefined && first !== null) {
      const s = String(first)
      return s.length > 48 ? `${s.slice(0, 47)}…` : s
    }
  } catch {
    // raw string fallback
  }
  return trimmed.length > 48 ? `${trimmed.slice(0, 47)}…` : trimmed
}

function formatJsonPretty(raw?: string): string {
  if (!raw) return ""
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return raw
  }
}

function workedFor(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000))
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
}

function formatMs(ms?: number): string | null {
  if (ms === undefined) return null
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function formatBytes(bytes?: number): string | null {
  if (bytes === undefined) return null
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

/** 3×3 pixel mark beside a finished turn's "Worked for" line. */
function PixelMark() {
  return (
    <span className="cc-pixels" aria-hidden="true">
      {Array.from({ length: 9 }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  )
}

const OPENUI_COMPONENTS =
  "CodeCity\\w+|Stack|Card|CardHeader|TextContent|MarkDownRenderer|Callout|TextCallout|InlineHeader|Table|Col|EditableTable|BarChart|LineChart|AreaChart|RadarChart|HorizontalBarChart|PieChart|RadialChart|SingleStackedBarChart|ScatterChart|Tabs|Accordion|Steps|Carousel|EntityList|ListBlock|TagBlock|Buttons|Button|Form|CodeBlock|ImageGallery|SnippetCardBlock|OverviewCardBlock|ContextCardBlock|CompositeCardBlock|VisualCardBlock|Modal|Separator"

const ROOT_LINE_RE = /^\s*root\s*=\s*(?:[A-Z]\w*\s*\(|\[|\{)/
const COMP_ASSIGN_RE = new RegExp(`^\\s*[a-zA-Z_]\\w*\\s*=\\s*(?:${OPENUI_COMPONENTS})\\s*\\(`)
const ANY_ASSIGN_RE = /^\s*([a-zA-Z_]\w*)\s*=/
const FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})(.*)$/
const MD_HEADING_RE = /^\s{0,3}#{1,6}\s+(.+?)\s*$/

function deltaBracketDepth(line: string): number {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === "\\" && inString) {
      escaped = true
      continue
    }
    if (ch === '"') {
      inString = !inString
      continue
    }
    if (inString) continue
    if (ch === "(" || ch === "[" || ch === "{") depth++
    else if (ch === ")" || ch === "]" || ch === "}") depth--
  }
  return depth
}

function isConfirmedOpenUiStart(lines: string[], startIdx: number): boolean {
  const first = lines[startIdx] ?? ""
  if (ROOT_LINE_RE.test(first)) return true
  if (/^\s*[a-zA-Z_]\w*\s*=\s*CodeCity\w+\s*\(/.test(first)) return true

  let compCount = 0
  let inFence = false
  let fenceChar = ""
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i]
    const fm = line.match(FENCE_OPEN_RE)
    if (fm) {
      const marker = fm[1][0]
      if (!inFence) {
        inFence = true
        fenceChar = marker
      } else if (marker === fenceChar && fm[2].trim() === "") {
        inFence = false
      }
      continue
    }
    if (inFence) continue
    if (ROOT_LINE_RE.test(line)) return true
    if (COMP_ASSIGN_RE.test(line)) {
      compCount++
      if (compCount >= 2) return true
    }
  }
  return false
}

function ensureRootStatement(openUiCode: string): string {
  const trimmed = openUiCode.trim()
  if (!trimmed || /^\s*root\s*=/m.test(trimmed)) return trimmed

  const lines = trimmed.split("\n")
  const statements: { name: string; body: string }[] = []
  let depth = 0
  let current: { name: string; lines: string[] } | null = null

  for (const line of lines) {
    if (depth === 0) {
      const m = line.match(ANY_ASSIGN_RE)
      if (m) {
        if (current) {
          statements.push({ name: current.name, body: current.lines.join("\n") })
        }
        current = { name: m[1], lines: [line] }
        depth = Math.max(0, deltaBracketDepth(line))
        continue
      }
    }
    if (current) {
      current.lines.push(line)
      depth = Math.max(0, depth + deltaBracketDepth(line))
    }
  }
  if (current) {
    statements.push({ name: current.name, body: current.lines.join("\n") })
  }
  if (statements.length === 0) return trimmed

  const topLevel = statements
    .filter((stmt, idx) => {
      const refRe = new RegExp(`\\b${stmt.name}\\b`)
      return !statements.some((other, j) => j !== idx && refRe.test(other.body.replace(ANY_ASSIGN_RE, "")))
    })
    .map((s) => s.name)

  const roots = topLevel.length > 0 ? topLevel : [statements[0].name]
  return `root = Stack([${roots.join(", ")}])\n${trimmed}`
}

function trimDuplicateTrailingHeading(markdownBefore: string, openUiCode: string): string {
  const lines = markdownBefore.trimEnd().split("\n")
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
    lines.pop()
  }
  if (lines.length === 0) return ""
  const lastLine = lines[lines.length - 1]
  const m = lastLine.match(MD_HEADING_RE)
  if (!m) return markdownBefore.trim()
  const headingText = m[1].trim()
  const escaped = headingText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  if (new RegExp(`(?:InlineHeader|CardHeader)\\(\\s*"${escaped}"`, "i").test(openUiCode)) {
    lines.pop()
    return lines.join("\n").trim()
  }
  return markdownBefore.trim()
}

interface OpenUiCandidate {
  startLine: number
  endLine: number // exclusive
  code: string
  /** Number of component/root assignment lines inside this candidate. */
  stmtCount: number
  hasRoot: boolean
}

function scoreOpenUiBlock(blockLines: string[]): { stmtCount: number; hasRoot: boolean } {
  let stmtCount = 0
  let hasRoot = false
  for (const l of blockLines) {
    if (ROOT_LINE_RE.test(l)) {
      hasRoot = true
      stmtCount++
    } else if (COMP_ASSIGN_RE.test(l)) {
      stmtCount++
    }
  }
  return { stmtCount, hasRoot }
}

/**
 * Strip an abandoned 1-line `root = ...` fenced stub from prose before the real
 * OpenUI block (models sometimes emit a false-start snippet before writing the
 * full OpenUI output).
 */
function stripStubOpenUiFences(markdown: string): string {
  return markdown
    .replace(/```(?:openui(?:-lang)?)?\s*\n\s*root\s*=\s*[^\n]+\n```/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

export function splitOpenUiResponse(text: string): {
  markdownBefore: string
  openUiCode: string
  markdownAfter: string
} {
  if (!text || !text.trim()) {
    return { markdownBefore: "", openUiCode: "", markdownAfter: "" }
  }

  const lines = text.split("\n")
  const candidates: OpenUiCandidate[] = []

  let inFence = false
  let fenceChar = ""
  let fenceLen = 0
  let fenceStart = -1
  let fenceInfo = ""

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fm = line.match(FENCE_OPEN_RE)
    if (fm) {
      const marker = fm[1][0]
      const len = fm[1].length
      const info = fm[2].trim()
      if (!inFence) {
        inFence = true
        fenceChar = marker
        fenceLen = len
        fenceStart = i
        fenceInfo = info.toLowerCase()
        continue
      } else if (marker === fenceChar && len >= fenceLen && info === "") {
        const innerLines = lines.slice(fenceStart + 1, i)
        const firstNonEmpty = innerLines.find((l) => l.trim().length > 0) ?? ""
        const isExplicitOpenUi = fenceInfo === "openui" || fenceInfo === "openui-lang"
        const isUnlabeledOpenUi =
          fenceInfo === "" &&
          (ROOT_LINE_RE.test(firstNonEmpty) || COMP_ASSIGN_RE.test(firstNonEmpty))
        if (isExplicitOpenUi || isUnlabeledOpenUi) {
          const { stmtCount, hasRoot } = scoreOpenUiBlock(innerLines)
          if (stmtCount > 0) {
            candidates.push({
              startLine: fenceStart,
              endLine: i + 1,
              code: ensureRootStatement(innerLines.join("\n")),
              stmtCount,
              hasRoot,
            })
          }
        }
        inFence = false
        continue
      }
    }

    if (inFence) continue

    if ((ROOT_LINE_RE.test(line) || COMP_ASSIGN_RE.test(line)) && isConfirmedOpenUiStart(lines, i)) {
      let depth = 0
      let endIdx = lines.length
      for (let j = i; j < lines.length; j++) {
        const cur = lines[j]
        const curTrimmed = cur.trim()
        if (depth === 0 && j > i && curTrimmed.length > 0) {
          const looksLikeAssignment = ANY_ASSIGN_RE.test(cur)
          if (!looksLikeAssignment) {
            const isMdBoundary =
              /^#{1,6}\s+/.test(curTrimmed) ||
              /^---+$/.test(curTrimmed) ||
              FENCE_OPEN_RE.test(cur)
            const hasMoreOpenUiLater = lines
              .slice(j + 1)
              .some((l) => ROOT_LINE_RE.test(l) || COMP_ASSIGN_RE.test(l))
            if (isMdBoundary || !hasMoreOpenUiLater) {
              endIdx = j
              break
            }
          }
        }
        depth = Math.max(0, depth + deltaBracketDepth(cur))
      }
      const blockLines = lines.slice(i, endIdx)
      const { stmtCount, hasRoot } = scoreOpenUiBlock(blockLines)
      if (stmtCount > 0) {
        candidates.push({
          startLine: i,
          endLine: endIdx,
          code: ensureRootStatement(blockLines.join("\n")),
          stmtCount,
          hasRoot,
        })
      }
      i = endIdx - 1
    }
  }

  // Handle an unclosed OpenUI code fence while streaming.
  if (inFence && fenceStart >= 0) {
    const innerLines = lines.slice(fenceStart + 1)
    const firstNonEmpty = innerLines.find((l) => l.trim().length > 0) ?? ""
    const isExplicitOpenUi = fenceInfo === "openui" || fenceInfo === "openui-lang"
    const isUnlabeledOpenUi =
      fenceInfo === "" &&
      (ROOT_LINE_RE.test(firstNonEmpty) || COMP_ASSIGN_RE.test(firstNonEmpty))
    if (isExplicitOpenUi || isUnlabeledOpenUi) {
      const { stmtCount, hasRoot } = scoreOpenUiBlock(innerLines)
      if (stmtCount > 0) {
        candidates.push({
          startLine: fenceStart,
          endLine: lines.length,
          code: ensureRootStatement(innerLines.join("\n")),
          stmtCount,
          hasRoot,
        })
      }
    }
  }

  if (candidates.length === 0) {
    return { markdownBefore: "", openUiCode: "", markdownAfter: "" }
  }

  // Pick the richest OpenUI program (most component/root assignments; ties prefer the later complete block).
  const best = candidates.reduce((acc, cur) =>
    cur.stmtCount >= acc.stmtCount ? cur : acc
  )

  const rawBefore = stripStubOpenUiFences(lines.slice(0, best.startLine).join("\n"))
  const markdownBefore = trimDuplicateTrailingHeading(rawBefore, best.code)
  const markdownAfter = lines.slice(best.endLine).join("\n").trim()
  return { markdownBefore, openUiCode: best.code, markdownAfter }
}

function CopyAnswerButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const id = window.setTimeout(() => setCopied(false), 1600)
    return () => window.clearTimeout(id)
  }, [copied])

  return (
    <button
      type="button"
      className="cc-turn-action cc-copy"
      data-done={copied ? "" : undefined}
      aria-label={copied ? "Copied" : "Copy response"}
      title={copied ? "Copied" : "Copy response"}
      onClick={() => {
        void navigator.clipboard
          ?.writeText(text.trim())
          .then(() => setCopied(true))
          .catch(() => {})
      }}
    >
      <span className="cc-morph" aria-hidden="true">
        <span data-on={copied ? undefined : ""}>
          <AppIcon icon={CopyIcon} className="size-3.5" />
        </span>
        <span data-on={copied ? "" : undefined}>
          <AppIcon icon={CheckIcon} className="size-3.5" />
        </span>
      </span>
      <span>{copied ? "Copied" : "Copy"}</span>
    </button>
  )
}

function ToolOutput({ title, note, text }: { title: string; note?: string | null; text: string }) {
  return (
    <div>
      <div className="mb-1 flex justify-between text-[11px] text-text-tertiary">
        <span>{title}</span>
        {note && <span className="tabular-nums">{note}</span>}
      </div>
      <pre className="max-h-48 overflow-auto rounded-md bg-background-secondary-default p-2 font-mono text-[11px] leading-relaxed text-text-secondary scroll-thin">
        {formatJsonPretty(text)}
      </pre>
    </div>
  )
}

/** One tool call: what it did, the file or query it used, and its input and output on demand. */
function ToolStepRow({ step }: { step: AgentToolStep }) {
  const [open, setOpen] = useState(false)
  const meta = getToolMeta(step.name)
  const filePath = extractFileArg(step.args)
  const subject = filePath ? filePath.slice(filePath.lastIndexOf("/") + 1) : summarizeArgs(step.args)
  const args = step.args && step.args !== "{}" ? step.args : undefined
  const hasDetail = Boolean(args || step.output)
  const size = formatBytes(step.outputBytes)
  const running = step.status === "running"

  return (
    <li>
      <div className={cx("cc-step", `cc-tool-${meta.kind}`, running && "is-live")}>
        <AppIcon icon={TOOL_ICONS[meta.kind]} />
        <span className="cc-step-verb">{running ? meta.running : meta.done}</span>
        {subject &&
          (filePath ? (
            <button
              type="button"
              title={`Open ${filePath}`}
              className="cc-step-code cursor-pointer hover:text-text-primary"
              onClick={() => useEditorStore.getState().open(filePath)}
            >
              {subject}
            </button>
          ) : (
            <code className="cc-step-code" title={subject}>
              {subject}
            </code>
          ))}
        <span className="ml-auto flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums text-text-tertiary">
          {step.status === "error" && <small className="cc-step-failed">failed</small>}
          {formatMs(step.durationMs) ?? size}
          {hasDetail && (
            <button
              type="button"
              aria-expanded={open}
              aria-label={`${open ? "Hide" : "Show"} details for ${meta.done}`}
              className="rounded-sm p-0.5 outline-none hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
              onClick={() => setOpen((v) => !v)}
            >
              <AppIcon icon={open ? ChevronDownIcon : ChevronRightIcon} />
            </button>
          )}
        </span>
      </div>
      {open && (
        <div className="my-1 ml-2 space-y-2 rounded-lg border border-separator-border bg-background-primary-default p-2.5">
          {args && <ToolOutput title="Input" text={args} />}
          {step.output && <ToolOutput title="Output" note={size} text={step.output} />}
        </div>
      )}
    </li>
  )
}

export const AgentTurn = memo(function AgentTurn({
  turn,
  latest,
  expanded = false,
  onAction,
}: {
  turn: AgentTurnData
  latest: boolean
  expanded?: boolean
  onAction: (event: ActionEvent) => void
}) {
  const running = turn.status === "running"
  const stopped = turn.status === "stopped"
  const failed = turn.status === "error"
  const hasSteps = turn.tools.length > 0
  const [open, setOpen] = useState(running && hasSteps)

  useEffect(() => {
    if (running && hasSteps) setOpen(true)
    else if (!running) setOpen(false)
  }, [running, hasSteps])

  const latestTool = turn.tools[turn.tools.length - 1]
  const activeMeta = latestTool ? getToolMeta(latestTool.name) : null
  const activeObj = latestTool ? summarizeArgs(latestTool.args) : undefined

  const runningLabel = activeMeta
    ? [activeMeta.running, activeObj].filter(Boolean).join(" · ")
    : "Thinking…"

  const doneLabel = stopped
    ? turn.elapsedMs != null
      ? `Stopped after ${workedFor(turn.elapsedMs)}`
      : "Stopped"
    : failed
      ? "Couldn't finish"
      : turn.elapsedMs != null
        ? `Worked for ${workedFor(turn.elapsedMs)}`
        : "Worked"

  const { markdownBefore, openUiCode, markdownAfter } = useMemo(
    () => splitOpenUiResponse(turn.content),
    [turn.content]
  )
  const canCopy = !running && turn.content.trim().length > 0
  const failedStepCount = turn.tools.filter((s) => s.status === "error").length

  return (
    <section className="cc-turn-block" data-turn-id={turn.id}>
      {/* User message bubble */}
      <div className="cc-user-row">
        <div className={expanded ? "cc-user-bubble max-w-[68%]" : "cc-user-bubble max-w-[88%]"}>
          {turn.question}
        </div>
      </div>

      {/* Assistant turn */}
      <article className={`cc-turn${latest ? " is-latest" : ""}`}>
        {(hasSteps || running || stopped || failed) && (
          <div
            className={`cc-worked${running ? " is-running" : stopped ? " is-stopped" : failed ? " is-failed" : ""}${hasSteps ? " has-steps" : ""}`}
          >
            <button
              type="button"
              className="cc-worked-toggle"
              aria-expanded={open}
              disabled={!hasSteps}
              onClick={() => hasSteps && setOpen((v) => !v)}
            >
              {running ? (
                <AgentThinking
                  variant="wave"
                  label={runningLabel}
                  showTimer
                  className="min-w-0 flex-1 overflow-hidden [&>span:nth-child(2)]:min-w-0 [&>span:nth-child(2)]:flex-1 [&>span:nth-child(2)]:truncate [&>span:nth-child(2)]:text-[12.5px]"
                />
              ) : (
                <>
                  {stopped ? (
                    <AppIcon icon={StopIcon} className="size-3.5 shrink-0 text-text-tertiary" />
                  ) : failed ? (
                    <AppIcon icon={CircleAlertIcon} className="size-3.5 shrink-0 text-text-error-primary" />
                  ) : (
                    <PixelMark />
                  )}
                  <span className="cc-worked-label">{doneLabel}</span>
                </>
              )}

              {!running && hasSteps && (
                <Chip variant="caption" color={failedStepCount > 0 ? "rose" : "neutral"} className="shrink-0 py-0 text-[10.5px]">
                  {turn.tools.length} {turn.tools.length === 1 ? "tool" : "tools"}
                  {failedStepCount > 0 ? ` · ${failedStepCount} err` : ""}
                </Chip>
              )}
              {hasSteps && (
                <AppIcon
                  icon={ChevronDownIcon}
                  className={`cc-worked-chevron size-3.5${open ? " is-open" : ""}`}
                />
              )}
            </button>

            {hasSteps && open && (
              <div className="cc-worked-panel">
                <ol className="cc-steps" aria-label="Tool calls">
                  {turn.tools.map((step) => (
                    <ToolStepRow key={step.id} step={step} />
                  ))}
                </ol>
              </div>
            )}
          </div>
        )}

        {/* Answer body: OpenUI interactive Renderer or Markdown */}
        {turn.content.trim().length > 0 ? (
          <div className="cc-agent-answer">
            <MermaidStreamingProvider streaming={running}>
              {openUiCode ? (
                <>
                  {markdownBefore ? <MarkdownPreview source={markdownBefore} compact /> : null}
                  <div className={markdownBefore ? "cc-openui-artifact mt-3" : "cc-openui-artifact"}>
                    <Renderer
                      library={library}
                      response={openUiCode}
                      isStreaming={running}
                      onAction={onAction}
                    />
                  </div>
                  {markdownAfter ? (
                    <div className="mt-3">
                      <MarkdownPreview source={markdownAfter} compact />
                    </div>
                  ) : null}
                </>
              ) : (
                <MarkdownPreview source={turn.content} compact />
              )}
            </MermaidStreamingProvider>
          </div>
        ) : failed ? (
          <p className="rounded-[10px] border border-border-error-default/30 bg-background-tertiary-error px-3 py-2 text-[12px] text-text-error-primary">
            {turn.error || "No response was returned."}
          </p>
        ) : stopped ? (
          <p className="text-[12px] text-text-tertiary">Stopped before answering.</p>
        ) : null}

        {/* Quiet action footer */}
        {!running && canCopy && (
          <footer className="cc-turn-foot" role="group" aria-label="Answer actions">
            <CopyAnswerButton text={turn.content} />
            {turn.elapsedMs != null && (
              <span className="ml-auto text-[11px] tabular-nums text-text-tertiary">
                {workedFor(turn.elapsedMs)}
              </span>
            )}
          </footer>
        )}
      </article>
    </section>
  )
})

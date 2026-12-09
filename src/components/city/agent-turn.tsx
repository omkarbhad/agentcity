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
import { MarkdownPreview } from "./markdown-preview"
import { MermaidStreamingProvider } from "./mermaid-diagram"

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

function ToolIcon({ kind }: { kind: ToolKind }) {
  switch (kind) {
    case "repo":
      return <AppIcon icon={GitBranchIcon} className="size-3.5 shrink-0" />
    case "search":
      return <AppIcon icon={SearchIcon} className="size-3.5 shrink-0" />
    case "file":
      return <AppIcon icon={FileTextIcon} className="size-3.5 shrink-0" />
    default:
      return <AppIcon icon={TerminalIcon} className="size-3.5 shrink-0" />
  }
}

function summarizeArgs(raw?: string): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed === "{}") return undefined
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    const first =
      parsed.path ??
      parsed.file ??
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

export function splitOpenUiResponse(text: string): {
  markdownBefore: string
  openUiCode: string
  markdownAfter: string
} {
  if (!text || !text.trim()) {
    return { markdownBefore: "", openUiCode: "", markdownAfter: "" }
  }

  const lines = text.split("\n")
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
          const openUiCode = ensureRootStatement(innerLines.join("\n"))
          const markdownBefore = trimDuplicateTrailingHeading(
            lines.slice(0, fenceStart).join("\n"),
            openUiCode
          )
          const markdownAfter = lines.slice(i + 1).join("\n").trim()
          return { markdownBefore, openUiCode, markdownAfter }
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
      const openUiCode = ensureRootStatement(lines.slice(i, endIdx).join("\n"))
      const markdownBefore = trimDuplicateTrailingHeading(lines.slice(0, i).join("\n"), openUiCode)
      const markdownAfter = lines.slice(endIdx).join("\n").trim()
      return { markdownBefore, openUiCode, markdownAfter }
    }
  }

  return { markdownBefore: "", openUiCode: "", markdownAfter: "" }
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

function ToolStepRow({ step }: { step: AgentToolStep }) {
  const [expanded, setExpanded] = useState(false)
  const meta = getToolMeta(step.name)
  const obj = summarizeArgs(step.args)
  const isLive = step.status === "running"
  const isErr = step.status === "error"
  const hasDetail = Boolean((step.args && step.args !== "{}") || step.output)
  const dur = formatMs(step.durationMs)
  const size = formatBytes(step.outputBytes)

  return (
    <li className="list-none">
      <div
        role={hasDetail ? "button" : undefined}
        tabIndex={hasDetail ? 0 : undefined}
        aria-expanded={hasDetail ? expanded : undefined}
        onClick={() => hasDetail && setExpanded((v) => !v)}
        onKeyDown={(e) => {
          if (hasDetail && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault()
            setExpanded((v) => !v)
          }
        }}
        className={`cc-step cc-tool-${meta.kind}${isLive ? " is-live" : ""}${isErr ? " is-failed" : ""}${hasDetail ? " cursor-pointer" : ""}`}
      >
        <ToolIcon kind={meta.kind} />
        <span className="cc-step-verb">{isLive ? meta.running : meta.done}</span>
        {obj && (
          <code className="cc-step-code" title={obj}>
            {obj}
          </code>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {dur && <span className="font-mono text-[10.5px] tabular-nums text-(--muted)">{dur}</span>}
          {!dur && size && <span className="font-mono text-[10.5px] tabular-nums text-(--muted)">{size}</span>}
          {isErr && <small className="cc-step-failed">failed</small>}
          {hasDetail && (
            <AppIcon
              icon={expanded ? ChevronDownIcon : ChevronRightIcon}
              className="size-3 text-(--muted)"
            />
          )}
        </span>
      </div>

      {expanded && hasDetail && (
        <div className="mt-1 ml-2 space-y-1.5 rounded-[8px] border border-(--border-pixel) bg-(--bg) p-2.5 text-[11px]">
          {step.args && step.args !== "{}" && (
            <div>
              <div className="mb-1 font-mono text-[10px] uppercase tracking-wider text-(--muted)">
                Arguments
              </div>
              <pre className="max-h-36 overflow-auto rounded-md bg-(--bg-card) p-2 font-mono text-[11px] leading-relaxed text-(--cream-dark) scroll-thin">
                {formatJsonPretty(step.args)}
              </pre>
            </div>
          )}
          {step.output && (
            <div>
              <div className="mb-1 flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-(--muted)">
                <span>Result</span>
                {size && <span className="tabular-nums">{size}</span>}
              </div>
              <pre className="max-h-48 overflow-auto rounded-md bg-(--bg-card) p-2 font-mono text-[11px] leading-relaxed text-(--cream-dark) scroll-thin">
                {formatJsonPretty(step.output)}
              </pre>
            </div>
          )}
        </div>
      )}
    </li>
  )
}

export const AgentTurn = memo(function AgentTurn({
  turn,
  latest,
  onAction,
}: {
  turn: AgentTurnData
  latest: boolean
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
        <div className="cc-user-bubble">{turn.question}</div>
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
                    <AppIcon icon={StopIcon} className="size-3.5 shrink-0 text-(--muted)" />
                  ) : failed ? (
                    <AppIcon icon={CircleAlertIcon} className="size-3.5 shrink-0 text-(--sev-high)" />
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
                  <div className={markdownBefore ? "mt-3" : undefined}>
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
          <p className="rounded-[10px] border border-(--sev-high)/30 bg-(--sev-high)/10 px-3 py-2 text-[12px] text-(--sev-high)">
            {turn.error || "No response was returned."}
          </p>
        ) : stopped ? (
          <p className="text-[12px] text-(--muted)">Stopped before answering.</p>
        ) : null}

        {/* Quiet action footer */}
        {!running && canCopy && (
          <footer className="cc-turn-foot" role="group" aria-label="Answer actions">
            <CopyAnswerButton text={turn.content} />
            {turn.elapsedMs != null && (
              <span className="ml-auto font-mono text-[11px] tabular-nums text-(--muted)">
                {workedFor(turn.elapsedMs)}
              </span>
            )}
          </footer>
        )}
      </article>
    </section>
  )
})

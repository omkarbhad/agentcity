"use client"

import { memo, useEffect, useState } from "react"
import { Renderer, type ActionEvent } from "@openuidev/react-lang"
import {
  RiCheckLine,
  RiArrowDownSLine,
  RiErrorWarningLine,
  RiFileCopyLine,
  RiFileTextLine,
  RiGitBranchLine,
  RiSearchLine,
  RiStopFill,
  RiTerminalBoxLine,
} from "@remixicon/react"
import { library } from "@/lib/openui"
import { MarkdownPreview } from "./markdown-preview"

export interface AgentToolStep {
  id: string
  name: string
  args?: string
  status: "running" | "done" | "error"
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
      return <RiGitBranchLine aria-hidden="true" />
    case "search":
      return <RiSearchLine aria-hidden="true" />
    case "file":
      return <RiFileTextLine aria-hidden="true" />
    default:
      return <RiTerminalBoxLine aria-hidden="true" />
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

function workedFor(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000))
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
}

function useElapsed(running: boolean, startedAt: number): number {
  const [seconds, setSeconds] = useState(() =>
    running ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0
  )
  useEffect(() => {
    if (!running) return
    const tick = () => setSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)))
    tick()
    const id = window.setInterval(tick, 1000)
    return () => window.clearInterval(id)
  }, [running, startedAt])
  return seconds
}

/** 's signature 3×3 pixel mark beside a finished turn's "Worked for" line. */
function PixelMark() {
  return (
    <span className="cc-pixels" aria-hidden="true">
      {Array.from({ length: 9 }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  )
}

function looksLikeOpenUiLang(text: string): boolean {
  const t = text.trimStart()
  return /^root\s*=/.test(t) || /^\w+\s*=\s*(Stack|Card|CodeCity\w+|TextContent|Table|BarChart|LineChart|PieChart|Tabs|Callout|Accordion)\s*\(/.test(t)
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
          <RiFileCopyLine className="size-3.5" />
        </span>
        <span data-on={copied ? "" : undefined}>
          <RiCheckLine className="size-3.5" />
        </span>
      </span>
      <span>{copied ? "Copied" : "Copy"}</span>
    </button>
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

  const seconds = useElapsed(running, turn.startedAt)
  const latestTool = turn.tools[turn.tools.length - 1]
  const activeMeta = latestTool ? getToolMeta(latestTool.name) : null
  const activeObj = latestTool ? summarizeArgs(latestTool.args) : undefined

  const label = running
    ? activeMeta
      ? [activeMeta.running, activeObj].filter(Boolean).join(" · ")
      : "Thinking…"
    : stopped
      ? turn.elapsedMs != null
        ? `Stopped after ${workedFor(turn.elapsedMs)}`
        : "Stopped"
      : failed
        ? "Couldn't finish"
        : turn.elapsedMs != null
          ? `Worked for ${workedFor(turn.elapsedMs)}`
          : "Worked"

  const isOpenUi = looksLikeOpenUiLang(turn.content)
  const canCopy = !running && turn.content.trim().length > 0

  return (
    <section className="cc-turn-block" data-turn-id={turn.id}>
      {/* User message bubble (asymmetric pill) */}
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
                <span className="cc-worked-spin" aria-hidden="true" />
              ) : stopped ? (
                <RiStopFill className="size-3.5 shrink-0 text-(--muted)" aria-hidden="true" />
              ) : failed ? (
                <RiErrorWarningLine className="size-3.5 shrink-0 text-(--sev-high)" aria-hidden="true" />
              ) : (
                <PixelMark />
              )}
              <span className={`cc-worked-label${running ? " cc-shimmer" : ""}`}>{label}</span>
              {running && <span className="cc-worked-time">{seconds}s</span>}
              {!running && hasSteps && (
                <span className="cc-worked-count">
                  {turn.tools.length} {turn.tools.length === 1 ? "step" : "steps"}
                </span>
              )}
              {hasSteps && (
                <RiArrowDownSLine
                  className={`cc-worked-chevron size-4${open ? " is-open" : ""}`}
                  aria-hidden="true"
                />
              )}
            </button>

            {hasSteps && open && (
              <div className="cc-worked-panel">
                <ol className="cc-steps" aria-label="Tool calls">
                  {turn.tools.map((step) => {
                    const meta = getToolMeta(step.name)
                    const obj = summarizeArgs(step.args)
                    const isLive = step.status === "running"
                    const isErr = step.status === "error"
                    return (
                      <li
                        key={step.id}
                        className={`cc-step cc-tool-${meta.kind}${isLive ? " is-live" : ""}${isErr ? " is-failed" : ""}`}
                      >
                        <ToolIcon kind={meta.kind} />
                        <span className="cc-step-verb">{isLive ? meta.running : meta.done}</span>
                        {obj && (
                          <code className="cc-step-code" title={obj}>
                            {obj}
                          </code>
                        )}
                        {isErr && <small className="cc-step-failed">failed</small>}
                        {isLive && <span className="cc-tool-pulse" aria-label="running" />}
                      </li>
                    )
                  })}
                </ol>
              </div>
            )}
          </div>
        )}

        {/* Answer body: OpenUI interactive Renderer or Markdown */}
        {turn.content.trim().length > 0 ? (
          <div className="cc-agent-answer">
            {isOpenUi ? (
              <Renderer
                library={library}
                response={turn.content}
                isStreaming={running}
                onAction={onAction}
              />
            ) : (
              <MarkdownPreview source={turn.content} compact />
            )}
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

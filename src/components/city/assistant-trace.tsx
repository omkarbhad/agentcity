"use client"

import { useEffect, useMemo, useState } from "react"
import { listen } from "@tauri-apps/api/event"
import { Button } from "@/components/base/buttons/button"
import { EmptyState } from "@/components/ui/empty-state"
import { clearOpenUiTrace, getOpenUiTrace, type OpenUiTraceEvent } from "@/lib/tauri"
import { cx } from "@/utils/cx"

const SLOW_ROUND_MS = 4000
const SLOW_TOOL_MS = 200
const KEPT_EVENTS = 600

const num = (v: unknown) => (typeof v === "number" ? v : null)
const duration = (ms: number | null) => (ms === null ? "" : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`)
const size = (chars: number | null) => (chars === null ? "" : `${(chars / 1024).toFixed(1)} KB`)
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`
const join = (parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(", ")

/** What happened in one step, in words. */
function describe({ kind, detail }: OpenUiTraceEvent): string {
  if (kind === "error") return String(detail.body ?? "")
  if (kind === "tool") {
    return join([detail.error ? "failed" : "", size(num(detail.outputBytes)), String(detail.args ?? "").slice(0, 60)])
  }
  const usage = detail.usage as { prompt_tokens?: number; completion_tokens?: number } | null | undefined
  const firstWord = num(detail.firstTokenMs)
  return join([
    firstWord !== null && `first word after ${duration(firstWord)}`,
    num(detail.requestChars) !== null && `${size(num(detail.requestChars))} sent`,
    usage && `${usage.prompt_tokens ?? "?"} tokens in, ${usage.completion_tokens ?? "?"} out`,
    count(num(detail.toolCalls) ?? 0, "tool call"),
  ])
}

function isSlow({ kind, durMs }: OpenUiTraceEvent): boolean {
  if (kind === "round") return (durMs ?? 0) > SLOW_ROUND_MS
  return kind === "tool" && (durMs ?? 0) > SLOW_TOOL_MS
}

/** How long each request to the model and each tool call took, newest question first. */
export function AssistantTrace({ onClose }: { onClose: () => void }) {
  const [events, setEvents] = useState<OpenUiTraceEvent[]>([])

  useEffect(() => {
    let alive = true
    let unlisten: (() => void) | undefined
    void getOpenUiTrace().then((list) => alive && setEvents(list))
    void listen<OpenUiTraceEvent>("openui:trace", (e) => {
      setEvents((prev) => [...prev.filter((p) => p.seq !== e.payload.seq), e.payload].slice(-KEPT_EVENTS))
    }).then((fn) => {
      if (alive) unlisten = fn
      else fn()
    })
    return () => {
      alive = false
      unlisten?.()
    }
  }, [])

  const turns = useMemo(() => {
    const byRequest = new Map<string, OpenUiTraceEvent[]>()
    for (const e of events) byRequest.set(e.requestId, [...(byRequest.get(e.requestId) ?? []), e])
    return [...byRequest].map(([id, list]) => ({ id, events: list.sort((a, b) => a.seq - b.seq) })).reverse()
  }, [events])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 pr-2.5 pb-1 pl-4">
        <h3 className="flex-1 text-[13px] text-text-tertiary">Timings</h3>
        {turns.length > 0 && (
          <Button
            variant="quiet"
            size="xs"
            onClick={() => {
              void clearOpenUiTrace()
              setEvents([])
            }}
          >
            Clear
          </Button>
        )}
        <Button variant="quiet" size="xs" onClick={onClose}>
          Back to the chat
        </Button>
      </div>
      {turns.length === 0 ? (
        <EmptyState title="Nothing measured yet" description="Ask something to see how long each step takes." />
      ) : (
        <div className="scroll-thin min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-2 text-[12px]">
          {turns.map((turn) => {
            const start = turn.events.find((e) => e.kind === "turn_start")
            const end = turn.events.find((e) => e.kind === "turn_end")
            const failed = end?.detail.completedOk === false || turn.events.some((e) => e.kind === "error")
            return (
              <section key={turn.id}>
                <h4 className="flex items-baseline gap-2 text-[13px]">
                  <span className="min-w-0 flex-1 truncate text-text-primary">{start?.name ?? turn.id.slice(0, 8)}</span>
                  <span className={cx("tabular-nums", failed ? "text-(--sev-high)" : "text-text-tertiary")}>
                    {!end ? "Running" : join([failed && "Failed", duration(end.durMs)])}
                  </span>
                </h4>
                <ul className="mt-1">
                  {turn.events
                    .filter((e) => e.kind === "round" || e.kind === "tool" || e.kind === "error")
                    .map((e) => (
                      <li key={e.seq} className="flex gap-3 py-1 leading-[1.45]">
                        <span className="w-20 shrink-0 truncate text-text-secondary">{e.name}</span>
                        <span className="min-w-0 flex-1 break-words text-text-tertiary">{describe(e)}</span>
                        <span
                          title={isSlow(e) ? "Slow" : undefined}
                          className={cx("w-14 shrink-0 text-right tabular-nums", isSlow(e) ? "text-(--sev-med)" : "text-text-secondary")}
                        >
                          {duration(e.durMs)}
                        </span>
                      </li>
                    ))}
                </ul>
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}

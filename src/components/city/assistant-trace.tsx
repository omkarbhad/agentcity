"use client"

import { useEffect, useMemo, useState } from "react"
import { listen } from "@tauri-apps/api/event"
import { PulseIcon, Trash2Icon, XIcon } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Button } from "@/components/base/buttons/button"
import { Chip } from "@/components/base/badges/chip"
import { clearOpenUiTrace, getOpenUiTrace, type OpenUiTraceEvent } from "@/lib/tauri"

const SLOW_ROUND_MS = 4000
const SLOW_TOOL_MS = 200

const ms = (v: number | null | undefined) =>
  v == null ? "–" : v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${v}ms`
const kb = (n: unknown) => (typeof n === "number" ? `${(n / 1024).toFixed(1)}kB` : "–")
const num = (v: unknown) => (typeof v === "number" ? v : null)

interface Turn {
  requestId: string
  events: OpenUiTraceEvent[]
}

/** Per-turn timeline of the Assistant harness: model rounds (TTFB, first token, tokens) and tool calls. */
export function AssistantTrace({
  className,
  onClose,
  demoEvents,
}: {
  className?: string
  onClose?: () => void
  demoEvents?: OpenUiTraceEvent[]
}) {
  const [events, setEvents] = useState<OpenUiTraceEvent[]>(demoEvents ?? [])

  useEffect(() => {
    if (demoEvents) {
      setEvents(demoEvents)
      return
    }
    let alive = true
    let unlisten: (() => void) | undefined
    void getOpenUiTrace().then((list) => alive && setEvents(list))
    void listen<OpenUiTraceEvent>("openui:trace", (e) => {
      setEvents((prev) => [...prev.filter((p) => p.seq !== e.payload.seq), e.payload].slice(-600))
    }).then((fn) => {
      if (alive) unlisten = fn
      else fn()
    })
    return () => {
      alive = false
      unlisten?.()
    }
  }, [demoEvents])

  const turns = useMemo<Turn[]>(() => {
    const map = new Map<string, OpenUiTraceEvent[]>()
    for (const e of events) {
      const list = map.get(e.requestId) ?? []
      list.push(e)
      map.set(e.requestId, list)
    }
    return [...map.entries()]
      .map(([requestId, list]) => ({ requestId, events: list.sort((a, b) => a.seq - b.seq) }))
      .reverse()
  }, [events])

  return (
    <div className={`flex min-h-0 flex-col bg-(--bg) ${className ?? ""}`}>
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-(--border-pixel) px-3.5">
        <div className="flex items-center gap-2">
          <AppIcon icon={PulseIcon} className="size-3.5 text-primary" />
          <span className="text-[12.5px] font-semibold text-(--cream)">Trace</span>
          <span className="font-mono text-[11px] text-(--muted)">
            · {turns.length} {turns.length === 1 ? "turn" : "turns"}
          </span>
        </div>
        <div className="flex items-center gap-0.5">
          <Button
            variant="quiet"
            size="small"
            iconOnly
            leadingIcon={Trash2Icon}
            aria-label="Clear trace"
            title="Clear trace"
            onClick={() => {
              void clearOpenUiTrace()
              setEvents([])
            }}
          />
          {onClose && (
            <Button
              variant="quiet"
              size="small"
              iconOnly
              leadingIcon={XIcon}
              aria-label="Close trace"
              title="Close trace"
              onClick={onClose}
            />
          )}
        </div>
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-3.5 py-2.5">
        {turns.length === 0 && (
          <p className="py-6 text-center text-[12px] text-(--muted)">
            Send a message in Assistant to record round and tool timings.
          </p>
        )}
        {turns.map((turn) => {
          const start = turn.events.find((e) => e.kind === "turn_start")
          const end = turn.events.find((e) => e.kind === "turn_end")
          const failed = end?.detail.completedOk === false || turn.events.some((e) => e.kind === "error")
          return (
            <section key={turn.requestId} className="mb-2 rounded-lg border border-(--border-pixel) bg-(--bg) p-2">
              <header className="mb-1 flex items-center gap-1.5">
                <span className="font-mono text-[11px] text-(--cream)">{start?.name ?? turn.requestId.slice(0, 8)}</span>
                <Chip variant="caption" color={!end ? "yellow" : failed ? "rose" : "lime"}>
                  {!end ? "running" : failed ? "failed" : "ok"}
                </Chip>
                <span className="ml-auto font-mono text-[11px] text-(--muted)">{ms(end?.durMs)}</span>
              </header>
              {start && (
                <p className="mb-1.5 font-mono text-[10.5px] text-(--muted)">
                  system {kb(start.detail.systemChars)} · history{" "}
                  {num(start.detail.historyMessages) ?? 0}{" "}
                  {(num(start.detail.historyMessages) ?? 0) === 1 ? "msg" : "msgs"} /{" "}
                  {kb(start.detail.historyChars)}
                </p>
              )}
              <ul className="space-y-1">
                {turn.events
                  .filter((e) => e.kind === "round" || e.kind === "tool" || e.kind === "error")
                  .map((e) => {
                    const slow = e.kind === "round" ? (e.durMs ?? 0) > SLOW_ROUND_MS : e.kind === "tool" && (e.durMs ?? 0) > SLOW_TOOL_MS
                    const usage = e.detail.usage as { prompt_tokens?: number; completion_tokens?: number } | null | undefined
                    return (
                      <li key={e.seq} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 font-mono text-[11px] leading-5">
                        <span className="w-[72px] shrink-0 truncate text-(--cream-dark)">{e.name}</span>
                        <span className={slow ? "w-12 shrink-0 text-right text-status-rose-text" : "w-12 shrink-0 text-right text-(--cream)"}>
                          {ms(e.durMs)}
                        </span>
                        <span className="min-w-0 flex-1 break-words text-(--muted)">
                          {e.kind === "round" &&
                            `ttfb ${ms(num(e.detail.ttfbMs))} · 1st ${ms(num(e.detail.firstTokenMs))} · req ${kb(e.detail.requestChars)}${
                              usage ? ` · ${usage.prompt_tokens ?? "?"}→${usage.completion_tokens ?? "?"} tok` : ""
                            } · ${num(e.detail.toolCalls) ?? 0} tools${num(e.detail.reasoningChars) ? " · thinking" : ""}`}
                          {e.kind === "tool" &&
                            `${kb(e.detail.outputBytes)}${e.detail.error ? " · error" : ""} · ${String(e.detail.args ?? "").slice(0, 60)}`}
                          {e.kind === "error" && String(e.detail.body ?? "")}
                        </span>
                      </li>
                    )
                  })}
              </ul>
            </section>
          )
        })}
      </div>
    </div>
  )
}

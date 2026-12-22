"use client"

import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Chip, type ChipColor } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { Button } from "@/components/base/buttons/button"
import { AppIcon } from "@/components/ui/app-icon"
import { CheckIcon, ChevronRightIcon, CopyIcon, Trash2Icon } from "@/components/ui/icons"
import { clearErrors, listErrors, type ErrorReport, type RecordedError } from "@/lib/tauri"

const SOURCES: Record<RecordedError["source"], { label: string; color: ChipColor }> = {
  crash: { label: "Crash", color: "rose" },
  interface: { label: "Interface", color: "orange" },
  request: { label: "Request", color: "blue" },
  backend: { label: "Backend", color: "neutral" },
}

/** The report as plain text, for a bug report. */
export function reportText({ entries, version, platform }: ErrorReport): string {
  const blocks = entries.map((e) => {
    const times = e.count === 1 ? "" : `${e.count} times, last `
    return `[${e.source}] ${e.message}\n(${times}${new Date(e.lastMs).toISOString()})\n${e.detail}`.trim()
  })
  return [`Agentcity ${version} on ${platform}`, ...blocks].join("\n\n")
}

/** Copies every recorded error, read at the click so the newest is included. */
export function CopyReport({ size }: { size?: "xs" }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle")

  const copy = () => {
    listErrors()
      .then((report) => navigator.clipboard.writeText(reportText(report)))
      .then(() => setState("copied"), () => setState("failed"))
      .then(() => window.setTimeout(() => setState("idle"), 1500))
  }

  return (
    <Button variant="secondary" size={size} onClick={copy}>
      <AppIcon icon={state === "copied" ? CheckIcon : CopyIcon} className="size-3.5" />
      {state === "copied" ? "Copied" : state === "failed" ? "Could not copy" : "Copy report"}
    </Button>
  )
}

/** Recent errors, kept on this computer. */
export function DiagnosticsSettings() {
  const { data, error, refetch } = useQuery({
    queryKey: ["errors"],
    queryFn: listErrors,
    staleTime: 0,
    retry: false,
  })
  const entries = data?.entries ?? []

  return (
    <div className="max-w-[640px]">
      <div className="flex h-6 items-center justify-between gap-4">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-[-0.01em] text-text-primary">
          Recent errors
          {entries.length > 0 && <Counter color="neutral">{entries.length}</Counter>}
        </h3>
        {entries.length > 0 && (
          <div className="flex shrink-0 gap-1.5">
            <CopyReport size="xs" />
            <Button variant="quiet" size="xs" onClick={() => void clearErrors().then(() => refetch())}>
              <AppIcon icon={Trash2Icon} className="size-3.5" />
              Clear
            </Button>
          </div>
        )}
      </div>
      <p className="mt-0.5 mb-3 text-[11.5px] text-text-tertiary">
        Kept on this computer and never sent. Copy the report to add it to a bug report.
      </p>

      {error ? (
        <p role="alert" className="text-[12px] text-(--sev-high)">{error.message}</p>
      ) : data && entries.length === 0 ? (
        <p className="rounded-xl border border-separator-border px-3 py-6 text-center text-[12px] text-text-tertiary">
          Nothing has gone wrong.
        </p>
      ) : (
        <ul className="divide-y divide-separator-border overflow-hidden rounded-xl border border-separator-border">
          {entries.map((e) => (
            <li key={`${e.source}\n${e.message}\n${e.detail}`}>
              <details className="group">
                <summary className="flex cursor-pointer list-none items-start gap-2 px-3 py-2 text-[12px] outline-none hover:bg-background-secondary-default/50 focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:ring-inset">
                  <AppIcon
                    icon={ChevronRightIcon}
                    className="mt-0.5 size-3 shrink-0 text-text-tertiary transition-transform group-open:rotate-90"
                  />
                  <span className="w-15 shrink-0">
                    <Chip variant="caption" color={SOURCES[e.source].color} className="py-0 text-[10.5px]">
                      {SOURCES[e.source].label}
                    </Chip>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 break-words text-text-primary group-open:line-clamp-none">
                      {e.message}
                    </span>
                    <span className="mt-0.5 block text-[11px] tabular-nums text-text-tertiary">
                      {new Date(e.lastMs).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                      {e.count > 1 && ` · ${e.count.toLocaleString()} times`}
                    </span>
                  </span>
                </summary>
                {e.detail && (
                  <pre className="max-h-60 overflow-auto border-t border-separator-border bg-background-secondary-default/50 px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-text-secondary scroll-thin">
                    {e.detail}
                  </pre>
                )}
              </details>
            </li>
          ))}
        </ul>
      )}

      {data && (
        <p className="mt-3 text-[11px] break-all text-text-tertiary">
          Agentcity {data.version} on {data.platform} · {data.path}
        </p>
      )}
    </div>
  )
}

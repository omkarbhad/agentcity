"use client"

import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Button } from "@/components/base/buttons/button"
import { AppIcon } from "@/components/ui/app-icon"
import { CheckIcon, ChevronRightIcon, CopyIcon, Trash2Icon } from "@/components/ui/icons"
import { clearErrors, listErrors, type ErrorReport, type RecordedError } from "@/lib/tauri"
import { ProblemText, SettingGroup, SettingRow } from "./setting-rows"

const SOURCES: Record<RecordedError["source"], string> = {
  crash: "Crash",
  interface: "Interface",
  request: "Request",
  backend: "Backend",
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
export function CopyReport({ size }: { size?: "xs" | "small" }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle")

  const copy = () => {
    listErrors()
      .then((report) => navigator.clipboard.writeText(reportText(report)))
      .then(() => setState("copied"), () => setState("failed"))
      .then(() => window.setTimeout(() => setState("idle"), 1500))
  }

  return (
    <Button variant="quiet" size={size} leadingIcon={state === "copied" ? CheckIcon : CopyIcon} onClick={copy}>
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
    <SettingGroup
      title="Recent errors"
      note={
        <>
          Kept on this computer and never sent. Copy the report to add it to a bug report.
          {data && (
            <span title={data.path} className="mt-1 block truncate">
              Agentcity {data.version} on {data.platform}, {data.path}
            </span>
          )}
          {data?.logPath && (
            <span title={data.logPath} className="block truncate">
              Full log: {data.logPath}
            </span>
          )}
        </>
      }
      action={
        entries.length > 0 && (
          <span className="flex shrink-0 gap-1">
            <CopyReport size="xs" />
            <Button variant="quiet" size="xs" leadingIcon={Trash2Icon} onClick={() => void clearErrors().then(() => refetch())}>
              Clear
            </Button>
          </span>
        )
      }
    >
      {error && (
        <div className="py-4">
          <ProblemText>{error.message}</ProblemText>
        </div>
      )}
      {data && entries.length === 0 && <SettingRow title="Nothing has gone wrong" />}
      {entries.map((e) => (
        <details key={`${e.source}\n${e.message}\n${e.detail}`} className="group">
          <summary className="flex cursor-pointer list-none items-start gap-3 rounded-[14px] px-4 py-2.5 text-[13px] transition-colors hover:bg-(--hover)">
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 break-words text-text-primary group-open:line-clamp-none">{e.message}</span>
              <span className="mt-0.5 block text-[12px] tabular-nums text-text-tertiary">
                {SOURCES[e.source]}, {new Date(e.lastMs).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                {e.count > 1 && `, ${e.count.toLocaleString()} times`}
              </span>
            </span>
            <AppIcon
              icon={ChevronRightIcon}
              className="mt-0.5 size-3.5 shrink-0 text-text-tertiary transition-transform group-open:rotate-90"
            />
          </summary>
          {e.detail && (
            <pre className="max-h-60 overflow-auto px-4 pb-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words text-text-secondary scroll-thin">
              {e.detail}
            </pre>
          )}
        </details>
      ))}
    </SettingGroup>
  )
}

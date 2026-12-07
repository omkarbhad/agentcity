"use client"

import { useCallback, useMemo, useState } from "react"
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  SearchIcon,
  TriangleAlertIcon,
  XIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { cn } from "@codecity/ui/lib/utils"
import { JsonViewer } from "./json-viewer"

const PAGE_SIZE = 200
const SUMMARY_KEYS = [
  "task_id",
  "id",
  "name",
  "title",
  "event",
  "type",
  "role",
  "method",
  "model",
  "action",
  "target",
  "path",
  "message",
  "query",
  "prompt",
]
const STATUS_KEYS = ["outcome", "status", "result", "level", "state", "severity"]

interface JsonlRecord {
  index: number
  lineNumber: number
  raw: string
  value: unknown
  error: string | null
  summary: string
  badge: { label: string; tone: "ok" | "high" | "med" | "low" } | null
}

function extractBadge(val: unknown): JsonlRecord["badge"] {
  if (!val || typeof val !== "object" || Array.isArray(val)) return null
  const rec = val as Record<string, unknown>
  for (const k of STATUS_KEYS) {
    const v = rec[k]
    if (typeof v === "string" && v.trim()) {
      const low = v.trim().toLowerCase()
      if (/(fail|error|err|fatal|critical|high|reject|crash|oom)/.test(low)) {
        return { label: v.trim(), tone: "high" }
      }
      if (/(success|pass|ok|done|complete|valid|healthy)/.test(low)) {
        return { label: v.trim(), tone: "ok" }
      }
      if (/(warn|pending|retry|skip|timeout|med)/.test(low)) {
        return { label: v.trim(), tone: "med" }
      }
      return { label: v.trim(), tone: "low" }
    }
  }
  return null
}

function badgeClasses(tone: "ok" | "high" | "med" | "low") {
  switch (tone) {
    case "high":
      return "border-(--sev-high)/30 bg-(--sev-high)/12 text-(--sev-high)"
    case "ok":
      return "border-(--sev-ok)/30 bg-(--sev-ok)/12 text-(--sev-ok)"
    case "med":
      return "border-(--sev-med)/30 bg-(--sev-med)/12 text-(--sev-med)"
    default:
      return "border-(--sev-low)/30 bg-(--sev-low)/12 text-(--sev-low)"
  }
}

function cellColorClass(val: unknown): string {
  if (val === null || val === undefined) return "text-(--dim) italic"
  if (typeof val === "string") {
    const low = val.toLowerCase()
    if (low === "failure" || low === "failed" || low === "error") return "text-(--sev-high) font-medium"
    if (low === "success" || low === "passed" || low === "ok") return "text-(--sev-ok) font-medium"
    return "text-(--syn-string)"
  }
  if (typeof val === "number") return "text-(--syn-number)"
  if (typeof val === "boolean") return "text-(--syn-keyword)"
  if (Array.isArray(val)) return "text-(--syn-function)"
  return "text-(--syn-property)"
}

function summarizeValue(val: unknown): string {
  if (val === null) return "null"
  if (typeof val !== "object") return String(val).slice(0, 120)
  if (Array.isArray(val)) return `[${val.length} items]`
  const rec = val as Record<string, unknown>
  const keys = Object.keys(rec)
  const parts: string[] = []
  for (const k of SUMMARY_KEYS) {
    if (k in rec && rec[k] !== null && rec[k] !== undefined && typeof rec[k] !== "object") {
      const str = String(rec[k]).replace(/\s+/g, " ").trim()
      if (str) parts.push(`${k}: ${str.length > 42 ? `${str.slice(0, 41)}…` : str}`)
      if (parts.length >= 2) break
    }
  }
  if (parts.length > 0) return parts.join(" · ")
  if (keys.length === 0) return "{}"
  return `{${keys.slice(0, 4).join(", ")}${keys.length > 4 ? ", …" : ""}}`
}

function formatCell(val: unknown): string {
  if (val === undefined) return "—"
  if (val === null) return "null"
  if (typeof val === "string") return val.length > 64 ? `${val.slice(0, 63)}…` : val
  if (typeof val === "number" || typeof val === "boolean") return String(val)
  if (Array.isArray(val)) return `[${val.length}]`
  return `{${Object.keys(val as Record<string, unknown>).length}}`
}

export interface JsonlViewerProps {
  source: string
}

export function JsonlViewer({ source }: JsonlViewerProps) {
  const [query, setQuery] = useState("")
  const [mode, setMode] = useState<"split" | "table">("split")
  const [onlyErrors, setOnlyErrors] = useState(false)
  const [selectedIdx, setSelectedIdx] = useState<number>(0)
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE)
  const [copied, setCopied] = useState<"record" | "array" | null>(null)

  const parsed = useMemo(() => {
    const rawLines = source.split(/\r?\n/)
    const records: JsonlRecord[] = []
    let errorCount = 0
    const keyFreq = new Map<string, number>()

    for (let i = 0; i < rawLines.length; i++) {
      const raw = rawLines[i].trim()
      if (!raw) continue
      const idx = records.length
      try {
        const value = JSON.parse(raw)
        if (value && typeof value === "object" && !Array.isArray(value)) {
          for (const k of Object.keys(value as Record<string, unknown>)) {
            keyFreq.set(k, (keyFreq.get(k) ?? 0) + 1)
          }
        }
        records.push({
          index: idx,
          lineNumber: i + 1,
          raw,
          value,
          error: null,
          summary: summarizeValue(value),
          badge: extractBadge(value),
        })
      } catch (e) {
        errorCount++
        records.push({
          index: idx,
          lineNumber: i + 1,
          raw,
          value: null,
          error: e instanceof Error ? e.message : "Invalid JSON",
          summary: raw.slice(0, 120),
          badge: null,
        })
      }
    }

    // Top 6 most frequent columns for Table mode
    const columns = [...keyFreq.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([k]) => k)

    return { records, errorCount, columns }
  }, [source])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return parsed.records.filter((r) => {
      if (onlyErrors && !r.error) return false
      if (!q) return true
      return (
        r.raw.toLowerCase().includes(q) ||
        String(r.lineNumber).includes(q) ||
        `#${r.index + 1}`.includes(q)
      )
    })
  }, [parsed.records, query, onlyErrors])

  const activeRecord = useMemo(() => {
    if (filtered.length === 0) return null
    return filtered.find((r) => r.index === selectedIdx) ?? filtered[0]
  }, [filtered, selectedIdx])

  const activePos = activeRecord ? filtered.findIndex((r) => r.index === activeRecord.index) : -1

  const stepRecord = useCallback(
    (delta: number) => {
      if (filtered.length === 0 || activePos < 0) return
      const nextPos = Math.max(0, Math.min(filtered.length - 1, activePos + delta))
      setSelectedIdx(filtered[nextPos].index)
    },
    [activePos, filtered]
  )

  const copyText = useCallback((kind: "record" | "array", text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(kind)
      window.setTimeout(() => setCopied(null), 1500)
    })
  }, [])

  const visibleRows = filtered.slice(0, visibleLimit)

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      {/* Toolbar */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-deep) px-3">
        <div className="flex min-w-0 items-center gap-2">
          <div className="cc-seg" role="group" aria-label="JSONL layout">
            <button
              type="button"
              aria-pressed={mode === "split"}
              onClick={() => setMode("split")}
              className="cc-seg-btn h-5 px-2 text-[11.5px]"
            >
              Records
            </button>
            <button
              type="button"
              aria-pressed={mode === "table"}
              onClick={() => setMode("table")}
              className="cc-seg-btn h-5 px-2 text-[11.5px]"
            >
              Table
            </button>
          </div>

          <div className="relative w-[190px] max-w-[35vw]">
            <AppIcon icon={SearchIcon} className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-(--muted)" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter records…"
              aria-label="Filter JSONL records"
              className="h-6 w-full rounded-md border border-(--border-pixel) bg-(--bg-card) pl-6 pr-6 text-[11.5px] text-(--cream) outline-none placeholder:text-(--muted) focus:border-(--border-light) [&::-webkit-search-cancel-button]:hidden"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear filter"
                className="absolute right-1 top-1/2 -translate-y-1/2 text-(--muted) hover:text-(--cream)"
              >
                <AppIcon icon={XIcon} className="size-3" />
              </button>
            )}
          </div>

          <span className="shrink-0 font-mono text-[11px] tabular-nums text-(--muted)">
            {filtered.length === parsed.records.length
              ? `${parsed.records.length.toLocaleString()} records`
              : `${filtered.length.toLocaleString()} / ${parsed.records.length.toLocaleString()}`}
          </span>

          {parsed.errorCount > 0 && (
            <button
              type="button"
              onClick={() => setOnlyErrors((v) => !v)}
              aria-pressed={onlyErrors}
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10.5px] transition-colors",
                onlyErrors
                  ? "border-(--sev-med) bg-(--sev-med)/20 text-(--sev-med)"
                  : "border-(--sev-med)/30 bg-(--sev-med)/10 text-(--sev-med) hover:bg-(--sev-med)/20"
              )}
            >
              <AppIcon icon={TriangleAlertIcon} className="size-3" />
              {parsed.errorCount} invalid
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={activePos <= 0}
            onClick={() => stepRecord(-1)}
            title="Previous record"
            aria-label="Previous record"
            className="flex size-6 items-center justify-center rounded-md text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream) disabled:opacity-35"
          >
            <AppIcon icon={ChevronLeftIcon} className="size-3.5" />
          </button>
          <span className="min-w-[44px] text-center font-mono text-[11px] tabular-nums text-(--cream-dark)">
            {activePos >= 0 ? `#${activeRecord!.index + 1}` : "—"}
          </span>
          <button
            type="button"
            disabled={activePos < 0 || activePos >= filtered.length - 1}
            onClick={() => stepRecord(1)}
            title="Next record"
            aria-label="Next record"
            className="flex size-6 items-center justify-center rounded-md text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream) disabled:opacity-35"
          >
            <AppIcon icon={ChevronRightIcon} className="size-3.5" />
          </button>

          <span className="mx-1 h-3.5 w-px bg-(--border-pixel)" aria-hidden="true" />

          {activeRecord && (
            <button
              type="button"
              onClick={() =>
                copyText(
                  "record",
                  activeRecord.error
                    ? activeRecord.raw
                    : JSON.stringify(activeRecord.value, null, 2)
                )
              }
              className="inline-flex h-6 items-center gap-1 rounded-md border border-(--border-pixel) bg-(--bg-card) px-2 text-[11px] text-(--cream-dark) transition-colors hover:border-(--border-light) hover:text-(--cream)"
            >
              <AppIcon icon={copied === "record" ? CheckIcon : CopyIcon} className={cn("size-3", copied === "record" && "text-(--sev-ok)")} />
              {copied === "record" ? "Copied" : "Copy record"}
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              const valid = filtered.filter((r) => !r.error).map((r) => r.value)
              copyText("array", JSON.stringify(valid, null, 2))
            }}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-(--border-pixel) bg-(--bg-card) px-2 text-[11px] text-(--cream-dark) transition-colors hover:border-(--border-light) hover:text-(--cream)"
          >
            <AppIcon icon={copied === "array" ? CheckIcon : CopyIcon} className={cn("size-3", copied === "array" && "text-(--sev-ok)")} />
            {copied === "array" ? "Copied" : "Copy as JSON[]"}
          </button>
        </div>
      </div>

      {/* Body */}
      {parsed.records.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-[12.5px] text-(--muted)">
          Empty JSONL file
        </div>
      ) : mode === "table" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-auto">
            <table className="w-full border-collapse text-left text-[12px]">
              <thead className="sticky top-0 z-10 border-b border-(--border-pixel) bg-(--bg-deep) text-[11px] font-medium text-(--muted)">
                <tr>
                  <th className="w-12 px-3 py-2 font-mono">#</th>
                  <th className="w-14 px-2 py-2 font-mono">Line</th>
                  {parsed.columns.length > 0 ? (
                    parsed.columns.map((col) => (
                      <th key={col} className="max-w-[220px] truncate px-2.5 py-2 font-mono">
                        {col}
                      </th>
                    ))
                  ) : (
                    <th className="px-2.5 py-2">Value</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-(--border-pixel)">
                {visibleRows.map((rec) => {
                  const selected = activeRecord?.index === rec.index
                  const obj =
                    rec.value && typeof rec.value === "object" && !Array.isArray(rec.value)
                      ? (rec.value as Record<string, unknown>)
                      : null
                  return (
                    <tr
                      key={rec.index}
                      onClick={() => {
                        setSelectedIdx(rec.index)
                        setMode("split")
                      }}
                      className={cn(
                        "cursor-pointer transition-colors",
                        selected ? "bg-(--bg-on)" : "hover:bg-(--bg-raised)/60"
                      )}
                    >
                      <td className="px-3 py-1.5 font-mono text-[11px] tabular-nums text-(--muted)">
                        {rec.index + 1}
                      </td>
                      <td className="px-2 py-1.5 font-mono text-[11px] tabular-nums text-(--dim)">
                        {rec.lineNumber}
                      </td>
                      {parsed.columns.length > 0 ? (
                        parsed.columns.map((col) => (
                          <td
                            key={col}
                            className={cn(
                              "max-w-[240px] truncate px-2.5 py-1.5 font-mono text-[11.5px]",
                              rec.error ? "text-(--sev-med)" : obj ? cellColorClass(obj[col]) : "text-(--dim)"
                            )}
                          >
                            {rec.error ? "Invalid JSON" : obj ? formatCell(obj[col]) : "—"}
                          </td>
                        ))
                      ) : (
                        <td className="max-w-[400px] truncate px-2.5 py-1.5 font-mono text-[11.5px] text-(--cream-dark)">
                          {rec.summary}
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {filtered.length > visibleLimit && (
              <div className="flex justify-center border-t border-(--border-pixel) p-2">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((v) => v + PAGE_SIZE)}
                  className="rounded-md border border-(--border-light) bg-(--bg-card) px-3 py-1 text-[11.5px] text-(--cream-dark) hover:text-(--cream)"
                >
                  Load more ({(filtered.length - visibleLimit).toLocaleString()} remaining)
                </button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left: scrollable record stream */}
          <div className="flex w-[300px] shrink-0 flex-col overflow-hidden border-r border-(--border-pixel) bg-(--bg-deep)">
            <div className="flex-1 overflow-y-auto p-1.5 scroll-thin">
              {visibleRows.map((rec) => {
                const selected = activeRecord?.index === rec.index
                return (
                  <button
                    key={rec.index}
                    type="button"
                    onClick={() => setSelectedIdx(rec.index)}
                    className={cn(
                      "mb-0.5 flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-left transition-colors",
                      selected
                        ? "bg-(--bg-on) text-(--cream)"
                        : "text-(--cream-dark) hover:bg-(--bg-raised)/70 hover:text-(--cream)"
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="font-mono text-[11px] font-semibold tabular-nums text-(--cream)">
                          #{rec.index + 1}
                        </span>
                        {rec.badge && (
                          <span
                            className={cn(
                              "max-w-[110px] truncate rounded border px-1.5 py-px font-mono text-[9.5px] font-medium",
                              badgeClasses(rec.badge.tone)
                            )}
                          >
                            {rec.badge.label}
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-(--dim)">
                        L{rec.lineNumber}
                      </span>
                    </div>
                    {rec.error ? (
                      <span className="flex items-center gap-1 truncate text-[11px] text-(--sev-med)">
                        <AppIcon icon={TriangleAlertIcon} className="size-3 shrink-0" />
                        {rec.error}
                      </span>
                    ) : (
                      <span className="truncate font-mono text-[11px] text-(--syn-property)">
                        {rec.summary}
                      </span>
                    )}
                  </button>
                )
              })}
              {filtered.length > visibleLimit && (
                <button
                  type="button"
                  onClick={() => setVisibleLimit((v) => v + PAGE_SIZE)}
                  className="mt-1 w-full rounded-md border border-(--border-pixel) bg-(--bg-card) py-1.5 text-[11px] text-(--cream-dark) hover:border-(--border-light) hover:text-(--cream)"
                >
                  Load more ({(filtered.length - visibleLimit).toLocaleString()} left)
                </button>
              )}
            </div>
          </div>

          {/* Right: full JsonViewer for the selected record */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {activeRecord ? (
              activeRecord.error ? (
                <div className="flex flex-1 flex-col gap-3 overflow-auto p-4">
                  <div className="flex items-center gap-2 rounded-lg border border-(--sev-med)/30 bg-(--sev-med)/10 px-3 py-2 text-[12px] text-(--sev-med)">
                    <AppIcon icon={TriangleAlertIcon} className="size-4 shrink-0" />
                    <span>
                      Line {activeRecord.lineNumber}: {activeRecord.error}
                    </span>
                  </div>
                  <pre className="overflow-auto rounded-lg border border-(--border-pixel) bg-(--bg-card) p-3 font-mono text-[12px] leading-relaxed text-(--cream)">
                    {activeRecord.raw}
                  </pre>
                </div>
              ) : (
                <JsonViewer key={activeRecord.index} source={activeRecord.raw} editable={false} />
              )
            ) : (
              <div className="flex flex-1 items-center justify-center text-[12px] text-(--muted)">
                No matching records
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

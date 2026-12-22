"use client"

import { useEffect, useMemo, useState } from "react"
import {
  CheckIcon,
  CopyIcon,
  XIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Chip, type ChipColor } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { Button as BuiButton } from "@/components/base/buttons/button"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { formatBytes } from "@/lib/format-bytes"
import { DataGrid, type GridColumn, type GridSort } from "./data-grid"
import { ViewerMessage, ViewerSearch, ViewerToolbar } from "./viewer-bar"

interface HarNameValue {
  name: string
  value: string
}

interface HarPostData {
  mimeType?: string
  text?: string
  params?: HarNameValue[]
}

interface HarContent {
  size?: number
  mimeType?: string
  text?: string
  encoding?: string
}

interface RawHarEntry {
  startedDateTime?: string
  time?: number
  request?: {
    method?: string
    url?: string
    headers?: HarNameValue[]
    queryString?: HarNameValue[]
    postData?: HarPostData
  }
  response?: {
    status?: number
    statusText?: string
    headers?: HarNameValue[]
    bodySize?: number
    content?: HarContent
  }
}

interface ParsedHarEntry {
  index: number
  startedDateTime: string
  startMs: number
  time: number
  method: string
  url: string
  host: string
  path: string
  status: number
  statusText: string
  mimeType: string
  typeLabel: string
  size: number
  requestHeaders: HarNameValue[]
  responseHeaders: HarNameValue[]
  queryString: HarNameValue[]
  postData: HarPostData | null
  responseText: string | null
  responseEncoding: string | null
}

type StatusFilter = "all" | "2xx" | "3xx" | "4xx5xx"
type InspectorTab = "headers" | "response" | "request"

function parseUrlParts(url: string): { host: string; path: string } {
  try {
    const u = new URL(url)
    return {
      host: u.host,
      path: `${u.pathname}${u.search}` || "/",
    }
  } catch {
    return { host: "", path: url || "/" }
  }
}

function shortTypeLabel(mimeType: string): string {
  const clean = mimeType.split(";")[0].trim().toLowerCase()
  if (!clean) return "-"
  if (clean.includes("json")) return "json"
  if (clean.includes("javascript") || clean.includes("ecmascript")) return "js"
  if (clean.includes("css")) return "css"
  if (clean.includes("html")) return "html"
  if (clean.includes("svg")) return "svg"
  if (clean.startsWith("image/")) return clean.slice(6) || "img"
  if (clean.startsWith("font/") || clean.includes("woff") || clean.includes("ttf")) return "font"
  if (clean.includes("xml")) return "xml"
  if (clean.startsWith("text/")) return clean.slice(5) || "text"
  if (clean.includes("octet-stream")) return "bin"
  const sub = clean.split("/")[1]
  return sub ? sub.slice(0, 12) : clean.slice(0, 12)
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "-"
  if (ms < 1) return "<1 ms"
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(2)} s`
}

function methodChipColor(method: string): ChipColor {
  switch (method.toUpperCase()) {
    case "GET":
      return "blue"
    case "POST":
      return "lime"
    case "PUT":
    case "PATCH":
      return "orange"
    case "DELETE":
      return "rose"
    default:
      return "neutral"
  }
}

function statusChipColor(status: number): ChipColor {
  if (status >= 200 && status < 300) return "lime"
  if (status >= 300 && status < 400) return "blue"
  if (status >= 400 && status < 500) return "orange"
  if (status >= 500) return "rose"
  return "neutral"
}

function waterfallBarColor(status: number): string {
  if (status >= 500) return "bg-status-rose-text"
  if (status >= 400) return "bg-status-orange-text"
  if (status >= 300) return "bg-status-blue-text"
  if (status >= 200) return "bg-status-lime-text"
  return "bg-text-tertiary"
}

function formatPrettyPayload(text: string | null, mimeType?: string): string {
  if (!text) return ""
  const trimmed = text.trim()
  const looksJson =
    (mimeType && mimeType.toLowerCase().includes("json")) ||
    trimmed.startsWith("{") ||
    trimmed.startsWith("[")
  if (looksJson) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2)
    } catch {
      return text
    }
  }
  return text
}

function parseHar(source: string): { entries: ParsedHarEntry[]; error: string | null } {
  let raw: unknown
  try {
    raw = JSON.parse(source)
  } catch (err) {
    return {
      entries: [],
      error: err instanceof Error ? err.message : "Invalid JSON",
    }
  }

  if (!raw || typeof raw !== "object" || !("log" in raw)) {
    return { entries: [], error: 'Missing top-level "log" object in HAR file.' }
  }

  const log = (raw as { log?: unknown }).log
  if (!log || typeof log !== "object" || !Array.isArray((log as { entries?: unknown }).entries)) {
    return { entries: [], error: 'Missing "log.entries" array in HAR file.' }
  }

  const rawEntries = (log as { entries: RawHarEntry[] }).entries
  const entries: ParsedHarEntry[] = rawEntries.map((item, index) => {
    const req = item?.request ?? {}
    const res = item?.response ?? {}
    const content = res.content ?? {}
    const url = typeof req.url === "string" ? req.url : ""
    const { host, path } = parseUrlParts(url)
    const startedDateTime = typeof item?.startedDateTime === "string" ? item.startedDateTime : ""
    const parsedTime = startedDateTime ? Date.parse(startedDateTime) : Number.NaN
    const time = typeof item?.time === "number" && Number.isFinite(item.time) ? Math.max(0, item.time) : 0
    const mimeType = typeof content.mimeType === "string" ? content.mimeType : ""
    const rawSize =
      typeof content.size === "number" && content.size >= 0
        ? content.size
        : typeof res.bodySize === "number" && res.bodySize >= 0
          ? res.bodySize
          : typeof content.text === "string"
            ? content.text.length
            : 0

    return {
      index,
      startedDateTime,
      startMs: Number.isFinite(parsedTime) ? parsedTime : 0,
      time,
      method: typeof req.method === "string" && req.method ? req.method.toUpperCase() : "GET",
      url,
      host,
      path,
      status: typeof res.status === "number" ? res.status : 0,
      statusText: typeof res.statusText === "string" ? res.statusText : "",
      mimeType,
      typeLabel: shortTypeLabel(mimeType),
      size: rawSize,
      requestHeaders: Array.isArray(req.headers) ? req.headers : [],
      responseHeaders: Array.isArray(res.headers) ? res.headers : [],
      queryString: Array.isArray(req.queryString) ? req.queryString : [],
      postData: req.postData ?? null,
      responseText: typeof content.text === "string" ? content.text : null,
      responseEncoding: typeof content.encoding === "string" ? content.encoding : null,
    }
  })

  return { entries, error: null }
}

const COLUMNS: GridColumn[] = [
  { id: "method", label: "Method", width: 84 },
  { id: "status", label: "Status", width: 72 },
  { id: "path", label: "Path", width: 300 },
  { id: "host", label: "Host", width: 160 },
  { id: "type", label: "Type", width: 76 },
  { id: "size", label: "Size", width: 88, align: "right" },
  { id: "time", label: "Time", width: 84, align: "right" },
  { id: "start", label: "Timeline", width: 160 },
]

const COMPARE: Record<string, (a: ParsedHarEntry, b: ParsedHarEntry) => number> = {
  method: (a, b) => a.method.localeCompare(b.method),
  status: (a, b) => a.status - b.status,
  path: (a, b) => a.path.localeCompare(b.path),
  host: (a, b) => a.host.localeCompare(b.host),
  type: (a, b) => a.typeLabel.localeCompare(b.typeLabel),
  size: (a, b) => a.size - b.size,
  time: (a, b) => a.time - b.time,
  start: (a, b) => a.startMs - b.startMs,
}

const STATUS_FILTERS: { id: StatusFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "2xx", label: "2xx" },
  { id: "3xx", label: "3xx" },
  { id: "4xx5xx", label: "4xx/5xx" },
]

/** When the shown requests started and ended, for placing each one on the timeline. */
function timelineOf(entries: ParsedHarEntry[]) {
  let start = Number.POSITIVE_INFINITY
  let end = 0
  let size = 0
  let busy = 0
  for (const entry of entries) {
    size += entry.size
    busy += entry.time
    if (entry.startMs === 0) continue
    start = Math.min(start, entry.startMs)
    end = Math.max(end, entry.startMs + entry.time)
  }
  return end === 0 ? { start: 0, span: Math.max(1, busy), size } : { start, span: Math.max(1, end - start), size }
}

/** The requests in a HAR capture, with the details of the selected one below. */
export function HarViewer({ source, fileName }: { source: string; fileName: string }) {
  const [query, setQuery] = useState("")
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all")
  const [sort, setSort] = useState<GridSort | null>(null)
  const [selected, setSelected] = useState<ParsedHarEntry | null>(null)
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("headers")
  const [copied, setCopied] = useState(false)

  const { entries, error } = useMemo(() => parseHar(source), [source])
  useEffect(() => setSelected(null), [source])

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const found = entries.filter((entry) => {
      if (statusFilter === "2xx" && (entry.status < 200 || entry.status >= 300)) return false
      if (statusFilter === "3xx" && (entry.status < 300 || entry.status >= 400)) return false
      if (statusFilter === "4xx5xx" && entry.status < 400) return false
      return `${entry.url}\n${entry.method}\n${entry.typeLabel}\n${entry.status}`.toLowerCase().includes(needle)
    })
    if (!sort) return found
    const direction = sort.descending ? -1 : 1
    return found.sort((a, b) => direction * COMPARE[sort.column](a, b))
  }, [entries, query, statusFilter, sort])
  const timeline = useMemo(() => timelineOf(shown), [shown])

  const copy = (text: string) =>
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })

  const cell = (row: number, column: number) => {
    const entry = shown[row]
    if (!entry) return undefined
    switch (COLUMNS[column].id) {
      case "method":
        return <Chip variant="caption" color={methodChipColor(entry.method)} className="py-0 text-[10.5px]">{entry.method}</Chip>
      case "status":
        return (
          <Chip variant="caption" color={statusChipColor(entry.status)} className="py-0 text-[10.5px] tabular-nums" title={entry.statusText || undefined}>
            {entry.status || "-"}
          </Chip>
        )
      case "path":
        return <span className="truncate text-(--cream)" title={entry.url}>{entry.path}</span>
      case "host":
        return <span className="truncate" title={entry.host}>{entry.host || "-"}</span>
      case "type":
        return <span className="truncate">{entry.typeLabel}</span>
      case "size":
        return <span className="tabular-nums">{formatBytes(entry.size)}</span>
      case "time":
        return <span className="tabular-nums">{formatDuration(entry.time)}</span>
      default: {
        const offset = entry.startMs > 0 ? entry.startMs - timeline.start : 0
        const left = Math.min(98.5, (offset / timeline.span) * 100)
        return (
          <span
            className="relative h-2 w-full overflow-hidden rounded-full bg-(--bg-raised)"
            title={`Starts at ${formatDuration(offset)}, takes ${formatDuration(entry.time)}`}
          >
            <span
              className={`absolute inset-y-0 rounded-full ${waterfallBarColor(entry.status)}`}
              style={{ left: `${left}%`, width: `${Math.min(100 - left, Math.max(1.5, (entry.time / timeline.span) * 100))}%` }}
            />
          </span>
        )
      }
    }
  }

  if (error) return <ViewerMessage error>This is not a valid HAR file: {error}</ViewerMessage>

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerToolbar>
        <ViewerSearch
          aria-label="Filter requests"
          placeholder="Filter requests…"
          value={query}
          onChange={setQuery}
        />
        <SegmentedControl
          aria-label="Filter by HTTP status"
          variant="solid"
          selectedKeys={new Set([statusFilter])}
          onSelectionChange={(keys) => setStatusFilter([...keys][0] as StatusFilter)}
        >
          {STATUS_FILTERS.map(({ id, label }) => (
            <SegmentedControlItem key={id} id={id} className="h-6 px-2 text-[11.5px]">
              {label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <Counter color="neutral" className="shrink-0 tabular-nums">
          {shown.length === entries.length ? "" : `${shown.length.toLocaleString()} / `}
          {entries.length.toLocaleString()} requests
        </Counter>
        <span className="flex-1" />
        <span className="shrink-0 text-[11.5px] tabular-nums text-(--muted)">
          {formatBytes(timeline.size)} · {formatDuration(timeline.span)}
        </span>
      </ViewerToolbar>

      {shown.length === 0 ? (
        <ViewerMessage>{entries.length === 0 ? `No requests in ${fileName}.` : "No requests match."}</ViewerMessage>
      ) : (
        <div className="min-h-0 flex-1">
          <DataGrid
            label="Requests"
            columns={COLUMNS}
            rowCount={shown.length}
            rowNumber={(row) => (shown[row] ? shown[row].index + 1 : undefined)}
            lastRowNumber={entries.length}
            cell={cell}
            sort={sort}
            onSort={setSort}
            resetKey={`${query}\n${statusFilter}\n${sort?.column}\n${sort?.descending}`}
            selected={(row) => shown[row] === selected}
            onRowClick={(row) => setSelected((now) => (now === shown[row] ? null : shown[row]))}
          />
        </div>
      )}

      {selected && (
        <HarDetailInspector
          entry={selected}
          tab={inspectorTab}
          onTabChange={setInspectorTab}
          copied={copied}
          onCopy={copy}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  )
}

function HarDetailInspector({
  entry,
  tab,
  onTabChange,
  copied,
  onCopy,
  onClose,
}: {
  entry: ParsedHarEntry
  tab: InspectorTab
  onTabChange: (tab: InspectorTab) => void
  copied: boolean
  onCopy: (text: string) => void
  onClose: () => void
}) {
  const formattedResponse = useMemo(
    () => formatPrettyPayload(entry.responseText, entry.mimeType),
    [entry.responseText, entry.mimeType],
  )

  const formattedRequest = useMemo(
    () => formatPrettyPayload(entry.postData?.text ?? null, entry.postData?.mimeType),
    [entry.postData],
  )

  return (
    <div className="flex h-[44%] min-h-[210px] max-h-[55%] shrink-0 flex-col border-t border-separator-border bg-background-primary-default">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-separator-border bg-background-secondary-default/60 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Chip variant="caption" color={methodChipColor(entry.method)} className="py-0 text-[10.5px]">
            {entry.method}
          </Chip>
          <Chip
            variant="caption"
            color={statusChipColor(entry.status)}
            className="py-0 text-[10.5px] tabular-nums"
          >
            {entry.status || "-"} {entry.statusText}
          </Chip>
          <span className="truncate text-[12px] font-medium text-text-primary" title={entry.url}>
            {entry.url}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <SegmentedControl
            aria-label="Request inspector section"
            variant="solid"
            selectedKeys={new Set([tab])}
            onSelectionChange={(keys) => {
              const first = [...keys][0]
              if (first === "headers" || first === "response" || first === "request") {
                onTabChange(first)
              }
            }}
          >
            <SegmentedControlItem id="headers" className="h-6 px-2 text-[11.5px]">
              Headers
            </SegmentedControlItem>
            <SegmentedControlItem id="response" className="h-6 px-2 text-[11.5px]">
              Response
            </SegmentedControlItem>
            <SegmentedControlItem id="request" className="h-6 px-2 text-[11.5px]">
              Request
            </SegmentedControlItem>
          </SegmentedControl>

          <BuiButton
            type="button"
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={XIcon}
            onClick={onClose}
            aria-label="Close detail inspector"
            className="size-6.5"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-3 scroll-thin">
        {tab === "headers" && (
          <div className="grid gap-4 md:grid-cols-2">
            <HeaderTable title="Response Headers" items={entry.responseHeaders} />
            <HeaderTable title="Request Headers" items={entry.requestHeaders} />
          </div>
        )}

        {tab === "response" && (
          <div className="flex flex-col gap-2">
            {entry.responseText ? (
              <>
                <div className="flex items-center justify-between gap-2 text-[11.5px] text-text-tertiary">
                  <span>
                    {entry.mimeType || "text/plain"} · {formatBytes(entry.size)}
                    {entry.responseEncoding ? ` · ${entry.responseEncoding}` : ""}
                  </span>
                  <BuiButton
                    type="button"
                    variant="quiet"
                    size="xs"
                    onClick={() => onCopy(formattedResponse)}
                    className="h-6 gap-1 rounded-md px-2 text-[11.5px] text-text-secondary hover:text-text-primary"
                  >
                    <AppIcon
                      icon={copied ? CheckIcon : CopyIcon}
                      className={copied ? "size-3 text-(--sev-ok)" : "size-3"}
                    />
                    {copied ? "Copied" : "Copy body"}
                  </BuiButton>
                </div>
                <pre className="overflow-x-auto rounded-lg border border-separator-border bg-background-secondary-default/50 p-3 font-mono text-[12px] leading-[1.55] text-text-primary whitespace-pre-wrap break-all scroll-thin">
                  {formattedResponse}
                </pre>
              </>
            ) : (
              <p className="py-4 text-[12.5px] text-text-tertiary">
                No response body captured for this request.
              </p>
            )}
          </div>
        )}

        {tab === "request" && (
          <div className="flex flex-col gap-4">
            {entry.queryString.length > 0 && (
              <HeaderTable title="Query Parameters" items={entry.queryString} />
            )}

            {entry.postData?.text ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2 text-[11.5px] text-text-tertiary">
                  <span>Payload · {entry.postData.mimeType || "text/plain"}</span>
                  <BuiButton
                    type="button"
                    variant="quiet"
                    size="xs"
                    onClick={() => onCopy(formattedRequest)}
                    className="h-6 gap-1 rounded-md px-2 text-[11.5px] text-text-secondary hover:text-text-primary"
                  >
                    <AppIcon
                      icon={copied ? CheckIcon : CopyIcon}
                      className={copied ? "size-3 text-(--sev-ok)" : "size-3"}
                    />
                    {copied ? "Copied" : "Copy payload"}
                  </BuiButton>
                </div>
                <pre className="overflow-x-auto rounded-lg border border-separator-border bg-background-secondary-default/50 p-3 font-mono text-[12px] leading-[1.55] text-text-primary whitespace-pre-wrap break-all scroll-thin">
                  {formattedRequest}
                </pre>
              </div>
            ) : entry.postData?.params && entry.postData.params.length > 0 ? (
              <HeaderTable title="Form Parameters" items={entry.postData.params} />
            ) : entry.queryString.length === 0 ? (
              <p className="py-4 text-[12.5px] text-text-tertiary">
                No request payload or query parameters.
              </p>
            ) : null}
          </div>
        )}
      </div>
    </div>
  )
}

function HeaderTable({ title, items }: { title: string; items: HarNameValue[] }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5">
        <span className="text-[12px] font-medium text-text-primary">{title}</span>
        <Counter color="neutral" className="tabular-nums">
          {items.length}
        </Counter>
      </div>
      {items.length === 0 ? (
        <p className="text-[12px] text-text-tertiary">None</p>
      ) : (
        <div className="overflow-hidden rounded-lg border border-separator-border">
          <table className="w-full border-collapse text-[12px]">
            <tbody className="divide-y divide-separator-border/60">
              {items.map((item, idx) => (
                <tr key={`${item.name}-${idx}`}>
                  <td className="w-44 align-top bg-background-secondary-default/40 px-2.5 py-1.5 font-medium text-text-secondary break-all">
                    {item.name}
                  </td>
                  <td className="align-top px-2.5 py-1.5 font-mono text-[11.5px] text-text-primary break-all">
                    {item.value}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

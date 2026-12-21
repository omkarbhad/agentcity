"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  CheckIcon,
  CopyIcon,
  TriangleAlertIcon,
  XIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Chip, type ChipColor } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { SearchField } from "@/components/base/search-field/search-field"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { ViewerBarSlot } from "./viewer-bar"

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

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "-"
  if (bytes === 0) return "0 B"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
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

export function HarViewer({ source, fileName }: { source: string; fileName: string }) {
  const [query, setQuery] = useState("")
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all")
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("headers")
  const [copiedPayload, setCopiedPayload] = useState(false)

  const { entries, error } = useMemo(() => parseHar(source), [source])

  useEffect(() => {
    setSelectedIndex(null)
    setInspectorTab("headers")
  }, [source, fileName])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return entries.filter((entry) => {
      if (statusFilter === "2xx" && (entry.status < 200 || entry.status >= 300)) return false
      if (statusFilter === "3xx" && (entry.status < 300 || entry.status >= 400)) return false
      if (statusFilter === "4xx5xx" && entry.status < 400) return false
      if (!needle) return true
      return (
        entry.url.toLowerCase().includes(needle) ||
        entry.method.toLowerCase().includes(needle) ||
        entry.typeLabel.toLowerCase().includes(needle) ||
        String(entry.status).includes(needle)
      )
    })
  }, [entries, query, statusFilter])

  const timeline = useMemo(() => {
    const validStarts = filtered.map((e) => e.startMs).filter((t) => t > 0)
    const minStart = validStarts.length > 0 ? Math.min(...validStarts) : 0
    let maxEnd = minStart
    let totalSize = 0
    let sumDuration = 0
    for (const e of filtered) {
      totalSize += e.size
      sumDuration += e.time
      const end = (e.startMs > 0 ? e.startMs : minStart) + e.time
      if (end > maxEnd) maxEnd = end
    }
    const spanMs = Math.max(1, maxEnd - minStart)
    return { minStart, spanMs, totalSize, totalDuration: validStarts.length > 0 ? maxEnd - minStart : sumDuration }
  }, [filtered])

  const selectedEntry = useMemo(
    () => (selectedIndex === null ? null : entries.find((e) => e.index === selectedIndex) ?? null),
    [entries, selectedIndex],
  )

  const copyText = useCallback((text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedPayload(true)
      window.setTimeout(() => setCopiedPayload(false), 1500)
    })
  }, [])

  const controls = (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <SearchField
          aria-label="Filter HAR requests by URL"
          placeholder="Filter URL…"
          size="small"
          shape="pill"
          value={query}
          onChange={setQuery}
          className="w-[164px] shrink-0"
          fieldClassName="!h-7 !text-[12px]"
        />

        <SegmentedControl
          aria-label="Filter by HTTP status"
          variant="solid"
          selectedKeys={new Set([statusFilter])}
          onSelectionChange={(keys) => {
            const first = [...keys][0]
            if (first === "all" || first === "2xx" || first === "3xx" || first === "4xx5xx") {
              setStatusFilter(first)
            }
          }}
        >
          <SegmentedControlItem id="all" className="h-6 px-2 text-[11.5px]">
            All
          </SegmentedControlItem>
          <SegmentedControlItem id="2xx" className="h-6 px-2 text-[11.5px]">
            2xx
          </SegmentedControlItem>
          <SegmentedControlItem id="3xx" className="h-6 px-2 text-[11.5px]">
            3xx
          </SegmentedControlItem>
          <SegmentedControlItem id="4xx5xx" className="h-6 px-2 text-[11.5px]">
            4xx/5xx
          </SegmentedControlItem>
        </SegmentedControl>

        <Counter color="neutral" className="shrink-0 tabular-nums">
          {filtered.length === entries.length
            ? `${entries.length.toLocaleString()} req`
            : `${filtered.length.toLocaleString()} / ${entries.length.toLocaleString()}`}
        </Counter>
      </div>

      {!error && entries.length > 0 && (
        <div className="flex shrink-0 items-center gap-2 text-[11.5px] tabular-nums text-text-secondary">
          <span>{formatBytes(timeline.totalSize)}</span>
          <span className="text-text-tertiary">·</span>
          <span>{formatDuration(timeline.totalDuration)}</span>
        </div>
      )}
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerBarSlot
        fallback={
          <div className="flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-deep)/40 px-3">
            {controls}
          </div>
        }
      >
        {controls}
      </ViewerBarSlot>

      {error ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="flex max-w-md items-start gap-3 rounded-[14px] border border-separator-border bg-background-primary-default p-4">
            <AppIcon icon={TriangleAlertIcon} className="mt-0.5 size-4.5 shrink-0 text-status-rose-text" />
            <div className="min-w-0">
              <p className="text-[13px] font-medium text-text-primary">Invalid HAR archive</p>
              <p className="mt-1 text-[12px] text-text-secondary">{error}</p>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-auto p-3 scroll-thin">
            {filtered.length === 0 ? (
              <div className="flex h-40 items-center justify-center rounded-[14px] border border-separator-border bg-background-primary-default text-[13px] text-text-tertiary">
                {entries.length === 0
                  ? `No network entries in ${fileName}.`
                  : "No requests match the current filter."}
              </div>
            ) : (
              <div className="overflow-x-auto rounded-[14px] border border-separator-border bg-background-primary-default scroll-thin">
                <table className="bui-table bui-table-sm">
                  <thead>
                    <tr>
                      <th className="w-18">Method</th>
                      <th className="w-16">Status</th>
                      <th>Host / Path</th>
                      <th className="w-18">Type</th>
                      <th className="w-20 text-right">Size</th>
                      <th className="w-20 text-right">Time</th>
                      <th className="w-40">Waterfall</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((entry) => {
                      const isSelected = selectedEntry?.index === entry.index
                      const offsetMs =
                        entry.startMs > 0 ? Math.max(0, entry.startMs - timeline.minStart) : 0
                      const leftPct = Math.min(100, (offsetMs / timeline.spanMs) * 100)
                      const widthPct = Math.max(
                        1.5,
                        Math.min(100 - leftPct, (entry.time / timeline.spanMs) * 100),
                      )

                      return (
                        <tr
                          key={entry.index}
                          data-selected={isSelected ? "true" : undefined}
                          onClick={() =>
                            setSelectedIndex((prev) => (prev === entry.index ? null : entry.index))
                          }
                          className={`cursor-pointer ${isSelected ? "bg-primary/8" : ""}`}
                        >
                          <td>
                            <Chip
                              variant="caption"
                              color={methodChipColor(entry.method)}
                              className="py-0 text-[10.5px]"
                            >
                              {entry.method}
                            </Chip>
                          </td>
                          <td>
                            <Chip
                              variant="caption"
                              color={statusChipColor(entry.status)}
                              className="py-0 text-[10.5px] tabular-nums"
                              title={entry.statusText || undefined}
                            >
                              {entry.status || "-"}
                            </Chip>
                          </td>
                          <td className="max-w-[340px]" title={entry.url}>
                            <div className="flex min-w-0 flex-col">
                              <span className="truncate text-[12.5px] font-medium text-text-primary">
                                {entry.path}
                              </span>
                              {entry.host && (
                                <span className="truncate text-[11px] text-text-tertiary">
                                  {entry.host}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="text-[12px] text-text-secondary">{entry.typeLabel}</td>
                          <td className="text-right text-[12px] tabular-nums text-text-secondary">
                            {formatBytes(entry.size)}
                          </td>
                          <td className="text-right text-[12px] tabular-nums text-text-secondary">
                            {formatDuration(entry.time)}
                          </td>
                          <td>
                            <div
                              className="relative h-2.5 w-full overflow-hidden rounded-full bg-background-tertiary-default"
                              title={`+${formatDuration(offsetMs)} · ${formatDuration(entry.time)}`}
                            >
                              <div
                                className={`absolute top-0 bottom-0 rounded-full opacity-85 ${waterfallBarColor(entry.status)}`}
                                style={{
                                  left: `${leftPct}%`,
                                  width: `${widthPct}%`,
                                }}
                              />
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {selectedEntry && (
            <HarDetailInspector
              entry={selectedEntry}
              tab={inspectorTab}
              onTabChange={setInspectorTab}
              copied={copiedPayload}
              onCopy={copyText}
              onClose={() => setSelectedIndex(null)}
            />
          )}
        </div>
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

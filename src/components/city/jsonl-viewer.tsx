"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { Counter } from "@/components/base/badges/counter"
import { Button } from "@/components/base/buttons/button"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { AppIcon } from "@/components/ui/app-icon"
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, CopyIcon, TriangleAlertIcon } from "@/components/ui/icons"
import { cn } from "@codecity/ui/lib/utils"
import { useTextRows, type TextRow, type TextSource } from "@/lib/text-rows"
import { useDebounced } from "@/lib/use-debounced"
import { DataGrid, widthFor } from "./data-grid"
import { GoToRow } from "./go-to-row"
import { JsonViewer } from "./json-viewer"
import { ViewerBarProvider, ViewerMessage, ViewerSearch, ViewerToolbar } from "./viewer-bar"
import { VirtualList, type VirtualListHandle } from "./virtual-list"

const RECORD_HEIGHT = 48
const SAMPLE_ROWS = 100
const MAX_COLUMNS = 12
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
  value: unknown
  error: string | null
}

interface Badge {
  label: string
  tone: "ok" | "high" | "med" | "low"
}

function parseRecord(text: string): JsonlRecord {
  try {
    return { value: JSON.parse(text), error: null }
  } catch (e) {
    return { value: null, error: e instanceof Error ? e.message : "Invalid JSON" }
  }
}

/** The fields of a record, when it is an object. */
function fieldsOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function extractBadge(val: unknown): Badge | null {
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

function badgeClasses(tone: Badge["tone"]) {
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
  if (val === undefined) return "-"
  if (val === null) return "null"
  if (typeof val === "string") return val.length > 64 ? `${val.slice(0, 63)}…` : val
  if (typeof val === "number" || typeof val === "boolean") return String(val)
  if (Array.isArray(val)) return `[${val.length}]`
  return `{${Object.keys(val as Record<string, unknown>).length}}`
}

/** The most common fields of the first records, as columns. */
function columnsFor(sample: JsonlRecord[]) {
  const uses = new Map<string, number>()
  for (const { value } of sample) {
    for (const key of Object.keys(fieldsOf(value) ?? {})) uses.set(key, (uses.get(key) ?? 0) + 1)
  }
  const names = [...uses].sort((a, b) => b[1] - a[1]).slice(0, MAX_COLUMNS).map(([name]) => name)
  return names.map((name) => ({
    id: name,
    label: name,
    width: widthFor(name, sample.map(({ value }) => formatCell(fieldsOf(value)?.[name]))),
  }))
}

/** One JSON record per line, as a list beside the open record or as a table. */
export function JsonlViewer({ source, fileName }: { source: TextSource; fileName: string }) {
  const [query, setQuery] = useState("")
  const [mode, setMode] = useState<"split" | "table">("split")
  const [onlyInvalid, setOnlyInvalid] = useState(false)
  const [openIndex, setOpenIndex] = useState(0)
  const [copied, setCopied] = useState(false)
  const list = useRef<VirtualListHandle>(null)

  const settledQuery = useDebounced(query.trim(), "file" in source ? 300 : 0)
  const rows = useTextRows(source, { query: settledQuery }, { skipBlank: true })

  // Finding invalid records means parsing every one, so it is only done for text in memory.
  const { all } = rows
  const invalid = useMemo(() => all?.filter((row) => parseRecord(row.text).error !== null) ?? [], [all])
  const showInvalid = onlyInvalid && invalid.length > 0
  const count = showInvalid ? invalid.length : (rows.count ?? 0)
  const rowAt = (index: number): TextRow | undefined => (showInvalid ? invalid[index] : rows.at(index))

  const recordOf = useMemo(() => {
    const recent = new Map<string, JsonlRecord>()
    return (text: string) => {
      let record = recent.get(text)
      if (!record) {
        if (recent.size >= 500) recent.clear()
        record = parseRecord(text)
        recent.set(text, record)
      }
      return record
    }
  }, [])

  const [columns, setColumns] = useState<ReturnType<typeof columnsFor> | null>(null)
  if (columns === null && rows.at(0) !== undefined) {
    const sample = Array.from({ length: SAMPLE_ROWS }, (_, i) => rows.at(i)?.text)
    setColumns(columnsFor(sample.filter((text) => text !== undefined).map(recordOf)))
  }

  const index = Math.min(openIndex, Math.max(0, count - 1))
  const openRow = count > 0 ? rowAt(index) : undefined
  const show = (next: number) => {
    setOpenIndex(next)
    list.current?.showRow(next)
  }

  // A long record on disk was clipped for the list, so the whole of it is read when it is opened.
  const { read } = rows
  const [full, setFull] = useState<TextRow | null>(null)
  const clippedRow = "file" in source && openRow?.text.endsWith("…") ? openRow.row : null
  useEffect(() => {
    if (clippedRow === null) return
    let live = true
    read([clippedRow]).then(([text]) => live && setFull({ row: clippedRow, text }), () => {})
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `read` only changes with the file
  }, [clippedRow])
  const openText = clippedRow === null ? openRow?.text : full?.row === clippedRow ? full.text : undefined
  const openRecord = openText === undefined ? null : recordOf(openText)

  const copyAll = (from: TextRow[]) => {
    const valid = from.map((row) => parseRecord(row.text)).filter((record) => !record.error)
    void navigator.clipboard.writeText(JSON.stringify(valid.map((record) => record.value), null, 2)).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }

  const resetKey = `${settledQuery}\n${showInvalid}`

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerToolbar>
        <SegmentedControl
          aria-label="Layout"
          variant="solid"
          selectedKeys={new Set([mode])}
          onSelectionChange={(keys) => setMode([...keys][0] === "table" ? "table" : "split")}
        >
          <SegmentedControlItem id="split" className="h-6 px-2 text-[11.5px]">
            Records
          </SegmentedControlItem>
          <SegmentedControlItem id="table" className="h-6 px-2 text-[11.5px]">
            Table
          </SegmentedControlItem>
        </SegmentedControl>
        <ViewerSearch
          aria-label="Filter records"
          placeholder="Filter…"
          value={query}
          onChange={setQuery}
          isLoading={rows.count === null && rows.error === null}
          className="w-[144px]"
        />
        <Counter color="neutral" className="shrink-0 tabular-nums">
          {rows.count === null
            ? "Counting…"
            : count === rows.total
              ? `${count.toLocaleString()} records`
              : `${rows.truncated ? "First " : ""}${count.toLocaleString()} / ${(rows.total ?? 0).toLocaleString()}`}
        </Counter>
        {invalid.length > 0 && (
          <Button
            variant={showInvalid ? "primary" : "secondary"}
            size="xs"
            aria-pressed={showInvalid}
            onClick={() => setOnlyInvalid((on) => !on)}
            className="shrink-0 gap-1"
          >
            <AppIcon icon={TriangleAlertIcon} className="size-3 text-(--sev-med)" />
            {invalid.length.toLocaleString()} invalid
          </Button>
        )}
        <span className="flex-1" />
        <Button variant="quiet" size="xs" iconOnly leadingIcon={ChevronLeftIcon} aria-label="Previous record" disabled={index <= 0} onClick={() => show(index - 1)} />
        <Button variant="quiet" size="xs" iconOnly leadingIcon={ChevronRightIcon} aria-label="Next record" disabled={index >= count - 1} onClick={() => show(index + 1)} />
        <GoToRow name="record" count={count} onGo={show} />
        {all && (
          <Button variant="quiet" size="xs" onClick={() => copyAll(all)}>
            <AppIcon icon={copied ? CheckIcon : CopyIcon} className="size-3.5" />
            {copied ? "Copied" : "Copy all"}
          </Button>
        )}
      </ViewerToolbar>

      {rows.error ? (
        <ViewerMessage error>{rows.error}</ViewerMessage>
      ) : rows.count === null ? (
        <ViewerMessage>{settledQuery ? "Searching…" : "Counting records…"}</ViewerMessage>
      ) : count === 0 ? (
        <ViewerMessage>{rows.total === 0 ? `${fileName} is empty.` : "No records match."}</ViewerMessage>
      ) : mode === "table" ? (
        <div className="min-h-0 flex-1">
          <DataGrid
            ref={list}
            label={fileName}
            columns={columns && columns.length > 0 ? columns : [{ id: "value", label: "Value", width: 640 }]}
            rowCount={count}
            rowNumber={(i) => rowAt(i) && rowAt(i)!.row + 1}
            lastRowNumber={rows.total ?? undefined}
            resetKey={resetKey}
            onRows={rows.want}
            selected={(i) => i === index}
            onRowClick={(i) => {
              setOpenIndex(i)
              setMode("split")
            }}
            cell={(i, column) => {
              const row = rowAt(i)
              if (!row) return undefined
              const { value, error } = recordOf(row.text)
              const fields = fieldsOf(value)
              if (error) return column === 0 && <span className="truncate text-(--sev-med)">{error}</span>
              if (!fields || !columns?.length) return column === 0 && <span className="truncate">{summarizeValue(value)}</span>
              const field = fields[columns[column].id]
              const text = formatCell(field)
              return (
                <span title={text} className={cn("truncate", cellColorClass(field))}>
                  {text}
                </span>
              )
            }}
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <VirtualList
            ref={list}
            role="listbox"
            aria-label={fileName}
            count={count}
            rowHeight={RECORD_HEIGHT}
            resetKey={resetKey}
            onRows={rows.want}
            className="w-[300px] shrink-0 border-r border-(--border-pixel) bg-(--bg-deep)"
          >
            {(i) => <RecordRow key={i} row={rowAt(i)} recordOf={recordOf} selected={i === index} onOpen={() => setOpenIndex(i)} />}
          </VirtualList>
          <div className="flex min-w-0 flex-1 flex-col">
            {!openRow || !openRecord ? (
              <ViewerMessage>Reading record…</ViewerMessage>
            ) : openRecord.error ? (
              <div className="flex flex-1 flex-col gap-3 overflow-auto p-4 scroll-thin">
                <p className="flex items-center gap-2 text-[12px] text-(--sev-med)">
                  <AppIcon icon={TriangleAlertIcon} className="size-4 shrink-0" />
                  Line {(openRow.row + 1).toLocaleString()}: {openRecord.error}
                </p>
                <pre className="whitespace-pre-wrap break-words rounded-lg border border-(--border-pixel) bg-(--bg-card) p-3 font-mono text-[12px] leading-relaxed">
                  {openText}
                </pre>
              </div>
            ) : (
              <ViewerBarProvider target={null}>
                <JsonViewer key={openRow.row} source={openText!} />
              </ViewerBarProvider>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function RecordRow({
  row,
  recordOf,
  selected,
  onOpen,
}: {
  row: TextRow | undefined
  recordOf: (text: string) => JsonlRecord
  selected: boolean
  onOpen: () => void
}) {
  const record = row && recordOf(row.text)
  const badge = record ? extractBadge(record.value) : null
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onClick={onOpen}
      style={{ height: RECORD_HEIGHT }}
      className={cn(
        "flex w-full flex-col justify-center gap-0.5 border-b border-(--border-pixel)/50 px-3 text-left",
        selected ? "bg-(--bg-on)" : "hover:bg-(--bg-raised)/70",
      )}
    >
      {row && record ? (
        <>
          <span className="flex items-center gap-1.5">
            <span className="text-[11px] tabular-nums text-(--muted)">{(row.row + 1).toLocaleString()}</span>
            {badge && (
              <span className={cn("max-w-[130px] truncate rounded border px-1.5 text-[10px] font-medium", badgeClasses(badge.tone))}>
                {badge.label}
              </span>
            )}
          </span>
          <span className={cn("truncate text-[11.5px]", record.error ? "text-(--sev-med)" : "text-(--cream-dark)")}>
            {record.error ?? summarizeValue(record.value)}
          </span>
        </>
      ) : (
        <span className="h-2 w-2/3 rounded-full bg-(--bg-raised)" />
      )}
    </button>
  )
}

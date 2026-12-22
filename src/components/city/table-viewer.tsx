"use client"

import { useMemo, useRef, useState } from "react"
import { Chip } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { Button } from "@/components/base/buttons/button"
import { AppIcon } from "@/components/ui/app-icon"
import { CheckIcon, CopyIcon } from "@/components/ui/icons"
import { cellSplitter, splitCells, useTextRows, type TextSource } from "@/lib/text-rows"
import { useDebounced } from "@/lib/use-debounced"
import { DataGrid, widthFor, type GridColumn, type GridSort } from "./data-grid"
import { GoToRow } from "./go-to-row"
import { ViewerMessage, ViewerSearch, ViewerToolbar } from "./viewer-bar"
import type { VirtualListHandle } from "./virtual-list"

const SAMPLE_ROWS = 80

function detectDelimiter(name: string, header: string): string {
  const byExtension: Record<string, string> = { tsv: "\t", psv: "|", ssv: ";" }
  const known = byExtension[name.split(".").pop()?.toLowerCase() ?? ""]
  if (known) return known
  const uses = (d: string) => splitCells(header, d).length
  return [",", "\t", ";", "|"].reduce((best, d) => (uses(d) > uses(best) ? d : best))
}

function chipColorForValue(val: string): "lime" | "rose" | "orange" | "neutral" {
  const lower = val.trim().toLowerCase()
  if (["pass", "passed", "ok", "success", "completed", "done", "active", "true", "yes", "approved"].includes(lower)) {
    return "lime"
  }
  if (["fail", "failed", "error", "critical", "high", "false", "no", "rejected", "blocked"].includes(lower)) {
    return "rose"
  }
  if (["warn", "warning", "pending", "processing", "waiting", "medium", "running", "in_progress"].includes(lower)) {
    return "orange"
  }
  return "neutral"
}

const CHIP_HEADER_RE =
  /^(status|state|result|verdict|pass|passed|severity|level|priority|tier|category|type|kind|label|grade|outcome)$/i

function compareCells(a: string, b: string): number {
  const an = Number(a)
  const bn = Number(b)
  return a !== "" && b !== "" && !Number.isNaN(an) && !Number.isNaN(bn)
    ? an - bn
    : a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" })
}

interface Layout {
  key: string
  names: string[]
  widths: number[]
  chips: boolean[]
}

function layoutFor(header: string[], sample: string[][]): Omit<Layout, "key"> {
  const length = Math.max(header.length, ...sample.map((cells) => cells.length))
  const names = Array.from({ length }, (_, i) => header[i]?.trim() || `Column ${i + 1}`)
  const column = (i: number) => sample.map((cells) => cells[i] ?? "").filter(Boolean)
  return {
    names,
    widths: names.map((name, i) => widthFor(name, column(i))),
    chips: names.map((name, i) => CHIP_HEADER_RE.test(name) && column(i).every((value) => value.length <= 24)),
  }
}

/** A CSV or similar file as a table, in memory or straight from disk when it is too big for that. */
export function TableViewer({ source, fileName }: { source: TextSource; fileName: string }) {
  const [query, setQuery] = useState("")
  const [sort, setSort] = useState<GridSort | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set())
  const [copied, setCopied] = useState(false)
  const grid = useRef<VirtualListHandle>(null)

  const settledQuery = useDebounced(query.trim(), "file" in source ? 300 : 0)
  const rows = useTextRows(source, { query: settledQuery }, { quoted: true, header: true, skipBlank: true })
  const { all, header, read } = rows
  const delimiter = detectDelimiter(fileName, header ?? "")
  const cellsOf = useMemo(() => cellSplitter(delimiter), [delimiter])

  // Widths and chips come from the first rows, once, so columns stay put while scrolling and filtering.
  const [layout, setLayout] = useState<Layout | null>(null)
  const layoutKey = `${fileName}\n${header}`
  if (header !== null && layout?.key !== layoutKey && (rows.count === 0 || rows.at(0) !== undefined)) {
    const sample = Array.from({ length: SAMPLE_ROWS }, (_, i) => rows.at(i)?.text)
    setLayout({
      key: layoutKey,
      ...layoutFor(header === "" ? [] : cellsOf(header), sample.filter((text) => text !== undefined).map(cellsOf)),
    })
  }

  // Sorting needs every row, so it is only offered for text in memory.
  const sorted = useMemo(() => {
    if (!all || !sort) return null
    const column = Number(sort.column)
    const cells = new Map(all.map((r) => [r.row, cellsOf(r.text)[column] ?? ""]))
    const direction = sort.descending ? -1 : 1
    return [...all].sort((a, b) => direction * compareCells(cells.get(a.row)!, cells.get(b.row)!))
  }, [all, sort, cellsOf])
  const rowAt = (index: number) => (sorted ? sorted[index] : rows.at(index))

  const toggle = (row: number) =>
    setSelected((current) => {
      const next = new Set(current)
      if (!next.delete(row)) next.add(row)
      return next
    })

  const copyAsJson = async () => {
    const texts =
      selected.size > 0
        ? await read([...selected].sort((a, b) => a - b))
        : (sorted ?? all ?? []).map((row) => row.text)
    const names = layout?.names ?? []
    const objects = texts.map((text) => {
      const cells = cellsOf(text)
      return Object.fromEntries(names.map((name, i) => [name, cells[i] ?? ""]))
    })
    await navigator.clipboard.writeText(JSON.stringify(objects, null, 2))
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  const columns: GridColumn[] = [
    { id: "select", label: "", width: 40, unsortable: true },
    ...(layout?.names ?? []).map((name, i) => ({ id: String(i), label: name, width: layout!.widths[i] })),
  ]
  const count = rows.count ?? 0

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerToolbar>
        <ViewerSearch
          aria-label="Filter table rows"
          placeholder="Filter rows…"
          value={query}
          onChange={setQuery}
          isLoading={rows.count === null && rows.error === null}
        />
        <Counter color="neutral" className="shrink-0 tabular-nums">
          {rows.count === null
            ? "Counting…"
            : `${rows.truncated ? "First " : ""}${count.toLocaleString()} × ${layout?.names.length ?? 0}`}
        </Counter>
        <span className="flex-1" />
        <GoToRow count={count} onGo={(row) => grid.current?.showRow(row)} />
        {selected.size > 0 && (
          <Button variant="quiet" size="xs" onClick={() => setSelected(new Set())}>
            {selected.size.toLocaleString()} selected · Clear
          </Button>
        )}
        {(all !== null || selected.size > 0) && (
          <Button variant="quiet" size="xs" disabled={count === 0} onClick={() => void copyAsJson().catch(() => {})}>
            <AppIcon icon={copied ? CheckIcon : CopyIcon} className={copied ? "size-3.5 text-(--sev-ok)" : "size-3.5"} />
            {copied ? "Copied" : selected.size > 0 ? `Copy ${selected.size.toLocaleString()} as JSON` : "Copy JSON"}
          </Button>
        )}
      </ViewerToolbar>

      {rows.error ? (
        <ViewerMessage error>{rows.error}</ViewerMessage>
      ) : header === "" && rows.total === 0 ? (
        <ViewerMessage>Empty table.</ViewerMessage>
      ) : rows.count === 0 ? (
        <ViewerMessage>{settledQuery ? "No matching rows." : "No rows in this table."}</ViewerMessage>
      ) : (
        <div className="min-h-0 flex-1">
          <DataGrid
            resetKey={`${settledQuery}\n${sort?.column}\n${sort?.descending}`}
            ref={grid}
            label={fileName}
            columns={columns}
            rowCount={count}
            rowNumber={(index) => rowAt(index)?.row}
            lastRowNumber={rows.total ?? undefined}
            onRows={rows.want}
            sort={sort}
            onSort={all ? setSort : undefined}
            selected={(index) => selected.has(rowAt(index)?.row ?? -1)}
            cell={(index, column) => {
              const row = rowAt(index)
              if (!row || !layout) return undefined
              if (column === 0) {
                return (
                  <input
                    type="checkbox"
                    aria-label={`Select row ${row.row}`}
                    checked={selected.has(row.row)}
                    onChange={() => toggle(row.row)}
                    className="size-3.5 accent-primary"
                  />
                )
              }
              return <Cell value={cellsOf(row.text)[column - 1] ?? ""} chip={layout.chips[column - 1]} />
            }}
          />
        </div>
      )}
    </div>
  )
}

function Cell({ value, chip }: { value: string; chip: boolean }) {
  if (value === "") return <span className="text-(--dim)">-</span>
  if (chip) {
    return (
      <Chip variant="caption" color={chipColorForValue(value)} className="py-0 text-[11px]">
        {value}
      </Chip>
    )
  }
  return (
    <span title={value} className={`truncate ${Number.isNaN(Number(value)) ? "" : "tabular-nums"}`}>
      {value}
    </span>
  )
}

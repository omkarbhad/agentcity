"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CopyIcon,
  MinusIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { Chip } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { SearchField } from "@/components/base/search-field/search-field"
import { ViewerBarSlot } from "./viewer-bar"

const PAGE_SIZES = [50, 100, 250] as const

function detectDelimiter(name: string, sample: string): string {
  const lower = name.toLowerCase()
  if (lower.endsWith(".tsv")) return "\t"
  if (lower.endsWith(".psv")) return "|"
  if (lower.endsWith(".ssv")) return ";"
  const firstLine = sample.split(/\r?\n/, 1)[0] ?? ""
  const candidates = [",", "\t", ";", "|"]
  let best = ","
  let bestCount = -1
  for (const d of candidates) {
    const count = firstLine.split(d).length - 1
    if (count > bestCount) {
      bestCount = count
      best = d
    }
  }
  return best
}

function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(cell)
      cell = ""
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++
      row.push(cell)
      if (row.length > 1 || row[0] !== "") rows.push(row)
      row = []
      cell = ""
    } else {
      cell += ch
    }
  }
  row.push(cell)
  if (row.length > 1 || row[0] !== "") rows.push(row)
  return rows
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

const CHIP_HEADER_RE = /^(status|state|result|verdict|pass|passed|severity|level|priority|tier|category|type|kind|label|grade|outcome)$/i

interface IndexedRow {
  idx: number
  cells: string[]
}

export function TableViewer({ source, fileName }: { source: string; fileName: string }) {
  const [query, setQuery] = useState("")
  const [sortCol, setSortCol] = useState<number | null>(null)
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc")
  const [pageSize, setPageSize] = useState<(typeof PAGE_SIZES)[number]>(50)
  const [page, setPage] = useState(0)
  const [selectedRows, setSelectedRows] = useState<Set<number>>(() => new Set())
  const [copied, setCopied] = useState(false)

  const { headers, rows, chipColumns } = useMemo(() => {
    const delimiter = detectDelimiter(fileName, source)
    const parsed = parseDelimited(source, delimiter)
    if (parsed.length === 0) {
      return { headers: [] as string[], rows: [] as IndexedRow[], chipColumns: new Set<number>() }
    }
    const cols = Math.max(...parsed.slice(0, 50).map((r) => r.length))
    const hdr = parsed[0].map((h, i) => h.trim() || `Column ${i + 1}`)
    while (hdr.length < cols) hdr.push(`Column ${hdr.length + 1}`)
    const indexed: IndexedRow[] = parsed.slice(1).map((cells, idx) => ({ idx, cells }))

    // Detect status/categorical columns that render cleanly as BoardUI Chips.
    const chips = new Set<number>()
    hdr.forEach((h, cIdx) => {
      if (!CHIP_HEADER_RE.test(h)) return
      const sample = indexed.slice(0, 80).map((r) => (r.cells[cIdx] ?? "").trim()).filter(Boolean)
      if (sample.length > 0 && sample.every((v) => v.length <= 24)) {
        chips.add(cIdx)
      }
    })
    return { headers: hdr, rows: indexed, chipColumns: chips }
  }, [source, fileName])

  // Reset pagination & selection when file or filter changes
  useEffect(() => {
    setPage(0)
    setSelectedRows(new Set())
  }, [source, fileName])

  useEffect(() => {
    setPage(0)
  }, [query, pageSize, sortCol, sortDir])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const base = needle
      ? rows.filter((r) => r.cells.some((cell) => cell.toLowerCase().includes(needle)))
      : rows
    if (sortCol === null) return base
    return [...base].sort((a, b) => {
      const av = a.cells[sortCol] ?? ""
      const bv = b.cells[sortCol] ?? ""
      const an = Number(av)
      const bn = Number(bv)
      const cmp =
        av !== "" && bv !== "" && !Number.isNaN(an) && !Number.isNaN(bn)
          ? an - bn
          : av.localeCompare(bv, undefined, { numeric: true, sensitivity: "base" })
      return sortDir === "asc" ? cmp : -cmp
    })
  }, [rows, query, sortCol, sortDir])

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const safePage = Math.min(page, totalPages - 1)
  const startOffset = safePage * pageSize
  const pageRows = filtered.slice(startOffset, startOffset + pageSize)

  const pageSelectedCount = pageRows.filter((r) => selectedRows.has(r.idx)).length
  const allPageSelected = pageRows.length > 0 && pageSelectedCount === pageRows.length
  const somePageSelected = pageSelectedCount > 0 && !allPageSelected

  const toggleAllOnPage = useCallback(() => {
    setSelectedRows((prev) => {
      const next = new Set(prev)
      if (allPageSelected) {
        for (const r of pageRows) next.delete(r.idx)
      } else {
        for (const r of pageRows) next.add(r.idx)
      }
      return next
    })
  }, [allPageSelected, pageRows])

  const toggleRow = useCallback((rowIdx: number) => {
    setSelectedRows((prev) => {
      const next = new Set(prev)
      if (next.has(rowIdx)) next.delete(rowIdx)
      else next.add(rowIdx)
      return next
    })
  }, [])

  const toggleSort = useCallback(
    (col: number) => {
      if (sortCol !== col) {
        setSortCol(col)
        setSortDir("asc")
      } else if (sortDir === "asc") {
        setSortDir("desc")
      } else {
        setSortCol(null)
      }
    },
    [sortCol, sortDir],
  )

  const copyAsJson = useCallback(() => {
    const targetRows =
      selectedRows.size > 0
        ? filtered.filter((r) => selectedRows.has(r.idx))
        : filtered
    const objs = targetRows.map((r) => {
      const o: Record<string, string> = {}
      headers.forEach((h, i) => {
        o[h] = r.cells[i] ?? ""
      })
      return o
    })
    void navigator.clipboard.writeText(JSON.stringify(objs, null, 2)).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }, [filtered, headers, selectedRows])

  const controls = (
    <div className="flex shrink-0 items-center gap-2">
      <SearchField
        aria-label="Filter table rows"
        placeholder="Filter rows…"
        size="small"
        shape="pill"
        value={query}
        onChange={setQuery}
        className="w-[164px] shrink-0"
        fieldClassName="!h-7 !text-[12px]"
      />
      <Counter
        color="neutral"
        className="shrink-0"
        title={`${filtered.length.toLocaleString()} rows × ${headers.length} columns`}
      >
        {filtered.length.toLocaleString()} × {headers.length}
      </Counter>
      {selectedRows.size > 0 && (
        <BuiButton
          variant="quiet"
          size="xs"
          onClick={() => setSelectedRows(new Set())}
          className="h-7 shrink-0 rounded-2lg px-2 text-[11.5px] text-text-secondary hover:text-text-primary"
        >
          {selectedRows.size} selected · Clear
        </BuiButton>
      )}
      <BuiButton
        variant="quiet"
        size="xs"
        onClick={copyAsJson}
        className="h-7 shrink-0 gap-1.5 rounded-2lg px-2 text-[12px] font-medium text-text-secondary hover:text-text-primary"
      >
        <AppIcon icon={copied ? CheckIcon : CopyIcon} className={copied ? "size-3.5 text-(--sev-ok)" : "size-3.5"} />
        {copied ? "Copied" : selectedRows.size > 0 ? `Copy ${selectedRows.size} JSON` : "Copy JSON"}
      </BuiButton>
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

      <div className="min-h-0 flex-1 overflow-auto p-3 scroll-thin">
        {headers.length === 0 ? (
          <p className="p-6 text-[12.5px] text-(--muted)">Empty table.</p>
        ) : (
          <div className="overflow-x-auto rounded-[14px] border border-separator-border bg-background-primary-default scroll-thin">
            <table className="bui-table bui-table-sm">
              <thead>
                <tr>
                  <th className="w-10 !px-3">
                    <button
                      type="button"
                      role="checkbox"
                      aria-label="Select all rows on page"
                      aria-checked={allPageSelected ? true : somePageSelected ? "mixed" : false}
                      onClick={toggleAllOnPage}
                      className={`flex size-4 cursor-pointer items-center justify-center rounded-[5px] border transition-colors ${
                        allPageSelected || somePageSelected
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-(--border-light) bg-transparent hover:border-(--cream-dark)"
                      }`}
                    >
                      {allPageSelected ? (
                        <AppIcon icon={CheckIcon} className="size-2.5" />
                      ) : somePageSelected ? (
                        <AppIcon icon={MinusIcon} className="size-2.5" />
                      ) : null}
                    </button>
                  </th>
                  <th className="w-10 !px-2 text-right tabular-nums">#</th>
                  {headers.map((h, i) => {
                    const active = sortCol === i
                    return (
                      <th
                        key={`${h}-${i}`}
                        data-allows-sorting=""
                        onClick={() => toggleSort(i)}
                        aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
                      >
                        <span className="inline-flex items-center gap-1">
                          <span>{h}</span>
                          {active ? (
                            <AppIcon
                              icon={sortDir === "asc" ? ChevronUpIcon : ChevronDownIcon}
                              className="size-3.5 text-primary"
                            />
                          ) : (
                            <AppIcon icon={ChevronDownIcon} className="size-3 opacity-30" />
                          )}
                        </span>
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row, localIdx) => {
                  const isSelected = selectedRows.has(row.idx)
                  return (
                    <tr
                      key={row.idx}
                      data-selected={isSelected ? "true" : undefined}
                      className={isSelected ? "bg-primary/6" : undefined}
                    >
                      <td className="w-10 !px-3">
                        <button
                          type="button"
                          role="checkbox"
                          aria-label={`Select row ${startOffset + localIdx + 1}`}
                          aria-checked={isSelected}
                          onClick={() => toggleRow(row.idx)}
                          className={`flex size-4 cursor-pointer items-center justify-center rounded-[5px] border transition-colors ${
                            isSelected
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-(--border-light) bg-transparent hover:border-(--cream-dark)"
                          }`}
                        >
                          {isSelected && <AppIcon icon={CheckIcon} className="size-2.5" />}
                        </button>
                      </td>
                      <td className="w-10 !px-2 text-right text-[11.5px] tabular-nums text-text-tertiary">
                        {startOffset + localIdx + 1}
                      </td>
                      {headers.map((_, cIdx) => {
                        const val = row.cells[cIdx] ?? ""
                        const isNum = val !== "" && !Number.isNaN(Number(val))
                        const showChip = chipColumns.has(cIdx) && val.trim().length > 0
                        return (
                          <td
                            key={cIdx}
                            title={val}
                            className={`max-w-[320px] truncate text-[12.5px] ${
                              isNum ? "tabular-nums" : ""
                            }`}
                          >
                            {showChip ? (
                              <Chip variant="caption" color={chipColorForValue(val)} className="py-0 text-[11px]">
                                {val}
                              </Chip>
                            ) : val ? (
                              val
                            ) : (
                              <span className="text-text-tertiary">—</span>
                            )}
                          </td>
                        )
                      })}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* BoardUI Data Table Pagination Footer */}
      {filtered.length > 0 && (
        <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-t border-separator-border px-4 text-[12px] text-text-tertiary">
          <div className="flex items-center gap-2 tabular-nums">
            <span>
              Showing <strong className="font-medium text-text-primary">{startOffset + 1}</strong>–
              <strong className="font-medium text-text-primary">
                {Math.min(startOffset + pageRows.length, filtered.length)}
              </strong>{" "}
              of <strong className="font-medium text-text-primary">{filtered.length.toLocaleString()}</strong> rows
            </span>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1">
              {PAGE_SIZES.map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => setPageSize(sz)}
                  className={`h-6 cursor-pointer rounded-md px-1.5 text-[11.5px] tabular-nums transition-colors ${
                    pageSize === sz
                      ? "bg-background-tertiary-default font-medium text-text-primary"
                      : "text-text-tertiary hover:bg-background-secondary-default hover:text-text-primary"
                  }`}
                >
                  {sz}
                </button>
              ))}
            </div>

            <span className="h-3.5 w-px bg-separator-border" aria-hidden="true" />

            <div className="flex items-center gap-1">
              <BuiButton
                variant="secondary"
                size="xs"
                iconOnly
                leadingIcon={ChevronLeftIcon}
                disabled={safePage === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                aria-label="Previous page"
                className="size-6.5"
              />
              <span className="px-1.5 text-[11.5px] tabular-nums text-text-secondary">
                {safePage + 1} / {totalPages}
              </span>
              <BuiButton
                variant="secondary"
                size="xs"
                iconOnly
                leadingIcon={ChevronRightIcon}
                disabled={safePage + 1 >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                aria-label="Next page"
                className="size-6.5"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

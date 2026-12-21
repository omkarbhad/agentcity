"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  CheckIcon,
  ChevronDownIcon,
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

export const INITIAL_BATCH_SIZE = 100
export const BATCH_STEP = 100
const SCROLL_PRELOAD_PX = 240

export function getNextVisibleCount(current: number, total: number, step: number = BATCH_STEP): number {
  const safeTotal = Math.max(0, total)
  return Math.min(Math.max(0, current) + Math.max(1, step), safeTotal)
}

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
  const [visibleCount, setVisibleCount] = useState(INITIAL_BATCH_SIZE)
  const [selectedRows, setSelectedRows] = useState<Set<number>>(() => new Set())
  const [copied, setCopied] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const loadPendingRef = useRef(false)
  const lastScrollTopRef = useRef(0)
  const copyTimerRef = useRef<number | null>(null)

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

  // Reset filters, sort, batch window, selection & scroll position when switching files
  useEffect(() => {
    setQuery("")
    setSortCol(null)
    setSortDir("asc")
    setVisibleCount(INITIAL_BATCH_SIZE)
    setSelectedRows(new Set())
    loadPendingRef.current = false
    lastScrollTopRef.current = 0
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [source, fileName])

  // Reset batch window & scroll position when filter or sort changes
  useEffect(() => {
    setVisibleCount(INITIAL_BATCH_SIZE)
    loadPendingRef.current = false
    lastScrollTopRef.current = 0
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [query, sortCol, sortDir])

  // Release the per-batch guard after React commits the updated visibleCount
  useEffect(() => {
    loadPendingRef.current = false
  }, [visibleCount])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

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

  const safeVisibleCount = Math.min(visibleCount, filtered.length)
  const visibleRows = filtered.slice(0, safeVisibleCount)
  const hasMore = safeVisibleCount < filtered.length
  const nextBatchCount = Math.min(BATCH_STEP, filtered.length - safeVisibleCount)

  const loadMore = useCallback(() => {
    if (loadPendingRef.current) return
    loadPendingRef.current = true
    setVisibleCount((cur) => getNextVisibleCount(cur, filtered.length, BATCH_STEP))
  }, [filtered.length])

  useEffect(() => {
    if (!hasMore || typeof IntersectionObserver === "undefined") return
    const root = scrollRef.current
    const sentinel = sentinelRef.current
    if (!root || !sentinel) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          loadMore()
        }
      },
      { root, rootMargin: `${SCROLL_PRELOAD_PX}px 0px` },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, loadMore])

  const handleScroll = useCallback(() => {
    if (!hasMore) return
    const el = scrollRef.current
    if (!el) return
    // Ignore pure horizontal scrolls or non-vertically-scrollable containers.
    if (el.scrollHeight <= el.clientHeight || el.scrollTop === lastScrollTopRef.current) return
    lastScrollTopRef.current = el.scrollTop
    if (el.scrollHeight - el.scrollTop - el.clientHeight < SCROLL_PRELOAD_PX) {
      loadMore()
    }
  }, [hasMore, loadMore])

  const visibleSelectedCount = visibleRows.filter((r) => selectedRows.has(r.idx)).length
  const allVisibleSelected = visibleRows.length > 0 && visibleSelectedCount === visibleRows.length
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected

  const toggleAllVisible = useCallback(() => {
    setSelectedRows((prev) => {
      const next = new Set(prev)
      if (allVisibleSelected) {
        for (const r of visibleRows) next.delete(r.idx)
      } else {
        for (const r of visibleRows) next.add(r.idx)
      }
      return next
    })
  }, [allVisibleSelected, visibleRows])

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

  const matchingSelectedRows = useMemo(
    () => (selectedRows.size > 0 ? filtered.filter((r) => selectedRows.has(r.idx)) : []),
    [filtered, selectedRows],
  )

  const copyAsJson = useCallback(() => {
    const targetRows = selectedRows.size > 0 ? matchingSelectedRows : filtered
    const objs = targetRows.map((r) => {
      const o: Record<string, string> = {}
      headers.forEach((h, i) => {
        o[h] = r.cells[i] ?? ""
      })
      return o
    })
    void navigator.clipboard
      .writeText(JSON.stringify(objs, null, 2))
      .then(() => {
        setCopied(true)
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500)
      })
      .catch(() => {})
  }, [filtered, headers, matchingSelectedRows, selectedRows.size])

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
      {matchingSelectedRows.length > 0 && (
        <BuiButton
          variant="quiet"
          size="xs"
          onClick={() => setSelectedRows(new Set())}
          className="h-7 shrink-0 rounded-2lg px-2 text-[11.5px] text-text-secondary hover:text-text-primary"
        >
          {matchingSelectedRows.length} selected · Clear
        </BuiButton>
      )}
      <BuiButton
        variant="quiet"
        size="xs"
        onClick={copyAsJson}
        className="h-7 shrink-0 gap-1.5 rounded-2lg px-2 text-[12px] font-medium text-text-secondary hover:text-text-primary"
      >
        <AppIcon icon={copied ? CheckIcon : CopyIcon} className={copied ? "size-3.5 text-(--sev-ok)" : "size-3.5"} />
        {copied ? "Copied" : matchingSelectedRows.length > 0 ? `Copy ${matchingSelectedRows.length} JSON` : "Copy JSON"}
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

      <div ref={scrollRef} onScroll={handleScroll} className="min-h-0 flex-1 overflow-auto p-3 scroll-thin">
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
                      aria-label="Select all loaded rows"
                      aria-checked={allVisibleSelected ? true : someVisibleSelected ? "mixed" : false}
                      disabled={visibleRows.length === 0}
                      onClick={toggleAllVisible}
                      className={`flex size-4 items-center justify-center rounded-[5px] border transition-colors ${
                        visibleRows.length === 0 ? "cursor-not-allowed opacity-40" : "cursor-pointer"
                      } ${
                        allVisibleSelected || someVisibleSelected
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-(--border-light) bg-transparent hover:border-(--cream-dark)"
                      }`}
                    >
                      {allVisibleSelected ? (
                        <AppIcon icon={CheckIcon} className="size-2.5" />
                      ) : someVisibleSelected ? (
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
                        aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
                      >
                        <button
                          type="button"
                          onClick={() => toggleSort(i)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                        >
                          <span>{h}</span>
                          {active ? (
                            <AppIcon
                              icon={sortDir === "asc" ? ChevronUpIcon : ChevronDownIcon}
                              className="size-3.5 text-primary"
                            />
                          ) : (
                            <AppIcon icon={ChevronDownIcon} className="size-3 opacity-30" />
                          )}
                        </button>
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {visibleRows.length === 0 ? (
                  <tr>
                    <td colSpan={headers.length + 2} className="py-10 text-center text-[12.5px] text-text-tertiary">
                      {query.trim() ? "No matching rows." : "No rows in this table."}
                    </td>
                  </tr>
                ) : (
                  visibleRows.map((row, localIdx) => {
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
                          aria-label={`Select row ${localIdx + 1}`}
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
                        {localIdx + 1}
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
                })
                )}
              </tbody>
            </table>
          </div>
        )}
        {hasMore && (
          <div ref={sentinelRef} className="flex h-9 items-center justify-center text-[11.5px] text-text-tertiary">
            <span>Scroll down for next {nextBatchCount.toLocaleString()}</span>
          </div>
        )}
      </div>

      {/* Scroll-to-load-next status footer */}
      {filtered.length > 0 && (
        <div
          role="status"
          aria-live="polite"
          className="flex h-10 shrink-0 items-center justify-between gap-3 border-t border-(--border-pixel) bg-(--bg) px-4 text-[12px] text-text-tertiary"
        >
          <div className="flex items-center gap-2 tabular-nums">
            <span>
              Showing <strong className="font-medium text-text-primary">{visibleRows.length.toLocaleString()}</strong> of{" "}
              <strong className="font-medium text-text-primary">{filtered.length.toLocaleString()}</strong> rows
            </span>
          </div>

          <div className="flex items-center gap-2 tabular-nums">
            {hasMore ? (
              <BuiButton
                variant="secondary"
                size="xs"
                onClick={loadMore}
                className="h-6.5 px-2.5 text-[11.5px]"
              >
                Load next {nextBatchCount.toLocaleString()}
              </BuiButton>
            ) : (
              <span className="text-[11.5px] text-text-tertiary">
                All {filtered.length.toLocaleString()} rows loaded
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
